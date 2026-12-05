// @vitest-environment jsdom
// Workspace settings remember what they loaded, so a second visit shows the
// members straight away instead of "Loading…", while a fresh copy loads.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/web/api.js';
import { WorkspaceAdmin } from '../src/web/components/WorkspaceAdmin.js';
import type { Role, User } from '../src/web/types.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const role: Role = { id: 'role-admin', workspace_id: 'ws-1', key: 'admin', name: 'Admin', description: null, permissions: [], is_system: 1, rank: 100 };
const user = (id: string, name: string): User => ({
  id, email: `${id}@example.test`, display_name: name, avatar_url: null, role_id: role.id, role_name: role.name, joined_at: '',
});

let container: HTMLDivElement;
let root: Root;

async function settle() {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.spyOn(api, 'getRoles').mockResolvedValue([role]);
  vi.spyOn(api, 'getAgents').mockResolvedValue([]);
  vi.spyOn(api, 'getInvitations').mockResolvedValue([]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe('WorkspaceAdmin', () => {
  it('shows the last members at once when opened again, then the fresh list', async () => {
    let resolveFresh!: (users: User[]) => void;
    vi.spyOn(api, 'getUsers')
      .mockResolvedValueOnce([user('u-1', 'Ada Lovelace')])
      .mockReturnValueOnce(new Promise((resolve) => { resolveFresh = resolve; }));

    await act(async () => root.render(<WorkspaceAdmin workspaceId="ws-1" currentUser={null} />));
    await settle();
    expect(container.textContent).toContain('Ada Lovelace');

    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(<WorkspaceAdmin workspaceId="ws-1" currentUser={null} />));
    expect(container.textContent).not.toContain('Loading…');
    expect(container.textContent).toContain('Ada Lovelace');

    await act(async () => resolveFresh([user('u-1', 'Ada Lovelace'), user('u-2', 'Grace Hopper')]));
    await settle();
    expect(container.textContent).toContain('Grace Hopper');
  });

  it('still shows the loading state on a first visit', async () => {
    vi.spyOn(api, 'getUsers').mockReturnValue(new Promise(() => {}));
    await act(async () => root.render(<WorkspaceAdmin workspaceId="ws-1" currentUser={null} />));
    expect(container.textContent).toContain('Loading…');
  });
});
