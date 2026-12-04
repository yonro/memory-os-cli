// Generated from src/shared/refusal-codes.js by scripts/sync-skill-shared.mjs — do not edit directly.

export const CONSOLE_ACCOUNT_URL = 'https://xmemo.dev/me';

export const SCHEMA_PREREQUISITE_CODES = new Set([
  'byodb_schema_migration_required',
  'inventory_byodb_receipt_schema_missing',
]);

export const COMMERCIAL_PLAN_ENTITLEMENT_CODES = new Set([
  'usage_feature_denied',
  'usage_subject_denied',
  'inventory_subject_denied',
  'byodb_plan_required_for_write',
  'byodb_managed_service_stopped',
  ...SCHEMA_PREREQUISITE_CODES,
  'inventory_binding_owner_change_denied',
  'dream_preview_entitlement_required',
  'dream_apply_entitlement_required',
  'dream_schedule_entitlement_required',
  'dream_auto_append_entitlement_required',
  'dream_candidate_limit_exceeds_entitlement',
  'dream_schedule_interval_not_allowed',
  'dream_typed_outcomes_disabled',
  'dream_typed_team_rollout_disabled',
]);

export const COMMERCIAL_CAPACITY_CODES = new Set([
  'inventory_capacity_exceeded',
  'inventory_byodb_import_capacity_exceeded',
  'connection_limit_exceeded',
]);

export const AUTH_BOUNDARY_CODES = new Set([
  'token_audience_mismatch',
  'token_space_binding_required',
  'token_space_mismatch',
  'team_membership_inactive',
  'team_role_denied',
  'unclaimed_agent_forbidden',
  'agent_registration_disabled',
  'binding_confirmation_required',
]);

export const COMMERCIAL_QUOTA_CODES = new Set([
  'usage_capacity_exceeded',
  'dream_capacity_exhausted',
]);

export const COMMERCIAL_TRANSIENT_409_CODES = new Set([
  'inventory_authority_incomplete',
  'inventory_census_incomplete',
  'inventory_attempt_fenced',
  'inventory_reconciliation_required',
  'inventory_policy_projection_stale',
  'inventory_destination_census_required',
  'inventory_byodb_receipt_root_missing',
  'usage_idempotency_conflict',
  'usage_policy_changed',
  'usage_attempt_fenced',
  'dream_apply_capacity_unavailable',
]);

export const COMMERCIAL_TRANSIENT_RATE_CODES = new Set([
  'usage_rate_exceeded',
  'usage_concurrency_exceeded',
]);

export const KNOWN_REFUSAL_CODES = new Set([
  ...COMMERCIAL_PLAN_ENTITLEMENT_CODES,
  ...COMMERCIAL_CAPACITY_CODES,
  ...COMMERCIAL_QUOTA_CODES,
  ...COMMERCIAL_TRANSIENT_409_CODES,
  ...COMMERCIAL_TRANSIENT_RATE_CODES,
  ...AUTH_BOUNDARY_CODES,
]);

const COMMERCIAL_REFUSAL_MESSAGES = Object.freeze({
  usage_feature_denied: `Your current plan does not include this feature. Review plan entitlements at ${CONSOLE_ACCOUNT_URL}.`,
  usage_subject_denied: `This account or workspace subject cannot perform this operation. Review account status at ${CONSOLE_ACCOUNT_URL}.`,
  inventory_subject_denied: `This account or workspace subject cannot allocate inventory resources. Review account status at ${CONSOLE_ACCOUNT_URL}.`,
  byodb_plan_required_for_write: `Writes against BYODB storage require an eligible plan. Upgrade or manage BYODB settings at ${CONSOLE_ACCOUNT_URL}.`,
  byodb_managed_service_stopped: `Your managed BYODB service is stopped. Restart or manage your BYODB instance at ${CONSOLE_ACCOUNT_URL}.`,
  byodb_schema_migration_required: `Pending BYODB schema migrations are required before continuing. Apply BYODB migrations at ${CONSOLE_ACCOUNT_URL}.`,
  inventory_byodb_receipt_schema_missing: `Pending BYODB schema migrations are required before continuing. Apply BYODB migrations at ${CONSOLE_ACCOUNT_URL}.`,
  inventory_binding_owner_change_denied: `Changing the bound owner on this resource is not permitted. Review workspace bindings at ${CONSOLE_ACCOUNT_URL}.`,
  inventory_capacity_exceeded: `Agent connection or inventory capacity limit reached. Disconnect unused agent connections or upgrade your plan at ${CONSOLE_ACCOUNT_URL}.`,
  connection_limit_exceeded: `Logical agent connection limit reached. Disconnect unused agent connections or upgrade your plan at ${CONSOLE_ACCOUNT_URL}.`,
  inventory_byodb_import_capacity_exceeded: `BYODB import capacity limit reached. Free capacity or upgrade your plan at ${CONSOLE_ACCOUNT_URL}.`,
  token_audience_mismatch: 'This token is bound to a non-REST audience (such as /mcp) and cannot call REST (/v1) endpoints. Sign in via `xmemo account login` or supply a REST-authorized XMEMO_KEY.',
  token_space_binding_required: `This operation requires a workspace-bound token. Check active token bindings at ${CONSOLE_ACCOUNT_URL}.`,
  token_space_mismatch: 'This token is bound to a different workspace or team space and cannot access the requested space.',
  team_membership_inactive: `Your membership in the requested team workspace is inactive. Review team access at ${CONSOLE_ACCOUNT_URL}.`,
  team_role_denied: 'Your team role does not permit this action in the target team workspace.',
  unclaimed_agent_forbidden: 'Unclaimed temporary agents cannot perform this action. Complete claim binding via the bind URL first.',
  agent_registration_disabled: 'Temporary agent self-registration is disabled on this service. Sign in with a formal account instead.',
  binding_confirmation_required: 'Two-phase human claim binding requires agent confirmation before formal credential handoff.',
  inventory_authority_incomplete: 'Account inventory authority is still initializing. Retry shortly.',
  inventory_census_incomplete: 'Account inventory census is still in progress. Retry shortly.',
  inventory_attempt_fenced: 'Concurrent inventory update superseded this attempt. Retry shortly.',
  inventory_reconciliation_required: 'Account inventory reconciliation is in progress. Retry shortly.',
  inventory_policy_projection_stale: 'Account policy projection is refreshing. Retry shortly.',
  inventory_destination_census_required: 'Destination inventory census is still warming up. Retry shortly.',
  inventory_byodb_receipt_root_missing: 'BYODB inventory receipt root is initializing. Retry shortly.',
  usage_idempotency_conflict: 'Concurrent idempotent operation is still settling. Retry shortly.',
  usage_policy_changed: 'Account usage policy changed during evaluation. Retry shortly.',
  usage_attempt_fenced: 'Concurrent usage evaluation superseded this attempt. Retry shortly.',
  dream_apply_capacity_unavailable: 'Dream apply worker capacity is temporarily unavailable. Retry shortly.',
  usage_capacity_exceeded: `Plan usage quota exhausted. Review usage or upgrade your plan at ${CONSOLE_ACCOUNT_URL}.`,
  dream_capacity_exhausted: `Dream quota exhausted for the current billing window. Review usage or upgrade your plan at ${CONSOLE_ACCOUNT_URL}.`,
  usage_rate_exceeded: 'Request rate limit temporarily exceeded.',
  usage_concurrency_exceeded: 'Concurrent request limit temporarily exceeded.',
  dream_preview_entitlement_required: `Your current plan does not include Dream preview. Review plan entitlements at ${CONSOLE_ACCOUNT_URL}.`,
  dream_apply_entitlement_required: `Your current plan does not include Dream apply. Review plan entitlements at ${CONSOLE_ACCOUNT_URL}.`,
  dream_schedule_entitlement_required: `Your current plan does not include scheduled Dream runs. Review plan entitlements at ${CONSOLE_ACCOUNT_URL}.`,
  dream_auto_append_entitlement_required: `Your current plan does not include Dream auto-append. Review plan entitlements at ${CONSOLE_ACCOUNT_URL}.`,
  dream_candidate_limit_exceeds_entitlement: `Requested Dream candidate limit exceeds your plan entitlement. Review plan limits at ${CONSOLE_ACCOUNT_URL}.`,
  dream_schedule_interval_not_allowed: `Requested Dream schedule interval is not available on your current plan. Review plan entitlements at ${CONSOLE_ACCOUNT_URL}.`,
  dream_typed_outcomes_disabled: `Typed Dream outcomes are not enabled for this workspace. Review settings at ${CONSOLE_ACCOUNT_URL}.`,
  dream_typed_team_rollout_disabled: `Dream feed and typed outcomes are currently available in personal spaces only. Manage workspace settings at ${CONSOLE_ACCOUNT_URL}.`,
});

export function commercialRefusalDefaultMessage(code) {
  if (!code || typeof code !== 'string') return null;
  return COMMERCIAL_REFUSAL_MESSAGES[code.trim().toLowerCase()] || null;
}

export function isCommercialPlanRefusal(code, reason = null) {
  const normalized = typeof code === 'string' ? code.trim().toLowerCase() : '';
  if (COMMERCIAL_PLAN_ENTITLEMENT_CODES.has(normalized) || COMMERCIAL_CAPACITY_CODES.has(normalized) || COMMERCIAL_QUOTA_CODES.has(normalized)) {
    return true;
  }
  const normReason = typeof reason === 'string' ? reason.trim().toLowerCase() : '';
  return ['plan_required', 'feature_denied', 'entitlement_denied', 'subject_denied', 'service_stopped', 'migration_required', 'quota_exhausted', 'capacity_exceeded'].includes(normReason);
}

export function isCommercialCapacityRefusal(code, reason = null) {
  const normalized = typeof code === 'string' ? code.trim().toLowerCase() : '';
  if (COMMERCIAL_CAPACITY_CODES.has(normalized)) return true;
  return typeof reason === 'string' && reason.trim().toLowerCase() === 'capacity_exceeded';
}

export function isCommercialQuotaRefusal(code, reason = null) {
  const normalized = typeof code === 'string' ? code.trim().toLowerCase() : '';
  if (COMMERCIAL_QUOTA_CODES.has(normalized)) return true;
  return typeof reason === 'string' && reason.trim().toLowerCase() === 'quota_exhausted';
}

export function isTransientCommercialRefusal(code) {
  const normalized = typeof code === 'string' ? code.trim().toLowerCase() : '';
  return COMMERCIAL_TRANSIENT_409_CODES.has(normalized) || COMMERCIAL_TRANSIENT_RATE_CODES.has(normalized);
}
