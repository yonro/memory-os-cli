import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

import {
  API_KEY_ENV_VAR,
  LEGACY_TOKEN_ENV_VAR,
  TOKEN_ENV_VAR
} from './constants.js';
import { UsageError } from './errors.js';
import { writeLine } from './io.js';

export const SECRET_ENV_VARS = Object.freeze([
  TOKEN_ENV_VAR,
  API_KEY_ENV_VAR,
  LEGACY_TOKEN_ENV_VAR,
  'XMEMO_TOKEN',
  'XMEMO_API_KEY',
  'XMEMO_PROXY_TOKEN'
]);

export function sanitizeSubprocessEnv(env = process.env) {
  const sanitized = { ...(env ?? {}) };
  for (const key of Object.keys(sanitized)) {
    const upper = key.toUpperCase();
    if (SECRET_ENV_VARS.some((secret) => secret.toUpperCase() === upper)) {
      delete sanitized[key];
    }
  }
  return sanitized;
}

export function sanitizeTerminalText(value, maxLength = 400) {
  const cleaned = String(value ?? '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[\u0000-\u001f\u007f-\u009f]/gu, ' ')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]')
    .replace(/\s+/gu, ' ')
    .trim();
  return maxLength > 0 ? cleaned.slice(0, maxLength) : cleaned;
}

export function npmExecutable(platform = os.platform()) {
  return platform === 'win32' ? 'npm.cmd' : 'npm';
}

export function resolveWindowsCommand(command, args, env = process.env) {
  if (/[\r\n\0]/.test(command) || args.some((arg) => /[\r\n\0]/.test(String(arg)))) {
    throw new UsageError('Subprocess arguments must not contain control characters or newlines.');
  }

  const lowerCmd = path.basename(command).toLowerCase();
  if (lowerCmd === 'npm' || lowerCmd === 'npm.cmd') {
    const nodeDir = path.dirname(process.execPath);
    const npmExecPath = env?.npm_execpath && /\.(?:c|m)?js$/i.test(env.npm_execpath) ? env.npm_execpath : null;
    const candidates = [
      npmExecPath,
      path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      path.join(nodeDir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      env?.APPDATA ? path.join(env.APPDATA, 'npm', 'node_modules', 'npm', 'bin', 'npm-cli.js') : null,
      env?.ProgramFiles ? path.join(env.ProgramFiles, 'nodejs', 'node_modules', 'npm', 'bin', 'npm-cli.js') : null
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return { command: process.execPath, args: [candidate, ...args], options: { shell: false } };
      }
    }
  }

  const pathVar = env?.Path ?? env?.PATH ?? process.env.Path ?? process.env.PATH ?? '';
  const pathDirs = pathVar.split(path.delimiter).filter(Boolean);
  const hasExt = Boolean(path.extname(command));
  const hasSep = command.includes('\\') || command.includes('/');

  const probeFile = (base) => {
    if (hasExt) {
      return existsSync(base) ? base : null;
    }
    for (const ext of ['.exe', '.com', '.cmd', '.bat']) {
      if (existsSync(`${base}${ext}`)) {
        return `${base}${ext}`;
      }
    }
    return existsSync(base) ? base : null;
  };

  let resolved = null;
  if (hasSep || path.isAbsolute(command)) {
    resolved = probeFile(command);
  } else {
    for (const dir of pathDirs) {
      const hit = probeFile(path.join(dir, command));
      if (hit) {
        resolved = hit;
        break;
      }
    }
  }

  const target = resolved ?? command;
  const ext = path.extname(target).toLowerCase();
  if (ext === '.cmd' || ext === '.bat') {
    const quoteCmdArg = (val) => {
      const s = String(val);
      if (/["&|<>^()%!]/.test(s)) {
        throw new UsageError('Refusing unsafe shell metacharacters in Windows batch command argument.');
      }
      if (s.length > 0 && !/\s/.test(s)) return s;
      const escaped = s.replace(/(\\+)$/, '$1$1');
      return `"${escaped}"`;
    };
    const comspec = env?.ComSpec || process.env.ComSpec || 'cmd.exe';
    const cmdLine = `"${quoteCmdArg(target)} ${args.map(quoteCmdArg).join(' ')}"`;
    return {
      command: comspec,
      args: ['/d', '/s', '/c', cmdLine],
      options: { shell: false, windowsVerbatimArguments: true }
    };
  }

  return { command: target, args, options: { shell: false } };
}

export async function spawnSafeProcess(command, args, io = {}, { stream = false, cwd, env, allowSecretEnv = false } = {}) {
  const customSpawn = io?.spawn && io.spawn !== spawn ? io.spawn : null;
  const baseEnv = env ?? io?.env ?? process.env;
  const childEnv = allowSecretEnv ? { ...baseEnv } : sanitizeSubprocessEnv(baseEnv);
  const childCwd = cwd ?? io?.cwd ?? process.cwd();

  let execCommand = command;
  let execArgs = args;
  let extraOptions = { shell: false };

  if (!customSpawn && os.platform() === 'win32') {
    const resolved = resolveWindowsCommand(command, args, childEnv);
    execCommand = resolved.command;
    execArgs = resolved.args;
    extraOptions = resolved.options;
  }

  const spawnFn = customSpawn ?? spawn;
  return await new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnFn(execCommand, execArgs, {
        cwd: childCwd,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...extraOptions
      });
    } catch (error) {
      return reject(error);
    }
    let stdout = '';
    let stderr = '';
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    child.stdout?.on('data', (chunk) => {
      const text = typeof chunk === 'string' ? chunk : stdoutDecoder.write(chunk);
      stdout += text;
      if (stream && text) {
        io?.stdout?.write?.(text);
      }
    });
    child.stderr?.on('data', (chunk) => {
      const text = typeof chunk === 'string' ? chunk : stderrDecoder.write(chunk);
      stderr += text;
      if (stream && text) {
        io?.stderr?.write?.(text);
      }
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      const outTail = stdoutDecoder.end();
      const errTail = stderrDecoder.end();
      if (outTail) {
        stdout += outTail;
        if (stream) io?.stdout?.write?.(outTail);
      }
      if (errTail) {
        stderr += errTail;
        if (stream) io?.stderr?.write?.(errTail);
      }
      // A child killed by a signal reports code === null; that is a failure,
      // not a clean exit.
      resolve({ code: code ?? (signal ? 1 : 0), stdout, stderr, ...(signal ? { signal } : {}) });
    });
  });
}

export async function runProcess(command, args, io, { stream = true, cwd, env, allowSecretEnv = false } = {}) {
  return await spawnSafeProcess(command, args, io, { stream, cwd, env, allowSecretEnv });
}

export async function atomicWriteFile(filePath, content, { mode = 0o600, rejectSymlink = true, followSymlink = false, preserveExistingMode = false } = {}) {
  let resolved = path.resolve(filePath);
  if (followSymlink) {
    try {
      resolved = await fs.realpath(resolved);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        const lstat = await fs.lstat(resolved).catch(() => null);
        if (lstat?.isSymbolicLink()) {
          throw new UsageError(`Refusing to write through broken symbolic link: ${filePath}`);
        }
      }
    }
  }
  const parentDir = path.dirname(resolved);
  await fs.mkdir(parentDir, { recursive: true, mode: 0o700 });

  let targetMode = mode;
  try {
    const existingStat = await fs.lstat(resolved);
    if (existingStat.isSymbolicLink() && (rejectSymlink || !followSymlink)) {
      throw new UsageError(`Refusing to overwrite symbolic link: ${filePath}`);
    }
    if (preserveExistingMode && typeof existingStat.mode === 'number') {
      targetMode = existingStat.mode & 0o777;
    }
  } catch (error) {
    if (error instanceof UsageError) throw error;
    if (error?.code !== 'ENOENT') throw error;
  }

  const tmpName = `.${path.basename(resolved)}.xmemo-tmp-${process.pid}-${crypto.randomUUID()}`;
  const tmpPath = path.join(parentDir, tmpName);
  try {
    await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode: targetMode, flag: 'wx' });
    await bestEffortChmod(tmpPath, targetMode);
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.rename(tmpPath, resolved);
        break;
      } catch (renameErr) {
        const transientWinLock = process.platform === 'win32'
          && (renameErr?.code === 'EPERM' || renameErr?.code === 'EACCES' || renameErr?.code === 'EBUSY');
        if (!transientWinLock || attempt >= 4) {
          throw renameErr;
        }
        await sleep(15 * (2 ** attempt));
      }
    }
    await bestEffortChmod(resolved, targetMode);
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function waitForShutdown(server, io) {
  await new Promise((resolve) => {
    let resolved = false;
    const finish = async () => {
      if (resolved) {
        return;
      }
      resolved = true;
      await closeServer(server);
      resolve();
    };
    const onSigint = () => {
      writeLine(io.stdout, 'Shutting down XMemo MCP proxy...');
      void finish();
    };
    process.once('SIGINT', onSigint);
    process.once('SIGTERM', onSigint);
    server.once('close', () => {
      process.off('SIGINT', onSigint);
      process.off('SIGTERM', onSigint);
      if (!resolved) {
        resolved = true;
        resolve();
      }
    });
  });
}

export async function closeServer(server) {
  server.closeAllConnections?.();
  await new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

export async function readAll(stream, maxBytes = 10 * 1024 * 1024) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    totalBytes += buf.byteLength;
    if (maxBytes > 0 && totalBytes > maxBytes) {
      throw new UsageError(`Input stream exceeded maximum allowed size of ${maxBytes} bytes.`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function readTextIfExists(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return '';
    }
    throw error;
  }
}

export function stripJsonc(input) {
  let out = '';
  let i = 0;
  const len = input.length;
  let inString = false;

  while (i < len) {
    const ch = input[i];
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += input[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && input[i + 1] === '/') {
      i += 2;
      while (i < len && input[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && input[i + 1] === '*') {
      i += 2;
      while (i + 1 < len && !(input[i] === '*' && input[i + 1] === '/')) {
        if (input[i] === '\n') out += '\n';
        i += 1;
      }
      if (i + 1 >= len) {
        throw new SyntaxError('Unterminated block comment in JSONC');
      }
      i += 2;
      continue;
    }
    if (ch === ',') {
      let lookahead = i + 1;
      while (lookahead < len) {
        const next = input[lookahead];
        if (next === ' ' || next === '\t' || next === '\r' || next === '\n') {
          lookahead += 1;
          continue;
        }
        if (next === '/' && input[lookahead + 1] === '/') {
          lookahead += 2;
          while (lookahead < len && input[lookahead] !== '\n') lookahead += 1;
          continue;
        }
        if (next === '/' && input[lookahead + 1] === '*') {
          lookahead += 2;
          while (lookahead + 1 < len && !(input[lookahead] === '*' && input[lookahead + 1] === '/')) {
            lookahead += 1;
          }
          if (lookahead + 1 < len) lookahead += 2;
          continue;
        }
        break;
      }
      if (input[lookahead] === '}' || input[lookahead] === ']') {
        i += 1;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function hasJsoncComments(input) {
  let inString = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '/' && (input[i + 1] === '/' || input[i + 1] === '*')) {
      return true;
    }
  }
  return false;
}

// Rewriting a JSONC file through JSON.stringify drops its comments. Keep the
// original next to it so that information is recoverable.
export async function backupJsoncSource(filePath, existing) {
  if (typeof existing !== 'string' || !hasJsoncComments(existing)) return null;
  const backupPath = `${filePath}.bak`;
  try {
    await atomicWriteFile(backupPath, existing, { mode: 0o600 });
    return backupPath;
  } catch {
    return null;
  }
}

export function parseJsonConfig(content, configPath, { allowJsonc = false } = {}) {
  try {
    const clean = content.charCodeAt(0) === 0xFEFF ? content.slice(1) : content;
    const normalized = allowJsonc ? stripJsonc(clean) : clean;
    return JSON.parse(normalized, (key, val) => (key === '__proto__' ? undefined : val));
  } catch (error) {
    throw new UsageError(`Invalid JSON in ${configPath}: ${error.message}`);
  }
}

export async function bestEffortChmod(filePath, mode) {
  try {
    await fs.chmod(filePath, mode);
  } catch {
    // Windows and managed environments may ignore POSIX chmod.
  }
}

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function escapeTomlString(value) {
  return String(value ?? '').replace(/[\\"\u0000-\u001f\u007f]/g, (ch) => {
    switch (ch) {
      case '\\': return '\\\\';
      case '"': return '\\"';
      case '\b': return '\\b';
      case '\t': return '\\t';
      case '\n': return '\\n';
      case '\f': return '\\f';
      case '\r': return '\\r';
      default: return `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
    }
  });
}

export function unescapeTomlString(value) {
  return String(value ?? '').replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|["\\btnfr])/g, (_, seq) => {
    if (seq === '"') return '"';
    if (seq === '\\') return '\\';
    if (seq === 'b') return '\b';
    if (seq === 't') return '\t';
    if (seq === 'n') return '\n';
    if (seq === 'f') return '\f';
    if (seq === 'r') return '\r';
    if (seq.startsWith('u') || seq.startsWith('U')) {
      const cp = Number.parseInt(seq.slice(1), 16);
      if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        throw new UsageError(`Invalid Unicode scalar escape \\${seq} in TOML string.`);
      }
      return String.fromCodePoint(cp);
    }
    return seq;
  });
}

export function escapeRegExp(value) {
  return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export function userHome(env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    return env?.USERPROFILE || env?.HOME || os.homedir();
  }
  return env?.HOME || env?.USERPROFILE || os.homedir();
}

export function normalizeComparePath(filePath, platform = process.platform) {
  const resolved = path.resolve(filePath);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export async function assertRealAncestorWithinRoot(targetPath, rootDir, label = 'target path') {
  let realRoot = path.resolve(rootDir);
  try {
    realRoot = await fs.realpath(realRoot);
  } catch {}
  const normRoot = normalizeComparePath(realRoot);

  let probe = path.resolve(targetPath);
  const tailSegments = [];
  while (true) {
    try {
      const realProbe = await fs.realpath(probe);
      const effectiveTarget = tailSegments.length > 0
        ? path.join(realProbe, ...tailSegments.reverse())
        : realProbe;
      const normEffective = normalizeComparePath(effectiveTarget);
      if (normEffective !== normRoot && !normEffective.startsWith(normRoot + path.sep)) {
        throw new UsageError(`Refusing ${label} outside workspace via symbolic link: ${targetPath}`);
      }
      return effectiveTarget;
    } catch (error) {
      if (error instanceof UsageError) throw error;
      const parent = path.dirname(probe);
      if (parent === probe) break;
      tailSegments.push(path.basename(probe));
      probe = parent;
    }
  }
  return path.resolve(targetPath);
}

export function isRepo(cwd, env = process.env, markerDir = null) {
  if (!cwd) return false;
  let resolvedCwd = path.resolve(cwd);
  let resolvedHome = path.resolve(userHome(env));
  try {
    resolvedCwd = realpathSync(resolvedCwd);
  } catch {}
  try {
    resolvedHome = realpathSync(resolvedHome);
  } catch {}
  if (normalizeComparePath(resolvedCwd) === normalizeComparePath(resolvedHome)) {
    return existsSync(path.join(cwd, '.git'));
  }
  if (markerDir && existsSync(path.join(cwd, markerDir))) {
    return true;
  }
  return existsSync(path.join(cwd, '.git')) || existsSync(path.join(cwd, 'package.json'));
}

export function isDeepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    return a.every((val, idx) => isDeepEqual(val, b[idx]));
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => Object.prototype.hasOwnProperty.call(b, k) && isDeepEqual(a[k], b[k]));
}
