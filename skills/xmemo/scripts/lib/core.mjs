import path from 'node:path';
import os from 'node:os';
import {
  CONSOLE_ACCOUNT_URL,
  COMMERCIAL_PLAN_ENTITLEMENT_CODES,
  COMMERCIAL_CAPACITY_CODES,
  COMMERCIAL_QUOTA_CODES,
  COMMERCIAL_TRANSIENT_409_CODES,
  COMMERCIAL_TRANSIENT_RATE_CODES,
  KNOWN_REFUSAL_CODES,
  commercialRefusalDefaultMessage,
  isCommercialPlanRefusal,
  isCommercialCapacityRefusal,
  isCommercialQuotaRefusal,
  isTransientCommercialRefusal,
} from './refusal-codes.mjs';
import {
  REST_COMMANDS,
  COMMAND_FLAGS,
  AUTH_FLAGS,
} from './command-flags.mjs';

export {
  CONSOLE_ACCOUNT_URL,
  KNOWN_REFUSAL_CODES,
  commercialRefusalDefaultMessage,
  isCommercialPlanRefusal,
  isCommercialCapacityRefusal,
  isCommercialQuotaRefusal,
  isTransientCommercialRefusal,
  REST_COMMANDS,
  COMMAND_FLAGS,
  AUTH_FLAGS,
};

export const credentialsPath = path.join(os.homedir(), '.xmemo', 'skill-credentials.json');
export const registrationPath = path.join(os.homedir(), '.xmemo', 'skill-registration.json');
export const SCRIPT_COMMAND = 'node scripts/xmemo-skill.mjs';
export const PLAINTEXT_STORAGE = 'plaintext-user-file';
export const DEFAULT_BASE_URL = 'https://xmemo.dev';
export const REST_ROUTES = Object.freeze({
  skillOperations: '/v1/skill/operations',
  recall: '/v1/recall',
  recallContext: '/v1/recall/context',
  memorySearch: '/v1/memories/search',
  memoryStats: '/v1/memories/stats',
  remember: '/v1/remember',
  memory: (id) => `/v1/memories/${encodeURIComponent(id)}`,
  memoryExplain: (id) => `/v1/memories/${encodeURIComponent(id)}/explain`,
  memoryRelationships: (id) => `/v1/memories/${encodeURIComponent(id)}/relationships`,
  memoryForget: (id) => `/v1/memories/${encodeURIComponent(id)}/forget`,
  memoryRestore: (id) => `/v1/memories/${encodeURIComponent(id)}/restore`,
  restartSnapshot: '/v1/restart/snapshot',
  restartRestore: '/v1/restart/restore',
  authDeviceStart: '/v1/auth/device/start',
  authDeviceToken: '/v1/auth/device/token',
  authTemporaryRegister: '/v1/agents/temporary-register',
  authTokenRevokeSelf: '/v1/auth/token/revoke-self',
  authTokenValidate: '/v1/auth/token/validate',
  meAgents: '/v1/me/agents',
  agentStatus: '/v1/agents/status',
  agentBindConfirm: '/v1/agents/bind/confirm-current-user',
  agentBindDeny: '/v1/agents/bind/deny-current-user',
  skills: '/v1/skills',
  skillDetail: (id) => `/v1/skills/${encodeURIComponent(id)}`,
  skillComponents: (id) => `/v1/skills/${encodeURIComponent(id)}/components`,
  skillRender: (id) => `/v1/skills/${encodeURIComponent(id)}/render`,
  dreamRuns: '/v1/me/dream/runs',
  dreamFeed: '/v1/me/dream/feed',
  dreamRunOutcomes: (runId) => `/v1/me/dream/runs/${encodeURIComponent(runId)}/outcomes`,
  knowledgeSearch: '/v1/knowledge/search',
  // Local Muse vault Unix-socket endpoint (not a remote egress route)
  credentialsSurrogate: '/v1/credentials/surrogate',
  agentDiscovery: '/.well-known/agent-discovery.json',
  xmemoAgent: '/.well-known/xmemo-agent.json',
});
export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_TIMEOUT_MS = 300_000;
export const MAX_RESPONSE_BYTES = 8_388_608;
// Maximum memory content limit (512 KiB), matching memory-os server models/memory_schema.py: MAX_MEMORY_CONTENT_BYTES
export const MAX_MEMORY_CONTENT_BYTES = 524_288;
export const MAX_STATE_TTL_SECONDS = 2_592_000;
export const DEFAULT_TEMPORARY_LIMITS = Object.freeze({
  max_items: 100,
  ttl_seconds: 1_209_600,
  max_lifetime_seconds: 2_592_000,
});
export const EXIT_CODE = Object.freeze({
  SUCCESS: 0,
  USER_ERROR: 1,
  AUTH_ERROR: 2,
  SERVER_ERROR: 3,
});

export function exitCodeForHttpStatus(statusCode) {
  const code = Number(statusCode);
  if (code >= 200 && code < 300) {
    return EXIT_CODE.SUCCESS;
  }
  if (code === 401 || code === 403) {
    return EXIT_CODE.AUTH_ERROR;
  }
  if (code >= 500) {
    return EXIT_CODE.SERVER_ERROR;
  }
  return EXIT_CODE.USER_ERROR;
}

export function exitCodeForErrorCode(code) {
  if (!code || typeof code !== 'string') return null;
  const normalized = code.toLowerCase();
  if (['unauthorized', 'forbidden', 'tenant_forbidden', 'auth_error', 'invalid_token', 'token_expired', 'authentication_required', 'missing_credentials'].includes(normalized)) {
    return EXIT_CODE.AUTH_ERROR;
  }
  if (
    ['server_error', 'internal_error', 'timeout', 'bad_gateway', 'service_unavailable', 'econnrefused', 'enotfound', 'ehostunreach', 'econnreset', 'etimedout', 'esockettimedout'].includes(normalized)
    || COMMERCIAL_TRANSIENT_409_CODES.has(normalized)
    || COMMERCIAL_TRANSIENT_RATE_CODES.has(normalized)
  ) {
    return EXIT_CODE.SERVER_ERROR;
  }
  if (
    ['bad_request', 'invalid_argument', 'not_found', 'rate_limited', 'rate_limit_exceeded', 'quota_exceeded', 'precondition_required'].includes(normalized)
    || COMMERCIAL_PLAN_ENTITLEMENT_CODES.has(normalized)
    || COMMERCIAL_CAPACITY_CODES.has(normalized)
    || COMMERCIAL_QUOTA_CODES.has(normalized)
  ) {
    return EXIT_CODE.USER_ERROR;
  }
  if (/^http 40[13](?!\d)/.test(normalized)) {
    return EXIT_CODE.AUTH_ERROR;
  }
  if (normalized.startsWith('http 5')) {
    return EXIT_CODE.SERVER_ERROR;
  }
  if (normalized.startsWith('http 4')) {
    return EXIT_CODE.USER_ERROR;
  }
  return null;
}

export function exitCodeForError(err) {
  if (!err) return EXIT_CODE.USER_ERROR;
  if (typeof err.exitCode === 'number') {
    return err.exitCode;
  }
  const status = Number(err.statusCode || err.status || err.httpStatus);
  if (Number.isInteger(status) && status > 0) {
    // A thrown error must never become success just because transport returned 2xx.
    return exitCodeForHttpStatus(status) || EXIT_CODE.SERVER_ERROR;
  }
  const code = String(err.code || '').toUpperCase();
  if (['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'EAI_AGAIN', 'EPIPE'].includes(code)) {
    return EXIT_CODE.SERVER_ERROR;
  }
  const msg = String(err.message || err).toLowerCase();
  if (
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('safety limit') ||
    msg.includes('socket hang up') ||
    msg.includes('interrupted') ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('ehostunreach') ||
    msg.includes('server response exceeded') ||
    msg.includes('server returned a non-json response') ||
    msg.includes('server returned an empty response')
  ) {
    return EXIT_CODE.SERVER_ERROR;
  }
  if (
    /\b40[13]\b/.test(msg) ||
    msg.includes('unauthorized') ||
    msg.includes('forbidden') ||
    msg.includes('invalid or expired token') ||
    msg.includes('no xmemo credential found') ||
    msg.includes('authentication required')
  ) {
    return EXIT_CODE.AUTH_ERROR;
  }
  return EXIT_CODE.USER_ERROR;
}

export function parsePositiveInteger(value, name, max = Number.MAX_SAFE_INTEGER) {
  if (!/^\d+$/.test(String(value ?? ''))) {
    throw new Error(`${name} must be a positive integer.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > max) {
    throw new Error(`${name} must be between 1 and ${max}.`);
  }
  return parsed;
}

export function parseIntegerInRange(value, name, min, max) {
  if (!/^\d+$/.test(String(value ?? ''))) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be between ${min} and ${max}.`);
  }
  return parsed;
}

export function parseJsonObject(value, name) {
  let parsed;
  try {
    parsed = JSON.parse(String(value));
  } catch {
    throw new Error(`${name} must be a valid JSON object.`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${name} must be a JSON object.`);
  }
  return parsed;
}

export function parseStrictBoolean(value, name) {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  throw new Error(`${name} must be true or false.`);
}

export function isLoopbackHostname(hostname) {
  const normalized = String(hostname || '').toLowerCase();
  return normalized === 'localhost'
    || normalized === '127.0.0.1'
    || normalized === '::1'
    || normalized === '[::1]';
}

export function normalizeBaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid XMemo base URL: ${value}`);
  }
  if (url.username || url.password) {
    throw new Error('XMemo base URL must not contain embedded credentials.');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHostname(url.hostname))) {
    throw new Error('XMemo base URL must use HTTPS. Plain HTTP is allowed only for localhost/loopback development.');
  }
  url.hash = '';
  url.search = '';
  return url.toString().replace(/\/$/, '');
}
