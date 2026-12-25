// File: src/web/components/admin/audit-log-data.ts
//
// Pure data shaping for the audit log grid. Kept apart from AuditLogGrid so
// the panel (in the admin chunk) and the tests can use it without pulling in
// the lazily loaded grid library.

import type { Agent, AuditRecord, User } from '../../types.js';

/** One grid row: the record plus the display values the grid sorts, searches and exports. */
export interface AuditGridRow {
  id: string;
  created_at: string;
  actor: string;
  actor_kind: 'user' | 'agent' | 'system';
  action: string;
  target_type: string;
  target_id: string;
  ip: string;
  payload: Record<string, unknown> | null;
}

export interface AuditFilters {
  action: string;
  /** `yyyy-mm-dd` from a date input, inclusive, in the viewer's local day. */
  from: string;
  /** `yyyy-mm-dd` from a date input, inclusive, in the viewer's local day. */
  to: string;
}

export const EMPTY_AUDIT_FILTERS: AuditFilters = { action: '', from: '', to: '' };

export function actorLabel(id: string | null, kind: string | null, users: User[], agents: Agent[]): string {
  if (!id) return 'System';
  if (kind === 'user') return users.find((u) => u.id === id)?.display_name || `User ${id.slice(-6)}`;
  return agents.find((a) => a.id === id)?.name || `Agent ${id.slice(-6)}`;
}

export function toAuditGridRow(record: AuditRecord, users: User[], agents: Agent[]): AuditGridRow {
  return {
    id: record.id,
    created_at: record.created_at,
    actor: actorLabel(record.actor_id, record.actor_kind, users, agents),
    actor_kind: !record.actor_id ? 'system' : record.actor_kind === 'user' ? 'user' : 'agent',
    action: record.action,
    target_type: record.target_type ?? '',
    target_id: record.target_id ?? '',
    ip: record.ip ?? '',
    payload: record.payload,
  };
}

/**
 * Appends the next cursor page. Pages are disjoint by construction, but a row
 * written between two requests can shift a same-timestamp boundary on a
 * refresh, so duplicates are dropped by id rather than trusted away.
 */
export function appendAuditPage(existing: AuditRecord[], incoming: AuditRecord[]): AuditRecord[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((r) => r.id));
  const fresh = incoming.filter((r) => !seen.has(r.id));
  return fresh.length === 0 ? existing : [...existing, ...fresh];
}

/**
 * Turns the panel's local-day date inputs into the server's since/before
 * bounds: `from` is the start of that local day, `to` includes the whole
 * local day, so `before` is the start of the next one.
 */
export function auditQueryFilters(filters: AuditFilters): { action?: string; since?: string; before?: string } {
  const out: { action?: string; since?: string; before?: string } = {};
  if (filters.action) out.action = filters.action;
  const since = localDayStart(filters.from, 0);
  const before = localDayStart(filters.to, 1);
  if (since) out.since = since;
  if (before) out.before = before;
  return out;
}

function localDayStart(day: string, offsetDays: number): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + offsetDays);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Pretty JSON for the detail panel; `null` payloads say so instead of printing "null". */
export function formatPayload(payload: Record<string, unknown> | null): string {
  if (payload === null || payload === undefined) return 'No payload recorded.';
  return JSON.stringify(payload, null, 2);
}

export type AuditActionTone = 'success' | 'info' | 'warning' | 'danger';

/**
 * Every action the server writes today (grep `auditService.log` in src/), with
 * its badge tone: destructive or refused actions stand out in a dense list.
 * The action filter cannot be built from loaded rows alone once the log is
 * paged, so this list feeds it as well as the badges. Actions missing here get
 * a tone from their verb (see auditActionTone).
 */
export const AUDIT_ACTION_TONES: Record<string, AuditActionTone> = {
  'agent.operator_change': 'warning',
  'agent.role_change': 'warning',
  'agent.unregister': 'danger',
  'column.workflow_role_created': 'success',
  'column.workflow_role_changed': 'warning',
  'column.workflow_role_deleted': 'danger',
  'document.approve': 'success',
  'document.submit_review': 'info',
  'invitation.accept': 'success',
  'invitation.create': 'success',
  'invitation.revoke': 'danger',
  'member.remove': 'danger',
  'member.role_change': 'warning',
  'project.delete': 'danger',
  'role.clone': 'success',
  'role.create': 'success',
  'role.delete': 'danger',
  'role.update': 'warning',
  'token.create': 'success',
  'token.create_refused': 'danger',
  'token.revoke': 'danger',
  'user.local_identity_create': 'success',
};

const VERB_TONES: Array<[RegExp, AuditActionTone]> = [
  [/(delete|deleted|remove|revoke|unregister|refused|denied|failed)$/, 'danger'],
  [/(change|changed|update|updated)$/, 'warning'],
  [/(create|created|accept|approve|clone)$/, 'success'],
];

/** Badge tone for an action: the table above, else by its trailing verb. */
export function auditActionTone(action: string): AuditActionTone | undefined {
  const known = AUDIT_ACTION_TONES[action];
  if (known) return known;
  return VERB_TONES.find(([pattern]) => pattern.test(action))?.[1];
}

/** Known actions plus any others seen in the loaded rows, sorted, for the filter. */
export function auditActionOptions(records: AuditRecord[], selected: string): string[] {
  const all = new Set(Object.keys(AUDIT_ACTION_TONES));
  for (const r of records) all.add(r.action);
  if (selected) all.add(selected);
  return [...all].sort();
}
