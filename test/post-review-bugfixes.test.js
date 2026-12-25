import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { run } from '../src/cli.js';
import { getClient } from '../src/clients/registry.js';
import { profileInstallResult, profileUninstallResult } from '../src/config/profile.js';
import { spawnSafeProcess } from '../src/core/runtime.js';
import { mergeJsonClientMcpConfig } from '../src/mcp/formats/json.js';
import { appendTomlServerConfig, inlineTomlMcpServerName, removeTomlServerConfig } from '../src/mcp/formats/toml.js';
import { mergeHermesMcpConfig, removeHermesMcpConfig } from '../src/mcp/formats/yaml.js';
import { defaultHermesConfigPath } from '../src/mcp/identity/paths.js';
import { startStdioServer } from '../src/mcp/stdio-server.js';
import { readStoredCredential } from '../src/network/auth.js';
import { baseUrlOption, environmentBaseUrl } from '../src/network/base-url.js';
import { validateDiscoveryUrl } from '../src/network/discovery.js';
import { sanitizeHeaderValue } from '../src/network/http.js';
import { getPlugin } from '../src/plugins/registry.js';
import { sanitizeSensitiveValue } from '../src/shared/origin-guard.js';

async function tempDir(prefix) {
  return await fs.mkdtemp(path.join(os.tmpdir(), `xmemo-review-${prefix}-`));
}

test('discovery: DNS names starting with fc/fd are not mistaken for IPv6 unique-local addresses', () => {
  for (const host of ['fd.xmemo.dev', 'fcdn.xmemo.dev', 'fdocs.xmemo.dev']) {
    assert.equal(validateDiscoveryUrl(`https://${host}/guide`, 'https://xmemo.dev'), `https://${host}/guide`);
  }
  for (const literal of ['[fd00::1]', '[fc00::abcd]', '[fe80::1]']) {
    assert.throws(
      () => validateDiscoveryUrl(`https://${literal}/guide`, 'https://xmemo.dev'),
      /loopback or private IPs/
    );
  }
});

test('base URL: empty or blank environment variables fall through to the next source', () => {
  assert.equal(baseUrlOption([], { XMEMO_BASE_URL: '' }), 'https://xmemo.dev');
  assert.equal(baseUrlOption([], { XMEMO_BASE_URL: '   ', XMEMO_URL: '' }), 'https://xmemo.dev');
  assert.equal(baseUrlOption([], { XMEMO_BASE_URL: '', XMEMO_URL: 'https://a.example' }), 'https://a.example');
  assert.equal(baseUrlOption([], { XMEMO_BASE_URL: 'https://b.example', XMEMO_URL: 'https://a.example' }), 'https://b.example');
  assert.equal(baseUrlOption(['--base-url', 'https://c.example'], { XMEMO_BASE_URL: 'https://b.example' }), 'https://c.example');
  assert.equal(environmentBaseUrl({}), null);
  assert.equal(environmentBaseUrl({ MEMORY_OS_URL: 'https://legacy.example' }), 'https://legacy.example');
});

test('spawnSafeProcess: a child terminated by a signal is reported as a failure', { skip: process.platform === 'win32' }, async () => {
  const killed = await spawnSafeProcess('sh', ['-c', 'kill -KILL $$'], { env: process.env });
  assert.notEqual(killed.code, 0);
  assert.equal(killed.signal, 'SIGKILL');

  const clean = await spawnSafeProcess('sh', ['-c', 'exit 0'], { env: process.env });
  assert.equal(clean.code, 0);
  assert.equal('signal' in clean, false);
});

test('stored credential: a non-object credentials file is treated as empty instead of crashing', async () => {
  const configHome = await tempDir('cred');
  try {
    for (const content of ['null\n', '[]\n', '"text"\n', '42\n']) {
      await fs.writeFile(path.join(configHome, 'credentials.json'), content);
      const credential = await readStoredCredential({ XMEMO_CONFIG_HOME: configHome });
      assert.equal(credential.token, null);
      assert.deepEqual(credential.metadata, {});
    }
  } finally {
    await fs.rm(configHome, { recursive: true, force: true });
  }
});

test('profile install/uninstall: blank-line runs outside the XMemo section are preserved', async () => {
  const dir = await tempDir('profile');
  try {
    const target = path.join(dir, 'AGENTS.md');
    const userText = '# Rules\n\n```python\ndef a():\n    pass\n\n\n\ndef b():\n    pass\n```\n';
    const options = { write: true, cwd: dir, env: { HOME: dir, USERPROFILE: dir } };
    await fs.writeFile(target, userText);
    await profileInstallResult('codex', target, options);
    const installed = await fs.readFile(target, 'utf8');
    assert.ok(installed.startsWith(userText));

    // An outdated section forces the replace path, which used to collapse
    // every blank-line run in the file.
    await fs.writeFile(target, `${installed.replace('Before non-trivial work', 'Before any work')}\n\n\nTrailing notes\n`);
    const upgraded = await profileInstallResult('codex', target, options);
    assert.equal(upgraded.changed, true);
    const afterUpgrade = await fs.readFile(target, 'utf8');
    assert.ok(afterUpgrade.startsWith(userText), 'user content before the section must be byte-identical');
    assert.match(afterUpgrade, /Before non-trivial work/);
    assert.ok(afterUpgrade.endsWith('_End of the XMemo memory section._\n\nTrailing notes\n'), 'seam after the section is capped at one blank line');

    await profileUninstallResult('codex', target, options);
    const afterUninstall = await fs.readFile(target, 'utf8');
    assert.ok(afterUninstall.startsWith(userText), 'uninstall must not rewrite user content');
    assert.doesNotMatch(afterUninstall, /XMemo memory/);
    assert.ok(afterUninstall.endsWith('```\n\nTrailing notes\n'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// MCP stdio server, config writers, and command-level fixes
// ---------------------------------------------------------------------------

function makeIo(fetchImpl, env = {}, extra = {}) {
  let stdout = '';
  let stderr = '';
  return {
    io: {
      env: { XMEMO_KEY: 'review-test-token-value', XMEMO_BASE_URL: 'https://api.example.test', ...env },
      cwd: extra.cwd ?? os.tmpdir(),
      fetch: fetchImpl ?? (async () => { throw new Error('Unexpected network call'); }),
      stdin: Readable.from([]),
      stdout: { write: (chunk) => { stdout += String(chunk); } },
      stderr: { write: (chunk) => { stderr += String(chunk); } }
    },
    out: () => stdout,
    err: () => stderr
  };
}

async function runStdio(messages, { env, fetch: fetchImpl }) {
  const lines = [];
  await startStdioServer(env, {
    stdin: Readable.from(messages.map((message) => `${JSON.stringify(message)}\n`)),
    stdout: { write: (chunk) => { lines.push(...String(chunk).split('\n').filter(Boolean)); } },
    fetch: fetchImpl
  });
  return lines.map((line) => JSON.parse(line));
}

const jsonRpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });

test('sanitizeHeaderValue keeps header values ASCII so fetch never rejects the request', () => {
  assert.equal(sanitizeHeaderValue('张三的MacBook'), '%E5%BC%A0%E4%B8%89%E7%9A%84MacBook');
  assert.equal(sanitizeHeaderValue('  plain label\r\nX-Injected: 1 '), 'plain label X-Injected: 1');
  assert.equal(sanitizeHeaderValue(undefined), '');
  const capped = sanitizeHeaderValue('中'.repeat(100), 32);
  assert.ok(capped.length <= 32);
  assert.equal(capped.length % 9, 0, 'a percent-encoded character is never cut in half');
  assert.doesNotThrow(() => new Headers({ 'x-test': sanitizeHeaderValue('Zoë \ud83d lone surrogate') }));
});

test('stdio server: a token that cannot be a header value never reaches fetch or the client', async () => {
  let calls = 0;
  const secret = 'tok-SECRETSECRET\nSECRET1234';
  const responses = await runStdio([jsonRpc(1, 'initialize'), jsonRpc(2, 'tools/call', { name: 'recall', arguments: {} })], {
    env: { XMEMO_KEY: secret, XMEMO_CONFIG_HOME: await tempDir('stdio-token') },
    fetch: async () => { calls += 1; return new Response('{}'); }
  });
  assert.equal(calls, 0);
  assert.equal(responses[1].error.code, -32002);
  assert.doesNotMatch(JSON.stringify(responses), /SECRET/);
});

test('stdio server: an unparseable credential file degrades to static discovery without echoing its content', async () => {
  const configHome = await tempDir('stdio-cred');
  try {
    await fs.writeFile(path.join(configHome, 'credentials.json'), '{"token": tok-SECRETSECRETSECRET1234,');
    const responses = await runStdio([
      jsonRpc(1, 'initialize'),
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      jsonRpc(2, 'tools/list'),
      jsonRpc(3, 'tools/call', { name: 'recall', arguments: {} })
    ], { env: { XMEMO_CONFIG_HOME: configHome }, fetch: async () => { throw new Error('no network expected'); } });
    assert.equal(responses.length, 3, 'the notification is not answered');
    assert.ok(responses[0].result.serverInfo);
    assert.ok(responses[1].result.tools.length > 0);
    assert.equal(responses[2].error.code, -32002);
    assert.match(responses[2].error.message, /credentials\.json/);
    assert.doesNotMatch(JSON.stringify(responses), /SECRETSECRET/);
  } finally {
    await fs.rm(configHome, { recursive: true, force: true });
  }
});

test('stdio server: tools/call re-establishes an expired remote session and replays the call once', async () => {
  const upstream = [];
  let sessionCounter = 0;
  const validSessions = new Set();
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    const session = init.headers['mcp-session-id'] ?? null;
    upstream.push({ method: body.method, session });
    if (body.method === 'initialize') {
      const id = `S${sessionCounter += 1}`;
      validSessions.add(id);
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05', capabilities: {} } }), {
        headers: { 'content-type': 'application/json', 'mcp-session-id': id }
      });
    }
    if (body.id === undefined) return new Response(null, { status: 202 });
    if (!session || !validSessions.has(session)) return new Response('{}', { status: session ? 404 : 400 });
    if (body.method === 'tools/call' && body.params?.name === 'expire') {
      validSessions.delete(session);
      return new Response('{}', { status: 404 });
    }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [] } }), { headers: { 'content-type': 'application/json' } });
  };
  const responses = await runStdio([
    jsonRpc(1, 'initialize'),
    jsonRpc(2, 'tools/call', { name: 'recall', arguments: {} }),
    jsonRpc(3, 'tools/call', { name: 'expire', arguments: {} }),
    jsonRpc(4, 'tools/call', { name: 'recall', arguments: {} })
  ], { env: { XMEMO_KEY: 'review-test-token-value', XMEMO_BASE_URL: 'https://xmemo.dev', XMEMO_CONFIG_HOME: await tempDir('stdio-session') }, fetch: fetchImpl });
  assert.deepEqual(responses[1].result, { content: [] });
  assert.equal(responses[2].error.code, -32603, 'the expiring call itself still fails after one replay');
  assert.deepEqual(responses[3].result, { content: [] }, 'the next call runs on a fresh session');
  assert.equal(JSON.stringify(responses).includes('_sessionExpired'), false);
  const lastCall = upstream.filter((entry) => entry.method === 'tools/call').at(-1);
  assert.ok(lastCall.session && lastCall.session !== 'S1');
});

test('stdio server: an empty remote body for a request with an id still yields a response', async () => {
  const responses = await runStdio([jsonRpc(7, 'custom/method')], {
    env: { XMEMO_KEY: 'review-test-token-value', XMEMO_BASE_URL: 'https://xmemo.dev', XMEMO_CONFIG_HOME: await tempDir('stdio-empty') },
    fetch: async (_url, init) => (JSON.parse(init.body).method === 'initialize'
      ? new Response(JSON.stringify({ jsonrpc: '2.0', id: '__probe__', result: {} }), { headers: { 'content-type': 'application/json' } })
      : new Response(null, { status: 202 }))
  });
  assert.equal(responses.length, 1);
  assert.equal(responses[0].id, 7);
  assert.equal(responses[0].error.code, -32603);
});

test('MCP config writers leave unrelated TOML/YAML content byte-identical', async () => {
  const dir = await tempDir('formats');
  try {
    const tomlPath = path.join(dir, 'config.toml');
    const tomlUser = 'instructions = """\npara one\n\n\n\npara two\n"""\n\n\n\n[other]\nx = 1\n';
    await fs.writeFile(tomlPath, `${tomlUser}\n[mcp_servers.XMemo]\nurl = "https://old.example/mcp"\n`);
    assert.deepEqual(await removeTomlServerConfig(tomlPath), { removed: true });
    assert.equal(await fs.readFile(tomlPath, 'utf8'), tomlUser);

    await fs.writeFile(tomlPath, `${tomlUser}\n[mcp_servers.XMemo]\nurl = "https://old.example/mcp"\n\n# about tui\n[tui]\ny = 2\n`);
    await appendTomlServerConfig(tomlPath, 'https://xmemo.dev/mcp', { agentId: 'codex', agentInstanceId: 'xmemo-1' }, false);
    const rewritten = await fs.readFile(tomlPath, 'utf8');
    assert.ok(rewritten.startsWith(`${tomlUser}\n# about tui\n[tui]\ny = 2\n`), rewritten);
    assert.match(rewritten, /\[mcp_servers\.XMemo\]\nurl = "https:\/\/xmemo\.dev\/mcp"/);

    const yamlPath = path.join(dir, 'config.yaml');
    const yamlUser = 'agent:\n  system_prompt: |\n    para one\n\n\n\n    para two\nmcp_servers:\n';
    await fs.writeFile(yamlPath, `${yamlUser}  XMemo:\n    command: npx\n  other:\n    command: foo\n`);
    assert.deepEqual(await removeHermesMcpConfig(yamlPath), { removed: true });
    assert.equal(await fs.readFile(yamlPath, 'utf8'), `${yamlUser}  other:\n    command: foo\n`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('MCP config writers refuse layouts that would produce duplicate keys', async () => {
  const dir = await tempDir('formats-dup');
  try {
    const tomlPath = path.join(dir, 'config.toml');
    const inline = '[mcp_servers]\nXMemo = { url = "https://xmemo.dev/mcp" }\n';
    await fs.writeFile(tomlPath, inline);
    assert.equal(inlineTomlMcpServerName(inline), 'XMemo');
    await assert.rejects(appendTomlServerConfig(tomlPath, 'https://xmemo.dev/mcp', { agentId: 'codex' }, false), /inline table or dotted key/);
    assert.equal(await fs.readFile(tomlPath, 'utf8'), inline);
    assert.deepEqual(await removeTomlServerConfig(tomlPath), { removed: false, reason: 'manual-edit-required' });
    assert.equal(inlineTomlMcpServerName('[mcp_servers.XMemo]\nurl = "x"\n\n[other]\nXMemo = 1\n'), undefined);

    for (const [name, head] of [['bom.yaml', '\uFEFFmcp_servers:'], ['quoted.yaml', '"mcp_servers":']]) {
      const yamlPath = path.join(dir, name);
      await fs.writeFile(yamlPath, `${head}\n  other:\n    command: foo\nmodel: x\n`);
      await mergeHermesMcpConfig(yamlPath, 'https://xmemo.dev/mcp', { agentId: 'hermes', agentInstanceId: 'xmemo-1' });
      const merged = await fs.readFile(yamlPath, 'utf8');
      assert.equal(merged.match(/mcp_servers"?:/g).length, 1, merged);
      assert.match(merged, /\n  XMemo:\n/);
      assert.match(merged, /\n  other:\n/);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('JSON MCP config: comments that a rewrite would drop are backed up first', async () => {
  const dir = await tempDir('jsonc');
  try {
    const configPath = path.join(dir, 'settings.json');
    const original = '// my editor settings\n{\n  "theme": "dark", // keep\n  "url": "https://example.test/a"\n}\n';
    await fs.writeFile(configPath, original);
    await mergeJsonClientMcpConfig('zed', configPath, 'https://xmemo.dev/mcp', { agentId: 'zed', agentInstanceId: 'xmemo-1' });
    assert.equal(await fs.readFile(`${configPath}.bak`, 'utf8'), original);
    assert.match(await fs.readFile(configPath, 'utf8'), /"theme": "dark"/);

    const strictPath = path.join(dir, 'strict.json');
    await fs.writeFile(strictPath, '{\n  "url": "https://example.test/a"\n}\n');
    await mergeJsonClientMcpConfig('zed', strictPath, 'https://xmemo.dev/mcp', { agentId: 'zed', agentInstanceId: 'xmemo-1' });
    await assert.rejects(fs.access(`${strictPath}.bak`), 'plain JSON (a URL is not a comment) needs no backup');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('mcp config prints TOML/YAML clients in their own format; mcp remove reports dry runs honestly', async () => {
  const home = await tempDir('mcp-cli');
  try {
    const env = { HOME: home, USERPROFILE: home, XMEMO_CONFIG_HOME: path.join(home, 'cfg'), XMEMO_BASE_URL: 'https://xmemo.dev' };
    for (const [client, format, marker] of [['hermes', 'yaml', /^mcp_servers:/m], ['grok', 'toml', /^\[mcp_servers\.XMemo\]/m]]) {
      const { io, out } = makeIo(null, env);
      assert.equal(await run(['mcp', 'config', '--client', client, '--json'], io), 0);
      const template = JSON.parse(out());
      assert.equal(template.snippetFormat, format);
      assert.equal(typeof template.snippet, 'string');
      assert.match(template.snippet, marker);
    }

    const codexConfig = path.join(home, 'config.toml');
    await fs.writeFile(codexConfig, '[mcp_servers.XMemo]\nurl = "https://xmemo.dev/mcp"\n');
    const preview = makeIo(null, env);
    assert.equal(await run(['mcp', 'remove', 'codex', '--config', codexConfig, '--dry-run'], preview.io), 0);
    assert.match(preview.out(), /Would remove MCP config/);
    assert.match(await fs.readFile(codexConfig, 'utf8'), /XMemo/);

    const flowConfig = path.join(home, 'config.yaml');
    await fs.writeFile(flowConfig, 'mcp_servers: {XMemo: {command: npx}}\n');
    const manual = makeIo(null, env);
    assert.equal(await run(['mcp', 'remove', 'hermes', '--config', flowConfig], manual.io), 1);
    assert.match(manual.err(), /cannot be edited automatically/);

    const port = makeIo(null, env);
    assert.equal(await run(['mcp', 'config', '--client', 'copilot-cli', '--port', '70000'], port.io), 2);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('service commands: an empty success body is reported as null data, not the transport wrapper', async () => {
  const { io, out } = makeIo(async () => new Response(null, { status: 204 }));
  assert.equal(await run(['memory', 'delete', 'm1', '--yes', '--json'], io), 0);
  const envelope = JSON.parse(out());
  assert.equal(envelope.ok, true);
  assert.equal(envelope.data, null);
});

test('memory restore: a missing memory is NOT_FOUND; only a missing route advises MCP', async () => {
  const notFound = makeIo(async () => new Response(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'Not found' } }), { status: 404 }));
  assert.equal(await run(['memory', 'restore', 'm1', '--yes', '--json'], notFound.io), 5);
  assert.equal(JSON.parse(notFound.out()).error.code, 'NOT_FOUND');

  const detail = makeIo(async () => new Response(JSON.stringify({ detail: 'Memory not found' }), { status: 404 }));
  assert.equal(await run(['memory', 'restore', 'm1', '--yes', '--json'], detail.io), 5);
  assert.equal(JSON.parse(detail.out()).error.code, 'NOT_FOUND');

  const noRoute = makeIo(async () => new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 }));
  assert.equal(await run(['memory', 'restore', 'm1', '--yes', '--json'], noRoute.io), 5);
  assert.equal(JSON.parse(noRoute.out()).error.code, 'REST_RESTORE_UNAVAILABLE');
});

test('memory list: --project=<name> is accepted and never returns sibling projects', async () => {
  const all = ['projects/demo/plan', 'projects/demo2/plan', 'projects/demo-archive/x'].map((p, i) => ({ id: `m${i}`, path: p, content: 'c' }));
  const fetchImpl = async (url) => {
    const { searchParams } = new URL(url);
    const prefix = searchParams.get('path_prefix') ?? '';
    const offset = Number(searchParams.get('offset') ?? 0);
    const memories = all.filter((item) => item.path.startsWith(prefix)).slice(offset);
    return new Response(JSON.stringify({ memories, total: memories.length }), { headers: { 'content-type': 'application/json' } });
  };
  for (const form of [['--project', 'demo'], ['--project=demo']]) {
    const { io, out, err } = makeIo(fetchImpl);
    assert.equal(await run(['memory', 'list', ...form, '--json'], io), 0, err());
    assert.deepEqual(JSON.parse(out()).data.memories.map((item) => item.path), ['projects/demo/plan']);
  }
  const skill = makeIo(null);
  assert.equal(await run(['skill', 'install', '--project=foo'], skill.io), 2, 'still boolean outside memory commands');
  assert.match(skill.err(), /does not take a value/);
});

test('memory list --query: reports a cursor when more matches exist past the requested window', async () => {
  const all = Array.from({ length: 250 }, (_, i) => ({ id: `m${i}`, path: `notes/n${i}`, content: i % 50 === 0 ? `needle ${i}` : 'hay' }));
  const fetchImpl = async (url) => {
    const { searchParams } = new URL(url);
    const offset = Number(searchParams.get('offset') ?? 0);
    const limit = Number(searchParams.get('limit') ?? 100);
    return new Response(JSON.stringify({ memories: all.slice(offset, offset + limit), total: all.length }), { headers: { 'content-type': 'application/json' } });
  };
  const first = makeIo(fetchImpl);
  assert.equal(await run(['memory', 'list', '--query', 'needle', '--limit', '2', '--json'], first.io), 0);
  const envelope = JSON.parse(first.out());
  assert.deepEqual(envelope.data.memories.map((item) => item.id), ['m0', 'm50']);
  assert.equal(envelope.meta.nextCursor, '2');

  const exact = makeIo(fetchImpl);
  assert.equal(await run(['memory', 'list', '--path-prefix', 'notes/', '--exact-path', '--query', 'needle 200', '--json'], exact.io), 0);
  assert.deepEqual(JSON.parse(exact.out()).data.memories.map((item) => item.id), ['m200'], 'matches beyond the first server page are found');
});

test('human output strips terminal escape sequences from server-supplied text', async () => {
  const hostile = 'hello \u001b[2J\u001b[1;1H\u001b]0;pwned\u0007 world\rspoof';
  const list = makeIo(async () => new Response(JSON.stringify({ memories: [{ id: 'm1\u001b[31m', path: 'a/b\u001b[31m', content: hostile }], total: 1 }), { headers: { 'content-type': 'application/json' } }));
  assert.equal(await run(['memory', 'list'], list.io), 0);
  assert.doesNotMatch(list.out(), /[\u001b\u0007\r]/);
  assert.match(list.out(), /a\/b {2}\[m1\] {2}hello worldspoof/);

  const failure = makeIo(async () => new Response(JSON.stringify({ error: { message: `boom ${hostile}` } }), { status: 400 }));
  assert.notEqual(await run(['memory', 'search', 'q'], failure.io), 0);
  assert.doesNotMatch(failure.err(), /[\u001b\u0007\r]/);
});

test('profile commands reject unknown options instead of silently writing', async () => {
  const dir = await tempDir('profile-opts');
  try {
    const target = path.join(dir, 'AGENTS.md');
    const env = { HOME: dir, USERPROFILE: dir };
    const typo = makeIo(null, env, { cwd: dir });
    assert.equal(await run(['profile', 'install', 'codex', '--target', target, '--dry-rn'], typo.io), 2);
    assert.match(typo.err(), /Unsupported option for profile install: --dry-rn/);
    await assert.rejects(fs.access(target));

    const preview = makeIo(null, env, { cwd: dir });
    assert.equal(await run(['profile', 'install', 'codex', '--target', target, '--dry-run'], preview.io), 0);
    await assert.rejects(fs.access(target));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('setup and uninstall reject a second positional client instead of ignoring it', async () => {
  const home = await tempDir('multi-client');
  try {
    const env = { HOME: home, USERPROFILE: home, XMEMO_CONFIG_HOME: path.join(home, 'cfg') };
    for (const command of ['setup', 'uninstall']) {
      const { io, err } = makeIo(null, env, { cwd: home });
      assert.equal(await run([command, 'cursor', 'qwen', '--yes'], io), 2);
      assert.match(err(), /one client per run/);
    }
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('client paths honour relocated homes consistently', () => {
  const env = { HOME: '/home/u', USERPROFILE: '/home/u', CODEX_HOME: '/x/custom-codex', HERMES_HOME: '/x/custom-hermes' };
  assert.equal(getClient('codex').skillDir(env), path.join('/x/custom-codex', 'skills', 'xmemo-memory'));
  assert.equal(getClient('codex').skillDir({ HOME: '/home/u' }), path.join('/home/u', '.codex', 'skills', 'xmemo-memory'));
  assert.equal(defaultHermesConfigPath(env), path.join('/x/custom-hermes', 'config.yaml'));
  assert.equal(defaultHermesConfigPath({ HOME: '/home/u' }), path.join('/home/u', '.hermes', 'config.yaml'));
});

test('skill install --client with --from keeps the client target', async () => {
  const home = await tempDir('skill-from');
  try {
    const source = path.join(home, 'src-skill');
    await fs.mkdir(source, { recursive: true });
    const env = { HOME: home, USERPROFILE: home, XMEMO_CONFIG_HOME: path.join(home, 'cfg') };
    const { io, out, err } = makeIo(null, env, { cwd: home });
    const code = await run(['skill', 'install', '--client', 'claude-code', '--from', source, '--dry-run'], io);
    assert.equal(code, 0, err());
    assert.match(out(), new RegExp(path.join('.claude', 'skills', 'xmemo-memory').replace(/[\\.]/g, '\\$&')));
    assert.doesNotMatch(out(), /xmemo-skill\b(?!-)/);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('native-cli plugins declare what to look for in their verify output', () => {
  for (const id of ['gemini-cli', 'deepseek-dsh']) {
    const plugin = getPlugin(id);
    assert.ok(plugin?.verify?.command, id);
    assert.equal(typeof plugin.verify.match, 'string', `${id} verify.match`);
  }
});

// ---------------------------------------------------------------------------
// Standalone XMemo Skill scripts
// ---------------------------------------------------------------------------

const skillScript = fileURLToPath(new URL('../skills/xmemo/scripts/xmemo-skill.mjs', import.meta.url));

async function withSkillServer(handler, body) {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const { status = 200, json } = handler(req, raw) ?? { status: 404, json: { error: { code: 'not_found', message: 'Not found' } } };
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(json));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const home = await tempDir('skill-home');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const runSkill = (args, { readDelayMs = 0 } = {}) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [skillScript, ...args], {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: path.join(home, 'xdg'),
        APPDATA: path.join(home, 'appdata'),
        XMEMO_BASE_URL: origin,
        XMEMO_TRUSTED_ORIGIN: origin,
        XMEMO_NO_UPDATE_CHECK: '1',
        XMEMO_KEY: 'review-test-token-value'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    setTimeout(() => child.stdout.on('data', (chunk) => { stdout += chunk; }), readDelayMs);
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
  try {
    await body(runSkill);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(home, { recursive: true, force: true });
  }
}

test('skill: large JSON and terminal output reaches a pipe complete, even with a slow reader', async () => {
  const filler = 'x'.repeat(1500);
  const transactions = Array.from({ length: 100 }, (_, i) => ({ id: `tx${i}`, transaction_date: '2026-01-01', amount: 1, currency: 'USD', description: filler }));
  const longText = 'word '.repeat(40000);
  await withSkillServer((req, raw) => {
    let operation = '';
    try { operation = JSON.parse(raw).operation; } catch {}
    if (operation === 'ledger-list') return { json: { ok: true, operation, result: { transactions, total: 100 } } };
    if (req.method === 'GET') return { json: { ok: true, id: 'm1', path: 'p', version: 1, content: longText } };
    return { json: { ok: true, result: transactions.map((item) => ({ id: item.id, path: 'p', content: filler })) } };
  }, async (runSkill) => {
    const ledger = await runSkill(['ledger-list', '--limit', '100', '--json']);
    assert.equal(ledger.code, 0, ledger.stderr);
    assert.equal(JSON.parse(ledger.stdout).result.transactions.length, 100);

    const slow = await runSkill(['recall', '--query', 'x', '--json'], { readDelayMs: 1500 });
    assert.equal(slow.code, 0, slow.stderr);
    assert.doesNotThrow(() => JSON.parse(slow.stdout), 'output is not cut at the pipe buffer');

    const read = await runSkill(['read', '--id', 'm1', '--terminal']);
    assert.equal(read.code, 0, read.stderr);
    assert.ok(read.stdout.length > longText.length, `terminal read wrote ${read.stdout.length} chars`);
  });
});

test('skill: a refusal envelope on HTTP 200 never exits 0', async () => {
  await withSkillServer(() => ({ json: { ok: false, error: { code: 'embedding_backend_failed', message: 'Embedding backend failed' } } }), async (runSkill) => {
    for (const args of [['recall', '--query', 'hi', '--json'], ['remember', '--content', 'hello', '--terminal'], ['ledger-list', '--json']]) {
      const result = await runSkill(args);
      assert.notEqual(result.code, 0, `${args.join(' ')} must fail`);
    }
  });
});

test('skill: auth status --verify strips terminal escapes and only calls a rejected token invalid', async () => {
  let mode = 'valid';
  await withSkillServer((req) => {
    if (!/validate/.test(req.url)) return null;
    if (mode === 'valid') return { json: { scopes: ['memory:read', '\u001b[2K\u001b]0;pwned\u0007Status: Logged out'], setup_state: 'ready' } };
    if (mode === 'outage') return { status: 503, json: { error: { code: 'service_unavailable', message: 'Service unavailable' } } };
    return { status: 401, json: { error: { code: 'invalid_token', message: 'Invalid token' } } };
  }, async (runSkill) => {
    const valid = await runSkill(['auth', 'status', '--verify', '--terminal']);
    assert.equal(valid.code, 0, valid.stderr);
    assert.match(valid.stdout, /Scopes: memory:read, /);
    assert.doesNotMatch(valid.stdout, /[\u001b\u0007]/);

    mode = 'outage';
    const outage = await runSkill(['auth', 'status', '--verify', '--json']);
    assert.equal(outage.code, 3);
    assert.equal(JSON.parse(outage.stdout).status, 'unverified');
    assert.equal(JSON.parse(outage.stdout).http_status, 503);

    mode = 'rejected';
    const rejected = await runSkill(['auth', 'status', '--verify', '--json']);
    assert.equal(rejected.code, 2);
    assert.equal(JSON.parse(rejected.stdout).status, 'invalid');
  });
});

test('shared redaction stays linear on long unbroken alphanumeric runs and still redacts URL userinfo', () => {
  assert.equal(sanitizeSensitiveValue('see https://user:pw@example.test/x'), 'see https://[REDACTED]@example.test/x');
  assert.equal(sanitizeSensitiveValue(`${'a'.repeat(60)}://user:pw@host/x`), `${'a'.repeat(60)}://[REDACTED]@host/x`);
  const started = process.hrtime.bigint();
  const blob = 'a1b2c3d4'.repeat(40000);
  assert.equal(sanitizeSensitiveValue(blob), blob);
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(elapsedMs < 5000, `320k-char hex run took ${elapsedMs.toFixed(0)} ms`);
});
