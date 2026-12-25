import { encodePathSegment, hasFlag, optionValue, parseIntegerInRange } from '../core/args.js';
import { UsageError } from '../core/errors.js';
import { writeLine } from '../core/io.js';
import { assertKnownOptions, assertNoUnknownInputFields, optionalBooleanInput, PAGINATION_CURSOR_FIELD, readJsonInput, rejectInputFlagConflicts } from '../api/input.js';
import { ServiceClientError, UnknownOutcomeError, errorToExitCode } from '../api/errors.js';
import { writeFailure, writeSuccess } from '../api/envelope.js';
import { serviceContext } from '../api/service-context.js';
import { writeHumanServiceHelp, writeServiceHelpSchema } from '../api/contracts/help-schema.js';
import { writeHumanServiceFailure, writeHumanServiceResult } from '../api/service-output.js';
import { confirmRemoteAction } from '../api/confirmation.js';
import { processDocumentStubs } from '../api/document-stub.js';
import { readTextFileBounded } from '../api/text-input.js';
import { memoryTransfer, prepareMemoryTransfer } from './memory-transfer.js';
import { buildServerPrefixVariants, matchesPathPrefix, normalizeMemoryPath, unifyMemoryItem, rerankSearchResults } from '../api/memory-schema.js';
import {
  extractTimeFilterValues,
  TIME_FILTER_KNOWN_OPTIONS,
  CONTEXT_RECALL_TIME_FILTER_KNOWN_OPTIONS,
  TIME_FILTER_INPUT_FIELDS,
  CONTEXT_RECALL_TIME_FILTER_INPUT_FIELDS,
  TIME_FILTER_CONFLICT_PAIRS,
  CONTEXT_RECALL_TIME_FILTER_CONFLICT_PAIRS
} from '../api/time-filters.js';

export async function memoryCommand(args, io) {
  const subcommand = args[0] ?? 'help';
  if (subcommand === 'help' || hasFlag(args, '--help') || hasFlag(args, '-h')) {
    if (subcommand !== 'help' && hasFlag(args, '--json') && writeServiceHelpSchema(io, `memory.${subcommand}`)) return 0;
    if (subcommand !== 'help' && writeHumanServiceHelp(io, `memory.${subcommand}`)) return 0;
    writeLine(io.stdout, 'Memory commands:');
    writeLine(io.stdout, '  xmemo memory add (--content <text>|--file <path>) --path <path> [--type <type>] [--bucket <name>] [--semantic-key <key>] [--expires-at <RFC3339>] [--idempotency-key <key>] [--json]');
    writeLine(io.stdout, '  xmemo memory search <query> [--limit <n>] [--team <id>] [--expand-documents] [--keyword <words>] [--exact <phrase>] [--since <RFC3339>] [--until <RFC3339>] [--time-order <desc|asc>] [--owner-timezone <tz>] [--reference-time <RFC3339>] [--json]');
    writeLine(io.stdout, '  xmemo memory read <memory-id> [--offset <n>] [--limit <n>] [--bucket <name>] [--scope <scope>] [--query <text>] [--team <id>] [--json]');
    writeLine(io.stdout, '  xmemo memory update <memory-id> [--content <text>|--file <path>] [--path <path>] [--type <type>] [--metadata <json>] [--if-match <etag>] [--expected-version <n>] [--idempotency-key <key>] [--json]');
    writeLine(io.stdout, '  xmemo memory list [--path-prefix <prefix>] [--project <name>] [--exact-path] [--query <text>] [--type <type>] [--sort-by <field>] [--sort-order <asc|desc>] [--all] [--limit <n>] [--offset <n>] [--json]');
    writeLine(io.stdout, '  xmemo memory stats [--scope <scope>] [--path <path>] [--bucket <name>] [--type <type>] [--since <RFC3339>] [--until <RFC3339>] [--group-by <dims>] [--top-n <n>] [--team <id>] [--json]');
    writeLine(io.stdout, '  xmemo memory relationships <memory-id> [--limit <n>] [--cursor <cursor>] [--json]');
    writeLine(io.stdout, '  xmemo memory delete <memory-id> [--reason <text>] [--idempotency-key <key>] [--yes] [--json]');
    writeLine(io.stdout, '  xmemo memory restore <memory-id> [--reason <text>] [--idempotency-key <key>] [--yes] [--json]');
    writeLine(io.stdout, '  xmemo memory import --file <jsonl> [--dry-run | --idempotency-key <key> --yes]');
    writeLine(io.stdout, '  xmemo memory ledger-delete|expense-delete --id <transaction-uuid> --yes');
    return 0;
  }
  if (subcommand === 'add') return await runServiceCommand('memory.add', args.slice(1), io, memoryAdd, validateMemoryAdd);
  if (subcommand === 'search') return await runServiceCommand('memory.search', args.slice(1), io, memorySearch, validateMemorySearch);
  if (subcommand === 'read') return await runServiceCommand('memory.read', args.slice(1), io, memoryRead, validateMemoryRead);
  if (subcommand === 'update') {
    let preparedUpdate;
    return await runServiceCommand(
      'memory.update',
      args.slice(1),
      io,
      (a, s, c) => memoryUpdate(a, s, c, preparedUpdate),
      async (a, s) => { preparedUpdate = await validateMemoryUpdate(a, s); }
    );
  }
  if (subcommand === 'list') return await runServiceCommand('memory.list', args.slice(1), io, memoryList, validateMemoryList);
  if (subcommand === 'stats') return await runServiceCommand('memory.stats', args.slice(1), io, memoryStats, validateMemoryStats);
  if (subcommand === 'relationships') return await runServiceCommand('memory.relationships', args.slice(1), io, memoryRelationships, validateMemoryRelationships);
  if (subcommand === 'delete') return await runServiceCommand('memory.delete', args.slice(1), io, memoryDelete, validateMemoryDelete);
  if (subcommand === 'restore') return await runServiceCommand('memory.restore', args.slice(1), io, memoryRestore, validateMemoryRestore);
  if (['import', 'ledger-delete', 'expense-delete'].includes(subcommand)) {
    let prepared;
    return await runServiceCommand(`memory.${subcommand}`, args.slice(1), io,
      (options, streams, context) => memoryTransfer(subcommand, options, streams, context, prepared),
      async (options) => { prepared = await prepareMemoryTransfer(subcommand, options); });
  }
  throw new UsageError(`Unknown memory command: ${subcommand}`);
}

export async function contextCommand(args, io) {
  const subcommand = args[0] ?? 'help';
  if (subcommand === 'help' || hasFlag(args, '--help') || hasFlag(args, '-h')) {
    if (subcommand !== 'help' && hasFlag(args, '--json') && writeServiceHelpSchema(io, `context.${subcommand}`)) return 0;
    if (subcommand !== 'help' && writeHumanServiceHelp(io, `context.${subcommand}`)) return 0;
    writeLine(io.stdout, 'Context commands:');
    writeLine(io.stdout, '  xmemo context recall <query> [--max-tokens <n>] [--max-items <n>] [--include-knowledge] [--expand-documents] [--since <RFC3339>] [--until <RFC3339>] [--time-order <desc|asc>] [--owner-timezone <tz>] [--reference-time <RFC3339>] [--hypothetical-answer <text>] [--json]');
    return 0;
  }
  if (subcommand === 'recall') return await runServiceCommand('context.recall', args.slice(1), io, contextRecall, validateContextRecall);
  throw new UsageError(`Unknown context command: ${subcommand}`);
}

export async function stateCommand(args, io) {
  const subcommand = args[0] ?? 'help';
  if (subcommand === 'help' || hasFlag(args, '--help') || hasFlag(args, '-h')) {
    if (subcommand !== 'help' && hasFlag(args, '--json') && writeServiceHelpSchema(io, `state.${subcommand}`)) return 0;
    if (subcommand !== 'help' && writeHumanServiceHelp(io, `state.${subcommand}`)) return 0;
    writeLine(io.stdout, 'State commands:');
    writeLine(io.stdout, '  xmemo state save [--content <text>] [--state-key <key>] [--json]');
    writeLine(io.stdout, '  xmemo state restore [--state-key <key>] [--json]');
    return 0;
  }
  if (subcommand === 'save') return await runServiceCommand('state.save', args.slice(1), io, stateSave, validateStateSave);
  if (subcommand === 'restore') return await runServiceCommand('state.restore', args.slice(1), io, stateRestore, validateStateRestore);
  throw new UsageError(`Unknown state command: ${subcommand}`);
}

export async function restartCommand(args, io) {
  const subcommand = args[0] ?? 'help';
  if (subcommand === 'help' || hasFlag(args, '--help') || hasFlag(args, '-h')) {
    if (subcommand !== 'help' && hasFlag(args, '--json') && writeServiceHelpSchema(io, `restart.${subcommand}`)) return 0;
    if (subcommand !== 'help' && writeHumanServiceHelp(io, `restart.${subcommand}`)) return 0;
    writeLine(io.stdout, 'Restart commands:');
    writeLine(io.stdout, '  xmemo restart snapshot [--state-key <key>] [--json]');
    writeLine(io.stdout, '  xmemo restart restore [--snapshot-id <id>] (--preview|--apply --yes) [--json]');
    return 0;
  }
  if (subcommand === 'snapshot') return await runServiceCommand('restart.snapshot', args.slice(1), io, restartSnapshot, validateRestartSnapshot);
  if (subcommand === 'restore') return await runServiceCommand('restart.restore', args.slice(1), io, restartRestore, validateRestartRestore);
  throw new UsageError(`Unknown restart command: ${subcommand}`);
}

function parseMetadataFlag(rawMetadata, inputMetadata) {
  if (rawMetadata !== undefined && rawMetadata !== null) {
    let parsed;
    try {
      parsed = JSON.parse(rawMetadata);
    } catch {
      throw new UsageError('--metadata must be a valid JSON object.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new UsageError('--metadata must be a JSON object.');
    }
    return parsed;
  }
  if (inputMetadata !== undefined) {
    if (!inputMetadata || typeof inputMetadata !== 'object' || Array.isArray(inputMetadata)) {
      throw new UsageError('input.metadata must be a JSON object.');
    }
    return inputMetadata;
  }
  return undefined;
}

async function readBoundedMemoryFile(filePath) {
  const text = await readTextFileBounded(filePath, 'memory content', 524_288);
  if (Buffer.byteLength(text, 'utf8') > 524_288) {
    throw new UsageError('Memory content exceeds the 524,288-byte limit.');
  }
  return text;
}

const MEMORY_ADD_OPTIONS = [
  '--content', '--file', '--path', '--type', '--memory-type', '--metadata',
  '--bucket', '--scope', '--team', '--semantic-key', '--expires-at',
  '--dedupe', '--no-dedupe', '--create-project', '--idempotency-key',
  '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json'
];
const MEMORY_ADD_INPUT_FIELDS = [
  'content', 'path', 'bucket', 'scope', 'team_id', 'metadata', 'memory_type',
  'semantic_key', 'expires_at', 'dedupe', 'create_project', 'idempotency_key'
];

async function memoryAdd(args, io, context) {
  const input = await readJsonInput(args, io);
  const filePath = optionValue(args, '--file');
  const fileContent = filePath ? await readBoundedMemoryFile(filePath) : undefined;
  const content = fileContent ?? optionValue(args, '--content') ?? input?.content;
  const memoryType = optionValue(args, '--type') ?? optionValue(args, '--memory-type') ?? input?.memory_type;
  const metadata = parseMetadataFlag(optionValue(args, '--metadata'), input?.metadata);
  const dedupe = hasFlag(args, '--no-dedupe')
    ? false
    : (hasFlag(args, '--dedupe') ? true : optionalBooleanInput(input, 'dedupe'));
  const createProject = hasFlag(args, '--create-project') ? true : optionalBooleanInput(input, 'create_project');
  const idempotencyKey = optionValue(args, '--idempotency-key') ?? input?.idempotency_key;
  const body = {
    content,
    path: optionValue(args, '--path') ?? input?.path,
    bucket: optionValue(args, '--bucket') ?? input?.bucket,
    scope: optionValue(args, '--scope') ?? input?.scope,
    team_id: optionValue(args, '--team') ?? input?.team_id,
    metadata,
    memory_type: memoryType,
    semantic_key: optionValue(args, '--semantic-key') ?? input?.semantic_key,
    expires_at: optionValue(args, '--expires-at') ?? input?.expires_at,
    dedupe,
    create_project: createProject
  };
  if (typeof body.content !== 'string' || !body.content.trim()) throw new UsageError('memory add requires non-empty --content, --file, or input.content.');
  if (Buffer.byteLength(body.content, 'utf8') > 524_288) throw new UsageError('Memory content exceeds the 524,288-byte limit.');
  if (typeof body.path !== 'string' || !body.path.trim()) throw new UsageError('memory add requires non-empty --path or input.path.');
  const response = await context.client.request({ method: 'POST', path: '/api/v1/remember', body: compact(body), idempotencyKey, sideEffect: true });
  const result = response.data;
  if (!result || typeof result !== 'object' || ![result.id, result.memory_id, result.memoryId].some((value) => typeof value === 'string' && value.length > 0)) {
    throw new UnknownOutcomeError('Memory write returned without a confirmed memory ID.', {
      code: 'WRITE_RECEIPT_MISSING',
      data: { status: response.status },
      nextAction: 'Check whether the memory was created on the server; do not automatically retry this write.'
    });
  }
  if (result && typeof result === 'object' && !result.path && !result.memory_path) {
    result.path = body.path;
  }
  return response;
}

async function validateMemoryAdd(args, io) {
  assertKnownOptions(args, MEMORY_ADD_OPTIONS);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, MEMORY_ADD_INPUT_FIELDS);
  rejectInputFlagConflicts(input, [
    ['--content', 'content'], ['--path', 'path'], ['--bucket', 'bucket'],
    ['--scope', 'scope'], ['--team', 'team_id'], ['--metadata', 'metadata'],
    ['--type', 'memory_type'], ['--memory-type', 'memory_type'],
    ['--semantic-key', 'semantic_key'], ['--expires-at', 'expires_at'],
    ['--create-project', 'create_project'], ['--idempotency-key', 'idempotency_key']
  ], args);
  if (optionValue(args, '--type') !== null && optionValue(args, '--memory-type') !== null) {
    throw new UsageError('Cannot supply both --type and --memory-type.');
  }
  if (hasFlag(args, '--dedupe') && hasFlag(args, '--no-dedupe')) {
    throw new UsageError('Cannot supply both --dedupe and --no-dedupe.');
  }
  if ((hasFlag(args, '--dedupe') || hasFlag(args, '--no-dedupe')) && input?.dedupe !== undefined) {
    throw new UsageError('Cannot combine --dedupe/--no-dedupe with input.dedupe.');
  }
  const hasContentFlag = optionValue(args, '--content') !== null;
  const filePath = optionValue(args, '--file');
  if (hasContentFlag && filePath) throw new UsageError('Provide either --content or --file, not both.');
  if (filePath && input?.content !== undefined) throw new UsageError('Cannot combine --file with input.content.');
  optionalBooleanInput(input, 'dedupe');
  optionalBooleanInput(input, 'create_project');
  parseMetadataFlag(optionValue(args, '--metadata'), input?.metadata);
  const effectiveContent = filePath ? await readBoundedMemoryFile(filePath) : (optionValue(args, '--content') ?? input?.content);
  if (typeof effectiveContent !== 'string' || !effectiveContent.trim()) throw new UsageError('memory add requires non-empty --content, --file, or input.content.');
  if (Buffer.byteLength(effectiveContent, 'utf8') > 524_288) throw new UsageError('Memory content exceeds the 524,288-byte limit.');
  if (typeof (optionValue(args, '--path') ?? input?.path) !== 'string' || !(optionValue(args, '--path') ?? input?.path).trim()) throw new UsageError('memory add requires non-empty --path or input.path.');
}

async function memoryRead(args, io, context) {
  const input = await readJsonInput(args, io);
  const memoryId = (singlePositional(args, 'memory read') ?? input?.memory_id).trim();
  const rawOffset = optionValue(args, '--offset') ?? input?.offset;
  const rawLimit = optionValue(args, '--limit') ?? input?.limit;
  const offset = rawOffset !== undefined && rawOffset !== null ? parseIntegerInRange(rawOffset, '--offset', { min: 0, max: Number.MAX_SAFE_INTEGER }) : undefined;
  const limit = rawLimit !== undefined && rawLimit !== null ? parseIntegerInRange(rawLimit, '--limit', { min: 1, max: 1_000_000 }) : undefined;
  const response = await context.client.request({
    method: 'GET',
    path: `/api/v1/memories/${encodePathSegment(memoryId, 'memory ID')}/explain`,
    query: compact({
      team_id: optionValue(args, '--team') ?? input?.team_id,
      bucket: optionValue(args, '--bucket') ?? input?.bucket,
      scope: optionValue(args, '--scope') ?? input?.scope,
      query: optionValue(args, '--query') ?? input?.query
    }),
    sideEffect: false,
    retry: 'bounded'
  });
  const payload = response.data;
  const record = payload?.memory ?? payload?.item ?? payload?.record ?? payload;
  if ((offset !== undefined || limit !== undefined) && record && typeof record.content === 'string') {
    const start = offset ?? 0;
    const chars = Array.from(record.content);
    const totalChars = chars.length;
    const slicedChars = limit !== undefined ? chars.slice(start, start + limit) : chars.slice(start);
    const sliced = slicedChars.join('');
    record.content = sliced;
    record.content_offset = start;
    record.content_total_chars = totalChars;
    record.truncated = start > 0 || (start + slicedChars.length < totalChars);
    if (start + slicedChars.length < totalChars) {
      record.next_offset = start + slicedChars.length;
    }
  }
  return {
    data: payload,
    meta: compact({ etag: response.etag })
  };
}

async function validateMemoryRead(args, io) {
  assertKnownOptions(args, ['--offset', '--limit', '--bucket', '--scope', '--query', '--team', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['memory_id', 'team_id', 'bucket', 'scope', 'query', 'offset', 'limit']);
  rejectInputFlagConflicts(input, [['--team', 'team_id'], ['--bucket', 'bucket'], ['--scope', 'scope'], ['--query', 'query'], ['--offset', 'offset'], ['--limit', 'limit']], args);
  const positionalId = singlePositional(args, 'memory read');
  if (positionalId && input?.memory_id !== undefined) throw new UsageError('Memory ID cannot be supplied both positionally and in --input.');
  const memoryId = positionalId ?? input?.memory_id;
  if (typeof memoryId !== 'string' || !memoryId.trim()) throw new UsageError('memory read requires a memory ID.');
  encodePathSegment(memoryId.trim(), 'memory ID');
  optionalRange(optionValue(args, '--offset') ?? input?.offset, '--offset', 0, Number.MAX_SAFE_INTEGER);
  optionalRange(optionValue(args, '--limit') ?? input?.limit, '--limit', 1, 1_000_000);
}

const MEMORY_UPDATE_OPTIONS = [
  '--id', '--content', '--file', '--path', '--type', '--memory-type', '--metadata',
  '--bucket', '--scope', '--semantic-key', '--expires-at', '--expected-version',
  '--if-match', '--idempotency-key', '--input', '--timeout-ms', '--deadline',
  '--base-url', '--url', '--allow-legacy-credential', '--json'
];
const MEMORY_UPDATE_INPUT_FIELDS = [
  'memory_id', 'content', 'path', 'metadata', 'memory_type', 'bucket', 'scope',
  'semantic_key', 'expires_at', 'expected_version', 'if_match', 'idempotency_key'
];

async function validateMemoryUpdate(args, io) {
  assertKnownOptions(args, MEMORY_UPDATE_OPTIONS);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, MEMORY_UPDATE_INPUT_FIELDS);
  rejectInputFlagConflicts(input, [
    ['--id', 'memory_id'], ['--content', 'content'], ['--path', 'path'],
    ['--metadata', 'metadata'], ['--type', 'memory_type'], ['--memory-type', 'memory_type'],
    ['--bucket', 'bucket'], ['--scope', 'scope'], ['--semantic-key', 'semantic_key'],
    ['--expires-at', 'expires_at'], ['--expected-version', 'expected_version'],
    ['--if-match', 'if_match'], ['--idempotency-key', 'idempotency_key']
  ], args);
  if (optionValue(args, '--type') !== null && optionValue(args, '--memory-type') !== null) {
    throw new UsageError('Cannot supply both --type and --memory-type.');
  }
  const positionalId = singlePositional(args, 'memory update');
  const flagId = optionValue(args, '--id');
  if (positionalId && flagId) throw new UsageError('Memory ID cannot be supplied both positionally and via --id.');
  if ((positionalId || flagId) && input?.memory_id !== undefined) throw new UsageError('Memory ID cannot be supplied both positionally/via flags and in --input.');
  const memoryId = positionalId ?? flagId ?? input?.memory_id;
  if (typeof memoryId !== 'string' || !memoryId.trim()) throw new UsageError('memory update requires a memory ID.');
  encodePathSegment(memoryId.trim(), 'memory ID');
  const filePath = optionValue(args, '--file');
  if (filePath && optionValue(args, '--content') !== null) throw new UsageError('Provide either --content or --file, not both.');
  if (filePath && input?.content !== undefined) throw new UsageError('Cannot combine --file with input.content.');
  const content = filePath ? await readBoundedMemoryFile(filePath) : (optionValue(args, '--content') ?? input?.content);
  if (content !== undefined && content !== null && (typeof content !== 'string' || !content.trim())) {
    throw new UsageError('memory update content must not be empty when provided.');
  }
  const metadata = parseMetadataFlag(optionValue(args, '--metadata'), input?.metadata);
  const expectedVersion = optionalRange(optionValue(args, '--expected-version') ?? input?.expected_version, '--expected-version', 1, Number.MAX_SAFE_INTEGER);
  const hasExplicitNullableClear = input?.semantic_key === null || input?.expires_at === null;
  const hasMutable = hasExplicitNullableClear || [
    content,
    optionValue(args, '--path') ?? input?.path,
    optionValue(args, '--type') ?? optionValue(args, '--memory-type') ?? input?.memory_type,
    metadata,
    optionValue(args, '--bucket') ?? input?.bucket,
    optionValue(args, '--scope') ?? input?.scope,
    optionValue(args, '--semantic-key') ?? input?.semantic_key,
    optionValue(args, '--expires-at') ?? input?.expires_at
  ].some((v) => v !== undefined && v !== null);
  if (!hasMutable) {
    throw new UsageError('memory update requires at least one field to update (--content, --file, --path, --type, --metadata, --bucket, --scope, --semantic-key, or --expires-at).');
  }
  return { memoryId: memoryId.trim(), content, metadata, expectedVersion, input };
}

async function memoryUpdate(args, io, context, prepared = null) {
  const validated = prepared ?? await validateMemoryUpdate(args, io);
  const { memoryId, content, metadata, expectedVersion } = validated;
  const input = validated.input ?? await readJsonInput(args, io);
  const ifMatch = optionValue(args, '--if-match') ?? input?.if_match ?? (expectedVersion !== undefined ? String(expectedVersion) : undefined);
  const idempotencyKey = optionValue(args, '--idempotency-key') ?? input?.idempotency_key;
  const body = compact({
    content,
    path: optionValue(args, '--path') ?? input?.path,
    memory_type: optionValue(args, '--type') ?? optionValue(args, '--memory-type') ?? input?.memory_type,
    metadata,
    bucket: optionValue(args, '--bucket') ?? input?.bucket,
    scope: optionValue(args, '--scope') ?? input?.scope,
    semantic_key: optionValue(args, '--semantic-key') ?? input?.semantic_key,
    expires_at: optionValue(args, '--expires-at') ?? input?.expires_at,
    expected_version: expectedVersion
  });
  if (optionValue(args, '--semantic-key') === null && input?.semantic_key === null) body.semantic_key = null;
  if (optionValue(args, '--expires-at') === null && input?.expires_at === null) body.expires_at = null;
  const response = await context.client.request({
    method: 'PATCH',
    path: `/v1/memories/${encodePathSegment(memoryId, 'memory ID')}`,
    body,
    ifMatch,
    idempotencyKey,
    sideEffect: true
  });
  return {
    data: response.data,
    meta: compact({ etag: response.etag, idempotencyReplayed: response.idempotencyReplayed || undefined })
  };
}

async function validateMemoryStats(args, io) {
  assertKnownOptions(args, ['--scope', '--path', '--bucket', '--type', '--memory-type', '--status', '--source', '--since', '--until', '--group-by', '--top-n', '--team', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  if (singlePositional(args, 'memory stats')) throw new UsageError('memory stats does not accept positional arguments.');
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['scope', 'path', 'bucket', 'memory_type', 'status', 'source', 'since', 'until', 'group_by', 'top_n', 'team_id']);
  rejectInputFlagConflicts(input, [
    ['--scope', 'scope'], ['--path', 'path'], ['--bucket', 'bucket'],
    ['--type', 'memory_type'], ['--memory-type', 'memory_type'],
    ['--status', 'status'], ['--source', 'source'], ['--since', 'since'],
    ['--until', 'until'], ['--group-by', 'group_by'], ['--top-n', 'top_n'],
    ['--team', 'team_id']
  ], args);
  if (optionValue(args, '--type') !== null && optionValue(args, '--memory-type') !== null) {
    throw new UsageError('Cannot supply both --type and --memory-type.');
  }
  optionalRange(optionValue(args, '--top-n') ?? input?.top_n, '--top-n', 1, 200);
}

async function memoryStats(args, io, context) {
  const input = await readJsonInput(args, io);
  const topN = optionalRange(optionValue(args, '--top-n') ?? input?.top_n, '--top-n', 1, 200);
  return await context.client.request({
    method: 'GET',
    path: '/v1/memories/stats',
    query: compact({
      scope: optionValue(args, '--scope') ?? input?.scope,
      path: optionValue(args, '--path') ?? input?.path,
      bucket: optionValue(args, '--bucket') ?? input?.bucket,
      memory_type: optionValue(args, '--type') ?? optionValue(args, '--memory-type') ?? input?.memory_type,
      status: optionValue(args, '--status') ?? input?.status,
      source: optionValue(args, '--source') ?? input?.source,
      since: optionValue(args, '--since') ?? input?.since,
      until: optionValue(args, '--until') ?? input?.until,
      group_by: optionValue(args, '--group-by') ?? input?.group_by,
      top_n: topN,
      team_id: optionValue(args, '--team') ?? input?.team_id
    }),
    sideEffect: false,
    retry: 'bounded'
  });
}

async function validateMemoryRelationships(args, io) {
  assertKnownOptions(args, ['--id', '--limit', '--cursor', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['memory_id', 'limit', PAGINATION_CURSOR_FIELD]);
  rejectInputFlagConflicts(input, [['--id', 'memory_id'], ['--limit', 'limit'], ['--cursor', PAGINATION_CURSOR_FIELD]], args);
  const positionalId = singlePositional(args, 'memory relationships');
  const flagId = optionValue(args, '--id');
  if (positionalId && flagId) throw new UsageError('Memory ID cannot be supplied both positionally and via --id.');
  if ((positionalId || flagId) && input?.memory_id !== undefined) throw new UsageError('Memory ID cannot be supplied both positionally/via flags and in --input.');
  const memoryId = positionalId ?? flagId ?? input?.memory_id;
  if (typeof memoryId !== 'string' || !memoryId.trim()) throw new UsageError('memory relationships requires a logical memory ID.');
  encodePathSegment(memoryId.trim(), 'memory ID');
  optionalRange(optionValue(args, '--limit') ?? input?.limit, '--limit', 1, 100);
}

async function memoryRelationships(args, io, context) {
  const input = await readJsonInput(args, io);
  const memoryId = (singlePositional(args, 'memory relationships') ?? optionValue(args, '--id') ?? input?.memory_id).trim();
  const limit = optionalRange(optionValue(args, '--limit') ?? input?.limit, '--limit', 1, 100);
  const response = await context.client.request({
    method: 'GET',
    path: `/v1/memories/${encodePathSegment(memoryId, 'memory ID')}/relationships`,
    query: compact({
      limit,
      cursor: optionValue(args, '--cursor') ?? input?.cursor
    }),
    sideEffect: false,
    retry: 'bounded'
  });
  return {
    data: { memory_id: memoryId, ...(response.data && typeof response.data === 'object' ? response.data : { items: [] }) },
    meta: { nextCursor: response.data?.next_cursor ?? response.nextCursor ?? null }
  };
}

async function memoryDelete(args, io, context) {
  const input = await readJsonInput(args, io);
  const memoryId = (singlePositional(args, 'memory delete') ?? optionValue(args, '--id') ?? input?.id).trim();
  const reason = optionValue(args, '--reason') ?? input?.reason;
  const idempotencyKey = optionValue(args, '--idempotency-key') ?? input?.idempotency_key;
  await confirmRemoteAction(args, io, `Soft-delete memory ${memoryId}?`, `Confirmation required to soft-delete memory ${memoryId}; rerun with --yes.`);
  const body = { mode: 'soft_delete' };
  if (typeof reason === 'string' && reason.trim()) {
    body.reason = reason.trim();
  }
  return await context.client.request({
    method: 'POST',
    path: `/v1/memories/${encodePathSegment(memoryId, 'memory ID')}/forget`,
    body,
    idempotencyKey,
    sideEffect: true
  });
}

async function validateMemoryDelete(args, io) {
  assertKnownOptions(args, ['--id', '--reason', '--idempotency-key', '--yes', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['id', 'reason', 'idempotency_key']);
  rejectInputFlagConflicts(input, [['--id', 'id'], ['--reason', 'reason'], ['--idempotency-key', 'idempotency_key']], args);
  const positionalId = singlePositional(args, 'memory delete');
  const flagId = optionValue(args, '--id');
  if (positionalId && flagId) throw new UsageError('Memory ID cannot be supplied both positionally and via --id.');
  if ((positionalId || flagId) && input?.id !== undefined) throw new UsageError('Memory ID cannot be supplied both positionally/via flags and in --input.');
  const id = positionalId ?? flagId ?? input?.id;
  if (typeof id !== 'string' || !id.trim()) throw new UsageError('memory delete requires a memory ID.');
  encodePathSegment(id.trim(), 'memory ID');
}

async function memoryRestore(args, io, context) {
  const input = await readJsonInput(args, io);
  const memoryId = (singlePositional(args, 'memory restore') ?? optionValue(args, '--id') ?? input?.id).trim();
  const idempotencyKey = optionValue(args, '--idempotency-key') ?? input?.idempotency_key;
  await confirmRemoteAction(args, io, `Restore memory ${memoryId}?`, `Confirmation required to restore memory ${memoryId}; rerun with --yes.`);
  const reason = optionValue(args, '--reason') ?? input?.reason;
  const body = {};
  if (typeof reason === 'string' && reason.trim()) {
    body.reason = reason.trim();
  }
  try {
    return await context.client.request({
      method: 'POST',
      path: `/v1/memories/${encodePathSegment(memoryId, 'memory ID')}/restore`,
      body,
      idempotencyKey,
      sideEffect: true
    });
  } catch (error) {
    // Only a missing route means "this service has no REST restore". A 404
    // for the memory itself must surface as NOT_FOUND with its request ID.
    const routeCode = typeof error?.serviceCode === 'string' ? error.serviceCode.toLowerCase() : '';
    const genericNotFound = !routeCode && /^(?:not found|http 404)$/i.test(String(error?.message ?? '').trim());
    const routeMissing = error.httpStatus === 405
      || (error.httpStatus === 404 && (routeCode === 'route_not_found' || routeCode === 'endpoint_retired' || genericNotFound));
    if (routeMissing) {
      throw new ServiceClientError('REST restore endpoint is unavailable on this service. Restore is available through MCP restore_memory.', {
        code: 'REST_RESTORE_UNAVAILABLE',
        httpStatus: error.httpStatus,
        nextAction: 'Use MCP restore_memory to restore this memory.'
      });
    }
    throw error;
  }
}

async function validateMemoryRestore(args, io) {
  assertKnownOptions(args, ['--id', '--reason', '--idempotency-key', '--yes', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['id', 'reason', 'idempotency_key']);
  rejectInputFlagConflicts(input, [['--id', 'id'], ['--reason', 'reason'], ['--idempotency-key', 'idempotency_key']], args);
  const positionalId = singlePositional(args, 'memory restore');
  const flagId = optionValue(args, '--id');
  if (positionalId && flagId) throw new UsageError('Memory ID cannot be supplied both positionally and via --id.');
  if ((positionalId || flagId) && input?.id !== undefined) throw new UsageError('Memory ID cannot be supplied both positionally/via flags and in --input.');
  const id = positionalId ?? flagId ?? input?.id;
  if (typeof id !== 'string' || !id.trim()) throw new UsageError('memory restore requires a memory ID.');
  encodePathSegment(id.trim(), 'memory ID');
}

async function memoryList(args, io, context) {
  const input = await readJsonInput(args, io);
  const pathPrefixArg = optionValue(args, '--path-prefix') ?? input?.path_prefix;
  const projectArg = optionValue(args, '--project') ?? input?.project;
  const exactPath = hasFlag(args, '--exact-path') || optionalBooleanInput(input, 'exact_path') === true;
  const filterText = optionValue(args, '--query') ?? optionValue(args, '--filter') ?? input?.query ?? input?.filter ?? null;
  const typeFilter = optionValue(args, '--type') ?? input?.type ?? null;
  const all = hasFlag(args, '--all') || optionalBooleanInput(input, 'all') === true;
  const isHumanMode = !hasFlag(args, '--json');

  const rawLimit = optionValue(args, '--limit') ?? input?.limit;
  const rawOffset = optionValue(args, '--offset') ?? input?.offset;
  const limit = rawLimit !== undefined && rawLimit !== null
    ? parseIntegerInRange(rawLimit, '--limit', { min: 1, max: 500 })
    : 100;
  const offset = rawOffset !== undefined && rawOffset !== null
    ? parseIntegerInRange(rawOffset, '--offset', { min: 0, max: Number.MAX_SAFE_INTEGER })
    : 0;

  let typedPrefix = null;
  if (projectArg) {
    typedPrefix = exactPath ? `projects/${projectArg}` : `projects/${projectArg.toLowerCase()}`;
  } else if (pathPrefixArg !== undefined && pathPrefixArg !== null) {
    typedPrefix = pathPrefixArg;
  }

  function matchesItem(item) {
    if (typedPrefix !== null) {
      if (!matchesPathPrefix(item?.path ?? item?.memory_path, typedPrefix, exactPath, Boolean(projectArg))) {
        return false;
      }
    }
    if (typeFilter) {
      const itemType = String(item?.memory_type ?? item?.metadata?.memory_type ?? item?.type ?? '');
      if (itemType.toLowerCase() !== typeFilter.toLowerCase()) {
        return false;
      }
    }
    if (filterText) {
      const textToSearch = `${item?.content ?? ''} ${item?.path ?? item?.memory_path ?? ''}`.toLowerCase();
      if (!textToSearch.includes(filterText.toLowerCase())) {
        return false;
      }
    }
    return true;
  }

  const sortBy = optionValue(args, '--sort-by') ?? input?.sort_by;
  const sortOrder = optionValue(args, '--sort-order') ?? input?.sort_order;
  const sortQuery = compact({ sort_by: sortBy, sort_order: sortOrder });

  // Adaptive page fetcher: default limit 100, halves on RESPONSE_TOO_LARGE down to 25
  async function fetchPageAdaptive(baseQuery, requestedLimit = 100) {
    let currentLimit = requestedLimit;
    while (true) {
      try {
        const res = await context.client.request({
          method: 'GET',
          path: '/v1/memories',
          retry: 'bounded',
          sideEffect: false,
          query: { ...sortQuery, ...baseQuery, limit: currentLimit }
        });
        const memories = res?.data?.memories ?? (Array.isArray(res?.data) ? res.data : []);
        const total = res?.data?.total;
        return { memories, total, limitUsed: currentLimit };
      } catch (error) {
        const isPayloadTooLarge = error?.code === 'RESPONSE_TOO_LARGE'
          || (error?.httpStatus !== 429 && error?.httpStatus !== 403 && /response.*limit|payload.*too.*large|exceeded.*byte/i.test(error?.message || ''));
        if (isPayloadTooLarge) {
          if (currentLimit > 25) {
            currentLimit = Math.max(25, Math.floor(currentLimit / 2));
            continue;
          }
        }
        throw error;
      }
    }
  }

  const warnings = [];

  // Branch 1: --all
  if (all) {
    let effectiveServerPrefix = null;
    let serverPrefixWorked = false;
    if (typedPrefix !== null) {
      if (exactPath) {
        effectiveServerPrefix = typedPrefix;
        serverPrefixWorked = true;
      } else {
        const variants = buildServerPrefixVariants(typedPrefix);
        for (const variant of variants) {
          const probe = await fetchPageAdaptive({ path_prefix: variant, offset: 0 }, 100);
          if (probe.memories.length > 0 || (probe.total !== undefined && probe.total > 0)) {
            effectiveServerPrefix = variant;
            serverPrefixWorked = true;
            break;
          }
        }
      }
    }

    const maxItems = 10000;
    let totalFetched = 0;
    const allItems = [];
    let currentOffset = 0;
    const baseQuery = {};
    if (serverPrefixWorked && effectiveServerPrefix !== null) {
      baseQuery.path_prefix = effectiveServerPrefix;
    }

    while (totalFetched < maxItems) {
      const page = await fetchPageAdaptive({ ...baseQuery, offset: currentOffset }, 100);
      const mems = page.memories;
      if (mems.length === 0) break;
      totalFetched += mems.length;
      if (isHumanMode) writeLine(io.stderr, `Fetching memories... (${totalFetched})`);
      for (const item of mems) {
        if (matchesItem(item)) allItems.push(item);
      }
      if (mems.length < page.limitUsed) break;
      currentOffset += mems.length;
    }

    if (totalFetched >= maxItems) {
      warnings.push('Hit 10,000 item limit while auto-paging memories; results may be truncated.');
    }

    const unified = allItems.map((item) => unifyMemoryItem(item, { score: null }));
    const responseData = {
      total: unified.length,
      memories: unified,
      items: unified
    };
    for (let i = 0; i < unified.length; i += 1) {
      responseData[i] = unified[i];
    }
    return {
      data: responseData,
      meta: { warnings, nextCursor: null }
    };
  }

  // Branch 2: Standard single page when no client filters (--query, --filter, --type).
  // --project needs the segment-boundary filter (projects/demo must not match
  // projects/demo2), so it always takes the client-side scan below.
  if (!filterText && !typeFilter && !projectArg) {
    if (typedPrefix === null) {
      const page = await fetchPageAdaptive({ offset }, limit);
      const unified = page.memories.map((item) => unifyMemoryItem(item, { score: null }));
      const responseData = {
        total: page.total ?? unified.length,
        memories: unified,
        items: unified
      };
      for (let i = 0; i < unified.length; i += 1) {
        responseData[i] = unified[i];
      }
      return {
        data: responseData,
        meta: {
          warnings,
          nextCursor: (page.total !== null && page.total !== undefined && offset + unified.length < page.total)
            ? String(offset + unified.length)
            : null
        }
      };
    }

    if (exactPath) {
      const page = await fetchPageAdaptive({ path_prefix: typedPrefix, offset }, limit);
      const unified = page.memories.map((item) => unifyMemoryItem(item, { score: null }));
      const responseData = {
        total: page.total ?? unified.length,
        memories: unified,
        items: unified
      };
      for (let i = 0; i < unified.length; i += 1) {
        responseData[i] = unified[i];
      }
      return {
        data: responseData,
        meta: {
          warnings,
          nextCursor: (page.total !== null && page.total !== undefined && offset + unified.length < page.total)
            ? String(offset + unified.length)
            : null
        }
      };
    }

    const variants = buildServerPrefixVariants(typedPrefix);
    let lastPage = null;
    for (const variant of variants) {
      const page = await fetchPageAdaptive({ path_prefix: variant, offset }, limit);
      lastPage = page;
      if (page.memories.length > 0 || (page.total !== undefined && page.total > 0)) {
        const unified = page.memories.map((item) => unifyMemoryItem(item, { score: null }));
        const responseData = {
          total: page.total ?? unified.length,
          memories: unified,
          items: unified
        };
        for (let i = 0; i < unified.length; i += 1) {
          responseData[i] = unified[i];
        }
        return {
          data: responseData,
          meta: {
            warnings,
            nextCursor: (page.total !== null && page.total !== undefined && offset + unified.length < page.total)
              ? String(offset + unified.length)
              : null
          }
        };
      }
    }
    if (offset > 0 && lastPage) {
      const unified = lastPage.memories.map((item) => unifyMemoryItem(item, { score: null }));
      const responseData = {
        total: lastPage.total ?? unified.length,
        memories: unified,
        items: unified
      };
      for (let i = 0; i < unified.length; i += 1) {
        responseData[i] = unified[i];
      }
      return {
        data: responseData,
        meta: {
          warnings,
          nextCursor: (lastPage.total !== null && lastPage.total !== undefined && offset + unified.length < lastPage.total)
            ? String(offset + unified.length)
            : null
        }
      };
    }
  }

  // Branch 3: Client-side scan (for client filters or path normalization fallback)
  let effectiveServerPrefix = null;
  let serverPrefixWorked = false;
  if (exactPath) {
    // The prefix is sent verbatim; the scan below still pages through every
    // server page, so matches beyond the first page are not dropped.
    if (typedPrefix !== null) {
      effectiveServerPrefix = typedPrefix;
      serverPrefixWorked = true;
    }
  } else if (typedPrefix !== null && (filterText || typeFilter || projectArg)) {
    const variants = buildServerPrefixVariants(typedPrefix);
    for (const variant of variants) {
      const probe = await fetchPageAdaptive({ path_prefix: variant, offset: 0 }, 100);
      if (probe.memories.length > 0 || (probe.total !== undefined && probe.total > 0)) {
        effectiveServerPrefix = variant;
        serverPrefixWorked = true;
        break;
      }
    }
  }

  const matched = [];
  let scanOffset = 0;
  let totalScanned = 0;
  const maxScan = 10000;
  const baseQuery = {};
  if (serverPrefixWorked && effectiveServerPrefix !== null) {
    baseQuery.path_prefix = effectiveServerPrefix;
  }

  while (totalScanned < maxScan) {
    const page = await fetchPageAdaptive({ ...baseQuery, offset: scanOffset }, 100);
    const mems = page.memories;
    if (mems.length === 0) break;
    totalScanned += mems.length;
    if (isHumanMode) writeLine(io.stderr, `Fetching memories... (${totalScanned})`);
    for (const item of mems) {
      if (matchesItem(item)) matched.push(item);
    }
    // Stop one match past the requested window, so nextCursor can tell the
    // caller that more matches exist.
    if (matched.length > offset + limit || mems.length < page.limitUsed) break;
    scanOffset += mems.length;
  }

  if (totalScanned >= maxScan) {
    warnings.push('Hit 10,000 item limit while scanning memories; results may be truncated.');
  }

  const finalItems = matched.slice(offset, offset + limit);
  const unified = finalItems.map((item) => unifyMemoryItem(item, { score: null }));
  const responseData = {
    total: matched.length,
    memories: unified,
    items: unified
  };
  for (let i = 0; i < unified.length; i += 1) {
    responseData[i] = unified[i];
  }
  return {
    data: responseData,
    meta: {
      warnings,
      nextCursor: (matched.length > offset + unified.length)
        ? String(offset + unified.length)
        : null
    }
  };
}

async function validateMemoryList(args, io) {
  assertKnownOptions(args, [
    '--path-prefix', '--project', '--exact-path',
    '--query', '--filter', '--type', '--sort-by', '--sort-order', '--all',
    '--limit', '--offset',
    '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json'
  ]);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, [
    'path_prefix', 'project', 'exact_path',
    'query', 'filter', 'type', 'sort_by', 'sort_order', 'all',
    'limit', 'offset'
  ]);
  rejectInputFlagConflicts(input, [
    ['--path-prefix', 'path_prefix'],
    ['--project', 'project'],
    ['--query', 'query'],
    ['--filter', 'filter'],
    ['--type', 'type'],
    ['--sort-by', 'sort_by'],
    ['--sort-order', 'sort_order'],
    ['--limit', 'limit'],
    ['--offset', 'offset']
  ], args);
  for (const field of ['path_prefix', 'project', 'query', 'filter', 'type', 'sort_by', 'sort_order']) {
    if (input?.[field] !== undefined && input?.[field] !== null && typeof input[field] !== 'string') {
      throw new UsageError(`input.${field} must be a string.`);
    }
  }
  const sortOrder = optionValue(args, '--sort-order') ?? input?.sort_order;
  if (sortOrder !== undefined && sortOrder !== null && !['asc', 'desc'].includes(String(sortOrder).toLowerCase())) {
    throw new UsageError('--sort-order must be asc or desc.');
  }

  const pathPrefix = optionValue(args, '--path-prefix') ?? input?.path_prefix;
  const project = optionValue(args, '--project') ?? input?.project;
  if (pathPrefix !== undefined && pathPrefix !== null && project !== undefined && project !== null) {
    throw new UsageError('Cannot supply both --path-prefix and --project.');
  }

  const query = optionValue(args, '--query') ?? input?.query;
  const filter = optionValue(args, '--filter') ?? input?.filter;
  if (query !== undefined && query !== null && filter !== undefined && filter !== null && query !== filter) {
    throw new UsageError('Cannot supply both --query and --filter.');
  }

  const rawLimit = optionValue(args, '--limit') ?? input?.limit;
  if (rawLimit !== undefined && rawLimit !== null) {
    parseIntegerInRange(rawLimit, '--limit', { min: 1, max: 500 });
  }

  const rawOffset = optionValue(args, '--offset') ?? input?.offset;
  if (rawOffset !== undefined && rawOffset !== null) {
    parseIntegerInRange(rawOffset, '--offset', { min: 0, max: Number.MAX_SAFE_INTEGER });
  }

  optionalBooleanInput(input, 'exact_path');
  optionalBooleanInput(input, 'all');
}

async function memorySearch(args, io, context) {
  assertKnownOptions(args, ['--limit', '--team', '--bucket', '--path', '--prefer-working', '--expand-documents', '--keyword', '--exact', ...TIME_FILTER_KNOWN_OPTIONS, '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['query', 'limit', 'team_id', 'bucket', 'path', 'prefer_working', 'expand_documents', 'keyword', 'exact', ...TIME_FILTER_INPUT_FIELDS]);
  rejectInputFlagConflicts(input, [['--limit', 'limit'], ['--team', 'team_id'], ['--bucket', 'bucket'], ['--path', 'path'], ['--prefer-working', 'prefer_working'], ['--expand-documents', 'expand_documents'], ['--keyword', 'keyword'], ['--exact', 'exact'], ...TIME_FILTER_CONFLICT_PAIRS], args);
  const queryArg = singlePositional(args, 'memory search');
  const query = queryArg ?? input?.query;
  if (queryArg && input?.query !== undefined) throw new UsageError('Search query cannot be supplied both positionally and in --input.');
  if (typeof query !== 'string' || !query.trim()) throw new UsageError('memory search requires a query.');
  const timeFilters = extractTimeFilterValues(args, input, { allowHypotheticalAnswer: false });
  const rawLimit = optionValue(args, '--limit') ?? input?.limit;
  const keyword = optionValue(args, '--keyword') ?? input?.keyword;
  const exact = optionValue(args, '--exact') ?? input?.exact;
  const response = await context.client.request({
    method: 'GET', path: '/api/v1/recall', retry: 'bounded', sideEffect: false,
    query: compact({
      query,
      limit: rawLimit === undefined || rawLimit === null ? undefined : parseIntegerInRange(rawLimit, '--limit', { min: 1, max: 5000 }),
      team_id: optionValue(args, '--team') ?? input?.team_id,
      bucket: optionValue(args, '--bucket') ?? input?.bucket,
      path: optionValue(args, '--path') ?? input?.path,
      prefer_working: hasFlag(args, '--prefer-working') ? true : optionalBooleanInput(input, 'prefer_working'),
      ...timeFilters
    })
  });
  const data = response?.data ?? null;
  const items = Array.isArray(data) ? data : Array.isArray(data?.results) ? data.results : Array.isArray(data?.items) ? data.items : [];
  const expandDocuments = hasFlag(args, '--expand-documents') || optionalBooleanInput(input, 'expand_documents') === true;
  await processDocumentStubs(items, {
    expandDocuments,
    client: context.client,
    teamId: optionValue(args, '--team') ?? input?.team_id
  });
  const reranked = rerankSearchResults(items, { keyword, exact });
  const unified = reranked.map((item) => unifyMemoryItem(item, { score: item.similarity ?? item.score ?? null }));
  const unifiedData = {
    results: unified,
    items: unified,
    ...(data?.coverage !== undefined ? { coverage: data.coverage } : {})
  };
  for (let i = 0; i < unified.length; i += 1) {
    unifiedData[i] = unified[i];
  }
  response.data = unifiedData;
  return response;
}

async function validateMemorySearch(args, io) {
  assertKnownOptions(args, ['--limit', '--team', '--bucket', '--path', '--prefer-working', '--expand-documents', '--keyword', '--exact', ...TIME_FILTER_KNOWN_OPTIONS, '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['query', 'limit', 'team_id', 'bucket', 'path', 'prefer_working', 'expand_documents', 'keyword', 'exact', ...TIME_FILTER_INPUT_FIELDS]);
  rejectInputFlagConflicts(input, [['--limit', 'limit'], ['--team', 'team_id'], ['--bucket', 'bucket'], ['--path', 'path'], ['--prefer-working', 'prefer_working'], ['--expand-documents', 'expand_documents'], ['--keyword', 'keyword'], ['--exact', 'exact'], ...TIME_FILTER_CONFLICT_PAIRS], args);
  const queryArg = singlePositional(args, 'memory search');
  if (queryArg && input?.query !== undefined) throw new UsageError('Search query cannot be supplied both positionally and in --input.');
  const query = queryArg ?? input?.query;
  if (typeof query !== 'string' || !query.trim()) throw new UsageError('memory search requires a query.');
  const rawLimit = optionValue(args, '--limit') ?? input?.limit;
  if (rawLimit !== undefined && rawLimit !== null) parseIntegerInRange(rawLimit, '--limit', { min: 1, max: 5000 });
  optionalBooleanInput(input, 'prefer_working');
  optionalBooleanInput(input, 'expand_documents');
  extractTimeFilterValues(args, input, { allowHypotheticalAnswer: false });
}

async function contextRecall(args, io, context) {
  assertKnownOptions(args, ['--include-knowledge', '--max-tokens', '--max-items', '--team', '--expand-documents', ...CONTEXT_RECALL_TIME_FILTER_KNOWN_OPTIONS, '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['query', 'include_knowledge', 'team_id', 'scope', 'limit', 'max_items', 'max_tokens', 'path', 'bucket', 'memory_type', 'status', 'threshold', 'prefer_working', 'expand_documents', ...CONTEXT_RECALL_TIME_FILTER_INPUT_FIELDS]);
  rejectInputFlagConflicts(input, [['--team', 'team_id'], ['--include-knowledge', 'include_knowledge'], ['--max-tokens', 'max_tokens'], ['--max-items', 'max_items'], ['--expand-documents', 'expand_documents'], ...CONTEXT_RECALL_TIME_FILTER_CONFLICT_PAIRS], args);
  const queryArg = singlePositional(args, 'context recall');
  const query = queryArg ?? input?.query;
  if (queryArg && input?.query !== undefined) throw new UsageError('Context query cannot be supplied both positionally and in --input.');
  if (typeof query !== 'string' || !query.trim()) throw new UsageError('context recall requires a query.');
  const timeFilters = extractTimeFilterValues(args, input, { allowHypotheticalAnswer: true });
  const includeKnowledge = hasFlag(args, '--include-knowledge') ? true : optionalBooleanInput(input, 'include_knowledge');
  const body = compact({
    ...input,
    query,
    include_knowledge: includeKnowledge,
    max_tokens: optionalRange(optionValue(args, '--max-tokens') ?? input?.max_tokens, '--max-tokens', 1, 100000),
    max_items: optionalRange(optionValue(args, '--max-items') ?? input?.max_items, '--max-items', 1, 500),
    prefer_working: optionalBooleanInput(input, 'prefer_working'),
    team_id: optionValue(args, '--team') ?? input?.team_id,
    ...timeFilters
  });
  delete body.expand_documents;
  delete body['time-order'];
  delete body['owner-timezone'];
  delete body['reference-time'];
  delete body['hypothetical-answer'];
  delete body['temporal-axis-mode'];
  delete body['query-mode'];
  const response = await context.client.request({ method: 'POST', path: '/api/v1/recall/context', body, sideEffect: false, retry: 'bounded' });
  const data = response?.data ?? null;
  const items = Array.isArray(data?.items) ? data.items : Array.isArray(data?.memories) ? data.memories : [];
  const expandDocuments = hasFlag(args, '--expand-documents') || optionalBooleanInput(input, 'expand_documents') === true;
  await processDocumentStubs(items, {
    expandDocuments,
    client: context.client,
    teamId: optionValue(args, '--team') ?? input?.team_id
  });
  if (typeof data?.context_text === 'string') {
    let updatedContextText = data.context_text;
    for (const item of items) {
      if (item.expanded && item._originalContent && updatedContextText.includes(item._originalContent)) {
        updatedContextText = updatedContextText.replace(item._originalContent, () => item.content);
      }
    }
    data.context_text = updatedContextText;
  }
  const unified = items.map((item) => unifyMemoryItem(item, { score: item.score ?? null }));
  const unifiedData = (typeof data === 'object' && data !== null) ? { ...data } : {};
  unifiedData.items = unified;
  unifiedData.memories = unified;
  if (data?.context_text !== undefined) unifiedData.context_text = data.context_text;
  for (let i = 0; i < unified.length; i += 1) {
    unifiedData[i] = unified[i];
  }
  response.data = unifiedData;
  if (includeKnowledge) {
    let tokenScopes = null;
    if (context.token && typeof context.token === 'string') {
      const parts = context.token.split('.');
      if (parts.length === 3) {
        try {
          const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
          if (Array.isArray(payload.scopes)) tokenScopes = payload.scopes;
          else if (typeof payload.scope === 'string') tokenScopes = payload.scope.split(/[\s,]+/);
        } catch {}
      }
    }
    const hasKnowledgeContent = Boolean(
      data?.knowledge ||
      data?.coverage?.knowledge === true ||
      (Array.isArray(data?.items) && data.items.some((it) => it.source === 'knowledge' || it.type === 'knowledge' || it.knowledge_id || it.base_id))
    );
    const knowledgeExplicitlySkipped = Boolean(
      data?.knowledge_skipped ||
      data?.knowledge_items_skipped ||
      data?.coverage?.knowledge === false ||
      data?.knowledge_error ||
      data?.knowledge_status === 'skipped' ||
      (Array.isArray(data?.skipped_sources) && data.skipped_sources.includes('knowledge')) ||
      (Array.isArray(data?.warnings) && data.warnings.some((w) => /knowledge/i.test(w)))
    );
    const lacksKnowledgeScope = tokenScopes ? !tokenScopes.includes('knowledge:read') : false;
    const shouldWarn = knowledgeExplicitlySkipped || lacksKnowledgeScope || (!hasKnowledgeContent && !data?.coverage?.knowledge && !data?.knowledge);
    if (shouldWarn) {
      response.meta = response.meta ?? {};
      response.meta.warnings = response.meta.warnings ?? [];
      if (!response.meta.warnings.some((w) => /knowledge/i.test(w))) {
        response.meta.warnings.push('Knowledge search was skipped (requires knowledge:read scope).');
      }
    }
  }
  return response;
}

async function validateContextRecall(args, io) {
  assertKnownOptions(args, ['--include-knowledge', '--max-tokens', '--max-items', '--team', '--expand-documents', ...CONTEXT_RECALL_TIME_FILTER_KNOWN_OPTIONS, '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['query', 'include_knowledge', 'team_id', 'scope', 'limit', 'max_items', 'max_tokens', 'path', 'bucket', 'memory_type', 'status', 'threshold', 'prefer_working', 'expand_documents', ...CONTEXT_RECALL_TIME_FILTER_INPUT_FIELDS]);
  rejectInputFlagConflicts(input, [['--team', 'team_id'], ['--include-knowledge', 'include_knowledge'], ['--max-tokens', 'max_tokens'], ['--max-items', 'max_items'], ['--expand-documents', 'expand_documents'], ...CONTEXT_RECALL_TIME_FILTER_CONFLICT_PAIRS], args);
  const queryArg = singlePositional(args, 'context recall');
  if (queryArg && input?.query !== undefined) throw new UsageError('Context query cannot be supplied both positionally and in --input.');
  const query = queryArg ?? input?.query;
  if (typeof query !== 'string' || !query.trim()) throw new UsageError('context recall requires a query.');
  optionalBooleanInput(input, 'include_knowledge');
  optionalBooleanInput(input, 'prefer_working');
  optionalBooleanInput(input, 'expand_documents');
  optionalRange(optionValue(args, '--max-tokens') ?? input?.max_tokens, '--max-tokens', 1, 100000);
  optionalRange(optionValue(args, '--max-items') ?? input?.max_items, '--max-items', 1, 500);
  extractTimeFilterValues(args, input, { allowHypotheticalAnswer: true });
}

async function stateSave(args, io, context) {
  assertKnownOptions(args, ['--state-key', '--content', '--current-task', '--next-action', '--blocked-reason', '--bucket', '--scope', '--ttl-seconds', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['state_key', 'content', 'current_task', 'next_action', 'blocked_reason', 'metadata', 'source', 'bucket', 'scope', 'path', 'ttl_seconds']);
  rejectInputFlagConflicts(input, [['--state-key', 'state_key'], ['--content', 'content'], ['--current-task', 'current_task'], ['--next-action', 'next_action'], ['--blocked-reason', 'blocked_reason'], ['--bucket', 'bucket'], ['--scope', 'scope'], ['--ttl-seconds', 'ttl_seconds']], args);
  const ttl = optionValue(args, '--ttl-seconds') ?? input?.ttl_seconds;
  const body = compact({
    ...input,
    state_key: optionValue(args, '--state-key') ?? input?.state_key ?? 'active_task',
    content: optionValue(args, '--content') ?? input?.content,
    current_task: optionValue(args, '--current-task') ?? input?.current_task,
    next_action: optionValue(args, '--next-action') ?? input?.next_action,
    blocked_reason: optionValue(args, '--blocked-reason') ?? input?.blocked_reason,
    bucket: optionValue(args, '--bucket') ?? input?.bucket ?? 'work',
    scope: optionValue(args, '--scope') ?? input?.scope,
    ttl_seconds: ttl === undefined || ttl === null ? undefined : parseIntegerInRange(ttl, '--ttl-seconds', { min: 0, max: 604800 })
  });
  if (!body.content && !body.current_task && !body.next_action && !body.blocked_reason) throw new UsageError('state save requires content or a structured state field.');
  return await context.client.request({ method: 'POST', path: '/api/v1/update_state', body, sideEffect: true });
}

async function stateRestore(args, io, context) {
  assertKnownOptions(args, ['--state-key', '--bucket', '--scope', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['state_key', 'bucket', 'scope']);
  rejectInputFlagConflicts(input, [['--state-key', 'state_key'], ['--bucket', 'bucket'], ['--scope', 'scope']], args);
  const body = compact({ operation: 'state-restore', arguments: compact({
    state_key: optionValue(args, '--state-key') ?? input?.state_key ?? 'active_task',
    bucket: optionValue(args, '--bucket') ?? input?.bucket ?? 'work',
    scope: optionValue(args, '--scope') ?? input?.scope
  }) });
  return await context.client.request({ method: 'POST', path: '/api/v1/skill/operations', body, sideEffect: false, retry: 'bounded' });
}

async function validateStateSave(args, io) {
  assertKnownOptions(args, ['--state-key', '--content', '--current-task', '--next-action', '--blocked-reason', '--bucket', '--scope', '--ttl-seconds', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['state_key', 'content', 'current_task', 'next_action', 'blocked_reason', 'metadata', 'source', 'bucket', 'scope', 'path', 'ttl_seconds']);
  rejectInputFlagConflicts(input, [['--state-key', 'state_key'], ['--content', 'content'], ['--current-task', 'current_task'], ['--next-action', 'next_action'], ['--blocked-reason', 'blocked_reason'], ['--bucket', 'bucket'], ['--scope', 'scope'], ['--ttl-seconds', 'ttl_seconds']], args);
  const ttl = optionValue(args, '--ttl-seconds') ?? input?.ttl_seconds;
  if (ttl !== undefined && ttl !== null) parseIntegerInRange(ttl, '--ttl-seconds', { min: 0, max: 604800 });
  if (!(optionValue(args, '--content') ?? input?.content ?? optionValue(args, '--current-task') ?? input?.current_task ?? optionValue(args, '--next-action') ?? input?.next_action ?? optionValue(args, '--blocked-reason') ?? input?.blocked_reason)) throw new UsageError('state save requires content or a structured state field.');
}

async function validateStateRestore(args, io) {
  assertKnownOptions(args, ['--state-key', '--bucket', '--scope', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['state_key', 'bucket', 'scope']);
  rejectInputFlagConflicts(input, [['--state-key', 'state_key'], ['--bucket', 'bucket'], ['--scope', 'scope']], args);
}

async function validateRestartSnapshot(args, io) {
  assertKnownOptions(args, ['--state-key', '--bucket', '--scope', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['session_id', 'state_key', 'timeline_limit', 'reminder_limit', 'decision_limit', 'metadata', 'source', 'bucket', 'scope', 'path', 'ttl_seconds']);
  rejectInputFlagConflicts(input, [['--state-key', 'state_key'], ['--bucket', 'bucket'], ['--scope', 'scope']], args);
  optionalRange(input?.timeline_limit, 'timeline_limit', 0, 100);
  optionalRange(input?.reminder_limit, 'reminder_limit', 0, 100);
  optionalRange(input?.decision_limit, 'decision_limit', 0, 100);
  optionalRange(input?.ttl_seconds, 'ttl_seconds', 0, 604800);
}

async function restartSnapshot(args, io, context) {
  assertKnownOptions(args, ['--state-key', '--bucket', '--scope', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['session_id', 'state_key', 'timeline_limit', 'reminder_limit', 'decision_limit', 'metadata', 'source', 'bucket', 'scope', 'path', 'ttl_seconds']);
  rejectInputFlagConflicts(input, [['--state-key', 'state_key'], ['--bucket', 'bucket'], ['--scope', 'scope']], args);
  const body = compact({
    ...input,
    state_key: optionValue(args, '--state-key') ?? input?.state_key ?? 'active_task',
    bucket: optionValue(args, '--bucket') ?? input?.bucket ?? 'work',
    scope: optionValue(args, '--scope') ?? input?.scope,
    timeline_limit: optionalRange(input?.timeline_limit, 'timeline_limit', 0, 100),
    reminder_limit: optionalRange(input?.reminder_limit, 'reminder_limit', 0, 100),
    decision_limit: optionalRange(input?.decision_limit, 'decision_limit', 0, 100),
    ttl_seconds: optionalRange(input?.ttl_seconds, 'ttl_seconds', 0, 604800)
  });
  return await context.client.request({ method: 'POST', path: '/api/v1/restart/snapshot', body, sideEffect: true });
}

async function restartRestore(args, io, context) {
  assertKnownOptions(args, ['--snapshot-id', '--state-key', '--bucket', '--scope', '--preview', '--apply', '--yes', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['snapshot_id', 'source_session_id', 'target_session_id', 'state_key', 'restore_state', 'record_restore_event', 'ttl_seconds', 'source', 'bucket', 'scope']);
  rejectInputFlagConflicts(input, [['--snapshot-id', 'snapshot_id'], ['--state-key', 'state_key'], ['--bucket', 'bucket'], ['--scope', 'scope']], args);
  const preview = hasFlag(args, '--preview');
  const apply = hasFlag(args, '--apply');
  if (preview === apply) throw new UsageError('restart restore requires exactly one of --preview or --apply.');
  if (input?.restore_state !== undefined || input?.record_restore_event !== undefined) throw new UsageError('Use --preview or --apply to select restore intent; restore_state and record_restore_event are no longer accepted from --input.');
  if (apply) await confirmRemoteAction(args, io, 'Apply this restart snapshot and record the restore event?');
  const body = compact({ ...input, snapshot_id: optionValue(args, '--snapshot-id') ?? input?.snapshot_id, state_key: optionValue(args, '--state-key') ?? input?.state_key, bucket: optionValue(args, '--bucket') ?? input?.bucket, scope: optionValue(args, '--scope') ?? input?.scope, restore_state: apply, record_restore_event: apply, ttl_seconds: optionalRange(input?.ttl_seconds, 'ttl_seconds', 0, 604800) });
  if (!body.snapshot_id && !body.source_session_id && !body.state_key) throw new UsageError('restart restore requires --snapshot-id <id> or --state-key <key>.');
  return await context.client.request({ method: 'POST', path: '/api/v1/restart/restore', body, sideEffect: apply, retry: preview ? 'bounded' : 'none' });
}

async function validateRestartRestore(args, io) {
  assertKnownOptions(args, ['--snapshot-id', '--state-key', '--bucket', '--scope', '--preview', '--apply', '--yes', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['snapshot_id', 'source_session_id', 'target_session_id', 'state_key', 'restore_state', 'record_restore_event', 'ttl_seconds', 'source', 'bucket', 'scope']);
  rejectInputFlagConflicts(input, [['--snapshot-id', 'snapshot_id'], ['--state-key', 'state_key'], ['--bucket', 'bucket'], ['--scope', 'scope']], args);
  if (hasFlag(args, '--preview') === hasFlag(args, '--apply')) throw new UsageError('restart restore requires exactly one of --preview or --apply.');
  if (input?.restore_state !== undefined || input?.record_restore_event !== undefined) throw new UsageError('Use --preview or --apply to select restore intent; restore_state and record_restore_event are no longer accepted from --input.');
  if (!(optionValue(args, '--snapshot-id') ?? input?.snapshot_id ?? input?.source_session_id ?? optionValue(args, '--state-key') ?? input?.state_key)) {
    throw new UsageError('restart restore requires --snapshot-id <id> or --state-key <key>.');
  }
}

async function runServiceCommand(command, args, io, handler, validate = null) {
  const outputJson = hasFlag(args, '--json');
  try {
    if (validate) await validate(args, io);
    const context = await serviceContext(args, io);
    const response = await handler(args, io, context);
    // A 204/empty body yields `data: null`; that must stay null instead of
    // falling back to the transport wrapper (status, headers, ...).
    const data = response && typeof response === 'object' && Object.hasOwn(response, 'data') ? response.data : response;
    const etag = response?.meta?.etag ?? response?.etag;
    const requestId = response?.meta?.requestId ?? response?.requestId;
    const idempotencyReplayed = response?.meta?.idempotencyReplayed ?? (response?.idempotencyReplayed || undefined);
    const meta = {
      ...(etag ? { etag } : {}),
      ...(requestId ? { requestId } : {}),
      ...(idempotencyReplayed ? { idempotencyReplayed } : {}),
      ...(response?.meta ?? {}),
      nextCursor: response?.meta?.nextCursor ?? response?.nextCursor ?? data?.next_cursor ?? data?.nextCursor ?? null
    };
    if (outputJson) writeSuccess(io, command, data, meta);
    else writeHumanServiceResult(io, command, data, meta);
    return 0;
  } catch (error) {
    if (outputJson) writeFailure(io, command, error);
    else writeHumanServiceFailure(io, error);
    return errorToExitCode(error);
  }
}

function singlePositional(args, command) {
  const optionsWithValue = new Set([
    '--input', '--content', '--file', '--path', '--bucket', '--scope', '--team', '--limit',
    '--max-tokens', '--max-items', '--state-key', '--current-task', '--next-action',
    '--blocked-reason', '--ttl-seconds', '--snapshot-id', '--base-url', '--url',
    '--timeout-ms', '--deadline', '--keyword', '--exact', '--path-prefix',
    '--project', '--query', '--filter', '--type', '--memory-type', '--metadata',
    '--semantic-key', '--expires-at', '--expected-version', '--if-match',
    '--idempotency-key', '--sort-by', '--sort-order', '--status', '--source',
    '--group-by', '--top-n', '--cursor', '--offset', '--id', '--reason',
    ...CONTEXT_RECALL_TIME_FILTER_KNOWN_OPTIONS
  ]);
  const values = [];
  let endOfOptions = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--' && !endOfOptions) { endOfOptions = true; continue; }
    if (!endOfOptions && token.startsWith('-') && !token.startsWith('--') && token !== '-') throw new UsageError(`Unsupported short option: ${token}.`);
    if (endOfOptions || (!token.startsWith('--') && token !== '-')) values.push(token);
    if (!endOfOptions && optionsWithValue.has(token)) index += 1;
  }
  if (values.length > 1) throw new UsageError(`${command} accepts exactly one positional argument.`);
  return values[0] ?? null;
}

function compact(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== null));
}

function optionalRange(value, name, min, max) {
  return value === undefined || value === null ? undefined : parseIntegerInRange(value, name, { min, max });
}
