import { encodePathSegment, hasFlag, optionValue, parseIntegerInRange } from '../core/args.js';
import { UsageError } from '../core/errors.js';
import { writeLine } from '../core/io.js';
import {
  assertKnownOptions,
  assertNoUnknownInputFields,
  optionalBooleanInput,
  PAGINATION_CURSOR_FIELD,
  readJsonInput,
  rejectInputFlagConflicts
} from '../api/input.js';
import { errorToExitCode } from '../api/errors.js';
import { writeFailure, writeSuccess } from '../api/envelope.js';
import { serviceContext } from '../api/service-context.js';
import { writeHumanServiceHelp, writeServiceHelpSchema } from '../api/contracts/help-schema.js';
import { writeHumanServiceFailure, writeHumanServiceResult } from '../api/service-output.js';

const TODO_ACTIONS = new Set(['accept', 'assign', 'block', 'unblock', 'complete', 'cancel']);
const DECISION_ACTIONS = new Set(['resolve', 'supersede', 'reopen']);

export async function projectCommand(args, io) {
  const subcommand = args[0] ?? 'help';

  if (subcommand === 'context') {
    const rest = args.slice(1);
    if (hasFlag(rest, '--help') || hasFlag(rest, '-h') || rest[0] === 'help') {
      if (hasFlag(rest, '--json') && writeServiceHelpSchema(io, 'project.context')) return 0;
      if (writeHumanServiceHelp(io, 'project.context')) return 0;
    }
    return await runProject('project.context', rest, io, projectContext, validateProjectContext);
  }

  if (subcommand === 'todo' || subcommand === 'todos') {
    const action = args[1] ?? 'help';
    if (action === 'help' || action === '--help' || action === '-h' || action === '--json') {
      if (hasFlag(args, '--json')) {
        writeLine(io.stdout, JSON.stringify({
          schemaVersion: '1',
          ok: true,
          command: 'project.todo',
          data: { subcommands: ['list', 'add', 'update'] },
          error: null
        }, null, 2));
        return 0;
      }
      writeProjectTodoHelp(io);
      return 0;
    }
    const rest = args.slice(2);
    if (['list', 'add', 'update'].includes(action) && (hasFlag(rest, '--help') || hasFlag(rest, '-h') || rest[0] === 'help')) {
      const cmdKey = `project.todo.${action}`;
      if (hasFlag(rest, '--json') && writeServiceHelpSchema(io, cmdKey)) return 0;
      if (writeHumanServiceHelp(io, cmdKey)) return 0;
    }
    if (action === 'list') return await runProject('project.todo.list', rest, io, projectTodoList, validateProjectTodoList);
    if (action === 'add') return await runProject('project.todo.add', rest, io, projectTodoAdd, validateProjectTodoAdd);
    if (action === 'update') return await runProject('project.todo.update', rest, io, projectTodoUpdate, validateProjectTodoUpdate);
    throw new UsageError(`Unknown project todo command: ${action}`);
  }

  if (subcommand === 'decision' || subcommand === 'decisions') {
    const action = args[1] ?? 'help';
    if (action === 'help' || action === '--help' || action === '-h' || action === '--json') {
      if (hasFlag(args, '--json')) {
        writeLine(io.stdout, JSON.stringify({
          schemaVersion: '1',
          ok: true,
          command: 'project.decision',
          data: { subcommands: ['list', 'add', 'update'] },
          error: null
        }, null, 2));
        return 0;
      }
      writeProjectDecisionHelp(io);
      return 0;
    }
    const rest = args.slice(2);
    if (['list', 'add', 'update'].includes(action) && (hasFlag(rest, '--help') || hasFlag(rest, '-h') || rest[0] === 'help')) {
      const cmdKey = `project.decision.${action}`;
      if (hasFlag(rest, '--json') && writeServiceHelpSchema(io, cmdKey)) return 0;
      if (writeHumanServiceHelp(io, cmdKey)) return 0;
    }
    if (action === 'list') return await runProject('project.decision.list', rest, io, projectDecisionList, validateProjectDecisionList);
    if (action === 'add') return await runProject('project.decision.add', rest, io, projectDecisionAdd, validateProjectDecisionAdd);
    if (action === 'update') return await runProject('project.decision.update', rest, io, projectDecisionUpdate, validateProjectDecisionUpdate);
    throw new UsageError(`Unknown project decision command: ${action}`);
  }

  if (subcommand === 'help' || subcommand === '--json' || hasFlag(args, '--help') || hasFlag(args, '-h')) {
    if (hasFlag(args, '--json')) {
      writeLine(io.stdout, JSON.stringify({
        schemaVersion: '1',
        ok: true,
        command: 'project',
        data: {
          subcommands: ['context', 'todo', 'decision'],
          description: 'Inspect project context packs and manage keyset-paginated TODOs and decisions.'
        },
        error: null
      }, null, 2));
      return 0;
    }
    writeProjectHelp(io);
    return 0;
  }

  throw new UsageError(`Unknown project command: ${subcommand}`);
}

function writeProjectHelp(io) {
  writeLine(io.stdout, 'Project commands:');
  writeLine(io.stdout, '  xmemo project context <project-id> [--bucket <name>] [--max-items <n>] [--max-tokens <n>] [--recent-hours <n>] [--json]');
  writeLine(io.stdout, '  xmemo project todo list <project-id> [--status <status>] [--limit <n>] [--cursor <cursor>] [--json]');
  writeLine(io.stdout, '  xmemo project todo add <project-id> --content <text> [--priority <level>] [--assignee <agent-id>] [--due-at <iso>] [--json]');
  writeLine(io.stdout, '  xmemo project todo update <project-id> <todo-id> --action <accept|assign|block|unblock|complete|cancel> [...] [--json]');
  writeLine(io.stdout, '  xmemo project decision list <project-id> [--status <status>] [--limit <n>] [--cursor <cursor>] [--json]');
  writeLine(io.stdout, '  xmemo project decision add <project-id> --context <text> [--options <csv>] [--impact-level <level>] [--json]');
  writeLine(io.stdout, '  xmemo project decision update <project-id> <decision-id> --action <resolve|supersede|reopen> [...] [--json]');
}

function writeProjectTodoHelp(io) {
  writeLine(io.stdout, 'Project TODO commands:');
  writeLine(io.stdout, '  xmemo project todo list <project-id> [--status <status>] [--team <id>] [--limit <1..100>] [--cursor <cursor>] [--json]');
  writeLine(io.stdout, '  xmemo project todo add <project-id> --content <text> [--priority <level>] [--assignee <agent-id>] [--due-at <iso>] [--idempotency-key <key>] [--json]');
  writeLine(io.stdout, '  xmemo project todo update <project-id> <todo-id> --action <accept|assign|block|unblock|complete|cancel> [--assignee <id>] [--reason <text>] [--note <text>] [--team <id>] [--idempotency-key <key>] [--json]');
}

function writeProjectDecisionHelp(io) {
  writeLine(io.stdout, 'Project Decision commands:');
  writeLine(io.stdout, '  xmemo project decision list <project-id> [--status <status>] [--team <id>] [--limit <1..100>] [--cursor <cursor>] [--json]');
  writeLine(io.stdout, '  xmemo project decision add <project-id> --context <text> [--options <csv>] [--impact-level <level>] [--due-at <iso>] [--idempotency-key <key>] [--json]');
  writeLine(io.stdout, '  xmemo project decision update <project-id> <decision-id> --action <resolve|supersede|reopen> [--resolution <text>] [--context <text>] [--options <csv>] [--impact-level <level>] [--resolution-note <text>] [--team <id>] [--idempotency-key <key>] [--json]');
}

const COMMON_FLAGS = ['--input', '--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json'];

async function validateProjectContext(args, io) {
  assertKnownOptions(args, ['--bucket', '--team', '--max-items', '--max-tokens', '--no-durable-context', '--durable-query', '--recent-hours', ...COMMON_FLAGS]);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['project_id', 'bucket', 'team_id', 'max_items', 'max_tokens', 'include_durable_context', 'durable_query', 'recent_hours']);
  rejectInputFlagConflicts(input, [['--bucket', 'bucket'], ['--team', 'team_id'], ['--max-items', 'max_items'], ['--max-tokens', 'max_tokens'], ['--durable-query', 'durable_query'], ['--recent-hours', 'recent_hours']], args);
  const [posProjectId] = extractPositionals(args, 'project context', 1);
  if (posProjectId && input?.project_id !== undefined) throw new UsageError('Project ID cannot be supplied both positionally and in --input.');
  const projectId = posProjectId ?? input?.project_id;
  if (typeof projectId !== 'string' || !projectId.trim()) throw new UsageError('project context requires <project-id>.');
  encodePathSegment(projectId.trim(), 'project ID');
  if (hasFlag(args, '--no-durable-context') && input?.include_durable_context !== undefined) {
    throw new UsageError('Cannot combine --no-durable-context with input.include_durable_context.');
  }
  optionalBooleanInput(input, 'include_durable_context');
  optionalInt(optionValue(args, '--max-items') ?? input?.max_items, '--max-items', 1, 1000);
  optionalInt(optionValue(args, '--max-tokens') ?? input?.max_tokens, '--max-tokens', 1, 50000);
  optionalInt(optionValue(args, '--recent-hours') ?? input?.recent_hours, '--recent-hours', 1, 8760);
}

async function projectContext(args, io, context) {
  const input = await readJsonInput(args, io);
  const [posProjectId] = extractPositionals(args, 'project context', 1);
  const projectId = (posProjectId ?? input?.project_id).trim();
  const includeDurable = hasFlag(args, '--no-durable-context')
    ? false
    : (optionalBooleanInput(input, 'include_durable_context') ?? true);
  const body = compact({
    bucket: optionValue(args, '--bucket') ?? input?.bucket,
    team_id: optionValue(args, '--team') ?? input?.team_id,
    max_items: optionalInt(optionValue(args, '--max-items') ?? input?.max_items, '--max-items', 1, 1000),
    max_tokens: optionalInt(optionValue(args, '--max-tokens') ?? input?.max_tokens, '--max-tokens', 1, 50000),
    include_durable_context: includeDurable,
    durable_query: optionValue(args, '--durable-query') ?? input?.durable_query,
    recent_hours: optionalInt(optionValue(args, '--recent-hours') ?? input?.recent_hours, '--recent-hours', 1, 8760)
  });
  return await context.client.request({
    method: 'POST',
    path: `/v1/projects/${encodePathSegment(projectId, 'project ID')}/context`,
    body,
    sideEffect: false,
    retry: 'bounded'
  });
}

async function validateProjectTodoList(args, io) {
  assertKnownOptions(args, ['--status', '--team', '--limit', '--cursor', ...COMMON_FLAGS]);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['project_id', 'status', 'team_id', 'limit', PAGINATION_CURSOR_FIELD]);
  rejectInputFlagConflicts(input, [['--status', 'status'], ['--team', 'team_id'], ['--limit', 'limit'], ['--cursor', PAGINATION_CURSOR_FIELD]], args);
  const [posProjectId] = extractPositionals(args, 'project todo list', 1);
  if (posProjectId && input?.project_id !== undefined) throw new UsageError('Project ID cannot be supplied both positionally and in --input.');
  const projectId = posProjectId ?? input?.project_id;
  if (typeof projectId !== 'string' || !projectId.trim()) throw new UsageError('project todo list requires <project-id>.');
  encodePathSegment(projectId.trim(), 'project ID');
  optionalInt(optionValue(args, '--limit') ?? input?.limit, '--limit', 1, 100);
}

async function projectTodoList(args, io, context) {
  const input = await readJsonInput(args, io);
  const [posProjectId] = extractPositionals(args, 'project todo list', 1);
  const projectId = (posProjectId ?? input?.project_id).trim();
  const response = await context.client.request({
    method: 'GET',
    path: `/v1/projects/${encodePathSegment(projectId, 'project ID')}/todos`,
    query: compact({
      status: optionValue(args, '--status') ?? input?.status,
      team_id: optionValue(args, '--team') ?? input?.team_id,
      limit: optionalInt(optionValue(args, '--limit') ?? input?.limit, '--limit', 1, 100),
      cursor: optionValue(args, '--cursor') ?? input?.cursor
    }),
    sideEffect: false,
    retry: 'bounded'
  });
  const items = Array.isArray(response.data)
    ? response.data
    : Array.isArray(response.data?.items)
      ? response.data.items
      : Array.isArray(response.data?.todos)
        ? response.data.todos
        : [];
  return {
    data: { project_id: projectId, todos: items, items, total: response.data?.total ?? items.length },
    meta: { nextCursor: response.nextCursor ?? response.data?.next_cursor ?? null }
  };
}

async function validateProjectTodoAdd(args, io) {
  assertKnownOptions(args, ['--content', '--priority', '--assignee', '--due-at', '--bucket', '--scope', '--path', '--team', '--idempotency-key', ...COMMON_FLAGS]);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['project_id', 'content', 'priority', 'assignee_agent_id', 'depends_on', 'due_at', 'source_memory_id', 'metadata', 'bucket', 'scope', 'path', 'team_id', 'idempotency_key']);
  rejectInputFlagConflicts(input, [['--content', 'content'], ['--priority', 'priority'], ['--assignee', 'assignee_agent_id'], ['--due-at', 'due_at'], ['--bucket', 'bucket'], ['--scope', 'scope'], ['--path', 'path'], ['--team', 'team_id'], ['--idempotency-key', 'idempotency_key']], args);
  const [posProjectId] = extractPositionals(args, 'project todo add', 1);
  if (posProjectId && input?.project_id !== undefined) throw new UsageError('Project ID cannot be supplied both positionally and in --input.');
  const projectId = posProjectId ?? input?.project_id;
  if (typeof projectId !== 'string' || !projectId.trim()) throw new UsageError('project todo add requires <project-id>.');
  encodePathSegment(projectId.trim(), 'project ID');
  const content = optionValue(args, '--content') ?? input?.content;
  if (typeof content !== 'string' || !content.trim()) throw new UsageError('project todo add requires non-empty --content.');
}

async function projectTodoAdd(args, io, context) {
  const input = await readJsonInput(args, io);
  const [posProjectId] = extractPositionals(args, 'project todo add', 1);
  const projectId = (posProjectId ?? input?.project_id).trim();
  const idempotencyKey = optionValue(args, '--idempotency-key') ?? input?.idempotency_key;
  const body = compact({
    content: optionValue(args, '--content') ?? input?.content,
    priority: optionValue(args, '--priority') ?? input?.priority,
    assignee_agent_id: optionValue(args, '--assignee') ?? input?.assignee_agent_id,
    depends_on: input?.depends_on,
    due_at: optionValue(args, '--due-at') ?? input?.due_at,
    source_memory_id: input?.source_memory_id,
    metadata: input?.metadata,
    bucket: optionValue(args, '--bucket') ?? input?.bucket,
    scope: optionValue(args, '--scope') ?? input?.scope,
    path: optionValue(args, '--path') ?? input?.path,
    team_id: optionValue(args, '--team') ?? input?.team_id
  });
  return await context.client.request({
    method: 'POST',
    path: `/v1/projects/${encodePathSegment(projectId, 'project ID')}/todos`,
    body,
    idempotencyKey,
    sideEffect: true
  });
}

async function validateProjectTodoUpdate(args, io) {
  assertKnownOptions(args, ['--action', '--assignee', '--reason', '--note', '--team', '--idempotency-key', ...COMMON_FLAGS]);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['project_id', 'todo_id', 'action', 'assignee_agent_id', 'reason', 'note', 'team_id', 'idempotency_key']);
  rejectInputFlagConflicts(input, [['--action', 'action'], ['--assignee', 'assignee_agent_id'], ['--reason', 'reason'], ['--note', 'note'], ['--team', 'team_id'], ['--idempotency-key', 'idempotency_key']], args);
  const [posProjectId, posTodoId] = extractPositionals(args, 'project todo update', 2);
  if (posProjectId && input?.project_id !== undefined) throw new UsageError('Project ID cannot be supplied both positionally and in --input.');
  if (posTodoId && input?.todo_id !== undefined) throw new UsageError('TODO ID cannot be supplied both positionally and in --input.');
  const projectId = posProjectId ?? input?.project_id;
  const todoId = posTodoId ?? input?.todo_id;
  if (typeof projectId !== 'string' || !projectId.trim()) throw new UsageError('project todo update requires <project-id>.');
  if (typeof todoId !== 'string' || !todoId.trim()) throw new UsageError('project todo update requires <todo-id>.');
  encodePathSegment(projectId.trim(), 'project ID');
  encodePathSegment(todoId.trim(), 'todo ID');
  const action = String(optionValue(args, '--action') ?? input?.action ?? '').trim().toLowerCase();
  if (!TODO_ACTIONS.has(action)) {
    throw new UsageError(`project todo update requires --action <${[...TODO_ACTIONS].join('|')}>.`);
  }
  const assignee = optionValue(args, '--assignee') ?? input?.assignee_agent_id;
  const reason = optionValue(args, '--reason') ?? input?.reason;
  if (action === 'assign' && (typeof assignee !== 'string' || !assignee.trim())) {
    throw new UsageError('project todo update --action assign requires --assignee <agent-id>.');
  }
  if (action === 'block' && (typeof reason !== 'string' || !reason.trim())) {
    throw new UsageError('project todo update --action block requires --reason <text>.');
  }
}

async function projectTodoUpdate(args, io, context) {
  const input = await readJsonInput(args, io);
  const [posProjectId, posTodoId] = extractPositionals(args, 'project todo update', 2);
  const projectId = (posProjectId ?? input?.project_id).trim();
  const todoId = (posTodoId ?? input?.todo_id).trim();
  const action = String(optionValue(args, '--action') ?? input?.action).trim().toLowerCase();
  const idempotencyKey = optionValue(args, '--idempotency-key') ?? input?.idempotency_key;
  const teamId = optionValue(args, '--team') ?? input?.team_id;
  const assignee = optionValue(args, '--assignee') ?? input?.assignee_agent_id;
  const reason = optionValue(args, '--reason') ?? input?.reason;
  const note = optionValue(args, '--note') ?? input?.note;

  let body;
  if (action === 'assign') body = { assignee_agent_id: assignee.trim() };
  else if (action === 'block') body = { reason: reason.trim() };
  else if (action === 'complete') body = note !== undefined && note !== null ? { note } : {};
  else if (action === 'cancel') body = reason !== undefined && reason !== null ? { reason } : {};

  return await context.client.request({
    method: 'POST',
    path: `/v1/projects/${encodePathSegment(projectId, 'project ID')}/todos/${encodePathSegment(todoId, 'todo ID')}/${encodePathSegment(action, 'action')}`,
    query: compact({ team_id: teamId }),
    ...(body !== undefined ? { body } : {}),
    idempotencyKey,
    sideEffect: true
  });
}

async function validateProjectDecisionList(args, io) {
  assertKnownOptions(args, ['--status', '--team', '--limit', '--cursor', ...COMMON_FLAGS]);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['project_id', 'status', 'team_id', 'limit', PAGINATION_CURSOR_FIELD]);
  rejectInputFlagConflicts(input, [['--status', 'status'], ['--team', 'team_id'], ['--limit', 'limit'], ['--cursor', PAGINATION_CURSOR_FIELD]], args);
  const [posProjectId] = extractPositionals(args, 'project decision list', 1);
  if (posProjectId && input?.project_id !== undefined) throw new UsageError('Project ID cannot be supplied both positionally and in --input.');
  const projectId = posProjectId ?? input?.project_id;
  if (typeof projectId !== 'string' || !projectId.trim()) throw new UsageError('project decision list requires <project-id>.');
  encodePathSegment(projectId.trim(), 'project ID');
  optionalInt(optionValue(args, '--limit') ?? input?.limit, '--limit', 1, 100);
}

async function projectDecisionList(args, io, context) {
  const input = await readJsonInput(args, io);
  const [posProjectId] = extractPositionals(args, 'project decision list', 1);
  const projectId = (posProjectId ?? input?.project_id).trim();
  const response = await context.client.request({
    method: 'GET',
    path: `/v1/projects/${encodePathSegment(projectId, 'project ID')}/decisions`,
    query: compact({
      status: optionValue(args, '--status') ?? input?.status,
      team_id: optionValue(args, '--team') ?? input?.team_id,
      limit: optionalInt(optionValue(args, '--limit') ?? input?.limit, '--limit', 1, 100),
      cursor: optionValue(args, '--cursor') ?? input?.cursor
    }),
    sideEffect: false,
    retry: 'bounded'
  });
  const items = Array.isArray(response.data)
    ? response.data
    : Array.isArray(response.data?.items)
      ? response.data.items
      : Array.isArray(response.data?.decisions)
        ? response.data.decisions
        : [];
  return {
    data: { project_id: projectId, decisions: items, items, total: response.data?.total ?? items.length },
    meta: { nextCursor: response.nextCursor ?? response.data?.next_cursor ?? null }
  };
}

async function validateProjectDecisionAdd(args, io) {
  assertKnownOptions(args, ['--context', '--options', '--impact-level', '--due-at', '--bucket', '--scope', '--path', '--team', '--idempotency-key', ...COMMON_FLAGS]);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['project_id', 'context', 'options', 'impact_level', 'proposed_by_agent_id', 'supersedes', 'source_memory_id', 'due_at', 'metadata', 'bucket', 'scope', 'path', 'team_id', 'idempotency_key']);
  rejectInputFlagConflicts(input, [['--context', 'context'], ['--options', 'options'], ['--impact-level', 'impact_level'], ['--due-at', 'due_at'], ['--bucket', 'bucket'], ['--scope', 'scope'], ['--path', 'path'], ['--team', 'team_id'], ['--idempotency-key', 'idempotency_key']], args);
  const [posProjectId] = extractPositionals(args, 'project decision add', 1);
  if (posProjectId && input?.project_id !== undefined) throw new UsageError('Project ID cannot be supplied both positionally and in --input.');
  const projectId = posProjectId ?? input?.project_id;
  if (typeof projectId !== 'string' || !projectId.trim()) throw new UsageError('project decision add requires <project-id>.');
  encodePathSegment(projectId.trim(), 'project ID');
  const decisionCtx = optionValue(args, '--context') ?? input?.context;
  if (typeof decisionCtx !== 'string' || !decisionCtx.trim()) throw new UsageError('project decision add requires non-empty --context.');
  if (input?.options !== undefined && !Array.isArray(input.options)) throw new UsageError('input.options must be an array of strings.');
}

async function projectDecisionAdd(args, io, context) {
  const input = await readJsonInput(args, io);
  const [posProjectId] = extractPositionals(args, 'project decision add', 1);
  const projectId = (posProjectId ?? input?.project_id).trim();
  const idempotencyKey = optionValue(args, '--idempotency-key') ?? input?.idempotency_key;
  const rawOptions = optionValue(args, '--options');
  const options = rawOptions !== null
    ? rawOptions.split(',').map((s) => s.trim()).filter(Boolean)
    : input?.options;
  const body = compact({
    context: optionValue(args, '--context') ?? input?.context,
    options,
    impact_level: optionValue(args, '--impact-level') ?? input?.impact_level,
    proposed_by_agent_id: input?.proposed_by_agent_id,
    supersedes: input?.supersedes,
    source_memory_id: input?.source_memory_id,
    due_at: optionValue(args, '--due-at') ?? input?.due_at,
    metadata: input?.metadata,
    bucket: optionValue(args, '--bucket') ?? input?.bucket,
    scope: optionValue(args, '--scope') ?? input?.scope,
    path: optionValue(args, '--path') ?? input?.path,
    team_id: optionValue(args, '--team') ?? input?.team_id
  });
  return await context.client.request({
    method: 'POST',
    path: `/v1/projects/${encodePathSegment(projectId, 'project ID')}/decisions`,
    body,
    idempotencyKey,
    sideEffect: true
  });
}

async function validateProjectDecisionUpdate(args, io) {
  assertKnownOptions(args, ['--action', '--resolution', '--context', '--options', '--impact-level', '--resolution-note', '--team', '--idempotency-key', ...COMMON_FLAGS]);
  const input = await readJsonInput(args, io);
  assertNoUnknownInputFields(input, ['project_id', 'decision_id', 'action', 'resolution', 'context', 'options', 'impact_level', 'proposed_by_agent_id', 'resolution_note', 'team_id', 'idempotency_key']);
  rejectInputFlagConflicts(input, [['--action', 'action'], ['--resolution', 'resolution'], ['--context', 'context'], ['--options', 'options'], ['--impact-level', 'impact_level'], ['--resolution-note', 'resolution_note'], ['--team', 'team_id'], ['--idempotency-key', 'idempotency_key']], args);
  const [posProjectId, posDecisionId] = extractPositionals(args, 'project decision update', 2);
  if (posProjectId && input?.project_id !== undefined) throw new UsageError('Project ID cannot be supplied both positionally and in --input.');
  if (posDecisionId && input?.decision_id !== undefined) throw new UsageError('Decision ID cannot be supplied both positionally and in --input.');
  const projectId = posProjectId ?? input?.project_id;
  const decisionId = posDecisionId ?? input?.decision_id;
  if (typeof projectId !== 'string' || !projectId.trim()) throw new UsageError('project decision update requires <project-id>.');
  if (typeof decisionId !== 'string' || !decisionId.trim()) throw new UsageError('project decision update requires <decision-id>.');
  encodePathSegment(projectId.trim(), 'project ID');
  encodePathSegment(decisionId.trim(), 'decision ID');
  const action = String(optionValue(args, '--action') ?? input?.action ?? '').trim().toLowerCase();
  if (!DECISION_ACTIONS.has(action)) {
    throw new UsageError(`project decision update requires --action <${[...DECISION_ACTIONS].join('|')}>.`);
  }
  const resolution = optionValue(args, '--resolution') ?? input?.resolution;
  const newCtx = optionValue(args, '--context') ?? input?.context;
  if (action === 'resolve' && (typeof resolution !== 'string' || !resolution.trim())) {
    throw new UsageError('project decision update --action resolve requires --resolution <text>.');
  }
  if (action === 'supersede' && (typeof newCtx !== 'string' || !newCtx.trim())) {
    throw new UsageError('project decision update --action supersede requires --context <text>.');
  }
  if (input?.options !== undefined && !Array.isArray(input.options)) throw new UsageError('input.options must be an array of strings.');
}

async function projectDecisionUpdate(args, io, context) {
  const input = await readJsonInput(args, io);
  const [posProjectId, posDecisionId] = extractPositionals(args, 'project decision update', 2);
  const projectId = (posProjectId ?? input?.project_id).trim();
  const decisionId = (posDecisionId ?? input?.decision_id).trim();
  const action = String(optionValue(args, '--action') ?? input?.action).trim().toLowerCase();
  const idempotencyKey = optionValue(args, '--idempotency-key') ?? input?.idempotency_key;
  const teamId = optionValue(args, '--team') ?? input?.team_id;
  const rawOptions = optionValue(args, '--options');
  const options = rawOptions !== null
    ? rawOptions.split(',').map((s) => s.trim()).filter(Boolean)
    : input?.options;

  let body;
  if (action === 'resolve') {
    body = { resolution: (optionValue(args, '--resolution') ?? input?.resolution).trim() };
  } else if (action === 'supersede') {
    body = compact({
      context: (optionValue(args, '--context') ?? input?.context).trim(),
      options,
      impact_level: optionValue(args, '--impact-level') ?? input?.impact_level,
      proposed_by_agent_id: input?.proposed_by_agent_id,
      resolution_note: optionValue(args, '--resolution-note') ?? input?.resolution_note
    });
  }

  return await context.client.request({
    method: 'POST',
    path: `/v1/projects/${encodePathSegment(projectId, 'project ID')}/decisions/${encodePathSegment(decisionId, 'decision ID')}/${encodePathSegment(action, 'action')}`,
    query: compact({ team_id: teamId }),
    ...(body !== undefined ? { body } : {}),
    idempotencyKey,
    sideEffect: true
  });
}

async function runProject(command, args, io, handler, validate) {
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
      nextCursor: response?.meta?.nextCursor ?? response?.nextCursor ?? data?.next_cursor ?? null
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

function extractPositionals(args, commandLabel, maxPositionals) {
  const optionsWithValue = new Set([
    '--input', '--bucket', '--team', '--max-items', '--max-tokens', '--durable-query',
    '--recent-hours', '--status', '--limit', '--cursor', '--content', '--priority',
    '--assignee', '--due-at', '--scope', '--path', '--idempotency-key', '--action',
    '--reason', '--note', '--context', '--options', '--impact-level', '--resolution',
    '--resolution-note', '--timeout-ms', '--deadline', '--base-url', '--url'
  ]);
  const values = [];
  let endOfOptions = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--' && !endOfOptions) { endOfOptions = true; continue; }
    if (!endOfOptions && token.startsWith('-') && !token.startsWith('--') && token !== '-') {
      throw new UsageError(`Unsupported short option: ${token}.`);
    }
    if (endOfOptions || (!token.startsWith('--') && token !== '-')) values.push(token);
    if (!endOfOptions && optionsWithValue.has(token)) index += 1;
  }
  if (values.length > maxPositionals) {
    throw new UsageError(`${commandLabel} accepts at most ${maxPositionals} positional argument(s).`);
  }
  return values;
}

function optionalInt(value, name, min, max) {
  return value === undefined || value === null ? undefined : parseIntegerInRange(value, name, { min, max });
}

function compact(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== null));
}
