// @vitest-environment jsdom
// Register and edit dialogs for agents: which roles are offered, that saving
// sends only what changed, and that failures stay visible.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent, Role, User } from '../src/web/types.js';

const api = vi.hoisted(() => ({ getRoles: vi.fn(), registerAgent: vi.fn(), updateAgent: vi.fn() }));
vi.mock('../src/web/api.js', () => ({ api }));

import { EditAgentDialog } from '../src/web/components/agents/EditAgentDialog.js';
import { NewAgentModal } from '../src/web/components/modals/AgentModal.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const role = (key: string, permissions: string[], description: string | null = null): Role => ({
  id: `r-${key}`, workspace_id: 'ws', key, name: key, description, permissions, is_system: 1, rank: 0,
});
const roles = [
  role('owner', ['workspace.admin', 'card.sign_off', 'card.move'], 'Full control'),
  role('senior', ['card.move', 'card.delete']),
  role('junior_engineer', ['card.move'], 'Works on assigned cards'),
];
const users = [{ id: 'u-ada', display_name: 'Ada', role_id: 'r-senior' }] as User[];
const agent: Agent = {
  id: 'a-1', name: 'Scout', capabilities: ['code'], status: 'active', last_seen_at: '', created_at: '',
  operator_user_id: 'u-ada', role_id: 'r-junior_engineer',
};

let container: HTMLDivElement;
let root: Root;
const render = (node: React.ReactNode) => act(async () => { root.render(node); });
const field = <T extends HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
const change = (el: HTMLInputElement | HTMLSelectElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
});
const submit = () => act(async () => {
  document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
});

beforeEach(() => {
  api.getRoles.mockReset().mockResolvedValue(roles);
  api.registerAgent.mockReset().mockResolvedValue({});
  api.updateAgent.mockReset().mockResolvedValue({});
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('EditAgentDialog', () => {
  const onSaved = vi.fn();
  const onClose = vi.fn();
  const open = (props: Partial<React.ComponentProps<typeof EditAgentDialog>> = {}) => render(
    <EditAgentDialog agent={agent} users={users} roles={roles} canChangeIdentity rolesEnforced onClose={onClose} onSaved={onSaved} {...props} />,
  );
  beforeEach(() => { onSaved.mockReset(); onClose.mockReset(); });

  it('sends only the name when only the name changed, without a reconnect warning', async () => {
    await open();
    await change(field<HTMLInputElement>('edit-agent-name'), 'Ranger');
    expect(document.body.textContent).not.toContain('revokes');
    await submit();
    expect(api.updateAgent).toHaveBeenCalledWith('a-1', { name: 'Ranger' });
    expect(onSaved).toHaveBeenCalled();
  });

  it('explains the chosen role and warns about tokens only when they are revoked', async () => {
    await open();
    expect(document.body.textContent).toContain('Works on assigned cards');
    await change(field<HTMLSelectElement>('edit-agent-role'), 'r-owner');
    expect(document.body.textContent).toContain('including its own work');
    expect(document.querySelector('[role="status"]')!.textContent).toContain('applies right away');
    expect(document.body.textContent).not.toContain('revokes');
    await change(field<HTMLSelectElement>('edit-agent-role'), '');
    expect(document.querySelector('[role="status"]')!.textContent).toContain('Removing the role revokes');
    await change(field<HTMLSelectElement>('edit-agent-role'), 'r-owner');
    await submit();
    expect(api.updateAgent).toHaveBeenCalledWith('a-1', { role_id: 'r-owner' });
  });

  it('closes without a request when nothing changed', async () => {
    await open();
    await submit();
    expect(api.updateAgent).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the dialog open and shows why a save failed', async () => {
    api.updateAgent.mockRejectedValue(new Error('Not allowed here'));
    await open();
    await change(field<HTMLInputElement>('edit-agent-name'), 'Ranger');
    await submit();
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('Not allowed here');
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('locks the operator and role for people who may not change them', async () => {
    await open({ canChangeIdentity: false });
    expect(field<HTMLSelectElement>('edit-agent-role').disabled).toBe(true);
    expect(field<HTMLSelectElement>('edit-agent-operator').disabled).toBe(true);
    expect(field<HTMLInputElement>('edit-agent-name').disabled).toBe(false);
  });
});

describe('NewAgentModal', () => {
  const open = (props: Partial<React.ComponentProps<typeof NewAgentModal>> = {}) => render(
    <NewAgentModal workspaceId="ws" users={users} currentUserId="u-ada" authMode="enforced" onClose={() => {}} onSuccess={() => {}} {...props} />,
  );

  it('offers only roles the person can grant and defaults to the junior one', async () => {
    await open();
    const select = field<HTMLSelectElement>('new-agent-role');
    expect([...select.options].map((o) => o.value)).toEqual(['', 'r-senior', 'r-junior_engineer']);
    expect(select.value).toBe('r-junior_engineer');
    await change(field<HTMLInputElement>('new-agent-name'), 'Scout');
    await submit();
    expect(api.registerAgent).toHaveBeenCalledWith({ name: 'Scout', capabilities: undefined, role_id: 'r-junior_engineer' });
  });

  it('says roles are not enforced in open mode, and needs none without a workspace', async () => {
    await open({ authMode: 'open' });
    expect(document.body.textContent).toContain('not enforced');
    await open({ authMode: 'open', workspaceId: null });
    expect(field('new-agent-role')).toBeNull();
  });
});
