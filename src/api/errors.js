import { DEFAULT_DEVICE_LOGIN_SCOPES } from '../network/auth.js';
import {
  SCHEMA_PREREQUISITE_CODES,
  COMMERCIAL_PLAN_ENTITLEMENT_CODES,
  COMMERCIAL_CAPACITY_CODES,
  COMMERCIAL_QUOTA_CODES,
  COMMERCIAL_TRANSIENT_409_CODES,
  COMMERCIAL_TRANSIENT_RATE_CODES,
  AUTH_BOUNDARY_CODES,
  commercialRefusalDefaultMessage
} from '../shared/refusal-codes.js';

export const EXIT_CODES = Object.freeze({
  SUCCESS: 0,
  INTERNAL: 1,
  INPUT: 2,
  UNAUTHENTICATED: 3,
  FORBIDDEN: 4,
  NOT_FOUND: 5,
  CONFLICT: 6,
  SERVICE: 7,
  REMOTE_FAILURE: 8,
  CONFIRMATION_REQUIRED: 10,
  UNKNOWN_OUTCOME: 11,
  PARTIAL: 12,
  LOCAL_TIMEOUT: 124,
  INTERRUPTED: 130
});

export class ServiceClientError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ServiceClientError';
    this.code = details.code ?? 'SERVICE_ERROR';
    this.httpStatus = details.httpStatus ?? null;
    this.serviceCode = details.serviceCode ?? null;
    this.requestId = details.requestId ?? null;
    this.retryable = details.retryable === true;
    this.outcome = details.outcome ?? 'known-failure';
    this.nextAction = details.nextAction ?? null;
    this.cause = details.cause;
    this.data = details.data;
  }
}

export class UnknownOutcomeError extends ServiceClientError {
  constructor(message, details = {}) {
    super(message, {
      ...details,
      code: details.code ?? 'REQUEST_OUTCOME_UNKNOWN',
      outcome: 'unknown',
      retryable: false,
      nextAction: details.nextAction ?? 'Verify service resource status before deciding whether to continue.'
    });
    this.name = 'UnknownOutcomeError';
  }
}

export class ContractRequiredError extends ServiceClientError {
  constructor(message, details = {}) {
    super(message, {
      ...details,
      code: 'SERVER_CONTRACT_REQUIRED',
      outcome: 'not-sent',
      retryable: false,
      nextAction: details.contractNextAction ?? 'Upgrade server contract and retry; CLI will not fall back to legacy write endpoints.'
    });
    this.name = 'ContractRequiredError';
  }
}

export class PartialCompletionError extends ServiceClientError {
  constructor(message, details = {}) {
    super(message, {
      ...details,
      code: details.code ?? 'PARTIAL_COMPLETION',
      outcome: 'partial',
      retryable: false,
      nextAction: details.nextAction ?? 'Use the returned resource ID to verify or proceed with next steps.'
    });
    this.name = 'PartialCompletionError';
  }
}

export class InterruptedError extends ServiceClientError {
  constructor(message = 'Local operation interrupted.', details = {}) {
    super(message, {
      ...details,
      code: 'INTERRUPTED',
      outcome: 'known-failure',
      retryable: false,
      nextAction: details.nextAction ?? null
    });
    this.name = 'InterruptedError';
  }
}

export class ConfirmationRequiredError extends ServiceClientError {
  constructor(message, details = {}) {
    super(message, {
      ...details,
      code: 'CONFIRMATION_REQUIRED',
      outcome: 'not-sent',
      retryable: false,
      nextAction: details.nextAction ?? 'Review the operation and rerun with --yes in non-interactive mode.'
    });
    this.name = 'ConfirmationRequiredError';
  }
}

export class PrerequisiteRequiredError extends ServiceClientError {
  constructor(message, details = {}) {
    super(message, {
      ...details,
      code: details.code ?? 'PREREQUISITE_REQUIRED',
      outcome: 'not-sent',
      retryable: false,
      nextAction: details.nextAction ?? null
    });
    this.name = 'PrerequisiteRequiredError';
  }
}

const CAPACITY_CONFLICT_CODES = COMMERCIAL_CAPACITY_CODES;
const TRANSIENT_INVENTORY_CODES = COMMERCIAL_TRANSIENT_409_CODES;
const COMMERCIAL_ENTITLEMENT_403_CODES = COMMERCIAL_PLAN_ENTITLEMENT_CODES;
const QUOTA_429_CODES = COMMERCIAL_QUOTA_CODES;

export function formatErrorDetail(detail) {
  if (detail === undefined || detail === null) return '';
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    const formatted = detail.map((d) => {
      if (typeof d === 'string') return d;
      if (typeof d === 'object' && d !== null) {
        let loc = '';
        if (Array.isArray(d.loc)) {
          const filtered = d.loc.filter((part) => part !== 'body' || d.loc.length === 1);
          loc = filtered.join('.') || 'body';
        } else if (d.loc) {
          loc = String(d.loc);
        }
        const msg = d.msg ?? d.message ?? JSON.stringify(d);
        return loc ? `${loc}: ${msg}` : msg;
      }
      return String(d);
    });
    return formatted.filter(Boolean).join('; ');
  }
  if (typeof detail === 'object') {
    if (detail.message ?? detail.msg ?? detail.error) {
      return detail.message ?? detail.msg ?? detail.error;
    }
    if (typeof detail.code === 'string' && typeof detail.reason === 'string') {
      return `${detail.code} (${detail.reason})`;
    }
    if (typeof detail.code === 'string') {
      return detail.code;
    }
    return JSON.stringify(detail);
  }
  return String(detail);
}

export function classifyHttpFailure(status, payload, headers = null) {
  const serviceError = payload?.error;
  const detail = payload?.detail;
  const detailObj = typeof detail === 'object' && detail !== null && !Array.isArray(detail) ? detail : null;
  const headerErrorCode = typeof headers?.get === 'function' ? headers.get('x-error-code') : null;
  const headerRequestId = typeof headers?.get === 'function' ? headers.get('x-request-id') : null;
  const serviceErrObj = typeof serviceError === 'object' && serviceError !== null && !Array.isArray(serviceError) ? serviceError : null;
  const rawServiceCode = serviceErrObj?.code
    ?? serviceErrObj?.error_code
    ?? detailObj?.code
    ?? detailObj?.error_code
    ?? (typeof payload?.code === 'string' ? payload.code : null)
    ?? (typeof headerErrorCode === 'string' && headerErrorCode.trim() ? headerErrorCode.trim() : null);
  const serviceCode = typeof rawServiceCode === 'string' ? rawServiceCode.trim() : rawServiceCode;
  const serviceCodeLower = typeof serviceCode === 'string' ? serviceCode.toLowerCase() : null;
  const requestId = [payload?.request_id, serviceErrObj?.request_id, detailObj?.request_id, headerRequestId]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .find(Boolean) ?? null;
  const denialReason = typeof detailObj?.reason === 'string'
    ? detailObj.reason
    : typeof payload?.reason === 'string' ? payload.reason : null;
  const detailRetryable = typeof detailObj?.retryable === 'boolean'
    ? detailObj.retryable
    : typeof payload?.retryable === 'boolean' ? payload.retryable : undefined;
  const rawMessage = typeof serviceError === 'string'
    ? serviceError
    : serviceError?.message
      ?? (detail !== undefined && detail !== null ? formatErrorDetail(detail) : null)
      ?? payload?.message
      ?? payload?.title
      ?? `HTTP ${status}`;
  const message = typeof rawMessage === 'string' && rawMessage.trim() ? rawMessage : `HTTP ${status}`;
  const scopeText = `${serviceCode ?? ''} ${message}`.toLowerCase();
  const code = status === 401 ? 'AUTH_REQUIRED'
    : (status === 403 || status === 428) ? 'PERMISSION_DENIED'
      : (status === 404 || status === 410) ? 'NOT_FOUND'
        : (status === 409 || status === 412) ? 'CONFLICT'
          : status === 422 ? 'VALIDATION_ERROR'
            : status === 429 ? 'RATE_LIMITED'
              : status >= 500 ? 'SERVICE_UNAVAILABLE'
                : 'SERVICE_ERROR';

  let retryable = status === 408 || status === 425 || status === 429 || status >= 500;
  let nextAction = 'Correct the request and retry.';

  if (status === 401) {
    retryable = false;
    nextAction = 'Log in or re-authenticate and retry.';
  } else if (status === 403 || status === 428) {
    retryable = false;
    if (AUTH_BOUNDARY_CODES.has(serviceCodeLower)) {
      nextAction = commercialRefusalDefaultMessage(serviceCodeLower) ?? 'Check token audience, workspace binding, and account permissions.';
    } else if (/knowledge.*scope|scope.*knowledge|knowledge_scope_required/.test(scopeText)) {
      nextAction = `xmemo account login --scopes ${DEFAULT_DEVICE_LOGIN_SCOPES.join(',')}`;
    } else if (/restore.*scope|scope.*restore|memory:restore|restore_scope_required/.test(scopeText)) {
      nextAction = `xmemo account login --scopes ${DEFAULT_DEVICE_LOGIN_SCOPES.join(',')}`;
    } else if (/delete.*scope|scope.*delete|memory:delete/.test(scopeText)) {
      nextAction = 'xmemo account login --scopes memory:read,memory:write,memory:delete,memory:restore';
    } else if (/document|memory.*scope|scope.*memory/.test(scopeText)) {
      nextAction = 'xmemo account login --scopes knowledge:write,memory:write';
    } else if (serviceCodeLower === 'byodb_plan_required_for_write' || serviceCodeLower === 'byodb_managed_service_stopped') {
      nextAction = 'Check your BYODB plan status and workspace entitlement in the XMemo Console (/me), or upgrade your plan to re-enable writes.';
    } else if (SCHEMA_PREREQUISITE_CODES.has(serviceCodeLower)) {
      nextAction = 'Apply pending BYODB schema migrations before retrying this operation.';
    } else if (COMMERCIAL_ENTITLEMENT_403_CODES.has(serviceCodeLower)) {
      nextAction = serviceCodeLower?.startsWith('dream_')
        ? (commercialRefusalDefaultMessage(serviceCodeLower) ?? 'This feature or subject is not enabled for your current plan. Check your plan and workspace entitlements in the XMemo Console (/me).')
        : 'This feature or subject is not enabled for your current plan. Check your plan and workspace entitlements in the XMemo Console (/me).';
    } else {
      nextAction = 'Check authorized scopes, account roles, and team workspace.';
    }
  } else if (status === 404 || status === 410) {
    retryable = false;
    nextAction = (status === 410 || serviceCodeLower === 'endpoint_retired')
      ? 'This service endpoint has been retired. Update @xmemo/client to the latest version.'
      : 'Check resource ID and service contract.';
  } else if (status === 409 || status === 412) {
    if (status === 412 || serviceCodeLower === 'version_conflict' || serviceCodeLower === 'precondition_failed') {
      retryable = false;
      nextAction = 'Concurrent edit detected (ETag / expected_version mismatch). Reload the latest version before resubmitting.';
    } else if (SCHEMA_PREREQUISITE_CODES.has(serviceCodeLower)) {
      retryable = false;
      nextAction = 'Apply pending BYODB schema migrations before retrying this operation.';
    } else if (CAPACITY_CONFLICT_CODES.has(serviceCodeLower) || denialReason === 'quota_exhausted') {
      retryable = false;
      nextAction = commercialRefusalDefaultMessage(serviceCodeLower) ?? 'Free capacity or disconnect unused agent connections in the XMemo Console (/me), or upgrade your plan before retrying.';
    } else if (TRANSIENT_INVENTORY_CODES.has(serviceCodeLower) || detailRetryable === true) {
      retryable = true;
      nextAction = 'Inventory state is reconciling; retry shortly.';
    } else {
      retryable = false;
      nextAction = 'Reload the latest resource before resubmitting.';
    }
  } else if (status === 429) {
    if (QUOTA_429_CODES.has(serviceCodeLower) || CAPACITY_CONFLICT_CODES.has(serviceCodeLower) || denialReason === 'quota_exhausted' || detailRetryable === false) {
      retryable = false;
      nextAction = serviceCodeLower === 'connection_limit_exceeded'
        ? (commercialRefusalDefaultMessage(serviceCodeLower) ?? 'Usage quota is exhausted for the current plan or period. Check usage or upgrade your plan in the XMemo Console (/me).')
        : 'Usage quota is exhausted for the current plan or period. Check usage or upgrade your plan in the XMemo Console (/me).';
    } else if (COMMERCIAL_TRANSIENT_RATE_CODES.has(serviceCodeLower)) {
      retryable = true;
      nextAction = commercialRefusalDefaultMessage(serviceCodeLower) ?? 'Retry later; write requests will not automatically replay.';
    } else {
      retryable = true;
      nextAction = 'Retry later; write requests will not automatically replay.';
    }
  } else if (status >= 500) {
    retryable = detailRetryable ?? true;
    nextAction = 'Retry later; write requests will not automatically replay.';
  } else if (detailRetryable !== undefined) {
    retryable = detailRetryable;
  }

  return {
    code,
    message: String(message),
    httpStatus: status,
    serviceCode,
    ...(requestId ? { requestId } : {}),
    retryable,
    outcome: 'known-failure',
    nextAction
  };
}

export function errorToExitCode(error) {
  if (error?.name === 'UsageError') return EXIT_CODES.INPUT;
  if (error?.code === 'INTERRUPTED') return EXIT_CODES.INTERRUPTED;
  if (error?.code === 'CONFIRMATION_REQUIRED' || error?.code === 'PREREQUISITE_REQUIRED') return EXIT_CODES.CONFIRMATION_REQUIRED;
  if (error?.code === 'LOCAL_WAIT_TIMEOUT') return EXIT_CODES.LOCAL_TIMEOUT;
  if (error instanceof UnknownOutcomeError) return EXIT_CODES.UNKNOWN_OUTCOME;
  if (error instanceof ContractRequiredError) return EXIT_CODES.SERVICE;
  if (error instanceof PartialCompletionError) return EXIT_CODES.PARTIAL;
  if (error instanceof ServiceClientError) {
    if (error.httpStatus === 401) return EXIT_CODES.UNAUTHENTICATED;
    if (error.httpStatus === 403 || error.httpStatus === 428) return EXIT_CODES.FORBIDDEN;
    if (error.httpStatus === 404 || error.httpStatus === 410) return EXIT_CODES.NOT_FOUND;
    if (error.httpStatus === 409 || error.httpStatus === 412) return EXIT_CODES.CONFLICT;
    if (error.code === 'SKILL_EXECUTION_FAILED' || error.code === 'DREAM_RUN_FAILED') return EXIT_CODES.REMOTE_FAILURE;
    if (error.outcome === 'partial') return EXIT_CODES.PARTIAL;
    return EXIT_CODES.SERVICE;
  }
  return EXIT_CODES.INTERNAL;
}

export function errorEnvelope(error, command) {
  return {
    schemaVersion: '1',
    ok: false,
    command,
    data: null,
    meta: {
      readReceipt: null,
      warnings: [],
      nextCursor: null,
      ...(error?.requestId ? { requestId: error.requestId } : {})
    },
    error: {
      code: error?.code ?? (error?.name === 'UsageError' ? 'INPUT_ERROR' : 'INTERNAL_ERROR'),
      message: error?.message ?? 'Unexpected error.',
      httpStatus: error?.httpStatus ?? null,
      serviceCode: error?.serviceCode ?? null,
      ...(error?.requestId ? { requestId: error.requestId } : {}),
      retryable: error?.retryable === true,
      outcome: error?.outcome ?? 'known-failure',
      nextAction: error?.nextAction ?? null,
      ...(error?.data ? { data: error.data } : {})
    }
  };
}
