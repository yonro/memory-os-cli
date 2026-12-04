import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';

import { hasFlag, optionValue, parsePositiveInteger } from '../src/core/args.js';
import { run } from '../src/cli.js';

async function invokeCli(args, options = {}) {
  let stdout = '';
  let stderr = '';
  const code = await run(args, {
    env: options.env ?? { XMEMO_KEY: 'test-token-value', XMEMO_URL: 'https://api.example.test' },
    stdin: Readable.from([options.stdin ?? '']),
    stdout: { write: (chunk) => { stdout += chunk; } },
    stderr: { write: (chunk) => { stderr += chunk; } },
    fetch: options.fetch
  });
  return { code, stdout, stderr };
}

test('Phase 3A: parsePositiveInteger rejects trailing garbage, floats, scientific notation, zero, and negatives', () => {
  assert.equal(parsePositiveInteger('42', '--limit'), 42);
  assert.equal(parsePositiveInteger(7, '--limit'), 7);

  for (const invalid of ['10abc', '3.14', '1e5', '0', '-5', '', 'NaN', '99999999999999999999']) {
    assert.throws(
      () => parsePositiveInteger(invalid, '--timeout-ms'),
      /--timeout-ms must be a positive integer\./,
      `Expected '${invalid}' to be rejected`
    );
  }
});

test('Phase 3A: optionValue and hasFlag stop at "--" end-of-options terminator and reject short-flag values', () => {
  assert.equal(hasFlag(['memory', 'search', '--', '--json'], '--json'), false);
  assert.equal(hasFlag(['memory', 'search', '--json', '--', 'query'], '--json'), true);

  assert.equal(
    optionValue(['memory', 'search', '--', '--base-url', 'https://evil.example.test'], '--base-url'),
    null
  );

  // Rejects short flag `-y` when user omitted value after `--client`
  assert.throws(
    () => optionValue(['--client', '-y'], '--client'),
    /Option --client requires a value\./
  );

  // Preserves `-` stdin sentinel
  assert.equal(optionValue(['--input', '-'], '--input'), '-');
});

test('Phase 3A: CLI router treats "-- --json" as positional search query rather than global JSON flag', async () => {
  let capturedQuery = null;
  const res = await invokeCli(['memory', 'search', '--', '--json'], {
    fetch: async (url) => {
      capturedQuery = new URL(url).searchParams.get('query') ?? new URL(url).searchParams.get('q');
      return new Response(JSON.stringify({ items: [{ id: 'mem-1', content: 'matched --json' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
  });

  assert.equal(res.code, 0, res.stderr);
  assert.equal(capturedQuery, '--json');
  // Human output rather than JSON envelope because --json was after `--`
  assert.throws(() => JSON.parse(res.stdout));
});

test('Phase 3A: inline "--content=--json" preserves flag-like text value without corrupting normalizeCliArgs', async () => {
  let capturedBody = null;
  const mockFetch = async (_url, init) => {
    capturedBody = JSON.parse(init.body);
    return new Response(JSON.stringify({ id: 'mem-flag-val', status: 'stored' }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  // Without standalone --json: human mode, content is literally "--json"
  const humanRes = await invokeCli(['memory', 'add', '--path', 'notes/cli', '--content=--json'], {
    fetch: mockFetch
  });
  assert.equal(humanRes.code, 0, humanRes.stderr);
  assert.equal(capturedBody?.content, '--json');
  assert.throws(() => JSON.parse(humanRes.stdout));

  // With standalone --json: JSON envelope mode, content is still literally "--json"
  capturedBody = null;
  const jsonRes = await invokeCli(['memory', 'add', '--path', 'notes/cli', '--content=--json', '--json'], {
    fetch: mockFetch
  });
  assert.equal(jsonRes.code, 0, jsonRes.stderr);
  assert.equal(capturedBody?.content, '--json');
  const parsed = JSON.parse(jsonRes.stdout);
  assert.equal(parsed.ok, true);
});

test('Phase 3B: documentation files stay aligned with unified registry, security reporting, and accurate paths', async () => {
  const repoRoot = process.cwd();
  const [addingClients, securityMd, mcpSetupGuide, readmeEn, readmeCn] = await Promise.all([
    fs.readFile(path.join(repoRoot, 'ADDING_CLIENTS.md'), 'utf8'),
    fs.readFile(path.join(repoRoot, 'SECURITY.md'), 'utf8'),
    fs.readFile(path.join(repoRoot, 'MCP-SETUP-GUIDE.md'), 'utf8'),
    fs.readFile(path.join(repoRoot, 'README.md'), 'utf8'),
    fs.readFile(path.join(repoRoot, 'README_CN.md'), 'utf8')
  ]);

  assert.match(addingClients, /CLIENT_REGISTRY/);
  assert.doesNotMatch(addingClients, /JSON_MCP_CLIENT_DEFINITIONS/);

  assert.match(securityMd, /https:\/\/github\.com\/yonro\/memory-os-cli\/security\/advisories\/new/);
  assert.match(securityMd, /support@xmemo\.dev/);

  assert.doesNotMatch(mcpSetupGuide, /\$\(uuidgen\)/);
  assert.doesNotMatch(mcpSetupGuide, /\[Guid\]::NewGuid\(\)/);
  assert.doesNotMatch(mcpSetupGuide, /~\/\.antigravity2\/mcp\.json/);
  assert.match(mcpSetupGuide, /~\/\.gemini\/config\/mcp_config\.json/);

  assert.match(readmeEn, /Node\.js 22\.22\.0 or later/);
  assert.match(readmeCn, /Node\.js 22\.22\.0 或更高版本/);
  assert.doesNotMatch(readmeEn, /5d0d280/);
  assert.doesNotMatch(readmeCn, /5d0d280/);
});
