import {
  DEFAULT_BASE_URL, DEFAULT_TIMEOUT_MS, MAX_STATE_TTL_SECONDS, MAX_MEMORY_CONTENT_BYTES,
  COMMAND_FLAGS, AUTH_FLAGS, parseStrictBoolean, parsePositiveInteger,
  parseIntegerInRange, parseJsonObject,
} from './core.mjs';
import { outputContentTooLarge } from './api.mjs';
import { readStdin, readStdinContent, readBoundedFile } from './bounded-read.mjs';
import { normalizeTimeFilterAliases, validateTimeFilters } from './time-filters.mjs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BOOL_FLAGS = new Set([
  'json', 'terminal', 'no-json', 'plain', 'verify', 'compact', 'help', 'version',
  'check', 'allow-plaintext', 'from-stdin', 'anonymous', 'revoke-environment-token',
  'expand-documents', 'expand_documents', 'if-unset', 'if_unset', 'latest',
]);

export function isStdoutTty() {
  const env = process.env;
  if (['1', 'true'].includes(env.XMEMO_FORCE_TTY)) return true;
  if (['0', 'false'].includes(env.XMEMO_FORCE_TTY)) return false;
  if (env.XMEMO_OUTPUT_MODE === 'terminal') return true;
  if (env.XMEMO_OUTPUT_MODE === 'json') return false;
  return Boolean(process.stdout?.isTTY);
}

export function rejectBooleanValue(key, inlineValue) {
  if (inlineValue !== undefined) throw new Error(`--${key} does not accept a value; pass it as a bare flag.`);
}

export function readOptionValue(args, index, key, inlineValue) {
  if (inlineValue !== undefined) {
    if (!inlineValue) throw new Error(`--${key} requires a value.`);
    return { value: inlineValue, index };
  }
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`--${key} requires a value.`);
  return { value, index: index + 1 };
}

export function parseArgs(args) {
  const options = {
    json: false, terminal: false,
    baseUrl: process.env.XMEMO_BASE_URL || DEFAULT_BASE_URL,
    timeoutMs: process.env.XMEMO_TIMEOUT_MS || String(DEFAULT_TIMEOUT_MS),
    verify: false, compact: false, help: false, version: false, check: false,
    allowPlaintext: false, anonymous: false, revokeEnvironmentToken: false,
  };
  const positionals = [];
  const flags = {};
  let explicitJson = false;
  let explicitTerminal = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const rawKey = arg.slice(2);
      const eq = rawKey.indexOf('=');
      const key = eq === -1 ? rawKey : rawKey.slice(0, eq);
      const inlineValue = eq === -1 ? undefined : rawKey.slice(eq + 1);
      if (BOOL_FLAGS.has(key)) {
        rejectBooleanValue(key, inlineValue);
        if (key === 'json') explicitJson = true;
        else if (['terminal', 'no-json', 'plain'].includes(key)) explicitTerminal = true;
        else if (key === 'from-stdin' || key === 'latest') flags[key] = true;
        else if (key === 'check') { options.check = true; flags.check = true; }
        else if (key === 'expand-documents' || key === 'expand_documents') {
          flags['expand-documents'] = true; flags.expand_documents = true;
        } else if (key === 'if-unset' || key === 'if_unset') {
          flags['if-unset'] = true; flags.if_unset = true;
        } else if (key === 'allow-plaintext') options.allowPlaintext = true;
        else if (key === 'revoke-environment-token') options.revokeEnvironmentToken = true;
        else options[key] = true;
      } else if (key === 'confirm') {
        if (inlineValue !== undefined) flags.confirm = parseStrictBoolean(inlineValue, '--confirm');
        else if (args[i + 1] === 'true' || args[i + 1] === 'false') flags.confirm = args[++i] === 'true';
        else flags.confirm = true;
      } else if (key === 'base-url' || key === 'timeout-ms') {
        const parsed = readOptionValue(args, i, key, inlineValue);
        options[key === 'base-url' ? 'baseUrl' : 'timeoutMs'] = parsed.value;
        i = parsed.index;
      } else {
        const parsed = readOptionValue(args, i, key, inlineValue);
        if (flags[key] !== undefined && (key === 'content' || key === 'file')) {
          throw new Error(`Cannot specify multiple --${key} options.`);
        }
        flags[key] = parsed.value;
        i = parsed.index;
      }
    } else if (arg.startsWith('-')) {
      const key = arg.slice(1);
      if (key === 'j') explicitJson = true;
      else if (key === 't') explicitTerminal = true;
      else if (key === 'v') options.verify = true;
      else if (key === 'h') options.help = true;
      else throw new Error(`Unknown short option: -${key}`);
    } else positionals.push(arg);
  }

  if (explicitJson && explicitTerminal) throw new Error('Cannot specify both --json and --terminal.');
  if (explicitJson) options.json = true;
  else if (explicitTerminal) { options.json = false; options.terminal = true; }
  else options.json = !isStdoutTty();

  return { command: positionals[0], subcommand: positionals[1], positionals, options, flags };
}

export function validateCommandInput(command, subcommand, positionals, options, flags) {
  normalizeTimeFilterAliases(command, flags);
  const expectedPositionals = command === 'auth' ? 2 : 1;
  if (positionals.length > expectedPositionals) {
    throw new Error(`Unexpected positional argument: ${positionals[expectedPositionals]}`);
  }
  if (options.anonymous && command !== 'doctor') throw new Error('--anonymous is supported only by doctor.');
  if (options.revokeEnvironmentToken && command !== 'logout') throw new Error('--revoke-environment-token is supported only by logout.');

  const allowedFlags = command === 'auth' ? AUTH_FLAGS[subcommand] || new Set() : COMMAND_FLAGS[command] || new Set();
  for (const key of Object.keys(flags)) {
    if (/^(token|api[-_]?key|bearer|authorization|cookie|secret|password|passwd|credential|client[-_]?secret|refresh[-_]?token|access[-_]?token|private[-_]?key|xmemo[-_]?key)$/i.test(key) && key !== 'from-stdin') {
      throw new Error(`Refusing sensitive command-line option --${key}. Use XMEMO_KEY or --from-stdin where documented.`);
    }
    if (!allowedFlags.has(key)) throw new Error(`Unknown option for ${command}${subcommand ? ` ${subcommand}` : ''}: --${key}`);
  }

  validateTimeFilters(command, flags);

  if (command === 'relationships' || command === 'dream-digest') {
    for (const key of ['id', 'cursor']) {
      if (flags[key] !== undefined && !UUID_PATTERN.test(String(flags[key]))) {
        throw new Error(`--${key} must be a UUID.`);
      }
    }
  }

  if (command === 'dream-digest' && flags.id !== undefined && flags.latest) {
    throw new Error('Cannot specify both --id and --latest.');
  }

  const required = {
    read: ['id'], relationships: ['id'], update: ['id'], forget: ['id'], restore: ['id'], remember: ['content|file'],
    recall: ['query'], search: ['query'], 'recall-context': ['query'],
    'knowledge-search': ['query'], 'search-knowledge': ['query'],
    'todo-add': ['content'], 'todo-done': ['id|todo_id'], 'expense-add': ['item', 'amount'], 'expense-delete': ['id'], 'ledger-delete': ['id'],
    'cloud-skill-show': ['id|slug'], 'cloud-skill-render': ['id|slug'],
  };
  for (const requirement of required[command] || []) {
    const alternatives = requirement.split('|');
    if (!alternatives.some((key) => flags[key] !== undefined && String(flags[key]).trim())) {
      throw new Error(`${command} requires --${alternatives.join(' or --')}.`);
    }
  }

  if (command === 'update') {
    const rawMemoryType = flags['memory-type'] !== undefined ? flags['memory-type'] : flags.memory_type;
    if (rawMemoryType !== undefined) {
      if (!String(rawMemoryType).trim()) {
        throw new Error('--memory-type must be a non-empty string.');
      }
      flags.memory_type = String(rawMemoryType).trim();
      delete flags['memory-type'];
    }
    const updateKeys = ['content', 'path', 'metadata', 'bucket', 'scope', 'memory_type'];
    if (!updateKeys.some((k) => flags[k] !== undefined)) {
      throw new Error('update requires at least one of --content, --path, --metadata, --memory-type, --bucket, or --scope.');
    }
  }

  if (command === 'knowledge-search' || command === 'search-knowledge') {
    if (String(flags.query).length > 500) {
      throw new Error('--query must be at most 500 characters.');
    }
    if (flags.mode !== undefined && !['rrf', 'hybrid', 'lexical', 'semantic'].includes(String(flags.mode))) {
      throw new Error('--mode must be one of: rrf, hybrid, lexical, semantic.');
    }
    if (flags.alpha !== undefined) {
      const alpha = Number(flags.alpha);
      if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
        throw new Error('--alpha must be a number between 0 and 1.');
      }
      flags.alpha = alpha;
    }
    if (flags.k !== undefined) {
      flags.k = parseIntegerInRange(flags.k, '--k', 1, 1000);
    }
  }

  if (command === 'remember' && flags.content !== undefined && flags.file !== undefined) {
    throw new Error('Cannot specify both --content and --file.');
  }

  if (['cloud-skill-show', 'cloud-skill-render'].includes(command) && flags.id !== undefined && flags.slug !== undefined) {
    throw new Error('Cannot specify both --id and --slug.');
  }

  const maxLimit = command === 'read' ? 1_000_000 : (command === 'dream-feed' ? 200 : 100);
  if (flags.limit !== undefined) flags.limit = parsePositiveInteger(flags.limit, '--limit', maxLimit);
  if (flags['top-n'] !== undefined || flags.top_n !== undefined) {
    const rawVal = flags['top-n'] !== undefined ? flags['top-n'] : flags.top_n;
    const parsed = parseIntegerInRange(rawVal, '--top-n', 1, 200);
    flags['top-n'] = parsed;
    flags.top_n = parsed;
  }
  if (flags.offset !== undefined) flags.offset = parseIntegerInRange(flags.offset, '--offset', 0, Number.MAX_SAFE_INTEGER);
  for (const key of ['max_items', 'max_tokens']) {
    if (flags[key] !== undefined) flags[key] = parsePositiveInteger(flags[key], `--${key}`, key === 'max_items' ? 100 : 50_000);
  }
  if (flags.ttl_seconds !== undefined) {
    flags.ttl_seconds = parseIntegerInRange(flags.ttl_seconds, '--ttl_seconds', 0, command.startsWith('restart-') ? MAX_STATE_TTL_SECONDS : 604_800);
  }
  if (flags.metadata !== undefined) flags.metadata = parseJsonObject(flags.metadata, '--metadata');
  for (const b of ['explain', 'prefer_working', 'include_knowledge', 'restore_state', 'record_restore_event']) {
    if (flags[b] !== undefined) flags[b] = parseStrictBoolean(flags[b], `--${b}`);
  }
  for (const key of ['timeline_limit', 'reminder_limit', 'decision_limit']) {
    if (flags[key] !== undefined) flags[key] = parseIntegerInRange(flags[key], `--${key}`, 0, 100);
  }
  if (flags.months !== undefined) flags.months = parsePositiveInteger(flags.months, '--months', 24);
  if (flags.month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(flags.month))) {
    throw new Error('--month must be formatted as YYYY-MM.');
  }
  for (const m of ['min-amount', 'max-amount']) {
    if (flags[m] !== undefined && (!Number.isFinite(Number(flags[m])) || Number(flags[m]) < 0)) {
      throw new Error(`--${m} must be a finite non-negative number.`);
    }
  }
  if (flags['min-amount'] !== undefined && flags['max-amount'] !== undefined
      && Number(flags['min-amount']) > Number(flags['max-amount'])) {
    throw new Error('--min-amount must not exceed --max-amount.');
  }
  if (flags.threshold !== undefined) {
    const threshold = Number(flags.threshold);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
      throw new Error('--threshold must be a number between 0 and 1.');
    }
  }
  if (flags.amount !== undefined && !Number.isFinite(Number(flags.amount))) {
    throw new Error('--amount must be numeric.');
  }
}

export {
  readStdin,
  readStdinContent,
  readBoundedFile,
};

export async function resolveCommandInputs(command, flags, options = {}) {
  if (command === 'remember') {
    if (flags.file !== undefined) {
      const content = await readBoundedFile(flags.file, options);
      if (content === null) return;
      flags.content = content;
      delete flags.file;
    } else if (flags.content === '-') {
      flags.content = await readStdinContent(options);
    } else if (flags.content !== undefined && Buffer.byteLength(String(flags.content), 'utf8') > MAX_MEMORY_CONTENT_BYTES) {
      outputContentTooLarge(`Memory content exceeds maximum limit of ${MAX_MEMORY_CONTENT_BYTES} bytes.`, options);
      return;
    }
    if (flags.content === undefined || !String(flags.content).trim()) {
      throw new Error('remember content must not be empty.');
    }
  } else if (command === 'update' && flags.content !== undefined) {
    if (Buffer.byteLength(String(flags.content), 'utf8') > MAX_MEMORY_CONTENT_BYTES) {
      outputContentTooLarge(`Memory content exceeds maximum limit of ${MAX_MEMORY_CONTENT_BYTES} bytes.`, options);
    }
  }
}
