import { hasFlag, optionValue } from '../core/args.js';
import { UsageError } from '../core/errors.js';
import {
  ALLOWED_TEMPORAL_AXIS_MODES,
  ALLOWED_QUERY_MODES,
  parseRFC3339Instant as parseSharedRFC3339Instant,
  compareRFC3339Instants,
  validateTimeFilterFields
} from '../shared/time-filters.js';

export { ALLOWED_TEMPORAL_AXIS_MODES, ALLOWED_QUERY_MODES, compareRFC3339Instants };

export const TIME_FILTER_KNOWN_OPTIONS = Object.freeze([
  '--since',
  '--until',
  '--time-order',
  '--time_order',
  '--owner-timezone',
  '--owner_timezone',
  '--reference-time',
  '--reference_time',
  '--temporal-axis-mode',
  '--temporal_axis_mode',
  '--query-mode',
  '--query_mode'
]);

export const CONTEXT_RECALL_TIME_FILTER_KNOWN_OPTIONS = Object.freeze([
  ...TIME_FILTER_KNOWN_OPTIONS,
  '--hypothetical-answer',
  '--hypothetical_answer'
]);

export const TIME_FILTER_INPUT_FIELDS = Object.freeze([
  'since',
  'until',
  'time_order',
  'time-order',
  'owner_timezone',
  'owner-timezone',
  'reference_time',
  'reference-time',
  'temporal_axis_mode',
  'temporal-axis-mode',
  'query_mode',
  'query-mode'
]);

export const CONTEXT_RECALL_TIME_FILTER_INPUT_FIELDS = Object.freeze([
  ...TIME_FILTER_INPUT_FIELDS,
  'hypothetical_answer',
  'hypothetical-answer'
]);

export const TIME_FILTER_CONFLICT_PAIRS = Object.freeze([
  ['--since', 'since'],
  ['--until', 'until'],
  ['--time-order', 'time_order'],
  ['--time-order', 'time-order'],
  ['--time_order', 'time_order'],
  ['--time_order', 'time-order'],
  ['--owner-timezone', 'owner_timezone'],
  ['--owner-timezone', 'owner-timezone'],
  ['--owner_timezone', 'owner_timezone'],
  ['--owner_timezone', 'owner-timezone'],
  ['--reference-time', 'reference_time'],
  ['--reference-time', 'reference-time'],
  ['--reference_time', 'reference_time'],
  ['--reference_time', 'reference-time'],
  ['--temporal-axis-mode', 'temporal_axis_mode'],
  ['--temporal-axis-mode', 'temporal-axis-mode'],
  ['--temporal_axis_mode', 'temporal_axis_mode'],
  ['--temporal_axis_mode', 'temporal-axis-mode'],
  ['--query-mode', 'query_mode'],
  ['--query-mode', 'query-mode'],
  ['--query_mode', 'query_mode'],
  ['--query_mode', 'query-mode']
]);

export const CONTEXT_RECALL_TIME_FILTER_CONFLICT_PAIRS = Object.freeze([
  ...TIME_FILTER_CONFLICT_PAIRS,
  ['--hypothetical-answer', 'hypothetical_answer'],
  ['--hypothetical-answer', 'hypothetical-answer'],
  ['--hypothetical_answer', 'hypothetical_answer'],
  ['--hypothetical_answer', 'hypothetical-answer']
]);

export function parseRFC3339Instant(value, name) {
  return parseSharedRFC3339Instant(value, name, UsageError, { allowTrim: true });
}

export function extractTimeFilterValues(args, input, options = {}) {
  const allowHypothetical = options.allowHypotheticalAnswer === true;

  if (hasFlag(args, '--time-order') && hasFlag(args, '--time_order')) {
    throw new UsageError('Cannot specify both --time_order and --time-order.');
  }
  if (hasFlag(args, '--owner-timezone') && hasFlag(args, '--owner_timezone')) {
    throw new UsageError('Cannot specify both --owner_timezone and --owner-timezone.');
  }
  if (hasFlag(args, '--reference-time') && hasFlag(args, '--reference_time')) {
    throw new UsageError('Cannot specify both --reference_time and --reference-time.');
  }
  if (hasFlag(args, '--temporal-axis-mode') && hasFlag(args, '--temporal_axis_mode')) {
    throw new UsageError('Cannot specify both --temporal_axis_mode and --temporal-axis-mode.');
  }
  if (hasFlag(args, '--query-mode') && hasFlag(args, '--query_mode')) {
    throw new UsageError('Cannot specify both --query_mode and --query-mode.');
  }
  if (allowHypothetical && hasFlag(args, '--hypothetical-answer') && hasFlag(args, '--hypothetical_answer')) {
    throw new UsageError('Cannot specify both --hypothetical_answer and --hypothetical-answer.');
  }

  if (input?.['time-order'] !== undefined && input?.time_order !== undefined) {
    throw new UsageError('Cannot specify both time_order and time-order in input.');
  }
  if (input?.['owner-timezone'] !== undefined && input?.owner_timezone !== undefined) {
    throw new UsageError('Cannot specify both owner_timezone and owner-timezone in input.');
  }
  if (input?.['reference-time'] !== undefined && input?.reference_time !== undefined) {
    throw new UsageError('Cannot specify both reference_time and reference-time in input.');
  }
  if (input?.['temporal-axis-mode'] !== undefined && input?.temporal_axis_mode !== undefined) {
    throw new UsageError('Cannot specify both temporal_axis_mode and temporal-axis-mode in input.');
  }
  if (input?.['query-mode'] !== undefined && input?.query_mode !== undefined) {
    throw new UsageError('Cannot specify both query_mode and query-mode in input.');
  }
  if (allowHypothetical && input?.['hypothetical-answer'] !== undefined && input?.hypothetical_answer !== undefined) {
    throw new UsageError('Cannot specify both hypothetical_answer and hypothetical-answer in input.');
  }

  const since = optionValue(args, '--since') ?? input?.since;
  const until = optionValue(args, '--until') ?? input?.until;
  const timeOrder = optionValue(args, '--time-order') ?? optionValue(args, '--time_order') ?? input?.time_order ?? input?.['time-order'];
  const ownerTimezone = optionValue(args, '--owner-timezone') ?? optionValue(args, '--owner_timezone') ?? input?.owner_timezone ?? input?.['owner-timezone'];
  const referenceTime = optionValue(args, '--reference-time') ?? optionValue(args, '--reference_time') ?? input?.reference_time ?? input?.['reference-time'];
  const temporalAxisMode = optionValue(args, '--temporal-axis-mode') ?? optionValue(args, '--temporal_axis_mode') ?? input?.temporal_axis_mode ?? input?.['temporal-axis-mode'];
  const queryMode = optionValue(args, '--query-mode') ?? optionValue(args, '--query_mode') ?? input?.query_mode ?? input?.['query-mode'];
  const hypotheticalAnswer = allowHypothetical ? (optionValue(args, '--hypothetical-answer') ?? optionValue(args, '--hypothetical_answer') ?? input?.hypothetical_answer ?? input?.['hypothetical-answer']) : undefined;

  validateTimeFilters({ since, until, timeOrder, ownerTimezone, referenceTime, hypotheticalAnswer, temporalAxisMode, queryMode }, options);

  return {
    since: since !== null && since !== undefined ? String(since).trim() : undefined,
    until: until !== null && until !== undefined ? String(until).trim() : undefined,
    time_order: timeOrder !== null && timeOrder !== undefined ? String(timeOrder).trim() : undefined,
    owner_timezone: ownerTimezone !== null && ownerTimezone !== undefined ? String(ownerTimezone).trim() : undefined,
    reference_time: referenceTime !== null && referenceTime !== undefined ? String(referenceTime).trim() : undefined,
    temporal_axis_mode: temporalAxisMode !== null && temporalAxisMode !== undefined ? String(temporalAxisMode).trim() : undefined,
    query_mode: queryMode !== null && queryMode !== undefined ? String(queryMode).trim() : undefined,
    hypothetical_answer: hypotheticalAnswer !== null && hypotheticalAnswer !== undefined ? String(hypotheticalAnswer).trim() : undefined
  };
}

export function validateTimeFilters(fields, options = {}) {
  validateTimeFilterFields(fields, {
    ...options,
    ErrorCtor: UsageError,
    strictStrings: true,
    allowTrim: true
  });
}
