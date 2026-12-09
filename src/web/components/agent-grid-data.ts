// File: src/web/components/agent-grid-data.ts
//
// Turns agents into rows for the Agents grid: operator name, the effective
// permissions (agent role ∩ operator role, design doc §4) and whether the
// operator's role cut them down. Kept apart from the grid so it can be tested
// without rendering one.

import type { Agent, Role, User } from '../types.js';
import { effectivePermissions } from '../../shared/permissions.js';

export interface AgentRow {
  id: string;
  name: string;
  operator: string;
  status: Agent['status'];
  capabilities: string;
  /** "effective/nominal", or empty when the agent has no role. */
  permissions: string;
  /** The operator whose role reduced the agent's permissions, if any. */
  reduced_by: string | null;
  last_seen_at: string;
}

export const NO_OPERATOR = 'No operator';

/** Agents still on the roster: removed agents stay in the data so history keeps their names. */
export function currentAgents(agents: Agent[]): Agent[] {
  return agents.filter((agent) => !agent.removed_at);
}

export function toAgentRow(agent: Agent, users: User[], roleById: Map<string, Role>): AgentRow {
  const operator = agent.operator_user_id ? users.find((user) => user.id === agent.operator_user_id) : undefined;
  const agentRole = agent.role_id ? roleById.get(agent.role_id) : undefined;
  const nominal = agentRole?.permissions ?? [];
  const operatorRole = operator ? roleById.get(operator.role_id) : undefined;
  const effective = operatorRole ? effectivePermissions(nominal, operatorRole.permissions) : nominal;
  return {
    id: agent.id,
    name: agent.name,
    operator: operator?.display_name ?? (agent.operator_user_id ? 'Unknown user' : NO_OPERATOR),
    status: agent.status,
    capabilities: agent.capabilities?.join(', ') ?? '',
    permissions: agent.role_id ? `${effective.length}/${nominal.length}` : '',
    reduced_by: operator && effective.length < nominal.length ? operator.display_name : null,
    last_seen_at: agent.last_seen_at,
  };
}
