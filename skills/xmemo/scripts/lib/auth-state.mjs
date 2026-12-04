import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  credentialsPath,
  registrationPath,
  getCredentialsPath,
  getRegistrationPath,
  resolveSkillHome,
  PLAINTEXT_STORAGE,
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
  formatMemoryContent,
  extractList,
  extractId,
  warnedCredentialOrigins,
  describeError,
} from './api.mjs';

import {
  getVaultSurrogate,
  isSurrogateToken,
  VaultKeyError,
} from './muse-vault.mjs';

import {
  isOpenClawSentinel,
  looksLikeOpenClawSentinel,
  registerBoundTokenOrigin,
} from './openclaw-egress.mjs';

import {
  printAuthErrorHint,
} from './auth-hint.mjs';

import {
  isDocumentStub,
  processDocumentStubs,
  flushJsonAndExit,
} from './document-stub.mjs';
import { RECALL_SEARCH_QUERY_KEYS } from './time-filters.mjs';

export { warnedCredentialOrigins, isSurrogateToken, isOpenClawSentinel, looksLikeOpenClawSentinel };

// Read credential helper
export async function getStoredToken() {
  const credential = await getStoredCredential();
  return credential?.token || null;
}

export async function getStoredCredential() {
  if (process.env.XMEMO_KEY) {
    const raw = process.env.XMEMO_KEY;
    const token = typeof raw === 'string' ? raw.trim() : '';
    if (token) {
      if (looksLikeOpenClawSentinel(token)) {
        if (!isOpenClawSentinel(token)) {
          const error = new Error('XMEMO_KEY looks like an OpenClaw secret sentinel in a format this skill version does not support. Update the xmemo skill.');
          error.exitCode = EXIT_CODE.USER_ERROR;
          throw error;
        }
        return { token, credential_type: 'environment', storage: 'openclaw-secret' };
      }
      return { token, credential_type: 'environment', storage: 'environment' };
    }
  }
  try {
    const surrogate = await getVaultSurrogate();
    if (surrogate) {
      return { token: surrogate, credential_type: 'vault', storage: 'vault' };
    }
  } catch (err) {
    // Silently fall through when the vault socket is unavailable or no key is stored.
    if (!(err instanceof VaultKeyError && (err.code === 'unavailable' || err.code === 'missing'))) {
      console.error(`⚠️ Meta Muse vault error: ${describeError(err)}`);
    }
  }
  const activeCredPath = getCredentialsPath();
  try {
    const data = await fs.readFile(activeCredPath, 'utf8');
    const parsed = JSON.parse(data);
    if (!parsed.token) return null;
    if (parsed.storage !== PLAINTEXT_STORAGE && parsed.storage_type !== PLAINTEXT_STORAGE || parsed.plaintext_storage_consent !== true) {
      console.error(`⚠️ Legacy plaintext XMemo credential detected at ${activeCredPath}. Rotate it with XMEMO_KEY, or explicitly recreate it with --allow-plaintext.`);
    }
    if (typeof parsed.origin === 'string' && parsed.origin) {
      registerBoundTokenOrigin(parsed.token, parsed.origin);
    }
    return parsed;
  } catch {
    // Fall back to @xmemo/client CLI credentials.json if explicitly consented
    try {
      const env = process.env;
      const cliConfigRoot = env.XMEMO_CONFIG_HOME
        || env.MEMORY_OS_CONFIG_HOME
        || (process.platform === 'win32' && env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'XMemo', 'CLI') : null)
        || (env.XDG_CONFIG_HOME ? path.join(env.XDG_CONFIG_HOME, 'xmemo') : path.join(resolveSkillHome(env), '.config', 'xmemo'));
      const cliCredPath = path.join(cliConfigRoot, 'credentials.json');
      const cliData = JSON.parse(await fs.readFile(cliCredPath, 'utf8'));
      if (typeof cliData?.token === 'string' && cliData.token.trim() && cliData.plaintextStorageConsent === true) {
        const rawOrigin = cliData.metadata?.baseUrl || cliData.metadata?.origin;
        const boundOrigin = rawOrigin ? new URL(rawOrigin).origin : undefined;
        if (boundOrigin) registerBoundTokenOrigin(cliData.token.trim(), boundOrigin);
        return {
          token: cliData.token.trim(),
          credential_type: 'formal',
          storage: PLAINTEXT_STORAGE,
          plaintext_storage_consent: true,
          ...(boundOrigin ? { origin: boundOrigin } : {}),
        };
      }
    } catch {}
    return null;
  }
}

async function writeSecureStateFile(targetPath, content) {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await bestEffortChmod(dir, 0o700);
  const existingLstat = await fs.lstat(targetPath).catch(() => null);
  if (existingLstat?.isSymbolicLink()) {
    throw new Error(`Refusing to write through symbolic link: ${targetPath}`);
  }
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`);
  try {
    await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    await bestEffortChmod(tmpPath, 0o600);
    await fs.rename(tmpPath, targetPath);
    await bestEffortChmod(targetPath, 0o600);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export async function bestEffortChmod(targetPath, mode) {
  try {
    await fs.chmod(targetPath, mode);
  } catch {
    // Some platforms do not implement POSIX permission bits. Never claim this is encryption.
  }
}

export function plaintextStorageAllowed(options, credential = null) {
  return options?.allowPlaintext === true
    || (credential?.storage === PLAINTEXT_STORAGE && credential?.plaintext_storage_consent === true);
}

export function requirePlaintextStorageConsent(options, action) {
  if (options?.allowPlaintext === true) return;
  throw new Error(`${action} needs to persist a token between commands. XMEMO_KEY is preferred and is never copied to disk. To explicitly permit unencrypted storage in ${credentialsPath}, rerun with --allow-plaintext.`);
}

export function warnPlaintextStorage() {
  console.error(`⚠️ Plaintext credential storage explicitly enabled. The token will be stored unencrypted at ${credentialsPath} and may be read by processes running as your OS user. Prefer XMEMO_KEY or a managed secret store; never share or commit this file.`);
}

// Save credential helper. Every caller must prove explicit consent or carry forward recorded consent.
export async function saveToken(token, details = {}, { allowPlaintext = false, warn = false } = {}) {
  if (isSurrogateToken(token)) {
    throw new Error('Refusing to persist Meta Muse surrogate token to disk. Surrogate tokens are dynamically managed by Meta Muse.');
  }
  if (isOpenClawSentinel(token) || looksLikeOpenClawSentinel(token)) {
    throw new Error('Refusing to persist OpenClaw sentinel token to disk. Sentinels are dynamic and managed by OpenClaw.');
  }
  if (!allowPlaintext) {
    throw new Error(`Refusing unencrypted credential storage without --allow-plaintext. Prefer XMEMO_KEY.`);
  }
  if (warn) warnPlaintextStorage();
  const activeCredPath = getCredentialsPath();
  const {
    token: _discardToken,
    created_at: _discardCreatedAt,
    storage: _discardStorage,
    plaintext_storage_consent: _discardConsent,
    plaintext_storage_consent_at: _discardConsentAt,
    claim_code: _discardClaimCode,
    ...safeDetails
  } = details;
  if (typeof safeDetails.origin === 'string' && safeDetails.origin) {
    registerBoundTokenOrigin(token, safeDetails.origin);
  }
  const data = JSON.stringify({
    token,
    created_at: new Date().toISOString(),
    credential_type: 'formal',
    ...safeDetails,
    storage: PLAINTEXT_STORAGE,
    plaintext_storage_consent: true,
    plaintext_storage_consent_at: new Date().toISOString(),
  }, null, 2);
  await writeSecureStateFile(activeCredPath, `${data}\n`);
}

export async function getInstallationFingerprint() {
  const activeRegPath = getRegistrationPath();
  try {
    const data = JSON.parse(await fs.readFile(activeRegPath, 'utf8'));
    if (typeof data.installation_fingerprint === 'string' && data.installation_fingerprint) {
      return data.installation_fingerprint;
    }
  } catch {
    // Create a non-secret stable ID below when no local registration file exists.
  }

  const installation_fingerprint = randomUUID();
  await writeSecureStateFile(activeRegPath, `${JSON.stringify({ installation_fingerprint, created_at: new Date().toISOString() }, null, 2)}\n`);
  return installation_fingerprint;
}

export function printMemoryResults(result, compact) {
  const results = extractList(result);
  if (results.length === 0) {
    console.log('No matching memories found.');
    return;
  }
  results.forEach((item, index) => {
    console.log(`[${index + 1}] ID: ${sanitizeTerminalText(item?.id || item?.memory_id || '(unknown)')} | Path: ${sanitizeTerminalText(item?.path || '(unknown)')}`);
    console.log(`Content: ${formatMemoryContent(item?.content, compact)}`);
    if (item?.next_command) {
      console.log(`Full document: ${sanitizeTerminalText(item.next_command)}`);
    } else if (isDocumentStub(item) && !item?.expanded) {
      const id = item?.id || item?.memory_id || '';
      console.log(`Full document: node scripts/xmemo-skill.mjs read --id ${sanitizeTerminalText(id)}`);
    }
    console.log('---');
  });
}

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
      };
      await saveToken(credential.token, pending, { allowPlaintext, warn: options.allowPlaintext && !credential.plaintext_storage_consent });
      if (options.json) {
        console.log(safeJson(data));
      } else {
        console.error('Your human account has a pending bind confirmation. Run "auth claim-confirm" to finish the formal-token handoff. Do not share the bind URL or confirmation value.');
      }
      const exitCode = exitCodeForErrorCode(data?.error?.code) ?? exitCodeForHttpStatus(res.statusCode);
      process.exit(exitCode);
    }
    const resolved = resolveRestFailure(data, res.statusCode, res.headers, safeJson(data));
    const reqId = extractRequestId(data);
    if (options.json) {
      const errorObj = { code: resolved.code, message: resolved.message };
      if (reqId) errorObj.request_id = reqId;
      console.log(safeJson({ ok: false, error: errorObj }));
    } else {
      const reqSuffix = reqId ? ` (request_id: ${reqId})` : '';
      console.error(`Temporary ${command} failed: ${resolved.message} (Code: ${resolved.code})${reqSuffix}`);
    }
    if (resolved.exitCode === EXIT_CODE.AUTH_ERROR && (!options || !options.json)) {
      printAuthErrorHint(credential);
    }
    process.exit(resolved.exitCode);
  }

  if (command === 'recall' || command === 'search') {
    const list = extractList(data.result || data);
    await processDocumentStubs(list, {
      expandDocuments: flags['expand-documents'] || flags.expand_documents,
      baseUrl: options.baseUrl,
      token: credential.token,
      timeoutMs: options.timeoutMs,
      flags,
    });
  }

  if (options.json) {
    return flushJsonAndExit(data, EXIT_CODE.SUCCESS);
  }

  if (command === 'remember') {
    console.log(`✅ Saved to temporary XMemo memory.\nID: ${sanitizeTerminalText(extractId(data.result || data))}`);
  } else {
    printMemoryResults(data.result || data, options.compact);
  }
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
    const allowPlaintext = plaintextStorageAllowed(options, credential);
    await saveToken(data.formal_token, { credential_type: 'formal', agent_id: credential.agent_id }, {
      allowPlaintext,
      warn: options.allowPlaintext && !credential.plaintext_storage_consent,
    });
    console.log('✅ Formal XMemo credential received and stored in the explicitly approved user credential file. Temporary access has been replaced.');
    return data;
  }
  if (options.json) {
    console.log(safeJson(data));
  } else {
    console.log(`Claim status: ${sanitizeTerminalText(data.status || 'unknown')}`);
  }
  return data;
}
