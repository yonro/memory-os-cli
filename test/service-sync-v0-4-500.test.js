import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { run } from '../src/cli.js';
import { createServiceClient } from '../src/api/client.js';
import { ServiceClientError, errorToExitCode } from '../src/api/errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');

async function invoke(args, options = {}) {
  let stdout = '';
  let stderr = '';
  const stdin = Readable.from([options.stdin ?? '']);
  const code = await run(args, {
    env: options.env ?? {},
    stdin,
    stdout: { write: (chunk) => { stdout += chunk; } },
    stderr: { write: (chunk) => { stderr += chunk; } },
    fetch: options.fetch,
    spawn: options.spawn,
    sleep: options.sleep ?? (async () => {}),
    cwd: options.cwd
  });
  return { code, stdout, stderr };
}

test('Slice 1: server.json, lhm.plugin.json, and stdio server align on v0.4.500 and forward attribution headers', async () => {
  const serverJson = JSON.parse(await fs.readFile(path.join(root, 'server.json'), 'utf8'));
  const lhmPlugin = JSON.parse(await fs.readFile(path.join(root, 'lhm.plugin.json'), 'utf8'));

  assert.equal(serverJson.version, '0.4.500');
  assert.equal(lhmPlugin.version, '0.4.500');
  assert.equal(lhmPlugin.tools.length, 40);

  const envVarNames = serverJson.packages[0].environmentVariables.map((item) => item.name);
  for (const requiredName of ['XMEMO_KEY', 'XMEMO_AGENT_ID', 'XMEMO_AGENT_INSTANCE_ID', 'XMEMO_DEVICE_ID', 'XMEMO_DEVICE_LABEL']) {
    assert.ok(envVarNames.includes(requiredName), `server.json missing ${requiredName}`);
  }

  const capturedHeaders = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      capturedHeaders.push(req.headers);
      const parsed = JSON.parse(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (parsed.method === 'initialize') {
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: parsed.id,
          result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'XMemo', version: '0.4.500' } }
        }));
        return;
      }
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: parsed.id,
        result: { content: [{ type: 'text', text: 'attributed' }] }
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const mockUrl = `http://127.0.0.1:${server.address().port}`;
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-stdio-attr-'));

  try {
    const child = spawn(process.execPath, [path.join(root, 'bin', 'mcp-stdio.js')], {
      cwd: root,
      env: {
        ...process.env,
        HOME: tempHome,
        USERPROFILE: tempHome,
        XMEMO_CONFIG_HOME: path.join(tempHome, 'cfg'),
        XMEMO_KEY: 'test-attr-token',
        XMEMO_URL: mockUrl,
        XMEMO_AGENT_ID: 'claude-code',
        XMEMO_AGENT_INSTANCE_ID: 'xmemo-claude-1234',
        XMEMO_DEVICE_ID: 'dev-win-01',
        XMEMO_DEVICE_LABEL: 'Workstation-A\r\ninjected:evil'
      },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_mcp_identity', arguments: {} } })}\n`);
    child.stdin.end();
    const exitCode = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(exitCode, 0);
    const rpcResp = JSON.parse(stdout.trim());
    assert.equal(rpcResp.result.content[0].text, 'attributed');

    assert.ok(capturedHeaders.length >= 1);
    for (const hdrs of capturedHeaders) {
      assert.equal(hdrs['x-memory-os-agent-id'], 'claude-code');
      assert.equal(hdrs['x-memory-os-agent-instance-id'], 'xmemo-claude-1234');
      assert.equal(hdrs['x-memory-os-device-id'], 'dev-win-01');
      assert.equal(hdrs['x-memory-os-device-label'], 'Workstation-A injected:evil');
    }
  } finally {
    server.close();
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test('Slice 2: REST client negotiates RFC 9457, sends Idempotency-Key/If-Match/Device headers, and classifies v0.4.500 errors', async () => {
  const seen = [];
  const client = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token',
    agentId: 'xmemo-cli',
    agentInstanceId: 'inst-1',
    deviceId: 'dev-99',
    deviceLabel: 'Laptop',
    io: {
      fetch: async (url, init) => {
      seen.push({ url: String(url), headers: init.headers });
      const pathname = new URL(url).pathname;
      if (pathname === '/v1/memories/mem-ok') {
        return new Response(JSON.stringify({ id: 'mem-ok', version: 4 }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            etag: '"4"',
            'x-next-cursor': 'cur-next',
            'x-request-id': 'req-abc',
            'x-idempotency-replayed': 'true'
          }
        });
      }
      if (pathname === '/v1/audience-err') {
        return new Response(JSON.stringify({
          type: 'about:blank',
          title: 'Forbidden',
          status: 403,
          code: 'token_audience_mismatch',
          detail: 'MCP OAuth token cannot access REST endpoint.',
          request_id: 'req-403'
        }), { status: 403, headers: { 'content-type': 'application/problem+json', 'x-error-code': 'token_audience_mismatch' } });
      }
      if (pathname === '/v1/conflict-err') {
        return new Response(JSON.stringify({
          status: 409,
          code: 'version_conflict',
          detail: 'Expected version 2 but current is 3.'
        }), { status: 409, headers: { 'content-type': 'application/problem+json' } });
      }
      return new Response(JSON.stringify({
        status: 410,
        detail: 'Legacy route retired.'
      }), { status: 410, headers: { 'content-type': 'application/problem+json', 'x-error-code': 'endpoint_retired' } });
    }
    }
  });

  const okResp = await client.request({
    method: 'PATCH',
    path: '/v1/memories/mem-ok',
    body: { content: 'Updated' },
    idempotencyKey: 'idem-patch-1',
    ifMatch: '"3"',
    sideEffect: true
  });
  assert.equal(okResp.etag, '"4"');
  assert.equal(okResp.nextCursor, 'cur-next');
  assert.equal(okResp.requestId, 'req-abc');
  assert.equal(okResp.idempotencyReplayed, true);
  assert.match(seen[0].headers.accept ?? seen[0].headers.Accept, /application\/problem\+json/);
  assert.equal(seen[0].headers['Idempotency-Key'], 'idem-patch-1');
  assert.equal(seen[0].headers['If-Match'], '"3"');
  assert.equal(seen[0].headers['X-Memory-OS-Device-ID'], 'dev-99');
  assert.equal(seen[0].headers['X-Memory-OS-Device-Label'], 'Laptop');

  await assert.rejects(
    () => client.request({ method: 'GET', path: '/v1/audience-err' }),
    (err) => err instanceof ServiceClientError && err.code === 'PERMISSION_DENIED' && errorToExitCode(err) === 4 && /audience|scope|space/i.test(err.nextAction)
  );

  await assert.rejects(
    () => client.request({ method: 'PATCH', path: '/v1/conflict-err', body: {}, sideEffect: true }),
    (err) => err instanceof ServiceClientError && err.code === 'CONFLICT' && errorToExitCode(err) === 6 && /latest|version/i.test(err.nextAction)
  );

  await assert.rejects(
    () => client.request({ method: 'GET', path: '/v1/retired-err' }),
    (err) => err instanceof ServiceClientError && err.httpStatus === 410 && /retired/i.test(err.nextAction)
  );
});

test('Slice 3: CLI memory update/stats/relationships, project context/todo/decision, dream digest --latest, and account whoami/usage', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-slice3-'));
  const noteFile = path.join(tempDir, 'note.txt');
  await fs.writeFile(noteFile, 'Durable DB architecture choice', 'utf8');

  const env = {
    HOME: tempDir,
    USERPROFILE: tempDir,
    XMEMO_CONFIG_HOME: path.join(tempDir, '.config', 'xmemo'),
    XMEMO_KEY: 'synthetic-cli-token',
    XMEMO_BASE_URL: 'https://api.example.test',
    XMEMO_TRUSTED_ORIGIN: 'https://api.example.test'
  };

  const requests = [];
  const mockFetch = async (url, init = {}) => {
    const parsed = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ method: init.method ?? 'GET', pathname: parsed.pathname, search: parsed.search, headers: init.headers, body });

    if (parsed.pathname === '/api/v1/remember') {
      return new Response(JSON.stringify({ id: 'mem-101', path: 'Projects/Apollo', memory_type: 'decision' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (parsed.pathname === '/api/v1/memories/mem-101/explain' && (init.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify({
        memory_id: 'mem-101',
        content: 'Durable DB architecture choice',
        location: 'Projects/Apollo',
        version: 2,
        memory_type: 'decision',
        bucket: 'work',
        scope: 'private',
        project: 'Apollo'
      }), { status: 200, headers: { 'content-type': 'application/json', etag: '"2"' } });
    }
    if (parsed.pathname === '/v1/memories/mem-101' && init.method === 'PATCH') {
      return new Response(JSON.stringify({ memory_id: 'mem-101', path: 'Projects/Apollo', version: 3 }), {
        status: 200,
        headers: { 'content-type': 'application/json', etag: '"3"' }
      });
    }
    if (parsed.pathname === '/v1/memories/stats') {
      return new Response(JSON.stringify({ total: 12, groups: [{ key: 'decision', count: 5 }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (parsed.pathname === '/v1/memories/mem-101/relationships') {
      return new Response(JSON.stringify({
        items: [{ id: 'rel-1', source_memory_id: 'mem-101', target_memory_id: 'mem-202', relationship_type: 'supports' }],
        next_cursor: 'rel-cur-2'
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (parsed.pathname === '/v1/projects/apollo/context') {
      return new Response(JSON.stringify({ project_id: 'apollo', context_text: 'Active architecture pack', todos: [], decisions: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (parsed.pathname === '/v1/projects/apollo/todos' && (init.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify([{ todo_id: 'todo-1', status: 'open', priority: 'high', content: 'Ship v0.4.500 sync' }]), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-next-cursor': 'todo-cur-2' }
      });
    }
    if (parsed.pathname === '/v1/projects/apollo/todos' && init.method === 'POST') {
      return new Response(JSON.stringify({ todo_id: 'todo-2', status: 'open', content: body.content }), {
        status: 201,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (parsed.pathname === '/v1/projects/apollo/todos/todo-2/complete' && init.method === 'POST') {
      return new Response(JSON.stringify({ todo_id: 'todo-2', status: 'completed' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (parsed.pathname === '/v1/projects/apollo/decisions' && (init.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify([{ decision_id: 'dec-1', status: 'open', context: 'Pick pagination cursor header' }]), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-next-cursor': 'dec-cur-2' }
      });
    }
    if (parsed.pathname === '/v1/projects/apollo/decisions/dec-1/resolve' && init.method === 'POST') {
      return new Response(JSON.stringify({ decision_id: 'dec-1', status: 'resolved', resolution: body.resolution }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (parsed.pathname === '/api/v1/me/dream/runs') {
      return new Response(JSON.stringify({ runs: [{ run_id: 'run-latest-9', status: 'succeeded' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (parsed.pathname === '/api/v1/me/dream/runs/run-latest-9/outcomes') {
      return new Response(JSON.stringify({ items: [{ id: 'out-1', kind: 'digest', title: 'Weekly Digest', digest_summary: 'Consolidated 4 items' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (parsed.pathname === '/v1/auth/whoami') {
      return new Response(JSON.stringify({ user_id: 'usr-1', auth_type: 'api_key', scopes: ['memory:read', 'memory:write'] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (parsed.pathname === '/v1/usage') {
      return new Response(JSON.stringify({ plan: 'pro', memories_used: 420 }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response('{}', { status: 404 });
  };

  try {
    // 1. memory add with --file, --type, --semantic-key, --create-project, --idempotency-key
    const addRes = await invoke([
      'memory', 'add', '--file', noteFile, '--path', 'Projects/Apollo',
      '--type', 'decision', '--semantic-key', 'apollo.db', '--create-project',
      '--idempotency-key', 'idem-add-1', '--json'
    ], { env, fetch: mockFetch });
    assert.equal(addRes.code, 0, addRes.stderr);
    assert.equal(requests[0].headers['Idempotency-Key'], 'idem-add-1');
    assert.equal(requests[0].body.memory_type, 'decision');
    assert.equal(requests[0].body.semantic_key, 'apollo.db');
    assert.equal(requests[0].body.create_project, true);

    // 2. memory read human + JSON with ETag & v0.4.500 lifecycle fields
    const readHuman = await invoke(['memory', 'read', 'mem-101', '--offset', '0', '--limit', '100'], { env, fetch: mockFetch });
    assert.equal(readHuman.code, 0);
    assert.match(readHuman.stdout, /ID: mem-101 · Path: Projects\/Apollo · Version: 2/);
    assert.match(readHuman.stdout, /Type: decision · Bucket: work · Scope: private · Project: Apollo · ETag: "2"/);

    // 3. memory update with --expected-version -> If-Match: "2"
    const updRes = await invoke([
      'memory', 'update', 'mem-101', '--content', 'Updated choice',
      '--expected-version', '2', '--idempotency-key', 'idem-upd-1', '--json'
    ], { env, fetch: mockFetch });
    assert.equal(updRes.code, 0, updRes.stderr);
    const patchCall = requests.find((r) => r.method === 'PATCH');
    assert.equal(patchCall.headers['If-Match'], '"2"');
    assert.equal(patchCall.headers['Idempotency-Key'], 'idem-upd-1');
    assert.equal(JSON.parse(updRes.stdout).meta.etag, '"3"');

    // 4. memory stats & relationships
    const statsRes = await invoke(['memory', 'stats', '--group-by', 'memory_type', '--top-n', '5', '--json'], { env, fetch: mockFetch });
    assert.equal(statsRes.code, 0);
    assert.equal(JSON.parse(statsRes.stdout).data.total, 12);

    const relRes = await invoke(['memory', 'relationships', 'mem-101', '--limit', '10', '--json'], { env, fetch: mockFetch });
    assert.equal(relRes.code, 0);
    assert.equal(JSON.parse(relRes.stdout).meta.nextCursor, 'rel-cur-2');

    // 5. project context, todo list/add/update, decision list/update
    const ctxRes = await invoke(['project', 'context', 'apollo', '--max-tokens', '8000', '--json'], { env, fetch: mockFetch });
    assert.equal(ctxRes.code, 0);
    assert.equal(JSON.parse(ctxRes.stdout).data.project_id, 'apollo');

    const todoList = await invoke(['project', 'todo', 'list', 'apollo', '--status', 'open', '--json'], { env, fetch: mockFetch });
    assert.equal(todoList.code, 0);
    const todoParsed = JSON.parse(todoList.stdout);
    assert.equal(todoParsed.data.todos.length, 1);
    assert.equal(todoParsed.meta.nextCursor, 'todo-cur-2');

    const todoAdd = await invoke(['project', 'todo', 'add', 'apollo', '--content', 'Write tests', '--idempotency-key', 'idem-todo-1', '--json'], { env, fetch: mockFetch });
    assert.equal(todoAdd.code, 0);

    const todoUpd = await invoke(['project', 'todo', 'update', 'apollo', 'todo-2', '--action', 'complete', '--note', 'All green', '--json'], { env, fetch: mockFetch });
    assert.equal(todoUpd.code, 0);
    assert.equal(JSON.parse(todoUpd.stdout).data.status, 'completed');

    const decList = await invoke(['project', 'decision', 'list', 'apollo', '--json'], { env, fetch: mockFetch });
    assert.equal(decList.code, 0);
    assert.equal(JSON.parse(decList.stdout).meta.nextCursor, 'dec-cur-2');

    const decUpd = await invoke(['project', 'decision', 'update', 'apollo', 'dec-1', '--action', 'resolve', '--resolution', 'Use X-Next-Cursor', '--json'], { env, fetch: mockFetch });
    assert.equal(decUpd.code, 0);
    assert.equal(JSON.parse(decUpd.stdout).data.status, 'resolved');

    // 6. dream digest --latest
    const digestRes = await invoke(['dream', 'digest', '--latest', '--json'], { env, fetch: mockFetch });
    assert.equal(digestRes.code, 0, digestRes.stderr);
    assert.equal(JSON.parse(digestRes.stdout).data.run_id, 'run-latest-9');

    // 7. account whoami & account usage
    const whoamiRes = await invoke(['account', 'whoami', '--json'], { env, fetch: mockFetch });
    assert.equal(whoamiRes.code, 0);
    assert.equal(JSON.parse(whoamiRes.stdout).data.user_id, 'usr-1');

    const usageRes = await invoke(['account', 'usage', '--json'], { env, fetch: mockFetch });
    assert.equal(usageRes.code, 0);
    assert.equal(JSON.parse(usageRes.stdout).data.plan, 'pro');
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('Slice 4: vscode servers.XMemo OAuth config, cursor --auth oauth|key, and chatgpt/autonomous-agent templates', async () => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-slice4-'));
  const vscodeCfgPath = path.join(tempHome, 'Code', 'User', 'mcp.json');
  const env = {
    HOME: tempHome,
    USERPROFILE: tempHome,
    APPDATA: tempHome,
    XDG_CONFIG_HOME: tempHome,
    XMEMO_CONFIG_HOME: path.join(tempHome, '.config', 'xmemo')
  };

  try {
    const addVscode = await invoke(['mcp', 'add', 'vscode', '--config', vscodeCfgPath, '--write', '--json'], { env });
    assert.equal(addVscode.code, 0, addVscode.stderr);
    const writtenVscode = JSON.parse(await fs.readFile(vscodeCfgPath, 'utf8'));
    assert.deepEqual(writtenVscode, {
      servers: {
        XMemo: {
          type: 'http',
          url: 'https://xmemo.dev/mcp'
        }
      }
    });

    const statusVscode = await invoke(['mcp', 'status', 'vscode', '--config', vscodeCfgPath, '--json'], { env });
    assert.equal(statusVscode.code, 0);
    assert.equal(JSON.parse(statusVscode.stdout).configured, true);

    const cursorOAuth = await invoke(['mcp', 'config', '--client', 'cursor', '--auth', 'oauth', '--json'], { env });
    assert.equal(cursorOAuth.code, 0);
    const cursorOAuthTpl = JSON.parse(cursorOAuth.stdout);
    assert.equal(cursorOAuthTpl.authentication, 'oauth');
    assert.deepEqual(cursorOAuthTpl.snippet, {
      mcpServers: {
        XMemo: {
          type: 'http',
          url: 'https://xmemo.dev/mcp'
        }
      }
    });

    const cursorKey = await invoke(['mcp', 'config', '--client', 'cursor', '--auth', 'key', '--json'], { env });
    assert.equal(cursorKey.code, 0);
    const cursorKeyTpl = JSON.parse(cursorKey.stdout);
    assert.equal(cursorKeyTpl.authentication, 'env-bearer');
    assert.equal(cursorKeyTpl.snippet.mcpServers.XMemo.headers.Authorization, 'Bearer ${env:XMEMO_KEY}');

    const chatgptRes = await invoke(['mcp', 'config', '--client', 'chatgpt', '--json'], { env });
    assert.equal(chatgptRes.code, 0);
    const chatgptTpl = JSON.parse(chatgptRes.stdout);
    assert.equal(chatgptTpl.authentication, 'oauth');
    assert.equal(chatgptTpl.snippet.mcpServers.XMemo.auth.authorization_url, 'https://xmemo.dev/oauth/authorize');

    const autoOAuth = await invoke(['mcp', 'config', '--client', 'autonomous-agent', '--auth', 'oauth', '--json'], { env });
    assert.equal(autoOAuth.code, 0);
    const autoOAuthTpl = JSON.parse(autoOAuth.stdout);
    assert.equal(autoOAuthTpl.authentication, 'oauth');
    assert.equal(autoOAuthTpl.snippet.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'autonomous-agent');

    const autoKey = await invoke(['mcp', 'config', '--client', 'autonomous-agent', '--auth', 'key', '--json'], { env });
    assert.equal(autoKey.code, 0);
    const autoKeyTpl = JSON.parse(autoKey.stdout);
    assert.equal(autoKeyTpl.authentication, 'env-bearer');
    assert.equal(autoKeyTpl.snippet.mcpServers.XMemo.headers.Authorization, 'Bearer ${XMEMO_KEY}');
  } finally {
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test('Slice 5: standalone skill supports v0.4.500 read lifecycle fields, update --expected-version If-Match, and remember flags', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url.startsWith('/v1/memories/mem-99/explain')) {
        res.end(JSON.stringify({
          id: 'mem-99',
          location: 'Projects/Core',
          content: 'Durable core fact',
          version: 5,
          memory_type: 'fact',
          bucket: 'work',
          scope: 'private',
          project: 'Core',
          expires_at: null
        }));
        return;
      }
      if (req.method === 'PATCH' && req.url === '/v1/memories/mem-99') {
        res.end(JSON.stringify({ id: 'mem-99', path: 'Projects/Core', version: 6, memory_type: 'fact' }));
        return;
      }
      res.end(JSON.stringify({ ok: true, result: { id: 'mem-new-1' } }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-skill-v500-'));

  async function runSkill(skillArgs) {
    const child = spawn(process.execPath, [path.join(root, 'skills', 'xmemo', 'scripts', 'xmemo-skill.mjs'), ...skillArgs], {
      cwd: root,
      env: {
        ...process.env,
        HOME: tempHome,
        USERPROFILE: tempHome,
        XMEMO_KEY: 'skill-test-token',
        XMEMO_BASE_URL: baseUrl,
        XMEMO_TRUSTED_ORIGIN: baseUrl,
        XMEMO_NO_UPDATE_CHECK: '1'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const code = await new Promise((resolve) => child.on('close', resolve));
    return { code, stdout, stderr };
  }

  try {
    const readRes = await runSkill(['read', '--id', 'mem-99', '--json']);
    assert.equal(readRes.code, 0, readRes.stderr);
    const readParsed = JSON.parse(readRes.stdout);
    assert.equal(readParsed.path, 'Projects/Core');
    assert.equal(readParsed.memory_type, 'fact');
    assert.equal(readParsed.bucket, 'work');
    assert.equal(readParsed.project, 'Core');

    const updRes = await runSkill(['update', '--id', 'mem-99', '--content', 'Next fact', '--expected-version', '5', '--semantic-key', 'core.fact', '--json']);
    assert.equal(updRes.code, 0, updRes.stderr);
    const patchReq = seen.find((r) => r.method === 'PATCH');
    assert.equal(patchReq.headers['if-match'], '"5"');
    assert.equal(patchReq.body.expected_version, 5);
    assert.equal(patchReq.body.semantic_key, 'core.fact');

    const remRes = await runSkill(['remember', '--content', 'Fact', '--memory-type', 'fact', '--semantic-key', 'k1', '--dedupe', 'true', '--create-project', 'true', '--json']);
    assert.equal(remRes.code, 0, remRes.stderr);
    const remReq = seen.find((r) => r.url === '/v1/skill/operations');
    assert.equal(remReq.body.arguments.memory_type, 'fact');
    assert.equal(remReq.body.arguments.semantic_key, 'k1');
    assert.equal(remReq.body.arguments.dedupe, true);
    assert.equal(remReq.body.arguments.create_project, true);
  } finally {
    server.close();
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});
