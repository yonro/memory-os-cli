import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SCRUBBED_ENV_VARS = [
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

const SCRUBBED_UPPER = new Set(SCRUBBED_ENV_VARS.map((name) => name.toUpperCase()));

const SANDBOX_SUBDIRS = [
  'home',
  'appdata',
  'localappdata',
  'xdg-config',
  'xdg-data',
  'xmemo-config',
  'tmp',
  'npm-cache'
];

function scrubProcessEnvInPlace() {
  for (const key of Object.keys(process.env)) {
    if (SCRUBBED_UPPER.has(key.toUpperCase())) {
      delete process.env[key];
    }
  }
  for (const key of SCRUBBED_ENV_VARS) {
    delete process.env[key];
  }
}

export function ensureProcessSandbox() {
  if (process.env.XMEMO_TEST_SANDBOXED === '1') {
    return process.env.XMEMO_TEST_SANDBOX_ROOT || null;
  }

  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xmemo-test-proc-'));
  for (const subdir of SANDBOX_SUBDIRS) {
    fs.mkdirSync(path.join(sandboxRoot, subdir), { recursive: true });
  }

  scrubProcessEnvInPlace();

  const homeDir = path.join(sandboxRoot, 'home');
  const tmpDir = path.join(sandboxRoot, 'tmp');
  const npmCacheDir = path.join(sandboxRoot, 'npm-cache');
  process.env.HOME = homeDir;
  process.env.USERPROFILE = homeDir;
  process.env.APPDATA = path.join(sandboxRoot, 'appdata');
  process.env.LOCALAPPDATA = path.join(sandboxRoot, 'localappdata');
  process.env.XDG_CONFIG_HOME = path.join(sandboxRoot, 'xdg-config');
  process.env.XDG_DATA_HOME = path.join(sandboxRoot, 'xdg-data');
  process.env.XMEMO_CONFIG_HOME = path.join(sandboxRoot, 'xmemo-config');
  process.env.TMPDIR = tmpDir;
  process.env.TMP = tmpDir;
  process.env.TEMP = tmpDir;
  process.env.npm_config_cache = npmCacheDir;
  process.env.NPM_CONFIG_CACHE = npmCacheDir;
  process.env.XMEMO_TEST_SANDBOXED = '1';
  process.env.XMEMO_TEST_SANDBOX_ROOT = sandboxRoot;

  process.on('exit', () => {
    try {
      fs.rmSync(sandboxRoot, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup on process exit
    }
  });

  return sandboxRoot;
}

ensureProcessSandbox();
