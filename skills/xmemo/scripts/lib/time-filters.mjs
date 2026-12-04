// Generated from src/shared/time-filters.js by scripts/sync-skill-shared.mjs — do not edit directly.

export const TIME_FILTER_COMMANDS = new Set(['recall', 'search', 'recall-context']);

export const TIME_FILTER_ALIASES = Object.freeze([
  ['time-order', 'time_order'],
  ['owner-timezone', 'owner_timezone'],
  ['reference-time', 'reference_time'],
  ['hypothetical-answer', 'hypothetical_answer'],
  ['temporal-axis-mode', 'temporal_axis_mode'],
  ['query-mode', 'query_mode'],
]);

export const ALLOWED_TEMPORAL_AXIS_MODES = Object.freeze(new Set([
  'created_at',
  'updated_at',
  'split_filter_created_order_updated',
]));

export const ALLOWED_QUERY_MODES = Object.freeze(new Set([
  'topic',
  'activity_log',
]));

export const RECALL_SEARCH_TIME_FILTER_KEYS = Object.freeze([
  'since', 'until', 'time_order', 'owner_timezone', 'reference_time',
  'temporal_axis_mode', 'query_mode',
]);

export const RECALL_SEARCH_QUERY_KEYS = Object.freeze([
  'query', 'limit', 'threshold', 'path', 'bucket', 'scope', 'team_id', 'memory_type', 'explain',
  'prefer_working', ...RECALL_SEARCH_TIME_FILTER_KEYS,
]);

export function parseRFC3339Instant(value, name, ErrorCtor = Error, { allowTrim = false } = {}) {
  const message = `${name} must be an RFC 3339 timestamp with a timezone offset, such as 2026-09-01T00:00:00+09:00.`;
  if (typeof value !== 'string' && typeof value !== 'number') throw new ErrorCtor(message);
  const text = allowTrim ? String(value).trim() : String(value);
  const match = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(\.\d+)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(text);
  if (!match) throw new ErrorCtor(message);

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day > daysInMonth[month - 1]) throw new ErrorCtor(message);

  const normalized = text.replace(/t/i, 'T').replace(/z$/i, 'Z');
  const wholeSecondTimestamp = normalized.replace(/\.\d+(?=(?:Z|[+-]\d{2}:\d{2})$)/, '');
  const epochMilliseconds = Date.parse(wholeSecondTimestamp);
  if (!Number.isFinite(epochMilliseconds) || epochMilliseconds % 1000 !== 0) throw new ErrorCtor(message);

  return {
    seconds: BigInt(Math.floor(epochMilliseconds / 1000)),
    fraction: (match[7] || '').slice(1).replace(/0+$/, ''),
    raw: text,
  };
}

export function compareRFC3339Instants(left, right) {
  if (left.seconds !== right.seconds) return left.seconds < right.seconds ? -1 : 1;
  const scale = Math.max(left.fraction.length, right.fraction.length);
  const leftFraction = BigInt((left.fraction || '0').padEnd(scale, '0') || '0');
  const rightFraction = BigInt((right.fraction || '0').padEnd(scale, '0') || '0');
  if (leftFraction === rightFraction) return 0;
  return leftFraction < rightFraction ? -1 : 1;
}

export function normalizeTimeFilterAliases(command, flags) {
  if (!TIME_FILTER_COMMANDS.has(command)) return;
  for (const [alias, canonical] of TIME_FILTER_ALIASES) {
    if (flags[alias] === undefined) continue;
    if (flags[canonical] !== undefined) {
      throw new Error(`Cannot specify both --${canonical} and --${alias}.`);
    }
    flags[canonical] = flags[alias];
    delete flags[alias];
  }
}

export function validateTimeFilterFields(fields, options = {}) {
  const ErrorCtor = options.ErrorCtor || Error;
  const {
    since,
    until,
    timeOrder,
    ownerTimezone,
    referenceTime,
    hypotheticalAnswer,
    temporalAxisMode,
    queryMode,
  } = fields || {};

  if (timeOrder !== undefined && timeOrder !== null) {
    if (typeof timeOrder !== 'string' || !['desc', 'asc'].includes(timeOrder)) {
      throw new ErrorCtor('--time_order must be desc or asc.');
    }
  }

  if (temporalAxisMode !== undefined && temporalAxisMode !== null) {
    if (typeof temporalAxisMode !== 'string' || !ALLOWED_TEMPORAL_AXIS_MODES.has(String(temporalAxisMode).trim())) {
      throw new ErrorCtor('--temporal_axis_mode must be created_at, updated_at, or split_filter_created_order_updated.');
    }
  }

  if (queryMode !== undefined && queryMode !== null) {
    if (typeof queryMode !== 'string' || !ALLOWED_QUERY_MODES.has(String(queryMode).trim())) {
      throw new ErrorCtor('--query_mode must be topic or activity_log.');
    }
  }

  const effectiveQueryMode = queryMode !== null && queryMode !== undefined ? String(queryMode).trim() : undefined;
  if (effectiveQueryMode === 'activity_log') {
    const hasSince = since !== undefined && since !== null && String(since).trim() !== '';
    const hasUntil = until !== undefined && until !== null && String(until).trim() !== '';
    if (!hasSince || !hasUntil) {
      throw new ErrorCtor('--query_mode activity_log requires both --since and --until.');
    }
  }

  const allowNullTimestamps = options.allowNullTimestamps !== false;
  const parseOpts = { allowTrim: Boolean(options.allowTrim) };
  const parsedSince = since === undefined || (allowNullTimestamps && since === null) ? undefined : parseRFC3339Instant(since, '--since', ErrorCtor, parseOpts);
  const parsedUntil = until === undefined || (allowNullTimestamps && until === null) ? undefined : parseRFC3339Instant(until, '--until', ErrorCtor, parseOpts);
  if (parsedSince && parsedUntil && compareRFC3339Instants(parsedUntil, parsedSince) <= 0) {
    throw new ErrorCtor('--until must be later than --since.');
  }

  if (options.strictStrings) {
    if (referenceTime !== undefined && referenceTime !== null && (typeof referenceTime !== 'string' || !referenceTime.trim())) {
      throw new ErrorCtor('--reference-time cannot be empty.');
    }
    if (ownerTimezone !== undefined && ownerTimezone !== null && (typeof ownerTimezone !== 'string' || !ownerTimezone.trim())) {
      throw new ErrorCtor('--owner-timezone cannot be empty.');
    }
    if (options.allowHypotheticalAnswer && hypotheticalAnswer !== undefined && hypotheticalAnswer !== null && (typeof hypotheticalAnswer !== 'string' || !hypotheticalAnswer.trim())) {
      throw new ErrorCtor('--hypothetical-answer cannot be empty.');
    }
  }
}

export function validateTimeFilters(command, flags) {
  if (!TIME_FILTER_COMMANDS.has(command)) return;
  validateTimeFilterFields({
    since: flags.since,
    until: flags.until,
    timeOrder: flags.time_order,
    ownerTimezone: flags.owner_timezone,
    referenceTime: flags.reference_time,
    hypotheticalAnswer: flags.hypothetical_answer,
    temporalAxisMode: flags.temporal_axis_mode,
    queryMode: flags.query_mode,
  }, { allowNullTimestamps: false, allowTrim: false });
}
