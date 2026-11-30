import { writeLine } from '../core/io.js';

export function writeHumanServiceResult(io, command, data, meta = {}) {
  if (command === 'memory.search') return writeMemorySearch(io, data, meta);
  if (command === 'memory.read') return writeMemoryRead(io, data);
  if (command === 'memory.list') return writeMemoryList(io, data, meta);
  if (command === 'memory.add') return writeMemoryAdd(io, data);
  if (command === 'memory.delete') return writeMemoryDelete(io, data);
  if (command === 'memory.restore') return writeMemoryRestore(io, data);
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
  if (meta.nextCursor) writeLine(io.stdout, `Next cursor: ${meta.nextCursor}`);
  if (Array.isArray(meta.warnings)) {
    for (const warning of meta.warnings) writeLine(io.stderr, `Warning: ${warning}`);
  }
}

function writeMemoryList(io, data, meta) {
  const memories = Array.isArray(data) ? data : Array.isArray(data?.memories) ? data.memories : Array.isArray(data?.items) ? data.items : [];
  if (memories.length === 0) {
    writeLine(io.stdout, 'No memories found.');
  } else {
    for (const item of memories) {
      const id = item?.id ?? item?.memory_id ?? 'unknown';
      const location = item?.path ?? item?.memory_path ?? 'unknown path';
      const content = typeof item?.content === 'string' ? item.content.replace(/\s+/gu, ' ').trim() : '';
      const preview = content.length > 80 ? `${content.slice(0, 77)}...` : content;
      writeLine(io.stdout, `${location}  [${id}]${preview ? `  ${preview}` : ''}`);
    }
  }
  if (meta?.nextCursor || data?.next_cursor) {
    writeLine(io.stdout, `More: --offset ${meta?.nextCursor ?? data.next_cursor}`);
  }
  const allWarnings = [...(meta?.warnings ?? []), ...(data?.warnings ?? [])];
  for (const warning of allWarnings) {
    writeLine(io.stderr, `Warning: ${warning}`);
  }
}

function writeMemoryAdd(io, data) {
  const id = data?.id ?? data?.memory_id ?? data?.memoryId ?? 'unknown';
  const path = data?.path ?? data?.memory_path ?? 'unknown';
  writeLine(io.stdout, `Saved memory ${id} at ${path}`);
}

function writeMemoryDelete(io, data) {
  const id = data?.id ?? data?.memory_id ?? 'unknown';
  writeLine(io.stdout, `Soft-deleted memory ${id}.`);
}

function writeMemoryRestore(io, data) {
  const id = data?.id ?? data?.memory_id ?? 'unknown';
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
  writeLine(io.stdout, `${verb} state: ${parts.join(', ')}`);
  if (command === 'state.restore') {
    const rawContent = payload.content ?? nestedState.content ?? data?.content;
    if (typeof rawContent === 'string' && rawContent) {
      if (rawContent.length > 2000) {
        writeLine(io.stdout, rawContent.slice(0, 2000));
        writeLine(io.stdout, '(content truncated; use --json to view full content)');
      } else {
        writeLine(io.stdout, rawContent);
      }
    }
  }
}

function writeRestartSnapshot(io, data) {
  const id = data?.snapshot_id ?? data?.id ?? 'unknown';
  const expiry = data?.expires_at ?? (data?.ttl_seconds !== undefined ? `${data.ttl_seconds}s` : null) ?? 'none';
  writeLine(io.stdout, `Restart snapshot ${id} saved.`);
  writeLine(io.stdout, `Expiry: ${expiry}`);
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
    writeLine(io.stdout, `Counts: ${counts.join(', ')}`);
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
    writeLine(io.stdout, `- ${name} (${slug}) · ${status}`);
  }
}

function writeContextRecall(io, data, meta = {}) {
  const items = Array.isArray(data?.items) ? data.items : Array.isArray(data?.memories) ? data.memories : [];
  const budget = data?.budget ?? data?.usage ?? {};
  writeLine(io.stdout, `Recalled ${items.length} context ${items.length === 1 ? 'item' : 'items'}.`);
  if (budget.used_tokens !== undefined || budget.max_tokens !== undefined) writeLine(io.stdout, `Token budget: ${budget.used_tokens ?? 'unknown'} / ${budget.max_tokens ?? 'unknown'}.`);

  const anyExpanded = items.some((item) => item?.document_expanded || item?.expanded);
  if (anyExpanded) {
    for (const item of items) {
      if (typeof item?.content === 'string' && item.content) {
        writeLine(io.stdout, item.content);
      }
      if (item?.document_backed) {
        const id = item?.memory_id ?? item?.document_id ?? item?.id ?? '';
        if (item?.document_expanded || item?.expanded) {
          if (item?.content_truncated && id) {
            writeLine(io.stdout, `Full document: xmemo memory read ${id}`);
          }
        } else if (item?.expand_error) {
          writeLine(io.stdout, `(failed to expand document: ${item.expand_error})`);
          if (id) writeLine(io.stdout, `Full document: xmemo memory read ${id}`);
        } else if (id) {
          writeLine(io.stdout, `Full document: xmemo memory read ${id}`);
        }
      }
    }
  } else {
    if (typeof data?.context_text === 'string' && data.context_text) {
      writeLine(io.stdout, data.context_text);
    } else if (items.length === 0) {
      writeLine(io.stdout, 'No matching context was returned. Refine the query or adjust the current filters.');
    } else {
      for (const item of items) {
        if (typeof item?.content === 'string' && item.content) {
          writeLine(io.stdout, item.content);
        }
      }
    }

    for (const item of items) {
      if (item?.document_backed) {
        const id = item?.memory_id ?? item?.document_id ?? item?.id ?? '';
        if (item?.expand_error) {
          writeLine(io.stdout, `(failed to expand document: ${item.expand_error})`);
          if (id) writeLine(io.stdout, `Full document: xmemo memory read ${id}`);
        } else if (id) {
          writeLine(io.stdout, `Full document: xmemo memory read ${id}`);
        }
      }
    }
  }

  const allWarnings = [...(meta?.warnings ?? []), ...(data?.warnings ?? [])];
  for (const warning of allWarnings) {
    writeLine(io.stderr, `Warning: ${warning}`);
  }
}

function writeKnowledgeRead(io, data) {
  const content = data?.revision?.canonical_content;
  if (typeof content === 'string') writeLine(io.stdout, content);
  else writeLine(io.stdout, 'Knowledge revision has no readable content. Use --json to inspect the response.');
  const item = data?.item ?? {};
  if (item.item_id ?? item.id) writeLine(io.stdout, `ID: ${item.item_id ?? item.id} · Revision: ${item.current_revision_id ?? 'unknown'}`);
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
  writeLine(io.stdout, `Dream run ${run.run_id ?? run.id ?? 'unknown'}: ${run.status ?? 'unknown'} · ${items.length} candidate(s).`);
  for (const item of items) writeLine(io.stdout, `- ${item.title ?? item.summary ?? item.id ?? 'Unnamed candidate'} [${item.id ?? 'unknown'}]`);
  if (items.length) writeLine(io.stdout, `Review and apply one: xmemo dream apply ${run.run_id ?? run.id} --item <candidate-id> --from <view.json>`);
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
  const items = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : Array.isArray(data?.feed) ? data.feed : [];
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
  writeLine(io.stdout, `${skill.name ?? skill.slug ?? skill.skill_id ?? 'Cloud Skill'} · ${revision.status ?? 'unknown'} revision ${revision.revision_id ?? 'unknown'}.`);
  const scripts = components.filter((component) => String(component?.type ?? '').toLowerCase() === 'script').map((component) => component.logical_path).filter(Boolean);
  if (scripts.length) writeLine(io.stdout, `Scripts: ${scripts.join(', ')}`);
  else writeLine(io.stdout, 'This skill has readable instructions but no executable script.');
  for (const warning of meta.warnings ?? []) writeLine(io.stderr, `Warning: ${warning}`);
}

function writeCloudSkillRender(io, data, meta = {}) {
  for (const warning of meta.warnings ?? []) writeLine(io.stderr, `Warning: ${warning}`);
  const rendered = typeof data?.rendered_content === 'string'
    ? data.rendered_content
    : typeof data?.content === 'string'
      ? data.content
      : '';
  writeLine(io.stdout, sanitizeTerminalOutput(rendered));
}

function sanitizeTerminalOutput(text) {
  return String(text).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu, '');
}

function writeCloudSkillRun(io, data) {
  writeLine(io.stdout, `Cloud Skill run: ${data?.status ?? 'unknown'} · exit code ${data?.exit_code ?? 'unknown'}.`);
  const output = data?.output ?? data?.stdout;
  if (typeof output === 'string' && output) writeLine(io.stdout, output);
  if (data?.output_truncated) writeLine(io.stderr, 'Warning: remote output was truncated. Use --json to inspect response metadata.');
}

function writeMemoryRead(io, data) {
  const memory = data?.memory ?? data?.item ?? data?.record ?? data;
  const content = typeof memory?.content === 'string' ? memory.content : null;
  if (content) writeLine(io.stdout, content);
  else writeLine(io.stdout, 'Memory details were returned without readable content. Use --json to inspect the service response.');
  const id = memory?.memory_id ?? memory?.id;
  const path = memory?.path ?? memory?.memory_path;
  const version = memory?.version;
  const details = [id && `ID: ${id}`, path && `Path: ${path}`, version !== undefined && `Version: ${version}`].filter(Boolean);
  if (details.length) writeLine(io.stdout, details.join(' · '));
}

function writeMemorySearch(io, data, meta) {
  const results = Array.isArray(data) ? data : Array.isArray(data?.results) ? data.results : [];
  if (results.length === 0) {
    writeLine(io.stdout, 'No matching memories found. Try a more specific query or adjust --team.');
    return;
  }
  writeLine(io.stdout, `Found ${results.length} matching ${results.length === 1 ? 'memory' : 'memories'}.`);
  for (const [index, item] of results.entries()) {
    const id = item?.memory_id ?? item?.id ?? 'unknown';
    const location = item?.path ?? item?.memory_path ?? 'unknown path';
    const content = typeof item?.content === 'string' ? item.content.replace(/\s+/gu, ' ').trim() : '(content unavailable)';
    writeLine(io.stdout, `${index + 1}. ${location}  [${id}]`);
    writeLine(io.stdout, `   ${content.length > 180 ? `${content.slice(0, 177)}...` : content}`);
    if (item?.document_backed) {
      if (item?.document_expanded || item?.expanded) {
        if (item?.content_truncated) {
          writeLine(io.stdout, `   Full document: xmemo memory read ${id}`);
        }
      } else if (item?.expand_error) {
        writeLine(io.stdout, `   (failed to expand document: ${item.expand_error})`);
        writeLine(io.stdout, `   Full document: xmemo memory read ${id}`);
      } else {
        writeLine(io.stdout, `   Full document: xmemo memory read ${id}`);
      }
    }
  }
  if (meta.nextCursor) writeLine(io.stdout, `More results: rerun with the returned cursor in JSON output.`);
}

export function writeHumanServiceFailure(io, error) {
  writeLine(io.stderr, `Error: ${error.message}`);
  if (error?.outcome === 'unknown') writeLine(io.stderr, 'Remote change may have happened, but it was not confirmed. Do not automatically repeat the write.');
  if (error?.data?.run_id) writeLine(io.stderr, `Run: ${error.data.run_id}`);
  if (error?.nextAction) writeLine(io.stderr, `Next: ${error.nextAction}`);
}
