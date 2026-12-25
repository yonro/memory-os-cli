// Generated from src/shared/origin-guard.js by scripts/sync-skill-shared.mjs — do not edit directly.

export const DEFAULT_BASE_URL = 'https://xmemo.dev';
export const ALLOWED_EGRESS_ORIGIN = new URL(DEFAULT_BASE_URL).origin;
export const OPENCLAW_SENTINEL_REGEX = /^oc-sent-v2\.[A-Za-z0-9_-]+\.end$/;

export function isLoopbackHostname(hostname) {
  const normalized = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost'
    || normalized === '127.0.0.1'
    || normalized === '::1'
    || normalized === '::ffff:127.0.0.1'
    || normalized === '::ffff:7f00:1';
}

export function normalizeServiceBaseUrl(value, { ErrorCtor = Error, rejectQueryOrHash = false } = {}) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ErrorCtor(`Invalid XMemo base URL: ${redactUrlEcho(value)}`);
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
  return typeof value === 'string' && value.trim().toLowerCase().startsWith('hsurr:');
}

export function isOpenClawSentinel(value) {
  return typeof value === 'string' && OPENCLAW_SENTINEL_REGEX.test(value);
}

export function looksLikeOpenClawSentinel(value) {
  return typeof value === 'string' && value.trim().toLowerCase().startsWith('oc-sent-');
}

function stripHostPortAndBrackets(rawEntry) {
  const trimmed = rawEntry.trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx !== -1) {
      return trimmed.slice(1, closeIdx).replace(/\.$/, '');
    }
  }
  const firstColon = trimmed.indexOf(':');
  const lastColon = trimmed.lastIndexOf(':');
  if (firstColon !== -1 && firstColon === lastColon) {
    return trimmed.slice(0, firstColon).replace(/\.$/, '');
  }
  return trimmed.replace(/\.$/, '');
}

export function isNoProxyBypassingOrigin(noProxyValue, targetHostname = 'xmemo.dev') {
  if (!noProxyValue || typeof noProxyValue !== 'string') return false;
  const host = stripHostPortAndBrackets(String(targetHostname || ''));
  if (!host) return false;
  const entries = noProxyValue.split(/[,\s]+/).map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  for (const entry of entries) {
    if (entry === '*' || entry === '*.') return true;
    const withoutPort = stripHostPortAndBrackets(entry);
    const normalized = withoutPort.replace(/^\*?\./, '');
    if (!normalized) return true;
    if (host === normalized || host.endsWith(`.${normalized}`)) {
      return true;
    }
  }
  return false;
}

export function supportsNodeEnvProxy(nodeVersion = process.versions.node) {
  const [major, minor] = String(nodeVersion || '').split('.').map((n) => Number.parseInt(n, 10));
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return false;
  if (major === 22) return minor >= 21;
  if (major === 23) return false;
  return major >= 24;
}

export function isProxyEnvActive(env = {}, targetHostname = 'xmemo.dev') {
  const lowerProxy = typeof env.https_proxy === 'string' ? env.https_proxy.trim() : '';
  const upperProxy = typeof env.HTTPS_PROXY === 'string' ? env.HTTPS_PROXY.trim() : '';
  const proxy = lowerProxy || upperProxy;
  if (!proxy) return false;
  try {
    const parsedProxy = new URL(proxy);
    if (parsedProxy.protocol !== 'http:' && parsedProxy.protocol !== 'https:') return false;
  } catch {
    return false;
  }
  const nodeProxy = String(env.NODE_USE_ENV_PROXY ?? '').trim().toLowerCase();
  const isNodeProxyEnabled = nodeProxy === '1' || nodeProxy === 'true';
  if (!isNodeProxyEnabled) return false;
  if (isNoProxyBypassingOrigin(env.no_proxy, targetHostname) || isNoProxyBypassingOrigin(env.NO_PROXY, targetHostname)) {
    return false;
  }
  return true;
}

export function sanitizeSensitiveValue(value) {
  if (typeof value !== 'string') return value;
  if (isSurrogateToken(value) || looksLikeOpenClawSentinel(value)) return '[REDACTED]';
  let sanitized = value;
  if (/hsurr:/i.test(sanitized)) {
    sanitized = sanitized.replace(/hsurr:[^\s"'>]+/gi, '[REDACTED]');
  }
  if (/oc-sent-[A-Za-z0-9._!-]+/i.test(sanitized)) {
    sanitized = sanitized.replace(/oc-sent-[A-Za-z0-9._!-]+/gi, '[REDACTED]');
  }
  if (/\bmos_[A-Za-z0-9._-]{8,}/i.test(sanitized)) {
    sanitized = sanitized.replace(/\bmos_[A-Za-z0-9._-]{8,}/gi, '[REDACTED]');
  }
  if (/\bBearer\s+[^\s"'>]+/i.test(sanitized)) {
    sanitized = sanitized.replace(/\bBearer\s+[^\s"'>]+/gi, 'Bearer [REDACTED]');
  }
  // The scheme is length-bounded: an unbounded `[a-z0-9+.-]*` rescans a long
  // alphanumeric run from every start position (quadratic on hex/base64 blobs).
  sanitized = sanitized.replace(/([a-z][a-z0-9+.-]{0,31}:\/\/)([^/\s@]+)@/gi, '$1[REDACTED]@');
  return sanitized;
}

export function redactUrlEcho(value) {
  const str = sanitizeSensitiveValue(String(value ?? '')).replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(str) && str.length >= 24 && !/\s/.test(str)) {
    return '[REDACTED]';
  }
  return str.slice(0, 120);
}
