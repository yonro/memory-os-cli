import { EXIT_CODE, exitCodeForError, REST_ROUTES } from '../lib/core.mjs';
import { printMemoryResults } from '../lib/auth-state.mjs';
import { processDocumentStubs, flushJsonAndExit, flushTextAndExit } from '../lib/document-stub.mjs';
import {
  makeHttpRequest, parseJsonResponse, extractRequestId, extractId,
  resolveRestFailure, outputRestError, handleRestError, outputJsonFailure,
  safeJson, sanitizeTerminalText, formatMemoryContent, describeError, extractRecord,
} from '../lib/api.mjs';
import { RECALL_SEARCH_TIME_FILTER_KEYS, RECALL_SEARCH_QUERY_KEYS } from '../lib/time-filters.mjs';
import { printAuthErrorHint } from '../lib/auth-hint.mjs';
import { handleMemoryLifecycle } from './memory-lifecycle.mjs';
import { handleKnowledgeSearch } from './knowledge.mjs';
import { checkUpdate } from '../lib/update-check.mjs';

function reqSuffix(data) {
  const reqId = extractRequestId(data);
  return reqId ? ` (request_id: ${reqId})` : '';
}

function failRequest(data, statusCode, headers, prefix, options) {
  const resolved = resolveRestFailure(data, statusCode, headers);
  console.error(`${prefix}${reqSuffix(data)}`);
  if (resolved.exitCode === EXIT_CODE.AUTH_ERROR && (!options || !options.json)) {
    printAuthErrorHint(options?.credential);
  }
  process.exit(resolved.exitCode);
}

export async function handleMemory(ctx) {
  const { command, options, flags, token } = ctx;

  if (['relationships', 'forget', 'restore', 'update'].includes(command)) {
    return handleMemoryLifecycle(ctx);
  }

  if (command === 'knowledge-search') {
    return handleKnowledgeSearch(ctx);
  }

  if (command === 'restart-snapshot' || command === 'restart-restore') {
    const endpoint = command === 'restart-snapshot' ? REST_ROUTES.restartSnapshot : REST_ROUTES.restartRestore;
    const label = command === 'restart-snapshot' ? 'Restart snapshot' : 'Restart restore';
    try {
      const res = await makeHttpRequest(options.baseUrl, endpoint, 'POST', flags, { Authorization: `Bearer ${token}` }, options.timeoutMs);
      const data = parseJsonResponse(res, `${label} request`);
      const succeeded = res.statusCode >= 200 && res.statusCode < 300;
      if (options.json) {
        if (succeeded) {
          const payload = (data && typeof data === 'object') ? data : { result: data };
          return flushJsonAndExit({ ok: true, ...payload }, EXIT_CODE.SUCCESS);
        }
        outputJsonFailure(data, res.statusCode, res.headers);
      }
      if (!succeeded) {
        const resolved = resolveRestFailure(data, res.statusCode, res.headers);
        failRequest(data, res.statusCode, res.headers, `${label} failed: ${resolved.message} (HTTP ${res.statusCode})`, options);
      }
      if (command === 'restart-snapshot') {
        console.log(`✅ Restart snapshot saved.\nID: ${sanitizeTerminalText(extractId(data))}${data.expires_at ? `\nExpires: ${sanitizeTerminalText(data.expires_at)}` : ''}`);
      } else {
        const isNotRestored = data.restored === false || data.status === 'not_found' || (!extractId(data) && !data.restored_at);
        if (isNotRestored) {
          console.log('ℹ️ No active restart snapshot found to restore.');
        } else {
          console.log(`✅ Restart snapshot restored.\nID: ${sanitizeTerminalText(extractId(data))}${data.restored_at ? `\nRestored: ${sanitizeTerminalText(data.restored_at)}` : ''}`);
        }
      }
      process.exit(EXIT_CODE.SUCCESS);
    } catch (e) {
      console.error(`${label} failed:`, describeError(e));
      process.exit(exitCodeForError(e));
    }
  }

  if (command === 'recall-context') {
    const body = Object.fromEntries(
      Object.entries({
        query: flags.query, path: flags.path || '%', bucket: flags.bucket || '%',
        scope: flags.scope, team_id: flags.team_id, memory_type: flags.memory_type || 'auto',
        status: flags.status || 'active',
        threshold: flags.threshold === undefined ? undefined : Number(flags.threshold),
        max_items: flags.max_items, max_tokens: flags.max_tokens, limit: flags.limit,
        prefer_working: flags.prefer_working === undefined ? true : flags.prefer_working,
        include_knowledge: flags.include_knowledge,
        since: flags.since, until: flags.until, time_order: flags.time_order,
        owner_timezone: flags.owner_timezone, reference_time: flags.reference_time,
        hypothetical_answer: flags.hypothetical_answer,
        temporal_axis_mode: flags.temporal_axis_mode, query_mode: flags.query_mode,
      }).filter(([, v]) => v !== undefined)
    );
    try {
      const res = await makeHttpRequest(options.baseUrl, REST_ROUTES.recallContext, 'POST', body, { Authorization: `Bearer ${token}` }, options.timeoutMs);
      const data = parseJsonResponse(res, 'Recall context request');
      const succeeded = res.statusCode >= 200 && res.statusCode < 300 && data.ok !== false;
      if (options.json) {
        if (succeeded) {
          await checkUpdate(ctx);
          return flushJsonAndExit(data, EXIT_CODE.SUCCESS);
        }
        if (data && typeof data === 'object' && data.error && typeof data.error === 'object') {
          const resolved = resolveRestFailure(data, res.statusCode, res.headers);
          return flushJsonAndExit(data, resolved.exitCode);
        }
        outputJsonFailure(data, res.statusCode, res.headers);
      }
      if (!succeeded) {
        const resolved = resolveRestFailure(data, res.statusCode, res.headers);
        failRequest(data, res.statusCode, res.headers, `Error: ${resolved.message} (Code: ${resolved.code})`, options);
      }
      const items = Array.isArray(data.items) ? data.items.length : 0;
      const contextText = sanitizeTerminalText(data.context_text || '');
      console.log(`XMemo Context: ${items} item${items === 1 ? '' : 's'}\n${contextText || 'No matching memories found.'}`);
      await checkUpdate(ctx);
      process.exit(EXIT_CODE.SUCCESS);
    } catch (e) {
      console.error('Recall context failed:', describeError(e));
      process.exit(exitCodeForError(e));
    }
  }

  if (command === 'read') {
    const queryParams = [
      flags.bucket ? `bucket=${encodeURIComponent(flags.bucket)}` : null,
      flags.scope ? `scope=${encodeURIComponent(flags.scope)}` : null,
    ].filter(Boolean);
    const endpoint = `${REST_ROUTES.memoryExplain(flags.id)}?include_embedding=false${queryParams.length ? `&${queryParams.join('&')}` : ''}`;
    try {
      const res = await makeHttpRequest(options.baseUrl, endpoint, 'GET', null, { Authorization: `Bearer ${token}` }, options.timeoutMs);

      const data = handleRestError(res, {
        notFoundMessage: `Memory '${flags.id}' not found.`,
        context: 'Read memory request',
        options,
      });

      const record = extractRecord(data);
      if (record && record.status && String(record.status).toLowerCase() === 'deleted') {
        outputRestError('not_found', `Memory '${flags.id}' not found or deleted.`, options);
      }

      if (!record || typeof record.content !== 'string') {
        outputRestError('not_found', `Memory '${flags.id}' not found.`, options);
      }

      const fullContent = record.content;
      const totalLength = fullContent.length;
      const hasOffset = flags.offset !== undefined && flags.offset !== null;
      const offset = hasOffset ? Number(flags.offset) : 0;
      const hasLimit = flags.limit !== undefined && flags.limit !== null;
      const limit = hasLimit ? Number(flags.limit) : totalLength;
      const slicedContent = fullContent.slice(offset, offset + limit);
      const truncated = offset > 0 || (offset + slicedContent.length < totalLength);

      const projected = {
        id: record.id || record.memory_id || flags.id,
        path: record.path || record.location || record.canonical_path || '',
        content: slicedContent,
        version: record.version ?? record.updated_at ?? record.created_at ?? null,
        truncated,
        ...((hasOffset || hasLimit) ? {
          content_offset: offset,
          content_total_chars: totalLength,
          ...(offset + slicedContent.length < totalLength ? { next_offset: offset + slicedContent.length } : {}),
        } : {}),
        ...(record.memory_type !== undefined ? { memory_type: record.memory_type } : {}),
        ...(record.bucket !== undefined ? { bucket: record.bucket } : {}),
        ...(record.scope !== undefined ? { scope: record.scope } : {}),
        ...(record.project !== undefined ? { project: record.project } : {}),
        ...(record.expires_at !== undefined ? { expires_at: record.expires_at } : {}),
      };

      if (options.json) {
        return flushJsonAndExit({ ok: true, ...projected }, EXIT_CODE.SUCCESS);
      }

      console.log(`Memory: ${sanitizeTerminalText(projected.id)} | Path: ${sanitizeTerminalText(projected.path || '(unknown)')} | Version: ${sanitizeTerminalText(projected.version ?? '(unknown)')}${projected.truncated ? ' [truncated]' : ''}`);
      return flushTextAndExit(`Content: ${options.compact ? formatMemoryContent(projected.content, true) : sanitizeTerminalText(projected.content)}`, EXIT_CODE.SUCCESS);
    } catch (e) {
      console.error('Read memory failed:', describeError(e));
      process.exit(exitCodeForError(e));
    }
  }

  if (command === 'remember' || command === 'recall' || command === 'search') {
    try {
      const useFilteredReadEndpoint = command !== 'remember'
        && RECALL_SEARCH_TIME_FILTER_KEYS.some((key) => flags[key] !== undefined);
      const { 'expand-documents': _ed1, expand_documents: _ed2, ...opArgs } = flags;
      void _ed1; void _ed2;
      let endpoint = REST_ROUTES.skillOperations;
      let method = 'POST';
      let body = { operation: command, arguments: opArgs };
      if (useFilteredReadEndpoint) {
        const params = new URLSearchParams();
        for (const key of RECALL_SEARCH_QUERY_KEYS) {
          if (flags[key] !== undefined) params.set(key, String(flags[key]));
        }
        endpoint = `${command === 'search' ? REST_ROUTES.memorySearch : REST_ROUTES.recall}?${params}`;
        method = 'GET';
        body = null;
      }
      const res = await makeHttpRequest(options.baseUrl, endpoint, method, body, { Authorization: `Bearer ${token}` }, options.timeoutMs);

      const data = parseJsonResponse(res, `${command} request`);
      const succeeded = res.statusCode >= 200 && res.statusCode < 300 && data.ok !== false;
      const result = useFilteredReadEndpoint ? (data.result || data) : data.result;
      if (succeeded && (command === 'recall' || command === 'search')) {
        await processDocumentStubs(data.result || data, {
          expandDocuments: flags['expand-documents'] || flags.expand_documents,
          baseUrl: options.baseUrl, token, timeoutMs: options.timeoutMs, flags,
        });
      }
      if (options.json) {
        if (succeeded) {
          if (command === 'recall') await checkUpdate(ctx);
          return flushJsonAndExit(data, EXIT_CODE.SUCCESS);
        }
        if (data && typeof data === 'object' && data.error && typeof data.error === 'object') {
          const resolved = resolveRestFailure(data, res.statusCode, res.headers);
          return flushJsonAndExit(data, resolved.exitCode);
        }
        outputJsonFailure(data, res.statusCode, res.headers);
      }

      if (!succeeded) {
        const resolved = resolveRestFailure(data, res.statusCode, res.headers);
        failRequest(data, res.statusCode, res.headers, `Error: ${resolved.message} (Code: ${resolved.code})`, options);
      }

      if (command === 'recall' || command === 'search') {
        printMemoryResults(result, options.compact);
        if (command === 'recall') await checkUpdate(ctx);
        process.exit(EXIT_CODE.SUCCESS);
      } else if (command === 'remember') {
        console.log(`✅ Saved to XMemo.\nID: ${sanitizeTerminalText(extractId(data.result))}`);
        process.exit(EXIT_CODE.SUCCESS);
      }
    } catch (e) {
      console.error('Request failed:', describeError(e));
      process.exit(exitCodeForError(e));
    }
  }
}
