import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync, { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { run } from '../src/cli.js';
import { fileURLToPath } from 'node:url';
import { defaultWindsurfConfigPath } from '../src/mcp/identity/paths.js';
import { PINNED_OPENCLAW_SKILL_VERSION, PINNED_SKILL_VERSION } from '../src/core/pins.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageJson = JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const CURRENT_VERSION = packageJson.version;

test('help documents privacy defaults', async () => {
  const result = await invoke(['help']);

  assert.equal(result.code, 0);
  assert.match(result.stdout, /XMemo CLI/);
  assert.match(result.stdout, /@xmemo\/client/);
  assert.match(result.stdout, /Alias: memory-os/);
  assert.match(result.stdout, /xmemo setup/);
  assert.match(result.stdout, /xmemo login/);
  assert.match(result.stdout, /xmemo doctor/);
  assert.match(result.stdout, /Safety/);
  assert.match(result.stdout, /never written to project configs/i);
});

test('skill install delegates to @xmemo/skill npm package', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-skill-test-'));
  const targetDir = path.join(tempDir, 'xmemo-skill-test');
  try {
    const calls = [];
    const mockChildOutput = JSON.stringify({
      package: '@xmemo/skill',
      skillVersion: '1.1.25',
      target: targetDir,
      dryRun: true,
      force: false,
      replaced: false,
      installed: false,
      networkUsed: false,
      tokenSent: false
    });
    const result = await invoke(['skill', 'install', '--dry-run', '--target', targetDir, '--json'], {
      cwd: tempDir,
      spawn: spawnStub(calls, { code: 0, stdout: mockChildOutput })
    });

    assert.equal(result.code, 0);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].options.shell, false);
    assert.equal(calls[1].options.shell, false);

    const packDest = calls[0].args[calls[0].args.indexOf('--pack-destination') + 1];
    const expectedPackArgs = [
      'pack',
      `@xmemo/skill@${PINNED_SKILL_VERSION}`,
      '--pack-destination',
      packDest,
      '--json'
    ];
    if (process.platform === 'win32') {
      assert.equal(calls[0].command, process.execPath);
      assert.match(calls[0].args[0], /npm-cli\.(m)?js$/);
      assert.deepEqual(calls[0].args.slice(1), expectedPackArgs);
    } else {
      assert.equal(calls[0].command, 'npm');
      assert.deepEqual(calls[0].args, expectedPackArgs);
    }

    const tgzPackage = calls[1].args[calls[1].args.indexOf('--package') + 1];
    const expectedExecArgs = [
      'exec',
      '--offline',
      '--package',
      tgzPackage,
      '--',
      'xmemo-skill',
      'install',
      '--target',
      targetDir,
      '--dry-run',
      '--json'
    ];
    if (process.platform === 'win32') {
      assert.equal(calls[1].command, process.execPath);
      assert.match(calls[1].args[0], /npm-cli\.(m)?js$/);
      assert.deepEqual(calls[1].args.slice(1), expectedExecArgs);
    } else {
      assert.equal(calls[1].command, 'npm');
      assert.deepEqual(calls[1].args, expectedExecArgs);
    }
    const report = JSON.parse(result.stdout);
    assert.equal(report.installed, false);
    assert.equal(report.networkUsed, true);
    assert.equal(report.source, 'npm');
    assert.equal(report.spec, PINNED_SKILL_VERSION);
    assert.equal(report.tokenSent, false);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('update dry-run documents npm global install command', async () => {
  const result = await invoke(['update', '--dry-run', '--json']);

  assert.equal(result.code, 0);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.package, '@xmemo/client');
  assert.equal(payload.dryRun, true);
  assert.deepEqual(payload.command.slice(1), ['install', '-g', '@xmemo/client@latest']);
  assert.match(payload.command[0], /^npm(\.cmd)?$/);
  assert.equal(payload.tokenSent, false);
  assert.equal(payload.projectFilesModified, false);
});

test('update runs npm global install and streams progress', async () => {
  const calls = [];
  const result = await invoke(['update'], {
    spawn: spawnStub(calls, { code: 0, stdout: 'updated package\n' })
  });

  assert.equal(result.code, 0);
  assert.equal(calls.length, 1);
  assert.match(calls[0].command, /^npm(\.cmd)?$/);
  assert.deepEqual(calls[0].args, ['install', '-g', '@xmemo/client@latest']);
  assert.match(result.stdout, /updated package/);
  assert.match(result.stdout, /Update complete/);
});

test('--update alias supports dry-run', async () => {
  const result = await invoke(['--update', '--dry-run']);

  assert.equal(result.code, 0);
  assert.match(result.stdout, /npm(\.cmd)? install -g @xmemo\/client@latest/);
  assert.match(result.stdout, /Dry run only/);
});

test('status does not send authorization tokens', async () => {
  const requests = [];
  const result = await invoke(['status', '--url', 'https://api.example.test', '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' },
    fetch: async (url, init) => {
      requests.push({ url, init });
      return { ok: true, status: 200 };
    }
  });

  assert.equal(result.code, 0);
  assert.equal(requests.length, 3);
  for (const request of requests) {
    assert.equal(request.init.headers.authorization, undefined);
  }
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('status uses hosted default service URL without sending tokens', async () => {
  const requests = [];
  const result = await invoke(['status', '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' },
    fetch: async (url, init) => {
      requests.push({ url, init });
      return { ok: true, status: 200 };
    }
  });

  assert.equal(result.code, 0);
  assert.deepEqual(requests.map((request) => request.url), [
    'https://xmemo.dev/.well-known/memory-os.json',
    'https://xmemo.dev/health',
    'https://xmemo.dev/ready'
  ]);
  for (const request of requests) {
    assert.equal(request.init.headers.authorization, undefined);
  }
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('token set refuses plaintext storage unless explicit', async () => {
  const result = await invoke(['token', 'set', '--from-stdin'], {
    stdin: 'mem_os_test_token_1234567890'
  });

  assert.equal(result.code, 2);
  assert.match(result.stderr, /requires --allow-plaintext/i);
});

test('login from stdin stores token in user credential file without printing it', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-login-'));
  const token = 'mem_os_test_token_1234567890';
  const result = await invoke(['login', '--from-stdin', '--allow-plaintext', '--json'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir },
    stdin: token
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, new RegExp(token));
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.tokenPrinted, false);
  assert.equal(payload.projectFilesModified, false);

  const credential = JSON.parse(await fs.readFile(path.join(tempDir, 'credentials.json'), 'utf8'));
  assert.equal(credential.token, token);
  assert.equal(credential.storage, 'user-scoped-credential-file');
  assert.equal(credential.encryption, 'none');
  assert.equal(credential.plaintextStorageConsent, true);
  assert.equal(payload.encryption, 'none');
});

test('login from stdin rejects unencrypted storage without explicit consent', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-login-reject-'));
  const result = await invoke(['login', '--from-stdin'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir },
    stdin: 'mem_os_test_token_1234567890'
  });

  assert.equal(result.code, 2);
  assert.match(result.stderr, /requires --allow-plaintext/i);
  await assert.rejects(fs.access(path.join(tempDir, 'credentials.json')));
});

test('token add from stdin stores token and status sees user credential', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-token-add-'));
  const token = 'mem_os_test_token_1234567890';
  const add = await invoke(['token', 'add', '--from-stdin', '--allow-plaintext'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir },
    stdin: token
  });

  assert.equal(add.code, 0);
  assert.doesNotMatch(add.stdout, new RegExp(token));

  const status = await invoke(['token', 'status'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir }
  });
  assert.equal(status.code, 0);
  assert.match(status.stdout, /User credential file: present/);
  assert.doesNotMatch(status.stdout, new RegExp(token));
});

test('auth status reports login state without printing tokens', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-auth-status-'));
  const token = 'mem_os_test_token_1234567890';
  await invoke(['login', '--from-stdin', '--allow-plaintext'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir },
    stdin: token
  });

  const status = await invoke(['auth', 'status', '--json'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir }
  });

  assert.equal(status.code, 0);
  assert.doesNotMatch(status.stdout, new RegExp(token));
  const payload = JSON.parse(status.stdout);
  assert.equal(payload.loggedIn, true);
  assert.equal(payload.tokenSource, 'user-credential-file');
  assert.equal(payload.userCredentialFile.present, true);
  assert.equal(payload.privacy.tokenPrinted, false);
  assert.equal(payload.privacy.projectFilesModified, false);
});

test('auth status shows stored device-login account without token warning noise', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-auth-account-'));
  const token = 'mem_os_test_token_1234567890';
  await invoke(['login', '--from-stdin', '--allow-plaintext'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir },
    stdin: token
  });
  const credentialPath = path.join(tempDir, 'credentials.json');
  const credential = JSON.parse(await fs.readFile(credentialPath, 'utf8'));
  credential.metadata.account = {
    userId: 'usr_real',
    email: 'real@example.test',
    displayName: 'Real User'
  };
  await fs.writeFile(credentialPath, `${JSON.stringify(credential, null, 2)}\n`);

  const status = await invoke(['auth', 'status'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir }
  });

  assert.equal(status.code, 0);
  assert.match(status.stdout, /Account: Real User <real@example\.test>/);
  assert.match(status.stdout, /Credential is ready; token value remains hidden\./);
  assert.doesNotMatch(status.stdout, /User credential file:/);
  assert.doesNotMatch(status.stdout, new RegExp(credentialPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(status.stdout, /Token values are never printed/);
  assert.doesNotMatch(status.stdout, new RegExp(token));
});

test('token status verify uses stored credential without printing it', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-token-verify-'));
  const token = 'mem_os_test_token_1234567890';
  await invoke(['token', 'add', '--from-stdin', '--allow-plaintext', '--base-url', 'https://api.example.test'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir },
    stdin: token
  });
  const requests = [];
  const status = await invoke(['token', 'status', '--verify', '--base-url', 'https://api.example.test'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir },
    fetch: async (url, init) => {
      requests.push({ url, init });
      return { ok: true, status: 200 };
    }
  });

  assert.equal(status.code, 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.example.test/mcp');
  assert.equal(requests[0].init.headers.authorization, `Bearer ${token}`);
  assert.doesNotMatch(status.stdout, new RegExp(token));
});

test('device login stores issued token without printing it', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-device-login-'));
  const token = 'mem_os_device_token_1234567890';
  const requests = [];
  const result = await invoke(['login', '--base-url', 'https://api.example.test', '--allow-plaintext', '--json'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir },
    fetch: async (url, init) => {
      requests.push({ url, init });
      if (url.endsWith('/api/v1/auth/device/start')) {
        return jsonResponse({
          device_code: 'device-code-1',
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://api.example.test/device',
          interval: 1,
          expires_in: 600
        });
      }
      return jsonResponse({
        access_token: token,
        user: {
          user_id: 'usr_real',
          email: 'real@example.test',
          display_name: 'Real User'
        }
      });
    }
  });

  assert.equal(result.code, 0);
  assert.equal(requests.length, 2);
  const startBody = JSON.parse(requests[0].init.body);
  assert.deepEqual(startBody.scopes, [
    'memory:read',
    'memory:write',
    'memory:restore',
    'ledger:write',
    'ledger:read',
    'knowledge:read'
  ]);
  assert.doesNotMatch(result.stdout, new RegExp(token));
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.deviceLogin, true);
  assert.deepEqual(payload.account, {
    userId: 'usr_real',
    email: 'real@example.test',
    displayName: 'Real User'
  });
  const credential = JSON.parse(await fs.readFile(path.join(tempDir, 'credentials.json'), 'utf8'));
  assert.equal(credential.token, token);
  assert.equal(credential.metadata.source, 'device-login');
  assert.deepEqual(credential.metadata.account, payload.account);
});

test('device login waits for the service approval window by default', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-device-login-window-'));
  const token = 'mem_os_device_token_1234567890';
  const originalNow = Date.now;
  const nowValues = [0, 0, 31_000];
  const sleeps = [];
  let polls = 0;
  Date.now = () => nowValues.shift() ?? 31_000;
  try {
    const result = await invoke(['login', '--base-url', 'https://api.example.test', '--allow-plaintext', '--json'], {
      env: { MEMORY_OS_CONFIG_HOME: tempDir },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetch: async (url) => {
        if (url.endsWith('/api/v1/auth/device/start')) {
          return jsonResponse({
            device_code: 'device-code-1',
            user_code: 'ABCD-EFGH',
            verification_uri: 'https://api.example.test/device',
            interval: 1,
            expires_in: 600
          });
        }
        polls += 1;
        if (polls === 1) {
          return devicePendingResponse();
        }
        return jsonResponse({ access_token: token });
      }
    });

    assert.equal(result.code, 0);
    assert.deepEqual(sleeps, [1000]);
    assert.equal(polls, 2);
  } finally {
    Date.now = originalNow;
  }
});

test('device login remains directly usable with interactive plaintext consent', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-device-login-text-'));
  const token = 'mem_os_device_token_1234567890';
  const result = await invoke(['login', '--base-url', 'https://api.example.test'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir },
    confirm: async () => true,
    fetch: async (url) => {
      if (url.endsWith('/api/v1/auth/device/start')) {
        return jsonResponse({
          device_code: 'device-code-1',
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://api.example.test/device',
          interval: 1,
          expires_in: 600
        });
      }
      return jsonResponse({
        access_token: token,
        user: {
          user_id: 'usr_real',
          email: 'real@example.test',
          display_name: 'Real User'
        }
      });
    }
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Signed in as: Real User <real@example\.test>/);
  assert.match(result.stdout, /Storage: unencrypted/);
  assert.match(result.stdout, /Optional check: xmemo auth status --verify/);
  assert.doesNotMatch(result.stdout, /stored securely/i);
  assert.doesNotMatch(result.stdout, new RegExp(token));
});

test('device login cancellation makes no network request and stores nothing', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-device-login-cancel-'));
  let requests = 0;
  const result = await invoke(['login'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir },
    confirm: async () => false,
    fetch: async () => {
      requests += 1;
      throw new Error('network should not be called');
    }
  });

  assert.equal(result.code, 0);
  assert.equal(requests, 0);
  assert.match(result.stderr, /No credential was stored/);
  await assert.rejects(fs.access(path.join(tempDir, 'credentials.json')));
});

test('non-interactive browser login requires explicit plaintext consent', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-device-login-noninteractive-'));
  let requests = 0;
  const result = await invoke(['login', '--json'], {
    env: { MEMORY_OS_CONFIG_HOME: tempDir },
    fetch: async () => {
      requests += 1;
      throw new Error('network should not be called');
    }
  });

  assert.equal(result.code, 2);
  assert.equal(requests, 0);
  assert.match(result.stderr, /requires --allow-plaintext/i);
});

test('auth-status is a compatibility alias for auth status', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'auth-status-alias-'));
  try {
    const env = { HOME: tempDir, USERPROFILE: tempDir, XMEMO_KEY: 'mem_os_test_token_1234567890' };
    const canonical = await invoke(['auth', 'status', '--json'], { env });
    const alias = await invoke(['auth-status', '--json'], { env });

    assert.equal(alias.code, canonical.code);
    assert.deepEqual(JSON.parse(alias.stdout), JSON.parse(canonical.stdout));
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('mcp codex config references env var without leaking token value', async () => {
  const result = await invoke(['mcp', 'add', 'codex', '--url', 'https://api.example.test'], {
    env: {
      HOME: '/tmp/example-home',
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /bearer_token_env_var = "XMEMO_KEY"/);
  assert.match(result.stdout, /url = "https:\/\/api\.example\.test\/mcp"/);
  // Codex sends http_headers verbatim, so the instance ID must come via env_http_headers.
  assert.match(result.stdout, /\[mcp_servers\.XMemo\.env_http_headers\]\nX-Memory-OS-Agent-Instance-ID = "XMEMO_AGENT_INSTANCE_ID"/);
  assert.doesNotMatch(result.stdout, /\$\{/);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('mcp codex config uses hosted default service URL', async () => {
  const result = await invoke(['mcp', 'add', 'codex'], {
    env: {
      HOME: '/tmp/example-home',
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /url = "https:\/\/xmemo\.dev\/mcp"/);
  assert.match(result.stdout, /bearer_token_env_var = "XMEMO_KEY"/);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('mcp list exposes supported clients without token values', async () => {
  const result = await invoke(['mcp', 'list', '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
  });

  assert.equal(result.code, 0);
  const clients = JSON.parse(result.stdout);
  assert.deepEqual(clients.map((client) => client.id), ['codex', 'grok', 'cursor', 'gemini-cli', 'antigravity', 'antigravity-ide', 'antigravity2', 'antigravity-cli', 'windsurf', 'cline', 'continue', 'claude-desktop', 'openclaw', 'kiro', 'kimi-code', 'zed', 'jetbrains', 'opencode', 'hermes', 'qwen', 'trae', 'trae-solo', 'claude-code', 'copilot-cli', 'muse-code', 'vscode']);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('doctor validates agent discovery without sending token values', async () => {
  const requests = [];
  const result = await invoke(['doctor', '--base-url', 'https://api.example.test', '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' },
    fetch: agentDiscoveryFetch(requests),
    nodeVersion: '22.0.0'
  });

  assert.equal(result.code, 0);
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.init.headers.authorization, undefined);
  }

  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.cli.package, '@xmemo/client');
  assert.equal(report.cli.version, CURRENT_VERSION);
  assert.equal(report.discovery.mcpUrl, 'https://api.example.test/mcp');
  assert.deepEqual(report.discovery.supportedClients, ['codex', 'copilot-cli', 'gemini-cli']);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('discovery show returns read-only agent discovery', async () => {
  const requests = [];
  const result = await invoke(['discovery', 'show', '--base-url', 'https://api.example.test', '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' },
    fetch: agentDiscoveryFetch(requests)
  });

  assert.equal(result.code, 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.headers.authorization, undefined);

  const discovery = JSON.parse(result.stdout);
  assert.equal(discovery.service, 'memory-os');
  assert.equal(discovery.security.no_remote_code_execution, true);
  assert.equal(discovery.security.token_in_discovery, false);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('mcp config emits generic template without token values', async () => {
  const result = await invoke(['mcp', 'config', '--client', 'generic', '--base-url', 'https://api.example.test', '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
  });

  assert.equal(result.code, 0);
  const template = JSON.parse(result.stdout);
  assert.equal(template.client, 'generic');
  assert.equal(template.snippet.mcpServers['XMemo'].url, 'https://api.example.test/mcp');
  assert.equal(template.snippet.mcpServers['XMemo'].headers.Authorization, 'Bearer ${XMEMO_KEY}');
  assert.equal(template.snippet.mcpServers['XMemo'].headers['X-Memory-OS-Agent-ID'], 'generic');
  assert.equal(template.snippet.mcpServers['XMemo'].headers['X-Memory-OS-Agent-Instance-ID'], '${XMEMO_AGENT_INSTANCE_ID}');
  assert.equal(template.writesTokenValue, false);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('mcp cursor config uses Cursor env reference syntax and generated identity guidance', async () => {
  const result = await invoke(['mcp', 'config', '--client', 'cursor', '--base-url', 'https://api.example.test', '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
  });

  assert.equal(result.code, 0);
  const template = JSON.parse(result.stdout);
  assert.equal(template.client, 'cursor');
  assert.equal(template.serverName, 'XMemo');
  assert.equal(template.snippet.mcpServers.XMemo.url, 'https://api.example.test/mcp');
  assert.equal(template.snippet.mcpServers.XMemo.headers.Authorization, 'Bearer ${env:XMEMO_KEY}');
  assert.equal(template.snippet.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'cursor');
  assert.equal(template.snippet.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], '${XMEMO_AGENT_INSTANCE_ID}');
  assert.equal(template.agentInstanceGeneration.automaticCommand, 'xmemo mcp add cursor --write');
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('mcp config for copilot-cli uses local proxy without token headers by default', async () => {
  const result = await invoke(['mcp', 'config', '--client', 'copilot-cli', '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
  });

  assert.equal(result.code, 0);
  const template = JSON.parse(result.stdout);
  assert.equal(template.client, 'copilot-cli');
  assert.equal(template.snippet.mcpServers['XMemo'].url, 'http://127.0.0.1:8765/mcp');
  assert.equal(template.snippet.mcpServers['XMemo'].headers, undefined);
  assert.equal(template.requiresLocalCommand, 'xmemo mcp proxy --port 8765');
  assert.equal(template.writesTokenValue, false);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('mcp config for copilot-cli can still emit remote env template', async () => {
  const result = await invoke(['mcp', 'config', '--client', 'copilot-cli', '--remote-env', '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
  });

  assert.equal(result.code, 0);
  const template = JSON.parse(result.stdout);
  assert.equal(template.snippet.mcpServers['XMemo'].url, 'https://xmemo.dev/mcp');
  assert.equal(template.snippet.mcpServers['XMemo'].headers.Authorization, 'Bearer ${XMEMO_KEY}');
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('mcp config for antigravity emits OAuth serverUrl config without token env', async () => {
  const result = await invoke(['mcp', 'config', '--client', 'antigravity', '--base-url', 'https://api.example.test', '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
  });

  assert.equal(result.code, 0);
  const template = JSON.parse(result.stdout);
  assert.equal(template.client, 'antigravity');
  assert.equal(template.authentication, 'oauth');
  assert.deepEqual(template.requiresEnv, []);
  assert.equal(template.snippet.mcpServers.XMemo.serverUrl, 'https://api.example.test/mcp');
  assert.equal(template.snippet.mcpServers.XMemo.url, undefined);
  assert.equal(template.snippet.mcpServers.XMemo.headers.Authorization, undefined);
  assert.equal(template.snippet.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'antigravity');
  assert.equal(template.snippet.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], '${XMEMO_AGENT_INSTANCE_ID}');
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('mcp config for antigravity2 emits OAuth serverUrl config without legacy type/url', async () => {
  const result = await invoke(['mcp', 'config', '--client', 'antigravity2', '--base-url', 'https://api.example.test', '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
  });

  assert.equal(result.code, 0);
  const template = JSON.parse(result.stdout);
  assert.equal(template.client, 'antigravity2');
  assert.equal(template.authentication, 'oauth');
  assert.equal(template.agentIdentity.agentId, 'antigravity');
  assert.deepEqual(template.requiresEnv, []);
  assert.equal(template.snippet.mcpServers.XMemo.serverUrl, 'https://api.example.test/mcp');
  assert.equal(template.snippet.mcpServers.XMemo.type, undefined);
  assert.equal(template.snippet.mcpServers.XMemo.url, undefined);
  assert.equal(template.snippet.mcpServers.XMemo.headers.Authorization, undefined);
  assert.equal(template.snippet.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'antigravity');
  assert.equal(template.snippet.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], '${XMEMO_AGENT_INSTANCE_ID}');
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('mcp config for antigravity IDE and CLI emit serverUrl without legacy keys', async () => {
  for (const clientId of ['antigravity-ide', 'antigravity-cli']) {
    const result = await invoke(['mcp', 'config', '--client', clientId, '--base-url', 'https://api.example.test', '--json'], {
      env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
    });

    assert.equal(result.code, 0);
    const template = JSON.parse(result.stdout);
    assert.equal(template.client, clientId);
    assert.equal(template.authentication, 'oauth');
    assert.equal(template.agentIdentity.agentId, 'antigravity');
    assert.deepEqual(template.requiresEnv, []);
    assert.equal(template.snippet.mcpServers.XMemo.serverUrl, 'https://api.example.test/mcp');
    assert.equal(template.snippet.mcpServers.XMemo.type, undefined);
    assert.equal(template.snippet.mcpServers.XMemo.url, undefined);
    assert.equal(template.snippet.mcpServers.XMemo.httpUrl, undefined);
    assert.equal(template.snippet.mcpServers.XMemo.headers.Authorization, undefined);
    assert.equal(template.snippet.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'antigravity');
    assert.equal(template.snippet.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], '${XMEMO_AGENT_INSTANCE_ID}');
    assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  }
});

test('env example emits shell-specific placeholders', async () => {
  const result = await invoke(['env', 'example', '--shell', 'bash', '--base-url', 'https://api.example.test'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /export XMEMO_URL="https:\/\/api\.example\.test"/);
  assert.match(result.stdout, /export MEMORY_OS_URL="https:\/\/api\.example\.test"/);
  assert.match(result.stdout, /export XMEMO_KEY="<paste-token-from-your-secret-store>"/);
  assert.match(result.stdout, /export XMEMO_AGENT_ID="<agent-family>"/);
  assert.match(result.stdout, /export XMEMO_AGENT_INSTANCE_ID="<stable-random-id-for-this-local-agent>"/);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('mcp cursor config can be merged into a user-scoped json file', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-cli-'));
  const configPath = path.join(tempDir, 'mcp.json');
  await fs.writeFile(configPath, `${JSON.stringify({ mcpServers: { existing: { url: 'https://existing.example/mcp' } } }, null, 2)}\n`);

  const result = await invoke(['mcp', 'add', 'cursor', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    env: {
      MEMORY_OS_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);

  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(config.mcpServers.existing.url, 'https://existing.example/mcp');
  assert.equal(config.mcpServers.XMemo.url, 'https://api.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.headers.Authorization, 'Bearer ${env:XMEMO_KEY}');
  assert.equal(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'cursor');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);

  const identity = JSON.parse(await fs.readFile(path.join(tempDir, 'device-instance.json'), 'utf8'));
  assert.equal(identity.deviceInstanceId, config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID']);
});

test('mcp antigravity config can be merged into a user-scoped json file', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-antigravity-'));
  const configPath = path.join(tempDir, 'mcp_config.json');
  await fs.writeFile(configPath, `${JSON.stringify({ mcpServers: { existing: { serverUrl: 'https://existing.example/mcp' } } }, null, 2)}\n`);

  const result = await invoke(['mcp', 'add', 'antigravity', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    env: {
      MEMORY_OS_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  assert.match(result.stdout, /will complete MCP OAuth on first use/);

  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(config.mcpServers.existing.serverUrl, 'https://existing.example/mcp');
  assert.equal(config.mcpServers.XMemo.serverUrl, 'https://api.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.url, undefined);
  assert.equal(config.mcpServers.XMemo.headers.Authorization, undefined);
  assert.equal(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'antigravity');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);

  const identity = JSON.parse(await fs.readFile(path.join(tempDir, 'device-instance.json'), 'utf8'));
  assert.equal(identity.deviceInstanceId, config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID']);
});

test('mcp antigravity-ide config can be merged into a user-scoped json file', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-antigravity-ide-'));
  const configPath = path.join(tempDir, 'mcp.json');
  await fs.writeFile(configPath, `${JSON.stringify({ mcpServers: { existing: { url: 'https://existing.example/mcp' } } }, null, 2)}\n`);

  const result = await invoke(['mcp', 'add', 'antigravity-ide', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    env: {
      MEMORY_OS_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  assert.match(result.stdout, /will complete MCP OAuth on first use/);

  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(config.mcpServers.existing.url, 'https://existing.example/mcp');
  assert.equal(config.mcpServers.XMemo.serverUrl, 'https://api.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.type, undefined);
  assert.equal(config.mcpServers.XMemo.url, undefined);
  assert.equal(config.mcpServers.XMemo.httpUrl, undefined);
  assert.equal(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'antigravity');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);
});

test('mcp antigravity2 config can be merged into a user-scoped json file', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-antigravity2-'));
  const configPath = path.join(tempDir, 'mcp.json');
  await fs.writeFile(configPath, `${JSON.stringify({ mcpServers: { existing: { url: 'https://existing.example/mcp' } } }, null, 2)}\n`);

  const result = await invoke(['mcp', 'add', 'antigravity2', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    env: {
      MEMORY_OS_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  assert.match(result.stdout, /will complete MCP OAuth on first use/);

  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(config.mcpServers.existing.url, 'https://existing.example/mcp');
  assert.equal(config.mcpServers.XMemo.serverUrl, 'https://api.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.type, undefined);
  assert.equal(config.mcpServers.XMemo.url, undefined);
  assert.equal(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'antigravity');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);
});

test('mcp antigravity-cli config can be merged into a user-scoped json file', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-antigravity-cli-'));
  const configPath = path.join(tempDir, 'settings.json');
  await fs.writeFile(configPath, `${JSON.stringify({ mcpServers: { existing: { url: 'https://existing.example/mcp' } } }, null, 2)}\n`);

  const result = await invoke(['mcp', 'add', 'antigravity-cli', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    env: {
      MEMORY_OS_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  assert.match(result.stdout, /will complete MCP OAuth on first use/);

  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(config.mcpServers.existing.url, 'https://existing.example/mcp');
  assert.equal(config.mcpServers.XMemo.serverUrl, 'https://api.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.httpUrl, undefined);
  assert.equal(config.mcpServers.XMemo.url, undefined);
  assert.equal(config.mcpServers.XMemo.headers.Authorization, undefined);
  assert.equal(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'antigravity');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);
});

test('mcp qwen config can be merged into a user-scoped json file', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-qwen-'));
  const configPath = path.join(tempDir, 'settings.json');
  await fs.writeFile(configPath, `${JSON.stringify({ mcpServers: { existing: { url: 'https://existing.example/mcp' } } }, null, 2)}\n`);

  const result = await invoke(['mcp', 'add', 'qwen', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    env: {
      MEMORY_OS_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);

  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(config.mcpServers.existing.url, 'https://existing.example/mcp');
  assert.equal(config.mcpServers.XMemo.httpUrl, 'https://api.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.url, undefined);
  assert.equal(config.mcpServers.XMemo.headers.Authorization, undefined);
  assert.equal(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'qwen');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);
});

test('mcp opencode config can be merged into a user-scoped json file', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-opencode-'));
  const configPath = path.join(tempDir, 'opencode.json');
  await fs.writeFile(configPath, `${JSON.stringify({ mcp: { existing: { type: 'remote', url: 'https://existing.example/mcp' } } }, null, 2)}\n`);

  const result = await invoke(['mcp', 'add', 'opencode', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    env: {
      MEMORY_OS_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);

  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(config.mcp.existing.url, 'https://existing.example/mcp');
  assert.equal(config.mcp.XMemo.type, 'remote');
  assert.equal(config.mcp.XMemo.url, 'https://api.example.test/mcp');
  assert.equal(config.mcp.XMemo.enabled, true);
  assert.equal(config.mcp.XMemo.headers.Authorization, undefined);
  assert.equal(config.mcp.XMemo.headers['X-Memory-OS-Agent-ID'], 'opencode');
  assert.match(config.mcp.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);
});

test('mcp claude-desktop points at the OAuth connector and keeps XMEMO_KEY out of env', async () => {
  const result = await invoke(['mcp', 'add', 'claude-desktop', '--url', 'https://api.example.test'], {
    env: {
      HOME: '/tmp/example-home',
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Customize > Connectors > Add custom connector \(URL https:\/\/api\.example\.test\/mcp, OAuth\)/);
  assert.doesNotMatch(result.stdout, /\$\{env:XMEMO_KEY\}/);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('mcp cursor prints no Claude Desktop credential hint', async () => {
  const result = await invoke(['mcp', 'add', 'cursor', '--url', 'https://api.example.test'], {
    env: { HOME: '/tmp/example-home' }
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /Add custom connector/);
});

test('mcp claude-code config passes token and agent headers to mcp-remote', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-claude-code-'));
  const configPath = path.join(tempDir, '.claude.json');
  await fs.writeFile(configPath, `${JSON.stringify({ mcpServers: { existing: { command: 'node' } } }, null, 2)}\n`);

  const result = await invoke(['mcp', 'add', 'claude-code', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    env: {
      MEMORY_OS_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.deepEqual(config.mcpServers.XMemo.args, [
    '-y',
    'mcp-remote',
    'https://api.example.test/mcp',
    '--header',
    'Authorization:Bearer ${XMEMO_KEY}',
    '--header',
    'X-Memory-OS-Agent-ID:claude-code',
    '--header',
    'X-Memory-OS-Agent-Instance-ID:${XMEMO_AGENT_INSTANCE_ID}'
  ]);
  assert.equal(config.mcpServers.XMemo.env.XMEMO_KEY, undefined);
  assert.match(config.mcpServers.XMemo.env.XMEMO_AGENT_INSTANCE_ID, /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);
});

test('mcp hermes merge into existing yaml preserves auth and agent headers', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-hermes-'));
  const configPath = path.join(tempDir, 'config.yaml');
  await fs.writeFile(configPath, 'theme: dark\nmcp_servers:\n  existing:\n    command: node\n');

  const result = await invoke(['mcp', 'add', 'hermes', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    env: {
      MEMORY_OS_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const config = await fs.readFile(configPath, 'utf8');
  assert.match(config, /theme: dark/);
  assert.match(config, /Authorization:Bearer \$\{XMEMO_KEY\}/);
  assert.match(config, /X-Memory-OS-Agent-ID:hermes/);
  assert.match(config, /X-Memory-OS-Agent-Instance-ID:\$\{XMEMO_AGENT_INSTANCE_ID\}/);
  assert.match(config, /XMEMO_AGENT_INSTANCE_ID: "xmemo-/);
  assert.doesNotMatch(config, /secret-token-that-must-not-leak/);
});

test('setup hermes installs native plugin and syncs shared credential without MCP by default', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-hermes-'));
  const hermesHome = path.join(tempDir, '.hermes');
  const token = 'shared-login-token-that-must-not-leak';
  const calls = [];
  await fs.mkdir(tempDir, { recursive: true });
  await fs.writeFile(
    path.join(tempDir, 'credentials.json'),
    `${JSON.stringify({ version: 1, token, storage: 'user-scoped-credential-file' }, null, 2)}\n`
  );

  const result = await invoke(['setup', 'hermes', '--url', 'https://api.example.test', '--hermes-home', hermesHome, '--json'], {
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XMEMO_CONFIG_HOME: tempDir
    },
    fetch: discoveryFetch(),
    spawn: spawnStub(calls)
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, new RegExp(token));
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'hermes');
  assert.equal(plan.selectedClient.credential.source, 'shared-credential');
  assert.equal(plan.selectedClient.credential.hermesEnvSynced, true);
  assert.equal(plan.selectedClient.nativePlugin.installed, true);
  assert.equal(plan.selectedClient.mcp.enabled, false);
  assert.equal(plan.selectedClient.mcp.written, false);
  assert.deepEqual(calls.map((call) => call.args), [
    ['--version'],
    ['plugins', 'install', 'xmemo']
  ]);

  const envFile = await fs.readFile(path.join(hermesHome, '.env'), 'utf8');
  assert.match(envFile, new RegExp(`XMEMO_KEY=${token}`));

  await assert.rejects(fs.readFile(path.join(hermesHome, 'config.yaml'), 'utf8'), /ENOENT/);
});

test('setup hermes --with-mcp writes hosted MCP fallback', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-hermes-mcp-'));
  const hermesHome = path.join(tempDir, '.hermes');
  const calls = [];
  const result = await invoke(['setup', 'hermes', '--url', 'https://api.example.test', '--hermes-home', hermesHome, '--with-mcp', '--json'], {
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch(),
    spawn: spawnStub(calls)
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.nativePlugin.installed, true);
  assert.equal(plan.selectedClient.mcp.enabled, true);
  assert.equal(plan.selectedClient.mcp.written, true);

  const config = await fs.readFile(path.join(hermesHome, 'config.yaml'), 'utf8');
  assert.match(config, /Authorization:Bearer \$\{XMEMO_KEY\}/);
  assert.match(config, /X-Memory-OS-Agent-ID:hermes/);
  assert.doesNotMatch(config, /secret-token-that-must-not-leak/);
});

test('setup hermes --mcp-only writes only hosted MCP fallback', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-hermes-mcp-only-'));
  const hermesHome = path.join(tempDir, '.hermes');
  const calls = [];
  const result = await invoke(['setup', 'hermes', '--url', 'https://api.example.test', '--hermes-home', hermesHome, '--mcp-only', '--json'], {
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch(),
    spawn: spawnStub(calls)
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.setupMode, 'mcp-only');
  assert.equal(plan.selectedClient.nativePlugin.installed, false);
  assert.equal(plan.selectedClient.nativePlugin.skipped, true);
  assert.equal(plan.selectedClient.credential.hermesEnvSynced, false);
  assert.equal(plan.selectedClient.mcp.enabled, true);
  assert.equal(plan.selectedClient.mcp.written, true);
  assert.equal(calls.length, 0);

  const config = await fs.readFile(path.join(hermesHome, 'config.yaml'), 'utf8');
  assert.match(config, /Authorization:Bearer \$\{XMEMO_KEY\}/);
  assert.doesNotMatch(config, /secret-token-that-must-not-leak/);
  await assert.rejects(fs.readFile(path.join(hermesHome, '.env'), 'utf8'), /ENOENT/);
});

test('setup hermes backfills shared credential from existing Hermes env', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-hermes-backfill-'));
  const hermesHome = path.join(tempDir, '.hermes');
  const token = 'hermes-env-token-that-must-not-leak';
  await fs.mkdir(hermesHome, { recursive: true });
  await fs.writeFile(path.join(hermesHome, '.env'), `XMEMO_KEY=${token}\n`);

  const result = await invoke(['setup', 'hermes', '--url', 'https://api.example.test', '--hermes-home', hermesHome, '--no-plugin', '--json'], {
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XMEMO_CONFIG_HOME: tempDir
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, new RegExp(token));
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.credential.source, 'hermes-env');
  assert.equal(plan.selectedClient.credential.sharedCredentialBackfilled, true);
  assert.equal(plan.selectedClient.nativePlugin.skipped, true);

  const credential = JSON.parse(await fs.readFile(path.join(tempDir, 'credentials.json'), 'utf8'));
  assert.equal(credential.token, token);
  assert.equal(credential.metadata.source, 'hermes-env-sync');
});

test('setup discovers hosted service without sending token values', async () => {
  const requests = [];
  const result = await invoke(['setup', '--url', 'https://api.example.test', '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' },
    fetch: async (url, init) => {
      requests.push({ url, init });
      if (url.endsWith('/.well-known/memory-os.json')) {
        return jsonResponse({
          service: 'memory-os',
          urls: {
            api_base: 'https://api.example.test',
            mcp: 'https://mcp.example.test/mcp',
            guide: 'https://api.example.test/guide',
            docs: 'https://docs.example.test/memory-os',
            token_portal: 'https://console.example.test/tokens',
            onboarding_status: 'https://api.example.test/v1/onboarding/status'
          },
          clients: {
            mcp: [
              { id: 'codex', config_endpoint: 'https://api.example.test/v1/mcp/config/codex' },
              { id: 'cursor', config_endpoint: 'https://api.example.test/v1/mcp/config/cursor' }
            ]
          },
          auth: {
            token_env_var: 'XMEMO_KEY',
            token_in_discovery: false
          },
          agent_boundary: {
            client_allowed: ['discover_service', 'configure_local_mcp'],
            admin_required: ['issue_token', 'run_database_migration']
          }
        });
      }
      return jsonResponse({
        ready: true,
        requirements: {
          token_required: true,
          token_env_var: 'XMEMO_KEY',
          token_portal_url: 'https://console.example.test/tokens'
        }
      });
    }
  });

  assert.equal(result.code, 0);
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.init.headers.authorization, undefined);
  }

  const plan = JSON.parse(result.stdout);
  assert.equal(plan.mcpUrl, 'https://mcp.example.test/mcp');
  assert.equal(plan.tokenPortalUrl, 'https://console.example.test/tokens');
  assert.deepEqual(plan.boundaries.adminRequired, ['issue_token', 'run_database_migration']);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
});

test('setup writes cursor config from discovered mcp url without token value', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-'));
  const result = await invoke(['setup', '--url', 'https://api.example.test', '--client', 'cursor', '--write', '--json'], {
    env: {
      HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);

  const configPath = path.join(tempDir, '.cursor', 'mcp.json');
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(config.mcpServers.XMemo.url, 'https://mcp.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.headers.Authorization, 'Bearer ${env:XMEMO_KEY}');
  assert.equal(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'cursor');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);
});

test('setup cursor shorthand writes config and profile with --yes', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-cursor-'));
  const result = await invoke(['setup', 'cursor', '--url', 'https://api.example.test', '--yes', '--json'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'cursor');
  assert.equal(plan.selectedClient.written, true);
  assert.equal(plan.selectedClient.behaviorProfile.targetPath, path.join(tempDir, '.cursor', 'memory-profile.md'));
  assert.equal(plan.selectedClient.behaviorProfile.written, true);
  assert.equal(plan.selectedClient.behaviorProfile.writesTokenValue, false);

  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.cursor', 'mcp.json'), 'utf8'));
  assert.equal(config.mcpServers.XMemo.url, 'https://mcp.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.headers.Authorization, 'Bearer ${env:XMEMO_KEY}');

  const profile = await fs.readFile(path.join(tempDir, '.cursor', 'memory-profile.md'), 'utf8');
  assert.match(profile, /## XMemo memory/);
  assert.match(profile, /recall/);
  assert.doesNotMatch(profile, /secret-token-that-must-not-leak/);
});

test('setup cursor shorthand with --json alone does not write behavior profile', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-cursor-json-'));
  const result = await invoke(['setup', 'cursor', '--url', 'https://api.example.test', '--json'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.written, true);
  assert.equal(plan.selectedClient.behaviorProfile.written, false);
  assert.equal(plan.selectedClient.behaviorProfile.accepted, false);
  await assert.rejects(fs.readFile(path.join(tempDir, '.cursor', 'memory-profile.md'), 'utf8'), /ENOENT/);
});

test('setup --all auto-detects and configures all local clients', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-all-'));
  
  await fs.mkdir(path.join(tempDir, '.cursor'), { recursive: true });
  await fs.mkdir(path.join(tempDir, '.continue'), { recursive: true });
  await fs.mkdir(path.join(tempDir, '.qwen'), { recursive: true });
  await fs.mkdir(path.join(tempDir, '.config', 'opencode'), { recursive: true });
  
  const traeConfigDir = process.platform === 'win32'
    ? path.join(tempDir, 'AppData', 'Roaming', 'Trae', 'User')
    : process.platform === 'darwin'
      ? path.join(tempDir, 'Library', 'Application Support', 'Trae', 'User')
      : path.join(tempDir, '.config', 'Trae', 'User');
  await fs.mkdir(traeConfigDir, { recursive: true });

  const traeSoloConfigDir = process.platform === 'win32'
    ? path.join(tempDir, 'AppData', 'Roaming', 'TRAE SOLO', 'User')
    : process.platform === 'darwin'
      ? path.join(tempDir, 'Library', 'Application Support', 'TRAE SOLO', 'User')
      : path.join(tempDir, '.config', 'TRAE SOLO', 'User');
  await fs.mkdir(traeSoloConfigDir, { recursive: true });
  
  const result = await invoke(['setup', '--all', '--write', '--url', 'https://api.example.test', '--json'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      APPDATA: path.join(tempDir, 'AppData', 'Roaming'),
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.detectedClients.length, 7);

  const cursorPlan = plan.detectedClients.find(c => c.id === 'cursor');
  const continuePlan = plan.detectedClients.find(c => c.id === 'continue');
  const qwenPlan = plan.detectedClients.find(c => c.id === 'qwen');
  const opencodePlan = plan.detectedClients.find(c => c.id === 'opencode');
  const traePlan = plan.detectedClients.find(c => c.id === 'trae');
  const traeSoloPlan = plan.detectedClients.find(c => c.id === 'trae-solo');
  const claudeCodePlan = plan.detectedClients.find(c => c.id === 'claude-code');

  assert.ok(cursorPlan);
  assert.ok(continuePlan);
  assert.ok(qwenPlan);
  assert.ok(opencodePlan);
  assert.ok(traePlan);
  assert.ok(traeSoloPlan);
  assert.ok(claudeCodePlan);
  assert.equal(cursorPlan.written, true);
  assert.equal(continuePlan.written, true);
  assert.equal(qwenPlan.written, true);
  assert.equal(opencodePlan.written, true);
  assert.equal(traePlan.written, true);
  assert.equal(traeSoloPlan.written, true);
  assert.equal(claudeCodePlan.written, true);

  const cursorConfig = JSON.parse(await fs.readFile(path.join(tempDir, '.cursor', 'mcp.json'), 'utf8'));
  assert.equal(cursorConfig.mcpServers.XMemo.url, 'https://mcp.example.test/mcp');

  const continueConfig = JSON.parse(await fs.readFile(path.join(tempDir, '.continue', 'config.json'), 'utf8'));
  assert.equal(continueConfig.mcpServers.XMemo.transport.url, 'https://mcp.example.test/mcp');

  const qwenConfig = JSON.parse(await fs.readFile(path.join(tempDir, '.qwen', 'settings.json'), 'utf8'));
  assert.equal(qwenConfig.mcpServers.XMemo.httpUrl, 'https://mcp.example.test/mcp');
  assert.equal(qwenConfig.mcpServers.XMemo.headers.Authorization, undefined);
  assert.equal(qwenConfig.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'qwen');
  assert.match(qwenConfig.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);

  const opencodeConfig = JSON.parse(await fs.readFile(path.join(tempDir, '.config', 'opencode', 'opencode.json'), 'utf8'));
  assert.equal(opencodeConfig.mcp.XMemo.type, 'remote');
  assert.equal(opencodeConfig.mcp.XMemo.url, 'https://mcp.example.test/mcp');
  assert.equal(opencodeConfig.mcp.XMemo.enabled, true);
  assert.equal(opencodeConfig.mcp.XMemo.headers.Authorization, undefined);
  assert.equal(opencodeConfig.mcp.XMemo.headers['X-Memory-OS-Agent-ID'], 'opencode');
  assert.match(opencodeConfig.mcp.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);

  const traeConfig = JSON.parse(await fs.readFile(path.join(traeConfigDir, 'mcp.json'), 'utf8'));
  assert.equal(traeConfig.mcpServers.XMemo.command, 'npx');
  assert.deepEqual(traeConfig.mcpServers.XMemo.args, [
    '-y',
    'mcp-remote',
    'https://mcp.example.test/mcp',
    '--header',
    'Authorization:Bearer ${XMEMO_KEY}',
    '--header',
    'X-Memory-OS-Agent-ID:trae',
    '--header',
    'X-Memory-OS-Agent-Instance-ID:${XMEMO_AGENT_INSTANCE_ID}'
  ]);
  assert.equal(traeConfig.mcpServers.XMemo.env.XMEMO_KEY, undefined);
  assert.match(traeConfig.mcpServers.XMemo.env.XMEMO_AGENT_INSTANCE_ID, /^xmemo-/);

  const traeSoloConfig = JSON.parse(await fs.readFile(path.join(traeSoloConfigDir, 'mcp.json'), 'utf8'));
  assert.equal(traeSoloConfig.mcpServers.XMemo.command, 'npx');
  assert.deepEqual(traeSoloConfig.mcpServers.XMemo.args, [
    '-y',
    'mcp-remote',
    'https://mcp.example.test/mcp',
    '--header',
    'Authorization:Bearer ${XMEMO_KEY}',
    '--header',
    'X-Memory-OS-Agent-ID:trae-solo',
    '--header',
    'X-Memory-OS-Agent-Instance-ID:${XMEMO_AGENT_INSTANCE_ID}'
  ]);
  assert.equal(traeSoloConfig.mcpServers.XMemo.env.XMEMO_KEY, undefined);
  assert.match(traeSoloConfig.mcpServers.XMemo.env.XMEMO_AGENT_INSTANCE_ID, /^xmemo-/);

  const claudeCodeConfig = JSON.parse(await fs.readFile(path.join(tempDir, '.claude.json'), 'utf8'));
  assert.equal(claudeCodeConfig.mcpServers.XMemo.command, 'npx');
});

test('setup --all --profile writes behavior profiles for detected clients', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-all-profile-'));
  
  await fs.mkdir(path.join(tempDir, '.cursor'), { recursive: true });
  await fs.mkdir(path.join(tempDir, '.trae'), { recursive: true });
  
  const traeConfigDir = process.platform === 'win32'
    ? path.join(tempDir, 'AppData', 'Roaming', 'Trae', 'User')
    : process.platform === 'darwin'
      ? path.join(tempDir, 'Library', 'Application Support', 'Trae', 'User')
      : path.join(tempDir, '.config', 'Trae', 'User');
  await fs.mkdir(traeConfigDir, { recursive: true });

  const result = await invoke(['setup', '--all', '--write', '--profile', '--url', 'https://api.example.test', '--json'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      APPDATA: path.join(tempDir, 'AppData', 'Roaming'),
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  const plan = JSON.parse(result.stdout);
  const cursorPlan = plan.detectedClients.find(c => c.id === 'cursor');
  const traePlan = plan.detectedClients.find(c => c.id === 'trae');
  
  assert.ok(cursorPlan);
  assert.equal(cursorPlan.written, true);
  assert.ok(cursorPlan.behaviorProfile);
  assert.equal(cursorPlan.behaviorProfile.installed, true);

  assert.ok(traePlan);
  assert.equal(traePlan.written, true);
  assert.ok(traePlan.behaviorProfile);
  assert.equal(traePlan.behaviorProfile.installed, true);

  const profile = await fs.readFile(path.join(tempDir, '.cursor', 'memory-profile.md'), 'utf8');
  assert.match(profile, /## XMemo memory/);
  assert.match(profile, /recall/);

  const traeProfile = await fs.readFile(path.join(tempDir, '.trae', 'memory-profile.md'), 'utf8');
  assert.match(traeProfile, /## XMemo memory/);
  assert.match(traeProfile, /recall/);
});

test('uninstall cursor --yes removes XMemo but preserves other servers', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-cursor-'));
  await fs.mkdir(path.join(tempDir, '.cursor'), { recursive: true });
  const cursorConfigPath = path.join(tempDir, '.cursor', 'mcp.json');
  await fs.writeFile(cursorConfigPath, JSON.stringify({
    mcpServers: {
      XMemo: { url: 'https://mcp.example.test/mcp' },
      OtherServer: { url: 'https://other.example.test/mcp' }
    }
  }, null, 2));

  const result = await invoke(['uninstall', 'cursor', '--yes'], {
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Removed/);
  assert.match(result.stdout, /Cursor/);

  const config = JSON.parse(await fs.readFile(cursorConfigPath, 'utf8'));
  assert.equal(config.mcpServers.XMemo, undefined);
  assert.equal(config.mcpServers.OtherServer.url, 'https://other.example.test/mcp');
});

test('uninstall --all --dry-run previews removals without writing', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-all-dry-'));
  await fs.mkdir(path.join(tempDir, '.cursor'), { recursive: true });
  await fs.mkdir(path.join(tempDir, '.continue'), { recursive: true });
  await fs.writeFile(path.join(tempDir, '.cursor', 'mcp.json'), JSON.stringify({
    mcpServers: { XMemo: { url: 'https://mcp.example.test/mcp' } }
  }, null, 2));
  await fs.writeFile(path.join(tempDir, '.continue', 'config.json'), JSON.stringify({
    mcpServers: { XMemo: { transport: { url: 'https://mcp.example.test/mcp' } } }
  }, null, 2));

  const result = await invoke(['uninstall', '--all', '--dry-run'], {
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /dry run/);
  assert.match(result.stdout, /Cursor/);
  assert.match(result.stdout, /Continue/);

  const cursorConfig = JSON.parse(await fs.readFile(path.join(tempDir, '.cursor', 'mcp.json'), 'utf8'));
  assert.ok(cursorConfig.mcpServers.XMemo);
  const continueConfig = JSON.parse(await fs.readFile(path.join(tempDir, '.continue', 'config.json'), 'utf8'));
  assert.ok(continueConfig.mcpServers.XMemo);
});

test('uninstall --all --yes removes XMemo from all detected clients', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-all-yes-'));
  await fs.mkdir(path.join(tempDir, '.cursor'), { recursive: true });
  await fs.mkdir(path.join(tempDir, '.continue'), { recursive: true });
  await fs.writeFile(path.join(tempDir, '.cursor', 'mcp.json'), JSON.stringify({
    mcpServers: { XMemo: { url: 'https://mcp.example.test/mcp' }, OtherServer: { url: 'https://other.test/mcp' } }
  }, null, 2));
  await fs.writeFile(path.join(tempDir, '.continue', 'config.json'), JSON.stringify({
    mcpServers: { XMemo: { transport: { url: 'https://mcp.example.test/mcp' } } }
  }, null, 2));

  const result = await invoke(['uninstall', '--all', '--yes'], {
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Removed/);

  const cursorConfig = JSON.parse(await fs.readFile(path.join(tempDir, '.cursor', 'mcp.json'), 'utf8'));
  assert.equal(cursorConfig.mcpServers.XMemo, undefined);
  assert.equal(cursorConfig.mcpServers.OtherServer.url, 'https://other.test/mcp');
  const continueConfig = JSON.parse(await fs.readFile(path.join(tempDir, '.continue', 'config.json'), 'utf8'));
  assert.equal(continueConfig.mcpServers.XMemo, undefined);
});

test('uninstall --all --yes --profiles removes behavior profiles too', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-all-profiles-'));
  await fs.mkdir(path.join(tempDir, '.cursor'), { recursive: true });
  await fs.writeFile(path.join(tempDir, '.cursor', 'mcp.json'), JSON.stringify({
    mcpServers: { XMemo: { url: 'https://mcp.example.test/mcp' } }
  }, null, 2));
  await fs.writeFile(path.join(tempDir, '.cursor', 'memory-profile.md'), '## User content\n\n<!-- xmemo:profile:start -->\nXMemo profile\n<!-- xmemo:profile:end -->\n');

  const result = await invoke(['uninstall', '--all', '--yes', '--profiles'], {
    cwd: tempDir,
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Removed/);
  assert.match(result.stdout, /Profile:.*\(removed\)/);

  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.cursor', 'mcp.json'), 'utf8'));
  assert.equal(config.mcpServers.XMemo, undefined);
  const profile = await fs.readFile(path.join(tempDir, '.cursor', 'memory-profile.md'), 'utf8');
  assert.doesNotMatch(profile, /XMemo profile/);
  assert.match(profile, /User content/);
});

test('uninstall --all without confirmation cancels', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-cancel-'));
  await fs.mkdir(path.join(tempDir, '.cursor'), { recursive: true });
  await fs.writeFile(path.join(tempDir, '.cursor', 'mcp.json'), JSON.stringify({
    mcpServers: { XMemo: { url: 'https://mcp.example.test/mcp' } }
  }, null, 2));

  const result = await invoke(['uninstall', '--all'], {
    env: { HOME: tempDir, USERPROFILE: tempDir },
    stdin: 'n\n'
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Uninstall cancelled/);

  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.cursor', 'mcp.json'), 'utf8'));
  assert.ok(config.mcpServers.XMemo);
});

test('uninstall --all --json emits dry-run plan without prompting or writing', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-json-dry-'));
  await fs.mkdir(path.join(tempDir, '.cursor'), { recursive: true });
  await fs.writeFile(path.join(tempDir, '.cursor', 'mcp.json'), JSON.stringify({
    mcpServers: { XMemo: { url: 'https://mcp.example.test/mcp' } }
  }, null, 2));

  const result = await invoke(['uninstall', '--all', '--json'], {
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 0);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.dryRun, true);
  assert.equal(plan.write, false);
  assert.equal(plan.removed.length, 1);
  assert.equal(plan.removed[0].id, 'cursor');

  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.cursor', 'mcp.json'), 'utf8'));
  assert.ok(config.mcpServers.XMemo);
});

test('uninstall --all --json --yes writes and emits result', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-json-yes-'));
  await fs.mkdir(path.join(tempDir, '.cursor'), { recursive: true });
  await fs.writeFile(path.join(tempDir, '.cursor', 'mcp.json'), JSON.stringify({
    mcpServers: { XMemo: { url: 'https://mcp.example.test/mcp' } }
  }, null, 2));

  const result = await invoke(['uninstall', '--all', '--json', '--yes'], {
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 0);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.dryRun, false);
  assert.equal(plan.write, true);
  assert.equal(plan.removed.length, 1);

  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.cursor', 'mcp.json'), 'utf8'));
  assert.equal(config.mcpServers.XMemo, undefined);
});

test('uninstall --all continues after invalid config and exits 1', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-errors-'));
  await fs.mkdir(path.join(tempDir, '.cursor'), { recursive: true });
  await fs.mkdir(path.join(tempDir, '.continue'), { recursive: true });
  await fs.writeFile(path.join(tempDir, '.cursor', 'mcp.json'), 'not valid json');
  await fs.writeFile(path.join(tempDir, '.continue', 'config.json'), JSON.stringify({
    mcpServers: { XMemo: { transport: { url: 'https://mcp.example.test/mcp' } } }
  }, null, 2));

  const result = await invoke(['uninstall', '--all', '--yes', '--json'], {
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 1);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.errors.length, 1);
  assert.equal(plan.errors[0].id, 'cursor');
  assert.equal(plan.removed.length, 1);
  assert.equal(plan.removed[0].id, 'continue');

  const continueConfig = JSON.parse(await fs.readFile(path.join(tempDir, '.continue', 'config.json'), 'utf8'));
  assert.equal(continueConfig.mcpServers.XMemo, undefined);
});

test('uninstall cursor --profiles --yes removes profile even when config entry is absent', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-profile-only-'));
  await fs.mkdir(path.join(tempDir, '.cursor'), { recursive: true });
  await fs.writeFile(path.join(tempDir, '.cursor', 'mcp.json'), JSON.stringify({
    mcpServers: { OtherServer: { url: 'https://other.test/mcp' } }
  }, null, 2));
  await fs.writeFile(path.join(tempDir, '.cursor', 'memory-profile.md'), '## User content\n\n<!-- xmemo:profile:start -->\nXMemo profile\n<!-- xmemo:profile:end -->\n');

  const result = await invoke(['uninstall', 'cursor', '--profiles', '--yes'], {
    cwd: tempDir,
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Removed/);

  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.cursor', 'mcp.json'), 'utf8'));
  assert.ok(config.mcpServers.OtherServer);
  const profile = await fs.readFile(path.join(tempDir, '.cursor', 'memory-profile.md'), 'utf8');
  assert.doesNotMatch(profile, /XMemo profile/);
});

test('uninstall cursor --profiles --target custom.md --yes removes marker block from target', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-profile-target-'));
  const customPath = path.join(tempDir, 'custom.md');
  await fs.writeFile(customPath, '## User content\n\n<!-- xmemo:profile:start -->\nXMemo profile\n<!-- xmemo:profile:end -->\n');

  const result = await invoke(['uninstall', 'cursor', '--profiles', '--target', customPath, '--yes'], {
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Removed/);

  const profile = await fs.readFile(customPath, 'utf8');
  assert.doesNotMatch(profile, /XMemo profile/);
  assert.match(profile, /User content/);
});

test('uninstall --all requires --yes or --dry-run when stdin is not interactive', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-noninteractive-'));
  await fs.mkdir(path.join(tempDir, '.cursor'), { recursive: true });
  await fs.writeFile(path.join(tempDir, '.cursor', 'mcp.json'), JSON.stringify({
    mcpServers: { XMemo: { url: 'https://mcp.example.test/mcp' } }
  }, null, 2));

  const result = await invoke(['uninstall', '--all'], {
    env: { HOME: tempDir, USERPROFILE: tempDir },
    isTTY: false
  });

  assert.equal(result.code, 2);
  assert.match(result.stderr, /--yes|--dry-run/);

  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.cursor', 'mcp.json'), 'utf8'));
  assert.ok(config.mcpServers.XMemo);
});

test('uninstall cursor removes legacy XMemo names', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-legacy-'));
  await fs.mkdir(path.join(tempDir, '.cursor'), { recursive: true });
  await fs.writeFile(path.join(tempDir, '.cursor', 'mcp.json'), JSON.stringify({
    mcpServers: {
      memory_os: { url: 'https://mcp.example.test/mcp' },
      OtherServer: { url: 'https://other.test/mcp' }
    }
  }, null, 2));

  const result = await invoke(['uninstall', 'cursor', '--yes'], {
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 0);
  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.cursor', 'mcp.json'), 'utf8'));
  assert.equal(config.mcpServers.memory_os, undefined);
  assert.equal(config.mcpServers.XMemo, undefined);
  assert.ok(config.mcpServers.OtherServer);
});

test('setup codex --force overwrites without leaving orphan child tables', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-codex-force-'));
  const codexPath = path.join(tempDir, '.codex', 'config.toml');
  await fs.mkdir(path.dirname(codexPath), { recursive: true });
  await fs.writeFile(codexPath, `[mcp_servers.XMemo]
url = "https://old.example.test/mcp"
bearer_token_env_var = "OLD_TOKEN"

[mcp_servers.XMemo.http_headers]
X-Memory-OS-Agent-ID = "old"

[mcp_servers.Other]
url = "https://other.test/mcp"
`);

  const result = await invoke(['setup', 'codex', '--url', 'https://api.example.test', '--yes', '--force'], {
    cwd: tempDir,
    env: { HOME: tempDir, USERPROFILE: tempDir, XMEMO_KEY: 'secret-token-that-must-not-leak' },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  const updated = await fs.readFile(codexPath, 'utf8');
  assert.doesNotMatch(updated, /OLD_TOKEN/);
  assert.doesNotMatch(updated, /X-Memory-OS-Agent-ID = "old"/);
  assert.match(updated, /\[mcp_servers\.Other\]/);
  assert.match(updated, /X-Memory-OS-Agent-ID = "codex"/);
});

test('uninstall codex removes root and child TOML tables', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-codex-toml-'));
  const codexPath = path.join(tempDir, '.codex', 'config.toml');
  await fs.mkdir(path.dirname(codexPath), { recursive: true });
  await fs.writeFile(codexPath, `[mcp_servers.XMemo]
url = "https://mcp.example.test/mcp"

[mcp_servers.XMemo.http_headers]
X-Memory-OS-Agent-ID = "codex"

[mcp_servers.Other]
url = "https://other.test/mcp"
`);

  const result = await invoke(['uninstall', 'codex', '--yes'], {
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 0);
  const updated = await fs.readFile(codexPath, 'utf8');
  assert.doesNotMatch(updated, /\[mcp_servers\.XMemo\]/);
  assert.doesNotMatch(updated, /\[mcp_servers\.XMemo\.http_headers\]/);
  assert.match(updated, /\[mcp_servers\.Other\]/);
});

test('uninstall continue removes experimental entries matching removed top-level URL', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-continue-experimental-'));
  const configPath = path.join(tempDir, '.continue', 'config.json');
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(configPath, JSON.stringify({
    mcpServers: {
      XMemo: {
        transport: { url: 'https://private.example/mcp' }
      }
    },
    experimental: {
      modelContextProtocolServers: [
        { transport: { url: 'https://private.example/mcp' } },
        { transport: { url: 'https://other.example/mcp' } }
      ]
    }
  }, null, 2));

  const result = await invoke(['uninstall', 'continue', '--yes'], {
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 0);
  const updated = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(updated.mcpServers.XMemo, undefined);
  assert.equal(updated.experimental.modelContextProtocolServers.length, 1);
  assert.equal(updated.experimental.modelContextProtocolServers[0].transport.url, 'https://other.example/mcp');
});

test('uninstall hermes reports manual-edit-required for flow-style YAML', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-uninstall-hermes-flow-'));
  const configPath = path.join(tempDir, '.hermes', 'config.yaml');
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(configPath, 'mcp_servers: { XMemo: { command: npx }, OtherServer: { command: echo } }\n');

  const result = await invoke(['uninstall', 'hermes', '--yes', '--json'], {
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 1);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.errors.length, 1);
  assert.equal(plan.errors[0].id, 'hermes');
  assert.match(plan.errors[0].error, /manual edit/i);

  const unchanged = await fs.readFile(configPath, 'utf8');
  assert.match(unchanged, /XMemo/);
});

test('setup cursor prompt cancels with n or Enter leaving all files untouched', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-cursor-cancel-'));
  const result = await invoke(['setup', 'cursor', '--url', 'https://api.example.test'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch(),
    stdin: 'n\n'
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Proceed with above changes\? \[y\/N\]/);
  assert.match(result.stdout, /Operation cancelled\./);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  await assert.rejects(fs.readFile(path.join(tempDir, '.cursor', 'mcp.json'), 'utf8'), /ENOENT/);
  await assert.rejects(fs.readFile(path.join(tempDir, '.cursor', 'memory-profile.md'), 'utf8'), /ENOENT/);
});

test('setup cursor prompt writes mcp and profile with y', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-cursor-confirm-'));
  const result = await invoke(['setup', 'cursor', '--url', 'https://api.example.test'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch(),
    stdin: 'y\n'
  });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Proceed with above changes\? \[y\/N\]/);
  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.cursor', 'mcp.json'), 'utf8'));
  assert.equal(config.mcpServers.XMemo.url, 'https://mcp.example.test/mcp');
  const profile = await fs.readFile(path.join(tempDir, '.cursor', 'memory-profile.md'), 'utf8');
  assert.match(profile, /## XMemo memory/);
});

test('setup cursor is idempotent and reports nothing to do on rerun', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-cursor-idempotent-'));
  const initial = await invoke(['setup', 'cursor', '--url', 'https://api.example.test', '--yes'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });
  assert.equal(initial.code, 0);

  const rerun = await invoke(['setup', 'cursor', '--url', 'https://api.example.test', '--yes'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });
  assert.equal(rerun.code, 0);
  assert.match(rerun.stdout, /Nothing to do \(all components are up to date\)/);
});

test('setup copilot writes user MCP config for local proxy by default', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-copilot-'));
  const result = await invoke(['setup', 'copilot', '--url', 'https://api.example.test', '--json'], {
    env: {
      HOME: tempDir,
      MEMORY_OS_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'copilot-cli');
  assert.equal(plan.selectedClient.configKind, 'local-proxy');
  assert.equal(plan.selectedClient.writeSupported, true);
  assert.equal(plan.selectedClient.written, true);
  assert.equal(plan.selectedClient.configPath, path.join(tempDir, '.copilot', 'mcp-config.json'));
  assert.equal(plan.selectedClient.requiresLocalCommand, 'xmemo mcp proxy --port 8765');
  assert.equal(plan.selectedClient.template.mcpServers['XMemo'].url, 'http://127.0.0.1:8765/mcp');

  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.copilot', 'mcp-config.json'), 'utf8'));
  assert.equal(config.mcpServers['XMemo'].type, 'http');
  assert.equal(config.mcpServers['XMemo'].url, 'http://127.0.0.1:8765/mcp');
  assert.equal(config.mcpServers['XMemo'].headers, undefined);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);
});

test('setup copilot dry-run previews without writing config', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-copilot-preview-'));
  const result = await invoke(['setup', 'copilot', '--url', 'https://api.example.test', '--dry-run', '--json'], {
    env: { HOME: tempDir },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.writeSupported, true);
  assert.equal(plan.selectedClient.written, false);
  await assert.rejects(fs.readFile(path.join(tempDir, '.copilot', 'mcp-config.json'), 'utf8'), /ENOENT/);
});

test('setup copilot --auth oauth writes direct Streamable HTTP config without secrets or local proxy', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-copilot-oauth-'));
  const env = {
    HOME: tempDir,
    MEMORY_OS_CONFIG_HOME: tempDir,
    XMEMO_KEY: 'secret-token-that-must-not-leak'
  };

  const configPreview = await invoke(['mcp', 'config', '--client', 'copilot', '--auth', 'oauth', '--base-url', 'https://api.example.test', '--json'], { env });
  assert.equal(configPreview.code, 0);
  const template = JSON.parse(configPreview.stdout);
  assert.equal(template.authMode, 'oauth');
  assert.equal(template.requiresLocalCommand, null);
  assert.deepEqual(template.snippet, {
    mcpServers: {
      XMemo: {
        type: 'http',
        url: 'https://api.example.test/mcp'
      }
    }
  });
  assert.doesNotMatch(configPreview.stdout, /secret-token-that-must-not-leak/);

  const setupRes = await invoke(['setup', 'copilot', '--auth', 'oauth', '--url', 'https://api.example.test', '--json'], {
    env,
    fetch: discoveryFetch()
  });
  assert.equal(setupRes.code, 0);
  assert.doesNotMatch(setupRes.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(setupRes.stdout);
  assert.equal(plan.selectedClient.id, 'copilot-cli');
  assert.equal(plan.selectedClient.authMode, 'oauth');
  assert.equal(plan.selectedClient.requiresLocalCommand, null);
  assert.equal(plan.selectedClient.written, true);

  const written = JSON.parse(await fs.readFile(path.join(tempDir, '.copilot', 'mcp-config.json'), 'utf8'));
  assert.deepEqual(written, {
    mcpServers: {
      XMemo: {
        type: 'http',
        url: 'https://mcp.example.test/mcp'
      }
    }
  });

  const statusRes = await invoke(['status', 'copilot', '--url', 'https://api.example.test', '--json'], {
    env,
    fetch: async () => new Response('{}', { status: 200 })
  });
  assert.equal(statusRes.code, 0);
  const statusReport = JSON.parse(statusRes.stdout);
  assert.equal(statusReport.clients[0].id, 'copilot-cli');
  assert.equal(statusReport.clients[0].resources.mcp.configured, true);

  const addRes = await invoke(['mcp', 'add', 'copilot', '--auth', 'oauth', '--url', 'https://api.example.test', '--write', '--force'], { env });
  assert.equal(addRes.code, 0);
  assert.doesNotMatch(addRes.stdout, /secret-token-that-must-not-leak/);
  assert.match(addRes.stdout, /Copilot CLI will complete MCP OAuth on first use/);
});

test('setup openclaw installs native plugin and skill without hosted MCP by default', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-openclaw-'));
  const calls = [];
  const result = await invoke(['setup', 'openclaw', '--url', 'https://api.example.test', '--json'], {
    env: {
      HOME: tempDir,
      XMEMO_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch(),
    spawn: spawnStub(calls, {
      stdout: JSON.stringify({
        configured: true,
        connected: true,
        credentialSource: 'env'
      })
    })
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'openclaw');
  assert.equal(plan.selectedClient.configKind, 'native-plugin');
  assert.equal(plan.selectedClient.skill.installed, true);
  assert.equal(plan.selectedClient.skill.ref, '@xmemo/xmemo');
  assert.equal(plan.selectedClient.mcp.enabled, false);
  assert.equal(plan.selectedClient.mcp.written, false);
  assert.equal(plan.selectedClient.status.connected, true);
  assert.deepEqual(calls.map((call) => call.args), [
    ['plugins', 'install', 'clawhub:@xmemo/openclaw-memory@1.1.1'],
    ['skills', 'install', '@xmemo/xmemo', '--version', PINNED_OPENCLAW_SKILL_VERSION],
    ['xmemo', 'status', '--json']
  ]);
});

test('setup openclaw --with-mcp adds explicit hosted MCP fallback', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-openclaw-mcp-'));
  const calls = [];
  const result = await invoke(['setup', 'openclaw', '--url', 'https://api.example.test', '--with-mcp', '--json'], {
    env: {
      HOME: tempDir,
      XMEMO_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch(),
    spawn: spawnStub(calls, {
      stdout: JSON.stringify({
        configured: true,
        connected: true,
        credentialSource: 'env'
      })
    })
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.mcp.enabled, true);
  assert.equal(plan.selectedClient.mcp.written, true);
  const mcpCall = calls.find((call) => call.args[0] === 'mcp');
  assert.ok(mcpCall);
  assert.deepEqual(mcpCall.args, [
    'mcp',
    'add',
    'xmemo',
    '--url',
    'https://mcp.example.test/mcp',
    '--transport',
    'streamable-http',
    '--header',
    'Authorization=Bearer ${XMEMO_KEY}',
    '--no-probe'
  ]);
});

test('setup openclaw --mcp-only adds only hosted MCP fallback', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-openclaw-mcp-only-'));
  const calls = [];
  const result = await invoke(['setup', 'openclaw', '--url', 'https://api.example.test', '--mcp-only', '--json'], {
    env: {
      HOME: tempDir,
      XMEMO_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch(),
    spawn: spawnStub(calls)
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.setupMode, 'mcp-only');
  assert.equal(plan.selectedClient.nativePlugin.installed, false);
  assert.equal(plan.selectedClient.nativePlugin.skipped, true);
  assert.equal(plan.selectedClient.skill.installed, false);
  assert.equal(plan.selectedClient.skill.skipped, true);
  assert.equal(plan.selectedClient.mcp.enabled, true);
  assert.equal(plan.selectedClient.mcp.written, true);
  assert.equal(plan.selectedClient.status, null);
  assert.deepEqual(calls.map((call) => call.args), [[
    'mcp',
    'add',
    'xmemo',
    '--url',
    'https://mcp.example.test/mcp',
    '--transport',
    'streamable-http',
    '--header',
    'Authorization=Bearer ${XMEMO_KEY}',
    '--no-probe'
  ]]);
});

test('setup openclaw dry-run emits commands without spawning openclaw', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-openclaw-preview-'));
  const calls = [];
  const result = await invoke(['setup', 'openclaw', '--url', 'https://api.example.test', '--dry-run', '--json'], {
    env: {
      HOME: tempDir,
      XMEMO_CONFIG_HOME: tempDir
    },
    fetch: discoveryFetch(),
    spawn: spawnStub(calls)
  });

  assert.equal(result.code, 0);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'openclaw');
  assert.equal(plan.selectedClient.dryRun, true);
  assert.equal(plan.selectedClient.nativePlugin.installed, false);
  assert.equal(plan.selectedClient.skill.installed, false);
  assert.equal(plan.selectedClient.credential.ready, false);
  assert.equal(calls.length, 0);
});

test('setup gemini shorthand writes oauth httpUrl config and profile with --yes', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-gemini-'));
  const result = await invoke(['setup', 'gemini', '--url', 'https://api.example.test', '--yes', '--json'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'gemini-cli');
  assert.equal(plan.selectedClient.written, true);
  assert.equal(plan.selectedClient.behaviorProfile.targetPath, path.join(tempDir, '.gemini', 'GEMINI.md'));
  assert.equal(plan.selectedClient.behaviorProfile.written, true);

  const configPath = path.join(tempDir, '.gemini', 'settings.json');
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(config.mcpServers.XMemo.httpUrl, 'https://mcp.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.url, undefined);
  assert.equal(config.mcpServers.XMemo.headers.Authorization, undefined);
  assert.equal(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'gemini-cli');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);

  const profile = await fs.readFile(path.join(tempDir, '.gemini', 'GEMINI.md'), 'utf8');
  assert.match(profile, /## XMemo memory/);
  assert.match(profile, /Keep secrets/);
  assert.doesNotMatch(profile, /secret-token-that-must-not-leak/);
});

test('setup gemini dry-run previews without writing config', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-gemini-preview-'));
  const result = await invoke(['setup', 'gemini', '--url', 'https://api.example.test', '--dry-run', '--json'], {
    env: { HOME: tempDir },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'gemini-cli');
  assert.equal(plan.selectedClient.written, false);
  assert.equal(plan.selectedClient.behaviorProfile.written, false);
  await assert.rejects(fs.readFile(path.join(tempDir, '.gemini', 'settings.json'), 'utf8'), /ENOENT/);
  await assert.rejects(fs.readFile(path.join(tempDir, '.gemini', 'GEMINI.md'), 'utf8'), /ENOENT/);
});

test('setup gemini no-profile writes config but skips behavior profile', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-gemini-no-profile-'));
  const result = await invoke(['setup', 'gemini', '--url', 'https://api.example.test', '--no-profile', '--json'], {
    env: { HOME: tempDir },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.written, true);
  assert.equal(plan.selectedClient.behaviorProfile.written, false);
  assert.equal(plan.selectedClient.behaviorProfile.skipped, true);
  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.gemini', 'settings.json'), 'utf8'));
  assert.equal(config.mcpServers.XMemo.httpUrl, 'https://mcp.example.test/mcp');
  await assert.rejects(fs.readFile(path.join(tempDir, '.gemini', 'GEMINI.md'), 'utf8'), /ENOENT/);
});

test('setup gemini in project context targets GEMINI.md', async () => {
  const mockHome = path.join(os.tmpdir(), 'gemini-unified-home-path');
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-project-dir-'));
  await fs.mkdir(mockHome, { recursive: true });
  await fs.mkdir(path.join(projectDir, '.git'), { recursive: true });
  
  try {
    const result = await invoke(['setup', 'gemini', '--url', 'https://api.example.test', '--dry-run', '--json'], {
      cwd: projectDir,
      env: {
        HOME: mockHome,
        USERPROFILE: mockHome,
        XMEMO_KEY: 'secret-token-that-must-not-leak'
      },
      fetch: discoveryFetch()
    });

    assert.equal(result.code, 0);
    const plan = JSON.parse(result.stdout);
    assert.equal(plan.selectedClient.behaviorProfile.targetPath, path.join(projectDir, 'GEMINI.md'));
  } finally {
    await fs.rm(mockHome, { recursive: true, force: true });
    await fs.rm(projectDir, { recursive: true, force: true });
  }
});

test('setup antigravity shorthand writes oauth serverUrl config and profile with --yes', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-antigravity-'));
  const result = await invoke(['setup', 'antigravity', '--url', 'https://api.example.test', '--yes', '--json'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'antigravity');
  assert.equal(plan.selectedClient.written, true);
  assert.equal(plan.selectedClient.configPath, path.join(tempDir, '.gemini', 'config', 'mcp_config.json'));
  assert.equal(plan.selectedClient.behaviorProfile.targetPath, path.join(tempDir, '.gemini', 'antigravity', 'MEMORY.md'));
  assert.equal(plan.selectedClient.behaviorProfile.written, true);

  const config = JSON.parse(await fs.readFile(plan.selectedClient.configPath, 'utf8'));
  assert.equal(config.mcpServers.XMemo.serverUrl, 'https://mcp.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.url, undefined);
  assert.equal(config.mcpServers.XMemo.headers.Authorization, undefined);
  assert.equal(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'antigravity');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);

  const profile = await fs.readFile(path.join(tempDir, '.gemini', 'antigravity', 'MEMORY.md'), 'utf8');
  assert.match(profile, /## XMemo memory/);
  assert.match(profile, /Keep secrets/);
  assert.doesNotMatch(profile, /secret-token-that-must-not-leak/);
});

test('setup antigravity-ide shorthand writes oauth config without token', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-antigravity-ide-'));
  const result = await invoke(['setup', 'antigravity-ide', '--url', 'https://api.example.test', '--json'], {
    env: {
      HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'antigravity-ide');
  assert.equal(plan.selectedClient.written, true);
  assert.equal(plan.selectedClient.configPath, path.join(tempDir, '.gemini', 'config', 'mcp_config.json'));

  const config = JSON.parse(await fs.readFile(plan.selectedClient.configPath, 'utf8'));
  assert.equal(config.mcpServers.XMemo.serverUrl, 'https://mcp.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.type, undefined);
  assert.equal(config.mcpServers.XMemo.url, undefined);
  assert.equal(config.mcpServers.XMemo.httpUrl, undefined);
  assert.equal(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'antigravity');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);
});

test('setup antigravity2 shorthand writes oauth config without token', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-antigravity2-'));
  const result = await invoke(['setup', 'antigravity2', '--url', 'https://api.example.test', '--json'], {
    env: {
      HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'antigravity2');
  assert.equal(plan.selectedClient.written, true);
  assert.equal(plan.selectedClient.configPath, path.join(tempDir, '.gemini', 'config', 'mcp_config.json'));

  const config = JSON.parse(await fs.readFile(plan.selectedClient.configPath, 'utf8'));
  assert.equal(config.mcpServers.XMemo.serverUrl, 'https://mcp.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.type, undefined);
  assert.equal(config.mcpServers.XMemo.url, undefined);
  assert.equal(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'antigravity');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);
});

test('setup antigravity-cli shorthand writes oauth config without token', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-antigravity-cli-'));
  const result = await invoke(['setup', 'antigravity-cli', '--url', 'https://api.example.test', '--json'], {
    env: {
      HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'antigravity-cli');
  assert.equal(plan.selectedClient.written, true);
  assert.equal(plan.selectedClient.configPath, path.join(tempDir, '.gemini', 'config', 'mcp_config.json'));

  const config = JSON.parse(await fs.readFile(plan.selectedClient.configPath, 'utf8'));
  assert.equal(config.mcpServers.XMemo.serverUrl, 'https://mcp.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.httpUrl, undefined);
  assert.equal(config.mcpServers.XMemo.url, undefined);
  assert.equal(config.mcpServers.XMemo.headers.Authorization, undefined);
  assert.equal(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'antigravity');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);
});

test('setup trae shorthand writes config by default', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-trae-'));
  const result = await invoke(['setup', 'trae', '--url', 'https://api.example.test', '--json'], {
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      APPDATA: path.join(tempDir, 'AppData', 'Roaming'),
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'trae');
  assert.equal(plan.selectedClient.written, true);

  const configPath = process.platform === 'win32'
    ? path.join(tempDir, 'AppData', 'Roaming', 'Trae', 'User', 'mcp.json')
    : process.platform === 'darwin'
      ? path.join(tempDir, 'Library', 'Application Support', 'Trae', 'User', 'mcp.json')
      : path.join(tempDir, '.config', 'Trae', 'User', 'mcp.json');
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(config.mcpServers.XMemo.command, 'npx');
  assert.deepEqual(config.mcpServers.XMemo.args, [
    '-y',
    'mcp-remote',
    'https://mcp.example.test/mcp',
    '--header',
    'Authorization:Bearer ${XMEMO_KEY}',
    '--header',
    'X-Memory-OS-Agent-ID:trae',
    '--header',
    'X-Memory-OS-Agent-Instance-ID:${XMEMO_AGENT_INSTANCE_ID}'
  ]);
  assert.equal(config.mcpServers.XMemo.env.XMEMO_KEY, undefined);
  assert.match(config.mcpServers.XMemo.env.XMEMO_AGENT_INSTANCE_ID, /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);
});

test('setup trae-solo shorthand writes config by default', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-traesolo-'));
  const result = await invoke(['setup', 'trae-solo', '--url', 'https://api.example.test', '--json'], {
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      APPDATA: path.join(tempDir, 'AppData', 'Roaming'),
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'trae-solo');
  assert.equal(plan.selectedClient.written, true);

  const configPath = process.platform === 'win32'
    ? path.join(tempDir, 'AppData', 'Roaming', 'TRAE SOLO', 'User', 'mcp.json')
    : process.platform === 'darwin'
      ? path.join(tempDir, 'Library', 'Application Support', 'TRAE SOLO', 'User', 'mcp.json')
      : path.join(tempDir, '.config', 'TRAE SOLO', 'User', 'mcp.json');
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(config.mcpServers.XMemo.command, 'npx');
  assert.deepEqual(config.mcpServers.XMemo.args, [
    '-y',
    'mcp-remote',
    'https://mcp.example.test/mcp',
    '--header',
    'Authorization:Bearer ${XMEMO_KEY}',
    '--header',
    'X-Memory-OS-Agent-ID:trae-solo',
    '--header',
    'X-Memory-OS-Agent-Instance-ID:${XMEMO_AGENT_INSTANCE_ID}'
  ]);
  assert.equal(config.mcpServers.XMemo.env.XMEMO_KEY, undefined);
  assert.match(config.mcpServers.XMemo.env.XMEMO_AGENT_INSTANCE_ID, /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);
});

test('setup kiro shorthand writes config and profile with --yes', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-kiro-'));
  const result = await invoke(['setup', 'kiro', '--url', 'https://api.example.test', '--yes', '--json'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'kiro');
  assert.equal(plan.selectedClient.written, true);
  assert.equal(plan.selectedClient.behaviorProfile.targetPath, path.join(tempDir, '.kiro', 'steering', 'AGENTS.md'));
  assert.equal(plan.selectedClient.behaviorProfile.written, true);
  assert.equal(plan.selectedClient.behaviorProfile.writesTokenValue, false);

  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.kiro', 'settings', 'mcp.json'), 'utf8'));
  assert.equal(config.mcpServers.XMemo.url, 'https://mcp.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.command, undefined);
  assert.equal(config.mcpServers.XMemo.headers.Authorization, undefined);
  assert.deepEqual(config.mcpServers.XMemo.oauth.oauthScopes, ['memory:read', 'memory:write', 'knowledge:read']);
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);

  const profile = await fs.readFile(path.join(tempDir, '.kiro', 'steering', 'AGENTS.md'), 'utf8');
  assert.match(profile, /## XMemo memory/);
  assert.match(profile, /recall/);
  assert.doesNotMatch(profile, /secret-token-that-must-not-leak/);
});

test('setup kiro Key mode writes native headers and reports Key authentication with --yes', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-kiro-'));
  const result = await invoke(['setup', 'kiro', '--auth', 'key', '--url', 'https://api.example.test', '--yes', '--json'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'kiro');
  assert.equal(plan.selectedClient.written, true);
  assert.equal(plan.selectedClient.behaviorProfile.targetPath, path.join(tempDir, '.kiro', 'steering', 'AGENTS.md'));
  assert.equal(plan.selectedClient.behaviorProfile.written, true);
  assert.equal(plan.selectedClient.behaviorProfile.writesTokenValue, false);

  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.kiro', 'settings', 'mcp.json'), 'utf8'));
  assert.equal(config.mcpServers.XMemo.url, 'https://mcp.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.command, undefined);
  assert.equal(config.mcpServers.XMemo.headers.Authorization, 'Bearer ${XMEMO_KEY}');
  assert.equal(config.mcpServers.XMemo.oauth, undefined);
  assert.equal(plan.selectedClient.authentication, 'env-bearer');
  assert.equal(plan.selectedClient.tokenEnvVar, 'XMEMO_KEY');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
  assert.doesNotMatch(JSON.stringify(config), /secret-token-that-must-not-leak/);

  const profile = await fs.readFile(path.join(tempDir, '.kiro', 'steering', 'AGENTS.md'), 'utf8');
  assert.match(profile, /## XMemo memory/);
  assert.match(profile, /recall/);
  assert.doesNotMatch(profile, /secret-token-that-must-not-leak/);
});

test('setup kimi-code shorthand writes config and profile with --yes', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-kimi-code-'));
  const result = await invoke(['setup', 'kimi', '--url', 'https://api.example.test', '--yes', '--json'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'kimi-code');
  assert.equal(plan.selectedClient.written, true);
  assert.equal(plan.selectedClient.behaviorProfile.targetPath, path.join(tempDir, '.kimi-code', 'AGENTS.md'));
  assert.equal(plan.selectedClient.behaviorProfile.written, true);
  assert.equal(plan.selectedClient.behaviorProfile.writesTokenValue, false);

  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.kimi-code', 'mcp.json'), 'utf8'));
  assert.equal(config.mcpServers.XMemo.url, 'https://mcp.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.bearerTokenEnvVar, 'XMEMO_KEY');
  assert.equal(config.mcpServers.XMemo.headers.Authorization, undefined);
  assert.equal(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'kimi-code');
  assert.match(config.mcpServers.XMemo.headers['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);

  const profile = await fs.readFile(path.join(tempDir, '.kimi-code', 'AGENTS.md'), 'utf8');
  assert.match(profile, /## XMemo memory/);
  assert.match(profile, /recall/);
  assert.doesNotMatch(profile, /secret-token-that-must-not-leak/);
});

test('setup kimi-code --force overwrites existing config', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-kimi-code-force-'));
  const kimicodeDir = path.join(tempDir, '.kimi-code');
  await fs.mkdir(kimicodeDir, { recursive: true });
  await fs.writeFile(
    path.join(kimicodeDir, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        'memory-os': {
          url: 'https://old.example.test/mcp',
          headers: { Authorization: 'Bearer old-token' }
        }
      }
    }, null, 2)
  );

  const result = await invoke(['setup', 'kimi', '--url', 'https://api.example.test', '--json'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 2);
  assert.match(result.stderr, /already contains/);

  const forceResult = await invoke(['setup', 'kimi', '--url', 'https://api.example.test', '--json', '--force'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(forceResult.code, 0);
  const plan = JSON.parse(forceResult.stdout);
  assert.equal(plan.selectedClient.id, 'kimi-code');
  assert.equal(plan.selectedClient.written, true);

  const config = JSON.parse(await fs.readFile(path.join(kimicodeDir, 'mcp.json'), 'utf8'));
  assert.equal(config.mcpServers.XMemo.url, 'https://mcp.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.bearerTokenEnvVar, 'XMEMO_KEY');
  assert.equal(config.mcpServers.XMemo.headers.Authorization, undefined);
});

test('setup kimi-code prints bearerTokenEnvVar guidance without leaking token', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-kimi-code-text-'));
  const result = await invoke(['setup', 'kimi', '--url', 'https://api.example.test', '--yes'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  assert.match(result.stdout, /bearerTokenEnvVar/);
  assert.match(result.stdout, /process\.env\['XMEMO_KEY'\]/);
  assert.match(result.stdout, /SAME environment/);
});

test('codex setup writes env-referenced config and smoke validates it', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-codex-'));
  const env = {
    HOME: tempDir,
    USERPROFILE: tempDir,
    MEMORY_OS_CONFIG_HOME: tempDir,
    XMEMO_KEY: 'secret-token-that-must-not-leak'
  };
  const setup = await invoke(['setup', '--url', 'https://api.example.test', '--client', 'codex', '--write', '--json'], {
    cwd: tempDir,
    env,
    fetch: discoveryFetch()
  });

  assert.equal(setup.code, 0);
  assert.doesNotMatch(setup.stdout, /secret-token-that-must-not-leak/);

  const configPath = path.join(tempDir, '.codex', 'config.toml');
  const config = await fs.readFile(configPath, 'utf8');
  assert.match(config, /\[mcp_servers\.XMemo\]/);
  assert.match(config, /url = "https:\/\/mcp\.example\.test\/mcp"/);
  assert.match(config, /bearer_token_env_var = "XMEMO_KEY"/);
  assert.doesNotMatch(config, /secret-token-that-must-not-leak/);

  const smoke = await invoke(['smoke', '--client', 'codex', '--config', configPath, '--json'], { env });

  assert.equal(smoke.code, 0);
  assert.doesNotMatch(smoke.stdout, /secret-token-that-must-not-leak/);
  const report = JSON.parse(smoke.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.client, 'codex');
  assert.equal(report.mcpUrl, 'https://mcp.example.test/mcp');
  assert.equal(report.tokenEnvVar, 'XMEMO_KEY');
  assert.equal(report.checks.find((check) => check.name === 'bearer_token_env_var').ok, true);
  assert.equal(report.checks.find((check) => check.name === 'agent_instance_identity_file').ok, true);
});

test('setup codex shorthand previews project profile with dry-run', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-codex-preview-'));
  const profilePath = path.join(tempDir, 'AGENTS.md');
  const result = await invoke(['setup', 'codex', '--url', 'https://api.example.test', '--profile-target', profilePath, '--dry-run', '--json'], {
    env: {
      HOME: tempDir,
      MEMORY_OS_CONFIG_HOME: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.id, 'codex');
  assert.equal(plan.selectedClient.written, false);
  assert.equal(plan.selectedClient.behaviorProfile.targetPath, profilePath);
  assert.equal(plan.selectedClient.behaviorProfile.written, false);
  assert.equal(plan.selectedClient.codexProfile.targetPath, profilePath);
  assert.equal(plan.selectedClient.codexProfile.written, false);
  assert.equal(plan.selectedClient.codexProfile.changed, true);
  await assert.rejects(fs.readFile(profilePath, 'utf8'), /ENOENT/);
});

test('setup codex writes mcp config and marker-scoped project profile with --yes', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-codex-yes-'));
  const profilePath = path.join(tempDir, 'AGENTS.md');
  const env = {
    HOME: tempDir,
    MEMORY_OS_CONFIG_HOME: tempDir,
    XMEMO_KEY: 'secret-token-that-must-not-leak'
  };
  const result = await invoke(['setup', 'codex', '--url', 'https://api.example.test', '--profile-target', profilePath, '--yes', '--json'], {
    env,
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.selectedClient.written, true);
  assert.equal(plan.selectedClient.behaviorProfile.written, true);
  assert.equal(plan.selectedClient.codexProfile.written, true);
  assert.equal(plan.selectedClient.codexProfile.writesTokenValue, false);

  const config = await fs.readFile(path.join(tempDir, '.codex', 'config.toml'), 'utf8');
  assert.match(config, /bearer_token_env_var = "XMEMO_KEY"/);
  assert.doesNotMatch(config, /secret-token-that-must-not-leak/);

  const profile = await fs.readFile(profilePath, 'utf8');
  assert.match(profile, /## XMemo memory/);
  assert.match(profile, /_End of the XMemo memory section\._/);
  assert.match(profile, /XMemo is available through its MCP tools/);
  assert.doesNotMatch(profile, /secret-token-that-must-not-leak/);
});

test('profile install, status, and uninstall preserve user AGENTS content', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-profile-'));
  const profilePath = path.join(tempDir, 'AGENTS.md');
  await fs.writeFile(profilePath, '# Project instructions\n\nKeep this line.\n');

  const install = await invoke(['profile', 'install', 'codex', '--target', profilePath, '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
  });
  assert.equal(install.code, 0);
  assert.doesNotMatch(install.stdout, /secret-token-that-must-not-leak/);

  const installed = await fs.readFile(profilePath, 'utf8');
  assert.match(installed, /# Project instructions/);
  assert.match(installed, /Keep this line\./);
  assert.equal((installed.match(/## XMemo memory/g) ?? []).length, 1);

  const reinstall = await invoke(['profile', 'install', 'codex', '--target', profilePath, '--json']);
  assert.equal(reinstall.code, 0);
  const afterReinstall = await fs.readFile(profilePath, 'utf8');
  assert.equal((afterReinstall.match(/## XMemo memory/g) ?? []).length, 1);

  const status = await invoke(['profile', 'status', 'codex', '--target', profilePath, '--json']);
  assert.equal(status.code, 0);
  assert.equal(JSON.parse(status.stdout).installed, true);

  const uninstall = await invoke(['profile', 'uninstall', 'codex', '--target', profilePath, '--json']);
  assert.equal(uninstall.code, 0);
  const uninstalled = await fs.readFile(profilePath, 'utf8');
  assert.match(uninstalled, /Keep this line\./);
  assert.doesNotMatch(uninstalled, /## XMemo memory/);
});

test('profile install supports Gemini behavior profile targets', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-profile-gemini-'));
  const profilePath = path.join(tempDir, 'GEMINI.md');

  const install = await invoke(['profile', 'install', 'gemini', '--target', profilePath, '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
  });
  assert.equal(install.code, 0);
  assert.doesNotMatch(install.stdout, /secret-token-that-must-not-leak/);

  const installed = await fs.readFile(profilePath, 'utf8');
  assert.match(installed, /## XMemo memory/);
  assert.match(installed, /_End of the XMemo memory section\._/);
  assert.match(installed, /Keep secrets/);
  assert.doesNotMatch(installed, /secret-token-that-must-not-leak/);

  const status = await invoke(['profile', 'status', 'gemini', '--target', profilePath, '--json']);
  assert.equal(status.code, 0);
  assert.equal(JSON.parse(status.stdout).installed, true);
});

test('profile install supports Qwen behavior profile targets', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-profile-qwen-'));
  const profilePath = path.join(tempDir, 'QWEN.md');

  const install = await invoke(['profile', 'install', 'qwen', '--target', profilePath, '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
  });
  assert.equal(install.code, 0);
  assert.doesNotMatch(install.stdout, /secret-token-that-must-not-leak/);

  const installed = await fs.readFile(profilePath, 'utf8');
  assert.match(installed, /## XMemo memory/);
  assert.match(installed, /_End of the XMemo memory section\._/);
  assert.match(installed, /Keep secrets/);
  assert.doesNotMatch(installed, /secret-token-that-must-not-leak/);

  const status = await invoke(['profile', 'status', 'qwen', '--target', profilePath, '--json']);
  assert.equal(status.code, 0);
  assert.equal(JSON.parse(status.stdout).installed, true);
});

test('profile install supports OpenCode behavior profile targets', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-profile-opencode-'));
  const profilePath = path.join(tempDir, 'AGENTS.md');

  const install = await invoke(['profile', 'install', 'opencode', '--target', profilePath, '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
  });
  assert.equal(install.code, 0);
  assert.doesNotMatch(install.stdout, /secret-token-that-must-not-leak/);

  const installed = await fs.readFile(profilePath, 'utf8');
  assert.match(installed, /## XMemo memory/);
  assert.match(installed, /_End of the XMemo memory section\._/);
  assert.match(installed, /Keep secrets/);
  assert.doesNotMatch(installed, /secret-token-that-must-not-leak/);

  const status = await invoke(['profile', 'status', 'opencode', '--target', profilePath, '--json']);
  assert.equal(status.code, 0);
  assert.equal(JSON.parse(status.stdout).installed, true);
});

test('profile install fails closed on incomplete marker block', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-profile-bad-'));
  const profilePath = path.join(tempDir, 'AGENTS.md');
  await fs.writeFile(profilePath, '<!-- xmemo:profile:start -->\n');

  const result = await invoke(['profile', 'install', 'codex', '--target', profilePath]);

  assert.equal(result.code, 2);
  assert.match(result.stderr, /markers are incomplete/i);
});

test('codex memory behavior profile documents recall and write-back', async () => {
  const result = await invoke(['mcp', 'profile', 'codex', '--json'], {
    env: { XMEMO_KEY: 'secret-token-that-must-not-leak' }
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const profile = JSON.parse(result.stdout);
  assert.equal(profile.client, 'codex');
  assert.equal(profile.mcpServerName, 'XMemo');
  assert.match(profile.instructions.join('\n'), /recall/);
  assert.match(profile.instructions.join('\n'), /save a short summary/);
});

async function invoke(args, options = {}) {
  let stdout = '';
  let stderr = '';
  const stdin = Readable.from([options.stdin ?? '']);
  if (options.isTTY !== undefined) {
    stdin.isTTY = options.isTTY;
  }

  let createdTempCwd = null;
  let cwd = options.cwd;
  if (!cwd) {
    if (options.env?.HOME && fsSync.existsSync(options.env.HOME)) {
      cwd = options.env.HOME;
    } else if (options.env?.USERPROFILE && fsSync.existsSync(options.env.USERPROFILE)) {
      cwd = options.env.USERPROFILE;
    } else {
      createdTempCwd = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-cli-cwd-'));
      cwd = createdTempCwd;
    }
  }

  const env = { ...(options.env ?? {}) };
  if (!env.HOME) env.HOME = cwd;
  if (!env.USERPROFILE) env.USERPROFILE = cwd;

  const defaultSpawn = (command, args) => {
    throw new Error(`Unexpected real subprocess spawned in test: ${command} ${args?.join(' ')}`);
  };

  try {
    const code = await run(args, {
      cwd,
      env,
      stdin,
      stdout: { write: (chunk) => { stdout += chunk; } },
      stderr: { write: (chunk) => { stderr += chunk; } },
      fetch: options.fetch,
      spawn: options.spawn ?? defaultSpawn,
      sleep: options.sleep,
      confirm: options.confirm,
      nodeVersion: options.nodeVersion
    });

    return { code, stdout, stderr };
  } finally {
    if (createdTempCwd) {
      try {
        await fs.rm(createdTempCwd, { recursive: true, force: true });
      } catch {}
    }
  }
}

function devicePendingResponse() {
  return {
    ok: false,
    status: 400,
    async json() {
      return { error: 'authorization_pending', interval: 1 };
    }
  };
}

function spawnStub(calls, { code = 0, stdout = '', stderr = '' } = {}) {
  return (command, args, options) => {
    calls.push({ command, args, options });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => {
      let callStdout = stdout;
      if (code === 0 && args.includes('pack')) {
        const destIdx = args.indexOf('--pack-destination');
        if (destIdx !== -1 && args[destIdx + 1]) {
          const destDir = args[destIdx + 1];
          const fixturePath = path.resolve(__dirname, 'fixtures', `xmemo-skill-${PINNED_SKILL_VERSION}.fixture`);
          const tgzPath = path.join(destDir, `xmemo-skill-${PINNED_SKILL_VERSION}.tgz`);
          try {
            const bytes = readFileSync(fixturePath);
            writeFileSync(tgzPath, bytes);
          } catch {}
        }
        callStdout = JSON.stringify([{ filename: `xmemo-skill-${PINNED_SKILL_VERSION}.tgz` }]);
      }
      if (callStdout) {
        child.stdout.emit('data', callStdout);
      }
      if (stderr) {
        child.stderr.emit('data', stderr);
      }
      child.emit('close', code);
    });
    return child;
  };
}

function jsonResponse(payload) {
  return {
    ok: true,
    status: 200,
    async json() {
      return payload;
    }
  };
}

function discoveryFetch() {
  return async (url) => {
    if (url.endsWith('/.well-known/memory-os.json')) {
      return jsonResponse({
        service: 'memory-os',
        urls: {
          api_base: 'https://api.example.test',
          mcp: 'https://mcp.example.test/mcp',
          token_portal: 'https://console.example.test/tokens',
          onboarding_status: 'https://api.example.test/v1/onboarding/status'
        },
        auth: {
          token_env_var: 'XMEMO_KEY'
        }
      });
    }

    return jsonResponse({ ready: true });
  };
}

function agentDiscoveryFetch(requests) {
  return async (url, init) => {
    requests.push({ url, init });
    if (url.endsWith('/.well-known/agent-discovery.json')) {
      return jsonResponse({
        service: 'memory-os',
        name: 'Memory OS',
        schema_version: '1.0',
        protocol: 'mcp',
        urls: {
          docs: 'https://docs.example.test/memory-os',
          root_discovery: 'https://api.example.test/.well-known/memory-os.json'
        },
        api: {
          mcp: {
            url: 'https://api.example.test/mcp'
          }
        },
        clients: [
          { id: 'codex' },
          { id: 'copilot-cli' },
          { id: 'gemini-cli' }
        ],
        security: {
          no_remote_code_execution: true,
          token_in_discovery: false
        },
        auth: {
          token_in_discovery: false
        }
      });
    }

    if (url.endsWith('/.well-known/memory-os.json')) {
      return jsonResponse({
        service: 'memory-os',
        version: '0.4.156'
      });
    }

    return { ok: false, status: 404 };
  };
}

test('defaultWindsurfConfigPath resolves Devin Desktop path across platforms and falls back to legacy path', async (t) => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-windsurf-path-'));
  t.after(async () => {
    await fs.rm(tmpBase, { recursive: true, force: true }).catch(() => {});
  });

  // 1. HOME only -> ~/.config/devin/mcp_config.json
  const homeOnlyPath = defaultWindsurfConfigPath({ HOME: path.join(tmpBase, 'home-only') }, 'linux');
  assert.equal(homeOnlyPath, path.join(tmpBase, 'home-only', '.config', 'devin', 'mcp_config.json'));

  // 2. XDG_CONFIG_HOME set -> $XDG_CONFIG_HOME/devin/mcp_config.json
  const xdgPath = defaultWindsurfConfigPath({
    HOME: path.join(tmpBase, 'home-xdg'),
    XDG_CONFIG_HOME: path.join(tmpBase, 'custom-xdg')
  }, 'linux');
  assert.equal(xdgPath, path.join(tmpBase, 'custom-xdg', 'devin', 'mcp_config.json'));

  // 3. Windows with APPDATA -> %APPDATA%\devin\mcp_config.json
  const winAppDataPath = defaultWindsurfConfigPath({
    APPDATA: path.join(tmpBase, 'roaming-appdata'),
    USERPROFILE: path.join(tmpBase, 'win-home')
  }, 'win32');
  assert.equal(winAppDataPath, path.join(tmpBase, 'roaming-appdata', 'devin', 'mcp_config.json'));

  // 4. New dir missing + ~/.codeium/windsurf present -> legacy path
  const legacyHome = path.join(tmpBase, 'legacy-home');
  const legacyDir = path.join(legacyHome, '.codeium', 'windsurf');
  await fs.mkdir(legacyDir, { recursive: true });
  const fallbackPath = defaultWindsurfConfigPath({ HOME: legacyHome }, 'linux');
  assert.equal(fallbackPath, path.join(legacyDir, 'mcp_config.json'));

  // 5. Neither exists -> new path
  const neitherHome = path.join(tmpBase, 'neither-home');
  const neitherPath = defaultWindsurfConfigPath({ HOME: neitherHome }, 'linux');
  assert.equal(neitherPath, path.join(neitherHome, '.config', 'devin', 'mcp_config.json'));

  // 6. Both exist -> new path
  const bothHome = path.join(tmpBase, 'both-home');
  await fs.mkdir(path.join(bothHome, '.codeium', 'windsurf'), { recursive: true });
  await fs.mkdir(path.join(bothHome, '.config', 'devin'), { recursive: true });
  const bothPath = defaultWindsurfConfigPath({ HOME: bothHome }, 'linux');
  assert.equal(bothPath, path.join(bothHome, '.config', 'devin', 'mcp_config.json'));
});

test('mcp add and setup support windsurf and devin-desktop alias, writing serverUrl and agentId windsurf', async (t) => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-devin-desktop-cli-'));
  t.after(async () => {
    await fs.rm(tmpBase, { recursive: true, force: true }).catch(() => {});
  });

  const env = {
    HOME: tmpBase,
    USERPROFILE: tmpBase,
    XMEMO_KEY: 'test-secret-key-1234'
  };

  // 1. mcp add windsurf --json
  const rWindsurfJson = await invoke(['mcp', 'add', 'windsurf', '--json'], { env });
  assert.equal(rWindsurfJson.code, 0, rWindsurfJson.stderr);
  const pWindsurf = JSON.parse(rWindsurfJson.stdout);
  assert.equal(pWindsurf.client, 'windsurf');
  assert.equal(pWindsurf.label, 'Devin Desktop (formerly Windsurf)');
  assert.equal(pWindsurf.agentId, 'windsurf');
  assert.equal(pWindsurf.tokenEnvVar, 'XMEMO_KEY');

  // 2. mcp add devin-desktop --json (alias resolution)
  const rDevinJson = await invoke(['mcp', 'add', 'devin-desktop', '--json'], { env });
  assert.equal(rDevinJson.code, 0, rDevinJson.stderr);
  const pDevin = JSON.parse(rDevinJson.stdout);
  assert.equal(pDevin.client, 'windsurf');
  assert.equal(pDevin.label, 'Devin Desktop (formerly Windsurf)');
  assert.equal(pDevin.agentId, 'windsurf');
  assert.equal(pDevin.tokenEnvVar, 'XMEMO_KEY');

  // 3. mcp add devin-desktop --write writes to new devin path
  const rWrite = await invoke(['mcp', 'add', 'devin-desktop', '--write', '--force'], { cwd: tmpBase, env });
  assert.equal(rWrite.code, 0, rWrite.stderr);
  const expectedNewPath = defaultWindsurfConfigPath(env);
  const writtenContent = JSON.parse(await fs.readFile(expectedNewPath, 'utf8'));
  assert.ok(writtenContent.mcpServers?.XMemo);
  assert.equal(writtenContent.mcpServers.XMemo.serverUrl, 'https://xmemo.dev/mcp');
  assert.equal(writtenContent.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'windsurf');
  assert.equal(writtenContent.mcpServers.XMemo.headers.Authorization, 'Bearer ${env:XMEMO_KEY}');

  // 4. setup --client devin-desktop --write
  const tmpSetup = path.join(tmpBase, 'setup-test');
  const setupEnv = { HOME: tmpSetup, USERPROFILE: tmpSetup, XMEMO_KEY: 'test-secret-key-1234' };
  const rSetup = await invoke(['setup', '--client', 'devin-desktop', '--write', '--force'], {
    cwd: tmpSetup,
    env: setupEnv,
    fetch: discoveryFetch()
  });
  assert.equal(rSetup.code, 0, rSetup.stderr);
  const setupPath = defaultWindsurfConfigPath(setupEnv);
  const setupContent = JSON.parse(await fs.readFile(setupPath, 'utf8'));
  assert.ok(setupContent.mcpServers?.XMemo);
  assert.equal(setupContent.mcpServers.XMemo.serverUrl, 'https://mcp.example.test/mcp');
  assert.equal(setupContent.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'windsurf');

  // 5. setup windsurf --write with legacy directory writes to legacy path
  const tmpLegacy = path.join(tmpBase, 'legacy-setup');
  await fs.mkdir(path.join(tmpLegacy, '.codeium', 'windsurf'), { recursive: true });
  const legacyEnv = { HOME: tmpLegacy, USERPROFILE: tmpLegacy, XMEMO_KEY: 'test-secret-key-1234' };
  const rLegacySetup = await invoke(['setup', 'windsurf', '--write', '--force'], {
    cwd: tmpLegacy,
    env: legacyEnv,
    fetch: discoveryFetch()
  });
  assert.equal(rLegacySetup.code, 0, rLegacySetup.stderr);
  const legacyConfigFile = path.join(tmpLegacy, '.codeium', 'windsurf', 'mcp_config.json');
  const legacyContent = JSON.parse(await fs.readFile(legacyConfigFile, 'utf8'));
  assert.ok(legacyContent.mcpServers?.XMemo);
  assert.equal(legacyContent.mcpServers.XMemo.serverUrl, 'https://mcp.example.test/mcp');
  assert.equal(legacyContent.mcpServers.XMemo.headers['X-Memory-OS-Agent-ID'], 'windsurf');

  // 6. Bare 'devin' alias is rejected as unknown client (only 'devin-desktop' is supported)
  const rDevinBare = await invoke(['mcp', 'add', 'devin', '--json'], { cwd: tmpBase, env });
  assert.equal(rDevinBare.code, 2);
  assert.match(rDevinBare.stderr, /Supported MCP setup command/);

  const rSetupDevin = await invoke(['setup', '--client', 'devin', '--write'], {
    cwd: tmpBase,
    env,
    fetch: discoveryFetch()
  });
  assert.equal(rSetupDevin.code, 2);
  assert.match(rSetupDevin.stderr, /Unsupported setup client: devin/);
});

test('mcp add muse-code snippet includes schema_version, type streamable-http, mode optional, no Authorization header', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-muse-code-dry-'));
  const result = await invoke(['mcp', 'add', 'muse-code', '--url', 'https://api.example.test', '--dry-run'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XDG_CONFIG_HOME: path.join(tempDir, '.config'),
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  const jsonMatch = result.stdout.match(/\{[\s\S]*\}/);
  assert.ok(jsonMatch, 'Output must contain JSON snippet');
  const snippet = JSON.parse(jsonMatch[0]);
  assert.equal(snippet.schema_version, 1);
  assert.ok(snippet.mcpServers, 'Must contain mcpServers (camelCase) section');
  assert.equal(snippet.mcp_servers, undefined, 'Must NOT contain mcp_servers');
  assert.ok(snippet.mcpServers.XMemo, 'Must contain XMemo server');
  assert.equal(snippet.mcpServers.XMemo.type, 'streamable-http');
  assert.equal(snippet.mcpServers.XMemo.mode, 'optional');
  assert.equal(snippet.mcpServers.XMemo.url, 'https://api.example.test/mcp');
  assert.equal(snippet.mcpServers.XMemo.headers?.Authorization, undefined, 'Must not contain Authorization header');
  assert.equal(snippet.mcpServers.XMemo.headers?.['X-Memory-OS-Agent-ID'], 'muse-code');
});

test('mcp add muse-code --write creates new settings.json with schema_version 1 and mcpServers.XMemo without token', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-muse-code-fresh-'));
  const configPath = path.join(tempDir, '.config', 'muse', 'settings.json');
  const result = await invoke(['mcp', 'add', 'muse-code', '--url', 'https://api.example.test', '--write'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    }
  });

  assert.equal(result.code, 0);
  assert.ok(fsSync.existsSync(configPath), 'settings.json must be written');
  const raw = await fs.readFile(configPath, 'utf8');
  assert.doesNotMatch(raw, /secret-token-that-must-not-leak/);
  const config = JSON.parse(raw);
  assert.equal(config.schema_version, 1);
  assert.ok(config.mcpServers?.XMemo);
  assert.equal(config.mcp_servers, undefined);
  assert.equal(config.mcpServers.XMemo.type, 'streamable-http');
  assert.equal(config.mcpServers.XMemo.mode, 'optional');
  assert.equal(config.mcpServers.XMemo.url, 'https://api.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.headers?.Authorization, undefined);
  assert.equal(config.mcpServers.XMemo.headers?.['X-Memory-OS-Agent-ID'], 'muse-code');
  assert.match(config.mcpServers.XMemo.headers?.['X-Memory-OS-Agent-Instance-ID'], /^xmemo-/);
});

test('mcp add muse-code --write migrates existing mcp_servers to mcpServers and preserves unrelated keys', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-muse-code-migrate-'));
  const configPath = path.join(tempDir, 'settings.json');
  const initial = {
    schema_version: 1,
    model: 'meta/llama-3.1-70b',
    telemetry: false,
    mcp_servers: {
      other_server: {
        type: 'streamable-http',
        url: 'https://other.example.test/mcp'
      }
    }
  };
  await fs.writeFile(configPath, JSON.stringify(initial, null, 2), 'utf8');

  const result = await invoke(['mcp', 'add', 'muse-code', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    cwd: tempDir,
    env: { HOME: tempDir, USERPROFILE: tempDir, XMEMO_KEY: 'secret-token' }
  });

  assert.equal(result.code, 0);
  const after = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(after.schema_version, 1);
  assert.equal(after.model, 'meta/llama-3.1-70b');
  assert.equal(after.telemetry, false);
  assert.equal(after.mcp_servers, undefined, 'mcp_servers must be migrated and removed');
  assert.ok(after.mcpServers.other_server, 'Existing other_server must be preserved under mcpServers');
  assert.ok(after.mcpServers.XMemo, 'XMemo must be added under mcpServers');

  // Idempotency check: second run produces exact same structure
  const result2 = await invoke(['mcp', 'add', 'muse-code', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    cwd: tempDir,
    env: { HOME: tempDir, USERPROFILE: tempDir, XMEMO_KEY: 'secret-token' }
  });
  assert.equal(result2.code, 0);
  const after2 = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.deepEqual(after, after2);
});

test('mcp add muse-code fails closed if both mcp_servers and mcpServers exist in config', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-muse-code-dual-'));
  const configPath = path.join(tempDir, 'settings.json');
  const dual = {
    schema_version: 1,
    mcp_servers: { srv1: { url: 'https://srv1.example.test' } },
    mcpServers: { srv2: { url: 'https://srv2.example.test' } }
  };
  await fs.writeFile(configPath, JSON.stringify(dual, null, 2), 'utf8');

  const result = await invoke(['mcp', 'add', 'muse-code', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    cwd: tempDir,
    env: { HOME: tempDir, USERPROFILE: tempDir, XMEMO_KEY: 'secret-token' }
  });

  assert.equal(result.code, 2);
  assert.match(result.stderr, /Both mcp_servers and mcpServers are present/);
  // Unmodified
  const current = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.deepEqual(current, dual);
});

test('mcp add muse-code detects lowercase xmemo under mcpServers, errors without --force, and replaces cleanly with --force', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-muse-code-conflict-'));
  const configPath = path.join(tempDir, 'settings.json');

  // 1. Invalid JSON fails closed
  await fs.writeFile(configPath, '{malformed json: true,', 'utf8');
  const resInvalid = await invoke(['mcp', 'add', 'muse-code', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    cwd: tempDir,
    env: { HOME: tempDir, USERPROFILE: tempDir, XMEMO_KEY: 'secret-token' }
  });
  assert.equal(resInvalid.code, 2);
  assert.match(resInvalid.stderr, /Invalid JSON/);
  assert.equal(await fs.readFile(configPath, 'utf8'), '{malformed json: true,');

  // 2. Existing user-written lowercase 'xmemo' server
  const conflict = {
    schema_version: 1,
    mcpServers: {
      xmemo: {
        type: 'streamable-http',
        url: 'https://old.example.test/mcp'
      }
    }
  };
  await fs.writeFile(configPath, JSON.stringify(conflict, null, 2), 'utf8');
  const resConflict = await invoke(['mcp', 'add', 'muse-code', '--url', 'https://api.example.test', '--write', '--config', configPath], {
    cwd: tempDir,
    env: { HOME: tempDir, USERPROFILE: tempDir, XMEMO_KEY: 'secret-token' }
  });
  assert.equal(resConflict.code, 2);
  assert.match(resConflict.stderr, /already contains mcpServers\.xmemo/);

  // 3. With --force, overwrites, creates backup, and removes the conflicting 'xmemo' key so it never duplicates
  const resForce = await invoke(['mcp', 'add', 'muse-code', '--url', 'https://api.example.test', '--write', '--config', configPath, '--force'], {
    cwd: tempDir,
    env: { HOME: tempDir, USERPROFILE: tempDir, XMEMO_KEY: 'secret-token' }
  });
  assert.equal(resForce.code, 0);
  assert.ok(fsSync.existsSync(`${configPath}.bak`));
  const forced = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.ok(forced.mcpServers.XMemo, 'Must have XMemo');
  assert.equal(forced.mcpServers.xmemo, undefined, 'Lowercase xmemo must be removed to avoid duplication');
});

test('mcp remove muse-code deletes XMemo server entry, preserves schema_version, and migrates legacy mcp_servers if needed', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-muse-code-remove-'));
  const configPath = path.join(tempDir, 'settings.json');
  const initial = {
    schema_version: 1,
    model: 'meta/llama-3.1-70b',
    mcp_servers: {
      other_server: { url: 'https://other.example.test' },
      XMemo: {
        type: 'streamable-http',
        mode: 'optional',
        url: 'https://api.example.test/mcp'
      }
    }
  };
  await fs.writeFile(configPath, JSON.stringify(initial, null, 2), 'utf8');

  const result = await invoke(['mcp', 'remove', 'muse-code', '--config', configPath], {
    cwd: tempDir,
    env: { HOME: tempDir, USERPROFILE: tempDir }
  });

  assert.equal(result.code, 0);
  const after = JSON.parse(await fs.readFile(configPath, 'utf8'));
  assert.equal(after.schema_version, 1);
  assert.equal(after.model, 'meta/llama-3.1-70b');
  assert.equal(after.mcp_servers, undefined, 'Legacy mcp_servers must be cleaned up on remove');
  assert.ok(after.mcpServers.other_server, 'other_server preserved under mcpServers');
  assert.equal(after.mcpServers.XMemo, undefined, 'XMemo removed');
});

test('mcp add muse-code respects XDG_CONFIG_HOME when present', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-muse-code-xdg-'));
  const xdgDir = path.join(tempDir, 'custom-xdg');
  const result = await invoke(['mcp', 'add', 'muse-code', '--url', 'https://api.example.test', '--write'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XDG_CONFIG_HOME: xdgDir,
      XMEMO_KEY: 'secret-token'
    }
  });

  assert.equal(result.code, 0);
  assert.ok(fsSync.existsSync(path.join(xdgDir, 'muse', 'settings.json')));
});

test('setup muse shorthand writes config with --yes, outputs OAuth login instructions, and skips behavior profile', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-setup-muse-code-'));
  const result = await invoke(['setup', 'muse', '--url', 'https://api.example.test', '--yes'], {
    cwd: tempDir,
    env: {
      HOME: tempDir,
      USERPROFILE: tempDir,
      XMEMO_KEY: 'secret-token-that-must-not-leak'
    },
    fetch: discoveryFetch()
  });

  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stdout, /secret-token-that-must-not-leak/);
  assert.match(result.stdout, /muse mcp login XMemo/);
  assert.match(result.stdout, /Restart Muse/);

  const config = JSON.parse(await fs.readFile(path.join(tempDir, '.config', 'muse', 'settings.json'), 'utf8'));
  assert.equal(config.schema_version, 1);
  assert.equal(config.mcpServers.XMemo.url, 'https://mcp.example.test/mcp');
  assert.equal(config.mcpServers.XMemo.type, 'streamable-http');
  assert.equal(config.mcpServers.XMemo.mode, 'optional');
  assert.equal(config.mcpServers.XMemo.headers?.Authorization, undefined);
  assert.equal(config.mcpServers.XMemo.headers?.['X-Memory-OS-Agent-ID'], 'muse-code');

  // Verify behavior profile is not written because Muse does not read it
  assert.equal(fsSync.existsSync(path.join(tempDir, '.config', 'muse', 'AGENTS.md')), false);
});

test('mcp add preserves symlinked configuration files without replacing them with regular files', async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-os-symlink-test-'));
  const dotfilesDir = path.join(tempDir, 'dotfiles');
  await fs.mkdir(dotfilesDir, { recursive: true });

  // 1. Test Cursor with symlink (regression defense: ensures atomic write changes do not break existing clients)
  const realCursorConfig = path.join(dotfilesDir, 'cursor-mcp.json');
  await fs.writeFile(realCursorConfig, JSON.stringify({ mcpServers: {} }, null, 2));
  const linkCursorConfig = path.join(tempDir, 'cursor-symlink.json');
  try {
    await fs.symlink(realCursorConfig, linkCursorConfig, 'file');
  } catch (err) {
    t.skip(`Symlinks not supported in this environment: ${err.message}`);
    return;
  }

  const cursorResult = await invoke(['mcp', 'add', 'cursor', '--url', 'https://api.example.test', '--write', '--config', linkCursorConfig]);
  assert.equal(cursorResult.code, 0);
  const cursorStat = await fs.lstat(linkCursorConfig);
  assert.ok(cursorStat.isSymbolicLink(), 'Cursor config symlink must be preserved');
  const cursorContent = JSON.parse(await fs.readFile(realCursorConfig, 'utf8'));
  assert.ok(cursorContent.mcpServers?.XMemo, 'Target file must receive XMemo config');

  // 2. Test Muse Code with symlink (verifies atomicWriteJsonConfig preserves symlinks via realpath)
  const realMuseConfig = path.join(dotfilesDir, 'muse-settings.json');
  await fs.writeFile(realMuseConfig, JSON.stringify({ schema_version: 1, mcpServers: {} }, null, 2));
  const linkMuseConfig = path.join(tempDir, 'muse-symlink.json');
  await fs.symlink(realMuseConfig, linkMuseConfig, 'file');

  const museResult = await invoke(['mcp', 'add', 'muse-code', '--url', 'https://api.example.test', '--write', '--config', linkMuseConfig]);
  assert.equal(museResult.code, 0);
  assert.match(museResult.stdout, /muse mcp login XMemo/);
  const museStat = await fs.lstat(linkMuseConfig);
  assert.ok(museStat.isSymbolicLink(), 'Muse Code config symlink must be preserved');
  const museContent = JSON.parse(await fs.readFile(realMuseConfig, 'utf8'));
  assert.ok(museContent.mcpServers?.XMemo, 'Target file must receive XMemo config');
});
