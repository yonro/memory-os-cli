import { EXIT_CODE } from './core.mjs';
import { isSurrogateToken, assertSurrogateOrigin } from './muse-vault.mjs';
import {
  ALLOWED_EGRESS_ORIGIN,
  OPENCLAW_SENTINEL_REGEX,
  isOpenClawSentinel,
  looksLikeOpenClawSentinel,
  isProxyEnvActive,
  sanitizeSensitiveValue,
} from './origin-guard.mjs';

export {
  OPENCLAW_SENTINEL_REGEX,
  ALLOWED_EGRESS_ORIGIN,
  isOpenClawSentinel,
  looksLikeOpenClawSentinel,
  isProxyEnvActive,
  sanitizeSensitiveValue,
};

const boundTokenOrigins = new Map();

export function registerBoundTokenOrigin(token, origin) {
  if (typeof token !== 'string' || !token) return;
  if (typeof origin !== 'string' || !origin) {
    boundTokenOrigins.delete(token);
    return;
  }
  if (boundTokenOrigins.size >= 16) {
    const oldestKey = boundTokenOrigins.keys().next().value;
    boundTokenOrigins.delete(oldestKey);
  }
  boundTokenOrigins.set(token, origin);
}

export function assertOpenClawEgress(token, targetUrl, env = process.env) {
  if (!isOpenClawSentinel(token)) return;

  if (!isProxyEnvActive(env)) {
    const error = new Error(
      'OpenClaw egress proxy is required when using OpenClaw secrets. Enable secrets.egressProxy.enabled and ensure execution runs in Gateway-hosted exec (HTTPS_PROXY and NODE_USE_ENV_PROXY=1 must be set).'
    );
    error.exitCode = EXIT_CODE.USER_ERROR;
    throw error;
  }

  const urlObj = typeof targetUrl === 'string' ? new URL(targetUrl) : targetUrl;
  if (urlObj.origin !== ALLOWED_EGRESS_ORIGIN) {
    const error = new Error(
      `OpenClaw secret sentinels are restricted to ${ALLOWED_EGRESS_ORIGIN} and cannot be sent to ${urlObj.origin}. Unset XMEMO_BASE_URL or use a standard credential.`
    );
    error.exitCode = EXIT_CODE.USER_ERROR;
    throw error;
  }
}

const BEARER_HEADER_RE = /^Bearer\s+([^\s\u0000-\u001f\u007f-\u009f]+)$/i;

export function assertTrustedTargetOrigin(baseUrlOrOrigin, env = process.env) {
  const origin = new URL(baseUrlOrOrigin).origin;
  if (origin !== ALLOWED_EGRESS_ORIGIN && origin !== env.XMEMO_TRUSTED_ORIGIN) {
    const error = new Error(
      `Credential request blocked for ${origin}. Use https://xmemo.dev or have the operator configure XMEMO_TRUSTED_ORIGIN for this exact origin.`
    );
    error.exitCode = EXIT_CODE.USER_ERROR;
    throw error;
  }
}

export function assertEgressSecurity(authHeader, targetUrl, env = process.env) {
  if (!authHeader || typeof authHeader !== 'string') return;
  const match = authHeader.match(BEARER_HEADER_RE);
  if (!match) {
    const error = new Error('Invalid Authorization header format.');
    error.exitCode = EXIT_CODE.USER_ERROR;
    throw error;
  }
  const token = match[1];

  if (isSurrogateToken(token)) {
    assertSurrogateOrigin(authHeader, targetUrl);
  } else if (looksLikeOpenClawSentinel(token)) {
    if (!isOpenClawSentinel(token)) {
      const error = new Error(
        'XMEMO_KEY looks like an OpenClaw secret sentinel in a format this skill version does not support. Update the xmemo skill.'
      );
      error.exitCode = EXIT_CODE.USER_ERROR;
      throw error;
    }
    assertOpenClawEgress(token, targetUrl, env);
  }
}

export function configureEgressRequest(reqOptions, authHeader, targetUrl, env = process.env) {
  assertEgressSecurity(authHeader, targetUrl, env);
  if (!authHeader) return;

  const match = authHeader.match(BEARER_HEADER_RE);
  const token = match ? match[1] : null;
  const boundOrigin = token ? boundTokenOrigins.get(token) : null;
  if (boundOrigin && targetUrl.origin !== boundOrigin) {
    const error = new Error(
      `Credential request blocked for ${targetUrl.origin}: stored credential is bound to ${boundOrigin}.`
    );
    error.exitCode = EXIT_CODE.USER_ERROR;
    throw error;
  }

  assertTrustedTargetOrigin(targetUrl.origin, env);
}
