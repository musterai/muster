// File: src/api/agent-identity-audit.ts
//
// Audit records for an agent's role and operator, the two things that decide
// what it may do. Shared by every route that can change them (agent settings,
// OAuth consent) and written in the transaction that makes the change.

import type { AgentIdentityChange } from '../services/agent.service.js';
import type { AuditService } from '../services/audit.service.js';
import type { DatabaseAdapter } from '../db/adapter.js';
import type { AuthContext } from '../shared/auth-context.js';

export function auditAgentIdentityChange(auditService: AuditService, auth: AuthContext | undefined, ip: string | undefined) {
  return async ({ before, after }: AgentIdentityChange, tx: DatabaseAdapter): Promise<void> => {
    const base = { workspace_id: after.workspace_id, target_type: 'agent', target_id: after.id, ip };
    if (before.role_id !== after.role_id) {
      const roles = await tx.query<{ id: string; name: string }>(
        'SELECT id, name FROM role WHERE id IN (?, ?)',
        [before.role_id ?? '', after.role_id ?? ''],
      );
      const name = (id: string | null) => roles.find((role) => role.id === id)?.name ?? null;
      await auditService.logAs(auth, {
        ...base,
        action: 'agent.role_change',
        payload: {
          name: after.name, role_id: after.role_id, role_name: name(after.role_id),
          previous_role_id: before.role_id, previous_role_name: name(before.role_id),
        },
      }, tx);
    }
    if (before.operator_user_id !== after.operator_user_id) {
      await auditService.logAs(auth, {
        ...base,
        action: 'agent.operator_change',
        payload: { name: after.name, operator_user_id: after.operator_user_id, previous_operator_user_id: before.operator_user_id },
      }, tx);
    }
  };
}
