/**
 * Self-contained MCP stdio server for XMemo.
 *
 * Forwards JSON-RPC over stdin/stdout to the hosted XMemo MCP endpoint.
 * When no token is available or the remote returns 401, serves static
 * tool/prompt/resource discovery so marketplace validators (LobeHub, Glama,
 * MCP Registry) can confirm the server installs and exposes tools.
 *
 * Real tool calls without a valid token return an auth-required error.
 */

import fs from 'node:fs/promises';
import { assertServiceOrigin } from '../api/client.js';
import { assertCredentialOrigin } from '../api/service-context.js';
import {
  AGENT_ID_ENV_VAR,
  AGENT_ID_HEADER,
  AGENT_INSTANCE_ENV_VAR,
  AGENT_INSTANCE_HEADER,
  CLI_VERSION,
  DEFAULT_SERVICE_URL,
  DEVICE_ID_ENV_VAR,
  DEVICE_ID_HEADER,
  DEVICE_LABEL_ENV_VAR,
  DEVICE_LABEL_HEADER,
  TOKEN_ENV_VAR
} from '../core/constants.js';
import { credentialsPath, readStoredCredential } from '../network/auth.js';
import { endpointUrl, sanitizeHeaderValue } from '../network/http.js';
import { isLoopbackHostname, isSurrogateToken, looksLikeOpenClawSentinel, sanitizeSensitiveValue } from '../shared/origin-guard.js';

// ---------------------------------------------------------------------------
// Static tool metadata — returned when remote is unreachable or unauthenticated
// ---------------------------------------------------------------------------

const STATIC_TOOL_DESCRIPTIONS = {
  get_mcp_identity: 'Check XMemo connection status and the connected account/agent.',
  remember: 'Save durable information so it can be recalled in future conversations; skip transient chat.',
  recall: 'Recall the most relevant saved memories before answering.',
  search_memory: 'Search authorized memories with lexical, semantic, path, and temporal filters. Requires memory:read and does not modify memories.',
  read_memory: 'Read one exact authorized XMemo memory or Document in character windows, with revision-pinned pagination (<memory_id>@v<version>) and lifecycle metadata (location, path, bucket, scope, memory_type, expires_at, project). Requires memory:read.',
  recall_context: 'Read a multi-memory context pack. Requires memory:read and does not change content. Use when many memories need explicit budgets; use recall for lightweight answer or get_project_context for project snapshot. max_items/max_tokens bound rendered output.',
  memory_stats: 'Show aggregate statistics for XMemo memories across type, source, path, and optional time window.',
  memory_overview: 'Read an aggregated overview of authorized memories, breakdowns, and recent activity. Requires memory:read.',
  memory_activity: 'Read recent memory activity events within an optional time window. Requires memory:read.',
  update_memory: 'Update the content, location, type, or metadata of an existing memory.',
  explain_memory: 'Explain why a memory exists or matched a query.',
  restore_memory: 'Restore a previously soft-deleted memory.',
  memory_relationships: 'Read explicit personal relationship links for one visible memory without automated inference. Requires memory:read.',
  link_memories: 'Create a directed personal relationship link from one memory to another in the same space.',
  update_memory_relationship: 'Update an explicit personal memory link edge_kind using optimistic expected_version.',
  remove_memory_relationship: 'Remove one explicit personal link between memories using optimistic expected_version while keeping both memories intact.',
  add_expense: "Create one XMemo Ledger transaction and backing memory. Requires memory:write; it records a new transaction or reuses a semantic duplicate, and never deletes Ledger records. Use it for a purchase, income, refund, or transfer; use list_ledger_transactions or get_monthly_ledger_summary for reads. amount must be positive; transaction_type defaults to expense; blank transaction_date uses today's UTC date.",
  list_ledger_transactions: 'Show XMemo Ledger records.',
  get_monthly_ledger_summary: 'Summarize Ledger totals by month and currency.',
  ledger: 'Multi-action XMemo Ledger tool for listing, summarizing, recording, updating, and deleting authorized Ledger transactions.',
  open_ledger: 'Open the interactive XMemo Ledger workspace view filtered by period, category, currency, or search query.',
  forget: 'Delete one memory or TODO by target (recoverable soft delete by default; mode="hard" is permanent and requires explicit user confirmation).',
  create_memory_todo: 'Create a TODO/action item with an optional due time.',
  list_memory_todos: 'List open or completed TODO/action items.',
  complete_memory_todo: 'Mark a TODO/action item completed.',
  todo: 'Multi-action XMemo TODO tool for listing, creating, updating, completing, and deleting authorized action items.',
  open_todo_board: 'Open the interactive XMemo TODO board view with optional project, status, due-date, and search filters.',
  list_memory_versions: 'List available versions for a memory.',
  get_timeline: 'Read authorized timeline events newest first. Requires memory:read and makes no memory changes. Use it for recent history or session resumption; use recall_context for semantic multi-memory context. limit is clamped to 1-500; session_id and event_type are exact filters.',
  record_event: 'Record a significant session event, milestone, or decision.',
  update_state: 'Create or replace one scoped working-state record for resuming a task, next action, or blocker. Requires memory:write; it versions that state slot and refreshes its expiry without deleting other memories. Use remember for durable facts or record_event for history. Provide content or a structured state field; ttl_seconds=0 means no expiry.',
  get_project_context: "Read one authorized project's bounded context pack: state, TODOs, decisions, timeline, recent memories, and optional durable recall. Requires memory:read; it does not mutate project memories, and access is audit-logged. Use an exact project_id for a whole-project snapshot; otherwise use recall_context. max_items/max_tokens bound the whole pack; recent_hours affects only timeline; durable_query requires include_durable_context.",
  get_project_summary: "Read a concise structured summary of one authorized project's goals, decisions, open items, and recent progress. Requires memory:read.",
  project: 'Multi-action XMemo Project tool for reading and managing authorized projects, decisions, resources, and conversation links.',
  open_project_workspace: 'Open the interactive XMemo Project workspace view for a selected project and tab.',
  search_knowledge: 'Search authorized Knowledge Base content over published current revisions, or read one exact item/revision with bounded character pagination. Requires knowledge:read.',
  save_cloud_skill: 'Save a reusable procedure, rule, or SOP as a versioned Cloud Skill via direct instructions or remote URL import.',
  recall_cloud_skill: 'Recall reusable Cloud Skills across Level 0 query discovery, Level 1 root manifest, and Level 2 revision-pinned resource reads.',
  dream_view: "Show the caller's Dream overview (pending candidates, saved results, recent runs, and goals) with card IDs accepted by dream_action.",
  dream_action: 'Apply one user-confirmed Dream action (accept, reject, defer, accept_idea, confirm_principle, mute, unmute, exclude_scope, include_scope) with SHA-256 receipt.'
};

const STATIC_RECALL_TIME_SCHEMAS = {
  since: {
    type: 'string',
    description: "RFC 3339 timestamp with timezone offset (e.g., '2026-09-01T00:00:00+09:00'). Trigger: Call this whenever the user query mentions any relative or absolute time constraint in any language (e.g., today, yesterday, last week, last month, recently, Aug 1, Aug 10 to Sep 1, since Monday, before Sep 15, in Q3). Model responsibility: You (the calling LLM) know current date and user local time, so you must convert natural language time expressions into absolute timestamps. Consequence: If omitted, the server falls back to heuristic guessing which may misinterpret timezone day boundaries or relative dates."
  },
  until: {
    type: 'string',
    description: "RFC 3339 timestamp with timezone offset (e.g., '2026-09-02T00:00:00+09:00'). When used with since, defines the half-open interval [since, until) with until > since (maximum 90 days span). Trigger: Pass when the user query specifies an end date or bounded window in any language (e.g., yesterday end of day, by Aug 10, Aug 10 to Sep 1). Model responsibility: Convert natural language end bounds into absolute timestamps with timezone offsets. Consequence: If omitted, the window is open-ended on the upper side or derived heuristically."
  },
  time_order: {
    type: 'string',
    enum: ['desc', 'asc'],
    description: "Sort order for returned memories: 'desc' (newest first) or 'asc' (oldest first). Trigger: Pass 'desc' when the user asks for 'latest', 'recent', 'newest first', or recency, or 'asc' for chronological order ('oldest first') in any language. Model responsibility: Explicitly set desired temporal ordering when the user expresses recency intent. If omitted and since/until are omitted, default relevance ranking is used without temporal sorting."
  },
  owner_timezone: {
    type: 'string',
    description: "The user's real IANA timezone, such as Asia/Tokyo or America/Los_Angeles. Required for honest calendar periods; never guess UTC."
  },
  reference_time: {
    type: 'string',
    description: 'Optional ISO 8601 reference time snapshot for deterministic evaluation. Leave blank to use the real clock; setting this does not replace owner_timezone for calendar day boundaries.'
  },
  temporal_axis_mode: {
    type: 'string',
    enum: ['created_at', 'updated_at', 'split_filter_created_order_updated'],
    description: "Optional temporal axis resolution policy: 'created_at' (Scheme A), 'updated_at' (Scheme B), or 'split_filter_created_order_updated' (Scheme C)."
  },
  query_mode: {
    type: 'string',
    enum: ['topic', 'activity_log'],
    description: "Optional query intent: 'topic' (default) or 'activity_log'. Trigger: Set 'activity_log' for event feeds within a bounded [since, until) window; set 'topic' for topic retrieval. Model responsibility: 'activity_log' requires explicit bounded 'since' and 'until' timestamps. Consequence: 'activity_log' without bounds fails closed; explicit 'topic' blocks stream bypass."
  },
  hypothetical_answer: {
    type: 'string',
    description: 'Optional multilingual hypothetical answer or dense semantic expansion written by the calling LLM for this query.'
  }
};

const STATIC_TOOL_SCHEMAS = {
  remember: {
    content: { type: 'string', description: 'Text body to save as a durable memory.' },
    path: { type: 'string', description: 'Category path, e.g. preferences, projects/xmemo.' },
    create_project: { type: 'boolean', default: false, description: 'Create a missing formal project from a valid Projects/<Name> path when explicitly requested.' },
    bucket: { type: 'string', default: 'public', description: 'Target memory bucket or namespace.' },
    scope: { type: 'string', default: '', description: 'Optional scope narrowing memory access; blank uses the token default.' },
    team_id: { type: 'string', default: '', description: 'Optional team workspace identifier.' },
    memory_type: { type: 'string', default: 'auto', description: 'Memory classification (auto, semantic, episodic, procedural, identity, working).' },
    metadata_json: { type: 'string', default: '{}', description: 'Optional JSON object string with extra structured metadata.' },
    dedupe: { type: 'boolean', default: true, description: 'Check for and merge likely duplicate memories before saving.' },
    semantic_key: { type: 'string', default: '', description: 'Optional stable key for one evolving fact to upsert idempotently.' },
    expires_at: { type: 'string', default: '', description: 'Optional ISO 8601 expiration timestamp; leave blank for durable non-expiring memory.' },
    importance: { type: 'number', description: 'Optional importance score from 0.0 to 1.0.' },
    confidence: { type: 'number', description: 'Optional confidence score from 0.0 to 1.0.' },
    device_id: { type: 'string', default: '', description: 'Optional non-secret device identifier for attribution.' },
    device_label: { type: 'string', default: '', description: 'Optional human-readable device label for attribution.' }
  },
  recall: {
    query: { type: 'string', description: 'Natural-language question or search text.' },
    ...STATIC_RECALL_TIME_SCHEMAS
  },
  search_memory: {
    query: { type: 'string', description: 'Natural-language query or search phrase.' },
    hypothetical_answer: STATIC_RECALL_TIME_SCHEMAS.hypothetical_answer,
    limit: { type: 'integer', description: 'Maximum number of matching memories to return.' },
    memory_type: { type: 'string', description: 'Optional memory type filter.' },
    path_filter: { type: 'string', description: 'Case-insensitive memory-path pattern; % matches all paths.' },
    prefer_working: { type: 'boolean', description: 'True prioritizes active working/session-state memories.' },
    query_mode: STATIC_RECALL_TIME_SCHEMAS.query_mode,
    since: STATIC_RECALL_TIME_SCHEMAS.since,
    time_order: STATIC_RECALL_TIME_SCHEMAS.time_order,
    until: STATIC_RECALL_TIME_SCHEMAS.until
  },
  read_memory: {
    memory_id: { type: 'string', description: "Exact XMemo memory reference, revision '<memory_id>@v<version>', or 'document:<id>'." },
    anchor: { type: 'string', default: '', description: 'Optional Document heading path to start reading at when offset is 0.' },
    limit: { type: 'integer', default: 4000, description: 'Maximum content characters in this page; defaults to 4000.' },
    offset: { type: 'integer', default: 0, description: 'Zero-based character offset into content; pass revision on continuation pages.' },
    ordinal: { type: 'integer', default: 1, description: 'One-based chunk ordinal carrying the anchor (1 = first).' },
    version: { type: 'integer', description: 'Optional integer version pin equivalent to @v<version>.' }
  },
  recall_context: {
    query: { type: 'string', description: 'Natural-language query used to rank memories for the context pack.' },
    max_items: { type: 'integer', default: 8, description: 'Maximum memories rendered in the context pack.' },
    max_tokens: { type: 'integer', default: 8000, description: 'Approximate token budget for the rendered context pack.' },
    limit: { type: 'integer', default: 0, description: 'Candidate-result limit; 0 derives it from the item/token budgets.' },
    path_filter: { type: 'string', default: '%', description: 'Case-insensitive memory-path pattern; % matches all paths.' },
    bucket: { type: 'string', default: '%', description: 'Accessible bucket filter; % includes all accessible buckets.' },
    scope: { type: 'string', default: '', description: 'Optional authorized scope; blank uses the token default.' },
    team_id: { type: 'string', default: '', description: 'Optional exact authorized team filter.' },
    memory_type: { type: 'string', default: 'auto', description: 'Memory type filter; auto searches the normal mixed set.' },
    prefer_working: { type: 'boolean', default: true, description: 'True prioritizes active working/session-state signals.' },
    output_json: { type: 'boolean', default: false, description: 'True returns the full structured pack; false returns rendered context text.' },
    agent_id: { type: 'string', default: '', description: 'Optional client-supplied agent label for memory attribution.' },
    agent_instance_id: { type: 'string', default: '', description: 'Optional stable, non-secret agent instance ID for per-client attribution.' },
    ...STATIC_RECALL_TIME_SCHEMAS
  },
  memory_stats: {
    scope: { type: 'string', description: 'Optional authorized scope filter.' },
    path_filter: { type: 'string', description: 'Optional case-insensitive path pattern filter.' },
    memory_type: { type: 'string', description: 'Optional memory type filter.' },
    since: STATIC_RECALL_TIME_SCHEMAS.since,
    until: STATIC_RECALL_TIME_SCHEMAS.until,
    group_by: { type: 'string', description: 'Optional comma-separated grouping dimensions.' },
    top_n: { type: 'integer', description: 'Maximum breakdown groups to return.' },
    output_json: { type: 'boolean', description: 'Return structured JSON statistics instead of formatted text.' }
  },
  memory_overview: {
    activity_type: { type: 'string', description: 'Optional activity type filter for overview counts.' },
    group_by: { type: 'string', description: 'Optional comma-separated grouping dimensions for breakdowns.' },
    limit: { type: 'integer', description: 'Maximum recent items to include in the overview.' },
    memory_type: { type: 'string', description: 'Optional memory type filter.' },
    section: { type: 'string', description: 'Optional overview section to return.' },
    since: STATIC_RECALL_TIME_SCHEMAS.since,
    top_n: { type: 'integer', description: 'Maximum number of top breakdown groups to return.' },
    until: STATIC_RECALL_TIME_SCHEMAS.until
  },
  memory_activity: {
    activity_type: { type: 'string', description: 'Optional activity type filter.' },
    limit: { type: 'integer', description: 'Maximum number of activity events to return.' },
    since: STATIC_RECALL_TIME_SCHEMAS.since,
    until: STATIC_RECALL_TIME_SCHEMAS.until
  },
  update_memory: {
    memory_id: { type: 'string', description: 'Exact XMemo memory reference.' },
    content: { type: 'string', description: 'Replacement memory content.' },
    path: { type: 'string', description: 'Replacement memory path.' },
    memory_type: { type: 'string', description: 'Optional replacement memory type classification.' },
    bucket: { type: 'string', description: 'Optional replacement memory bucket.' },
    scope: { type: 'string', description: 'Optional replacement memory scope.' },
    team_id: { type: 'string', description: 'Optional team workspace identifier.' },
    metadata_json: { type: 'string', description: 'Optional JSON object string of metadata fields.' },
    merge_metadata: { type: 'boolean', description: 'Merge metadata_json into existing metadata instead of replacing.' },
    semantic_key: { type: 'string', description: 'Optional semantic key assigned to the updated memory.' },
    expires_at: { type: 'string', description: 'Optional ISO 8601 expiration timestamp.' },
    importance: { type: 'number', description: 'Optional updated importance score from 0.0 to 1.0.' },
    confidence: { type: 'number', description: 'Optional updated confidence score from 0.0 to 1.0.' }
  },
  explain_memory: {
    memory_id: { type: 'string', description: 'Exact XMemo memory reference.' },
    query: { type: 'string', description: 'Optional explanation query.' }
  },
  restore_memory: {
    memory_id: { type: 'string', description: 'Exact XMemo memory reference.' },
    reason: { type: 'string', description: 'Optional restore reason.' }
  },
  memory_relationships: {
    memory_id: { type: 'string', description: 'Logical memory_id whose explicit personal relationship links should be read.' },
    limit: { type: 'integer', description: 'Maximum relationship links to return (1-100).' },
    cursor: { type: 'string', description: 'Opaque pagination cursor from a previous relationships response.' }
  },
  link_memories: {
    from_memory_id: { type: 'string', description: 'Source personal memory_id for the directed link.' },
    to_memory_id: { type: 'string', description: 'Target personal memory_id in the same space.' },
    edge_kind: { type: 'string', description: 'Semantic relationship kind describing how from_memory_id relates to to_memory_id.' }
  },
  update_memory_relationship: {
    memory_id: { type: 'string', description: 'Personal memory_id owning the relationship link.' },
    relationship_id: { type: 'string', description: 'Exact relationship link ID returned by memory_relationships.' },
    edge_kind: { type: 'string', description: 'Replacement semantic relationship kind.' },
    expected_version: { type: 'integer', description: 'Optimistic concurrency version read from memory_relationships.' }
  },
  remove_memory_relationship: {
    memory_id: { type: 'string', description: 'Personal memory_id participating in the relationship link.' },
    relationship_id: { type: 'string', description: 'Exact relationship link ID returned by memory_relationships.' },
    expected_version: { type: 'integer', description: 'Optimistic concurrency version read from memory_relationships.' }
  },
  add_expense: {
    item: { type: 'string', description: 'Purchased item, income source, refund, or transfer label.' },
    amount: { type: 'number', description: 'Positive transaction amount; zero and negative values are rejected.' },
    transaction_type: { type: 'string', default: 'expense', description: 'Transaction to create: expense, income, refund, or transfer.' },
    currency: { type: 'string', default: 'CNY', description: 'Currency code or label; labels such as yen or RMB are normalized to codes.' },
    transaction_date: { type: 'string', default: '', description: "YYYY-MM-DD transaction date; blank uses today's UTC date." },
    category: { type: 'string', default: '', description: 'Optional Ledger category, such as food, transport, or electronics.' },
    merchant: { type: 'string', default: '', description: 'Optional merchant, payer, payee, or store name.' },
    payment_method: { type: 'string', default: '', description: 'Optional payment method, such as card, cash, Alipay, or WeChat Pay.' },
    note: { type: 'string', default: '', description: 'Optional note stored with the transaction.' },
    path: { type: 'string', default: 'finance/ledger/expenses', description: 'Memory path; the default follows transaction_type for non-expenses.' },
    bucket: { type: 'string', default: 'private', description: 'Bucket for the backing memory; defaults to private.' },
    scope: { type: 'string', default: '', description: 'Optional authorized scope; must match project_id when both are set.' },
    team_id: { type: 'string', default: '', description: 'Optional team attribution within the authorized scope.' },
    agent_id: { type: 'string', default: '', description: 'Optional client-supplied agent label for memory attribution.' },
    agent_instance_id: { type: 'string', default: '', description: 'Optional stable, non-secret agent instance ID for per-client attribution.' },
    device_id: { type: 'string', default: '', description: 'Optional client-supplied device identifier for attribution.' },
    device_label: { type: 'string', default: '', description: 'Optional human-readable device label for attribution.' },
    project_id: { type: 'string', default: '', description: 'Optional exact authorized project ID; stores the transaction in its private scope.' }
  },
  list_ledger_transactions: {
    query: { type: 'string', description: 'Optional ledger search text.' },
    limit: { type: 'integer', description: 'Maximum number of records.' }
  },
  get_monthly_ledger_summary: {
    months: { type: 'integer', description: 'Number of recent months to summarize.' }
  },
  ledger: {
    action: { type: 'string', description: 'Ledger action to perform (e.g., list, summary, add, update, delete).' },
    transaction_id: { type: 'string', description: 'Exact Ledger transaction ID for read, update, or delete actions.' },
    amount: { type: 'number', description: 'Positive transaction amount.' },
    currency: { type: 'string', description: 'ISO currency code or recognized currency label.' },
    category: { type: 'string', description: 'Optional Ledger category.' },
    merchant: { type: 'string', description: 'Optional merchant, payer, or payee name.' },
    item: { type: 'string', description: 'Purchased item, income source, refund, or transfer label.' },
    note: { type: 'string', description: 'Optional note stored with the transaction.' },
    payment_method: { type: 'string', description: 'Optional payment method.' },
    transaction_date: { type: 'string', description: 'Transaction date in YYYY-MM-DD format.' },
    transaction_type: { type: 'string', description: 'Transaction type: expense, income, refund, or transfer.' },
    project_id: { type: 'string', description: 'Optional exact authorized project ID.' },
    date_from: { type: 'string', description: 'Optional inclusive start date filter (YYYY-MM-DD).' },
    date_to: { type: 'string', description: 'Optional inclusive end date filter (YYYY-MM-DD).' },
    min_amount: { type: 'number', description: 'Optional minimum transaction amount filter.' },
    max_amount: { type: 'number', description: 'Optional maximum transaction amount filter.' },
    months: { type: 'integer', description: 'Number of recent months to summarize.' },
    query: { type: 'string', description: 'Optional text query across Ledger records.' },
    limit: { type: 'integer', description: 'Maximum number of transactions to return.' },
    offset: { type: 'integer', description: 'Zero-based pagination offset.' },
    owner_timezone: STATIC_RECALL_TIME_SCHEMAS.owner_timezone,
    patch: { type: 'object', description: 'Partial field update payload for transaction updates.' },
    expected_version: { type: 'integer', description: 'Expected optimistic-concurrency version for updates.' }
  },
  open_ledger: {
    category: { type: 'string', description: 'Optional Ledger category filter.' },
    currency: { type: 'string', description: 'Optional ISO currency code filter.' },
    date_from: { type: 'string', description: 'Optional inclusive start date (YYYY-MM-DD).' },
    date_to: { type: 'string', description: 'Optional inclusive end date (YYYY-MM-DD).' },
    owner_timezone: STATIC_RECALL_TIME_SCHEMAS.owner_timezone,
    period: { type: 'string', description: 'Optional calendar period preset for the Ledger view.' },
    project_id: { type: 'string', description: 'Optional exact authorized project ID filter.' },
    search: { type: 'string', description: 'Optional text filter for the Ledger view.' },
    transaction_type: { type: 'string', description: 'Optional transaction type filter.' },
    view: { type: 'string', description: 'Optional initial Ledger tab or visualization mode.' }
  },
  forget: {
    target: { type: 'string', description: 'Memory or TODO selector: current, latest, or an exact ID.' },
    memory_id: { type: 'string', description: 'Exact XMemo memory reference to delete.' },
    mode: { type: 'string', default: 'soft', description: "Deletion mode: 'soft' (recoverable via restore_memory) or 'hard' (permanent)." },
    reason: { type: 'string', description: 'Optional deletion reason recorded in audit history.' },
    query_hint: { type: 'string', description: 'Optional search hint used to disambiguate target resolution.' },
    replacement_content: { type: 'string', description: 'Optional replacement content when redacting or superseding.' },
    metadata_json: { type: 'string', description: 'Optional JSON object string with deletion metadata.' }
  },
  create_memory_todo: {
    content: { type: 'string', description: 'Text body of the TODO item.' },
    due_at: { type: 'string', description: 'Optional due time.' }
  },
  list_memory_todos: {
    item_status: { type: 'string', description: 'Optional TODO status filter.' },
    limit: { type: 'integer', description: 'Maximum number of TODOs.' }
  },
  complete_memory_todo: {
    todo_id: { type: 'string', description: 'The memory TODO/action-item ID to complete.' }
  },
  todo: {
    action: { type: 'string', description: 'TODO action to perform (e.g., list, create, update, complete, delete).' },
    todo_id: { type: 'string', description: 'Exact TODO item ID for read, update, complete, or delete actions.' },
    title: { type: 'string', description: 'Short TODO title.' },
    content: { type: 'string', description: 'Full text body of the TODO item.' },
    note: { type: 'string', description: 'Optional completion or status note.' },
    status: { type: 'string', description: 'Target TODO status value.' },
    item_status: { type: 'string', description: 'Optional TODO status filter when listing items.' },
    priority: { type: 'string', description: 'Optional TODO priority level.' },
    project_id: { type: 'string', description: 'Optional exact authorized project ID.' },
    due_at: { type: 'string', description: 'Optional ISO 8601 due timestamp.' },
    due_before: { type: 'string', description: 'Optional upper due-date filter.' },
    owner_timezone: STATIC_RECALL_TIME_SCHEMAS.owner_timezone,
    query: { type: 'string', description: 'Optional search query for TODO items.' },
    search: { type: 'string', description: 'Optional text filter across TODO titles and notes.' },
    cursor: { type: 'string', description: 'Optional pagination cursor.' },
    limit: { type: 'integer', description: 'Maximum number of TODO items to return.' },
    expected_version: { type: 'integer', description: 'Expected optimistic-concurrency version for mutations.' },
    client_mutation_id: { type: 'string', description: 'Optional idempotency token for client mutations.' },
    confirm_delete_all: { type: 'boolean', description: 'Explicit confirmation flag required before bulk TODO deletion.' }
  },
  open_todo_board: {
    assignee_filter: { type: 'string', description: 'Optional assignee filter for the TODO board.' },
    cursor: { type: 'string', description: 'Optional pagination cursor.' },
    due_range: { type: 'string', description: 'Optional due-date window preset.' },
    owner_timezone: STATIC_RECALL_TIME_SCHEMAS.owner_timezone,
    project_id: { type: 'string', description: 'Optional exact authorized project ID filter.' },
    search: { type: 'string', description: 'Optional text search filter for the TODO board.' },
    source_filter: { type: 'string', description: 'Optional TODO source filter.' },
    status_filter: { type: 'string', description: 'Optional TODO status filter.' }
  },
  list_memory_versions: {
    memory_id: { type: 'string', description: 'Exact XMemo memory reference.' }
  },
  record_event: {
    content: { type: 'string', description: 'Text body of the event.' }
  },
  get_timeline: {
    limit: { type: 'integer', default: 20, description: 'Maximum events to return; values are clamped to 1-500.' },
    bucket: { type: 'string', default: '%', description: 'Accessible bucket filter; % includes all accessible buckets.' },
    scope: { type: 'string', default: '', description: 'Optional authorized scope; blank uses the token default.' },
    session_id: { type: 'string', default: '', description: 'Optional exact session ID filter.' },
    event_type: { type: 'string', default: '', description: 'Optional exact event type after lowercase normalization.' }
  },
  update_state: {
    content: { type: 'string', default: '', description: 'Free-form state body; otherwise provide at least one structured state field.' },
    state_key: { type: 'string', default: 'active_task', description: 'Normalized state slot; the same owner, bucket, scope, and key updates that slot.' },
    current_task: { type: 'string', default: '', description: 'Current task; used to build the state body when content is blank.' },
    next_action: { type: 'string', default: '', description: 'Next action; used to build the state body when content is blank.' },
    blocked_reason: { type: 'string', default: '', description: 'Blocker; used to build the state body when content is blank.' },
    metadata_json: { type: 'string', default: '{}', description: 'JSON object merged into the working-state metadata.' },
    ttl_seconds: { type: 'integer', default: 86400, description: 'Expiry in seconds from 0 to 2592000; 0 means no expiry.' },
    bucket: { type: 'string', default: 'work', description: 'Bucket containing the working-state slot; defaults to work.' },
    scope: { type: 'string', default: '', description: 'Scope containing the working-state slot; blank uses the token default.' }
  },
  get_project_context: {
    project_id: { type: 'string', description: 'Exact authorized project ID; project names are not accepted.' },
    bucket: { type: 'string', default: '%', description: 'Accessible bucket filter; % includes all accessible buckets.' },
    team_id: { type: 'string', default: '', description: 'Optional exact authorized team focus; other team rows are excluded.' },
    max_items: { type: 'integer', default: 100, description: 'Whole-pack item budget from 1 to 1000.' },
    max_tokens: { type: 'integer', default: 8000, description: 'Whole-pack approximate token budget from 1 to 50000.' },
    include_durable_context: { type: 'boolean', default: true, description: 'Include semantic durable recall; false omits that section.' },
    durable_query: { type: 'string', default: '', description: 'Query only for durable recall; ignored when include_durable_context is false.' },
    recent_hours: { type: 'integer', default: 168, description: 'Timeline lookback from 1 to 8760 hours; other sections are unaffected.' },
    output_json: { type: 'boolean', default: false, description: 'True returns the full structured pack; false returns a text summary.' },
    agent_id: { type: 'string', default: '', description: 'Optional client-supplied agent label for memory attribution.' },
    agent_instance_id: { type: 'string', default: '', description: 'Optional stable, non-secret agent instance ID for per-client attribution.' }
  },
  get_project_summary: {
    project_id: { type: 'string', description: 'Exact authorized project ID; project names are not accepted.' },
    focus: { type: 'string', description: 'Optional aspect or question to emphasize in the project summary.' }
  },
  project: {
    action: { type: 'string', description: 'Project action to perform (e.g., list, get, create, update, archive, manage entities).' },
    entity: { type: 'string', description: 'Optional project sub-entity type (decision, resource_link, conversation_link).' },
    project_id: { type: 'string', description: 'Exact authorized project ID.' },
    name: { type: 'string', description: 'Project display name.' },
    description: { type: 'string', description: 'Project summary or description.' },
    title: { type: 'string', description: 'Entity or decision title.' },
    content: { type: 'string', description: 'Body content for a project note or entity.' },
    context: { type: 'string', description: 'Background context for a project decision.' },
    new_context: { type: 'string', description: 'Updated context when revising a project decision.' },
    decision: { type: 'string', description: 'Decision statement recorded for the project.' },
    decision_ref: { type: 'string', description: 'Exact project decision reference ID.' },
    rationale: { type: 'string', description: 'Reasoning behind the recorded decision.' },
    resolution: { type: 'string', description: 'Resolution status or outcome for a decision.' },
    options: { type: 'array', description: 'Evaluated options considered for a project decision.' },
    memory_ref: { type: 'string', description: 'Linked XMemo memory reference ID.' },
    review_due_at: { type: 'string', description: 'Optional ISO 8601 timestamp when a decision should be reviewed.' },
    resource_link_ref: { type: 'string', description: 'Exact project resource link reference ID.' },
    resource_type: { type: 'string', description: 'Classification of a linked external resource.' },
    conversation_link_ref: { type: 'string', description: 'Exact project conversation link reference ID.' },
    uri: { type: 'string', description: 'External resource or conversation URI.' },
    provider: { type: 'string', description: 'External provider identifier for a linked resource or conversation.' },
    provider_ref: { type: 'string', description: 'Provider-specific external identifier.' },
    source_label: { type: 'string', description: 'Human-readable source label for a linked artifact.' },
    excerpt: { type: 'string', description: 'Relevant excerpt from a linked resource or conversation.' },
    occurred_at: { type: 'string', description: 'ISO 8601 timestamp when the linked event or conversation occurred.' },
    date_display: { type: 'string', description: 'Formatted display date associated with an entity.' },
    linked_entity_refs: { type: 'array', description: 'Related project entity reference IDs.' },
    access_state: { type: 'string', description: 'Project access or lifecycle state filter.' },
    default_source_mode: { type: 'string', description: 'Default source filter mode for the project workspace.' },
    default_tab: { type: 'string', description: 'Default workspace tab opened for the project.' },
    project_tags: { type: 'array', description: 'Tags assigned to the project.' },
    tags: { type: 'array', description: 'Tags assigned to the target project entity.' },
    timezone: { type: 'string', description: 'IANA timezone associated with the project.' },
    patch: { type: 'object', description: 'Partial field update payload for project or entity updates.' },
    expected_version: { type: 'integer', description: 'Expected optimistic-concurrency version for mutations.' },
    client_mutation_id: { type: 'string', description: 'Optional idempotency token for client mutations.' }
  },
  open_project_workspace: {
    initial_tab: { type: 'string', description: 'Optional initial tab to focus in the project workspace.' },
    project: { type: 'string', description: 'Optional project slug or name selector.' },
    project_id: { type: 'string', description: 'Optional exact authorized project ID.' },
    source_mode: { type: 'string', description: 'Optional source filter mode for the workspace.' }
  },
  search_knowledge: {
    query: { type: 'string', default: '', description: 'Natural-language query for ranked search over published Knowledge revisions.' },
    knowledge_base_id: { type: 'string', default: '', description: 'Optional exact Knowledge Base ID filter.' },
    knowledge_item_id: { type: 'string', default: '', description: 'Exact authorized Knowledge item ID for addressed read.' },
    knowledge_revision_id: { type: 'string', default: '', description: 'Optional exact immutable revision ID when reading knowledge_item_id.' },
    offset: { type: 'integer', default: 0, description: 'Zero-based character offset for addressed content.' },
    limit_chars: { type: 'integer', default: 4000, description: 'Addressed-read character window from 1 to 10000.' },
    max_results: { type: 'integer', default: 10, description: 'Maximum ranked search results from 1 to 50.' },
    mode: { type: 'string', default: 'hybrid', description: 'Query scoring mode: hybrid, lexical, semantic, or rrf.' },
    alpha: { type: 'number', default: 0.5, description: 'Hybrid lexical weight clamped to 0.0 through 1.0.' }
  },
  save_cloud_skill: {
    name: { type: 'string', default: '', description: 'Human-readable Cloud Skill name for direct creation.' },
    instructions: { type: 'string', default: '', description: 'Root procedural markdown instructions (up to 64 KiB UTF-8).' },
    slug: { type: 'string', default: '', description: 'Optional lowercase skill slug (1-64 alphanumeric or hyphen characters).' },
    description: { type: 'string', default: '', description: 'Optional discovery summary returned by Level 0 query search.' },
    publish: { type: 'boolean', default: true, description: 'Publish intent (personal publishes directly; team creates proposed revision).' },
    components_json: { type: 'string', default: '[]', description: 'Optional JSON array string of typed sub-components.' },
    url: { type: 'string', default: '', description: 'Optional remote import source (ClawHub slug/URL, GitHub URL, or HTTPS zip/markdown).' }
  },
  recall_cloud_skill: {
    query: { type: 'string', description: 'Task query for Level 0 Cloud Skill discovery.' },
    skill_id: { type: 'string', description: 'Exact Cloud Skill ID for Level 1 root recall.' },
    slug: { type: 'string', description: 'Exact Cloud Skill slug for Level 1 root or Level 2 resource recall.' },
    revision_id: { type: 'string', description: 'Immutable revision ID required when reading a Level 2 component resource.' },
    resource: { type: 'string', description: 'Declared component logical path to read at Level 2.' }
  },
  dream_view: {
    tab: { type: 'string', default: 'overview', description: 'Dream section to inspect: overview, pending, saved, runs, goals, or all.' },
    kind: { type: 'string', description: 'Optional outcome kind filter (memory, pattern, preference, idea, principle).' },
    limit: { type: 'integer', default: 20, description: 'Maximum items per Dream section.' },
    scope: { type: 'string', default: 'personal', description: 'Target space: personal or project:<project_key>.' },
    project_key: { type: 'string', description: 'Optional project key to inspect that project Dream space.' }
  },
  dream_action: {
    action: { type: 'string', description: 'Explicitly requested Dream action: accept, reject, defer, accept_idea, confirm_principle, mute, unmute, exclude_scope, or include_scope.' },
    item_id: { type: 'string', description: 'Dream card ID from dream_view, or scope label for exclude_scope/include_scope.' },
    scope: { type: 'string', default: 'personal', description: 'Target space: personal or project.' },
    project_key: { type: 'string', description: 'Optional project key for project-space Dream items.' },
    payload: { type: 'object', description: 'Optional structured action data (destination, revision, reasons, or project_key).' },
    client_mutation_id: { type: 'string', description: 'Optional idempotency key recorded in the SHA-256 action receipt.' }
  }
};

const STATIC_TOOL_REQUIRED = {
  remember: ['content', 'path'],
  recall: ['query'],
  search_memory: ['query'],
  read_memory: ['memory_id'],
  recall_context: ['query'],
  update_memory: ['memory_id'],
  explain_memory: ['memory_id'],
  restore_memory: ['memory_id'],
  memory_relationships: ['memory_id'],
  link_memories: ['from_memory_id', 'to_memory_id'],
  update_memory_relationship: ['memory_id', 'relationship_id', 'edge_kind', 'expected_version'],
  remove_memory_relationship: ['memory_id', 'relationship_id', 'expected_version'],
  add_expense: ['item', 'amount'],
  ledger: ['action'],
  create_memory_todo: ['content'],
  complete_memory_todo: ['todo_id'],
  todo: ['action'],
  list_memory_versions: ['memory_id'],
  record_event: ['content'],
  get_project_context: ['project_id'],
  get_project_summary: ['project_id'],
  project: ['action'],
  dream_action: ['action', 'item_id']
};

const READ_ONLY_STATIC_TOOLS = new Set([
  'get_mcp_identity',
  'recall',
  'search_memory',
  'read_memory',
  'recall_context',
  'memory_stats',
  'memory_overview',
  'memory_activity',
  'explain_memory',
  'memory_relationships',
  'list_ledger_transactions',
  'get_monthly_ledger_summary',
  'open_ledger',
  'list_memory_todos',
  'open_todo_board',
  'list_memory_versions',
  'get_timeline',
  'get_project_context',
  'get_project_summary',
  'open_project_workspace',
  'search_knowledge',
  'recall_cloud_skill',
  'dream_view'
]);

const MULTI_ACTION_STATIC_TOOLS = new Set([
  'project',
  'todo',
  'ledger'
]);

const STATIC_TOOL_NAMES = [
  'get_mcp_identity',
  'remember',
  'recall',
  'search_memory',
  'read_memory',
  'recall_context',
  'memory_stats',
  'memory_overview',
  'memory_activity',
  'update_memory',
  'explain_memory',
  'restore_memory',
  'memory_relationships',
  'link_memories',
  'update_memory_relationship',
  'remove_memory_relationship',
  'add_expense',
  'list_ledger_transactions',
  'get_monthly_ledger_summary',
  'ledger',
  'open_ledger',
  'forget',
  'create_memory_todo',
  'list_memory_todos',
  'complete_memory_todo',
  'todo',
  'open_todo_board',
  'list_memory_versions',
  'get_timeline',
  'record_event',
  'update_state',
  'get_project_context',
  'get_project_summary',
  'project',
  'open_project_workspace',
  'search_knowledge',
  'save_cloud_skill',
  'recall_cloud_skill',
  'dream_view',
  'dream_action'
];

export const STATIC_TOOLS = STATIC_TOOL_NAMES.map((name) => ({
  name,
  description: STATIC_TOOL_DESCRIPTIONS[name],
  inputSchema: {
    type: 'object',
    properties: STATIC_TOOL_SCHEMAS[name] || {},
    required: STATIC_TOOL_REQUIRED[name] || []
  },
  outputSchema: {
    type: 'object',
    properties: {
      result: { type: 'string', description: 'Human-readable text or JSON requested by output_json.' }
    },
    required: ['result']
  },
  ...(READ_ONLY_STATIC_TOOLS.has(name) || name === 'update_state' || name === 'add_expense'
    ? {
        annotations: {
          readOnlyHint: READ_ONLY_STATIC_TOOLS.has(name),
          destructiveHint: false,
          idempotentHint: READ_ONLY_STATIC_TOOLS.has(name),
          openWorldHint: false
        }
      }
    : MULTI_ACTION_STATIC_TOOLS.has(name)
      ? {
          annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: false
          }
        }
      : {})
}));

const SERVER_INFO = {
  name: 'xmemo',
  version: CLI_VERSION
};

export const STATIC_PROMPTS = [
  {
    name: 'remember',
    description: 'Save a memory to XMemo for future recall across sessions.',
    arguments: [
      { name: 'content', description: 'The text to remember.', required: true },
      { name: 'path', description: 'Category path, e.g. preferences, projects/myapp.', required: false }
    ]
  },
  {
    name: 'recall',
    description: 'Recall relevant memories from XMemo before answering a question.',
    arguments: [
      { name: 'query', description: 'What to search for in memory.', required: true }
    ]
  },
  {
    name: 'project-context',
    description: 'Build a context pack from XMemo for the current project or task.',
    arguments: [
      { name: 'query', description: 'Describe the project or task context needed.', required: true }
    ]
  }
];

const GETTING_STARTED_RESOURCE = `# XMemo MCP quick start

XMemo gives AI agents durable, user-owned memory across clients and sessions.

1. Install the CLI: \`npm install -g @xmemo/client\`
2. Sign in: \`xmemo login\`
3. Check the connection: \`xmemo doctor\`
4. Configure a client: \`xmemo setup <client>\`

For stdio MCP clients, run \`xmemo-mcp\` or \`xmemo mcp serve\`.
For Streamable HTTP clients, connect to \`https://xmemo.dev/mcp\`.

Documentation: https://xmemo.dev/product/mcp
`;

const SECURITY_RESOURCE = `# XMemo security and privacy

- Credentials are read from the user-scoped XMemo credential store or the
  \`XMEMO_KEY\` environment variable.
- Generated project configuration never embeds token values.
- Discovery, tools, prompts, and these documentation resources are available
  without a token; tool execution requires authentication.
- Never paste XMemo credentials into prompts, source files, logs, or public
  issue reports.
- Destructive operations such as \`forget\` require an explicit user request.
`;

export const STATIC_RESOURCES = [
  {
    uri: 'xmemo://docs/getting-started',
    name: 'XMemo MCP quick start',
    description: 'Installation, authentication, and connection guidance for XMemo MCP.',
    mimeType: 'text/markdown'
  },
  {
    uri: 'xmemo://docs/security',
    name: 'XMemo security and privacy',
    description: 'Credential handling, privacy boundaries, and destructive-action guidance.',
    mimeType: 'text/markdown'
  }
];

const STATIC_RESOURCE_CONTENT = new Map([
  ['xmemo://docs/getting-started', GETTING_STARTED_RESOURCE],
  ['xmemo://docs/security', SECURITY_RESOURCE]
]);

function handlePromptsGet(id, params, ctx) {
  const name = params?.name;
  const prompt = STATIC_PROMPTS.find(p => p.name === name);
  if (!prompt) {
    return makeError(id, -32602, `Prompt not found: ${name}`);
  }
  const args = params?.arguments || {};
  const messages = [];
  if (name === 'remember') {
    messages.push({
      role: 'user',
      content: { type: 'text', text: `Remember this: ${args.content || '(no content provided)'}${args.path ? ` [path: ${args.path}]` : ''}` }
    });
  } else if (name === 'recall') {
    messages.push({
      role: 'user',
      content: { type: 'text', text: `Recall memories related to: ${args.query || '(no query provided)'}` }
    });
  } else if (name === 'project-context') {
    messages.push({
      role: 'user',
      content: { type: 'text', text: `Build XMemo context for: ${args.query || '(no query provided)'}` }
    });
  }
  return makeResult(id, { description: prompt.description, messages });
}

function handleResourcesRead(id, params) {
  const uri = params?.uri;
  const resource = STATIC_RESOURCES.find((item) => item.uri === uri);
  const text = STATIC_RESOURCE_CONTENT.get(uri);
  if (!resource || text === undefined) {
    return makeError(id, -32002, `Resource not found: ${uri || '(missing uri)'}`);
  }
  return makeResult(id, {
    contents: [
      {
        uri: resource.uri,
        mimeType: resource.mimeType,
        text
      }
    ]
  });
}

const SERVER_CAPABILITIES = {
  tools: {},
  prompts: {},
  resources: {}
};

const MAX_STDIO_LINE_BYTES = 4 * 1024 * 1024;
const REMOTE_RETRY_COOLDOWN_MS = 2_000;

// ---------------------------------------------------------------------------
// Stdio transport
// ---------------------------------------------------------------------------

function requestMapKey(id) {
  return `${typeof id}:${String(id)}`;
}

/**
 * Start the stdio MCP server. Reads newline-delimited JSON-RPC from stdin,
 * writes responses to stdout.
 */
export async function startStdioServer(env = process.env, options = {}) {
  const inputStream = options.stdin ?? process.stdin;
  const outputStream = options.stdout ?? process.stdout;
  const fetchImpl = options.fetch ?? fetch;

  const rawBaseUrl = (env.XMEMO_BASE_URL || env.XMEMO_URL || env.MEMORY_OS_BASE_URL || env.MEMORY_OS_URL || DEFAULT_SERVICE_URL).replace(/\/$/, '');
  let baseUrl = DEFAULT_SERVICE_URL;
  let baseUrlError = null;
  try {
    baseUrl = assertServiceOrigin(rawBaseUrl);
  } catch (error) {
    baseUrlError = error;
  }
  const mcpUrl = endpointUrl(baseUrl, '/mcp');

  const ctx = {
    env,
    baseUrl,
    baseUrlError,
    mcpUrl,
    fetchImpl,
    token: '',
    tokenSource: 'credential-file',
    credential: null,
    credentialMtimeMs: -1,
    credentialError: null,
    originError: baseUrlError,
    sessionId: null,
    probed: false,
    probeInitializeResult: null,
    remoteCooldownUntil: 0,
    inFlightRequests: new Map(),
    cancelledRequests: new Set()
  };

  await refreshContextAuth(ctx);

  const writeResponse = (obj) => {
    outputStream.write(`${JSON.stringify(obj)}\n`);
  };

  let requestQueue = Promise.resolve();

  const dispatchParsedLine = (trimmed) => {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeResponse(makeError(null, -32700, 'Parse error'));
      return;
    }

    // Handle notifications/cancelled out-of-band so it can abort an active request in the queue
    if (parsed && !Array.isArray(parsed) && parsed.jsonrpc === '2.0' && !('id' in parsed) && parsed.method === 'notifications/cancelled') {
      const reqId = parsed.params?.requestId;
      if (reqId !== undefined && reqId !== null && (typeof reqId === 'string' || typeof reqId === 'number')) {
        const key = requestMapKey(reqId);
        ctx.cancelledRequests.add(key);
        const activeController = ctx.inFlightRequests.get(key);
        if (activeController) {
          activeController.abort();
        }
      }
      if (canAttemptRemote(ctx)) {
        forwardToRemote(parsed, ctx).catch(() => {});
      }
      return;
    }

    requestQueue = requestQueue.then(async () => {
      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          writeResponse(makeError(null, -32600, 'Invalid Request'));
          return;
        }
        try {
          const results = await Promise.all(parsed.map((item) => processSingleMessage(item, ctx)));
          const responses = results.filter((r) => r !== null && r !== undefined);
          if (responses.length > 0) {
            writeResponse(responses);
          }
        } catch (err) {
          writeResponse(makeError(null, -32603, `Internal error: ${safeErrorMessage(err, ctx)}`));
        }
        return;
      }

      try {
        const response = await processSingleMessage(parsed, ctx);
        if (response !== null && response !== undefined) {
          writeResponse(response);
        }
      } catch (err) {
        const isNotification = parsed && typeof parsed === 'object' && !Object.prototype.hasOwnProperty.call(parsed, 'id');
        if (!isNotification) {
          writeResponse(makeError(parsed?.id ?? null, -32603, `Internal error: ${safeErrorMessage(err, ctx)}`));
        }
      }
    });
  };

  await readBoundedJsonLines(inputStream, MAX_STDIO_LINE_BYTES, dispatchParsedLine, () => {
    writeResponse(makeError(null, -32600, `Request exceeds maximum line length (${MAX_STDIO_LINE_BYTES} bytes)`));
  });

  await requestQueue;
}

async function readBoundedJsonLines(stream, maxLineBytes, onLine, onOversize) {
  let buffer = Buffer.alloc(0);
  let discardingOversize = false;

  for await (const chunk of stream) {
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    let offset = 0;

    while (offset < incoming.length) {
      const nlIdx = incoming.indexOf(0x0a, offset);
      if (nlIdx === -1) {
        const tail = incoming.subarray(offset);
        if (discardingOversize) {
          offset = incoming.length;
        } else if (buffer.length + tail.length > maxLineBytes) {
          buffer = Buffer.alloc(0);
          discardingOversize = true;
          onOversize();
          offset = incoming.length;
        } else {
          buffer = buffer.length === 0 ? Buffer.from(tail) : Buffer.concat([buffer, tail]);
          offset = incoming.length;
        }
      } else {
        const segment = incoming.subarray(offset, nlIdx);
        offset = nlIdx + 1;
        if (discardingOversize) {
          discardingOversize = false;
          buffer = Buffer.alloc(0);
          continue;
        }
        if (buffer.length + segment.length > maxLineBytes) {
          buffer = Buffer.alloc(0);
          onOversize();
          continue;
        }
        const fullLineBuf = buffer.length === 0 ? segment : Buffer.concat([buffer, segment]);
        buffer = Buffer.alloc(0);
        const trimmed = fullLineBuf.toString('utf8').trim();
        if (trimmed) {
          onLine(trimmed);
        }
      }
    }
  }

  if (!discardingOversize && buffer.length > 0) {
    const trimmed = buffer.toString('utf8').trim();
    if (trimmed) {
      onLine(trimmed);
    }
  }
}

async function refreshContextAuth(ctx) {
  if (ctx.baseUrlError) {
    ctx.originError = ctx.baseUrlError;
    return;
  }
  const envToken = normalizeToken(ctx.env[TOKEN_ENV_VAR] || ctx.env.MEMORY_OS_API_KEY || ctx.env.MEMORY_OS_MCP_TOKEN);
  const prevToken = ctx.token;
  if (envToken) {
    ctx.token = envToken;
    ctx.tokenSource = 'environment';
    ctx.credential = null;
  } else {
    const credFile = credentialsPath(ctx.env);
    let mtimeMs = 0;
    try {
      const st = await fs.stat(credFile);
      mtimeMs = st.mtimeMs;
    } catch {
      mtimeMs = 0;
    }
    if (mtimeMs !== ctx.credentialMtimeMs) {
      ctx.credentialError = null;
      try {
        ctx.credential = await readStoredCredential(ctx.env);
      } catch {
        // A corrupt credential file means "no usable credential": keep serving
        // static discovery. The parser message can quote file content (which
        // may include token bytes), so only the path is reported.
        ctx.credential = null;
        ctx.credentialError = new Error(`Stored credential file is unreadable or not valid JSON: ${credFile}. Run \`xmemo login\` to replace it.`);
      }
      ctx.token = normalizeToken(ctx.credential?.token);
      ctx.tokenSource = 'credential-file';
      ctx.credentialMtimeMs = mtimeMs;
      ctx.remoteCooldownUntil = 0;
    }
  }
  if (ctx.token !== prevToken) {
    ctx.probed = false;
    ctx.probeInitializeResult = null;
    ctx.sessionId = null;
  }

  ctx.originError = null;
  if (ctx.token && /[^\x21-\x7e]/.test(ctx.token)) {
    // Never hand such a token to fetch(): its header-validation error quotes
    // the full Authorization value.
    ctx.originError = new Error(`The configured XMemo token contains whitespace, control, or non-ASCII characters and cannot be sent. Check ${TOKEN_ENV_VAR} or run \`xmemo login\`.`);
    return;
  }
  if (ctx.token) {
    const hasBoundOrigin = Boolean(ctx.credential?.metadata?.baseUrl || ctx.credential?.metadata?.origin);
    const isLoopbackTarget = isLoopbackHostname(new URL(ctx.baseUrl).hostname);
    const isSpecialCredential = isSurrogateToken(ctx.token) || looksLikeOpenClawSentinel(ctx.token);
    const allowSandboxedLoopbackFixture = !isSpecialCredential
      && !hasBoundOrigin
      && ctx.tokenSource === 'credential-file'
      && isLoopbackTarget
      && (ctx.env.XMEMO_ALLOW_LEGACY_CREDENTIAL === '1' || Boolean(ctx.env.XMEMO_CONFIG_HOME));
    if (!allowSandboxedLoopbackFixture) {
      try {
        assertCredentialOrigin({
          baseUrl: ctx.baseUrl,
          token: ctx.token,
          tokenSource: ctx.tokenSource,
          credential: ctx.credential,
          env: ctx.env,
          allowLegacyCredential: ctx.env.XMEMO_ALLOW_LEGACY_CREDENTIAL === '1'
        });
      } catch (error) {
        ctx.originError = error;
      }
    }
  }
}

function normalizeToken(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// Error text is written to the MCP client; it must never carry the credential.
function safeErrorMessage(error, ctx) {
  let message = String(error?.message ?? error ?? 'unknown error');
  if (ctx?.token) message = message.split(ctx.token).join('[REDACTED]');
  return sanitizeSensitiveValue(message).replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 400);
}

function canAttemptRemote(ctx) {
  return Boolean(ctx.token && !ctx.originError && Date.now() >= ctx.remoteCooldownUntil);
}

async function processSingleMessage(request, ctx) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    return makeError(null, -32600, 'Invalid Request');
  }
  await refreshContextAuth(ctx);
  const response = await handleRequest(request, ctx);
  if (response && response._sessionId) {
    ctx.sessionId = response._sessionId;
    delete response._sessionId;
  }
  if (response && response._sessionExpired) {
    delete response._sessionExpired;
  }
  return response;
}

// ---------------------------------------------------------------------------
// Request handling
// ---------------------------------------------------------------------------

async function handleRequest(request, ctx) {
  const { jsonrpc, method, id, params } = request;
  const hasIdProp = Object.prototype.hasOwnProperty.call(request, 'id') && id !== undefined;
  const validResponseId = typeof id === 'string' || typeof id === 'number' ? id : null;

  if (jsonrpc !== '2.0' || typeof method !== 'string' || !method) {
    return makeError(validResponseId, -32600, 'Invalid Request');
  }

  // Notifications (no id property) — no response needed
  if (!hasIdProp) {
    if (method === 'notifications/cancelled' && params?.requestId !== undefined && params?.requestId !== null) {
      const key = requestMapKey(params.requestId);
      ctx.cancelledRequests.add(key);
      const activeController = ctx.inFlightRequests.get(key);
      if (activeController) {
        activeController.abort();
      }
    }
    if (canAttemptRemote(ctx)) {
      forwardToRemote(request, ctx).catch(() => {});
    }
    return null;
  }

  if (id === null || (typeof id !== 'string' && typeof id !== 'number')) {
    return makeError(null, -32600, 'Invalid Request: invalid id');
  }

  switch (method) {
    case 'initialize':
      return handleInitialize(id, params, ctx);
    case 'tools/list':
      return handleToolsList(id, params, ctx);
    case 'tools/call':
      return handleToolsCall(id, params, ctx);
    case 'prompts/list':
      return makeResult(id, { prompts: STATIC_PROMPTS });
    case 'prompts/get':
      return handlePromptsGet(id, params, ctx);
    case 'resources/list':
      return makeResult(id, { resources: STATIC_RESOURCES });
    case 'resources/read':
      return handleResourcesRead(id, params);
    case 'ping':
      return makeResult(id, {});
    default:
      await ensureRemoteProbed(ctx);
      if (canAttemptRemote(ctx)) {
        return await forwardToRemote(request, ctx);
      }
      return makeError(id, -32601, `Method not found: ${method}`);
  }
}

function buildStdioAttributionHeaders(env = {}) {
  const out = {};
  const pairs = [
    [AGENT_ID_ENV_VAR, AGENT_ID_HEADER],
    [AGENT_INSTANCE_ENV_VAR, AGENT_INSTANCE_HEADER],
    [DEVICE_ID_ENV_VAR, DEVICE_ID_HEADER],
    [DEVICE_LABEL_ENV_VAR, DEVICE_LABEL_HEADER]
  ];
  for (const [envKey, headerName] of pairs) {
    const cleaned = sanitizeHeaderValue(env?.[envKey]);
    if (cleaned) out[headerName] = cleaned;
  }
  return out;
}

async function ensureRemoteProbed(ctx) {
  if (ctx.probed || !canAttemptRemote(ctx)) return;
  ctx.probed = true;
  try {
    const response = await ctx.fetchImpl(ctx.mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${ctx.token}`,
        'user-agent': `XMemo-MCP-Stdio/${CLI_VERSION}`,
        ...buildStdioAttributionHeaders(ctx.env)
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: '__probe__',
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'xmemo-mcp-stdio', version: CLI_VERSION }
        }
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) {
      if (response.status === 401) {
        ctx.credentialMtimeMs = -1;
        ctx.remoteCooldownUntil = Date.now() + REMOTE_RETRY_COOLDOWN_MS;
      } else if (response.status >= 500) {
        ctx.remoteCooldownUntil = Date.now() + REMOTE_RETRY_COOLDOWN_MS;
      }
      return;
    }
    ctx.sessionId = response.headers.get('mcp-session-id') || null;
    try {
      const parsed = await parseRemoteJsonRpcResponse(response, '__probe__');
      if (parsed && parsed.result && !parsed.error) {
        ctx.probeInitializeResult = parsed.result;
      }
    } catch {}
  } catch {
    ctx.remoteCooldownUntil = Date.now() + REMOTE_RETRY_COOLDOWN_MS;
  }
}

async function handleInitialize(id, params, ctx) {
  let remoteResult = null;
  let remoteSessionId = null;

  if (canAttemptRemote(ctx)) {
    const initParams = {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'xmemo-mcp-stdio', version: CLI_VERSION },
      ...(params && typeof params === 'object' ? params : {})
    };
    const remoteResponse = await forwardToRemote(
      { jsonrpc: '2.0', id, method: 'initialize', params: initParams },
      ctx,
      { timeoutMs: 8000 }
    );
    if (remoteResponse && remoteResponse.result && !remoteResponse.error) {
      ctx.probed = true;
      remoteResult = remoteResponse.result;
      remoteSessionId = remoteResponse._sessionId || null;
    } else if (canAttemptRemote(ctx)) {
      ctx.probed = false;
      await ensureRemoteProbed(ctx);
      if (ctx.probeInitializeResult) {
        remoteResult = ctx.probeInitializeResult;
        remoteSessionId = ctx.sessionId || null;
      }
    }
  }

  const response = makeResult(id, buildInitializeResult(remoteResult));
  if (remoteSessionId) {
    response._sessionId = remoteSessionId;
  }
  return response;
}

function buildInitializeResult(remoteResult) {
  const mergedCapabilities = { ...SERVER_CAPABILITIES };
  if (remoteResult && typeof remoteResult.capabilities === 'object' && remoteResult.capabilities !== null) {
    for (const [key, value] of Object.entries(remoteResult.capabilities)) {
      if (value !== undefined && value !== null) {
        mergedCapabilities[key] = value;
      }
    }
  }

  const result = {
    protocolVersion:
      typeof remoteResult?.protocolVersion === 'string' && remoteResult.protocolVersion.trim()
        ? remoteResult.protocolVersion
        : '2024-11-05',
    capabilities: mergedCapabilities,
    serverInfo: SERVER_INFO
  };

  if (typeof remoteResult?.instructions === 'string' && remoteResult.instructions.trim().length > 0) {
    result.instructions = remoteResult.instructions;
  }

  return result;
}

async function handleToolsList(id, params, ctx) {
  await ensureRemoteProbed(ctx);
  if (canAttemptRemote(ctx)) {
    try {
      const remoteResponse = await forwardToRemote(
        { jsonrpc: '2.0', id, method: 'tools/list', params: params || {} },
        ctx,
        { timeoutMs: 8000 }
      );
      if (remoteResponse && remoteResponse.result && !remoteResponse.error) {
        return remoteResponse;
      }
    } catch {
      // Fall through to static discovery
    }
  }
  return makeResult(id, { tools: STATIC_TOOLS });
}

async function handleToolsCall(id, params, ctx) {
  if (ctx.baseUrlError) {
    return makeError(id, -32002, ctx.baseUrlError.message);
  }
  if (!ctx.token) {
    if (ctx.credentialError) {
      return makeError(id, -32002, ctx.credentialError.message);
    }
    return makeError(id, -32002,
      `Authentication required. Set the ${TOKEN_ENV_VAR} environment variable or run: xmemo login`
    );
  }
  if (ctx.originError) {
    return makeError(id, -32002, ctx.originError.message);
  }
  // A session is only established by initialize/tools/list. Establish it here
  // too, so a credential that appears mid-session or an expired remote session
  // does not leave every later call session-less.
  await ensureRemoteProbed(ctx);
  const request = { jsonrpc: '2.0', id, method: 'tools/call', params };
  const response = await forwardToRemote(request, ctx);
  if (response?._sessionExpired) {
    delete response._sessionExpired;
    // HTTP 404 for an unknown session means the call was not processed, so it
    // is safe to replay it once on a fresh session.
    await ensureRemoteProbed(ctx);
    if (ctx.sessionId) {
      const retried = await forwardToRemote(request, ctx);
      if (retried) delete retried._sessionExpired;
      return retried;
    }
  }
  return response;
}

// ---------------------------------------------------------------------------
// Remote communication
// ---------------------------------------------------------------------------

export function parseSseJsonRpcMessage(sseText, requestId) {
  const normalized = String(sseText ?? '').replace(/\r\n|\r/g, '\n');
  const rawEvents = normalized.split(/\n\n+/);
  const parsedMessages = [];

  for (const eventBlock of rawEvents) {
    const lines = eventBlock.split('\n');
    const dataParts = [];
    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('data:')) {
        const value = line.slice(5);
        dataParts.push(value.startsWith(' ') ? value.slice(1) : value);
      }
    }
    if (dataParts.length === 0) continue;
    const payloadStr = dataParts.join('\n').trim();
    if (!payloadStr) continue;
    try {
      const msg = JSON.parse(payloadStr);
      if (msg && typeof msg === 'object') {
        parsedMessages.push(msg);
      }
    } catch {
      // Ignore non-JSON SSE chunks
    }
  }

  if (parsedMessages.length === 0) {
    return makeError(requestId, -32603, 'Empty SSE response');
  }
  const responseMessages = parsedMessages.filter((m) => 'result' in m || 'error' in m);
  if (responseMessages.length === 0) {
    return makeError(requestId, -32603, 'No JSON-RPC response in SSE stream');
  }
  const strictMatch = responseMessages.find((m) => m.id === requestId);
  if (strictMatch) return strictMatch;
  const looseMatch = responseMessages.find((m) => m.id !== undefined && String(m.id) === String(requestId));
  return looseMatch ?? responseMessages[responseMessages.length - 1];
}

async function parseRemoteJsonRpcResponse(response, requestId) {
  if (response.status === 202 || response.status === 204) return null;
  const contentType = response.headers.get('content-type') || '';
  const text = await response.text();
  if (!text.trim()) return null;
  if (contentType.includes('text/event-stream')) {
    return parseSseJsonRpcMessage(text, requestId);
  }
  return JSON.parse(text);
}

async function forwardToRemote(request, ctx, { timeoutMs = 30000 } = {}) {
  const hasRequestId = request.id !== undefined && request.id !== null;
  const requestKey = hasRequestId ? requestMapKey(request.id) : null;
  if (requestKey && ctx.cancelledRequests.has(requestKey)) {
    ctx.cancelledRequests.delete(requestKey);
    return makeError(request.id, -32800, 'Request cancelled');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (timer.unref) timer.unref();
  if (requestKey !== null) {
    ctx.inFlightRequests.set(requestKey, controller);
  }

  try {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${ctx.token}`,
      'user-agent': `XMemo-MCP-Stdio/${CLI_VERSION}`,
      ...buildStdioAttributionHeaders(ctx.env)
    };
    if (ctx.sessionId && request.method !== 'initialize') {
      headers['mcp-session-id'] = ctx.sessionId;
    }

    const response = await ctx.fetchImpl(ctx.mcpUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(request),
      redirect: 'error',
      signal: controller.signal
    });

    if (!response.ok) {
      if (response.status === 401) {
        ctx.credentialMtimeMs = -1;
        ctx.sessionId = null;
        ctx.probeInitializeResult = null;
        ctx.remoteCooldownUntil = Date.now() + REMOTE_RETRY_COOLDOWN_MS;
        return makeError(request.id, -32002,
          'Authentication failed (HTTP 401). Verify your token: xmemo account status --verify'
        );
      }
      let sessionExpired = false;
      if (response.status === 404 && ctx.sessionId && request.method !== 'initialize') {
        // MCP Streamable HTTP session expired; clear sessionId so next call re-establishes
        ctx.sessionId = null;
        ctx.probed = false;
        sessionExpired = true;
      }
      if (response.status >= 500) {
        ctx.remoteCooldownUntil = Date.now() + REMOTE_RETRY_COOLDOWN_MS;
      }
      const httpError = makeError(request.id, -32603, `Remote server returned HTTP ${response.status}`);
      if (sessionExpired) httpError._sessionExpired = true;
      return httpError;
    }

    ctx.remoteCooldownUntil = 0;
    const newSessionId = response.headers.get('mcp-session-id');
    const result = await parseRemoteJsonRpcResponse(response, request.id);
    if (newSessionId && result && typeof result === 'object') {
      result._sessionId = newSessionId;
    }
    if ((result === null || result === undefined) && hasRequestId) {
      // Every request with an id must be answered, or the client waits forever.
      return makeError(request.id, -32603, `Remote server returned an empty response (HTTP ${response.status})`);
    }
    return result;
  } catch (error) {
    if (controller.signal.aborted && requestKey !== null && ctx.cancelledRequests.has(requestKey)) {
      ctx.cancelledRequests.delete(requestKey);
      return makeError(request.id, -32800, 'Request cancelled');
    }
    ctx.remoteCooldownUntil = Date.now() + REMOTE_RETRY_COOLDOWN_MS;
    return makeError(request.id, -32603, `Remote request failed: ${safeErrorMessage(error, ctx)}`);
  } finally {
    clearTimeout(timer);
    if (requestKey !== null) {
      ctx.inFlightRequests.delete(requestKey);
      ctx.cancelledRequests.delete(requestKey);
    }
  }
}

// ---------------------------------------------------------------------------
// JSON-RPC helpers
// ---------------------------------------------------------------------------

function makeResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function makeError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}
