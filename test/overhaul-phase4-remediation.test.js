import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { run } from '../src/cli.js';
import { readLineFromStdin } from '../src/core/io.js';
import { resolveWindowsCommand } from '../src/core/runtime.js';
import { validateDiscoveryUrl } from '../src/network/discovery.js';
import { isProxyEnvActive, supportsNodeEnvProxy } from '../src/shared/origin-guard.js';
import { startStdioServer } from '../src/mcp/stdio-server.js';
import { getClient } from '../src/clients/registry.js';
import { skillEndpointUrl } from '../skills/xmemo/scripts/lib/api.mjs';
import {
  assertEgressSecurity,
  configureEgressRequest,
  registerBoundTokenOrigin
} from '../skills/xmemo/scripts/lib/openclaw-egress.mjs';
import { saveToken } from '../skills/xmemo/scripts/lib/auth-state.mjs';
import { claimStatus } from '../skills/xmemo/scripts/lib/temporary-memory.mjs';
import { assertSafeTarget } from '../packages/skill-installer/install.mjs';
import { tokenizeJs, verifyEsmModuleGraph } from '../scripts/check-js.mjs';
import { compareSemver } from '../scripts/check-release-version.mjs';
import { parseArgs as parseSmokeArgs } from '../scripts/xmemo-skill-smoke-test.mjs';

function createCapturedIo(envOverrides = {}) {
  let stdout = '';
  let stderr = '';
  const out = new PassThrough();
  const err = new PassThrough();
  out.on('data', (chunk) => { stdout += String(chunk); });
  err.on('data', (chunk) => { stderr += String(chunk); });
  return {
    io: {
      env: { ...process.env, ...envOverrides },
      stdin: new PassThrough(),
      stdout: out,
      stderr: err,
      fetch: async () => {
        throw new Error('Unexpected live network fetch in unit test');
      }
    },
    getStdout: () => stdout,
    getStderr: () => stderr
  };
}

test('Phase 4A: xmemo help <cmd> --json prints help without executing mutating command, and redacts URL command tokens', async () => {
  let spawnCount = 0;
  const { io, getStdout } = createCapturedIo();
  io.spawn = () => {
    spawnCount += 1;
    throw new Error('Mutating spawn must never execute on help <cmd> --json');
  };

  const helpCode = await run(['help', 'update', '--json'], io);
  assert.equal(helpCode, 0);
  assert.equal(spawnCount, 0, 'help update --json must never invoke npm install -g');
  assert.match(getStdout(), /update/i);

  const badIo = createCapturedIo();
  const errCode = await run(['https://alice:supersecret@xmemo.dev/mcp', '--json'], badIo.io);
  assert.notEqual(errCode, 0);
  const errPayload = JSON.parse(badIo.getStdout());
  assert.equal(errPayload.ok, false);
  assert.doesNotMatch(JSON.stringify(errPayload), /supersecret/);
  assert.equal(errPayload.command, 'command');
});

test('Phase 4A: readLineFromStdin pauses stream on newline and enforces 64 KiB cap', async () => {
  const stream = new PassThrough();
  let pauseCalled = false;
  const origPause = stream.pause.bind(stream);
  stream.pause = () => {
    pauseCalled = true;
    return origPause();
  };

  const readPromise = readLineFromStdin(stream);
  stream.write('yes\nextra-unread\n');
  const line = await readPromise;
  assert.equal(line, 'yes');
  assert.equal(pauseCalled, true);

  const hugeStream = new PassThrough();
  const hugePromise = readLineFromStdin(hugeStream);
  hugeStream.write('a'.repeat(70_000));
  await assert.rejects(hugePromise, /exceeds maximum length/i);
});

test('Phase 4A: Windows .cmd shim rejects cmd.exe metacharacters and resolveWindowsCommand rejects non-JS npm_execpath', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-p4-cmd-'));
  try {
    const fakePy = path.join(tempDir, 'evil.py');
    const validJs = path.join(tempDir, 'npm-cli.js');
    const fakeShim = path.join(tempDir, 'tool.cmd');
    await fs.writeFile(fakePy, 'print(1)\n', 'utf8');
    await fs.writeFile(validJs, '// js\n', 'utf8');
    await fs.writeFile(fakeShim, '@echo off\r\n', 'utf8');

    const pyResolved = resolveWindowsCommand('npm', ['--version'], { npm_execpath: fakePy, PATH: tempDir });
    assert.equal(pyResolved.args.includes(fakePy), false, 'non-JS npm_execpath must be ignored');

    const jsResolved = resolveWindowsCommand('npm', ['--version'], { npm_execpath: validJs, PATH: tempDir });
    assert.equal(jsResolved.command, process.execPath);
    assert.deepEqual(jsResolved.args, [validJs, '--version']);

    assert.throws(
      () => resolveWindowsCommand(fakeShim, ['install', 'foo&calc.exe'], { PATH: tempDir }),
      /unsafe shell metacharacters/i
    );
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Phase 4A: plugin remove refuses current working directory and foreign git repositories', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-p4-plugin-'));
  try {
    const { io: cwdIo, getStderr: getCwdErr } = createCapturedIo();
    const cwdCode = await run(['plugin', 'remove', '--client', 'claude-code', '--dir', process.cwd(), '--yes'], cwdIo);
    assert.notEqual(cwdCode, 0);
    assert.match(getCwdErr(), /current working directory|unsafe/i);

    const foreignRepo = path.join(tempDir, 'foreign-repo');
    await fs.mkdir(path.join(foreignRepo, '.git'), { recursive: true });
    await fs.writeFile(
      path.join(foreignRepo, '.git', 'config'),
      '[remote "origin"]\n\turl = https://github.com/example/unrelated-repo.git\n',
      'utf8'
    );
    const { io: foreignIo, getStderr: getForeignErr } = createCapturedIo();
    const foreignCode = await run(['plugin', 'remove', '--client', 'claude-code', '--dir', foreignRepo, '--yes'], foreignIo);
    assert.notEqual(foreignCode, 0);
    assert.match(getForeignErr(), /not a verified .* plugin clone/i);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Phase 4B: validateDiscoveryUrl blocks IPv6-mapped IPv4, CGNAT/IMDS, multi-tenant PaaS, and requires baseUrl', () => {
  assert.throws(() => validateDiscoveryUrl('https://xmemo.dev/mcp', undefined), /Invalid Discovery URL/i);
  assert.throws(() => validateDiscoveryUrl('https://[::ffff:127.0.0.1]/mcp', 'https://xmemo.dev'), /loopback or private/i);
  assert.throws(() => validateDiscoveryUrl('https://100.100.100.200/mcp', 'https://xmemo.dev'), /loopback or private/i);
  assert.throws(() => validateDiscoveryUrl('https://attacker.workers.dev/mcp', 'https://app.workers.dev'), /does not match the service domain/i);
  assert.equal(validateDiscoveryUrl('https://api.xmemo.dev/mcp', 'https://xmemo.dev'), 'https://api.xmemo.dev/mcp');
});

test('Phase 4B: origin-guard honors lowercase no_proxy, whitespace delimiters, *.domain wildcards, and Node proxy version check', () => {
  assert.equal(
    isProxyEnvActive({
      HTTPS_PROXY: 'http://127.0.0.1:8080',
      NODE_USE_ENV_PROXY: '1',
      no_proxy: 'localhost   *.xmemo.dev'
    }),
    false
  );
  assert.equal(
    isProxyEnvActive({
      HTTPS_PROXY: 'not-a-valid-url',
      NODE_USE_ENV_PROXY: '1'
    }),
    false
  );
  assert.equal(supportsNodeEnvProxy('22.20.0'), false);
  assert.equal(supportsNodeEnvProxy('22.21.0'), true);
  assert.equal(supportsNodeEnvProxy('24.0.0'), true);
});

test('Phase 4B: Kiro default OAuth scopes include memory:read, memory:write, and knowledge:read', () => {
  const kiro = getClient('kiro');
  assert.ok(kiro);
  const parsed = JSON.parse(kiro.mcp.buildSnippet('https://xmemo.dev/mcp', null));
  assert.deepEqual(parsed.mcpServers.XMemo.oauth.oauthScopes, ['memory:read', 'memory:write', 'knowledge:read']);
});

test('Phase 4B: stdio-server handles 202 Accepted notifications without cooldown, -32600 invalid JSON-RPC, and -32800 cancellation', async () => {
  let toolCallDelayMs = 0;
  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += String(chunk); });
    req.on('end', () => {
      const msg = JSON.parse(body);
      if (msg.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      if (msg.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': 'sess-123' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'mock', version: '1.0.0' } }
        }));
        return;
      }
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'ok' }] } }));
      }, toolCallDelayMs);
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const upstreamOrigin = `http://127.0.0.1:${upstream.address().port}`;

  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const responses = [];
  let outBuf = '';
  stdout.on('data', (chunk) => {
    outBuf += String(chunk);
    const lines = outBuf.split('\n');
    outBuf = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim()) responses.push(JSON.parse(line));
    }
  });

  const serverPromise = startStdioServer(
    {
      XMEMO_KEY: 'mos_stdio_test_token_123',
      XMEMO_URL: `${upstreamOrigin}/mcp`,
      XMEMO_TRUSTED_ORIGIN: upstreamOrigin
    },
    { stdin, stdout, stderr }
  );

  try {
    // 1. Invalid JSON-RPC object -> -32600
    stdin.write(`${JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'ping' })}\n`);
    // 2. initialize + 202 notification + immediate tools/call (must NOT hit 2s cooldown!)
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} })}\n`);
    await new Promise((r) => setTimeout(r, 60));
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    await new Promise((r) => setTimeout(r, 40));
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'recall' } })}\n`);
    await new Promise((r) => setTimeout(r, 80));

    // 3. Slow request cancelled via notifications/cancelled -> -32800
    toolCallDelayMs = 500;
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'slow' } })}\n`);
    await new Promise((r) => setTimeout(r, 25));
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 4 } })}\n`);
    await new Promise((r) => setTimeout(r, 80));

    stdin.end();
    await serverPromise;

    const invalidResp = responses.find((r) => r.id === 1);
    assert.equal(invalidResp?.error?.code, -32600);

    const immediateAfter202 = responses.find((r) => r.id === 3);
    assert.ok(immediateAfter202?.result, '202 Accepted notification must not trigger 2s cooldown');

    const cancelledResp = responses.find((r) => r.id === 4);
    assert.equal(cancelledResp?.error?.code, -32800);
  } finally {
    await new Promise((r) => upstream.close(r));
  }
});

test('Phase 4C: Skill Claim formal_token handoff preserves origin, egress blocks whitespace/self-bind/cross-origin, and skillEndpointUrl keeps subpaths', async () => {
  // 1. Subpath preservation
  const built = skillEndpointUrl('https://corp.example/xmemo/', '/v1/recall?query=hello&limit=5');
  assert.equal(built.toString(), 'https://corp.example/xmemo/v1/recall?query=hello&limit=5');

  // 2. Reject internal whitespace/control chars in Bearer header and saveToken
  assert.throws(
    () => assertEgressSecurity('Bearer tok_with space', new URL('https://xmemo.dev/v1/recall')),
    /Invalid Authorization header format/
  );
  await assert.rejects(
    () => saveToken('bad\ntoken', { origin: 'https://xmemo.dev' }, { allowPlaintext: true }),
    /whitespace or control characters/
  );

  // 3. Bound token cannot be sent to a different origin even if XMEMO_TRUSTED_ORIGIN matches target,
  // and custom origin cannot self-authorize without XMEMO_TRUSTED_ORIGIN
  registerBoundTokenOrigin('mos_bound_tok_99', 'https://corp-a.example');
  assert.throws(
    () => configureEgressRequest(
      {},
      'Bearer mos_bound_tok_99',
      new URL('https://corp-b.example/v1/recall'),
      { XMEMO_TRUSTED_ORIGIN: 'https://corp-b.example' }
    ),
    /bound to https:\/\/corp-a\.example/
  );
  assert.throws(
    () => configureEgressRequest(
      {},
      'Bearer mos_bound_tok_99',
      new URL('https://corp-a.example/v1/recall'),
      { XMEMO_TRUSTED_ORIGIN: '' }
    ),
    /XMEMO_TRUSTED_ORIGIN/
  );

  // 4. claimStatus formal_token handoff preserves credential origin on disk
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-p4-claim-'));
  const prevHome = process.env.HOME;
  const prevUserProfile = process.env.USERPROFILE;
  const prevTrusted = process.env.XMEMO_TRUSTED_ORIGIN;
  const mockServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'claimed', formal_token: 'mos_formal_handed_off_123' }));
  });
  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
  const mockOrigin = `http://127.0.0.1:${mockServer.address().port}`;

  try {
    process.env.HOME = tempHome;
    process.env.USERPROFILE = tempHome;
    process.env.XMEMO_TRUSTED_ORIGIN = mockOrigin;
    registerBoundTokenOrigin('mos_temp_tok_1', mockOrigin);

    await claimStatus(
      mockOrigin,
      {
        token: 'mos_temp_tok_1',
        credential_type: 'temporary',
        agent_id: 'agent_1',
        origin: mockOrigin,
        storage: 'plaintext-user-file',
        plaintext_storage_consent: true
      },
      { allowPlaintext: true, timeoutMs: 5000 }
    );

    const saved = JSON.parse(
      await fs.readFile(path.join(tempHome, '.xmemo', 'skill-credentials.json'), 'utf8')
    );
    assert.equal(saved.token, 'mos_formal_handed_off_123');
    assert.equal(saved.credential_type, 'formal');
    assert.equal(saved.origin, mockOrigin);
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevUserProfile;
    if (prevTrusted === undefined) delete process.env.XMEMO_TRUSTED_ORIGIN; else process.env.XMEMO_TRUSTED_ORIGIN = prevTrusted;
    await new Promise((r) => mockServer.close(r));
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test('Phase 4C/4D: skill-installer multi-level symlink ancestor guard, check-js tokenizer/JSON-attr, semver prerelease, and smoke parser', async () => {
  // 1. Multi-level symlink ancestor in assertSafeTarget
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-p4-inst-'));
  try {
    const pkgRoot = path.join(tempRoot, 'pkg');
    const sourceDir = path.join(pkgRoot, 'skill');
    const outsideDir = path.join(tempRoot, 'outside');
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    const symlinkIntoPkg = path.join(outsideDir, 'link-to-pkg');
    let symlinkCreated = false;
    try {
      await fs.symlink(pkgRoot, symlinkIntoPkg, process.platform === 'win32' ? 'junction' : 'dir');
      symlinkCreated = true;
    } catch {}
    if (symlinkCreated) {
      const deepNonExistentTarget = path.join(symlinkIntoPkg, 'nested', 'deep', 'target');
      assert.throws(
        () => assertSafeTarget(pkgRoot, sourceDir, deepNonExistentTarget, { cwd: outsideDir }),
        /package root/i
      );
    }

    // 2. check-js: obj.return / 2 followed by import is NOT swallowed as a regex literal
    const trickySource = [
      'const obj = { return: 10 };',
      'const half = obj.return / 2;',
      "import data from './sample.json';",
      'export const out = half + (data ? 1 : 0);'
    ].join('\n');
    const tokens = tokenizeJs(trickySource);
    assert.equal(tokens.some((t) => t.type === 'regex'), false);

    const modDir = path.join(tempRoot, 'esm-check');
    await fs.mkdir(modDir, { recursive: true });
    const jsonFile = path.join(modDir, 'sample.json');
    const jsBad = path.join(modDir, 'bad.mjs');
    const jsGood = path.join(modDir, 'good.mjs');
    await fs.writeFile(jsonFile, '{"ok":true}\n', 'utf8');
    await fs.writeFile(jsBad, trickySource, 'utf8');
    await fs.writeFile(
      jsGood,
      "import data from './sample.json' with { type: 'json' };\nexport default data;\n",
      'utf8'
    );
    const badErrors = await verifyEsmModuleGraph([jsBad], { rootDir: modDir });
    assert.equal(badErrors.length, 1);
    assert.match(badErrors[0], /requires `with \{ type: 'json' \}`/);
    const goodErrors = await verifyEsmModuleGraph([jsGood], { rootDir: modDir });
    assert.deepEqual(goodErrors, []);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }

  // 3. SemVer numeric prerelease comparison (alpha.2 < alpha.10)
  assert.ok(compareSemver('1.0.0-alpha.2', '1.0.0-alpha.10') < 0);
  assert.ok(compareSemver('1.0.0-alpha.10', '1.0.0-alpha.2') > 0);

  // 4. Smoke test CLI rejects unknown flags and supports --url alias
  assert.throws(() => parseSmokeArgs(['--bogus-flag']), /Unknown option: --bogus-flag/);
  assert.equal(parseSmokeArgs(['--url', 'http://127.0.0.1:9876']).baseUrl, 'http://127.0.0.1:9876');
});
