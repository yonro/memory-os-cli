export const REST_COMMANDS = new Set([
  'read', 'relationships', 'restore', 'update', 'forget',
  'ledger-list', 'ledger-summary',
  'overview', 'activity', 'stats', 'dream-list', 'dream-feed', 'dream-digest',
  'remember', 'recall', 'search', 'knowledge-search', 'search-knowledge',
  'save-state', 'restore-state', 'state-save', 'state-restore',
  'restart-snapshot', 'restart-restore', 'recall-context',
  'todo-add', 'todo-list', 'todo-done', 'expense-add', 'expense-delete', 'ledger-delete', 'doctor',
  'version', 'upgrade',
  'cloud-skill-list', 'cloud-skill-show', 'cloud-skill-render', 'cloud-skill',
]);

export const COMMAND_FLAGS = {
  upgrade: new Set(),
  version: new Set(['check']),
  login: new Set(),
  register: new Set(['reason']),
  logout: new Set(),
  profile: new Set(['status', 'if-unset', 'if_unset']),
  doctor: new Set(),
  'cloud-skill-list': new Set(['team', 'team-id', 'team_id']),
  'cloud-skill-show': new Set(['id', 'slug', 'team', 'team-id', 'team_id']),
  'cloud-skill-render': new Set(['id', 'slug', 'team', 'team-id', 'team_id', 'revision', 'format']),
  'cloud-skill': new Set(['id', 'slug', 'team', 'team-id', 'team_id', 'revision', 'format']),
  read: new Set(['id', 'offset', 'limit', 'bucket', 'scope']),
  relationships: new Set(['id', 'limit', 'cursor']),
  restore: new Set(['id', 'reason', 'confirm']),
  update: new Set(['id', 'content', 'path', 'metadata', 'bucket', 'scope', 'memory-type', 'memory_type', 'semantic-key', 'semantic_key', 'expires-at', 'expires_at', 'expected-version', 'expected_version']),
  forget: new Set(['id', 'reason', 'confirm']),
  'ledger-list': new Set(['limit', 'offset', 'currency', 'from', 'to', 'category', 'min-amount', 'max-amount', 'type', 'month']),
  'ledger-summary': new Set(['months', 'currency', 'type']),
  overview: new Set(),
  activity: new Set(['limit']),
  'dream-list': new Set(['limit', 'cursor', 'status', 'trigger-kind', 'trigger_kind', 'team', 'team-id', 'team_id']),
  'dream-feed': new Set(['limit', 'cursor', 'kind', 'run-id', 'run_id', 'team', 'team-id', 'team_id']),
  'dream-digest': new Set(['id', 'latest', 'team', 'team-id', 'team_id']),
  'knowledge-search': new Set(['query', 'base', 'knowledge-base-id', 'knowledge_base_id', 'limit', 'cursor', 'mode', 'alpha', 'k', 'team', 'team-id', 'team_id', 'scope']),
  'search-knowledge': new Set(['query', 'base', 'knowledge-base-id', 'knowledge_base_id', 'limit', 'cursor', 'mode', 'alpha', 'k', 'team', 'team-id', 'team_id', 'scope']),
  stats: new Set(['scope', 'path', 'bucket', 'memory-type', 'memory_type', 'status', 'source', 'since', 'until', 'group-by', 'group_by', 'top-n', 'top_n', 'team-id', 'team_id']),
  remember: new Set(['content', 'file', 'path', 'metadata', 'logic_path', 'bucket', 'scope', 'team_id', 'memory-type', 'memory_type', 'semantic-key', 'semantic_key', 'expires-at', 'expires_at', 'dedupe', 'create-project', 'create_project']),
  recall: new Set(['query', 'limit', 'threshold', 'path', 'bucket', 'scope', 'team_id', 'memory_type', 'explain', 'prefer_working', 'since', 'until', 'time_order', 'owner_timezone', 'reference_time', 'temporal_axis_mode', 'query_mode', 'expand-documents', 'expand_documents']),
  search: new Set(['query', 'limit', 'threshold', 'path', 'bucket', 'scope', 'team_id', 'memory_type', 'explain', 'prefer_working', 'since', 'until', 'time_order', 'owner_timezone', 'reference_time', 'temporal_axis_mode', 'query_mode', 'expand-documents', 'expand_documents']),
  'save-state': new Set(['key', 'state_key', 'content', 'current_task', 'next_action', 'blocked_reason', 'ttl_seconds', 'bucket', 'scope']),
  'state-save': new Set(['key', 'state_key', 'content', 'current_task', 'next_action', 'blocked_reason', 'ttl_seconds', 'bucket', 'scope']),
  'restore-state': new Set(['key', 'state_key', 'bucket', 'scope']),
  'state-restore': new Set(['key', 'state_key', 'bucket', 'scope']),
  'restart-snapshot': new Set(['session_id', 'state_key', 'timeline_limit', 'reminder_limit', 'decision_limit', 'metadata', 'bucket', 'scope', 'path', 'ttl_seconds']),
  'restart-restore': new Set(['snapshot_id', 'source_session_id', 'target_session_id', 'state_key', 'restore_state', 'record_restore_event', 'ttl_seconds', 'bucket', 'scope']),
  'recall-context': new Set(['query', 'path', 'bucket', 'scope', 'team_id', 'memory_type', 'status', 'threshold', 'max_items', 'max_tokens', 'limit', 'prefer_working', 'include_knowledge', 'since', 'until', 'time_order', 'owner_timezone', 'reference_time', 'hypothetical_answer', 'temporal_axis_mode', 'query_mode']),
  'todo-add': new Set(['content', 'due_at', 'bucket', 'scope', 'path']),
  'todo-list': new Set(['bucket', 'scope', 'status']),
  'todo-done': new Set(['id', 'todo_id', 'note']),
  'expense-add': new Set(['item', 'amount', 'currency', 'transaction_date', 'date', 'path', 'bucket', 'scope']),
  'expense-delete': new Set(['id', 'confirm']),
  'ledger-delete': new Set(['id', 'confirm']),
};

export const AUTH_FLAGS = {
  status: new Set(),
  add: new Set(['from-stdin']),
  'claim-status': new Set(),
  'claim-confirm': new Set(),
  'claim-deny': new Set(),
};

export const BOOL_FLAGS = new Set([
  'json', 'terminal', 'no-json', 'plain', 'verify', 'compact', 'help', 'version',
  'check', 'allow-plaintext', 'from-stdin', 'anonymous', 'revoke-environment-token',
  'expand-documents', 'expand_documents', 'if-unset', 'if_unset', 'latest',
]);

export const REQUIRED_FLAGS = {
  read: ['id'], relationships: ['id'], update: ['id'], forget: ['id'], restore: ['id'], remember: ['content|file'],
  recall: ['query'], search: ['query'], 'recall-context': ['query'],
  'knowledge-search': ['query'], 'search-knowledge': ['query'],
  'todo-add': ['content'], 'todo-done': ['id|todo_id'], 'expense-add': ['item', 'amount'], 'expense-delete': ['id'], 'ledger-delete': ['id'],
  'cloud-skill-show': ['id|slug'], 'cloud-skill-render': ['id|slug'],
};

const HYPHEN_TO_SNAKE_FLAGS = [
  ['semantic-key', 'semantic_key'],
  ['expires-at', 'expires_at'],
  ['expected-version', 'expected_version'],
  ['create-project', 'create_project'],
];

export function normalizeMemoryFlagAliases(command, flags) {
  for (const [h, u] of HYPHEN_TO_SNAKE_FLAGS) {
    if (flags[h] !== undefined) {
      flags[u] = flags[h];
      delete flags[h];
    }
  }
  if (command === 'remember' && flags['memory-type'] !== undefined) {
    flags.memory_type = String(flags['memory-type']).trim();
    delete flags['memory-type'];
  }
}
