import {
  getCredentialsPath,
  SCRIPT_COMMAND,
  EXIT_CODE,
  exitCodeForHttpStatus,
  exitCodeForError,
  REST_ROUTES,
} from '../lib/core.mjs';

import {
  readStdin,
} from '../lib/cli-input.mjs';

import {
  printUsage,
} from '../lib/help.mjs';

import {
  getStoredCredential,
  requirePlaintextStorageConsent,
  plaintextStorageAllowed,
  saveToken,
} from '../lib/auth-state.mjs';
import { claimStatus } from '../lib/temporary-memory.mjs';

import {
  isOpenClawSentinel,
  looksLikeOpenClawSentinel,
  assertTrustedTargetOrigin,
} from '../lib/openclaw-egress.mjs';
import { isSurrogateToken } from '../lib/muse-vault.mjs';

import {
  makeHttpRequest,
  parseJsonResponse,
  apiErrorMessage,
  safeJson,
  sanitizeTerminalText,
  describeError,
} from '../lib/api.mjs';

function normalizeConnectionUsage(rawUsage) {
  if (!rawUsage || typeof rawUsage !== 'object' || Array.isArray(rawUsage)) {
    return null;
  }
  const used = Number(rawUsage.used);
  const hasLimit = rawUsage.limit !== undefined && rawUsage.limit !== null;
  const limit = hasLimit ? Number(rawUsage.limit) : null;
  if (!Number.isFinite(used) || (hasLimit && !Number.isFinite(limit))) {
    return null;
  }
  const normalized = {
    used,
    limit,
    at_limit: Boolean(rawUsage.at_limit),
    over_limit: Boolean(rawUsage.over_limit),
  };
  if (typeof rawUsage.breakdown === 'string' && rawUsage.breakdown.trim()) {
    normalized.breakdown = sanitizeTerminalText(rawUsage.breakdown.trim());
  }
  return normalized;
}

async function fetchBestEffortConnectionUsage(baseUrl, token, timeoutMs) {
  try {
    const res = await makeHttpRequest(baseUrl, REST_ROUTES.meAgents, 'GET', null, {
      'Authorization': `Bearer ${token}`
    }, timeoutMs);
    if (res.statusCode < 200 || res.statusCode >= 300) return null;
    const data = parseJsonResponse(res, 'Agent connection usage');
    return normalizeConnectionUsage(data?.connection_usage);
  } catch {
    return null;
  }
}

function formatConnectionUsageLine(usage) {
  if (!usage) return '';
  const slotText = usage.limit !== null ? `${usage.used}/${usage.limit}` : `${usage.used}`;
  const stateLabel = usage.over_limit
    ? ' (over limit)'
    : (usage.at_limit ? ' (at limit)' : '');
  return `\nConnections: ${slotText}${stateLabel}`;
}

export async function handleAuthManage(ctx) {
  const { subcommand, options, flags } = ctx;

  if (subcommand === 'status') {
    const credential = await getStoredCredential();
    const token = credential?.token;
    if (!token) {
      if (options.json) {
        console.log(JSON.stringify({ status: 'logged_out' }));
      } else {
        console.log('Status: Logged out.');
      }
      process.exit(EXIT_CODE.SUCCESS);
    }
    
    const credentialSource = credential?.storage === 'openclaw-secret'
      ? 'openclaw-secret'
      : credential?.storage === 'vault'
        ? 'muse-vault'
        : credential?.storage === 'environment'
          ? 'XMEMO_KEY'
          : credential?.credential_type === 'temporary'
            ? 'temporary-user-credential-file'
            : 'formal-user-credential-file';
    if (options.verify) {
      try {
        const res = await makeHttpRequest(options.baseUrl, REST_ROUTES.authTokenValidate, 'GET', null, {
          'Authorization': `Bearer ${token}`
        }, options.timeoutMs);
        const data = parseJsonResponse(res, 'Token verification');
        if (res.statusCode === 200) {
          const connectionUsage = await fetchBestEffortConnectionUsage(options.baseUrl, token, options.timeoutMs);
          if (options.json) {
            const payload = {
              status: 'valid',
              credential_source: credentialSource,
              scopes: data.scopes,
              setup_state: data.setup_state,
              ...(connectionUsage ? { connection_usage: connectionUsage } : {}),
            };
            console.log(safeJson(payload));
          } else {
            const scopes = Array.isArray(data.scopes) ? data.scopes : [];
            console.log(`Status: Logged in (verified)\nCredential Source: ${credentialSource}\nScopes: ${scopes.map((scope) => sanitizeTerminalText(scope)).join(', ')}${formatConnectionUsageLine(connectionUsage)}`);
          }
        } else {
          // Only an authentication refusal proves the token is bad; an outage or
          // rate limit must not tell callers to discard a working credential.
          const rejected = res.statusCode === 401 || res.statusCode === 403;
          const detail = data ? apiErrorMessage(data, '') : '';
          if (options.json) {
            console.log(safeJson(rejected
              ? { status: 'invalid', credential_source: credentialSource }
              : {
                  status: 'unverified',
                  credential_source: credentialSource,
                  http_status: res.statusCode,
                  ...(detail ? { message: detail } : {}),
                }));
          } else if (rejected) {
            console.error(`Status: Invalid or expired token.${detail ? ` ${detail}` : ''}`);
          } else {
            console.error(`Status: Could not verify the token (HTTP ${res.statusCode}); it may still be valid.${detail ? ` ${detail}` : ''}`);
          }
          const exitCode = exitCodeForHttpStatus(res.statusCode);
          process.exit(exitCode);
        }
      } catch (e) {
        console.error('Verification error:', describeError(e));
        process.exit(exitCodeForError(e));
      }
    } else {
      if (options.json) {
        console.log(safeJson({ status: 'logged_in', credential_source: credentialSource }));
      } else {
        const kind = credential?.credential_type === 'temporary' ? 'Temporary access' : 'Logged in';
        console.log(`Status: ${kind}\nCredential Source: ${credentialSource}`);
      }
    }
    process.exit(EXIT_CODE.SUCCESS);
  }
  
  if (subcommand === 'add') {
    if (flags['from-stdin'] !== undefined || process.argv.includes('--from-stdin')) {
      try {
        requirePlaintextStorageConsent(options, 'auth add');
      } catch (e) {
        console.error(`Credential storage refused: ${describeError(e)}`);
        process.exit(EXIT_CODE.USER_ERROR);
      }
      const token = await readStdin();
      if (!token) {
        console.error('Error: Stdin did not provide a token.');
        process.exit(EXIT_CODE.USER_ERROR);
      }
      if (isSurrogateToken(token)) {
        console.error('Error: Refusing to store Meta Muse surrogate token. Surrogate tokens are dynamic and managed by Meta Muse.');
        process.exit(EXIT_CODE.USER_ERROR);
      }
      if (isOpenClawSentinel(token) || looksLikeOpenClawSentinel(token)) {
        console.error('Error: Refusing to store OpenClaw sentinel token. Sentinels are dynamic and managed by OpenClaw.');
        process.exit(EXIT_CODE.USER_ERROR);
      }
      try {
        assertTrustedTargetOrigin(options.baseUrl);
        const targetCredPath = getCredentialsPath();
        await saveToken(token, { credential_type: 'formal', origin: new URL(options.baseUrl).origin }, { allowPlaintext: options.allowPlaintext, warn: true });
        console.log(`✅ Credential stored in the explicitly approved user credential file: ${targetCredPath}`);
        console.log('Token value was not printed. Project files were not modified.');
        process.exit(EXIT_CODE.SUCCESS);
      } catch (err) {
        console.error('Failed to save credentials file:', describeError(err));
        process.exit(EXIT_CODE.USER_ERROR);
      }
    } else {
      console.error(`Error: Run "${SCRIPT_COMMAND} auth add --from-stdin --allow-plaintext" to supply and explicitly store a token.`);
      process.exit(EXIT_CODE.USER_ERROR);
    }
  }

  if (subcommand === 'claim-status' || subcommand === 'claim-confirm' || subcommand === 'claim-deny') {
    const credential = await getStoredCredential();
    if (!credential?.token || credential.credential_type !== 'temporary') {
      console.error('Error: Claim commands require a locally stored temporary credential from "register".');
      process.exit(EXIT_CODE.USER_ERROR);
    }
    try {
      if (subcommand === 'claim-deny') {
        const denyRes = await makeHttpRequest(options.baseUrl, REST_ROUTES.agentBindDeny, 'POST', {}, {
          Authorization: `Bearer ${credential.token}`,
        }, options.timeoutMs);
        const denyData = parseJsonResponse(denyRes, 'Claim denial');
        if (denyRes.statusCode < 200 || denyRes.statusCode >= 300) {
          const err = new Error(apiErrorMessage(denyData, safeJson(denyData)));
          err.statusCode = denyRes.statusCode;
          throw err;
        }
        const allowPlaintext = plaintextStorageAllowed(options, credential);
        await saveToken(credential.token, {
          credential_type: 'temporary',
          agent_id: credential.agent_id,
          bind_url: credential.bind_url,
          registration_reason: credential.registration_reason,
          origin: credential.origin || new URL(options.baseUrl).origin,
        }, { allowPlaintext, warn: options.allowPlaintext && !credential.plaintext_storage_consent });
        if (options.json) {
          console.log(safeJson(denyData));
        } else {
          console.log('Pending account binding declined. The credential remains limited to isolated temporary memory; formal account login is still recommended.');
        }
        process.exit(EXIT_CODE.SUCCESS);
      }
      const status = await claimStatus(options.baseUrl, credential, {
        ...options,
        quietInterimStatus: subcommand === 'claim-confirm',
      });
      if (subcommand === 'claim-confirm' && !status.formal_token) {
        const confirmation_token = status.confirmation_token || credential.pending_confirmation_token;
        if (!confirmation_token) {
          console.error(`No pending human claim confirmation is available. Current status: ${sanitizeTerminalText(status.status || 'unknown')}. Open the stored bind URL first: ${sanitizeTerminalText(credential.bind_url || '(unavailable)')}`);
          process.exit(EXIT_CODE.USER_ERROR);
        }
        const confirmRes = await makeHttpRequest(options.baseUrl, REST_ROUTES.agentBindConfirm, 'POST', { confirmation_token }, {
          Authorization: `Bearer ${credential.token}`,
        }, options.timeoutMs);
        const confirmData = parseJsonResponse(confirmRes, 'Claim confirmation');
        if (confirmRes.statusCode < 200 || confirmRes.statusCode >= 300) {
          const err = new Error(apiErrorMessage(confirmData, safeJson(confirmData)));
          err.statusCode = confirmRes.statusCode;
          throw err;
        }
        if (credential.pending_confirmation_token) {
          const allowPlaintext = plaintextStorageAllowed(options, credential);
          await saveToken(credential.token, {
            credential_type: 'temporary',
            agent_id: credential.agent_id,
            bind_url: credential.bind_url,
            registration_reason: credential.registration_reason,
            origin: credential.origin || new URL(options.baseUrl).origin,
          }, { allowPlaintext, warn: options.allowPlaintext && !credential.plaintext_storage_consent });
        }
        await claimStatus(options.baseUrl, credential, options);
      }
      process.exit(EXIT_CODE.SUCCESS);
    } catch (e) {
      console.error('Claim flow failed:', describeError(e));
      process.exit(exitCodeForError(e));
    }
  }
  
  console.error(`Unknown auth subcommand: ${subcommand || '(missing)'}`);
  printUsage('auth');
  process.exit(EXIT_CODE.USER_ERROR);
}
