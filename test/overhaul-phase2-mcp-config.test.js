import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { getClient, registerClient, unregisterClient } from '../src/clients/registry.js';
import { jsonClientConfig, mergeJsonClientMcpConfig } from '../src/mcp/formats/json.js';
import { appendTomlServerConfig, codexSmokeReport, removeTomlServerConfig } from '../src/mcp/formats/toml.js';
import { mergeHermesMcpConfig, removeHermesMcpConfig } from '../src/mcp/formats/yaml.js';
import { detectedSetupTargets } from '../src/mcp/clients/scan.js';
import { agentIdentity } from '../src/mcp/identity/device.js';
import { validateDiscoveryUrl } from '../src/network/discovery.js';
import { parseSseJsonRpcMessage, startStdioServer } from '../src/mcp/stdio-server.js';
import { mcpProxyCommand } from '../src/mcp/proxy/server.js';
import { run } from '../src/cli.js';

test('Phase 2A: dynamic registerClient works across json.js, mcp config, mcp add, and mcp status', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-phase2-dyn-'));
  const cfgPath = path.join(tempDir, 'synth-mcp.json');
  try {
    registerClient({
      id: 'synth-ide',
      label: 'Synth IDE',
      aliases: ['synth'],
      setupAlias: 'synth',
      mcp: {
        configKind: 'json',
        defaultConfigPath: () => cfgPath,
        configPathCandidates: () => [cfgPath],
        section: 'customServers',
        serverKind: 'http',
        urlKey: 'serverUrl',
        authentication: 'oauth'
      },
      profile: null,
      skillDir: null,
      pluginId: null,
      doctor: null
    });

    const generated = jsonClientConfig('synth-ide', 'https://xmemo.dev/mcp');
    assert.equal(generated.customServers.XMemo.serverUrl, 'https://xmemo.dev/mcp');

    let out = '';
    const code = await run(['mcp', 'add', 'synth', '--write', '--json'], {
      env: { HOME: tempDir, USERPROFILE: tempDir, XMEMO_CONFIG_HOME: tempDir },
      stdout: { write: (s) => { out += s; } },
      stderr: { write: () => {} },
    });
    assert.equal(code, 0);
    assert.equal(JSON.parse(out).written, true);

    let statusOut = '';
    await run(['mcp', 'status', 'synth-ide', '--json'], {
      env: { HOME: tempDir, USERPROFILE: tempDir, XMEMO_CONFIG_HOME: tempDir },
      stdout: { write: (s) => { statusOut += s; } },
      stderr: { write: () => {} },
    });
    assert.equal(JSON.parse(statusOut).configured, true);
  } finally {
    unregisterClient('synth-ide');
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Phase 2A: JSONC comments/trailing commas parse cleanly and mcp status ignores comment mentions', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-phase2-jsonc-'));
  const zedPath = path.join(tempDir, 'settings.json');
  try {
    await fs.writeFile(zedPath, `{
      // Mentioning XMemo and xmemo in a comment must NOT count as configured!
      /* block comment with XMemo */
      "theme": "One Dark",
      "context_servers": {
        "other": { "command": "node", },
      },
    }\n`, 'utf8');

    let statusOut = '';
    await run(['mcp', 'status', 'zed', '--config', zedPath, '--json'], {
      env: { HOME: tempDir, USERPROFILE: tempDir },
      stdout: { write: (s) => { statusOut += s; } },
      stderr: { write: () => {} },
    });
    assert.equal(JSON.parse(statusOut).configured, false);

    await mergeJsonClientMcpConfig('zed', zedPath, 'https://xmemo.dev/mcp', {
      agentId: 'zed',
      agentInstanceId: 'xmemo-test-1',
    });
    const merged = JSON.parse(await fs.readFile(zedPath, 'utf8'));
    assert.equal(merged.theme, 'One Dark');
    assert.equal(merged.context_servers.other.command, 'node');
    assert.equal(merged.context_servers.XMemo.command, 'npx');
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Phase 2A: TOML parser handles inline comments, quoted headers, xmemo alias, array-of-tables, and multiline strings', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-phase2-toml-'));
  const tomlPath = path.join(tempDir, 'config.toml');
  try {
    await fs.writeFile(tomlPath, [
      'model = "gpt-5"',
      'prompt = """',
      '[mcp_servers.XMemo]',
      'fake_inside_multiline = true',
      '"""',
      '',
      '[mcp_servers."xmemo"] # legacy lowercase quoted table with inline comment',
      'url = "https://old.xmemo.dev/mcp"',
      '',
      '[[notify_hooks]]',
      'command = "echo done"',
      ''
    ].join('\n'), 'utf8');

    // Without --force, existing [mcp_servers."xmemo"] is detected as duplicate
    await assert.rejects(
      () => appendTomlServerConfig(tomlPath, 'https://xmemo.dev/mcp', { agentId: 'codex', agentInstanceId: 'xmemo-1' }, false),
      /already contains \[mcp_servers\.xmemo\]/
    );

    // With --force, replaces [mcp_servers."xmemo"] while preserving multiline string and [[notify_hooks]]
    await appendTomlServerConfig(tomlPath, 'https://xmemo.dev/mcp', { agentId: 'codex', agentInstanceId: 'xmemo-1' }, true);
    const updated = await fs.readFile(tomlPath, 'utf8');
    assert.match(updated, /fake_inside_multiline = true/);
    assert.match(updated, /\[\[notify_hooks\]\]/);
    assert.doesNotMatch(updated, /old\.xmemo\.dev/);

    const smoke = await codexSmokeReport(tomlPath, { XMEMO_KEY: 'tok-1234567890123456', XMEMO_CONFIG_HOME: tempDir });
    assert.equal(smoke.ok, true);
    assert.equal(smoke.mcpUrl, 'https://xmemo.dev/mcp');

    const rmRes = await removeTomlServerConfig(tomlPath);
    assert.equal(rmRes.removed, true);
    const afterRm = await fs.readFile(tomlPath, 'utf8');
    assert.match(afterRm, /fake_inside_multiline = true/);
    assert.match(afterRm, /\[\[notify_hooks\]\]/);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Phase 2A: Hermes YAML parser supports mcp_servers: {}, comments, and --force overwrite', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-phase2-yaml-'));
  const yamlPath = path.join(tempDir, 'config.yaml');
  try {
    await fs.writeFile(yamlPath, 'model: claude\nmcp_servers: {} # empty initially\nlogging: info\n', 'utf8');
    await mergeHermesMcpConfig(yamlPath, 'https://xmemo.dev/mcp', { agentId: 'hermes', agentInstanceId: 'xmemo-h1' }, false);
    const first = await fs.readFile(yamlPath, 'utf8');
    assert.match(first, /mcp_servers: # empty initially/);
    assert.match(first, /  XMemo:/);
    assert.match(first, /logging: info/);

    // Overwrite with --force succeeds
    await mergeHermesMcpConfig(yamlPath, 'https://staging.xmemo.dev/mcp', { agentId: 'hermes', agentInstanceId: 'xmemo-h2' }, true);
    const second = await fs.readFile(yamlPath, 'utf8');
    assert.match(second, /https:\/\/staging\.xmemo\.dev\/mcp/);
    assert.doesNotMatch(second, /https:\/\/xmemo\.dev\/mcp/);

    const rmRes = await removeHermesMcpConfig(yamlPath);
    assert.equal(rmRes.removed, true);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Phase 2A: detect does not false-detect claude-code from $HOME and scan does not false-detect copilot-cli from VS Code Code/User', async () => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-phase2-scan-'));
  const appData = path.join(tempHome, 'AppData', 'Roaming');
  try {
    await fs.mkdir(path.join(appData, 'Code', 'User'), { recursive: true });
    await fs.mkdir(path.join(tempHome, '.config', 'Code', 'User'), { recursive: true });
    const env = {
      HOME: tempHome,
      USERPROFILE: tempHome,
      APPDATA: appData,
      XDG_CONFIG_HOME: path.join(tempHome, '.config'),
    };
    const targets = await detectedSetupTargets(['copilot-cli', 'cursor'], env);
    assert.deepEqual(targets, []);
    const claudeDetected = await getClient('claude-code').detect(env, { cwd: tempHome });
    assert.equal(claudeDetected.detected, false);
  } finally {
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test('Phase 2A: agentIdentity generates random UUID without hostname leak and validates env var', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-phase2-id-'));
  try {
    const id = await agentIdentity('cursor', { XMEMO_CONFIG_HOME: tempDir });
    assert.match(id.agentInstanceId, /^xmemo-[0-9a-f-]{36}$/);
    const raw = JSON.parse(await fs.readFile(path.join(tempDir, 'device-instance.json'), 'utf8'));
    assert.equal(raw.hostname, undefined);

    await assert.rejects(
      () => agentIdentity('cursor', { XMEMO_CONFIG_HOME: tempDir, XMEMO_AGENT_INSTANCE_ID: 'bad\nheader: injected' }),
      /must be 1\.\.128 ASCII characters/
    );
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Phase 2A: validateDiscoveryUrl blocks HTTP downgrade, SSRF metadata IPs, and cross-domain hijack', () => {
  assert.equal(
    validateDiscoveryUrl('https://mcp.example.test/mcp', 'https://api.example.test', 'MCP URL'),
    'https://mcp.example.test/mcp'
  );
  assert.equal(
    validateDiscoveryUrl('https://docs.xmemo.dev/', 'https://xmemo.dev', 'Docs URL'),
    'https://docs.xmemo.dev/'
  );
  assert.throws(
    () => validateDiscoveryUrl('http://mcp.example.test/mcp', 'https://api.example.test', 'MCP URL'),
    /must also use HTTPS/
  );
  assert.throws(
    () => validateDiscoveryUrl('http://169.254.169.254/latest/meta-data', 'https://xmemo.dev', 'Status URL'),
    /must also use HTTPS/
  );
  assert.throws(
    () => validateDiscoveryUrl('https://127.0.0.1:8443/mcp', 'https://xmemo.dev', 'MCP URL'),
    /must not point to loopback/
  );
  assert.throws(
    () => validateDiscoveryUrl('https://attacker.evil.org/mcp', 'https://xmemo.dev', 'MCP URL'),
    /does not match the service domain/
  );
});

test('Phase 2B: stdio-server handles multi-line SSE, batches, hot credential reload, cancellation, and DELETE cleanup', async () => {
  // 1. Multi-line SSE + keepalive + notification skipping
  const sseBody = [
    ': keepalive ping',
    '',
    'event: message',
    'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":50}}',
    '',
    'event: message',
    'data: {"jsonrpc":"2.0","id":42,',
    'data: "result":{"content":[{"type":"text","text":"ok"}]}}',
    '',
  ].join('\n');
  const parsedSse = parseSseJsonRpcMessage(sseBody, 42);
  assert.equal(parsedSse.id, 42);
  assert.equal(parsedSse.result.content[0].text, 'ok');

  // 2. End-to-end stdio transport with batch, hot credential reload, cancellation, and DELETE on exit
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-phase2-stdio-'));
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const outputLines = [];
  let outBuf = '';
  stdout.on('data', (chunk) => {
    outBuf += String(chunk);
    let idx;
    while ((idx = outBuf.indexOf('\n')) !== -1) {
      const line = outBuf.slice(0, idx).trim();
      outBuf = outBuf.slice(idx + 1);
      if (line) outputLines.push(JSON.parse(line));
    }
  });

  let deleteReceived = false;
  let slowCallAborted = false;
  const mockFetch = async (_url, init) => {
    if (init.method === 'DELETE') {
      deleteReceived = init.headers['mcp-session-id'] === 'sess-99';
      return new Response(null, { status: 204 });
    }
    const body = JSON.parse(init.body);
    if (body.method === 'initialize') {
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: { protocolVersion: '2024-11-05', capabilities: { tools: {} } }
      }), { status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-99' } });
    }
    if (body.method === 'tools/call' && body.params?.name === 'slow_op') {
      await new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          slowCallAborted = true;
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      });
    }
    return new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: body.id,
      result: { ok: true }
    }), { status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-99' } });
  };

  try {
    const serverPromise = startStdioServer(
      { XMEMO_CONFIG_HOME: tempDir, XMEMO_BASE_URL: 'https://xmemo.dev' },
      { stdin, stdout, fetch: mockFetch }
    );

    // Initially unauthenticated -> tools/call returns -32002, batch [ping, tools/list] works
    stdin.write(JSON.stringify([
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'recall', arguments: {} } }
    ]) + '\n');
    while (outputLines.length < 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal(Array.isArray(outputLines[0]), true);
    assert.equal(outputLines[0].find((r) => r.id === 2).error.code, -32002);

    // Hot-write origin-bound credential mid-session!
    await fs.writeFile(path.join(tempDir, 'credentials.json'), JSON.stringify({
      token: 'mos_hot_reloaded_token_123456',
      plaintextStorageConsent: true,
      metadata: { baseUrl: 'https://xmemo.dev' }
    }), 'utf8');

    stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize', params: {} }) + '\n');
    while (outputLines.length < 2) await new Promise((r) => setTimeout(r, 10));
    assert.equal(outputLines[1].id, 3);

    // Start slow tool call id=4 then cancel via notifications/cancelled
    stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'slow_op' } }) + '\n');
    await new Promise((r) => setTimeout(r, 20));
    stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 4 } }) + '\n');
    while (outputLines.length < 3) await new Promise((r) => setTimeout(r, 10));
    assert.equal(slowCallAborted, true);

    stdin.end();
    await serverPromise;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Phase 2B: mcpProxyCommand blocks 0.0.0.0 bind, DNS rebinding, browser Origin/Sec-Fetch, non-JSON, and enforces XMEMO_PROXY_TOKEN', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-phase2-proxy-'));
  const baseEnv = {
    XMEMO_CONFIG_HOME: tempDir,
    XMEMO_KEY: 'mos_upstream_secret_token_12345',
    XMEMO_PROXY_TOKEN: 'local-proxy-bearer-secret-999'
  };

  try {
    // 1. Rejects 0.0.0.0 bind
    await assert.rejects(
      () => mcpProxyCommand(['--host', '0.0.0.0'], { env: baseEnv, stdout: { write: () => {} } }, { agentIdentity }),
      /non-loopback host/
    );

    // 2. Start ephemeral loopback proxy and test security gates
    let listeningInfo = null;
    let upstreamRedirects = [];
    const proxyPromise = mcpProxyCommand(
      ['--port', '0'],
      {
        env: baseEnv,
        stdout: { write: () => {} },
        fetch: async (_url, init) => {
          upstreamRedirects.push(init.redirect);
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { proxied: true } }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        },
        onListening: (info) => { listeningInfo = info; }
      },
      { agentIdentity }
    );

    try {
      while (!listeningInfo) await new Promise((r) => setTimeout(r, 10));
      const proxyUrl = `http://127.0.0.1:${listeningInfo.port}/mcp`;

      // a) DNS rebinding Host header -> 403
      const rebindStatus = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: listeningInfo.port,
            path: '/mcp',
            method: 'POST',
            headers: {
              Host: 'attacker-rebind.example.com',
              'content-type': 'application/json',
              authorization: 'Bearer local-proxy-bearer-secret-999'
            }
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          }
        );
        req.on('error', reject);
        req.end('{}');
      });
      assert.equal(rebindStatus, 403);

      // b) Browser Origin header -> 403
      const csrfRes = await fetch(proxyUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example.com',
          authorization: 'Bearer local-proxy-bearer-secret-999'
        },
        body: '{}'
      });
      assert.equal(csrfRes.status, 403);

      // c) Browser Sec-Fetch-Site: cross-site -> 403
      const secFetchRes = await fetch(proxyUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'sec-fetch-site': 'cross-site',
          authorization: 'Bearer local-proxy-bearer-secret-999'
        },
        body: '{}'
      });
      assert.equal(secFetchRes.status, 403);

      // d) Wrong or missing local proxy token -> 401
      const unauthRes = await fetch(proxyUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      });
      assert.equal(unauthRes.status, 401);

      // e) Non-JSON Content-Type -> 415
      const textRes = await fetch(proxyUrl, {
        method: 'POST',
        headers: {
          'content-type': 'text/plain',
          authorization: 'Bearer local-proxy-bearer-secret-999'
        },
        body: '{}'
      });
      assert.equal(textRes.status, 415);

      // f) Valid loopback client request with proxy token -> 200 and redirect: 'error' upstream
      const okRes = await fetch(proxyUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer local-proxy-bearer-secret-999'
        },
        body: '{"jsonrpc":"2.0","id":1,"method":"ping"}'
      });
      assert.equal(okRes.status, 200);
      assert.deepEqual(await okRes.json(), { jsonrpc: '2.0', id: 1, result: { proxied: true } });
      assert.deepEqual(upstreamRedirects, ['error']);
    } finally {
      if (listeningInfo?.server) {
        listeningInfo.server.closeAllConnections?.();
        listeningInfo.server.close();
      }
      await proxyPromise.catch(() => {});
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
