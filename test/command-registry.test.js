import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COMMAND_REGISTRY,
  SERVICE_CONTRACT_VERSION,
  commandSpec,
  unavailableCommands
} from '../src/api/contracts/command-registry.js';

test('CLI-00 freezes the 17 planned domain entries', () => {
  const planned = COMMAND_REGISTRY.filter((entry) => entry.domain === 'knowledge' || entry.domain === 'dream' || entry.domain === 'cloud-skill');
  assert.equal(planned.length, 17);
  assert.deepEqual(planned.map((entry) => entry.command), [
    'knowledge.add', 'knowledge.search', 'knowledge.read', 'knowledge.update',
    'dream.preview', 'dream.list', 'dream.show', 'dream.digest', 'dream.feed', 'dream.apply', 'dream.cancel',
    'cloud-skill.add', 'cloud-skill.list', 'cloud-skill.show', 'cloud-skill.render', 'cloud-skill.update', 'cloud-skill.run'
  ]);
});

test('CLI-00 unlocks MOS-01 Cloud Skill writes and registers render + Dream subcommands', () => {
  assert.equal(commandSpec('cloud-skill.add').availability, 'available');
  assert.equal(commandSpec('cloud-skill.update').availability, 'available');
  assert.equal(commandSpec('cloud-skill.render').path, '/v1/skills/{skill_id}/render');
  assert.equal(commandSpec('cloud-skill.render').sideEffect, false);
  assert.equal(commandSpec('dream.list').path, '/api/v1/me/dream/runs');
  assert.equal(commandSpec('dream.digest').path, '/api/v1/me/dream/runs/{run_id}/outcomes');
  assert.equal(commandSpec('dream.feed').path, '/api/v1/me/dream/feed');
  assert.equal(commandSpec('dream.cancel').path, '/api/v1/me/dream/runs/{run_id}/cancel');
  assert.equal(commandSpec('dream.cancel').sideEffect, true);
  assert.deepEqual(unavailableCommands().map((entry) => entry.command), []);
});

test('CLI-00 records current routes and side-effect policy', () => {
  assert.equal(SERVICE_CONTRACT_VERSION, 'memory-os-openapi@2026-11-30');
  assert.equal(commandSpec('memory.search').path, '/api/v1/recall');
  assert.equal(commandSpec('context.recall').sideEffect, false);
  assert.equal(commandSpec('context.recall').method, 'POST');
  assert.equal(commandSpec('restart.restore').sideEffect, true);
  assert.equal(commandSpec('cloud-skill.run').retry, 'none');
});
