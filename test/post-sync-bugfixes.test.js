import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import { run } from '../src/cli.js';
import { encodePathSegment } from '../src/core/args.js';
import { createServiceClient } from '../src/api/client.js';
import { UnknownOutcomeError, errorEnvelope, errorToExitCode } from '../src/api/errors.js';
import { detectedSetupTargets, autoScanClientIds } from '../src/mcp/clients/scan.js';
import { MCP_CLIENTS } from '../src/mcp/clients.js';
import { STATIC_TOOLS, startStdioServer } from '../src/mcp/stdio-server.js';
import { validateCommandInput } from '../skills/xmemo/scripts/lib/cli-input.mjs';

function createIo(overrides = {}) {
  let stdout = '';
  let stderr = '';
  const env = {
    XMEMO_KEY: 'test-token-value',
    XMEMO_URL: 'https://xmemo.dev',
    ...(overrides.env ?? {})
  };
  return {
    io: {
      env,
      cwd: overrides.cwd ?? os.tmpdir(),
      stdin: Readable.from(overrides.stdinLines ? overrides.stdinLines.map((l) => `${l}\n`) : []),
      stdout: { write: (chunk) => { stdout += String(chunk); } },
      stderr: { write: (chunk) => { stderr += String(chunk); } },
      fetch: overrides.fetch ?? (async () => {
        throw new Error('Unexpected network call');
      })
    },
    getStdout: () => stdout,
    getStderr: () => stderr
  };
}

test('CLI parser: rejects inline values on boolean flags (--yes=false, --json=0, --dry-run=false)', async () => {
  for (const badFlag of ['--yes=false', '--json=false', '--dry-run=0', '--preview=true']) {
    const { io, getStderr } = createIo();
    const code = await run(['memory', 'delete', 'mem-123', badFlag], io);
    assert.equal(code, 2, `Expected exit 2 for ${badFlag}`);
    assert.match(getStderr(), /does not take a value/i);
  }
});

test('CLI parser: hoisting --json does not let preceding valued option steal positional query', async () => {
  let fetchCalled = false;
  const { io, getStdout } = createIo({
    fetch: async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    }
  });
  const code = await run(['memory', 'search', '--keyword', '--json', 'important-query'], io);
  assert.equal(code, 2);
  assert.equal(fetchCalled, false);
  const parsed = JSON.parse(getStdout());
  assert.equal(parsed.ok, false);
  assert.match(parsed.error.message, /--keyword requires a value/i);
});

test('encodePathSegment & commands: reject dot segments, slashes, and percent-encoded slashes before network', async () => {
  for (const invalid of ['', '   ', '.', '..', 'foo/bar', 'foo\\bar', 'foo%2fbar', 'foo%5Cbar', 'foo%00bar']) {
    assert.throws(() => encodePathSegment(invalid, 'memory ID'), /Invalid memory ID|non-empty/);
  }
  assert.equal(encodePathSegment('mem_123-abc', 'memory ID'), 'mem_123-abc');

  const commands = [
    ['memory', 'read', '..', '--json'],
    ['memory', 'update', '.', '--content', 'hello', '--json'],
    ['memory', 'relationships', 'a/b', '--json'],
    ['memory', 'delete', '..', '--yes', '--json'],
    ['project', 'context', '..', '--json'],
    ['project', 'todo', 'update', 'proj-1', '..', '--action', 'complete', '--json'],
    ['dream', 'show', '..', '--json'],
    ['knowledge', 'read', 'a%2fb', '--json'],
    ['cloud-skill', 'show', '..', '--json']
  ];

  for (const argv of commands) {
    let networkCalls = 0;
    const { io, getStdout } = createIo({
      fetch: async () => {
        networkCalls += 1;
        return new Response('{}', { status: 200 });
      }
    });
    const code = await run(argv, io);
    assert.equal(code, 2, `Expected exit 2 for ${argv.join(' ')}`);
    assert.equal(networkCalls, 0, `Expected zero network calls for ${argv.join(' ')}`);
    const env = JSON.parse(getStdout());
    assert.equal(env.ok, false);
  }
});

test('API client: supports weak ETag If-Match, maps HTTP 412 to CONFLICT (exit 6), and preserves requestId', async () => {
  const seenIfMatch = [];
  const client = createServiceClient({
    baseUrl: 'https://xmemo.dev',
    token: '  test-token  ',
    io: {
      env: {},
      fetch: async (_url, init) => {
        seenIfMatch.push(init.headers['If-Match']);
        if (seenIfMatch.length === 1) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json', etag: 'W/"v2"', 'x-request-id': 'req-ok-1' }
          });
        }
        return new Response(JSON.stringify({ detail: 'ETag mismatch' }), {
          status: 412,
          headers: { 'content-type': 'application/json', 'x-request-id': 'req-412-xyz' }
        });
      }
    }
  });

  const okRes = await client.request({ method: 'PATCH', path: '/v1/memories/m1', ifMatch: 'W/"v1"', body: { content: 'x' }, sideEffect: true });
  assert.equal(seenIfMatch[0], 'W/"v1"');
  assert.equal(okRes.etag, 'W/"v2"');
  assert.equal(okRes.requestId, 'req-ok-1');

  await assert.rejects(
    () => client.request({ method: 'PATCH', path: '/v1/memories/m1', ifMatch: '*', body: { content: 'y' }, sideEffect: true }),
    (err) => {
      assert.equal(seenIfMatch[1], '*');
      assert.equal(err.code, 'CONFLICT');
      assert.equal(errorToExitCode(err), 6);
      assert.equal(err.requestId, 'req-412-xyz');
      const env = errorEnvelope(err, 'memory.update');
      assert.equal(env.error.requestId, 'req-412-xyz');
      return true;
    }
  );
});

test('API client: pre-transmission deadline expiry on sideEffect write does not throw UnknownOutcomeError', async () => {
  let fetchCount = 0;
  const client = createServiceClient({
    baseUrl: 'https://xmemo.dev',
    token: 'test-token',
    deadlineEpochMs: Date.now() - 50,
    io: {
      env: {},
      fetch: async () => {
        fetchCount += 1;
        return new Response('{}', { status: 200 });
      }
    }
  });

  await assert.rejects(
    () => client.request({ method: 'POST', path: '/api/v1/remember', body: { content: 'hi', path: 'notes' }, sideEffect: true }),
    (err) => {
      assert.equal(fetchCount, 0);
      assert.equal(err instanceof UnknownOutcomeError, false);
      assert.equal(err.code, 'REQUEST_DEADLINE_EXCEEDED');
      assert.equal(errorToExitCode(err), 7);
      return true;
    }
  );
});

test('Origin guard: invalid --base-url redacts accidentally pasted mos_ tokens and URL credentials', async () => {
  const secretMos = 'mos_1234567890abcdef1234567890abcdef';
  const { io, getStderr } = createIo();
  const code = await run(['status', '--url', secretMos], io);
  assert.equal(code, 2);
  assert.doesNotMatch(getStderr(), /mos_1234567890/);

  const { io: ioCred, getStderr: getStderrCred } = createIo();
  const codeCred = await run(['status', '--url', 'https://alice:supersecret@xmemo.dev'], ioCred);
  assert.equal(codeCred, 2);
  assert.doesNotMatch(getStderrCred(), /supersecret/);
});

test('Service formatters & Unicode slicing: memory stats, relationships, and astral plane memory read', async () => {
  // 1. memory stats with /v1/memories/stats payload
  const { io: statsIo, getStdout: getStatsOut } = createIo({
    fetch: async () => new Response(JSON.stringify({
      total_count: 42,
      group_by: { memory_type: [{ key: 'semantic', count: 30 }, { key: 'episodic', count: 12 }] }
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  });
  const statsCode = await run(['memory', 'stats', '--group-by', 'memory_type'], statsIo);
  assert.equal(statsCode, 0);
  assert.match(getStatsOut(), /Total memories: 42/);
  assert.match(getStatsOut(), /semantic: 30/);

  // 2. memory relationships with edge_kind
  const { io: relIo, getStdout: getRelOut } = createIo({
    fetch: async () => new Response(JSON.stringify({
      items: [{ id: 'rel-1', from_memory_id: 'mem-a', to_memory_id: 'mem-b', edge_kind: 'supersedes', version: 2 }],
      next_cursor: null
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  });
  const relCode = await run(['memory', 'relationships', 'mem-a'], relIo);
  assert.equal(relCode, 0);
  assert.match(getRelOut(), /supersedes/);
  assert.match(getRelOut(), /mem-b/);

  // 3. memory read slices astral emoji by code points without splitting surrogate pairs
  const { io: readIo, getStdout: getReadOut } = createIo({
    fetch: async () => new Response(JSON.stringify({
      memory: { id: 'mem-emoji', path: 'notes/emoji', content: '🚀🌟🔥', version: 1 }
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  });
  const readCode = await run(['memory', 'read', 'mem-emoji', '--offset', '1', '--limit', '1', '--json'], readIo);
  assert.equal(readCode, 0);
  const readEnv = JSON.parse(getReadOut());
  assert.equal(readEnv.data.memory.content, '🌟');
  assert.equal(readEnv.data.memory.content_total_chars, 3);
  assert.equal(readEnv.data.memory.next_offset, 2);
});

test('VS Code detection never targets settings.json as MCP write destination', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-vscode-detect-'));
  try {
    const appData = path.join(tempDir, 'AppData', 'Roaming');
    const codeUserDir = path.join(appData, 'Code', 'User');
    await fs.mkdir(codeUserDir, { recursive: true });
    const settingsPath = path.join(codeUserDir, 'settings.json');
    await fs.writeFile(settingsPath, '// user comment\n{\n  "editor.fontSize": 14\n}\n', 'utf8');

    const env = {
      HOME: tempDir,
      USERPROFILE: tempDir,
      APPDATA: appData,
      XDG_CONFIG_HOME: path.join(tempDir, '.config')
    };

    const targets = await detectedSetupTargets(autoScanClientIds(MCP_CLIENTS), env, MCP_CLIENTS);
    const vscodeTarget = targets.find((t) => t.clientId === 'vscode');
    if (vscodeTarget) {
      assert.equal(path.basename(vscodeTarget.configPath), 'mcp.json');
      assert.notEqual(path.basename(vscodeTarget.configPath), 'settings.json');
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Setup dry-run: cursor --auth oauth sets oauth mode and does not create device-instance.json', async () => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-setup-dry-'));
  const configHome = path.join(tempHome, 'xmemo-cfg');
  try {
    const { io, getStdout } = createIo({
      env: {
        HOME: tempHome,
        USERPROFILE: tempHome,
        XMEMO_CONFIG_HOME: configHome,
        XMEMO_URL: 'https://xmemo.dev'
      },
      fetch: async (url) => {
        const u = new URL(url);
        if (u.pathname === '/.well-known/memory-os.json') {
          return new Response(JSON.stringify({ service: 'memory-os', urls: { mcp: 'https://xmemo.dev/mcp' } }), { status: 200 });
        }
        return new Response(JSON.stringify({ onboarding_complete: true }), { status: 200 });
      }
    });

    const code = await run(['setup', 'cursor', '--auth', 'oauth', '--dry-run', '--json'], io);
    assert.equal(code, 0);
    const plan = JSON.parse(getStdout());
    assert.equal(plan.selectedClient.authentication, 'oauth');
    assert.equal(plan.selectedClient.tokenEnvVar, null);

    const deviceFileExists = await fs.access(path.join(configHome, 'device-instance.json')).then(() => true).catch(() => false);
    assert.equal(deviceFileExists, false, 'dry-run must not write device-instance.json');
  } finally {
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test('MCP stdio: single-session initialize, baseUrlError precedence, and readOnlyHint coverage', async () => {
  // 1. Verify all read-only static tools carry readOnlyHint: true
  const toolsByName = new Map(STATIC_TOOLS.map((t) => [t.name, t]));
  for (const name of [
    'get_mcp_identity', 'recall', 'explain_memory',
    'list_ledger_transactions', 'get_monthly_ledger_summary',
    'list_memory_todos', 'list_memory_versions', 'dream_view'
  ]) {
    assert.equal(toolsByName.get(name)?.annotations?.readOnlyHint, true, `${name} should have readOnlyHint: true`);
  }

  // 2. Verify initialize sends exactly 1 HTTP request when server responds 200 OK
  let initCalls = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const msg = JSON.parse(body);
      if (msg.method === 'initialize') initCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': 'sess-single' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'xmemo', version: '0.4.500' } }
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const mockUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    let out = '';
    await startStdioServer(
      { XMEMO_KEY: 'tok', XMEMO_URL: mockUrl },
      {
        stdin: Readable.from([`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`]),
        stdout: { write: (c) => { out += c; } }
      }
    );
    assert.equal(initCalls, 1, 'Expected single initialize request without redundant __probe__');
    const parsed = JSON.parse(out.trim());
    assert.equal(parsed.id, 1);
  } finally {
    server.close();
  }

  // 3. Verify invalid XMEMO_URL reports origin/URL error on tools/call even without token
  let errOut = '';
  await startStdioServer(
    { XMEMO_KEY: '', XMEMO_URL: 'http://evil.example.com' },
    {
      stdin: Readable.from([`${JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'recall', arguments: { query: 'x' } } })}\n`]),
      stdout: { write: (c) => { errOut += c; } }
    }
  );
  const errMsg = JSON.parse(errOut.trim());
  assert.equal(errMsg.error.code, -32002);
  assert.match(errMsg.error.message, /HTTPS/i);
});

test('Standalone skill input: normalizes --threshold to numeric value', () => {
  const flags = { query: 'architecture', threshold: '0.75' };
  validateCommandInput('recall-context', undefined, ['recall-context'], {}, flags);
  assert.equal(flags.threshold, 0.75);
});
