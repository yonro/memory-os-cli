import crypto from 'node:crypto';
import path from 'node:path';

import { AGENT_INSTANCE_ENV_VAR } from '../../core/constants.js';
import { UsageError } from '../../core/errors.js';
import { atomicWriteFile, parseJsonConfig, readTextIfExists } from '../../core/runtime.js';
import { stringValue } from '../../core/args.js';
import { configRoot } from './paths.js';

const INSTANCE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

function identityClientId(clientId) {
  return (clientId === 'antigravity-ide' || clientId === 'antigravity2' || clientId === 'antigravity-cli')
    ? 'antigravity'
    : clientId;
}

export function validateAgentInstanceId(value, sourceLabel = AGENT_INSTANCE_ENV_VAR) {
  if (typeof value !== 'string' || !INSTANCE_ID_PATTERN.test(value)) {
    throw new UsageError(`${sourceLabel} must be 1..128 ASCII characters matching [A-Za-z0-9._:-].`);
  }
  return value;
}

export async function agentIdentity(clientId, env) {
  const targetClientId = identityClientId(clientId);
  const configuredInstanceId = env?.[AGENT_INSTANCE_ENV_VAR];
  if (configuredInstanceId) {
    validateAgentInstanceId(configuredInstanceId, AGENT_INSTANCE_ENV_VAR);
    return {
      agentId: targetClientId,
      agentInstanceId: configuredInstanceId,
      path: `${AGENT_INSTANCE_ENV_VAR} environment variable`
    };
  }

  const identityPath = deviceInstanceIdentityPath(env);
  const existing = await readDeviceInstanceIdentity(identityPath);
  if (existing) {
    return { agentId: targetClientId, agentInstanceId: existing, path: identityPath };
  }

  const generated = `xmemo-${crypto.randomUUID()}`;
  await atomicWriteFile(
    identityPath,
    `${JSON.stringify({
      version: 1,
      deviceInstanceId: generated,
      createdAt: new Date().toISOString()
    }, null, 2)}\n`,
    { mode: 0o600 }
  );
  return { agentId: targetClientId, agentInstanceId: generated, path: identityPath };
}

export async function readDeviceInstanceIdentity(identityPath) {
  const existing = await readTextIfExists(identityPath);
  if (!existing.trim()) {
    return null;
  }
  const parsed = parseJsonConfig(existing, identityPath);
  const value = stringValue(parsed, ['deviceInstanceId']) || stringValue(parsed, ['agentInstanceId']);
  if (!value || !INSTANCE_ID_PATTERN.test(value)) {
    return null;
  }
  return value;
}

export function deviceInstanceIdentityPath(env) {
  return path.join(configRoot(env), 'device-instance.json');
}

export async function readAgentInstanceIdentity(identityPath) {
  return readDeviceInstanceIdentity(identityPath);
}

export function agentInstanceIdentityPath(env) {
  return deviceInstanceIdentityPath(env);
}

export async function peekAgentIdentity(clientId, env) {
  const targetClientId = identityClientId(clientId);
  const configuredInstanceId = env?.[AGENT_INSTANCE_ENV_VAR];
  if (configuredInstanceId) {
    validateAgentInstanceId(configuredInstanceId, AGENT_INSTANCE_ENV_VAR);
    return {
      agentId: targetClientId,
      agentInstanceId: configuredInstanceId,
      path: `${AGENT_INSTANCE_ENV_VAR} environment variable`
    };
  }
  const identityPath = deviceInstanceIdentityPath(env);
  const existing = await readDeviceInstanceIdentity(identityPath);
  if (existing) {
    return { agentId: targetClientId, agentInstanceId: existing, path: identityPath };
  }
  return envReferenceIdentity(clientId);
}

export function envReferenceIdentity(clientId) {
  const targetClientId = identityClientId(clientId);
  return {
    agentId: targetClientId,
    agentInstanceId: `\${${AGENT_INSTANCE_ENV_VAR}}`,
    path: `${AGENT_INSTANCE_ENV_VAR} environment variable`
  };
}
