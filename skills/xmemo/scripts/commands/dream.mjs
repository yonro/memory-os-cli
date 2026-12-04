import {
  EXIT_CODE,
  exitCodeForError,
  REST_ROUTES,
} from '../lib/core.mjs';
import { flushJsonAndExit } from '../lib/document-stub.mjs';
import {
  makeHttpRequest,
  parseJsonResponse,
  handleRestError,
  outputRestError,
  safeJson,
  sanitizeTerminalText,
  describeError,
} from '../lib/api.mjs';

function resolveDreamTeamId(flags) {
  return flags.team || flags['team-id'] || flags.team_id || null;
}

function buildQueryEndpoint(basePath, entries) {
  const params = new URLSearchParams();
  for (const [key, value] of entries) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      params.set(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

async function resolveLatestSucceededDreamRunId(options, token, teamId) {
  const runsEndpoint = buildQueryEndpoint(REST_ROUTES.dreamRuns, [
    ['status', 'succeeded'],
    ['limit', '1'],
    ['team_id', teamId],
  ]);
  const runsRes = await makeHttpRequest(options.baseUrl, runsEndpoint, 'GET', null, {
    Authorization: `Bearer ${token}`,
  }, options.timeoutMs);
  const runsData = handleRestError(runsRes, {
    notFoundMessage: 'Dream runs not found.',
    context: 'Resolve latest succeeded Dream run',
    options,
  });
  const runs = Array.isArray(runsData)
    ? runsData
    : (Array.isArray(runsData?.runs) ? runsData.runs : (Array.isArray(runsData?.items) ? runsData.items : []));
  const succeededRun = runs.find((run) => !run?.status || String(run.status).toLowerCase() === 'succeeded') || null;
  if (succeededRun) {
    const id = succeededRun.id || succeededRun.run_id || null;
    if (id) return { runId: id, inlineDigest: null };
  }

  if (!teamId) {
    try {
      const feedEndpoint = buildQueryEndpoint(REST_ROUTES.dreamFeed, [
        ['kind', 'digest'],
        ['limit', '1'],
      ]);
      const feedRes = await makeHttpRequest(options.baseUrl, feedEndpoint, 'GET', null, {
        Authorization: `Bearer ${token}`,
      }, options.timeoutMs);
      if (feedRes.statusCode >= 200 && feedRes.statusCode < 300) {
        const feedData = parseJsonResponse(feedRes, 'Resolve latest Dream feed digest');
        const units = Array.isArray(feedData)
          ? feedData
          : (Array.isArray(feedData?.items) ? feedData.items : (Array.isArray(feedData?.units) ? feedData.units : []));
        const digestUnit = units.find((u) => !u?.kind || String(u.kind).toLowerCase() === 'digest') || null;
        if (digestUnit) {
          const refRunId = digestUnit.run_id || digestUnit.dream_run_id || digestUnit.ref?.run_id || null;
          if (refRunId) return { runId: refRunId, inlineDigest: null };
          if (digestUnit.digest_summary) {
            return { runId: null, inlineDigest: digestUnit };
          }
        }
      }
    } catch {
      // Best-effort fallback only.
    }
  }

  return { runId: null, inlineDigest: null };
}

export async function handleDream(ctx) {
  const { command, options, flags, token } = ctx;

  if (command === 'dream-list') {
    const teamId = resolveDreamTeamId(flags);
    const triggerKind = flags['trigger-kind'] !== undefined ? flags['trigger-kind'] : flags.trigger_kind;
    const endpoint = buildQueryEndpoint(REST_ROUTES.dreamRuns, [
      ['limit', flags.limit],
      ['cursor', flags.cursor],
      ['status', flags.status],
      ['trigger_kind', triggerKind],
      ['team_id', teamId],
    ]);
    try {
      const res = await makeHttpRequest(options.baseUrl, endpoint, 'GET', null, {
        Authorization: `Bearer ${token}`,
      }, options.timeoutMs);
      const data = handleRestError(res, {
        notFoundMessage: 'Dream runs not found.',
        context: 'List Dream runs',
        options,
      });
      const rawRuns = Array.isArray(data)
        ? data
        : (Array.isArray(data?.runs) ? data.runs : (Array.isArray(data?.items) ? data.items : null));
      if (!Array.isArray(rawRuns)) {
        outputRestError('invalid_response', 'Invalid Dream runs response from server.', options, data, EXIT_CODE.SERVER_ERROR);
      }

      let runs = rawRuns;
      if (flags.status !== undefined) {
        const normStatus = String(flags.status).trim().toLowerCase();
        runs = runs.filter((r) => String(r?.status || '').toLowerCase() === normStatus);
      }
      if (triggerKind !== undefined) {
        const normTrigger = String(triggerKind).trim().toLowerCase();
        runs = runs.filter((r) => String(r?.trigger_kind || r?.kind || '').toLowerCase() === normTrigger);
      }

      if (options.json) {
        const baseObj = (!Array.isArray(data) && data && typeof data === 'object') ? data : {};
        return flushJsonAndExit({ ok: true, ...baseObj, runs, total: runs.length }, EXIT_CODE.SUCCESS);
      }

      if (runs.length === 0) {
        console.log('No Dream runs found.');
        process.exit(EXIT_CODE.SUCCESS);
      }

      console.log(`Dream Runs (${runs.length}):`);
      for (const run of runs) {
        const runId = sanitizeTerminalText(run.id || run.run_id || '(no-id)');
        const status = sanitizeTerminalText(run.status || 'unknown');
        const trigger = sanitizeTerminalText(run.trigger_kind || run.mode || 'manual');
        const createdAt = run.created_at ? ` | ${sanitizeTerminalText(run.created_at)}` : '';
        console.log(`- ${runId} [${status}] (trigger: ${trigger}${createdAt})`);
      }
      if (!Array.isArray(data) && data?.next_cursor) {
        console.log(`Next cursor: ${sanitizeTerminalText(data.next_cursor)}`);
      }
      process.exit(EXIT_CODE.SUCCESS);
    } catch (e) {
      console.error('List Dream runs failed:', describeError(e));
      process.exit(exitCodeForError(e));
    }
  }

  if (command === 'dream-feed') {
    const teamId = resolveDreamTeamId(flags);
    const runIdFilter = flags['run-id'] !== undefined ? flags['run-id'] : flags.run_id;
    const endpoint = buildQueryEndpoint(REST_ROUTES.dreamFeed, [
      ['limit', flags.limit],
      ['cursor', flags.cursor],
      ['kind', flags.kind],
      ['run_id', runIdFilter],
      ['team_id', teamId],
    ]);
    try {
      const res = await makeHttpRequest(options.baseUrl, endpoint, 'GET', null, {
        Authorization: `Bearer ${token}`,
      }, options.timeoutMs);
      const data = handleRestError(res, {
        notFoundMessage: 'Dream feed is not enabled or unavailable.',
        context: 'Read Dream feed',
        options,
      });
      const rawItems = Array.isArray(data)
        ? data
        : (Array.isArray(data?.items)
          ? data.items
          : (Array.isArray(data?.units)
            ? data.units
            : (Array.isArray(data?.entries) ? data.entries : null)));
      if (!Array.isArray(rawItems)) {
        outputRestError('invalid_response', 'Invalid Dream feed response from server.', options, data, EXIT_CODE.SERVER_ERROR);
      }

      let items = rawItems;
      if (flags.kind !== undefined) {
        const normKind = String(flags.kind).trim().toLowerCase();
        items = items.filter((item) => String(item?.kind || item?.unit_kind || '').toLowerCase() === normKind);
      }
      if (runIdFilter !== undefined) {
        const normRun = String(runIdFilter).trim().toLowerCase();
        items = items.filter((item) => {
          const itemRunId = item?.run_id || item?.dream_run_id || item?.ref?.run_id || '';
          return String(itemRunId).toLowerCase() === normRun;
        });
      }

      if (options.json) {
        const baseObj = (!Array.isArray(data) && data && typeof data === 'object') ? data : {};
        return flushJsonAndExit({
          ok: true,
          ...baseObj,
          ...(Array.isArray(data?.units) ? { units: items } : {}),
          items,
          total: items.length,
        }, EXIT_CODE.SUCCESS);
      }

      if (items.length === 0) {
        console.log('No Dream feed items found.');
        process.exit(EXIT_CODE.SUCCESS);
      }

      console.log(`Dream Feed (${items.length}):`);
      items.forEach((item, idx) => {
        const kind = sanitizeTerminalText(item.kind || item.unit_kind || 'item');
        const title = sanitizeTerminalText(item.title || item.headline || item.summary || '(untitled)');
        const runRef = item.run_id || item.dream_run_id || item.ref?.run_id;
        const runSuffix = runRef ? ` (run: ${sanitizeTerminalText(runRef)})` : '';
        console.log(`[${idx + 1}] [${kind}] ${title}${runSuffix}`);
      });
      if (!Array.isArray(data) && data?.next_cursor) {
        console.log(`Next cursor: ${sanitizeTerminalText(data.next_cursor)}`);
      }
      process.exit(EXIT_CODE.SUCCESS);
    } catch (e) {
      console.error('Read Dream feed failed:', describeError(e));
      process.exit(exitCodeForError(e));
    }
  }

  if (command === 'dream-digest') {
    try {
      const teamId = resolveDreamTeamId(flags);
      let targetRunId = flags.id || null;
      if (!targetRunId) {
        const resolved = await resolveLatestSucceededDreamRunId(options, token, teamId);
        if (resolved.inlineDigest) {
          if (options.json) {
            return flushJsonAndExit({ ok: true, run_id: null, digest: resolved.inlineDigest }, EXIT_CODE.SUCCESS);
          }
          console.log(sanitizeTerminalText(resolved.inlineDigest.title || 'Dream run digest'));
          console.log(sanitizeTerminalText(safeJson(resolved.inlineDigest.digest_summary)));
          process.exit(EXIT_CODE.SUCCESS);
        }
        if (!resolved.runId) {
          if (options.json) {
            return flushJsonAndExit({ ok: true, run_id: null, digest: null }, EXIT_CODE.SUCCESS);
          }
          console.log('No succeeded Dream digest is available yet.');
          process.exit(EXIT_CODE.SUCCESS);
        }
        targetRunId = resolved.runId;
      }

      const endpoint = buildQueryEndpoint(REST_ROUTES.dreamRunOutcomes(targetRunId), [
        ['kind', 'digest'],
        ['limit', '1'],
        ['team_id', teamId],
      ]);
      const res = await makeHttpRequest(options.baseUrl, endpoint, 'GET', null, {
        Authorization: `Bearer ${token}`,
      }, options.timeoutMs);
      const data = handleRestError(res, {
        notFoundMessage: 'Dream run not found.',
        context: 'Read Dream run digest',
        options,
      });
      const outcomeItems = Array.isArray(data?.items) ? data.items : (Array.isArray(data?.outcomes) ? data.outcomes : null);
      const digest = outcomeItems?.[0] ?? null;
      if (!Array.isArray(outcomeItems) || (outcomeItems.length && (digest?.kind !== 'digest' || !digest.digest_summary))) {
        outputRestError('invalid_response', 'Invalid Dream digest response from server.', options, data, EXIT_CODE.SERVER_ERROR);
      }
      if (options.json) {
        return flushJsonAndExit({ ok: true, run_id: targetRunId, digest }, EXIT_CODE.SUCCESS);
      } else if (digest) {
        console.log(sanitizeTerminalText(digest.title || 'Dream run digest'));
        console.log(sanitizeTerminalText(safeJson(digest.digest_summary)));
      } else {
        console.log('No digest has been recorded for this Dream run.');
      }
      process.exit(EXIT_CODE.SUCCESS);
    } catch (e) {
      console.error('Read Dream digest failed:', describeError(e));
      process.exit(exitCodeForError(e));
    }
  }
}
