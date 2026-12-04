import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { syncSkillSharedModules, renderSkillSharedModule } from '../scripts/sync-skill-shared.mjs';
import { KNOWN_REFUSAL_CODES } from '../src/shared/refusal-codes.js';
import { isProxyEnvActive, isNoProxyBypassingOrigin } from '../src/shared/origin-guard.js';
import { classifyHttpFailure } from '../src/api/errors.js';
import { endpointUrl } from '../src/network/http.js';
import { readStoredCredential } from '../src/network/auth.js';
import { run as runCli } from '../src/cli.js';
import { readBoundedFile } from '../skills/xmemo/scripts/lib/bounded-read.mjs';
import { getChannelInstructions } from '../skills/xmemo/scripts/commands/upgrade.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skillScript = path.join(repoRoot, 'skills', 'xmemo', 'scripts', 'xmemo-skill.mjs');

function execSkill(args, { env = {}, stdin } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [skillScript, ...args], {
      cwd: repoRoot,
      env: { ...process.env, XMEMO_NO_UPDATE_CHECK: '1', ...env },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    if (stdin !== undefined) {
      child.stdin.write(stdin);
      child.stdin.end();
    }
  });
}

test('Phase 1: shared skill modules match src/shared byte-for-byte and enforce 12 KiB LF cap', async () => {
  const result = await syncSkillSharedModules({ check: true });
  assert.equal(result.ok, true, `Drifted modules: ${result.drifted.join(', ')}`);

  assert.throws(
    () => renderSkillSharedModule('src/shared/oversized.js', `export const x = '${'a'.repeat(13000)}';`),
    /exceeds 12288 LF-bytes/
  );
  assert.throws(
    () => renderSkillSharedModule('src/shared/route-leak.js', "export const r = '/v1/recall';"),
    /must not contain \/v1\/ route literals/
  );
});

test('Phase 1: CLI classifyHttpFailure handles all 42 shared commercial and auth-boundary refusal codes', () => {
  assert.equal(KNOWN_REFUSAL_CODES.size, 42);

  const dream403 = classifyHttpFailure(403, { detail: { code: 'dream_preview_entitlement_required' } });
  assert.equal(dream403.code, 'PERMISSION_DENIED');
  assert.equal(dream403.retryable, false);
  assert.match(dream403.nextAction, /Dream preview/i);

  const schema403 = classifyHttpFailure(403, { detail: { code: 'byodb_schema_migration_required' } });
  assert.equal(schema403.retryable, false);
  assert.match(schema403.nextAction, /BYODB schema migrations/i);

  const dreamQuota429 = classifyHttpFailure(429, { detail: { code: 'dream_capacity_exhausted' } });
  assert.equal(dreamQuota429.retryable, false);
  assert.match(dreamQuota429.nextAction, /quota is exhausted/i);

  const transientRate429 = classifyHttpFailure(429, { detail: { code: 'usage_rate_exceeded' } });
  assert.equal(transientRate429.retryable, true);

  const transient409 = classifyHttpFailure(409, { detail: { code: 'dream_apply_capacity_unavailable' } });
  assert.equal(transient409.retryable, true);
});

test('Phase 1: NO_PROXY bypass blocks OpenClaw sentinel egress and garbage NODE_USE_ENV_PROXY is rejected', () => {
  assert.equal(isNoProxyBypassingOrigin('*', 'xmemo.dev'), true);
  assert.equal(isNoProxyBypassingOrigin('localhost, .xmemo.dev', 'xmemo.dev'), true);
  assert.equal(isNoProxyBypassingOrigin('xmemo.dev:443', 'xmemo.dev'), true);
  assert.equal(isNoProxyBypassingOrigin('internal.corp', 'xmemo.dev'), false);

  assert.equal(isProxyEnvActive({ HTTPS_PROXY: 'http://127.0.0.1:8080', NODE_USE_ENV_PROXY: '1', NO_PROXY: '*' }), false);
  assert.equal(isProxyEnvActive({ HTTPS_PROXY: 'http://127.0.0.1:8080', NODE_USE_ENV_PROXY: '1', no_proxy: 'xmemo.dev' }), false);
  assert.equal(isProxyEnvActive({ HTTPS_PROXY: 'http://127.0.0.1:8080', NODE_USE_ENV_PROXY: 'banana' }), false);
  assert.equal(isProxyEnvActive({ HTTPS_PROXY: 'http://127.0.0.1:8080', NODE_USE_ENV_PROXY: '1' }), true);
});

test('Phase 1: endpointUrl preserves base URL subpath prefixes', () => {
  assert.equal(endpointUrl('https://xmemo.dev', '/v1/recall'), 'https://xmemo.dev/v1/recall');
  assert.equal(endpointUrl('https://corp.example.test/xmemo-api', '/v1/recall'), 'https://corp.example.test/xmemo-api/v1/recall');
  assert.equal(endpointUrl('https://corp.example.test/xmemo-api/', '/mcp'), 'https://corp.example.test/xmemo-api/mcp');
});

test('Phase 1: cross-stack credential fallback and bound origin enforcement', async () => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-phase1-cred-'));
  try {
    // 1. Write a Skill credential bound to https://trusted.example.test
    const skillDir = path.join(tempHome, '.xmemo');
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(
      path.join(skillDir, 'skill-credentials.json'),
      JSON.stringify({
        token: 'mos_cross_stack_formal_token_12345',
        credential_type: 'formal',
        origin: 'https://trusted.example.test',
        storage: 'plaintext-user-file',
        plaintext_storage_consent: true,
      }),
      'utf8'
    );

    // CLI readStoredCredential falls back to formal consented skill credential and preserves origin
    const cliCred = await readStoredCredential({ HOME: tempHome, USERPROFILE: tempHome });
    assert.equal(cliCred.token, 'mos_cross_stack_formal_token_12345');
    assert.equal(cliCred.metadata.origin, 'https://trusted.example.test');

    // Skill blocks sending that bound credential to an untrusted loopback server without XMEMO_TRUSTED_ORIGIN
    let hits = 0;
    const server = http.createServer((_req, res) => {
      hits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const untrustedUrl = `http://127.0.0.1:${server.address().port}`;
    try {
      const blocked = await execSkill(['overview', '--base-url', untrustedUrl, '--json'], {
        env: { HOME: tempHome, USERPROFILE: tempHome, XMEMO_KEY: '', XMEMO_TRUSTED_ORIGIN: '' },
      });
      assert.notEqual(blocked.code, 0);
      assert.equal(hits, 0);
      assert.match(blocked.stderr, /bound to https:\/\/trusted\.example\.test/);
    } finally {
      await new Promise((r) => server.close(r));
    }
  } finally {
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test('Phase 1: readBoundedFile rejects symlinks and invalid UTF-8, and inline --content enforces 512 KiB cap', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-phase1-file-'));
  try {
    const binPath = path.join(tempDir, 'bad.bin');
    await fs.writeFile(binPath, Buffer.from([0xff, 0xfe, 0xfd]));
    await assert.rejects(() => readBoundedFile(binPath), /valid UTF-8/);

    const realPath = path.join(tempDir, 'real.txt');
    const linkPath = path.join(tempDir, 'link.txt');
    await fs.writeFile(realPath, 'secret text', 'utf8');
    let symlinkCreated = false;
    try {
      await fs.symlink(realPath, linkPath);
      symlinkCreated = true;
    } catch {}
    if (symlinkCreated) {
      await assert.rejects(() => readBoundedFile(linkPath), /regular file/);
    }

    // Inline --content > 524,288 bytes via stdin/file or update --content
    const oversizedFile = path.join(tempDir, 'huge.txt');
    await fs.writeFile(oversizedFile, 'x'.repeat(524_290), 'utf8');
    const res = await execSkill(['remember', '--file', oversizedFile, '--json'], {
      env: { XMEMO_KEY: 'mos_test_token_1234567890' },
    });
    assert.equal(res.code, 1);
    assert.equal(JSON.parse(res.stdout).error.code, 'content_too_large');
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Phase 1: upgrade.mjs escapes quotes and command substitutions in paths', () => {
  const posix = getChannelInstructions('claude-code-project', '/tmp/dir"$`(whoami)`/.claude/skills/xmemo', 'linux');
  assert.ok(!posix.fallback.includes('XMEMO_SKILL_DIR="/tmp/dir"$'));
  assert.ok(posix.fallback.includes('\\$'));
  assert.ok(posix.fallback.includes('\\`'));

  const win = getChannelInstructions('manual', 'C:\\Users\\test"$foo\\xmemo', 'win32');
  assert.ok(win.fallback.includes('`$foo'));
  assert.ok(win.fallback.includes('`"'));
});

test('Phase 1: context recall document expansion preserves literal $& and $$ patterns', async () => {
  let out = '';
  const code = await runCli(['context', 'recall', 'query', '--expand-documents', '--json'], {
    env: { XMEMO_KEY: 'test-token-1234567890', XMEMO_BASE_URL: 'https://api.example.test' },
    stdout: { write: (s) => { out += s; } },
    stderr: { write: () => {} },
    stdin: { async *[Symbol.asyncIterator]() {} },
    fetch: async (url) => {
      const u = new URL(url);
      if (u.pathname === '/api/v1/recall/context') {
        return new Response(JSON.stringify({
          items: [{ memory_id: 'm1', content: 'Document-backed memory: Spec', metadata: { document_ref: 'd1' } }],
          context_text: 'Header\nDocument-backed memory: Spec\nFooter'
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        memory: { content: 'Price is $100 ($& literal $$ pattern)' }
      }), { status: 200 });
    }
  });
  assert.equal(code, 0);
  const parsed = JSON.parse(out);
  assert.equal(parsed.data.context_text, 'Header\nPrice is $100 ($& literal $$ pattern)\nFooter');
});
