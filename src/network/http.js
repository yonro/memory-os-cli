import {
  CLI_VERSION,
  COMMAND_NAME
} from '../core/constants.js';
import { UsageError } from '../core/errors.js';
import { redactUrlEcho } from '../shared/origin-guard.js';

export async function verifyTokenWithMcp(baseUrl, token, timeoutMs, io) {
  const url = endpointUrl(baseUrl, '/mcp');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await io.fetch(url, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'user-agent': `XMemo-CLI/${CLI_VERSION} (+https://github.com/yonro/memory-os-cli)`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: COMMAND_NAME, version: CLI_VERSION }
        }
      }),
      redirect: 'error',
      signal: controller.signal
    });
    return {
      ok: response.ok,
      detail: response.ok ? `HTTP ${response.status}` : `HTTP ${response.status}`
    };
  } catch (error) {
    return {
      ok: false,
      detail: error.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : error.message
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchConnectionUsage(baseUrl, token, timeoutMs, io) {
  if (typeof io.fetch !== 'function') return null;
  const url = endpointUrl(baseUrl, '/v1/me/agents');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await io.fetch(url, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        'user-agent': `XMemo-CLI/${CLI_VERSION} (+https://github.com/yonro/memory-os-cli)`
      },
      redirect: 'error',
      signal: controller.signal
    });
    if (!response?.ok || typeof response.json !== 'function') return null;
    const payload = await response.json();
    const raw = payload?.connection_usage;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (!Number.isInteger(raw.used) || !Number.isInteger(raw.limit)) return null;
    return {
      used: raw.used,
      limit: raw.limit,
      atLimit: raw.at_limit === true,
      overLimit: raw.over_limit === true,
      breakdown: typeof raw.breakdown === 'string' ? raw.breakdown : 'unavailable',
      categories: raw.categories && typeof raw.categories === 'object' && !Array.isArray(raw.categories) ? raw.categories : null,
      refreshHeld: Number.isInteger(raw.refresh_held) ? raw.refresh_held : null,
      unlisted: Number.isInteger(raw.unlisted) ? raw.unlisted : null
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function probe(url, timeoutMs, io) {
  if (typeof io.fetch !== 'function') {
    return { url, ok: false, error: 'fetch unavailable in this Node runtime' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await io.fetch(url, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal
    });
    return { url, ok: response.ok, status: response.status };
  } catch (error) {
    return {
      url,
      ok: false,
      error: error.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : error.message
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchJson(url, timeoutMs, io) {
  if (typeof io.fetch !== 'function') {
    throw new UsageError('This Node runtime does not provide fetch; use Node.js 20 or newer.');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await io.fetch(url, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal
    });
    if (!response.ok) {
      throw new UsageError(`Discovery request failed with HTTP ${response.status}: ${url}`);
    }
    return await response.json();
  } catch (error) {
    if (error instanceof UsageError) {
      throw error;
    }
    const reason = error.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : error.message;
    throw new UsageError(`Discovery request failed: ${url} (${reason})`);
  } finally {
    clearTimeout(timeout);
  }
}

export async function postJson(url, payload, timeoutMs, io, options = {}) {
  if (typeof io.fetch !== 'function') {
    throw new UsageError('This Node runtime does not provide fetch; use Node.js 20 or newer.');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await io.fetch(url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json'
      },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: controller.signal
    });
    let responsePayload = null;
    try {
      responsePayload = await response.json();
    } catch {
      if (response.ok) {
        throw new UsageError(`Invalid JSON response from ${url}`);
      }
    }
    if (!response.ok) {
      const error = typeof responsePayload?.error === 'string'
        ? responsePayload.error
        : typeof responsePayload?.detail === 'string'
          ? responsePayload.detail
          : responsePayload?.detail && typeof responsePayload.detail === 'object'
            ? (responsePayload.detail.message ?? responsePayload.detail.code ?? JSON.stringify(responsePayload.detail))
            : `HTTP ${response.status}`;
      if (options.allowDevicePending) {
        if (error === 'authorization_pending' || error === 'slow_down') {
          return { ...responsePayload, error };
        }
        if (response.status < 500 && responsePayload && typeof responsePayload === 'object' && (
          responsePayload.error !== undefined
          || responsePayload.error_description !== undefined
          || responsePayload.detail !== undefined
          || responsePayload.code !== undefined
        )) {
          return { ...responsePayload, _httpStatus: response.status };
        }
      }
      throw new UsageError(`Request failed with HTTP ${response.status}: ${url} (${error})`);
    }
    return responsePayload;
  } catch (error) {
    if (error instanceof UsageError) {
      throw error;
    }
    const reason = error.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : error.message;
    throw new UsageError(`Request failed: ${url} (${reason})`);
  } finally {
    clearTimeout(timeout);
  }
}

// HTTP header values must be ByteStrings. Control characters are folded to a
// space and anything outside printable ASCII is percent-encoded as UTF-8, so a
// non-ASCII label (for example a CJK device name) no longer makes fetch()
// reject the whole request before it is sent.
export function sanitizeHeaderValue(value, maxLength = 256) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().toWellFormed();
  let out = '';
  for (const ch of cleaned) {
    const piece = /^[\x20-\x7e]$/.test(ch) ? ch : encodeURIComponent(ch);
    if (out.length + piece.length > maxLength) break;
    out += piece;
  }
  return out.trim();
}

export function normalizeBaseUrl(input) {
  try {
    const parsed = new URL(input);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new UsageError('URL must use http or https.');
    }
    parsed.hash = '';
    parsed.search = '';
    return parsed.toString().replace(/\/$/, '');
  } catch (error) {
    if (error instanceof UsageError) {
      throw error;
    }
    throw new UsageError(`Invalid URL: ${redactUrlEcho(input)}`);
  }
}

export function endpointUrl(baseUrl, pathname) {
  const url = new URL(baseUrl);
  const basePrefix = url.pathname.replace(/\/+$/, '');
  const cleanPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  url.pathname = basePrefix && !cleanPath.startsWith(`${basePrefix}/`) && cleanPath !== basePrefix
    ? `${basePrefix}${cleanPath}`
    : cleanPath;
  url.hash = '';
  url.search = '';
  return url.toString();
}

