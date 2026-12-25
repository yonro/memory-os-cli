import {
  EXIT_CODE,
  exitCodeForHttpStatus,
  exitCodeForErrorCode,
} from './core.mjs';
import {
  CONSOLE_ACCOUNT_URL,
  KNOWN_REFUSAL_CODES,
  commercialRefusalDefaultMessage,
  isCommercialPlanRefusal,
  isCommercialCapacityRefusal,
  isCommercialQuotaRefusal,
  isTransientCommercialRefusal,
} from './refusal-codes.mjs';
import { sanitizeSensitiveValue } from './openclaw-egress.mjs';
import { sanitizeTerminalText } from './error-text.mjs';

export function redactSensitiveResponse(value) {
  if (value === null || typeof value !== 'object') {
    return sanitizeSensitiveValue(value);
  }
  if (Array.isArray(value)) return value.map(redactSensitiveResponse);
  const sensitiveKeys = new Set([
    'access_token', 'refresh_token', 'id_token', 'temporary_token', 'formal_token',
    'confirmation_token', 'pending_confirmation_token', 'device_code', 'token',
    'authorization', 'api_key', 'apikey', 'cookie', 'set-cookie',
  ]);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    sensitiveKeys.has(key.toLowerCase()) ? '[REDACTED]' : redactSensitiveResponse(item),
  ]));
}

export function safeJson(value) {
  return JSON.stringify(redactSensitiveResponse(value));
}

function extractDetailObject(data) {
  if (!data || typeof data !== 'object') return null;
  if (data.detail && typeof data.detail === 'object' && !Array.isArray(data.detail)) {
    return data.detail;
  }
  return null;
}

export function extractRefusalCode(data) {
  if (!data || typeof data !== 'object') return null;
  const detailObj = extractDetailObject(data);
  const candidates = [
    data.error?.code,
    detailObj?.code,
    typeof data.code === 'string' ? data.code : null,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return sanitizeTerminalText(candidate.trim());
    }
  }
  if (typeof data.detail === 'string') {
    const trimmed = data.detail.trim();
    if (KNOWN_REFUSAL_CODES.has(trimmed.toLowerCase())) {
      return sanitizeTerminalText(trimmed);
    }
  }
  return null;
}

function extractRetryAfterSeconds(data, headers = null) {
  const detailObj = extractDetailObject(data);
  const raw = detailObj?.retry_after_seconds
    ?? data?.retry_after_seconds
    ?? data?.error?.retry_after_seconds
    ?? headers?.['retry-after']
    ?? headers?.['Retry-After'];
  if (raw === undefined || raw === null || raw === '') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.ceil(parsed) : null;
}

function extractRetryableFlag(data) {
  const detailObj = extractDetailObject(data);
  for (const flag of [detailObj?.retryable, data?.retryable, data?.error?.retryable]) {
    if (typeof flag === 'boolean') return flag;
  }
  return null;
}

function extractRefusalReason(data) {
  const detailObj = extractDetailObject(data);
  const raw = detailObj?.reason ?? data?.reason ?? data?.error?.reason;
  return typeof raw === 'string' && raw.trim() ? raw.trim().toLowerCase() : null;
}

function appendGuidanceOnce(baseMessage, guidance) {
  if (!guidance) return baseMessage;
  if (!baseMessage) return guidance;
  if (baseMessage.includes(CONSOLE_ACCOUNT_URL) && guidance.includes(CONSOLE_ACCOUNT_URL)) {
    return baseMessage;
  }
  if (/retry after\s+\d+s/i.test(baseMessage) && /retry after\s+\d+s/i.test(guidance)) {
    return baseMessage;
  }
  return `${baseMessage.replace(/\.*$/, '')}. ${guidance}`;
}

export function apiErrorMessage(data, fallback = 'Operation failed') {
  const detailObj = extractDetailObject(data);
  const refusalCode = extractRefusalCode(data);
  const mappedRefusalMsg = commercialRefusalDefaultMessage(refusalCode);
  const rawCandidate = data?.error?.message
    || data?.error_description
    || detailObj?.message
    || detailObj?.error_description
    || (typeof data?.message === 'string' ? data.message : null)
    || (typeof data?.detail === 'string' ? data.detail : null)
    || (typeof data?.error === 'string' ? data.error : null);

  if (typeof rawCandidate === 'string' && rawCandidate.trim()) {
    const clean = sanitizeTerminalText(rawCandidate.trim());
    if (refusalCode && clean.toLowerCase() === refusalCode.toLowerCase() && mappedRefusalMsg) {
      return mappedRefusalMsg;
    }
    if (mappedRefusalMsg && mappedRefusalMsg.includes(CONSOLE_ACCOUNT_URL) && !clean.includes(CONSOLE_ACCOUNT_URL)) {
      return appendGuidanceOnce(clean, `Manage your plan or connections at ${CONSOLE_ACCOUNT_URL}.`);
    }
    return clean;
  }
  if (mappedRefusalMsg) return mappedRefusalMsg;
  if (detailObj) {
    const reason = extractRefusalReason(data);
    if (reason === 'quota_exhausted' || reason === 'capacity_exceeded') {
      return `Plan or connection capacity limit reached. Disconnect unused agent connections or upgrade your plan at ${CONSOLE_ACCOUNT_URL}.`;
    }
    if (refusalCode) {
      return `Request refused (${refusalCode}). Review account status at ${CONSOLE_ACCOUNT_URL}.`;
    }
  }
  const fallbackCandidate = data?.detail ?? data?.error;
  if (fallbackCandidate !== undefined && fallbackCandidate !== null && String(fallbackCandidate).trim()) {
    return safeJson(fallbackCandidate);
  }
  return fallback;
}

export function resolveRestFailure(data, statusCode, headers = null, fallbackMessage = null) {
  const status = Number(statusCode) || 0;
  const refusalCode = extractRefusalCode(data);
  const reason = extractRefusalReason(data);
  const retryable = extractRetryableFlag(data);
  const retryAfterSeconds = extractRetryAfterSeconds(data, headers);

  if (status === 401) {
    const code = refusalCode || 'unauthorized';
    const message = apiErrorMessage(data, fallbackMessage || 'Authentication required or token invalid.');
    return { code, message, exitCode: EXIT_CODE.AUTH_ERROR, isAuthError: true };
  }

  if (status === 403) {
    if (isCommercialPlanRefusal(refusalCode, reason)) {
      const code = refusalCode || 'plan_entitlement_denied';
      let message = apiErrorMessage(
        data,
        commercialRefusalDefaultMessage(code) || `Operation not permitted on the current plan. Review plan and BYODB settings at ${CONSOLE_ACCOUNT_URL}.`
      );
      if (!message.includes(CONSOLE_ACCOUNT_URL) && retryable !== true) {
        message = appendGuidanceOnce(message, `Review plan and BYODB settings at ${CONSOLE_ACCOUNT_URL}.`);
      }
      if (retryable === true && retryAfterSeconds !== null) {
        message = appendGuidanceOnce(message, `Retry after ${retryAfterSeconds}s.`);
      }
      const exitCode = retryable === true ? EXIT_CODE.SERVER_ERROR : EXIT_CODE.USER_ERROR;
      return { code, message, exitCode, isAuthError: false };
    }
    const code = refusalCode || 'forbidden';
    const defaultMsg = fallbackMessage || 'Access denied. Re-authorization is required to explicitly grant the required scope.';
    let message = apiErrorMessage(data, defaultMsg);
    if (!/re-?authorization/i.test(message)) {
      message = `${message.replace(/\.*$/, '')}. Re-authorization is required to explicitly grant the required scope.`;
    }
    return { code, message, exitCode: EXIT_CODE.AUTH_ERROR, isAuthError: true };
  }

  if (status === 409) {
    const code = refusalCode || 'HTTP 409';
    let message = apiErrorMessage(data, fallbackMessage || `HTTP ${status}`);
    if (isTransientCommercialRefusal(code) || retryable === true) {
      const retryHint = retryAfterSeconds !== null ? `Retry after ${retryAfterSeconds}s.` : 'Retry shortly.';
      if (!/retry/i.test(message)) {
        message = appendGuidanceOnce(message, retryHint);
      } else if (retryAfterSeconds !== null && !/retry after/i.test(message)) {
        message = appendGuidanceOnce(message, `Retry after ${retryAfterSeconds}s.`);
      }
      return { code, message, exitCode: EXIT_CODE.SERVER_ERROR, isAuthError: false };
    }
    if (isCommercialCapacityRefusal(code, reason) || isCommercialQuotaRefusal(code, reason)) {
      message = appendGuidanceOnce(
        message,
        `Disconnect unused agent connections or upgrade your plan at ${CONSOLE_ACCOUNT_URL}.`
      );
      return { code, message, exitCode: EXIT_CODE.USER_ERROR, isAuthError: false };
    }
    const exitCode = exitCodeForErrorCode(code) ?? exitCodeForHttpStatus(status);
    return { code, message, exitCode, isAuthError: exitCode === EXIT_CODE.AUTH_ERROR };
  }

  if (status === 429) {
    const code = refusalCode || 'HTTP 429';
    const normCode = code.toLowerCase();
    let message = apiErrorMessage(data, fallbackMessage || `HTTP ${status}`);
    const isLegacyUser429 = ['rate_limited', 'rate_limit_exceeded', 'quota_exceeded'].includes(normCode) && retryable !== true;
    if (isCommercialQuotaRefusal(code, reason) || (retryable === false && !isLegacyUser429)) {
      message = appendGuidanceOnce(message, `Review usage or upgrade your plan at ${CONSOLE_ACCOUNT_URL}.`);
      return { code, message, exitCode: EXIT_CODE.USER_ERROR, isAuthError: false };
    }
    if (isTransientCommercialRefusal(code) || retryable === true || (retryAfterSeconds !== null && !isLegacyUser429)) {
      const retryHint = retryAfterSeconds !== null ? `Retry after ${retryAfterSeconds}s.` : 'Retry shortly with backoff.';
      message = appendGuidanceOnce(message, retryHint);
      return { code, message, exitCode: EXIT_CODE.SERVER_ERROR, isAuthError: false };
    }
    const exitCode = exitCodeForErrorCode(code) ?? exitCodeForHttpStatus(status);
    return { code, message, exitCode, isAuthError: false };
  }

  const code = refusalCode || (status === 400 ? 'invalid_request' : `HTTP ${status}`);
  const message = apiErrorMessage(data, fallbackMessage || `HTTP ${status}`);
  // A refusal envelope on a 2xx transport is still a failure: never let the
  // HTTP status turn an unrecognised error code into exit 0.
  const httpExitCode = exitCodeForHttpStatus(status);
  const exitCode = exitCodeForErrorCode(refusalCode)
    ?? (httpExitCode === EXIT_CODE.SUCCESS ? EXIT_CODE.USER_ERROR : httpExitCode);
  return { code, message, exitCode, isAuthError: exitCode === EXIT_CODE.AUTH_ERROR };
}

export function formatDevicePollFailure(pollData, pollRes) {
  const refusalCode = extractRefusalCode(pollData);
  if (pollData?.error && pollData.error !== 'authorization_pending' && pollData.error !== 'slow_down') {
    const rawError = sanitizeTerminalText(String(pollData.error).trim());
    const rawDesc = typeof pollData.error_description === 'string' && pollData.error_description.trim()
      ? sanitizeTerminalText(pollData.error_description.trim())
      : rawError;
    const capacityRelated = rawError.toLowerCase() === 'inventory_capacity_exceeded'
      || isCommercialCapacityRefusal(refusalCode || rawError, pollData?.reason)
      || /connection.*(limit|slot|capacity)|capacity[_\s-]*exceeded|max(?:imum)?\s+agent/i.test(rawDesc);
    if (capacityRelated) {
      const msg = rawDesc.includes(CONSOLE_ACCOUNT_URL)
        ? rawDesc
        : `${rawDesc.replace(/\.*$/, '')}. Disconnect unused agent connections or upgrade your plan at ${CONSOLE_ACCOUNT_URL}.`;
      return { message: msg, exitCode: EXIT_CODE.USER_ERROR };
    }
    const exitCode = pollRes?.statusCode === 409 || pollRes?.statusCode === 403
      ? resolveRestFailure(pollData, pollRes.statusCode, pollRes.headers).exitCode
      : EXIT_CODE.AUTH_ERROR;
    return { message: rawDesc, exitCode };
  }

  if ((pollRes && (pollRes.statusCode < 200 || pollRes.statusCode >= 300)) || refusalCode || pollData?.detail) {
    const resolved = resolveRestFailure(pollData, pollRes?.statusCode || 400, pollRes?.headers);
    return { message: resolved.message, exitCode: resolved.exitCode };
  }
  return null;
}
