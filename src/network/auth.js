import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { stringValue } from '../core/args.js';
import {
  API_KEY_ENV_VAR,
  CLI_VERSION,
  DEVICE_LOGIN_START_PATH,
  DEVICE_LOGIN_TOKEN_PATH,
  LEGACY_TOKEN_ENV_VAR,
  PACKAGE_NAME,
  TOKEN_ENV_VAR
} from '../core/constants.js';
import { validateDiscoveryUrl } from './discovery.js';
import { endpointUrl, postJson } from './http.js';
import { UsageError } from '../core/errors.js';
import {
  atomicWriteFile,
  bestEffortChmod,
  parseJsonConfig,
  readAll,
  readTextIfExists,
  sanitizeTerminalText,
  sleep,
  userHome
} from '../core/runtime.js';

export const DEVICE_LOGIN_SCOPES = Object.freeze([
  'memory:read',
  'memory:write',
  'memory:delete',
  'memory:restore',
  'ledger:write',
  'ledger:read',
  'knowledge:read',
  'knowledge:write',
  'skills:read',
  'skills:write'
]);
export const DEFAULT_DEVICE_LOGIN_SCOPES = Object.freeze([
  'memory:read', 'memory:write', 'memory:restore', 'ledger:write', 'ledger:read', 'knowledge:read'
]);

export function parseRequestedScopes(value) {
  if (!value) return null;
  const scopes = String(value)
    .split(/[\s,]+/)
    .map((scope) => scope.trim())
    .filter(Boolean);
  const unique = [...new Set(scopes)];
  const unsupported = unique.filter((scope) => !DEVICE_LOGIN_SCOPES.includes(scope));
  if (unsupported.length > 0) {
    throw new UsageError(`Unsupported login scope(s): ${unsupported.join(', ')}. Supported scopes: ${DEVICE_LOGIN_SCOPES.join(', ')}.`);
  }
  if (unique.length === 0) throw new UsageError('At least one login scope is required when --scopes is provided.');
  return unique;
}

export async function startDeviceLogin(baseUrl, timeoutMs, io, requestedScopes = null) {
  const scopes = requestedScopes ?? DEFAULT_DEVICE_LOGIN_SCOPES;
  const payload = await postJson(endpointUrl(baseUrl, DEVICE_LOGIN_START_PATH), {
    client_id: PACKAGE_NAME,
    cli_version: CLI_VERSION,
    client_version: CLI_VERSION,
    surface: 'cli',
    token_type: 'mcp_token',
    scopes
  }, timeoutMs, io);

  const deviceCode = stringValue(payload, ['device_code']);
  const verificationUri = stringValue(payload, ['verification_uri']);
  if (!deviceCode || !verificationUri) {
    throw new UsageError(`Device login did not return device_code and verification_uri from ${baseUrl}.`);
  }
  validateVerificationUrl(verificationUri, baseUrl);
  const verificationUriComplete = stringValue(payload, ['verification_uri_complete']);
  if (verificationUriComplete) {
    validateVerificationUrl(verificationUriComplete, baseUrl);
  }

  const rawExpires = Number(payload.expires_in);
  const expiresIn = Number.isFinite(rawExpires) && rawExpires > 0
    ? Math.min(1800, Math.max(10, Math.floor(rawExpires)))
    : 600;
  const rawInterval = Number(payload.interval);
  const interval = Number.isFinite(rawInterval) && rawInterval > 0
    ? Math.min(60, Math.max(1, Math.floor(rawInterval)))
    : 5;

  return {
    deviceCode,
    userCode: stringValue(payload, ['user_code']),
    verificationUri,
    verificationUriComplete,
    scopes,
    expiresIn,
    interval
  };
}

function validateVerificationUrl(candidate, baseUrl) {
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new UsageError('Device login returned an invalid verification URL.');
  }
  if (parsed.username || parsed.password) {
    throw new UsageError('Device login returned a verification URL containing embedded credentials.');
  }
  const baseParsed = new URL(baseUrl);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && parsed.hostname === baseParsed.hostname)) {
    throw new UsageError(`Device login returned an insecure verification URL (${parsed.protocol}).`);
  }
  validateDiscoveryUrl(candidate, baseUrl, 'Device login verification URL');
}

export async function pollDeviceLogin(baseUrl, start, loginTimeoutMs, httpTimeoutMs, io, options = {}) {
  const boundedTimeoutMs = Math.min(2_147_483_647, Math.max(1000, loginTimeoutMs));
  const deadline = Date.now() + Math.min(start.expiresIn * 1000, boundedTimeoutMs);
  const sleepFn = io.sleep ?? sleep;
  let intervalSeconds = start.interval;
  while (Date.now() <= deadline) {
    const payload = await postJson(endpointUrl(baseUrl, DEVICE_LOGIN_TOKEN_PATH), {
      client_id: PACKAGE_NAME,
      device_code: start.deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    }, httpTimeoutMs, io, { allowDevicePending: true });

    const accessToken = stringValue(payload, ['access_token']) ?? stringValue(payload, ['token']);
    if (accessToken) {
      validateToken(accessToken);
      return {
        accessToken,
        account: accountFromPayload(payload)
      };
    }

    const error = stringValue(payload, ['error']);
    if ((error && error !== 'authorization_pending' && error !== 'slow_down') || payload?._httpStatus >= 400) {
      throw new UsageError(formatDeviceLoginError(payload, error));
    }
    if (options.pollOnce) {
      throw new UsageError('Device login is still pending.');
    }
    if (error === 'slow_down') {
      intervalSeconds += 5;
    }
    await sleepFn(intervalSeconds * 1000);
  }

  throw new UsageError('Device login expired before authorization completed.');
}

function sanitizeDeviceText(value) {
  return String(value ?? '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[\u0000-\u001f\u007f-\u009f]/gu, ' ')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 400);
}

function formatDeviceLoginError(payload, rawError) {
  const detailObj = payload?.detail && typeof payload.detail === 'object' && !Array.isArray(payload.detail)
    ? payload.detail
    : null;
  const serviceCode = stringValue(payload, ['code'])
    ?? (detailObj ? stringValue(detailObj, ['code']) ?? stringValue(detailObj, ['error_code']) : null);
  const reason = detailObj ? stringValue(detailObj, ['reason']) : stringValue(payload, ['reason']);
  const rawDescription = stringValue(payload, ['error_description'])
    ?? (typeof payload?.detail === 'string'
      ? payload.detail
      : detailObj
        ? (stringValue(detailObj, ['message']) ?? (serviceCode && reason ? `${serviceCode} (${reason})` : serviceCode ?? reason))
        : null)
    ?? stringValue(payload, ['message']);
  const label = sanitizeDeviceText(rawError ?? serviceCode ?? `HTTP ${payload?._httpStatus ?? 400}`) || 'unknown_error';
  const description = sanitizeDeviceText(rawDescription);
  const combined = `${label} ${serviceCode ?? ''} ${reason ?? ''} ${description}`.toLowerCase();
  const isCapacityExceeded = serviceCode === 'inventory_capacity_exceeded'
    || serviceCode === 'connection_limit_exceeded'
    || reason === 'quota_exhausted'
    || combined.includes('inventory_capacity_exceeded')
    || combined.includes('connection_limit_exceeded')
    || combined.includes('capacity_exceeded')
    || combined.includes('quota_exhausted')
    || combined.includes('connection limit');
  const baseMessage = description && description !== label
    ? `Device login failed (${label}): ${description}`
    : `Device login failed: ${label}`;
  if (isCapacityExceeded) {
    return `${baseMessage.replace(/\.?$/, '.')} Disconnect unused agent connections in the XMemo Console (/me) or upgrade your plan, then retry \`xmemo login\`.`;
  }
  return baseMessage;
}

export async function storeTokenFromStdin(io, metadata = {}, options = {}) {
  const token = (await readAll(io.stdin)).trim();
  validateToken(token);
  return await storeTokenValue(token, metadata, io.env, options);
}

export async function storeTokenValue(token, metadata, env, options = {}) {
  validateToken(token);
  if (options.allowPlaintext !== true) {
    throw new UsageError('Refusing to store an unencrypted token without explicit plaintext-storage consent.');
  }
  const credentialPath = credentialsPath(env);
  await writePlaintextCredential(credentialPath, token, metadata);
  return {
    credentialPath,
    tokenPresent: true,
    tokenPrinted: false,
    projectFilesModified: false,
    storage: 'user-scoped-credential-file',
    encryption: 'none'
  };
}

export async function readStoredCredential(env) {
  const credentialPath = credentialsPath(env);
  const content = await readTextIfExists(credentialPath);
  if (!content.trim()) {
    if (!env?.XMEMO_CONFIG_HOME && !env?.MEMORY_OS_CONFIG_HOME) {
      const skillCredPath = path.join(userHome(env), '.xmemo', 'skill-credentials.json');
      const skillContent = await readTextIfExists(skillCredPath);
      if (skillContent.trim()) {
        try {
          const skillParsed = JSON.parse(skillContent);
          const skillToken = stringValue(skillParsed, ['token']);
          if (
            skillToken
            && skillParsed.credential_type !== 'temporary'
            && skillParsed.plaintext_storage_consent === true
          ) {
            const boundOrigin = stringValue(skillParsed, ['origin']) ?? stringValue(skillParsed, ['baseUrl']);
            return {
              path: skillCredPath,
              token: skillToken,
              storage: stringValue(skillParsed, ['storage']) ?? 'plaintext-user-file',
              encryption: 'none',
              plaintextStorageConsent: true,
              account: null,
              metadata: boundOrigin ? { origin: boundOrigin, baseUrl: boundOrigin } : {}
            };
          }
        } catch {}
      }
    }
    return { path: credentialPath, token: null };
  }
  const parsedContent = parseJsonConfig(content, credentialPath);
  const parsed = parsedContent && typeof parsedContent === 'object' && !Array.isArray(parsedContent) ? parsedContent : {};
  const rawToken = stringValue(parsed, ['token']);
  return {
    path: credentialPath,
    token: rawToken ? rawToken.trim() || null : null,
    storage: stringValue(parsed, ['storage']),
    encryption: stringValue(parsed, ['encryption']),
    plaintextStorageConsent: parsed.plaintextStorageConsent === true,
    account: accountFromPayload(parsed.metadata),
    metadata: parsed.metadata && typeof parsed.metadata === 'object' ? parsed.metadata : {}
  };
}

function accountFromPayload(payload) {
  const account = payload && typeof payload === 'object'
    ? (payload.user && typeof payload.user === 'object' ? payload.user : payload.account)
    : null;
  if (!account || typeof account !== 'object') {
    return null;
  }
  const userId = stringValue(account, ['user_id']) ?? stringValue(account, ['id']) ?? stringValue(account, ['userId']);
  const email = stringValue(account, ['email']);
  const displayName = stringValue(account, ['display_name']) ?? stringValue(account, ['name']) ?? stringValue(account, ['displayName']);
  if (!userId && !email && !displayName) {
    return null;
  }
  return {
    userId: userId ?? null,
    email: email ?? null,
    displayName: displayName ?? null
  };
}

export function formatAccount(account) {
  const label = account.displayName || account.email || account.userId || 'XMemo account';
  return account.email && account.displayName ? `${account.displayName} <${account.email}>` : label;
}

export function resolveEnvironmentToken(env) {
  const candidate = env?.[TOKEN_ENV_VAR] || env?.[API_KEY_ENV_VAR] || env?.[LEGACY_TOKEN_ENV_VAR] || '';
  const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
  return trimmed || null;
}

export async function resolveCredentialToken(env) {
  const environmentToken = resolveEnvironmentToken(env);
  if (environmentToken) {
    return environmentToken;
  }
  const credential = await readStoredCredential(env);
  return credential.token;
}

export function credentialsPath(env) {
  return path.join(configRoot(env), 'credentials.json');
}

function configRoot(env) {
  if (env.XMEMO_CONFIG_HOME) {
    return env.XMEMO_CONFIG_HOME;
  }
  if (env.MEMORY_OS_CONFIG_HOME) {
    return env.MEMORY_OS_CONFIG_HOME;
  }
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    return path.join(env.LOCALAPPDATA, 'XMemo', 'CLI');
  }
  if (env.XDG_CONFIG_HOME) {
    return path.join(env.XDG_CONFIG_HOME, 'xmemo');
  }
  const home = userHome(env);
  return path.join(home, '.config', 'xmemo');
}

async function writePlaintextCredential(credentialPath, token, metadata = {}) {
  await fs.mkdir(path.dirname(credentialPath), { recursive: true, mode: 0o700 });
  await bestEffortChmod(path.dirname(credentialPath), 0o700);
  const payload = {
    version: 1,
    tokenEnvVar: TOKEN_ENV_VAR,
    storage: 'user-scoped-credential-file',
    encryption: 'none',
    plaintextStorageConsent: true,
    plaintextStorageConsentAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    metadata,
    token
  };
  await atomicWriteFile(credentialPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
}

export function validateToken(token) {
  if (!token) {
    throw new UsageError('Token from stdin is empty.');
  }

  if (/\s/.test(token)) {
    throw new UsageError('Token must not contain whitespace.');
  }

  if (token.length < 16) {
    throw new UsageError('Token is too short to be a production credential.');
  }
}
