import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skillScript = path.join(repoRoot, 'skills/xmemo/scripts/xmemo-skill.mjs');

async function withMockServer(handler, fn) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let body = null;
      if (raw) {
        try { body = JSON.parse(raw); } catch { body = raw; }
      }
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      handler(req, res, body);
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-v1154-'));
  try {
    await fn({ baseUrl, homeDir, requests });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(homeDir, { recursive: true, force: true });
  }
}

function runSkill(args, { baseUrl, homeDir, env = {} }) {
  return new Promise((resolve, reject) => {
    const childEnv = { ...process.env };
    for (const k of Object.keys(childEnv)) {
      if (k.startsWith('XMEMO_')) delete childEnv[k];
    }
    delete childEnv.JARVIS_AUTHD_SOCK;
    childEnv.HOME = homeDir;
    childEnv.USERPROFILE = homeDir;
    childEnv.XMEMO_BASE_URL = baseUrl;
    childEnv.XMEMO_TRUSTED_ORIGIN = baseUrl;
    childEnv.XMEMO_KEY = 'mos_test_v1154';
    childEnv.XMEMO_FORCE_TTY = '1';
    childEnv.XMEMO_NO_UPDATE_CHECK = '1';
    Object.assign(childEnv, env);
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete childEnv[k];
    }

    const child = spawn(process.execPath, [skillScript, ...args], {
      cwd: repoRoot,
      env: childEnv,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 0, stdout, stderr }));
  });
}

test('P0-1: commercial 403/409/429 refusals emit actionable guidance and accurate exit codes across REST and ops', async () => {
  // 1. Commercial 403 plan refusal -> exit 1, no false re-auth scope prompt
  await withMockServer((_req, res) => {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      detail: {
        code: 'byodb_plan_required_for_write',
        reason: 'plan_denied',
        retryable: false,
      },
    }));
  }, async ({ baseUrl, homeDir }) => {
    const res = await runSkill(['remember', '--content', 'test', '--json'], { baseUrl, homeDir });
    assert.equal(res.code, 1);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.error.code, 'byodb_plan_required_for_write');
    assert.match(parsed.error.message, /https:\/\/xmemo\.dev\/me/);
    assert.doesNotMatch(parsed.error.message, /Re-authorization is required/i);
  });

  // 2. Genuine auth/scope 403 -> exit 2 with re-authorization hint
  await withMockServer((_req, res) => {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ detail: 'Insufficient scope for knowledge:read' }));
  }, async ({ baseUrl, homeDir }) => {
    const res = await runSkill(['knowledge-search', '--query', 'test', '--json'], { baseUrl, homeDir });
    assert.equal(res.code, 2);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.ok, false);
    assert.match(parsed.error.message, /Re-authorization is required/i);
  });

  // 3. 409 inventory_capacity_exceeded -> exit 1 with slot remediation
  await withMockServer((_req, res) => {
    res.writeHead(409, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      detail: {
        code: 'inventory_capacity_exceeded',
        reason: 'quota_exhausted',
        retryable: false,
      },
    }));
  }, async ({ baseUrl, homeDir }) => {
    const res = await runSkill(['remember', '--content', 'test', '--json'], { baseUrl, homeDir });
    assert.equal(res.code, 1);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.error.code, 'inventory_capacity_exceeded');
    assert.match(parsed.error.message, /https:\/\/xmemo\.dev\/me/);
  });

  // 4. 409 transient inventory readiness -> exit 3
  await withMockServer((_req, res) => {
    res.writeHead(409, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      detail: {
        code: 'inventory_census_incomplete',
        retryable: true,
      },
    }));
  }, async ({ baseUrl, homeDir }) => {
    const res = await runSkill(['remember', '--content', 'test', '--json'], { baseUrl, homeDir });
    assert.equal(res.code, 3);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.error.code, 'inventory_census_incomplete');
  });

  // 5. 429 usage_capacity_exceeded (non-retryable quota) -> exit 1 vs usage_rate_exceeded -> exit 3
  await withMockServer((_req, res) => {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      detail: {
        code: 'usage_capacity_exceeded',
        reason: 'quota_exhausted',
        retryable: false,
      },
    }));
  }, async ({ baseUrl, homeDir }) => {
    const res = await runSkill(['remember', '--content', 'test', '--json'], { baseUrl, homeDir });
    assert.equal(res.code, 1);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.error.code, 'usage_capacity_exceeded');
    assert.match(parsed.error.message, /https:\/\/xmemo\.dev\/me/);
  });

  await withMockServer((_req, res) => {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      detail: {
        code: 'usage_rate_exceeded',
        retryable: true,
        retry_after_seconds: 9,
      },
    }));
  }, async ({ baseUrl, homeDir }) => {
    const res = await runSkill(['todo-list', '--json'], { baseUrl, homeDir });
    assert.equal(res.code, 3);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.error.code, 'usage_rate_exceeded');
    assert.match(parsed.error.message, /9s/);
  });
});

test('P0-2: cloud-skill-show and cloud-skill-render forward team_id, revision, and format', async () => {
  await withMockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url.startsWith('/v1/skills?')) {
      res.end(JSON.stringify([{ skill_id: 'skill-99', slug: 'ops-guide', name: 'Ops Guide' }]));
    } else if (req.url.includes('/components')) {
      res.end(JSON.stringify({ components: [] }));
    } else if (req.url.includes('/render')) {
      res.end(JSON.stringify({ format: 'markdown', status: 'exact', rendered_content: '# Ops Guide' }));
    } else {
      res.end(JSON.stringify({ skill: { skill_id: 'skill-99', slug: 'ops-guide', name: 'Ops Guide' } }));
    }
  }, async ({ baseUrl, homeDir, requests }) => {
    const showRes = await runSkill(['cloud-skill-show', '--slug', 'ops-guide', '--team', 'team-42', '--json'], { baseUrl, homeDir });
    assert.equal(showRes.code, 0);
    assert.deepEqual(
      requests.map((r) => r.url),
      [
        '/v1/skills?team_id=team-42',
        '/v1/skills/skill-99?team_id=team-42',
        '/v1/skills/skill-99/components?team_id=team-42',
      ],
    );

    requests.length = 0;
    const renderRes = await runSkill([
      'cloud-skill-render', '--id', 'skill-99', '--team', 'team-42', '--revision', 'rev-7', '--format', 'markdown', '--json',
    ], { baseUrl, homeDir });
    assert.equal(renderRes.code, 0);
    assert.deepEqual(
      requests.map((r) => r.url),
      ['/v1/skills/skill-99/render?team_id=team-42&revision=rev-7&format=markdown'],
    );
  });
});

test('P0-3: device login metadata, capacity refusal remediation, and auth status --verify connection_usage', async () => {
  // 1. Device login sends surface: "skill" & client_version: "1.1.54", and surfaces capacity refusal cleanly
  await withMockServer((req, res) => {
    if (req.url === '/v1/auth/device/start') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        device_code: 'dc-cap',
        user_code: 'CAP-1234',
        verification_uri: 'https://xmemo.dev/device',
        interval: 0.01,
        expires_in_seconds: 120,
      }));
      return;
    }
    res.writeHead(409, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      detail: {
        code: 'inventory_capacity_exceeded',
        reason: 'quota_exhausted',
        retryable: false,
        message: 'Maximum agent connection slots reached',
      },
    }));
  }, async ({ baseUrl, homeDir, requests }) => {
    const res = await runSkill(['login', '--allow-plaintext'], {
      baseUrl,
      homeDir,
      env: { XMEMO_KEY: undefined },
    });
    assert.equal(res.code, 1);
    assert.equal(requests[0].body.surface, 'skill');
    assert.equal(requests[0].body.client_version, '1.1.54');
    assert.match(res.stderr, /https:\/\/xmemo\.dev\/me/);
    assert.doesNotMatch(res.stderr, /neither an access token nor a recognized pending status/);
  });

  // 2. auth status --verify surfaces at-limit connection_usage and tolerates /v1/me/agents failure
  let failAgents = false;
  await withMockServer((req, res) => {
    if (req.url === '/v1/auth/token/validate') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ scopes: ['memory:read'], setup_state: 'complete' }));
      return;
    }
    if (req.url === '/v1/me/agents') {
      if (failAgents) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: 'Scope missing' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        agents: [],
        connection_usage: { used: 5, limit: 5, at_limit: true, over_limit: false, breakdown: 'complete' },
      }));
      return;
    }
    res.writeHead(404).end();
  }, async ({ baseUrl, homeDir }) => {
    const termRes = await runSkill(['auth', 'status', '--verify'], { baseUrl, homeDir });
    assert.equal(termRes.code, 0);
    assert.match(termRes.stdout, /Connections: 5\/5 \(at limit\)/);

    failAgents = true;
    const fallbackRes = await runSkill(['auth', 'status', '--verify', '--json'], { baseUrl, homeDir });
    assert.equal(fallbackRes.code, 0);
    const parsed = JSON.parse(fallbackRes.stdout);
    assert.equal(parsed.status, 'valid');
    assert.equal('connection_usage' in parsed, false);
  });
});

test('P1-4: dream-list, dream-feed, and dream-digest auto-latest read-only closure', async () => {
  const runId = '12345678-1234-4321-8123-123456789abc';
  let emptyRuns = false;
  let emptyFeed = false;

  await withMockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url.startsWith('/v1/me/dream/runs/')) {
      res.end(JSON.stringify({
        items: [{
          kind: 'digest',
          title: 'Nightly consolidation',
          digest_summary: {
            changed: { accepted: 2, superseded: 1 },
            open_loops: [{ summary: 'Review API contract' }],
            health: { contradictions_detected: 0 },
          },
        }],
      }));
    } else if (req.url.startsWith('/v1/me/dream/runs')) {
      res.end(JSON.stringify({
        items: emptyRuns ? [] : [{
          run_id: runId,
          status: 'succeeded',
          trigger_kind: 'scheduled',
          completed_at: '2026-11-30T02:00:00Z',
        }],
        next_cursor: null,
      }));
    } else if (req.url.startsWith('/v1/me/dream/feed')) {
      res.end(JSON.stringify({
        items: emptyFeed ? [] : [{
          kind: 'digest',
          run_id: runId,
          title: 'Feed digest item',
          summary: '2 accepted',
        }],
        next_cursor: null,
      }));
    } else {
      res.end(JSON.stringify({}));
    }
  }, async ({ baseUrl, homeDir }) => {
    const listRes = await runSkill(['dream-list', '--status', 'succeeded'], { baseUrl, homeDir });
    assert.equal(listRes.code, 0);
    assert.match(listRes.stdout, /Dream Runs \(1\):/);
    assert.match(listRes.stdout, new RegExp(runId));

    const feedRes = await runSkill(['dream-feed', '--kind', 'digest'], { baseUrl, homeDir });
    assert.equal(feedRes.code, 0);
    assert.match(feedRes.stdout, /Dream Feed \(1\):/);

    // Auto-latest from runs?status=succeeded&limit=1
    const digestAuto = await runSkill(['dream-digest'], { baseUrl, homeDir });
    assert.equal(digestAuto.code, 0);
    assert.match(digestAuto.stdout, /Nightly consolidation/);
    assert.match(digestAuto.stdout, /Review API contract/);

    // Fallback to feed when runs empty
    emptyRuns = true;
    const digestFallback = await runSkill(['dream-digest', '--latest', '--json'], { baseUrl, homeDir });
    assert.equal(digestFallback.code, 0);
    assert.equal(JSON.parse(digestFallback.stdout).run_id, runId);

    // Clear message when no succeeded digest exists yet
    emptyFeed = true;
    const digestNone = await runSkill(['dream-digest'], { baseUrl, homeDir });
    assert.equal(digestNone.code, 0);
    assert.match(digestNone.stdout, /No succeeded Dream digest is available yet\./);
  });
});

test('P1-5 & P1-6: update --memory-type and read-only knowledge-search / search-knowledge', async () => {
  await withMockServer((req, res, body) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.method === 'PATCH' && req.url === '/v1/memories/mem-proc-1') {
      res.end(JSON.stringify({
        memory: {
          id: 'mem-proc-1',
          path: 'workflows/deploy',
          memory_type: body.memory_type,
        },
      }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/knowledge/search') {
      res.end(JSON.stringify({
        results: [{
          knowledge_item_id: 'ki-42',
          knowledge_base_id: 'kb-main',
          title: 'Release Checklist',
          snippet: 'Verify OIDC and skill gates before tagging.',
          score: 0.942,
        }],
        next_cursor: 'cur-next-2',
      }));
      return;
    }
    res.writeHead(404).end();
  }, async ({ baseUrl, homeDir, requests }) => {
    const updRes = await runSkill(['update', '--id', 'mem-proc-1', '--memory-type', 'procedure'], { baseUrl, homeDir });
    assert.equal(updRes.code, 0);
    assert.equal(requests[0].body.memory_type, 'procedure');
    assert.match(updRes.stdout, /Memory Type: procedure/);

    const ksTerm = await runSkill([
      'knowledge-search', '--query', 'OIDC gates', '--mode', 'hybrid', '--alpha', '0.7', '--k', '20', '--limit', '5',
    ], { baseUrl, homeDir });
    assert.equal(ksTerm.code, 0);
    assert.equal(requests[1].body.mode, 'hybrid');
    assert.equal(requests[1].body.alpha, 0.7);
    assert.equal(requests[1].body.k, 20);
    assert.match(ksTerm.stdout, /Knowledge Search Results \(1\):/);
    assert.match(ksTerm.stdout, /Release Checklist/);
    assert.match(ksTerm.stdout, /Next cursor: cur-next-2/);

    const badAlpha = await runSkill(['search-knowledge', '--query', 'OIDC', '--alpha', '1.5'], { baseUrl, homeDir });
    assert.equal(badAlpha.code, 1);
  });
});
