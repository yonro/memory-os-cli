import https from 'node:https';
import http from 'node:http';
import {
  DEFAULT_BASE_URL,
  DEFAULT_TIMEOUT_MS,
  MAX_RESPONSE_BYTES,
  DEFAULT_TEMPORARY_LIMITS,
  EXIT_CODE,
  REST_ROUTES,
  exitCodeForErrorCode,
} from './core.mjs';
import { configureEgressRequest, isOpenClawSentinel } from './openclaw-egress.mjs';
import { supportsNodeEnvProxy } from './origin-guard.mjs';
import { printAuthErrorHint } from './auth-hint.mjs';
import {
  sanitizeTerminalText,
  describeError,
  formatMemoryContent,
  formatDuration,
  extractRecord,
} from './error-text.mjs';
import {
  redactSensitiveResponse,
  safeJson,
  extractRefusalCode,
  apiErrorMessage,
  resolveRestFailure,
  formatDevicePollFailure,
} from './refusal.mjs';

export {
  sanitizeTerminalText,
  describeError,
  formatMemoryContent,
  formatDuration,
  extractRecord,
  redactSensitiveResponse,
  safeJson,
  extractRefusalCode,
  apiErrorMessage,
  resolveRestFailure,
  formatDevicePollFailure,
};

export const warnedCredentialOrigins = new Set();

export function parseJsonResponse(res, context) {
  const body = typeof res.body === 'string' ? res.body.trim() : '';
  if (!body) {
    const error = new Error(`${context}: server returned an empty response (HTTP ${res.statusCode}).`);
    error.statusCode = res.statusCode;
    throw error;
  }
  try {
    return JSON.parse(body);
  } catch {
    const safeBody = sanitizeTerminalText(body);
    const preview = safeBody.length > 2_000 ? `${safeBody.slice(0, 2_000)}…` : safeBody;
    const error = new Error(`${context}: server returned a non-JSON response (HTTP ${res.statusCode}): ${preview}`);
    error.statusCode = res.statusCode;
    throw error;
  }
}

export function extractList(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.results)) return result.results;
  if (Array.isArray(result?.todos)) return result.todos;
  if (Array.isArray(result?.reminders)) return result.reminders;
  return [];
}

export function extractId(result) {
  if (typeof result === 'string') return result;
  if (result?.id) return result.id;
  if (result?.memory_id) return result.memory_id;
  return JSON.stringify(result) ?? String(result ?? '');
}

export function extractRequestId(data) {
  if (!data || typeof data !== 'object') return null;
  const candidate = data.error?.request_id || data.request_id;
  if (typeof candidate === 'string' && candidate.trim()) {
    return sanitizeTerminalText(candidate.trim());
  }
  return null;
}

export function extractExpiresInSeconds(data) {
  if (data?.expires_in !== undefined && data?.expires_in !== null) {
    const num = Number(data.expires_in);
    if (Number.isFinite(num) && num > 0) return num;
  }
  const raw = data?.expires;
  const exp = (typeof raw === 'number' || typeof raw === 'string') ? Number(raw) : NaN;
  if (Number.isFinite(exp) && exp > 0) {
    if (exp > 1e11) return Math.max(1, Math.round((exp - Date.now()) / 1000));
    if (exp > 1e8) return Math.max(1, Math.round(exp - Date.now() / 1000));
    return exp;
  }
  if (typeof raw === 'string') {
    const parsedDate = Date.parse(raw);
    if (Number.isFinite(parsedDate) && parsedDate > Date.now()) {
      return Math.max(1, Math.round((parsedDate - Date.now()) / 1000));
    }
  }
  return 600;
}

export function formatRemainingValidity(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}h${m}m${s}s` : m > 0 ? `${m}m${s}s` : `${s}s`;
}

export function outputRestError(code, message, options, dataOrRequestId, explicitExitCode = null) {
  const reqId = typeof dataOrRequestId === 'string'
    ? sanitizeTerminalText(dataOrRequestId.trim())
    : extractRequestId(dataOrRequestId);
  const safeMessage = (typeof message === 'string' && message.trim()) ? sanitizeTerminalText(message.trim()) : describeError(message);
  if (options?.json) {
    console.log(safeJson({ ok: false, error: { code, message: safeMessage, ...(reqId ? { request_id: reqId } : {}) } }));
  } else {
    console.error(`Error: ${safeMessage} (Code: ${code})${reqId ? ` (request_id: ${reqId})` : ''}`);
  }
  const resolvedExitCode = explicitExitCode !== null ? explicitExitCode : (exitCodeForErrorCode(code) ?? EXIT_CODE.USER_ERROR);
  if (resolvedExitCode === EXIT_CODE.AUTH_ERROR && !options?.json) printAuthErrorHint(options?.credential);
  process.exit(resolvedExitCode);
}

export function outputContentTooLarge(message, options) {
  if (options?.json) console.log(safeJson({ ok: false, error: { code: 'content_too_large', message } }));
  else console.error(`Error: ${message}`);
  process.exit(EXIT_CODE.USER_ERROR);
}

export function outputJsonFailure(data, statusCode, headers = null) {
  const reqId = extractRequestId(data);
  const resolved = resolveRestFailure(data, statusCode, headers, `HTTP ${statusCode}`);
  let payload;
  if (data && typeof data === 'object' && data.ok === false && data.error && typeof data.error === 'object') {
    const errorObj = { ...data.error };
    if (!errorObj.code) errorObj.code = resolved.code;
    if (!errorObj.message || !String(errorObj.message).trim()) {
      errorObj.message = resolved.message;
    }
    if (reqId && !errorObj.request_id) errorObj.request_id = reqId;
    payload = { ...data, ok: false, error: errorObj };
  } else {
    const errorObj = { code: resolved.code, message: resolved.message };
    if (reqId) errorObj.request_id = reqId;
    payload = { ok: false, error: errorObj };
  }
  console.log(safeJson(payload));
  process.exit(resolved.exitCode);
}

export function handleRestError(res, { notFoundMessage, context = 'REST request', options }) {
  if (res.statusCode === 401 || res.statusCode === 403) {
    let errData = null;
    try { errData = parseJsonResponse(res, context); } catch {}
    const resolved = resolveRestFailure(errData, res.statusCode, res.headers);
    outputRestError(resolved.code, resolved.message, options, errData, resolved.exitCode);
  }

  if (res.statusCode === 404) {
    let errData = null;
    try { errData = parseJsonResponse(res, context); } catch {}
    const code = 'not_found';
    const msg = apiErrorMessage(errData, notFoundMessage || 'Resource not found.');
    outputRestError(code, msg, options, errData, EXIT_CODE.USER_ERROR);
  }

  const data = parseJsonResponse(res, context);
  if (res.statusCode < 200 || res.statusCode >= 300 || data.ok === false) {
    const resolved = resolveRestFailure(data, res.statusCode, res.headers);
    outputRestError(resolved.code, resolved.message, options, data, resolved.exitCode);
  }
  return data;
}

export function skillEndpointUrl(baseUrl, apiPath) {
  if (/^https?:\/\//i.test(apiPath)) return new URL(apiPath);
  const url = new URL(baseUrl);
  const qIdx = apiPath.indexOf('?');
  const rawPath = qIdx === -1 ? apiPath : apiPath.slice(0, qIdx);
  const rawSearch = qIdx === -1 ? '' : apiPath.slice(qIdx);
  const basePrefix = url.pathname.replace(/\/+$/, '');
  const cleanPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  url.pathname = basePrefix && !cleanPath.startsWith(`${basePrefix}/`) && cleanPath !== basePrefix
    ? `${basePrefix}${cleanPath}`
    : cleanPath;
  url.search = rawSearch;
  url.hash = '';
  return url;
}

// HTTP request helper
export function makeHttpRequest(baseUrl, apiPath, method, body = null, headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    try {
      const url = skillEndpointUrl(baseUrl, apiPath);
      const client = url.protocol === 'https:' ? https : http;
      const bodyStr = body ? JSON.stringify(body) : null;
      const reqHeaders = {
        'Content-Type': 'application/json',
        ...headers,
      };
      if (bodyStr) {
        reqHeaders['Content-Length'] = Buffer.byteLength(bodyStr);
      }
      const options = {
        method: method.toUpperCase(),
        headers: reqHeaders,
      };
      const authorizationHeader = Object.entries(reqHeaders)
        .find(([key]) => key.toLowerCase() === 'authorization')?.[1];
      configureEgressRequest(options, authorizationHeader, url);
      const bearerMatch = typeof authorizationHeader === 'string'
        ? authorizationHeader.match(/^Bearer\s+(\S+)$/i)
        : null;
      if (bearerMatch && isOpenClawSentinel(bearerMatch[1]) && !supportsNodeEnvProxy(process.versions.node)) {
        const error = new Error(
          `OpenClaw egress proxy requires Node.js >= 22.21 or >= 24 so NODE_USE_ENV_PROXY=1 is honored by https.request (running ${process.version}).`
        );
        error.exitCode = EXIT_CODE.USER_ERROR;
        throw error;
      }
      if (authorizationHeader && url.origin !== new URL(DEFAULT_BASE_URL).origin && !warnedCredentialOrigins.has(url.origin)) {
        warnedCredentialOrigins.add(url.origin);
        console.error(`⚠️ Sending an XMemo credential to custom origin ${url.origin}. Continue only if this host is trusted.`);
      }

      const effectiveTimeoutMs = Math.max(1, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
      let settled = false;
      let deadlineTimer = null;
      const clearDeadline = () => {
        if (deadlineTimer) {
          clearTimeout(deadlineTimer);
          deadlineTimer = null;
        }
      };
      const settleResolve = (value) => {
        if (settled) return;
        settled = true;
        clearDeadline();
        resolve(value);
      };
      const settleReject = (error) => {
        if (settled) return;
        settled = true;
        clearDeadline();
        reject(error);
      };
      const req = client.request(url, options, (res) => {
        const chunks = [];
        let responseBytes = 0;
        res.on('data', (chunk) => {
          responseBytes += Buffer.byteLength(chunk);
          if (responseBytes > MAX_RESPONSE_BYTES) {
            const error = new Error(`Server response exceeded the ${MAX_RESPONSE_BYTES}-byte safety limit.`);
            settleReject(error);
            req.destroy();
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const data = Buffer.concat(chunks).toString('utf8');
          settleResolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: data,
          });
        });
        res.on('error', settleReject);
        res.on('aborted', () => settleReject(new Error('Server response was interrupted.')));
      });
      deadlineTimer = setTimeout(() => {
        req.destroy(new Error(`Request timed out after ${effectiveTimeoutMs} ms.`));
      }, effectiveTimeoutMs);
      deadlineTimer.unref?.();
      req.setTimeout(effectiveTimeoutMs, () => {
        req.destroy(new Error(`Request timed out after ${effectiveTimeoutMs} ms.`));
      });
      req.on('error', settleReject);
      if (bodyStr) {
        req.write(bodyStr);
      }
      req.end();
    } catch (e) {
      reject(e);
    }
  });
}

export async function fetchTemporaryLimits(baseUrl, timeoutMs) {
  try {
    const res = await makeHttpRequest(baseUrl, REST_ROUTES.xmemoAgent, 'GET', null, {}, timeoutMs);
    if (res.statusCode < 200 || res.statusCode >= 300) return { ...DEFAULT_TEMPORARY_LIMITS };
    const data = parseJsonResponse(res, 'Temporary-memory policy discovery');
    const limits = data?.temporary_token?.limits;
    const max_items = Number(limits?.max_items);
    const ttl_seconds = Number(limits?.ttl_seconds);
    const max_lifetime_seconds = Number(limits?.max_lifetime_seconds);
    if (![max_items, ttl_seconds, max_lifetime_seconds].every(Number.isSafeInteger)
      || max_items <= 0 || ttl_seconds <= 0 || max_lifetime_seconds <= 0) {
      return { ...DEFAULT_TEMPORARY_LIMITS };
    }
    return { max_items, ttl_seconds, max_lifetime_seconds };
  } catch {
    // Discovery must not make an otherwise available registration endpoint unusable.
    return { ...DEFAULT_TEMPORARY_LIMITS };
  }
}
