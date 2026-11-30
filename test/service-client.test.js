import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createServiceClient, assertServiceOrigin } from '../src/api/client.js';
import { ContractRequiredError, InterruptedError, UnknownOutcomeError } from '../src/api/errors.js';
import { rejectInputFlagConflicts, readJsonInput } from '../src/api/input.js';
import { createReadReceipt, readAndValidateReceipt } from '../src/api/read-receipt.js';
import { serviceHelpSchema } from '../src/api/contracts/help-schema.js';
import { serviceContext } from '../src/api/service-context.js';
import { collectSkillFiles } from '../src/api/upload-input.js';

function ioWith(fetch) {
  return { fetch, env: {}, stdin: { async *[Symbol.asyncIterator]() {} } };
}

test('CLI-01 accepts HTTPS and loopback HTTP only', () => {
  assert.equal(assertServiceOrigin('https://api.example.test/'), 'https://api.example.test');
  assert.equal(assertServiceOrigin('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080');
  assert.throws(() => assertServiceOrigin('http://api.example.test'), /HTTPS/);
  assert.throws(() => assertServiceOrigin('https://api.example.test/?target=other'), /query parameters/);
  assert.throws(() => assertServiceOrigin('https://api.example.test/#fragment'), /fragments/);
});

test('CLI-01 sends auth only to the configured origin and parses one JSON response', async () => {
  const requests = [];
  const client = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    io: ioWith(async (url, init) => {
      requests.push({ url, init });
      return new Response(JSON.stringify({ memory_id: 'mem-1', content: 'synthetic' }), { status: 201 });
    })
  });
  const result = await client.request({ method: 'POST', path: '/api/v1/remember', body: { content: 'synthetic', path: 'test' }, sideEffect: true });
  assert.equal(result.status, 201);
  assert.equal(result.data.memory_id, 'mem-1');
  assert.equal(new URL(requests[0].url).origin, 'https://api.example.test');
  assert.equal(requests[0].init.headers.authorization, 'Bearer synthetic-token-value');
  assert.equal(requests[0].init.redirect, 'error');
});

test('CLI-01 retries bounded read-only POST requests but never side effects', async () => {
  let calls = 0;
  const client = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    io: ioWith(async () => {
      calls += 1;
      return calls === 1
        ? new Response(JSON.stringify({ detail: 'busy' }), { status: 503 })
        : new Response(JSON.stringify({ results: [] }), { status: 200 });
    })
  });
  const result = await client.request({ method: 'POST', path: '/api/v1/knowledge/search', body: { query: 'test' }, sideEffect: false, retry: 'bounded' });
  assert.deepEqual(result.data, { results: [] });
  assert.equal(calls, 2);
});

test('UX-04 honors Retry-After and never starts a retry beyond the operation deadline', async () => {
  let calls = 0;
  const client = createServiceClient({
    baseUrl: 'https://api.example.test', token: 'synthetic-token-value',
    io: ioWith(async () => {
      calls += 1;
      return calls === 1
        ? new Response(JSON.stringify({ detail: 'slow down' }), { status: 429, headers: { 'retry-after': '1' } })
        : new Response(JSON.stringify({ results: [] }), { status: 200 });
    })
  });
  const started = Date.now();
  const response = await client.request({ method: 'GET', path: '/api/v1/recall', retry: 'bounded', deadlineMs: 2000 });
  assert.deepEqual(response.data, { results: [] });
  assert.equal(calls, 2);
  assert.ok(Date.now() - started >= 900);

  calls = 0;
  await assert.rejects(
    () => client.request({ method: 'GET', path: '/api/v1/recall', retry: 'bounded', deadlineMs: 20 }),
    (error) => error.code === 'REQUEST_DEADLINE_EXCEEDED'
  );
  assert.equal(calls, 1);
});

test('CLI-02 rejects credential-file origin mismatch and provides migration boundary', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-cli-origin-'));
  await fs.writeFile(path.join(tempDir, 'credentials.json'), JSON.stringify({
    token: 'synthetic-token-value',
    metadata: { baseUrl: 'https://trusted.example.test' }
  }));
  await assert.rejects(
    () => serviceContext(['--base-url', 'https://attacker.example.test'], {
      env: { XMEMO_CONFIG_HOME: tempDir },
      fetch: async () => new Response('{}')
    }),
    (error) => error.code === 'CREDENTIAL_ORIGIN_MISMATCH' && error.httpStatus === 401
  );
});

test('CLI-01 does not retry a side-effect request and reports unknown outcome on timeout', async () => {
  let calls = 0;
  const client = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    timeoutMs: 5,
    io: ioWith(async (_url, init) => {
      calls += 1;
      await new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    })
  });
  await assert.rejects(
    client.request({ method: 'POST', path: '/api/v1/remember', body: {}, sideEffect: true }),
    (error) => error instanceof UnknownOutcomeError && error.outcome === 'unknown'
  );
  assert.equal(calls, 1);
});

test('CLI-01 treats server errors after a side-effect request as an unknown outcome', async () => {
  let calls = 0;
  const client = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    io: ioWith(async () => {
      calls += 1;
      return new Response(JSON.stringify({ detail: 'upstream failed after dispatch' }), { status: 503 });
    })
  });
  await assert.rejects(
    client.request({ method: 'POST', path: '/api/v1/remember', body: {}, sideEffect: true, retry: 'bounded' }),
    (error) => error instanceof UnknownOutcomeError && error.httpStatus === 503 && error.outcome === 'unknown'
  );
  assert.equal(calls, 1);
});

test('CLI-02 rejects malformed stored credential origins without sending a token', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-cli-invalid-origin-'));
  await fs.writeFile(path.join(tempDir, 'credentials.json'), JSON.stringify({
    token: 'synthetic-token-value',
    metadata: { baseUrl: 'not-a-service-url' }
  }));
  let calls = 0;
  await assert.rejects(
    () => serviceContext([], {
      env: { XMEMO_CONFIG_HOME: tempDir },
      fetch: async () => { calls += 1; return new Response('{}'); }
    }),
    (error) => error.code === 'CREDENTIAL_ORIGIN_INVALID' && error.httpStatus === 401
  );
  assert.equal(calls, 0);
});

test('CLI-01 distinguishes a local read interruption from an unknown write outcome', async () => {
  const controller = new AbortController();
  const client = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    io: { ...ioWith(async (_url, init) => {
      await new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    }), signal: controller.signal }
  });
  const request = client.request({ method: 'GET', path: '/api/v1/recall', sideEffect: false });
  controller.abort();
  await assert.rejects(request, (error) => error instanceof InterruptedError && error.code === 'INTERRUPTED');
});

test('CLI-01 marks a missing contract without falling back to legacy write routes', async () => {
  const client = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    io: ioWith(async () => new Response(JSON.stringify({ detail: 'not found' }), { status: 404 }))
  });
  await assert.rejects(
    client.request({ method: 'POST', path: '/v1/skills/create', body: {}, sideEffect: true, operation: { contractRequired: true, name: 'cloud-skill.add' } }),
    (error) => error instanceof ContractRequiredError && error.code === 'SERVER_CONTRACT_REQUIRED'
  );
});

test('CLI-01 recursively redacts sensitive fields in service error data', async () => {
  const client = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    io: ioWith(async () => new Response(JSON.stringify({ detail: { message: 'denied', nested: { access_token: 'do-not-leak', safe: 'keep' } }, items: [{ secret: 'also-hide', id: 'item-1' }] }), { status: 403 }))
  });
  await assert.rejects(
    client.request({ method: 'GET', path: '/api/v1/recall' }),
    (error) => error.data.detail.nested.access_token === undefined
      && error.data.detail.nested.safe === 'keep'
      && error.data.items[0].secret === undefined
  );
});

test('CLI-01 gives document scope failures a precise reauthorization action', async () => {
  const client = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    io: ioWith(async () => new Response(JSON.stringify({ detail: { code: 'memory_write_scope_required', message: 'document upload requires memory:write' } }), { status: 403 }))
  });
  await assert.rejects(
    client.request({ method: 'POST', path: '/api/v1/documents', body: {}, sideEffect: true }),
    (error) => error.nextAction === 'xmemo account login --scopes knowledge:write,memory:write'
  );
});

test('CLI-01 gives knowledge scope failures the exact login command nextAction', async () => {
  const client = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    io: ioWith(async () => new Response(JSON.stringify({ detail: { code: 'knowledge_scope_required', message: 'knowledge:read scope required' } }), { status: 403 }))
  });
  await assert.rejects(
    client.request({ method: 'GET', path: '/api/v1/knowledge-bases', sideEffect: false }),
    (error) => error.nextAction === 'xmemo account login --scopes memory:read,memory:write,memory:restore,ledger:write,ledger:read,knowledge:read'
  );
});

test('CLI-01 rejects duplicate flag and JSON input fields', () => {
  assert.throws(() => rejectInputFlagConflicts({ title: 'from-json' }, [['--title', 'title']]), /conflicts/);
});

test('CLI-01 accepts UTF-8 BOM JSON input', async () => {
  const io = { stdin: { async *[Symbol.asyncIterator]() { yield '\ufeff{"query":"中文"}'; } } };
  assert.deepEqual(await readJsonInput(['--input', '-'], io), { query: '中文' });
});

test('CLI-01 accepts Windows PowerShell UTF-16LE JSON files and receipts', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-cli-utf16-'));
  const inputPath = path.join(tempDir, 'input.json');
  const receiptPath = path.join(tempDir, 'view.json');
  await fs.writeFile(inputPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('{"query":"中文"}', 'utf16le')]));
  await fs.writeFile(receiptPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(JSON.stringify({ schemaVersion: '1', serviceOrigin: 'https://api.example.test', resource: 'item-1', scope: 'personal', displayedRevision: 'rev-1' }), 'utf16le')]));
  assert.deepEqual(await readJsonInput(['--input', inputPath], { stdin: null }), { query: '中文' });
  const receipt = await readAndValidateReceipt(receiptPath, { baseUrl: 'https://api.example.test', resource: 'item-1', scope: 'personal' });
  assert.equal(receipt.schemaVersion, '1');
});

test('CLI-07 Cloud Skill directory input rejects secret-looking and binary files', async () => {
  const secretDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-cli-secret-skill-'));
  await fs.writeFile(path.join(secretDir, 'SKILL.md'), '# Safe root\n');
  await fs.writeFile(path.join(secretDir, '.env'), 'TOKEN=must-not-leave-disk\n');
  await assert.rejects(() => collectSkillFiles(secretDir), /sensitive-looking/);

  const binaryDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-cli-binary-skill-'));
  await fs.writeFile(path.join(binaryDir, 'SKILL.md'), '# Safe root\n');
  await fs.writeFile(path.join(binaryDir, 'asset.bin'), Buffer.from([0xff, 0xfe, 0xfd]));
  await assert.rejects(() => collectSkillFiles(binaryDir), /valid UTF-8/);
});

test('CLI-01 receipt binds origin and resource without credentials', async () => {
  const receipt = createReadReceipt({ baseUrl: 'https://api.example.test', resource: 'item-1', scope: 'personal', revision: 'rev-1', content: 'synthetic' });
  assert.equal(receipt.serviceOrigin, 'https://api.example.test');
  assert.equal(receipt.resource, 'item-1');
  assert.equal(Object.hasOwn(receipt, 'token'), false);
  await assert.rejects(() => readAndValidateReceipt('missing-receipt.json', { baseUrl: 'https://api.example.test' }), /Could not read receipt/);
});

test('CLI-01 help schema exposes registry metadata without advanced command menus', () => {
  const schema = serviceHelpSchema('knowledge.search');
  assert.equal(schema.sideEffect, false);
  assert.equal(schema.path, '/api/v1/knowledge/search');
  assert.equal(schema.options['--json'].type, 'boolean');
  assert.equal(serviceHelpSchema('revision.list'), null);
});

test('CLI-01 knowledge document help declares its conditional memory scope', () => {
  const schema = serviceHelpSchema('knowledge.add');
  assert.deepEqual(schema.conditionalScopes, ['memory:write', 'memory:read', 'knowledge:read']);
  assert.match(schema.scopeNotes[0], /Document upload/);
});

test('CLI-01 distinguishes commercial 409 capacity/readiness/schema refusals from CAS revision conflicts', async () => {
  // 1. Capacity exceeded -> non-retryable, Console /me or upgrade guidance
  const capacityClient = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    io: ioWith(async () => new Response(JSON.stringify({
      detail: { code: 'inventory_capacity_exceeded', reason: 'quota_exhausted', retryable: false }
    }), { status: 409 }))
  });
  await assert.rejects(
    capacityClient.request({ method: 'POST', path: '/api/v1/remember', body: {}, sideEffect: true }),
    (error) => error.code === 'CONFLICT'
      && error.retryable === false
      && /Console \(\/me\)|upgrade your plan/i.test(error.nextAction)
      && !/Reload the latest resource/i.test(error.nextAction)
  );

  // 2. Transient inventory readiness 409 -> retryable: true, bounded read retries succeed
  let transientCalls = 0;
  const transientClient = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    io: ioWith(async () => {
      transientCalls += 1;
      if (transientCalls === 1) {
        return new Response(JSON.stringify({
          detail: { code: 'inventory_census_incomplete', reason: 'reconciling', retryable: true, retry_after_seconds: 0 }
        }), { status: 409 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    })
  });
  const recovered = await transientClient.request({ method: 'GET', path: '/api/v1/recall', retry: 'bounded' });
  assert.deepEqual(recovered.data, { items: [] });
  assert.equal(transientCalls, 2);

  // 3. Schema prerequisite missing -> non-retryable, BYODB migration guidance
  const schemaClient = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    io: ioWith(async () => new Response(JSON.stringify({
      detail: 'BYODB receipt schema missing',
      code: 'inventory_byodb_receipt_schema_missing'
    }), { status: 409 }))
  });
  await assert.rejects(
    schemaClient.request({ method: 'POST', path: '/v1/memories/import', body: {}, sideEffect: true }),
    (error) => error.code === 'CONFLICT' && error.retryable === false && /BYODB schema migrations/i.test(error.nextAction)
  );

  // 4. Ordinary CAS revision conflict -> still advises reloading latest resource
  const casClient = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    io: ioWith(async () => new Response(JSON.stringify({ detail: 'expected_revision_id mismatch' }), { status: 409 }))
  });
  await assert.rejects(
    casClient.request({ method: 'PUT', path: '/v1/skills/s1/content', body: {}, sideEffect: true }),
    (error) => error.code === 'CONFLICT' && error.retryable === false && /Reload the latest resource/i.test(error.nextAction)
  );
});

test('CLI-01 classifies commercial 403 entitlement codes and non-retryable 429 quota_exhausted', async () => {
  for (const [code, expectedPattern] of [
    ['byodb_plan_required_for_write', /BYODB plan status.*upgrade your plan/i],
    ['byodb_managed_service_stopped', /BYODB plan status.*upgrade your plan/i],
    ['usage_feature_denied', /not enabled for your current plan/i],
    ['usage_subject_denied', /not enabled for your current plan/i],
    ['inventory_subject_denied', /not enabled for your current plan/i]
  ]) {
    const client = createServiceClient({
      baseUrl: 'https://api.example.test',
      token: 'synthetic-token-value',
      io: ioWith(async () => new Response(JSON.stringify({ detail: { code, reason: 'entitlement', retryable: false } }), { status: 403 }))
    });
    await assert.rejects(
      client.request({ method: 'GET', path: '/api/v1/recall' }),
      (error) => error.code === 'PERMISSION_DENIED' && error.retryable === false && expectedPattern.test(error.nextAction)
    );
  }

  let quotaCalls = 0;
  const quotaClient = createServiceClient({
    baseUrl: 'https://api.example.test',
    token: 'synthetic-token-value',
    io: ioWith(async () => {
      quotaCalls += 1;
      return new Response(JSON.stringify({
        detail: { code: 'usage_capacity_exceeded', reason: 'quota_exhausted', retryable: false }
      }), { status: 429 });
    })
  });
  await assert.rejects(
    quotaClient.request({ method: 'GET', path: '/api/v1/recall', retry: 'bounded' }),
    (error) => error.code === 'RATE_LIMITED' && error.retryable === false && /quota is exhausted/i.test(error.nextAction)
  );
  assert.equal(quotaCalls, 1, 'quota_exhausted 429 must not retry');
});

test('CLI-02 environment credential origin guard blocks untrusted --base-url and honors XMEMO_TRUSTED_ORIGIN', async () => {
  // 1. Env token (XMEMO_KEY or MEMORY_OS_API_KEY) blocked on untrusted --base-url
  await assert.rejects(
    () => serviceContext(['--base-url', 'https://attacker.example.test'], {
      env: { MEMORY_OS_API_KEY: 'env-token-value' },
      fetch: async () => new Response('{}')
    }),
    (error) => error.code === 'CREDENTIAL_ORIGIN_MISMATCH' && error.httpStatus === 401
  );

  // 2. Env token allowed when XMEMO_TRUSTED_ORIGIN matches --base-url
  const trusted = await serviceContext(['--base-url', 'https://trusted.example.test'], {
    env: { MEMORY_OS_API_KEY: 'env-token-value', XMEMO_TRUSTED_ORIGIN: 'https://trusted.example.test' },
    fetch: async () => new Response('{}')
  });
  assert.equal(trusted.baseUrl, 'https://trusted.example.test');
  assert.equal(trusted.token, 'env-token-value');

  // 3. XMEMO_TRUSTED_ORIGIN takes precedence and blocks mismatched XMEMO_BASE_URL
  await assert.rejects(
    () => serviceContext([], {
      env: {
        XMEMO_KEY: 'env-token-value',
        XMEMO_BASE_URL: 'https://other.example.test',
        XMEMO_TRUSTED_ORIGIN: 'https://trusted.example.test'
      },
      fetch: async () => new Response('{}')
    }),
    (error) => error.code === 'CREDENTIAL_ORIGIN_MISMATCH'
  );

  // 4. Surrogate hsurr: token restricted strictly to default https://xmemo.dev
  await assert.rejects(
    () => serviceContext([], {
      env: {
        XMEMO_KEY: 'hsurr:surrogate-secret',
        XMEMO_BASE_URL: 'https://trusted.example.test',
        XMEMO_TRUSTED_ORIGIN: 'https://trusted.example.test'
      },
      fetch: async () => new Response('{}')
    }),
    (error) => error.code === 'CREDENTIAL_ORIGIN_MISMATCH' && /Meta Muse surrogate/i.test(error.message)
  );

  // 5. OpenClaw sentinel requires active egress proxy and default origin
  await assert.rejects(
    () => serviceContext([], {
      env: { XMEMO_KEY: 'oc-sent-v2.abc_123.end' },
      fetch: async () => new Response('{}')
    }),
    (error) => error.code === 'CREDENTIAL_ORIGIN_MISMATCH' && /egress proxy/i.test(error.message)
  );
  const openclawOk = await serviceContext([], {
    env: {
      XMEMO_KEY: 'oc-sent-v2.abc_123.end',
      HTTPS_PROXY: 'http://127.0.0.1:9090',
      NODE_USE_ENV_PROXY: '1'
    },
    fetch: async () => new Response('{}')
  });
  assert.equal(openclawOk.baseUrl, 'https://xmemo.dev');
});
