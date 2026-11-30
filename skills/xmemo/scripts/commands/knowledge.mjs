import {
  EXIT_CODE,
  exitCodeForError,
  REST_ROUTES,
} from '../lib/core.mjs';
import {
  makeHttpRequest,
  handleRestError,
  outputRestError,
  safeJson,
  sanitizeTerminalText,
  formatMemoryContent,
  describeError,
} from '../lib/api.mjs';

export async function handleKnowledgeSearch(ctx) {
  const { options, flags, token } = ctx;
  const knowledgeBaseId = flags.base ?? flags['knowledge-base-id'] ?? flags.knowledge_base_id;
  const teamId = flags.team ?? flags['team-id'] ?? flags.team_id;
  const body = Object.fromEntries(
    Object.entries({
      query: flags.query,
      knowledge_base_id: knowledgeBaseId,
      limit: flags.limit,
      cursor: flags.cursor !== undefined ? String(flags.cursor) : '',
      mode: flags.mode,
      alpha: flags.alpha !== undefined ? Number(flags.alpha) : undefined,
      k: flags.k,
      team_id: teamId,
      scope: flags.scope,
    }).filter(([, v]) => v !== undefined)
  );
  try {
    const res = await makeHttpRequest(options.baseUrl, REST_ROUTES.knowledgeSearch, 'POST', body, {
      Authorization: `Bearer ${token}`,
    }, options.timeoutMs);

    const data = handleRestError(res, {
      notFoundMessage: 'Knowledge base or items not found.',
      context: 'Knowledge search request',
      options,
    });

    const results = Array.isArray(data)
      ? data
      : (Array.isArray(data?.results) ? data.results : (Array.isArray(data?.items) ? data.items : null));
    if (!Array.isArray(results)) {
      outputRestError('invalid_response', 'Invalid Knowledge search response from server.', options, data, EXIT_CODE.SERVER_ERROR);
    }
    const nextCursor = (!Array.isArray(data) && typeof data?.next_cursor === 'string' && data.next_cursor)
      ? data.next_cursor
      : null;

    if (options.json) {
      if (Array.isArray(data)) {
        console.log(safeJson({ ok: true, results, next_cursor: null, total: results.length }));
      } else {
        console.log(safeJson({ ok: true, ...data, results }));
      }
      process.exit(EXIT_CODE.SUCCESS);
    }

    if (results.length === 0) {
      console.log('No matching knowledge items found.');
      process.exit(EXIT_CODE.SUCCESS);
    }

    console.log(`Knowledge Search Results (${results.length}):`);
    results.forEach((item, idx) => {
      const itemId = sanitizeTerminalText(item.knowledge_item_id || item.item_id || item.id || '(no-id)');
      const title = sanitizeTerminalText(item.title || '(untitled)');
      const kbId = item.knowledge_base_id ? ` | Base: ${sanitizeTerminalText(item.knowledge_base_id)}` : '';
      const score = typeof item.score === 'number' ? ` | Score: ${item.score.toFixed(3)}` : '';
      const snippet = item.snippet ?? item.canonical_content ?? item.content ?? '';
      console.log(`[${idx + 1}] ${title} (ID: ${itemId}${kbId}${score})`);
      if (snippet) {
        console.log(`    ${formatMemoryContent(String(snippet), options.compact)}`);
      }
    });
    if (nextCursor) {
      console.log(`Next cursor: ${sanitizeTerminalText(nextCursor)}`);
    }
    process.exit(EXIT_CODE.SUCCESS);
  } catch (e) {
    console.error('Knowledge search failed:', describeError(e));
    process.exit(exitCodeForError(e));
  }
}
