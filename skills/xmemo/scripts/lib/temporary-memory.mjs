import {
  EXIT_CODE,
  exitCodeForHttpStatus,
  exitCodeForErrorCode,
  REST_ROUTES,
} from './core.mjs';
import {
  makeHttpRequest,
  parseJsonResponse,
  extractRequestId,
  apiErrorMessage,
  resolveRestFailure,
  safeJson,
  sanitizeTerminalText,
  extractList,
  extractId,
} from './api.mjs';
import { printAuthErrorHint } from './auth-hint.mjs';
import { processDocumentStubs, flushJsonAndExit } from './document-stub.mjs';
import { RECALL_SEARCH_QUERY_KEYS } from './time-filters.mjs';
import { plaintextStorageAllowed, saveToken, printMemoryResults } from './auth-state.mjs';

export async function requestTemporaryMemoryOperation(command, options, flags, credential) {
  const headers = { Authorization: `Bearer ${credential.token}` };
  let res;
  if (command === 'remember') {
    const body = Object.fromEntries(Object.entries(flags).filter(([, value]) => value !== undefined));
    body.content = flags.content || '';
    body.path = flags.path || 'memories';
    res = await makeHttpRequest(options.baseUrl, REST_ROUTES.remember, 'POST', body, headers, options.timeoutMs);
  } else {
    const params = new URLSearchParams({ query: flags.query || '', limit: String(flags.limit || 5) });
    for (const key of RECALL_SEARCH_QUERY_KEYS) {
      if (key !== 'query' && key !== 'limit' && flags[key] !== undefined) params.set(key, String(flags[key]));
    }
    const apiPath = command === 'search' ? REST_ROUTES.memorySearch : REST_ROUTES.recall;
    res = await makeHttpRequest(options.baseUrl, `${apiPath}?${params}`, 'GET', null, headers, options.timeoutMs);
  }

  const data = parseJsonResponse(res, `Temporary ${command} request`);
  if (res.statusCode < 200 || res.statusCode >= 300) {
    const challenge = data?.detail;
    if (res.statusCode === 428 && challenge?.errorType === 'binding_confirmation_required') {
      const allowPlaintext = plaintextStorageAllowed(options, credential);
      const pending = {
        credential_type: 'temporary',
        agent_id: credential.agent_id,
        bind_url: credential.bind_url,
        registration_reason: credential.registration_reason,
        pending_confirmation_token: challenge.confirmation_token,
        origin: credential.origin || new URL(options.baseUrl).origin,
      };
      await saveToken(credential.token, pending, { allowPlaintext, warn: options.allowPlaintext && !credential.plaintext_storage_consent });
      if (options.json) console.log(safeJson(data));
      else console.error('Your human account has a pending bind confirmation. Run "auth claim-confirm" to finish the formal-token handoff. Do not share the bind URL or confirmation value.');
      process.exit(exitCodeForErrorCode(data?.error?.code) ?? exitCodeForHttpStatus(res.statusCode));
    }
    const resolved = resolveRestFailure(data, res.statusCode, res.headers, safeJson(data));
    const reqId = extractRequestId(data);
    if (options.json) {
      console.log(safeJson({ ok: false, error: { code: resolved.code, message: resolved.message, ...(reqId ? { request_id: reqId } : {}) } }));
    } else {
      console.error(`Temporary ${command} failed: ${resolved.message} (Code: ${resolved.code})${reqId ? ` (request_id: ${reqId})` : ''}`);
    }
    if (resolved.exitCode === EXIT_CODE.AUTH_ERROR && (!options || !options.json)) printAuthErrorHint(credential);
    process.exit(resolved.exitCode);
  }

  if (command === 'recall' || command === 'search') {
    await processDocumentStubs(extractList(data.result || data), {
      expandDocuments: flags['expand-documents'] || flags.expand_documents,
      baseUrl: options.baseUrl,
      token: credential.token,
      timeoutMs: options.timeoutMs,
      flags,
    });
  }

  if (options.json) return flushJsonAndExit(data, EXIT_CODE.SUCCESS);
  if (command === 'remember') console.log(`✅ Saved to temporary XMemo memory.\nID: ${sanitizeTerminalText(extractId(data.result || data))}`);
  else printMemoryResults(data.result || data, options.compact);
}

export async function claimStatus(baseUrl, credential, options) {
  const res = await makeHttpRequest(baseUrl, REST_ROUTES.agentStatus, 'GET', null, {
    Authorization: `Bearer ${credential.token}`,
  }, options.timeoutMs);
  const data = parseJsonResponse(res, 'Claim status request');
  if (res.statusCode < 200 || res.statusCode >= 300) {
    const err = new Error(`Claim status request failed: ${apiErrorMessage(data, safeJson(data))}`);
    err.statusCode = res.statusCode;
    throw err;
  }
  if (typeof data.formal_token === 'string' && data.formal_token) {
    await saveToken(data.formal_token, {
      credential_type: 'formal',
      agent_id: credential.agent_id,
      origin: credential.origin || new URL(baseUrl).origin,
    }, {
      allowPlaintext: plaintextStorageAllowed(options, credential),
      warn: options.allowPlaintext && !credential.plaintext_storage_consent,
    });
    if (options.json) {
      console.log(safeJson({
        status: typeof data.status === 'string' && data.status ? data.status : 'claimed',
        formal_credential_stored: true,
      }));
    } else {
      console.log('✅ Formal XMemo credential received and stored in the explicitly approved user credential file. Temporary access has been replaced.');
    }
    return data;
  }
  if (options.json) {
    // `quietInterimStatus` keeps a multi-step flow to exactly one JSON document on stdout.
    if (!options.quietInterimStatus) console.log(safeJson(data));
  } else {
    console.log(`Claim status: ${sanitizeTerminalText(data.status || 'unknown')}`);
  }
  return data;
}
