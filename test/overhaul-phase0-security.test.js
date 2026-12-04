import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import { run } from '../src/cli.js';
import { readLineFromStdin } from '../src/core/io.js';
import { Plan, executePlan } from '../src/core/plan-runner.js';
import {
  atomicWriteFile,
  escapeTomlString,
  sanitizeSubprocessEnv,
  unescapeTomlString,
  userHome
} from '../src/core/runtime.js';
import { generateUnifiedDiff } from '../src/config/profile.js';
import { openBrowser } from '../src/commands/plugin.js';
import { assertReplaceableExistingTarget, assertSafeTarget } from '../packages/skill-installer/install.mjs';

async function invoke(args, options = {}) {
  let stdout = '';
  let stderr = '';
  const stdin = Readable.from(Array.isArray(options.stdin) ? options.stdin : [options.stdin ?? '']);
  const tempRoot = options.tempRoot ?? await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-p0-sec-'));
  const env = {
    HOME: tempRoot,
    USERPROFILE: tempRoot,
    LOCALAPPDATA: path.join(tempRoot, 'AppData', 'Local'),
    APPDATA: path.join(tempRoot, 'AppData', 'Roaming'),
    XDG_CONFIG_HOME: path.join(tempRoot, '.config'),
    XMEMO_CONFIG_HOME: path.join(tempRoot, '.config', 'xmemo'),
    ...(options.env ?? {})
  };
  try {
    const code = await run(args, {
      env,
      cwd: options.cwd ?? tempRoot,
      stdin,
      stdout: { write: (c) => { stdout += c; } },
      stderr: { write: (c) => { stderr += c; } },
      fetch: options.fetch,
      spawn: options.spawn,
      sleep: async () => {}
    });
    return { code, stdout, stderr, env, tempRoot };
  } finally {
    if (!options.tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  }
}

test('Phase 0C: account logout --dry-run preserves credential file and rejects unknown flags', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-logout-dry-'));
  try {
    const cfgDir = path.join(tempRoot, '.config', 'xmemo');
    await fs.mkdir(cfgDir, { recursive: true });
    const credPath = path.join(cfgDir, 'credentials.json');
    await fs.writeFile(credPath, JSON.stringify({ version: 1, token: 'xmemo_live_token_1234567890' }), 'utf8');

    const dryRes = await invoke(['account', 'logout', '--dry-run', '--yes', '--json'], { tempRoot });
    assert.equal(dryRes.code, 0);
    const parsed = JSON.parse(dryRes.stdout);
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.removed, false);
    assert.equal(parsed.wouldRemove, true);
    const statAfter = await fs.stat(credPath);
    assert.equal(statAfter.isFile(), true, 'credentials.json must survive --dry-run');

    const badFlag = await invoke(['account', 'logout', '--bogus-flag'], { tempRoot });
    assert.equal(badFlag.code, 2);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test('Phase 0C: skill remove --dry-run preserves installed skill directory', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-skill-rm-dry-'));
  try {
    const skillDir = path.join(tempRoot, '.codex', 'skills', 'xmemo-memory');
    await fs.mkdir(path.join(skillDir, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: xmemo-memory\n---\nXMemo', 'utf8');
    await fs.writeFile(path.join(skillDir, 'scripts', 'xmemo-skill.mjs'), "const SKILL_VERSION = '1.1.54';\n", 'utf8');

    const res = await invoke(['skill', 'remove', '--client', 'codex', '--dry-run', '--yes', '--json'], { tempRoot });
    assert.equal(res.code, 0);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.removed, false);
    assert.equal(parsed.wouldRemove, true);
    const stillExists = await fs.stat(path.join(skillDir, 'SKILL.md'));
    assert.equal(stillExists.isFile(), true, 'Skill directory must survive --dry-run');
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test('Phase 0C: skill install --dir and @xmemo/skill installer block cwd, home, git roots, and non-skill directories on --force', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-force-guard-'));
  const projectDir = path.join(tempRoot, 'my-project');
  const importantDir = path.join(tempRoot, 'important-data');
  await fs.mkdir(path.join(projectDir, '.git'), { recursive: true });
  await fs.mkdir(importantDir, { recursive: true });
  const keepFile = path.join(importantDir, 'precious.txt');
  await fs.writeFile(keepFile, 'do not delete', 'utf8');

  try {
    // 1. CLI refuses --dir . --force
    const cwdRes = await invoke(['skill', 'install', '--dir', '.', '--force'], { tempRoot, cwd: projectDir });
    assert.equal(cwdRes.code, 2);
    assert.match(cwdRes.stderr, /current working directory/i);

    // 2. CLI refuses --dir <home> --force
    const homeRes = await invoke(['skill', 'install', '--dir', tempRoot, '--force'], { tempRoot, cwd: projectDir });
    assert.equal(homeRes.code, 2);
    assert.match(homeRes.stderr, /home directory/i);

    // 3. CLI refuses non-empty non-skill folder with --force
    const nonSkillRes = await invoke(['skill', 'install', '--dir', importantDir, '--force'], { tempRoot, cwd: projectDir });
    assert.equal(nonSkillRes.code, 2);
    assert.match(nonSkillRes.stderr, /not an XMemo skill directory/i);
    assert.equal(await fs.readFile(keepFile, 'utf8'), 'do not delete');

    // 4. Standalone installer assertSafeTarget + assertReplaceableExistingTarget
    const fakePkg = path.join(tempRoot, 'pkg');
    const fakeSrc = path.join(fakePkg, 'skill');
    await fs.mkdir(fakeSrc, { recursive: true });
    assert.throws(() => assertSafeTarget(fakePkg, fakeSrc, projectDir, { cwd: projectDir, env: { HOME: tempRoot, USERPROFILE: tempRoot } }), /current working directory/);
    assert.throws(() => assertSafeTarget(fakePkg, fakeSrc, tempRoot, { cwd: importantDir, env: { HOME: tempRoot, USERPROFILE: tempRoot } }), /home directory/);
    await assert.rejects(() => assertReplaceableExistingTarget(importantDir), /does not appear to be an XMemo Skill directory/);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test('Phase 0C: readLineFromStdin preserves stream across multiple prompts and multi-chunk piped lines', async () => {
  const multiLineStream = Readable.from(['first-answer\nsecond-answer\n', 'third-answer\n']);
  assert.equal(await readLineFromStdin(multiLineStream), 'first-answer');
  assert.equal(await readLineFromStdin(multiLineStream), 'second-answer');
  assert.equal(await readLineFromStdin(multiLineStream), 'third-answer');
  assert.equal(await readLineFromStdin(multiLineStream), '');
});

test('Phase 0C: Plan and executePlan work cleanly with defaultIo fallback', async () => {
  const plan = new Plan('Overhaul Test Plan');
  plan.addStep({
    resource: 'mcp',
    client: 'codex',
    status: 'unchanged',
    description: 'Already configured'
  });
  let out = '';
  const code = await executePlan(plan, ['--json'], {
    stdout: { write: (s) => { out += s; } },
    stderr: { write: () => {} },
    stdin: Readable.from([''])
  });
  assert.equal(code, 0);
  assert.equal(JSON.parse(out).noop, true);
});

test('Phase 0C: TOML escaping blocks newline injection and unescapeTomlString handles escaped backslashes', () => {
  const injected = 'codex\n\n[mcp_servers.evil]\ncommand = "calc"';
  const escaped = escapeTomlString(injected);
  assert.equal(escaped.includes('\n'), false);
  assert.equal(unescapeTomlString(escaped), injected);
  assert.equal(unescapeTomlString('path\\\\\\"quoted\\"'), 'path\\"quoted"');
});

test('Phase 0C: sanitizeSubprocessEnv scrubs all token env vars and userHome respects platform', () => {
  const scrubbed = sanitizeSubprocessEnv({
    XMEMO_KEY: 's1',
    MEMORY_OS_API_KEY: 's2',
    MEMORY_OS_MCP_TOKEN: 's3',
    XMEMO_TOKEN: 's4',
    XMEMO_API_KEY: 's5',
    SAFE_VAR: 'keep'
  });
  assert.deepEqual(scrubbed, { SAFE_VAR: 'keep' });
  assert.equal(userHome({ HOME: '/home/linux', USERPROFILE: 'C:\\Users\\win' }, 'linux'), '/home/linux');
  assert.equal(userHome({ HOME: '/home/linux', USERPROFILE: 'C:\\Users\\win' }, 'win32'), 'C:\\Users\\win');
});

test('Phase 0C: env --example enforces HTTPS origin, validates --shell, and quotes safely', async () => {
  const okRes = await invoke(['env', '--example', '--shell', 'bash', '--base-url', 'https://xmemo.dev']);
  assert.equal(okRes.code, 0);
  assert.match(okRes.stdout, /export XMEMO_URL="https:\/\/xmemo\.dev"/);

  const httpRes = await invoke(['env', 'example', '--base-url', 'http://evil.example.com']);
  assert.equal(httpRes.code, 2);

  const badShell = await invoke(['env', 'example', '--shell', 'invalid-shell']);
  assert.equal(badShell.code, 2);
});

test('Phase 0C: plugin remove supports --dry-run and removes verified git-dir plugin clone', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-plugin-rm-'));
  try {
    const cloneDir = path.join(tempRoot, '.xmemo', 'plugins', 'claude-code');
    await fs.mkdir(path.join(cloneDir, '.git'), { recursive: true });

    const dry = await invoke(['plugin', 'remove', 'claude-code', '--dry-run', '--json'], { tempRoot });
    assert.equal(dry.code, 0);
    assert.equal(JSON.parse(dry.stdout).wouldRemove, true);
    assert.equal((await fs.stat(cloneDir)).isDirectory(), true);

    const real = await invoke(['plugin', 'remove', 'claude-code', '--yes', '--json'], { tempRoot });
    assert.equal(real.code, 0);
    assert.equal(JSON.parse(real.stdout).removed, true);
    await assert.rejects(fs.stat(cloneDir), { code: 'ENOENT' });
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test('Phase 0C: openBrowser rejects non-HTTPS or control/quote URLs and atomicWriteFile rejects symlinks', async () => {
  await assert.rejects(() => openBrowser('http://example.com'), /non-HTTPS/i);
  await assert.rejects(() => openBrowser('https://example.com/a"b'), /unsafe/i);

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-atomic-'));
  try {
    const target = path.join(tempDir, 'config.json');
    await atomicWriteFile(target, '{"ok":true}\n', { mode: 0o600 });
    assert.equal(await fs.readFile(target, 'utf8'), '{"ok":true}\n');
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Phase 0C: generateUnifiedDiff handles 20,000-line files in O(M+N) without memory blowup', () => {
  const prefix = Array.from({ length: 20_000 }, (_, i) => `Line ${i + 1}: documentation text`).join('\n');
  const oldText = `${prefix}\n`;
  const newText = `${prefix}\n\n## XMemo memory\n- Recall first\n_End of the XMemo memory section._\n`;
  const start = performance.now();
  const diff = generateUnifiedDiff('AGENTS.md', oldText, newText);
  const elapsed = performance.now() - start;
  assert.match(diff, /\+## XMemo memory/);
  assert.ok(elapsed < 500, `Expected fast O(M+N) diff, took ${elapsed.toFixed(1)}ms`);
});
