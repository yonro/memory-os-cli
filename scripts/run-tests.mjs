import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { spawn, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testDirectory = path.join(repositoryRoot, 'test');

const SKIPPED_TEST_SUBDIRS = new Set(['fixtures', 'helpers', 'node_modules']);

const SCRUBBED_ENV_VARS = [
  'XMEMO_KEY',
  'XMEMO_API_KEY',
  'MEMORY_OS_API_KEY',
  'MEMORY_OS_MCP_TOKEN',
  'XMEMO_TOKEN',
  'XMEMO_PROXY_TOKEN',
  'XMEMO_BASE_URL',
  'XMEMO_URL',
  'MEMORY_OS_BASE_URL',
  'MEMORY_OS_URL',
  'XMEMO_TRUSTED_ORIGIN',
  'XMEMO_SKILL_DIR',
  'XMEMO_SKILL_AGENT',
  'XMEMO_SKILL_FORCE',
  'XMEMO_AGENT_ID',
  'XMEMO_AGENT_INSTANCE_ID',
  'XMEMO_KNOWLEDGE_BASE_ID',
  'XMEMO_OUTPUT_MODE',
  'XMEMO_TIMEOUT_MS',
  'XMEMO_NO_UPDATE_CHECK',
  'XMEMO_OVERRIDE_SKILL_TAGS',
  'XMEMO_ALLOW_LEGACY_CREDENTIAL',
  'UPDATE_SNAPSHOTS',
  'ONLINE_SMOKE',
  'MEMORY_OS_CONFIG_HOME',
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CONFIG_DIR',
  'CODEX_THREAD_ID',
  'CODEX_SESSION_ID',
  'CODEX_HOME',
  'COPILOT_HOME',
  'HERMES_HOME',
  'JARVIS_AUTHD_SOCK',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
  'NODE_USE_ENV_PROXY'
];

const OVERRIDDEN_SANDBOX_VARS = [
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XMEMO_CONFIG_HOME',
  'TMPDIR',
  'TMP',
  'TEMP',
  'NPM_CONFIG_CACHE',
  'npm_config_cache',
  'XMEMO_TEST_SANDBOXED',
  'XMEMO_TEST_SANDBOX_ROOT'
];

const PROTECTED_ROOT_IGNORED_FILES = [
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  'QWEN.md',
  '.mcp.json'
];

const STRAY_DIRS = ['Python', 'xmemo-skill', 'xmemo-skill-test', 'custom-app-dir', '.kimi-code'];

async function discoverTestFiles(dir, output = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return output;
    throw error;
  }

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIPPED_TEST_SUBDIRS.has(entry.name)) continue;
      await discoverTestFiles(path.join(dir, entry.name), output);
    } else if (entry.isFile() && /\.test\.m?js$/.test(entry.name)) {
      output.push(path.join(dir, entry.name));
    }
  }

  return output;
}

async function isExistingFile(filePath) {
  try {
    const s = await stat(filePath);
    return s.isFile();
  } catch {
    return false;
  }
}

const VALUED_NODE_TEST_FLAGS = new Set([
  '--test-name-pattern',
  '--test-skip-pattern',
  '--test-reporter',
  '--test-reporter-destination',
  '--test-concurrency',
  '--test-timeout',
  '--test-shard'
]);

async function resolveSelectedTests(allTests, cliArgs) {
  const nodeFlags = [];
  const filters = [];

  for (let i = 0; i < cliArgs.length; i += 1) {
    const arg = cliArgs[i];
    if (arg.startsWith('-')) {
      nodeFlags.push(arg);
      if (VALUED_NODE_TEST_FLAGS.has(arg) && i + 1 < cliArgs.length) {
        nodeFlags.push(cliArgs[++i]);
      }
    } else {
      filters.push(arg);
    }
  }

  if (filters.length === 0) {
    return { selectedTests: allTests, nodeFlags };
  }

  const selected = [];
  const seen = new Set();

  for (const filter of filters) {
    const fromCwd = path.resolve(process.cwd(), filter);
    const fromRepo = path.resolve(repositoryRoot, filter);
    const fromTestDir = path.resolve(testDirectory, filter);

    let matched = [];
    if (await isExistingFile(fromCwd)) {
      matched = [fromCwd];
    } else if (await isExistingFile(fromRepo)) {
      matched = [fromRepo];
    } else if (await isExistingFile(fromTestDir)) {
      matched = [fromTestDir];
    } else {
      const normalizedFilter = filter.replace(/\\/g, '/');
      matched = allTests.filter((testPath) => {
        const rel = path.relative(repositoryRoot, testPath).replace(/\\/g, '/');
        return rel === normalizedFilter || rel.includes(normalizedFilter);
      });
    }

    if (matched.length === 0) {
      throw new Error(`No test files matched argument: ${filter}`);
    }

    for (const item of matched) {
      if (!seen.has(item)) {
        seen.add(item);
        selected.push(item);
      }
    }
  }

  return { selectedTests: selected, nodeFlags };
}

function buildIsolatedChildEnv(baseEnv, sandboxRoot) {
  const env = { ...baseEnv };
  const keysToRemoveUpper = new Set([
    ...SCRUBBED_ENV_VARS.map((k) => k.toUpperCase()),
    ...OVERRIDDEN_SANDBOX_VARS.map((k) => k.toUpperCase())
  ]);

  for (const key of Object.keys(env)) {
    if (keysToRemoveUpper.has(key.toUpperCase())) {
      delete env[key];
    }
  }

  const homeDir = path.join(sandboxRoot, 'home');
  const tmpDir = path.join(sandboxRoot, 'tmp');
  const npmCacheDir = path.join(sandboxRoot, 'npm-cache');
  env.HOME = homeDir;
  env.USERPROFILE = homeDir;
  env.APPDATA = path.join(sandboxRoot, 'appdata');
  env.LOCALAPPDATA = path.join(sandboxRoot, 'localappdata');
  env.XDG_CONFIG_HOME = path.join(sandboxRoot, 'xdg-config');
  env.XDG_DATA_HOME = path.join(sandboxRoot, 'xdg-data');
  env.XMEMO_CONFIG_HOME = path.join(sandboxRoot, 'xmemo-config');
  env.TMPDIR = tmpDir;
  env.TMP = tmpDir;
  env.TEMP = tmpDir;
  env.npm_config_cache = npmCacheDir;
  env.NPM_CONFIG_CACHE = npmCacheDir;
  env.XMEMO_TEST_SANDBOXED = '1';
  env.XMEMO_TEST_SANDBOX_ROOT = sandboxRoot;

  return env;
}

async function computeFileHash(filePath) {
  try {
    const content = await readFile(filePath);
    return createHash('sha256').update(content).digest('hex');
  } catch {
    return null;
  }
}

function getStatusEntries() {
  try {
    const output = execSync('git status --porcelain --ignored', {
      cwd: repositoryRoot,
      encoding: 'utf8'
    });
    const entries = new Map();
    for (const line of output.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const status = line.slice(0, 2);
      const file = line.slice(3).trim();
      if (file === 'node_modules/' || file.startsWith('node_modules/')) continue;
      entries.set(file, status);
    }
    return entries;
  } catch {
    return new Map();
  }
}

async function main() {
  const allTestFiles = (await discoverTestFiles(testDirectory)).sort();
  if (allTestFiles.length === 0) {
    console.error(`No CLI tests found in ${testDirectory}.`);
    process.exit(1);
  }

  let selectedTests;
  let nodeFlags;
  try {
    ({ selectedTests, nodeFlags } = await resolveSelectedTests(allTestFiles, process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }

  // 1. Snapshot git status and pre-existing ignored files before tests
  const beforeHashes = new Map();
  for (const file of PROTECTED_ROOT_IGNORED_FILES) {
    const fullPath = path.join(repositoryRoot, file);
    const hash = await computeFileHash(fullPath);
    if (hash !== null) {
      beforeHashes.set(file, hash);
    }
  }
  const beforeStatus = getStatusEntries();

  // 2. Create isolated temporary sandbox root and subdirectories
  const sandboxRoot = await mkdtemp(path.join(os.tmpdir(), 'xmemo-test-run-'));
  const sandboxSubdirs = [
    'home',
    'appdata',
    'localappdata',
    'xdg-config',
    'xdg-data',
    'xmemo-config',
    'tmp',
    'npm-cache'
  ];
  for (const subdir of sandboxSubdirs) {
    await mkdir(path.join(sandboxRoot, subdir), { recursive: true });
  }

  const cleanupSandboxSync = () => {
    try {
      rmSync(sandboxRoot, { recursive: true, force: true });
    } catch {
      // Best-effort sync fallback cleanup
    }
  };
  process.on('exit', cleanupSandboxSync);

  const childEnv = buildIsolatedChildEnv(process.env, sandboxRoot);
  let exitCode = 1;

  try {
    const child = spawn(
      process.execPath,
      ['--import', './test/helpers/sandbox.mjs', '--test', ...nodeFlags, ...selectedTests],
      {
        cwd: repositoryRoot,
        env: childEnv,
        stdio: 'inherit'
      }
    );

    const onSignal = (sig) => {
      if (!child.killed) {
        child.kill(sig);
      }
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);

    exitCode = await new Promise((resolve) => {
      child.on('error', (error) => {
        console.error(`Could not start the Node test runner: ${error.message}`);
        resolve(1);
      });
      child.on('exit', (code, signal) => {
        resolve(signal ? 1 : (code ?? 0));
      });
    });

    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  } finally {
    await rm(sandboxRoot, { recursive: true, force: true }).catch(() => {});
  }

  // 3. Post-test cleanliness verification
  const afterStatus = getStatusEntries();
  const violations = [];

  for (const [file, beforeHash] of beforeHashes.entries()) {
    const fullPath = path.join(repositoryRoot, file);
    const afterHash = await computeFileHash(fullPath);
    if (afterHash === null) {
      violations.push(`Pre-existing ignored file was deleted: ${file}`);
    } else if (afterHash !== beforeHash) {
      violations.push(`Pre-existing ignored file was modified: ${file}`);
    }
  }

  for (const [file, status] of afterStatus.entries()) {
    if (!beforeStatus.has(file)) {
      violations.push(`New ${status === '!!' ? 'ignored' : 'untracked'} file or directory created: ${file}`);
    }
  }

  for (const dir of STRAY_DIRS) {
    try {
      const s = await stat(path.join(repositoryRoot, dir));
      if (s.isDirectory()) {
        violations.push(`Stray test directory left in repository: ${dir}`);
      }
    } catch {}
  }

  if (violations.length > 0) {
    console.error('\n❌ Test isolation violation: tests modified or left files in the repository:');
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    exitCode = 1;
  }

  process.exit(exitCode);
}

await main();
