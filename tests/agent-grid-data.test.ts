import { describe, expect, it } from 'vitest';
import type { Agent, Role, User } from '../src/web/types.js';
import { currentAgents, NO_OPERATOR, NO_ROLE, toAgentRow, UNKNOWN_ROLE } from '../src/web/components/agent-grid-data.js';

const role = (id: string, permissions: string[]): Role => ({
  id, workspace_id: 'w', key: id, name: id, description: null, permissions, is_system: 0, rank: 0,
});
const roles = new Map([
  ['worker', role('worker', ['card.read', 'card.write', 'card.claim'])],
  ['viewer', role('viewer', ['card.read'])],
  ['admin', role('admin', ['card.read', 'card.write', 'card.claim', 'workspace.admin'])],
]);
const user = (id: string, name: string, roleId: string): User => ({
  id, email: null, display_name: name, avatar_url: null, role_id: roleId, role_name: roleId, joined_at: '',
});
const users = [user('u-ada', 'Ada', 'admin'), user('u-vic', 'Vic', 'viewer')];
const agent = (overrides: Partial<Agent>): Agent => ({
  id: 'a1', name: 'Worker', capabilities: ['code', 'review'], status: 'active',
  last_seen_at: '2026-12-06T10:00:00Z', created_at: '2026-12-01T10:00:00Z',
  operator_user_id: null, role_id: null, ...overrides,
});

describe('agent grid rows', () => {
  it('shows the operator and the full role when the operator holds all of it', () => {
    expect(toAgentRow(agent({ operator_user_id: 'u-ada', role_id: 'worker' }), users, roles)).toMatchObject({
      name: 'Worker', operator: 'Ada', status: 'active', capabilities: 'code, review', permissions: '3/3', reduced_by: null,
    });
  });

  it("names the operator whose role cuts the agent's permissions down", () => {
    expect(toAgentRow(agent({ operator_user_id: 'u-vic', role_id: 'worker' }), users, roles)).toMatchObject({
      operator: 'Vic', permissions: '1/3', reduced_by: 'Vic',
    });
  });

  it('marks agents without an operator, and leaves permissions empty without a role', () => {
    expect(toAgentRow(agent({}), users, roles)).toMatchObject({ operator: NO_OPERATOR, permissions: '', reduced_by: null });
    expect(toAgentRow(agent({ operator_user_id: 'u-gone' }), users, roles).operator).toBe('Unknown user');
  });

  it('names the role and says when it grants nothing', () => {
    expect(toAgentRow(agent({ operator_user_id: 'u-ada', role_id: 'worker' }), users, roles)).toMatchObject({ role: 'worker', role_problem: null });
    expect(toAgentRow(agent({ operator_user_id: 'u-ada' }), users, roles)).toMatchObject({ role: NO_ROLE, role_problem: 'no own token' });
    expect(toAgentRow(agent({ role_id: 'worker' }), users, roles)).toMatchObject({ role: 'worker', role_problem: 'needs an operator', permissions: '0/3' });
    expect(toAgentRow(agent({ operator_user_id: 'u-ada', role_id: 'gone' }), users, roles)).toMatchObject({ role: UNKNOWN_ROLE, permissions: '' });
    expect(toAgentRow(agent({}), users, roles, false)).toMatchObject({ role: NO_ROLE, role_problem: null });
  });

  it('keeps removed agents off the roster', () => {
    const kept = agent({ id: 'kept' });
    const removed = agent({ id: 'removed', removed_at: '2026-12-06T12:00:00Z' });
    expect(currentAgents([kept, removed]).map((a) => a.id)).toEqual(['kept']);
  });
});
