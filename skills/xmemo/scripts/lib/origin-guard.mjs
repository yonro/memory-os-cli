// Generated from src/shared/origin-guard.js by scripts/sync-skill-shared.mjs — do not edit directly.

export const DEFAULT_BASE_URL = 'https://xmemo.dev';
export const ALLOWED_EGRESS_ORIGIN = new URL(DEFAULT_BASE_URL).origin;
export const OPENCLAW_SENTINEL_REGEX = /^oc-sent-v2\.[A-Za-z0-9_-]+\.end$/;

export function isLoopbackHostname(hostname) {
  const normalized = String(hostname || '').toLowerCase();
  return normalized === 'localhost'
    || normalized === '127.0.0.1'
    || normalized === '::1'
    || normalized === '[::1]';
}

export function normalizeServiceBaseUrl(value, { ErrorCtor = Error, rejectQueryOrHash = false } = {}) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ErrorCtor(`Invalid XMemo base URL: ${value}`);
  }
  if (url.username || url.password) {
    throw new ErrorCtor('XMemo base URL must not contain embedded credentials.');
  }
  if (rejectQueryOrHash && (url.search || url.hash)) {
    throw new ErrorCtor('Service URL must not contain credentials, query parameters, or fragments.');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHostname(url.hostname))) {
    throw new ErrorCtor('XMemo base URL must use HTTPS. Plain HTTP is allowed only for localhost/loopback development.');
  }
  url.hash = '';
  url.search = '';
  return url.toString().replace(/\/$/, '');
}

export function isSurrogateToken(value) {
  return typeof value === 'string' && value.startsWith('hsurr:');
}

export function isOpenClawSentinel(value) {
  return typeof value === 'string' && OPENCLAW_SENTINEL_REGEX.test(value);
}

export function looksLikeOpenClawSentinel(value) {
  return typeof value === 'string' && value.trim().toLowerCase().startsWith('oc-sent-');
}

export function isNoProxyBypassingOrigin(noProxyValue, targetHostname = 'xmemo.dev') {
  if (!noProxyValue || typeof noProxyValue !== 'string') return false;
  const host = String(targetHostname || '').toLowerCase();
  const entries = noProxyValue.split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  for (const entry of entries) {
    if (entry === '*') return true;
    const withoutPort = entry.replace(/:\d+$/, '');
    const normalized = withoutPort.startsWith('.') ? withoutPort.slice(1) : withoutPort;
    if (!normalized) continue;
    if (host === normalized || host.endsWith(`.${normalized}`)) {
      return true;
    }
  }
  return false;
}

export function isProxyEnvActive(env = {}, targetHostname = 'xmemo.dev') {
  const proxy = env.HTTPS_PROXY || env.https_proxy;
  if (!proxy || typeof proxy !== 'string' || !proxy.trim()) return false;
  const nodeProxy = String(env.NODE_USE_ENV_PROXY ?? '').trim().toLowerCase();
  const isNodeProxyEnabled = nodeProxy === '1' || nodeProxy === 'true';
  if (!isNodeProxyEnabled) return false;
  const noProxy = env.NO_PROXY || env.no_proxy;
  if (isNoProxyBypassingOrigin(noProxy, targetHostname)) return false;
  return true;
}

export function sanitizeSensitiveValue(value) {
  if (typeof value !== 'string') return value;
  if (value.startsWith('hsurr:') || looksLikeOpenClawSentinel(value)) return '[REDACTED]';
  let sanitized = value;
  if (sanitized.includes('hsurr:')) {
    sanitized = sanitized.replace(/hsurr:[^\s"'>]+/g, '[REDACTED]');
  }
  if (/oc-sent-[A-Za-z0-9._!-]+/i.test(sanitized)) {
    sanitized = sanitized.replace(/oc-sent-[A-Za-z0-9._!-]+/gi, '[REDACTED]');
  }
  return sanitized;
}
