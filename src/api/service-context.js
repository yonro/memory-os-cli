import { hasFlag, optionValue, parseDurationMs, parseIntegerInRange } from '../core/args.js';
import { DEFAULT_SERVICE_URL, AGENT_ID_ENV_VAR, AGENT_INSTANCE_ENV_VAR, DEVICE_ID_ENV_VAR, DEVICE_LABEL_ENV_VAR } from '../core/constants.js';
import { readStoredCredential, resolveCredentialToken, resolveEnvironmentToken } from '../network/auth.js';
import { baseUrlOption } from '../network/base-url.js';
import { assertServiceOrigin, createServiceClient } from './client.js';
import { ServiceClientError } from './errors.js';
import {
  isOpenClawSentinel,
  isProxyEnvActive,
  isSurrogateToken,
  looksLikeOpenClawSentinel
} from '../shared/origin-guard.js';

export function assertCredentialOrigin({ baseUrl, token, tokenSource, credential = null, env = {}, allowLegacyCredential = false }) {
  if (!token) return;
  const targetOrigin = new URL(baseUrl).origin;
  const defaultOrigin = new URL(DEFAULT_SERVICE_URL).origin;
  const trimmedToken = typeof token === 'string' ? token.trim() : '';

  if (isSurrogateToken(trimmedToken)) {
    if (targetOrigin !== defaultOrigin) {
      throw new ServiceClientError(`Meta Muse surrogate credentials are restricted to ${defaultOrigin} and cannot be sent to ${targetOrigin}.`, {
        code: 'CREDENTIAL_ORIGIN_MISMATCH',
        httpStatus: 401,
        nextAction: `Use ${DEFAULT_SERVICE_URL} or replace the surrogate token with a standard credential bound to ${targetOrigin}.`
      });
    }
    return;
  }

  if (looksLikeOpenClawSentinel(trimmedToken)) {
    if (!isOpenClawSentinel(trimmedToken)) {
      throw new ServiceClientError('Environment credential looks like an OpenClaw secret sentinel in an unsupported format.', {
        code: 'CREDENTIAL_ORIGIN_INVALID',
        httpStatus: 401,
        nextAction: 'Update @xmemo/client or configure a supported OpenClaw secret sentinel.'
      });
    }
    if (!isProxyEnvActive(env)) {
      throw new ServiceClientError('OpenClaw egress proxy is required when using OpenClaw secrets (HTTPS_PROXY and NODE_USE_ENV_PROXY=1 must be set).', {
        code: 'CREDENTIAL_ORIGIN_MISMATCH',
        httpStatus: 401,
        nextAction: 'Enable secrets.egressProxy.enabled in OpenClaw Gateway or use a standard credential.'
      });
    }
    if (targetOrigin !== defaultOrigin) {
      throw new ServiceClientError(`OpenClaw secret sentinels are restricted to ${defaultOrigin} and cannot be sent to ${targetOrigin}.`, {
        code: 'CREDENTIAL_ORIGIN_MISMATCH',
        httpStatus: 401,
        nextAction: 'Unset XMEMO_BASE_URL / --base-url or use a standard credential.'
      });
    }
    return;
  }

  if (tokenSource === 'environment') {
    if (targetOrigin === defaultOrigin) return;
    if (env.XMEMO_TRUSTED_ORIGIN !== undefined) {
      if (targetOrigin !== env.XMEMO_TRUSTED_ORIGIN) {
        throw new ServiceClientError(`Credential request blocked for ${targetOrigin}.`, {
          code: 'CREDENTIAL_ORIGIN_MISMATCH',
          httpStatus: 401,
          nextAction: `Use ${DEFAULT_SERVICE_URL} or have the operator configure XMEMO_TRUSTED_ORIGIN=${targetOrigin} for this exact origin.`
        });
      }
      return;
    }
    const envBaseRaw = env.XMEMO_BASE_URL ?? env.XMEMO_URL ?? env.MEMORY_OS_BASE_URL ?? env.MEMORY_OS_URL ?? null;
    if (envBaseRaw) {
      let normalizedEnvBase;
      try {
        normalizedEnvBase = assertServiceOrigin(envBaseRaw);
      } catch (error) {
        throw new ServiceClientError('Environment base URL has an invalid service origin.', {
          code: 'CREDENTIAL_ORIGIN_INVALID',
          httpStatus: 401,
          cause: error,
          nextAction: 'Set XMEMO_BASE_URL / XMEMO_TRUSTED_ORIGIN to a valid HTTPS or loopback service origin.'
        });
      }
      if (new URL(normalizedEnvBase).origin === targetOrigin) {
        return;
      }
    }
    throw new ServiceClientError(`Credential request blocked for ${targetOrigin}: environment token is not authorized for an untrusted --base-url origin.`, {
      code: 'CREDENTIAL_ORIGIN_MISMATCH',
      httpStatus: 401,
      nextAction: `Use ${DEFAULT_SERVICE_URL}, set XMEMO_TRUSTED_ORIGIN=${targetOrigin} in the environment, or log in directly to ${targetOrigin}.`
    });
  }

  const storedOrigin = credential?.metadata?.baseUrl ?? credential?.metadata?.origin;
  if (!storedOrigin) {
    const isDefaultOrigin = targetOrigin === defaultOrigin;
    if (!allowLegacyCredential || !isDefaultOrigin) {
      throw new ServiceClientError('Stored credential has no service origin binding.', {
        code: 'CREDENTIAL_ORIGIN_REQUIRED',
        httpStatus: 401,
        nextAction: `Run \`xmemo login --base-url ${DEFAULT_SERVICE_URL}\` to migrate this credential, or explicitly use --allow-legacy-credential only with the default service.`
      });
    }
    return;
  }

  let normalizedStoredOrigin;
  try {
    normalizedStoredOrigin = assertServiceOrigin(storedOrigin);
  } catch (error) {
    throw new ServiceClientError('Stored credential has an invalid service origin binding.', {
      code: 'CREDENTIAL_ORIGIN_INVALID',
      httpStatus: 401,
      cause: error,
      nextAction: 'Re-authenticate to replace the invalid credential origin; CLI will not send this credential.'
    });
  }
  if (new URL(normalizedStoredOrigin).origin !== targetOrigin) {
    throw new ServiceClientError('Stored credential is bound to a different service origin.', {
      code: 'CREDENTIAL_ORIGIN_MISMATCH',
      httpStatus: 401,
      nextAction: 'Log in to the target service origin and retry; CLI will not send credentials across origins.'
    });
  }
}

export async function serviceContext(args, io) {
  const baseUrl = assertServiceOrigin(baseUrlOption(args, io.env));
  const environmentToken = resolveEnvironmentToken(io.env);
  const credential = environmentToken ? null : await readStoredCredential(io.env);
  const token = environmentToken ?? credential?.token ?? await resolveCredentialToken(io.env);
  const tokenSource = environmentToken ? 'environment' : 'credential-file';
  if (token) {
    assertCredentialOrigin({
      baseUrl,
      token,
      tokenSource,
      credential,
      env: io.env,
      allowLegacyCredential: hasFlag(args, '--allow-legacy-credential')
    });
  }
  const client = createServiceClient({
    baseUrl,
    token,
    io,
    timeoutMs: parseIntegerInRange(optionValue(args, '--timeout-ms') ?? '15000', '--timeout-ms', { min: 1, max: 2_147_483_647 }),
    agentId: io.env[AGENT_ID_ENV_VAR] ?? 'xmemo-cli',
    agentInstanceId: io.env[AGENT_INSTANCE_ENV_VAR],
    deviceId: io.env[DEVICE_ID_ENV_VAR],
    deviceLabel: io.env[DEVICE_LABEL_ENV_VAR]
  });
  const deadlineMs = optionValue(args, '--deadline') ? parseDurationMs(optionValue(args, '--deadline'), '--deadline') : undefined;
  const deadlineEpochMs = deadlineMs === undefined ? undefined : Date.now() + deadlineMs;
  const deadlineClient = Object.freeze({
    ...client,
    request: (request) => client.request({
      ...request,
      ...(deadlineEpochMs === undefined || request.deadlineMs !== undefined || request.deadlineEpochMs !== undefined
        ? {}
        : { deadlineEpochMs })
    })
  });
  return { client: deadlineClient, baseUrl: client.baseUrl, token, tokenSource, signal: io.signal };
}
