import assert from 'node:assert/strict';
import test from 'node:test';

import {
  loadAgentPluginState,
  validateAgentPluginState
} from '../scripts/check-agent-plugin.mjs';

test('XMemo Agent Plugin satisfies the OAuth marketplace contract', async () => {
  const state = await loadAgentPluginState();
  assert.deepEqual(validateAgentPluginState(state), []);
  assert.equal(state.manifest.version, state.packageJson.version);
  assert.equal(state.manifest.name, 'xmemo');
  assert.deepEqual(
    state.mcpConfig.mcpServers.xmemo,
    {
      type: 'streamable-http',
      url: 'https://xmemo.dev/mcp',
      headers: { 'X-Memory-OS-Agent-ID': 'github-copilot' }
    }
  );
});

test('XMemo Agent Plugin validation rejects credentials and invalid listing fields', async () => {
  const state = structuredClone(await loadAgentPluginState());
  state.manifest.name = 'XMemo';
  state.manifest.keywords.push('Agent_Memory');
  state.manifest.version = '0.0.1';
  state.mcpConfig.mcpServers.xmemo.type = 'stdio';
  state.mcpConfig.mcpServers.xmemo.headers.Authorization = 'Bearer secret-value';
  state.mcpConfig.mcpServers.xmemo.headers['X-API-Key'] = 'embedded-api-key';
  state.mcpConfig.mcpServers.xmemo.env = { XMEMO_KEY: 'not-for-a-repository' };

  const errors = validateAgentPluginState(state);

  assert.ok(errors.some((error) => error.includes('lowercase marketplace name')));
  assert.ok(errors.some((error) => error.includes('lowercase and hyphenated')));
  assert.ok(errors.some((error) => error.includes('must match @xmemo/client')));
  assert.ok(errors.some((error) => error.includes('streamable-http transport')));
  assert.ok(errors.some((error) => error.includes('must not contain credentials or secrets')));
  assert.ok(errors.some((error) => error.includes('must not embed credential, token')));
});
