// File: src/web/components/agents/agent-roles.ts
//
// What the agent dialogs need to know about roles, kept free of React so it
// can be tested on its own. The server decides; this only avoids offering
// choices it would refuse.

import type { AuthMe, Role, User } from '../../types.js';

/** What `muster worker init` gives a new agent too. */
export const DEFAULT_AGENT_ROLE_KEY = 'junior_engineer';

/** The signed-in person's permissions, or null when they are not known or not enforced. */
export function viewerPermissions(
  users: User[],
  roles: Role[],
  currentUserId: string | null,
  authMode: AuthMe['auth_mode'] | null,
): string[] | null {
  if (authMode === 'open') return null;
  const roleId = users.find((user) => user.id === currentUserId)?.role_id;
  return roles.find((role) => role.id === roleId)?.permissions ?? null;
}

/** Whether `held` covers `wanted`. Unknown permissions count as covering: the server has the last word. */
export function holdsPermissions(held: string[] | null, wanted: string[]): boolean {
  return held === null || held.includes('workspace.admin') || wanted.every((permission) => held.includes(permission));
}

/** What a role allows, without a closing full stop. Custom roles often have no description. */
export function describeRole(role: Pick<Role, 'description' | 'permissions'>): string {
  if (role.description) return role.description.replace(/\.$/, '');
  return role.permissions.length > 0 ? `Allows ${role.permissions.join(', ')}` : 'Read-only';
}
