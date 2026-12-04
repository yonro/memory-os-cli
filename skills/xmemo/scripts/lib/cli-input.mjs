import {
  DEFAULT_BASE_URL, DEFAULT_TIMEOUT_MS, MAX_STATE_TTL_SECONDS, MAX_MEMORY_CONTENT_BYTES,
  COMMAND_FLAGS, AUTH_FLAGS, parseStrictBoolean, parsePositiveInteger,
  parseIntegerInRange, parseJsonObject,
} from './core.mjs';
import { outputContentTooLarge } from './api.mjs';
import { readStdin, readStdinContent, readBoundedFile } from './bounded-read.mjs';
import { normalizeTimeFilterAliases, validateTimeFilters } from './time-filters.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENSITIVE_RE = /^(token|api[-_]?key|bearer|authorization|cookie|secret|password|passwd|credential|client[-_]?secret|refresh[-_]?token|access[-_]?token|private[-_]?key|xmemo[-_]?key)$/i;
const BOOL_FLAGS = new Set([
  'json', 'terminal', 'no-json', 'plain', 'verify', 'compact', 'help', 'version',
  'check', 'allow-plaintext', 'from-stdin', 'anonymous', 'revoke-environment-token',
  'expand-documents', 'expand_documents', 'if-unset', 'if_unset', 'latest',
]);
const REQUIRED_FLAGS = {
  read: ['id'], relationships: ['id'], update: ['id'], forget: ['id'], restore: ['id'], remember: ['content|file'],
  recall: ['query'], search: ['query'], 'recall-context': ['query'],
  'knowledge-search': ['query'], 'search-knowledge': ['query'],
  'todo-add': ['content'], 'todo-done': ['id|todo_id'], 'expense-add': ['item', 'amount'], 'expense-delete': ['id'], 'ledger-delete': ['id'],
  'cloud-skill-show': ['id|slug'], 'cloud-skill-render': ['id|slug'],
};

const DEC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const parseDec = (v) => (DEC_RE.test(String(v).trim()) ? Number(v) : NaN);

export function isStdoutTty() {
  const { XMEMO_FORCE_TTY: f, XMEMO_OUTPUT_MODE: m } = process.env;
  if (f === '1' || f === 'true' || m === 'terminal') return true;
  if (f === '0' || f === 'false' || m === 'json') return false;
  return Boolean(process.stdout?.isTTY);
}

export function rejectBooleanValue(key, inlineValue) {
  if (inlineValue !== undefined) throw new Error(`--${key} does not accept a value; pass it as a bare flag.`);
}

export function readOptionValue(args, index, key, inline) {
  if (inline !== undefined) {
    if (!inline) throw new Error(`--${key} requires a value.`);
    return { value: inline, index };
  }
  const v = args[index + 1];
  if (v === undefined || v === '--' || v.startsWith('--') || /^-[A-Za-z]/.test(v)) throw new Error(`--${key} requires a value.`);
  return { value: v, index: index + 1 };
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
  let expJson = false;
  let expTerm = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const raw = arg.slice(2);
      const eq = raw.indexOf('=');
      const key = eq === -1 ? raw : raw.slice(0, eq);
      const inline = eq === -1 ? undefined : raw.slice(eq + 1);
      if (BOOL_FLAGS.has(key)) {
        rejectBooleanValue(key, inline);
        if (key === 'json') expJson = true;
        else if (key === 'terminal' || key === 'no-json' || key === 'plain') expTerm = true;
        else if (key === 'from-stdin' || key === 'latest') flags[key] = true;
        else if (key === 'check') options.check = flags.check = true;
        else if (key === 'expand-documents' || key === 'expand_documents') flags['expand-documents'] = flags.expand_documents = true;
        else if (key === 'if-unset' || key === 'if_unset') flags['if-unset'] = flags.if_unset = true;
        else if (key === 'allow-plaintext') options.allowPlaintext = true;
        else if (key === 'revoke-environment-token') options.revokeEnvironmentToken = true;
        else options[key] = true;
      } else if (key === 'confirm') {
        if (inline !== undefined) flags.confirm = parseStrictBoolean(inline, '--confirm');
        else if (args[i + 1] === 'true' || args[i + 1] === 'false') flags.confirm = args[++i] === 'true';
        else flags.confirm = true;
      } else if (key === 'base-url' || key === 'timeout-ms') {
        const p = readOptionValue(args, i, key, inline);
        options[key === 'base-url' ? 'baseUrl' : 'timeoutMs'] = p.value;
        i = p.index;
      } else {
        const p = readOptionValue(args, i, key, inline);
        if (flags[key] !== undefined && (key === 'content' || key === 'file')) throw new Error(`Cannot specify multiple --${key} options.`);
        flags[key] = p.value;
        i = p.index;
      }
    } else if (arg.startsWith('-')) {
      const k = arg.slice(1);
      if (k === 'j') expJson = true;
      else if (k === 't') expTerm = true;
      else if (k === 'v') options.verify = true;
      else if (k === 'h') options.help = true;
      else throw new Error(`Unknown short option: -${k}`);
    } else positionals.push(arg);
  }

  if (expJson && expTerm) throw new Error('Cannot specify both --json and --terminal.');
  if (expJson) options.json = true;
  else if (expTerm) { options.json = false; options.terminal = true; }
  else options.json = !isStdoutTty();

  return { command: positionals[0], subcommand: positionals[1], positionals, options, flags };
}

export function validateCommandInput(command, sub, pos, options, flags) {
  normalizeTimeFilterAliases(command, flags);
  const expPos = command === 'auth' ? 2 : 1;
  if (pos.length > expPos) throw new Error(`Unexpected positional argument: ${pos[expPos]}`);
  if (options.anonymous && command !== 'doctor') throw new Error('--anonymous is supported only by doctor.');
  if (options.revokeEnvironmentToken && command !== 'logout') throw new Error('--revoke-environment-token is supported only by logout.');

  const allowed = command === 'auth' ? AUTH_FLAGS[sub] || new Set() : COMMAND_FLAGS[command] || new Set();
  for (const key of Object.keys(flags)) {
    if (SENSITIVE_RE.test(key) && key !== 'from-stdin') throw new Error(`Refusing sensitive command-line option --${key}. Use XMEMO_KEY or --from-stdin where documented.`);
    if (!allowed.has(key)) throw new Error(`Unknown option for ${command}${sub ? ` ${sub}` : ''}: --${key}`);
  }
  validateTimeFilters(command, flags);

  if (command === 'relationships' || command === 'dream-digest') {
    for (const k of ['id', 'cursor']) if (flags[k] !== undefined && !UUID_RE.test(String(flags[k]))) throw new Error(`--${k} must be a UUID.`);
  }
  if (command === 'dream-digest' && flags.id !== undefined && flags.latest) throw new Error('Cannot specify both --id and --latest.');

  for (const req of REQUIRED_FLAGS[command] || []) {
    const alts = req.split('|');
    if (!alts.some((k) => flags[k] !== undefined && String(flags[k]).trim())) throw new Error(`${command} requires --${alts.join(' or --')}.`);
  }

  if (command === 'update') {
    const rawT = flags['memory-type'] ?? flags.memory_type;
    if (rawT !== undefined) {
      if (!String(rawT).trim()) throw new Error('--memory-type must be a non-empty string.');
      flags.memory_type = String(rawT).trim();
      delete flags['memory-type'];
    }
    if (!['content', 'path', 'metadata', 'bucket', 'scope', 'memory_type'].some((k) => flags[k] !== undefined)) {
      throw new Error('update requires at least one of --content, --path, --metadata, --memory-type, --bucket, or --scope.');
    }
  }

  if (command === 'knowledge-search' || command === 'search-knowledge') {
    if (String(flags.query).length > 500) throw new Error('--query must be at most 500 characters.');
    if (flags.mode !== undefined && !['rrf', 'hybrid', 'lexical', 'semantic'].includes(String(flags.mode))) throw new Error('--mode must be one of: rrf, hybrid, lexical, semantic.');
    if (flags.alpha !== undefined) {
      const a = parseDec(flags.alpha);
      if (!Number.isFinite(a) || a < 0 || a > 1) throw new Error('--alpha must be a number between 0 and 1.');
      flags.alpha = a;
    }
    if (flags.k !== undefined) flags.k = parseIntegerInRange(flags.k, '--k', 1, 1000);
  }

  if (command === 'remember' && flags.content !== undefined && flags.file !== undefined) throw new Error('Cannot specify both --content and --file.');
  if ((command === 'cloud-skill-show' || command === 'cloud-skill-render') && flags.id !== undefined && flags.slug !== undefined) throw new Error('Cannot specify both --id and --slug.');

  const maxLim = command === 'read' ? 1_000_000 : (command === 'dream-feed' ? 200 : 100);
  if (flags.limit !== undefined) flags.limit = parsePositiveInteger(flags.limit, '--limit', maxLim);
  if (flags['top-n'] !== undefined || flags.top_n !== undefined) {
    flags['top-n'] = flags.top_n = parseIntegerInRange(flags['top-n'] ?? flags.top_n, '--top-n', 1, 200);
  }
  if (flags.offset !== undefined) flags.offset = parseIntegerInRange(flags.offset, '--offset', 0, Number.MAX_SAFE_INTEGER);
  for (const k of ['max_items', 'max_tokens']) if (flags[k] !== undefined) flags[k] = parsePositiveInteger(flags[k], `--${k}`, k === 'max_items' ? 100 : 50_000);
  if (flags.ttl_seconds !== undefined) flags.ttl_seconds = parseIntegerInRange(flags.ttl_seconds, '--ttl_seconds', 0, command.startsWith('restart-') ? MAX_STATE_TTL_SECONDS : 604_800);
  if (flags.metadata !== undefined) flags.metadata = parseJsonObject(flags.metadata, '--metadata');
  for (const b of ['explain', 'prefer_working', 'include_knowledge', 'restore_state', 'record_restore_event']) if (flags[b] !== undefined) flags[b] = parseStrictBoolean(flags[b], `--${b}`);
  for (const k of ['timeline_limit', 'reminder_limit', 'decision_limit']) if (flags[k] !== undefined) flags[k] = parseIntegerInRange(flags[k], `--${k}`, 0, 100);
  if (flags.months !== undefined) flags.months = parsePositiveInteger(flags.months, '--months', 24);
  if (flags.month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(flags.month))) throw new Error('--month must be formatted as YYYY-MM.');
  for (const m of ['min-amount', 'max-amount']) {
    if (flags[m] !== undefined && !(parseDec(flags[m]) >= 0)) throw new Error(`--${m} must be a finite non-negative number.`);
  }
  if (flags['min-amount'] !== undefined && flags['max-amount'] !== undefined && Number(flags['min-amount']) > Number(flags['max-amount'])) throw new Error('--min-amount must not exceed --max-amount.');
  if (flags.threshold !== undefined) {
    const t = parseDec(flags.threshold);
    if (!Number.isFinite(t) || t < 0 || t > 1) throw new Error('--threshold must be a number between 0 and 1.');
  }
  if (flags.amount !== undefined) {
    const s = String(flags.amount).trim();
    if (!(parseDec(s) > 0)) throw new Error('--amount must be a positive numeric value.');
    flags.amount = s;
  }
}

export { readStdin, readStdinContent, readBoundedFile };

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
    if (flags.content === undefined || !String(flags.content).trim()) throw new Error('remember content must not be empty.');
  } else if (command === 'update' && flags.content !== undefined && Buffer.byteLength(String(flags.content), 'utf8') > MAX_MEMORY_CONTENT_BYTES) {
    outputContentTooLarge(`Memory content exceeds maximum limit of ${MAX_MEMORY_CONTENT_BYTES} bytes.`, options);
  }
}
