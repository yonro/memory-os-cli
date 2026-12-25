import { writeLine } from '../core/io.js';

export function writeHumanServiceResult(io, command, data, meta = {}) {
  if (command === 'memory.search') return writeMemorySearch(io, data, meta);
  if (command === 'memory.read') return writeMemoryRead(io, data, meta);
  if (command === 'memory.update') return writeMemoryUpdate(io, data, meta);
  if (command === 'memory.stats') return writeMemoryStats(io, data);
  if (command === 'memory.relationships') return writeMemoryRelationships(io, data, meta);
  if (command === 'memory.list') return writeMemoryList(io, data, meta);
  if (command === 'memory.add') return writeMemoryAdd(io, data);
  if (command === 'memory.delete') return writeMemoryDelete(io, data);
  if (command === 'memory.restore') return writeMemoryRestore(io, data);
  if (command === 'project.context') return writeProjectContext(io, data);
  if (command === 'project.todo.list') return writeProjectTodoList(io, data, meta);
  if (command === 'project.todo.add' || command === 'project.todo.update') return writeProjectTodoItem(io, command, data);
  if (command === 'project.decision.list') return writeProjectDecisionList(io, data, meta);
  if (command === 'project.decision.add' || command === 'project.decision.update') return writeProjectDecisionItem(io, command, data);
  if (command === 'account.whoami') return writeAccountWhoami(io, data);
  if (command === 'account.usage') return writeAccountUsage(io, data);
  if (command === 'context.recall') return writeContextRecall(io, data, meta);
  if (command === 'state.save' || command === 'state.restore') return writeStateResult(io, command, data);
  if (command === 'restart.snapshot') return writeRestartSnapshot(io, data);
  if (command === 'cloud-skill.list') return writeCloudSkillList(io, data);
  if (command === 'knowledge.read') return writeKnowledgeRead(io, data);
  if (command === 'dream.list') return writeDreamList(io, data);
  if (command === 'dream.show') return writeDreamShow(io, data);
  if (command === 'dream.digest') return writeDreamDigest(io, data);
  if (command === 'dream.feed') return writeDreamFeed(io, data);
  if (command === 'dream.cancel') return writeDreamCancel(io, data);
  if (command === 'cloud-skill.show') return writeCloudSkillShow(io, data, meta);
  if (command === 'cloud-skill.render') return writeCloudSkillRender(io, data, meta);
  if (command === 'cloud-skill.run') return writeCloudSkillRun(io, data);
  writeLine(io.stdout, `${command} completed.`);
  if (data !== undefined) writeLine(io.stdout, JSON.stringify(data, null, 2));
  if (meta.nextCursor) writeLine(io.stdout, `Next cursor: ${sanitizeTerminalOutput(meta.nextCursor)}`);
  if (Array.isArray(meta.warnings)) {
    for (const warning of meta.warnings) writeLine(io.stderr, `Warning: ${sanitizeTerminalOutput(warning)}`);
  }
}

function writeMemoryList(io, data, meta) {
  const memories = Array.isArray(data) ? data : Array.isArray(data?.memories) ? data.memories : Array.isArray(data?.items) ? data.items : [];
  if (memories.length === 0) {
    writeLine(io.stdout, 'No memories found.');
  } else {
    for (const item of memories) {
      const id = sanitizeTerminalOutput(item?.id ?? item?.memory_id ?? 'unknown');
      const location = sanitizeTerminalOutput(item?.path ?? item?.memory_path ?? 'unknown path');
      const content = typeof item?.content === 'string' ? sanitizeTerminalOutput(item.content).replace(/\s+/gu, ' ').trim() : '';
      const preview = truncatePreview(content, 80);
      writeLine(io.stdout, `${location}  [${id}]${preview ? `  ${preview}` : ''}`);
    }
  }
  if (meta?.nextCursor || data?.next_cursor) {
    writeLine(io.stdout, `More: --offset ${sanitizeTerminalOutput(meta?.nextCursor ?? data.next_cursor)}`);
  }
  const allWarnings = [...(meta?.warnings ?? []), ...(data?.warnings ?? [])];
  for (const warning of allWarnings) {
    writeLine(io.stderr, `Warning: ${sanitizeTerminalOutput(warning)}`);
  }
}

function writeMemoryAdd(io, data) {
  const id = sanitizeTerminalOutput(data?.id ?? data?.memory_id ?? data?.memoryId ?? 'unknown');
  const path = sanitizeTerminalOutput(data?.path ?? data?.memory_path ?? 'unknown');
  writeLine(io.stdout, `Saved memory ${id} at ${path}`);
}

function writeMemoryDelete(io, data) {
  const id = sanitizeTerminalOutput(data?.id ?? data?.memory_id ?? 'unknown');
  writeLine(io.stdout, `Soft-deleted memory ${id}.`);
}

function writeMemoryRestore(io, data) {
  const id = sanitizeTerminalOutput(data?.id ?? data?.memory_id ?? 'unknown');
  writeLine(io.stdout, `Restored memory ${id}.`);
}

function writeStateResult(io, command, data) {
  const payload = (data && typeof data === 'object' && (data.result ?? data.item ?? data.record)) || data || {};
  const nestedState = (payload.state && typeof payload.state === 'object') ? payload.state : {};
  const key = payload.state_key ?? payload.key ?? nestedState.state_key ?? nestedState.key ?? data?.state_key ?? data?.key ?? data?.arguments?.state_key ?? 'unknown';
  const rawVersion = payload.version ?? nestedState.version ?? payload.state_version ?? nestedState.state_version ?? payload.record_version ?? data?.version ?? data?.state_version;
  const version = rawVersion !== undefined && rawVersion !== null && String(rawVersion).trim().toLowerCase() !== 'unknown'
    ? String(rawVersion)
    : null;
  const expiry = payload.expires_at ?? nestedState.expires_at ?? data?.expires_at ?? (payload.ttl_seconds !== undefined ? `${payload.ttl_seconds}s` : null) ?? (nestedState.ttl_seconds !== undefined ? `${nestedState.ttl_seconds}s` : null) ?? (data?.ttl_seconds !== undefined ? `${data.ttl_seconds}s` : null) ?? 'none';
  const verb = command === 'state.restore' ? 'Restored' : 'Saved';
  const parts = [`key=${key}`];
  if (version !== null) {
    parts.push(`version=${version}`);
  }
  parts.push(`expiry=${expiry}`);
  writeLine(io.stdout, `${verb} state: ${sanitizeTerminalOutput(parts.join(', '))}`);
  if (command === 'state.restore') {
    const rawContent = payload.content ?? nestedState.content ?? data?.content;
    if (typeof rawContent === 'string' && rawContent) {
      if (rawContent.length > 2000) {
        writeLine(io.stdout, sanitizeTerminalOutput(rawContent.slice(0, 2000)));
        writeLine(io.stdout, '(content truncated; use --json to view full content)');
      } else {
        writeLine(io.stdout, sanitizeTerminalOutput(rawContent));
      }
    }
  }
}

function writeRestartSnapshot(io, data) {
  const id = data?.snapshot_id ?? data?.id ?? 'unknown';
  const expiry = data?.expires_at ?? (data?.ttl_seconds !== undefined ? `${data.ttl_seconds}s` : null) ?? 'none';
  writeLine(io.stdout, `Restart snapshot ${sanitizeTerminalOutput(id)} saved.`);
  writeLine(io.stdout, `Expiry: ${sanitizeTerminalOutput(expiry)}`);
  const counts = [];
  if (data?.timeline_count !== undefined) counts.push(`timeline=${data.timeline_count}`);
  else if (Array.isArray(data?.timeline)) counts.push(`timeline=${data.timeline.length}`);
  if (data?.reminders_count !== undefined) counts.push(`reminders=${data.reminders_count}`);
  else if (Array.isArray(data?.reminders)) counts.push(`reminders=${data.reminders.length}`);
  if (data?.decisions_count !== undefined) counts.push(`decisions=${data.decisions_count}`);
  else if (Array.isArray(data?.decisions)) counts.push(`decisions=${data.decisions.length}`);
  if (data?.states_count !== undefined) counts.push(`states=${data.states_count}`);
  else if (Array.isArray(data?.states)) counts.push(`states=${data.states.length}`);
  if (counts.length) {
    writeLine(io.stdout, `Counts: ${sanitizeTerminalOutput(counts.join(', '))}`);
  }
}

function writeCloudSkillList(io, data) {
  const skills = Array.isArray(data) ? data : Array.isArray(data?.skills) ? data.skills : [];
  if (skills.length === 0) {
    writeLine(io.stdout, 'No cloud skills found.');
    return;
  }
  writeLine(io.stdout, `Found ${skills.length} cloud ${skills.length === 1 ? 'skill' : 'skills'}:`);
  for (const skill of skills) {
    const name = skill?.name ?? 'Unnamed';
    const slug = skill?.slug ?? 'no-slug';
    const baseStatus = skill?.asset_status ?? skill?.status;
    const publication = skill?.published_revision_id ? 'published' : (skill?.published_revision_id === null ? 'draft' : null);
    const status = baseStatus && publication && baseStatus !== publication
      ? `${baseStatus} (${publication})`
      : (baseStatus ?? publication ?? 'unknown');
    writeLine(io.stdout, sanitizeTerminalOutput(`- ${name} (${slug}) · ${status}`));
  }
}

function writeContextRecall(io, data, meta = {}) {
  const items = Array.isArray(data?.items) ? data.items : Array.isArray(data?.memories) ? data.memories : [];
  const budget = data?.budget ?? data?.usage ?? {};
  writeLine(io.stdout, `Recalled ${items.length} context ${items.length === 1 ? 'item' : 'items'}.`);
  if (budget.used_tokens !== undefined || budget.max_tokens !== undefined) writeLine(io.stdout, sanitizeTerminalOutput(`Token budget: ${budget.used_tokens ?? 'unknown'} / ${budget.max_tokens ?? 'unknown'}.`));

  const anyExpanded = items.some((item) => item?.document_expanded || item?.expanded);
  if (anyExpanded) {
    for (const item of items) {
      if (typeof item?.content === 'string' && item.content) {
        writeLine(io.stdout, sanitizeTerminalOutput(item.content));
      }
      if (item?.document_backed) {
        const id = sanitizeTerminalOutput(item?.memory_id ?? item?.document_id ?? item?.id ?? '');
        if (item?.document_expanded || item?.expanded) {
          if (item?.content_truncated && id) {
            writeLine(io.stdout, `Full document: xmemo memory read ${id}`);
          }
        } else if (item?.expand_error) {
          writeLine(io.stdout, `(failed to expand document: ${sanitizeTerminalOutput(item.expand_error)})`);
          if (id) writeLine(io.stdout, `Full document: xmemo memory read ${id}`);
        } else if (id) {
          writeLine(io.stdout, `Full document: xmemo memory read ${id}`);
        }
      }
    }
  } else {
    if (typeof data?.context_text === 'string' && data.context_text) {
      writeLine(io.stdout, sanitizeTerminalOutput(data.context_text));
    } else if (items.length === 0) {
      writeLine(io.stdout, 'No matching context was returned. Refine the query or adjust the current filters.');
    } else {
      for (const item of items) {
        if (typeof item?.content === 'string' && item.content) {
          writeLine(io.stdout, sanitizeTerminalOutput(item.content));
        }
      }
    }

    for (const item of items) {
      if (item?.document_backed) {
        const id = sanitizeTerminalOutput(item?.memory_id ?? item?.document_id ?? item?.id ?? '');
        if (item?.expand_error) {
          writeLine(io.stdout, `(failed to expand document: ${sanitizeTerminalOutput(item.expand_error)})`);
          if (id) writeLine(io.stdout, `Full document: xmemo memory read ${id}`);
        } else if (id) {
          writeLine(io.stdout, `Full document: xmemo memory read ${id}`);
        }
      }
    }
  }

  const allWarnings = [...(meta?.warnings ?? []), ...(data?.warnings ?? [])];
  for (const warning of allWarnings) {
    writeLine(io.stderr, `Warning: ${sanitizeTerminalOutput(warning)}`);
  }
}

function writeKnowledgeRead(io, data) {
  const content = data?.revision?.canonical_content;
  if (typeof content === 'string') writeLine(io.stdout, sanitizeTerminalOutput(content));
  else writeLine(io.stdout, 'Knowledge revision has no readable content. Use --json to inspect the response.');
  const item = data?.item ?? {};
  if (item.item_id ?? item.id) writeLine(io.stdout, sanitizeTerminalOutput(`ID: ${item.item_id ?? item.id} · Revision: ${item.current_revision_id ?? 'unknown'}`));
}

function writeDreamList(io, data) {
  const runs = Array.isArray(data) ? data : Array.isArray(data?.runs) ? data.runs : Array.isArray(data?.items) ? data.items : [];
  if (runs.length === 0) {
    writeLine(io.stdout, 'No Dream runs found.');
    return;
  }
  writeLine(io.stdout, `Found ${runs.length} Dream ${runs.length === 1 ? 'run' : 'runs'}:`);
  for (const run of runs) {
    const id = sanitizeTerminalOutput(run?.run_id ?? run?.id ?? 'unknown');
    const status = sanitizeTerminalOutput(run?.status ?? 'unknown');
    const createdAt = run?.created_at ? ` · ${sanitizeTerminalOutput(run.created_at)}` : '';
    writeLine(io.stdout, `- ${id} · ${status}${createdAt}`);
  }
}

function writeDreamShow(io, data) {
  const run = data?.run ?? {};
  const items = Array.isArray(data?.items) ? data.items : [];
  writeLine(io.stdout, sanitizeTerminalOutput(`Dream run ${run.run_id ?? run.id ?? 'unknown'}: ${run.status ?? 'unknown'} · ${items.length} candidate(s).`));
  for (const item of items) writeLine(io.stdout, sanitizeTerminalOutput(`- ${item.title ?? item.summary ?? item.id ?? 'Unnamed candidate'} [${item.id ?? 'unknown'}]`).replace(/\s+/gu, ' '));
  if (items.length) writeLine(io.stdout, `Review and apply one: xmemo dream apply ${sanitizeTerminalOutput(run.run_id ?? run.id)} --item <candidate-id> --from <view.json>`);
}

function writeDreamDigest(io, data) {
  const items = Array.isArray(data?.items) ? data.items : [];
  const digest = data?.digest ?? items[0] ?? null;
  if (!digest) {
    writeLine(io.stdout, 'No digest has been recorded for this Dream run.');
    return;
  }
  writeLine(io.stdout, sanitizeTerminalOutput(digest.title || 'Dream run digest'));
  if (digest.digest_summary !== undefined && digest.digest_summary !== null) {
    const summaryText = typeof digest.digest_summary === 'string'
      ? digest.digest_summary
      : JSON.stringify(digest.digest_summary);
    writeLine(io.stdout, sanitizeTerminalOutput(summaryText));
  } else if (typeof digest.summary === 'string' && digest.summary) {
    writeLine(io.stdout, sanitizeTerminalOutput(digest.summary));
  } else if (items.length > 1) {
    for (const item of items) {
      writeLine(io.stdout, `- [${sanitizeTerminalOutput(item.kind ?? 'outcome')}] ${sanitizeTerminalOutput(item.title ?? item.summary ?? item.id ?? 'outcome')}`);
    }
  }
}

function writeDreamFeed(io, data) {
  const items = Array.isArray(data)
    ? data
    : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.units)
        ? data.units
        : Array.isArray(data?.entries)
          ? data.entries
          : Array.isArray(data?.feed)
            ? data.feed
            : [];
  if (items.length === 0) {
    writeLine(io.stdout, 'No Dream feed items found.');
    return;
  }
  writeLine(io.stdout, `Dream feed (${items.length} ${items.length === 1 ? 'item' : 'items'}):`);
  for (const item of items) {
    const title = sanitizeTerminalOutput(item?.title ?? item?.summary ?? item?.id ?? 'Dream item');
    const kind = item?.kind ? `[${sanitizeTerminalOutput(item.kind)}] ` : '';
    writeLine(io.stdout, `- ${kind}${title}`);
  }
}

function writeDreamCancel(io, data) {
  const run = data?.run ?? data ?? {};
  const id = sanitizeTerminalOutput(run?.run_id ?? run?.id ?? 'unknown');
  const status = sanitizeTerminalOutput(run?.status ?? 'cancelled');
  writeLine(io.stdout, `Dream run ${id}: ${status}.`);
}

function writeCloudSkillShow(io, data, meta) {
  const skill = data?.skill ?? {};
  const revision = data?.displayed_revision ?? {};
  const components = Array.isArray(data?.components) ? data.components : [];
  writeLine(io.stdout, sanitizeTerminalOutput(`${skill.name ?? skill.slug ?? skill.skill_id ?? 'Cloud Skill'} · ${revision.status ?? 'unknown'} revision ${revision.revision_id ?? 'unknown'}.`));
  const scripts = components.filter((component) => String(component?.type ?? '').toLowerCase() === 'script').map((component) => component.logical_path).filter(Boolean);
  if (scripts.length) writeLine(io.stdout, sanitizeTerminalOutput(`Scripts: ${scripts.join(', ')}`));
  else writeLine(io.stdout, 'This skill has readable instructions but no executable script.');
  for (const warning of meta.warnings ?? []) writeLine(io.stderr, `Warning: ${sanitizeTerminalOutput(warning)}`);
}

function writeCloudSkillRender(io, data, meta = {}) {
  for (const warning of meta.warnings ?? []) writeLine(io.stderr, `Warning: ${sanitizeTerminalOutput(warning)}`);
  const rendered = typeof data?.rendered_content === 'string'
    ? data.rendered_content
    : typeof data?.content === 'string'
      ? data.content
      : '';
  writeLine(io.stdout, sanitizeTerminalOutput(rendered));
}

// Server-supplied text is untrusted: strip ANSI/OSC sequences and control
// characters before it reaches the terminal. A lone carriage return is removed
// too, because it lets a value overwrite the line it is printed on.
function sanitizeTerminalOutput(text) {
  return String(text)
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu, '')
    .replace(/\r(?!\n)/g, '');
}

// Truncates by code point so a surrogate pair is never cut in half.
function truncatePreview(text, maxLength) {
  const chars = Array.from(text);
  return chars.length > maxLength ? `${chars.slice(0, maxLength - 3).join('')}...` : text;
}

function writeCloudSkillRun(io, data) {
  writeLine(io.stdout, sanitizeTerminalOutput(`Cloud Skill run: ${data?.status ?? 'unknown'} · exit code ${data?.exit_code ?? 'unknown'}.`));
  const output = data?.output ?? data?.stdout;
  if (typeof output === 'string' && output) writeLine(io.stdout, sanitizeTerminalOutput(output));
  if (data?.output_truncated) writeLine(io.stderr, 'Warning: remote output was truncated. Use --json to inspect response metadata.');
}

function writeMemoryRead(io, data, meta = {}) {
  const memory = data?.memory ?? data?.item ?? data?.record ?? data;
  const content = typeof memory?.content === 'string' ? memory.content : null;
  if (content !== null) writeLine(io.stdout, sanitizeTerminalOutput(content));
  else writeLine(io.stdout, 'Memory details were returned without readable content. Use --json to inspect the service response.');
  const id = memory?.memory_id ?? memory?.id;
  const path = memory?.path ?? memory?.location ?? memory?.memory_path;
  const version = memory?.version;
  const details = [
    id && `ID: ${sanitizeTerminalOutput(id)}`,
    path && `Path: ${sanitizeTerminalOutput(path)}`,
    version !== undefined && `Version: ${sanitizeTerminalOutput(version)}`
  ].filter(Boolean);
  if (details.length) writeLine(io.stdout, details.join(' · '));
  const lifecycle = [
    memory?.memory_type && `Type: ${sanitizeTerminalOutput(memory.memory_type)}`,
    memory?.bucket && `Bucket: ${sanitizeTerminalOutput(memory.bucket)}`,
    memory?.scope && `Scope: ${sanitizeTerminalOutput(memory.scope)}`,
    memory?.project && `Project: ${sanitizeTerminalOutput(memory.project)}`,
    memory?.expires_at && `Expires: ${sanitizeTerminalOutput(memory.expires_at)}`,
    meta?.etag && `ETag: ${sanitizeTerminalOutput(meta.etag)}`
  ].filter(Boolean);
  if (lifecycle.length) writeLine(io.stdout, lifecycle.join(' · '));
  if (memory?.truncated && memory?.next_offset !== undefined) {
    writeLine(io.stdout, `More content: rerun with --offset ${memory.next_offset}`);
  }
}

function writeMemoryUpdate(io, data, meta = {}) {
  const memory = data?.memory ?? data?.item ?? data?.record ?? data ?? {};
  const id = sanitizeTerminalOutput(memory?.memory_id ?? memory?.id ?? 'unknown');
  const version = memory?.version;
  const path = memory?.path ?? memory?.location ?? memory?.memory_path;
  const parts = [`Updated memory ${id}`, path && `at ${sanitizeTerminalOutput(path)}`, version !== undefined && `(version ${sanitizeTerminalOutput(version)})`].filter(Boolean);
  writeLine(io.stdout, `${parts.join(' ')}.`);
  if (meta?.etag) writeLine(io.stdout, `ETag: ${sanitizeTerminalOutput(meta.etag)}`);
}

function writeMemoryStats(io, data) {
  const total = data?.total_count ?? data?.total ?? data?.total_memories ?? data?.count;
  if (total !== undefined) writeLine(io.stdout, `Total memories: ${sanitizeTerminalOutput(total)}`);
  if (data?.filtered_count !== undefined && data.filtered_count !== total) {
    writeLine(io.stdout, `Filtered memories: ${sanitizeTerminalOutput(data.filtered_count)}`);
  }
  const groups = Array.isArray(data?.groups) ? data.groups : Array.isArray(data?.breakdown) ? data.breakdown : [];
  if (groups.length > 0) {
    for (const row of groups) {
      let key = row?.key ?? row?.group ?? row?.label;
      if (!key && row?.group_by && typeof row.group_by === 'object' && !Array.isArray(row.group_by)) {
        const pairs = Object.entries(row.group_by).map(([k, v]) => `${k}=${v}`);
        if (pairs.length > 0) key = pairs.join(', ');
      }
      if (!key) key = row?.memory_type ?? row?.bucket ?? row?.status ?? 'group';
      const count = row?.count ?? row?.total ?? 0;
      writeLine(io.stdout, `- ${sanitizeTerminalOutput(key)}: ${sanitizeTerminalOutput(count)}`);
    }
    return;
  }
  if (data?.group_by && typeof data.group_by === 'object' && !Array.isArray(data.group_by)) {
    let renderedGroupBy = false;
    for (const [dim, entries] of Object.entries(data.group_by)) {
      if (Array.isArray(entries) && entries.length > 0) {
        renderedGroupBy = true;
        writeLine(io.stdout, `By ${sanitizeTerminalOutput(dim)}:`);
        for (const row of entries) {
          const key = row?.key ?? row?.group ?? row?.label ?? 'group';
          const count = row?.count ?? row?.total ?? 0;
          writeLine(io.stdout, `  - ${sanitizeTerminalOutput(key)}: ${sanitizeTerminalOutput(count)}`);
        }
      }
    }
    if (renderedGroupBy) return;
  }
  const countBuckets = [
    ['By type', data?.type_counts],
    ['By status', data?.status_counts],
    ['By bucket', data?.bucket_counts]
  ];
  let renderedBucket = false;
  for (const [heading, mapObj] of countBuckets) {
    if (mapObj && typeof mapObj === 'object' && !Array.isArray(mapObj) && Object.keys(mapObj).length > 0) {
      renderedBucket = true;
      writeLine(io.stdout, `${heading}:`);
      for (const [k, v] of Object.entries(mapObj)) {
        writeLine(io.stdout, `  - ${sanitizeTerminalOutput(k)}: ${sanitizeTerminalOutput(v)}`);
      }
    }
  }
  if (!renderedBucket && total === undefined) {
    writeLine(io.stdout, JSON.stringify(data, null, 2));
  }
}

function writeMemoryRelationships(io, data, meta = {}) {
  const links = Array.isArray(data) ? data : Array.isArray(data?.relationships) ? data.relationships : Array.isArray(data?.items) ? data.items : [];
  if (links.length === 0) {
    writeLine(io.stdout, 'No memory relationships found.');
    return;
  }
  writeLine(io.stdout, `Found ${links.length} ${links.length === 1 ? 'relationship' : 'relationships'}:`);
  for (const rel of links) {
    const id = rel?.relationship_id ?? rel?.id ?? 'unknown';
    const type = rel?.edge_kind ?? rel?.relationship_type ?? rel?.relation_type ?? rel?.type ?? 'related_to';
    const source = rel?.from_memory_id ?? rel?.source_memory_id ?? '?';
    const target = rel?.to_memory_id ?? rel?.target_memory_id ?? '?';
    writeLine(io.stdout, `- [${sanitizeTerminalOutput(id)}] ${sanitizeTerminalOutput(source)} --(${sanitizeTerminalOutput(type)})--> ${sanitizeTerminalOutput(target)}`);
  }
  const cursor = meta?.nextCursor ?? data?.next_cursor;
  if (cursor) writeLine(io.stdout, `Next cursor: --cursor ${sanitizeTerminalOutput(cursor)}`);
}

function writeProjectContext(io, data) {
  const pid = data?.project_id ?? data?.project?.id ?? 'project';
  writeLine(io.stdout, `Project context pack: ${sanitizeTerminalOutput(pid)}`);
  if (typeof data?.context_text === 'string' && data.context_text) {
    writeLine(io.stdout, sanitizeTerminalOutput(data.context_text));
    return;
  }
  const todos = Array.isArray(data?.todos) ? data.todos.length : undefined;
  const decisions = Array.isArray(data?.decisions) ? data.decisions.length : undefined;
  const memories = Array.isArray(data?.memories) ? data.memories.length : (Array.isArray(data?.items) ? data.items.length : undefined);
  const summary = [
    todos !== undefined && `todos=${todos}`,
    decisions !== undefined && `decisions=${decisions}`,
    memories !== undefined && `memories=${memories}`
  ].filter(Boolean);
  if (summary.length) writeLine(io.stdout, `Sections: ${summary.join(', ')}`);
  else writeLine(io.stdout, JSON.stringify(data, null, 2));
}

function writeProjectTodoList(io, data, meta = {}) {
  const items = Array.isArray(data?.todos) ? data.todos : Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
  if (items.length === 0) {
    writeLine(io.stdout, 'No project TODOs found.');
  } else {
    for (const item of items) {
      const id = sanitizeTerminalOutput(item?.todo_id ?? item?.id ?? 'unknown');
      const status = sanitizeTerminalOutput(item?.status ?? 'open');
      const priority = item?.priority ? ` · ${sanitizeTerminalOutput(item.priority)}` : '';
      const content = sanitizeTerminalOutput(item?.content ?? item?.title ?? '');
      writeLine(io.stdout, `- [${status}${priority}] ${id}: ${content}`);
    }
  }
  if (meta?.nextCursor) writeLine(io.stdout, `Next cursor: --cursor ${sanitizeTerminalOutput(meta.nextCursor)}`);
}

function writeProjectTodoItem(io, command, data) {
  const item = data?.todo ?? data?.item ?? data ?? {};
  const id = sanitizeTerminalOutput(item?.todo_id ?? item?.id ?? 'unknown');
  const status = sanitizeTerminalOutput(item?.status ?? (command === 'project.todo.add' ? 'created' : 'updated'));
  writeLine(io.stdout, `Project TODO ${id} (${status}).`);
}

function writeProjectDecisionList(io, data, meta = {}) {
  const items = Array.isArray(data?.decisions) ? data.decisions : Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
  if (items.length === 0) {
    writeLine(io.stdout, 'No project decisions found.');
  } else {
    for (const item of items) {
      const id = sanitizeTerminalOutput(item?.decision_id ?? item?.id ?? 'unknown');
      const status = sanitizeTerminalOutput(item?.status ?? 'open');
      const ctx = sanitizeTerminalOutput(item?.context ?? item?.title ?? '');
      writeLine(io.stdout, `- [${status}] ${id}: ${ctx}`);
    }
  }
  if (meta?.nextCursor) writeLine(io.stdout, `Next cursor: --cursor ${sanitizeTerminalOutput(meta.nextCursor)}`);
}

function writeProjectDecisionItem(io, command, data) {
  const item = data?.decision ?? data?.item ?? data ?? {};
  const id = sanitizeTerminalOutput(item?.decision_id ?? item?.id ?? 'unknown');
  const status = sanitizeTerminalOutput(item?.status ?? (command === 'project.decision.add' ? 'created' : 'updated'));
  writeLine(io.stdout, `Project decision ${id} (${status}).`);
}

function writeAccountWhoami(io, data) {
  const principal = data?.user_id ?? data?.account_id ?? data?.subject ?? data?.email ?? 'authenticated';
  writeLine(io.stdout, `Principal: ${sanitizeTerminalOutput(principal)}`);
  if (data?.email) writeLine(io.stdout, `Email: ${sanitizeTerminalOutput(data.email)}`);
  if (data?.auth_type ?? data?.token_type) writeLine(io.stdout, `Auth type: ${sanitizeTerminalOutput(data.auth_type ?? data.token_type)}`);
  if (Array.isArray(data?.scopes) && data.scopes.length > 0) {
    writeLine(io.stdout, `Scopes: ${data.scopes.map((s) => sanitizeTerminalOutput(s)).join(', ')}`);
  }
  const rawPlan = data?.plan ?? data?.tier;
  if (rawPlan !== undefined && rawPlan !== null) {
    const planText = typeof rawPlan === 'object' ? JSON.stringify(rawPlan) : String(rawPlan);
    writeLine(io.stdout, `Plan: ${sanitizeTerminalOutput(planText)}`);
  }
}

function writeAccountUsage(io, data) {
  const rawPlan = data?.plan ?? data?.tier;
  if (rawPlan !== undefined && rawPlan !== null) {
    const planText = typeof rawPlan === 'object' ? JSON.stringify(rawPlan) : String(rawPlan);
    writeLine(io.stdout, `Plan: ${sanitizeTerminalOutput(planText)}`);
  }
  const entries = data && typeof data === 'object' ? Object.entries(data).filter(([k]) => k !== 'plan' && k !== 'tier') : [];
  if (entries.length === 0) {
    writeLine(io.stdout, 'Usage details returned (empty).');
    return;
  }
  for (const [key, value] of entries) {
    const formatted = value && typeof value === 'object' ? JSON.stringify(value) : String(value);
    writeLine(io.stdout, `- ${sanitizeTerminalOutput(key)}: ${sanitizeTerminalOutput(formatted)}`);
  }
}

function writeMemorySearch(io, data, meta) {
  const results = Array.isArray(data) ? data : Array.isArray(data?.results) ? data.results : [];
  if (results.length === 0) {
    writeLine(io.stdout, 'No matching memories found. Try a more specific query or adjust --team.');
    return;
  }
  writeLine(io.stdout, `Found ${results.length} matching ${results.length === 1 ? 'memory' : 'memories'}.`);
  for (const [index, item] of results.entries()) {
    const id = sanitizeTerminalOutput(item?.memory_id ?? item?.id ?? 'unknown');
    const location = sanitizeTerminalOutput(item?.path ?? item?.memory_path ?? 'unknown path');
    const content = typeof item?.content === 'string' ? sanitizeTerminalOutput(item.content).replace(/\s+/gu, ' ').trim() : '(content unavailable)';
    writeLine(io.stdout, `${index + 1}. ${location}  [${id}]`);
    writeLine(io.stdout, `   ${truncatePreview(content, 180)}`);
    if (item?.document_backed) {
      if (item?.document_expanded || item?.expanded) {
        if (item?.content_truncated) {
          writeLine(io.stdout, `   Full document: xmemo memory read ${id}`);
        }
      } else if (item?.expand_error) {
        writeLine(io.stdout, `   (failed to expand document: ${sanitizeTerminalOutput(item.expand_error)})`);
        writeLine(io.stdout, `   Full document: xmemo memory read ${id}`);
      } else {
        writeLine(io.stdout, `   Full document: xmemo memory read ${id}`);
      }
    }
  }
  if (meta.nextCursor) writeLine(io.stdout, `More results: rerun with the returned cursor in JSON output.`);
}

export function writeHumanServiceFailure(io, error) {
  writeLine(io.stderr, `Error: ${sanitizeTerminalOutput(error.message)}`);
  if (error?.outcome === 'unknown') writeLine(io.stderr, 'Remote change may have happened, but it was not confirmed. Do not automatically repeat the write.');
  if (error?.data?.run_id) writeLine(io.stderr, `Run: ${sanitizeTerminalOutput(error.data.run_id)}`);
  if (error?.nextAction) writeLine(io.stderr, `Next: ${sanitizeTerminalOutput(error.nextAction)}`);
}
