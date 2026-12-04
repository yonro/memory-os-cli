import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  credentialsPath,
  getCredentialsPath,
  getRegistrationPath,
  resolveSkillHome,
  PLAINTEXT_STORAGE,
  EXIT_CODE,
} from './core.mjs';

import {
  sanitizeTerminalText,
  formatMemoryContent,
  extractList,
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

import { isDocumentStub } from './document-stub.mjs';

export { warnedCredentialOrigins, isSurrogateToken, isOpenClawSentinel, looksLikeOpenClawSentinel };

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
    if (!(err instanceof VaultKeyError && (err.code === 'unavailable' || err.code === 'missing'))) {
      console.error(`⚠️ Meta Muse vault error: ${describeError(err)}`);
    }
  }
  const activeCredPath = getCredentialsPath();
  try {
    const parsed = JSON.parse(await fs.readFile(activeCredPath, 'utf8'));
    if (!parsed.token) return null;
    if ((parsed.storage !== PLAINTEXT_STORAGE && parsed.storage_type !== PLAINTEXT_STORAGE) || parsed.plaintext_storage_consent !== true) {
      console.error(`⚠️ Legacy plaintext XMemo credential detected at ${activeCredPath}. Rotate it with XMEMO_KEY, or explicitly recreate it with --allow-plaintext.`);
    }
    if (typeof parsed.origin === 'string' && parsed.origin) {
      registerBoundTokenOrigin(parsed.token, parsed.origin);
    }
    return parsed;
  } catch {
    try {
      const env = process.env;
      const cliRoot = env.XMEMO_CONFIG_HOME
        || env.MEMORY_OS_CONFIG_HOME
        || (process.platform === 'win32' && env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'XMemo', 'CLI') : null)
        || (env.XDG_CONFIG_HOME ? path.join(env.XDG_CONFIG_HOME, 'xmemo') : path.join(resolveSkillHome(env), '.config', 'xmemo'));
      const cliData = JSON.parse(await fs.readFile(path.join(cliRoot, 'credentials.json'), 'utf8'));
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
  } catch {}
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

export async function saveToken(token, details = {}, { allowPlaintext = false, warn = false } = {}) {
  if (isSurrogateToken(token)) {
    throw new Error('Refusing to persist Meta Muse surrogate token to disk. Surrogate tokens are dynamically managed by Meta Muse.');
  }
  if (isOpenClawSentinel(token) || looksLikeOpenClawSentinel(token)) {
    throw new Error('Refusing to persist OpenClaw sentinel token to disk. Sentinels are dynamic and managed by OpenClaw.');
  }
  if (!allowPlaintext) {
    throw new Error('Refusing unencrypted credential storage without --allow-plaintext. Prefer XMEMO_KEY.');
  }
  if (warn) warnPlaintextStorage();
  const {
    token: _t,
    created_at: _c,
    storage: _s,
    plaintext_storage_consent: _p,
    plaintext_storage_consent_at: _pa,
    claim_code: _cc,
    ...safeDetails
  } = details;
  if (typeof safeDetails.origin === 'string' && safeDetails.origin) {
    registerBoundTokenOrigin(token, safeDetails.origin);
  }
  const now = new Date().toISOString();
  const data = JSON.stringify({
    token,
    created_at: now,
    credential_type: 'formal',
    ...safeDetails,
    storage: PLAINTEXT_STORAGE,
    plaintext_storage_consent: true,
    plaintext_storage_consent_at: now,
  }, null, 2);
  await writeSecureStateFile(getCredentialsPath(), `${data}\n`);
}

export async function getInstallationFingerprint() {
  const activeRegPath = getRegistrationPath();
  try {
    const data = JSON.parse(await fs.readFile(activeRegPath, 'utf8'));
    if (typeof data.installation_fingerprint === 'string' && data.installation_fingerprint) {
      return data.installation_fingerprint;
    }
  } catch {}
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
      console.log(`Full document: node scripts/xmemo-skill.mjs read --id ${sanitizeTerminalText(item?.id || item?.memory_id || '')}`);
    }
    console.log('---');
  });
}
