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
  /** Role name, NO_ROLE, or UNKNOWN_ROLE for one the workspace no longer lists. */
  role: string;
  /** Why the role grants nothing as it stands, if so. */
  role_problem: string | null;
  /** "effective/nominal", or empty when the agent has no role. */
  permissions: string;
  /** The operator whose role reduced the agent's permissions, if any. */
  reduced_by: string | null;
  last_seen_at: string;
}

export const NO_OPERATOR = 'No operator';
export const NO_ROLE = 'No role';
export const UNKNOWN_ROLE = 'Unknown role';

/** Agents still on the roster: removed agents stay in the data so history keeps their names. */
export function currentAgents(agents: Agent[]): Agent[] {
  return agents.filter((agent) => !agent.removed_at);
}

function roleProblem(agent: Agent, operatorRole: Role | undefined): string | null {
  if (!agent.role_id) return 'no own token';
  if (!operatorRole) return 'needs an operator';
  return null;
}

export function toAgentRow(agent: Agent, users: User[], roleById: Map<string, Role>, rolesEnforced = true): AgentRow {
  const operator = agent.operator_user_id ? users.find((user) => user.id === agent.operator_user_id) : undefined;
  const agentRole = agent.role_id ? roleById.get(agent.role_id) : undefined;
  const nominal = agentRole?.permissions ?? [];
  const operatorRole = operator ? roleById.get(operator.role_id) : undefined;
  // The server gives an agent without an operator nothing, whatever its role.
  const effective = operatorRole ? effectivePermissions(nominal, operatorRole.permissions) : [];
  return {
    id: agent.id,
    name: agent.name,
    operator: operator?.display_name ?? (agent.operator_user_id ? 'Unknown user' : NO_OPERATOR),
    status: agent.status,
    capabilities: agent.capabilities?.join(', ') ?? '',
    role: agent.role_id ? agentRole?.name ?? UNKNOWN_ROLE : NO_ROLE,
    role_problem: rolesEnforced ? roleProblem(agent, operatorRole) : null,
    permissions: agentRole ? `${effective.length}/${nominal.length}` : '',
    reduced_by: operator && effective.length < nominal.length ? operator.display_name : null,
    last_seen_at: agent.last_seen_at,
  };
}
