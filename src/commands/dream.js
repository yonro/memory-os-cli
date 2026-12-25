import { encodePathSegment, hasFlag, optionValue, parseIntegerInRange, parsePositiveInteger } from '../core/args.js';
import { randomUUID } from 'node:crypto';
import { UsageError } from '../core/errors.js';
import { writeLine } from '../core/io.js';
import { sleep } from '../core/runtime.js';
import { assertKnownOptions, assertNoUnknownInputFields, booleanInput, PAGINATION_CURSOR_FIELD, readJsonInput, rejectInputFlagConflicts } from '../api/input.js';
import { createReadReceipt, prepareReadReceiptOut, readAndValidateReceipt, writeReadReceipt } from '../api/read-receipt.js';
import { InterruptedError, PrerequisiteRequiredError, ServiceClientError, UnknownOutcomeError, errorToExitCode } from '../api/errors.js';
import { writeFailure, writeSuccess } from '../api/envelope.js';
import { serviceContext } from '../api/service-context.js';
import { writeHumanServiceHelp, writeServiceHelpSchema } from '../api/contracts/help-schema.js';
import { writeHumanServiceFailure, writeHumanServiceResult } from '../api/service-output.js';
import { confirmRemoteAction } from '../api/confirmation.js';
import { preflightServiceHandler } from '../api/local-preflight.js';

export async function dreamCommand(args, io) {
  const subcommand = args[0] ?? 'help';
  if (subcommand === 'help' || hasFlag(args, '--help') || hasFlag(args, '-h')) {
    if (subcommand !== 'help' && hasFlag(args, '--json') && writeServiceHelpSchema(io, `dream.${subcommand}`)) return 0;
    if (subcommand !== 'help' && writeHumanServiceHelp(io, `dream.${subcommand}`)) return 0;
    writeLine(io.stdout, 'Dream commands:');
    writeLine(io.stdout, '  xmemo dream preview [--window-days <n>] [--wait] [--json]');
    writeLine(io.stdout, '  xmemo dream list [--limit <n>] [--cursor <cursor>] [--status <status>] [--trigger-kind <kind>] [--team <id>] [--json]');
    writeLine(io.stdout, '  xmemo dream show <run-id> [--wait] [--json]');
    writeLine(io.stdout, '  xmemo dream digest (<run-id>|--latest) [--kind <kind>] [--limit <n>] [--offset <n>] [--team <id>] [--json]');
    writeLine(io.stdout, '  xmemo dream feed [--limit <n>] [--cursor <cursor>] [--kind <kind>] [--run-id <id>] [--team <id>] [--json]');
    writeLine(io.stdout, '  xmemo dream apply <run-id> --item <id> --from <view.json> --yes [--json]');
    writeLine(io.stdout, '  xmemo dream cancel <run-id> --yes [--team <id>] [--json]');
    return 0;
  }
  if (subcommand === 'preview') return await run('dream.preview', args.slice(1), io, previewDream);
  if (subcommand === 'list') return await run('dream.list', args.slice(1), io, listDream);
  if (subcommand === 'show') return await run('dream.show', args.slice(1), io, showDream, preflightReceiptOut);
  if (subcommand === 'digest') return await run('dream.digest', args.slice(1), io, digestDream);
  if (subcommand === 'feed') return await run('dream.feed', args.slice(1), io, feedDream);
  if (subcommand === 'apply') return await run('dream.apply', args.slice(1), io, applyDream);
  if (subcommand === 'cancel') return await run('dream.cancel', args.slice(1), io, cancelDream);
  throw new UsageError(`Unknown dream command: ${subcommand}`);
}

async function previewDream(args, io, context) {
  assertKnownOptions(args, ['--window-days', '--wait', '--wait-timeout', '--idempotency-key', '--team', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['window_days', 'idempotency_key', 'wait', 'wait_timeout', 'team_id']);
  rejectInputFlagConflicts(input, [['--window-days', 'window_days'], ['--idempotency-key', 'idempotency_key'], ['--wait', 'wait'], ['--wait-timeout', 'wait_timeout'], ['--team', 'team_id']], args);
  const teamId = optionValue(args, '--team') ?? input?.team_id;
  const wait = hasFlag(args, '--wait') || booleanInput(input, 'wait');
  const waitTimeout = parseIntegerInRange(optionValue(args, '--wait-timeout') ?? input?.wait_timeout ?? 120000, '--wait-timeout', { min: 1, max: 2_147_483_647 });
  const idempotencyKey = optionValue(args, '--idempotency-key') ?? input?.idempotency_key ?? randomUUID();
  if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.length > 256) throw new UsageError('idempotency_key must be a non-empty string of at most 256 characters.');
  const rawWindowDays = optionValue(args, '--window-days') ?? input?.window_days;
  const body = compact({ window_days: rawWindowDays === undefined ? undefined : parseIntegerInRange(rawWindowDays, '--window-days', { min: 1, max: 365 }), idempotency_key: idempotencyKey });
  const settingsResponse = await context.client.request({ method: 'GET', path: '/api/v1/me/dream/settings', query: compact({ team_id: teamId }), retry: 'bounded' });
  const settings = settingsResponse.data;
  if (settings?.enabled === false || settings?.mode === 'off' || settings?.entitlement?.can_preview === false) {
    throw new PrerequisiteRequiredError('Dream preview is disabled; CLI will not change Dream settings.', { data: { settings }, nextAction: 'Enable Dream preview in the management UI, then retry.' });
  }
  let response;
  try {
    response = await context.client.request({ method: 'POST', path: '/api/v1/me/dream/runs', query: compact({ team_id: teamId }), body, sideEffect: true });
  } catch (error) {
    if (error instanceof UnknownOutcomeError) {
      error.data = { ...(error.data ?? {}), idempotency_key: idempotencyKey };
    }
    throw error;
  }
  const entitlementAllowsApply = settings?.entitlement?.can_apply !== false;
  const applyAvailable = settings?.enabled !== false && settings?.mode === 'confirm_each_run' && entitlementAllowsApply;
  const applyUnavailableReason = applyAvailable
    ? null
    : settings?.mode !== 'confirm_each_run'
      ? 'Dream settings mode must be confirm_each_run before a preview can be applied.'
      : 'The current entitlement does not allow Dream apply.';
  let result = response.data;
  if (!result?.run?.run_id && !result?.run?.id) throw new UnknownOutcomeError('Dream preview returned no run ID; verify the same idempotency key before retrying.', { data: { idempotency_key: idempotencyKey } });
  if (wait) result = await waitForDream(context, result?.run?.run_id ?? result?.run?.id, args, null, waitTimeout, teamId);
  result = { ...result, applyAvailable, applyUnavailableReason };
  return { data: result };
}

async function listDream(args, io, context) {
  assertKnownOptions(args, ['--limit', '--cursor', '--status', '--trigger-kind', '--team', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  if (positional(args)) throw new UsageError('dream list does not accept positional arguments.');
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['limit', PAGINATION_CURSOR_FIELD, 'status', 'trigger_kind', 'team_id']);
  rejectInputFlagConflicts(input, [['--limit', 'limit'], ['--cursor', PAGINATION_CURSOR_FIELD], ['--status', 'status'], ['--trigger-kind', 'trigger_kind'], ['--team', 'team_id']], args);
  const rawLimit = optionValue(args, '--limit') ?? input?.limit;
  const limit = rawLimit === undefined || rawLimit === null ? undefined : parseIntegerInRange(rawLimit, '--limit', { min: 1, max: 100 });
  const cursor = optionValue(args, '--cursor') ?? input?.cursor;
  const status = optionValue(args, '--status') ?? input?.status;
  const triggerKind = optionValue(args, '--trigger-kind') ?? input?.trigger_kind;
  const teamId = optionValue(args, '--team') ?? input?.team_id;
  const response = await context.client.request({
    method: 'GET',
    path: '/api/v1/me/dream/runs',
    query: compact({ team_id: teamId, limit, cursor, status, trigger_kind: triggerKind }),
    retry: 'bounded'
  });
  return {
    data: response.data,
    meta: { nextCursor: response.data?.next_cursor ?? response.nextCursor ?? null }
  };
}

async function resolveLatestDreamRun(context, teamId) {
  const runsRes = await context.client.request({
    method: 'GET',
    path: '/api/v1/me/dream/runs',
    query: compact({ status: 'succeeded', limit: 20, team_id: teamId }),
    retry: 'bounded'
  });
  const runsData = runsRes.data;
  const runs = Array.isArray(runsData)
    ? runsData
    : (Array.isArray(runsData?.runs) ? runsData.runs : (Array.isArray(runsData?.items) ? runsData.items : []));
  const succeeded = runs.find((r) => !r?.status || String(r.status).toLowerCase() === 'succeeded') ?? null;
  const id = succeeded?.run_id ?? succeeded?.id ?? null;
  if (id) return { runId: id, inlineDigest: null };

  if (!teamId) {
    try {
      const feedRes = await context.client.request({
        method: 'GET',
        path: '/api/v1/me/dream/feed',
        query: { kind: 'digest', limit: 1 },
        retry: 'bounded'
      });
      const feedData = feedRes.data;
      const units = Array.isArray(feedData)
        ? feedData
        : (Array.isArray(feedData?.items) ? feedData.items : (Array.isArray(feedData?.units) ? feedData.units : []));
      const digestUnit = units.find((u) => !u?.kind || String(u.kind).toLowerCase() === 'digest') ?? null;
      if (digestUnit) {
        const refRunId = digestUnit.run_id ?? digestUnit.dream_run_id ?? digestUnit.ref?.run_id ?? null;
        if (refRunId) return { runId: refRunId, inlineDigest: null };
        if (digestUnit.digest_summary) return { runId: null, inlineDigest: digestUnit };
      }
    } catch {}
  }
  return { runId: null, inlineDigest: null };
}

async function digestDream(args, io, context) {
  assertKnownOptions(args, ['--latest', '--kind', '--limit', '--offset', '--team', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['run_id', 'latest', 'kind', 'limit', 'offset', 'team_id']);
  rejectInputFlagConflicts(input, [['--latest', 'latest'], ['--kind', 'kind'], ['--limit', 'limit'], ['--offset', 'offset'], ['--team', 'team_id']], args);
  const positionalRunId = positional(args);
  if (positionalRunId && input?.run_id !== undefined) throw new UsageError('Dream run ID cannot be supplied both positionally and in --input.');
  const useLatest = hasFlag(args, '--latest') || booleanInput(input, 'latest');
  const explicitRunId = positionalRunId ?? input?.run_id ?? null;
  if (explicitRunId && useLatest) throw new UsageError('Cannot combine <run-id> with --latest.');
  if (!explicitRunId && !useLatest) throw new UsageError('dream digest requires <run-id> or --latest.');
  if (explicitRunId !== null) {
    if (typeof explicitRunId !== 'string' || !explicitRunId.trim()) throw new UsageError('dream digest requires a valid <run-id>.');
    encodePathSegment(explicitRunId.trim(), 'run ID');
  }
  const rawKind = optionValue(args, '--kind') ?? input?.kind ?? null;
  const rawLimit = optionValue(args, '--limit') ?? input?.limit ?? null;
  const rawOffset = optionValue(args, '--offset') ?? input?.offset ?? null;
  const hasExplicitPagination = rawLimit !== null || rawOffset !== null;
  const kind = rawKind ?? 'digest';
  const limit = rawLimit === null
    ? (kind === 'digest' && !hasExplicitPagination ? 1 : undefined)
    : parseIntegerInRange(rawLimit, '--limit', { min: 1, max: 100 });
  const offset = rawOffset === null ? undefined : parseIntegerInRange(rawOffset, '--offset', { min: 0, max: 1_000_000 });
  const teamId = optionValue(args, '--team') ?? input?.team_id;

  let runId = explicitRunId ? explicitRunId.trim() : null;
  if (!runId) {
    const resolved = await resolveLatestDreamRun(context, teamId);
    if (resolved.inlineDigest && kind === 'digest' && !offset) {
      return { data: { run_id: null, digest: resolved.inlineDigest, items: [resolved.inlineDigest] } };
    }
    if (!resolved.runId) {
      return { data: { run_id: null, ...(kind === 'digest' ? { digest: null } : {}), items: [] } };
    }
    runId = resolved.runId;
  }

  const response = await context.client.request({
    method: 'GET',
    path: `/api/v1/me/dream/runs/${encodePathSegment(String(runId).trim(), 'run ID')}/outcomes`,
    query: compact({ team_id: teamId, limit, offset, kind }),
    retry: 'bounded'
  });
  const payload = response.data && typeof response.data === 'object' && !Array.isArray(response.data)
    ? response.data
    : { items: Array.isArray(response.data) ? response.data : [] };
  const items = Array.isArray(payload.items)
    ? payload.items
    : Array.isArray(payload.outcomes) ? payload.outcomes : [];
  const hasDigestFields = (item) => Boolean(item?.digest_summary ?? item?.summary ?? item?.title ?? item?.content);
  if (kind === 'digest' && items.length > 0 && ((items[0]?.kind && items[0].kind !== 'digest') || !hasDigestFields(items[0]))) {
    throw new ServiceClientError('Invalid Dream digest response from server.', {
      code: 'INVALID_RESPONSE',
      httpStatus: response.status,
      data: payload
    });
  }
  const digest = kind === 'digest' ? (items[0] ?? null) : (payload.digest ?? null);
  return {
    data: {
      ...payload,
      items,
      run_id: payload.run_id ?? runId,
      ...(kind === 'digest' ? { digest } : {})
    }
  };
}

async function feedDream(args, io, context) {
  assertKnownOptions(args, ['--limit', '--cursor', '--kind', '--run-id', '--team', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  if (positional(args)) throw new UsageError('dream feed does not accept positional arguments.');
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['limit', PAGINATION_CURSOR_FIELD, 'kind', 'run_id', 'team_id']);
  rejectInputFlagConflicts(input, [['--limit', 'limit'], ['--cursor', PAGINATION_CURSOR_FIELD], ['--kind', 'kind'], ['--run-id', 'run_id'], ['--team', 'team_id']], args);
  const rawLimit = optionValue(args, '--limit') ?? input?.limit;
  const limit = rawLimit === undefined || rawLimit === null ? undefined : parseIntegerInRange(rawLimit, '--limit', { min: 1, max: 200 });
  const cursor = optionValue(args, '--cursor') ?? input?.cursor;
  const kind = optionValue(args, '--kind') ?? input?.kind;
  const runId = optionValue(args, '--run-id') ?? input?.run_id;
  const teamId = optionValue(args, '--team') ?? input?.team_id;
  const response = await context.client.request({
    method: 'GET',
    path: '/api/v1/me/dream/feed',
    query: compact({ team_id: teamId, limit, cursor, kind, run_id: runId }),
    retry: 'bounded'
  });
  return {
    data: response.data,
    meta: { nextCursor: response.data?.next_cursor ?? response.nextCursor ?? null }
  };
}

async function cancelDream(args, io, context) {
  assertKnownOptions(args, ['--yes', '--team', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['run_id', 'team_id']);
  rejectInputFlagConflicts(input, [['--team', 'team_id']], args);
  const positionalRunId = positional(args);
  if (positionalRunId && input?.run_id !== undefined) throw new UsageError('Dream run ID cannot be supplied both positionally and in --input.');
  const rawRunId = positionalRunId ?? input?.run_id;
  if (typeof rawRunId !== 'string' || !rawRunId.trim()) throw new UsageError('dream cancel requires a run ID.');
  const runId = rawRunId.trim();
  encodePathSegment(runId, 'run ID');
  const teamId = optionValue(args, '--team') ?? input?.team_id;
  await confirmRemoteAction(args, io, `Cancel Dream run ${runId}?`);
  return await context.client.request({
    method: 'POST',
    path: `/api/v1/me/dream/runs/${encodePathSegment(runId, 'run ID')}/cancel`,
    query: compact({ team_id: teamId }),
    body: {},
    sideEffect: true
  });
}

async function showDream(args, io, context) {
  assertKnownOptions(args, ['--wait', '--wait-timeout', '--team', '--receipt-out', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['run_id', 'wait', 'wait_timeout', 'team_id']);
  rejectInputFlagConflicts(input, [['--wait', 'wait'], ['--wait-timeout', 'wait_timeout'], ['--team', 'team_id']], args);
  const positionalRunId = positional(args);
  if (positionalRunId && input?.run_id !== undefined) throw new UsageError('Dream run ID cannot be supplied both positionally and in --input.');
  const rawRunId = positionalRunId ?? input?.run_id;
  if (typeof rawRunId !== 'string' || !rawRunId.trim()) throw new UsageError('dream show requires a run ID.');
  const runId = rawRunId.trim();
  encodePathSegment(runId, 'run ID');
  const wait = hasFlag(args, '--wait') || booleanInput(input, 'wait');
  const waitTimeout = parseIntegerInRange(optionValue(args, '--wait-timeout') ?? input?.wait_timeout ?? 120000, '--wait-timeout', { min: 1, max: 2_147_483_647 });
  const teamId = optionValue(args, '--team') ?? input?.team_id;
  let response = await context.client.request({ method: 'GET', path: `/api/v1/me/dream/runs/${encodePathSegment(runId, 'run ID')}`, query: compact({ team_id: teamId }), retry: 'bounded' });
  if (wait) response = { ...response, data: await waitForDream(context, runId, args, response.data, waitTimeout, teamId) };
  const run = response.data?.run;
  const candidateItemIds = Array.isArray(response.data?.items) ? response.data.items.map((item) => item?.id).filter(Boolean) : [];
  const receipt = createReadReceipt({ baseUrl: context.baseUrl, resource: `dream-run:${runId}`, scope: teamId ?? 'personal', revision: run?.confirmation_version, settingsVersion: run?.settings_version ?? response.data?.settings_version, candidateItemIds });
  if (optionValue(args, '--receipt-out')) await writeReadReceipt(optionValue(args, '--receipt-out'), receipt);
  return { data: response.data, meta: { readReceipt: receipt } };
}

async function applyDream(args, io, context) {
  assertKnownOptions(args, ['--item', '--from', '--yes', '--team', '--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json']);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['run_id', 'item_id', 'from', 'team_id']);
  rejectInputFlagConflicts(input, [['--item', 'item_id'], ['--from', 'from'], ['--team', 'team_id']], args);
  const positionalRunId = positional(args);
  if (positionalRunId && input?.run_id !== undefined) throw new UsageError('Dream run ID cannot be supplied both positionally and in --input.');
  const rawRunId = positionalRunId ?? input?.run_id;
  const itemId = optionValue(args, '--item') ?? input?.item_id;
  const fromPath = optionValue(args, '--from') ?? input?.from;
  if (typeof rawRunId !== 'string' || !rawRunId.trim() || !itemId || !fromPath) throw new UsageError('dream apply requires <run-id>, --item, and --from <view.json>.');
  const runId = rawRunId.trim();
  encodePathSegment(runId, 'run ID');
  const teamId = optionValue(args, '--team') ?? input?.team_id;
  const receipt = await readAndValidateReceipt(fromPath, { baseUrl: context.baseUrl, resource: `dream-run:${runId}`, scope: teamId ?? 'personal' });
  const parsedSettingsVersion = Number(receipt.settingsVersion);
  if (!receipt.displayedRevision || receipt.settingsVersion === null || receipt.settingsVersion === undefined || !Number.isSafeInteger(parsedSettingsVersion) || parsedSettingsVersion < 0) {
    throw new UsageError('Dream read receipt lacks run/settings versions; run dream show again.');
  }
  if (!Array.isArray(receipt.candidateItemIds) || !receipt.candidateItemIds.includes(String(itemId))) {
    throw new UsageError('The selected Dream item was not present in the reviewed run; run dream show again.');
  }
  await confirmRemoteAction(args, io, 'Apply this Dream candidate to memory?');
  const response = await context.client.request({
    method: 'POST',
    path: `/api/v1/me/dream/runs/${encodePathSegment(runId, 'run ID')}/confirm`,
    query: compact({ team_id: teamId }),
    body: { item_id: itemId, expected_run_version: String(receipt.displayedRevision), expected_settings_version: Number(receipt.settingsVersion) },
    sideEffect: true
  });
  return response;
}

async function waitForDream(context, runId, args, initial = null, timeoutOverride = null, teamIdOverride = null) {
  if (!runId) throw new ServiceClientError('Dream preview did not return a run ID.', { code: 'INVALID_RESPONSE' });
  const timeoutMs = parsePositiveInteger(optionValue(args, '--wait-timeout') ?? timeoutOverride ?? '120000', '--wait-timeout');
  const deadline = Date.now() + timeoutMs;
  let data = initial;
  while (Date.now() <= deadline) {
    if (context.signal?.aborted) throw new InterruptedError(`Dream wait interrupted; run ${runId} remains available for show.`, { data: { run_id: runId }, nextAction: `Run \`xmemo dream show ${runId}\` to continue checking.` });
    if (!data) {
      try {
        data = (await context.client.request({ method: 'GET', path: `/api/v1/me/dream/runs/${encodePathSegment(String(runId).trim(), 'run ID')}`, query: compact({ team_id: teamIdOverride ?? optionValue(args, '--team') }), retry: 'bounded', timeoutMs: Math.max(1, deadline - Date.now()) })).data;
      } catch (error) {
        error.data = { ...(error.data ?? {}), run_id: runId };
        error.nextAction = `Run \`xmemo dream show ${runId}\` to continue checking.`;
        if (error.code === 'REQUEST_TIMEOUT' && Date.now() >= deadline) error.code = 'LOCAL_WAIT_TIMEOUT';
        throw error;
      }
    }
    const status = String(data?.run?.status ?? '').toLowerCase();
    if (status === 'succeeded') return data;
    if (['failed', 'dead_letter', 'cancelled'].includes(status)) {
      throw new ServiceClientError(`Dream run ${runId} ended with status ${status}.`, { code: 'DREAM_RUN_FAILED', httpStatus: 200, data });
    }
    await sleep(250);
    data = null;
  }
  throw new ServiceClientError(`Dream wait timed out; run ${runId} remains available for show.`, { code: 'LOCAL_WAIT_TIMEOUT', outcome: 'known-failure', data: { run_id: runId }, nextAction: `Run \`xmemo dream show ${runId}\` to continue checking.` });
}

async function run(command, args, io, handler, preflight = null) {
  const outputJson = hasFlag(args, '--json');
  try {
    if (preflight) await preflight(args);
    await preflightServiceHandler(handler, args, io);
    const context = await serviceContext(args, io);
    const response = await handler(args, io, context);
    // A 204/empty body yields `data: null`; that must stay null instead of
    // falling back to the transport wrapper (status, headers, ...).
    const data = response && typeof response === 'object' && Object.hasOwn(response, 'data') ? response.data : response;
    const etag = response?.meta?.etag ?? response?.etag;
    const requestId = response?.meta?.requestId ?? response?.requestId;
    const idempotencyReplayed = response?.meta?.idempotencyReplayed ?? (response?.idempotencyReplayed || undefined);
    const nextCursor = response?.meta?.nextCursor ?? response?.nextCursor ?? data?.next_cursor ?? null;
    const meta = {
      ...(etag ? { etag } : {}),
      ...(requestId ? { requestId } : {}),
      ...(idempotencyReplayed ? { idempotencyReplayed } : {}),
      ...(nextCursor !== null ? { nextCursor } : {}),
      ...(response?.meta ?? {})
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

function positional(args) {
  const optionsWithValue = new Set(['--input', '--window-days', '--idempotency-key', '--wait-timeout', '--team', '--from', '--item', '--receipt-out', '--kind', '--limit', '--offset', '--cursor', '--status', '--trigger-kind', '--run-id', '--timeout-ms', '--deadline', '--base-url', '--url']);
  const values = [];
  let endOfOptions = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--' && !endOfOptions) { endOfOptions = true; continue; }
    if (!endOfOptions && token.startsWith('-') && !token.startsWith('--') && token !== '-') throw new UsageError(`Unsupported short option: ${token}.`);
    if (endOfOptions || (!token.startsWith('--') && token !== '-')) values.push(token);
    if (!endOfOptions && optionsWithValue.has(token)) index += 1;
  }
  if (values.length > 1) throw new UsageError('dream command accepts exactly one positional argument.');
  return values[0] ?? null;
}

async function preflightReceiptOut(args) {
  const receiptPath = optionValue(args, '--receipt-out');
  if (receiptPath) await prepareReadReceiptOut(receiptPath);
}

function compact(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== null));
}
