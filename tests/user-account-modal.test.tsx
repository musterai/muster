// @vitest-environment jsdom
// Account dialog: who sees sign-out and rename, how errors surface, and the
// two-step remove that replaced the native confirm().
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthMe, User } from '../src/web/types.js';

const getUsers = vi.hoisted(() => vi.fn());
const removeMember = vi.hoisted(() => vi.fn());
vi.mock('../src/web/api.js', () => ({ api: { getUsers, removeMember, getTokens: vi.fn(() => Promise.resolve([])) } }));

import { UserAccountModal } from '../src/web/components/UserAccountModal.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const alex: NonNullable<AuthMe['user']> = { id: 'u1', email: 'alex@example.com', display_name: 'Alex Doe', avatar_url: null, status: 'active' };
const sam = { id: 'u2', display_name: 'Sam' } as User;

let container: HTMLDivElement;
let root: Root;

async function render(props: Partial<React.ComponentProps<typeof UserAccountModal>>) {
  await act(async () => {
    root.render(
      <UserAccountModal currentUser={alex} workspaceId="ws" authMode="enforced" onClose={() => {}} {...props} />,
    );
  });
}

const button = (name: string) =>
  Array.from(container.ownerDocument.querySelectorAll('button')).find((b) => (b.getAttribute('aria-label') || b.textContent || '').trim() === name);

async function click(name: string) {
  const target = button(name);
  if (!target) throw new Error(`No button "${name}"`);
  await act(async () => { target.click(); });
}

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  getUsers.mockReset().mockResolvedValue([{ ...alex }, sam]);
  removeMember.mockReset().mockResolvedValue(undefined);
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as any;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

describe('UserAccountModal', () => {
  it('shows the name once, with the email as the subtitle', async () => {
    await render({});
    expect(document.getElementById('account-dialog-title')?.textContent).toBe('Alex Doe');
    expect(document.getElementById('account-dialog-description')?.textContent).toBe('alex@example.com');
    expect(document.body.textContent?.match(/Alex Doe/g)).toHaveLength(1);
  });

  it('offers sign-out when signed in for real, not in open mode', async () => {
    const onSignOut = vi.fn(() => Promise.resolve());
    await render({ onSignOut });
    await click('Sign out');
    expect(onSignOut).toHaveBeenCalledTimes(1);

    await render({ onSignOut, authMode: 'open', onSetLocalIdentity: vi.fn() });
    expect(button('Sign out')).toBeUndefined();
  });

  it('links to workspace settings instead of embedding them', async () => {
    const onOpenWorkspaceSettings = vi.fn();
    await render({ onOpenWorkspaceSettings });
    expect(Array.from(document.querySelectorAll('[role="tab"]')).map((t) => t.textContent)).toEqual(['Appearance', 'API Tokens', 'Profile']);
    await click('Workspace settings');
    expect(onOpenWorkspaceSettings).toHaveBeenCalled();
  });

  it('renames in place and shows a refusal as an alert', async () => {
    const onRename = vi.fn()
      .mockRejectedValueOnce(new Error('Another user already has that name.'))
      .mockResolvedValueOnce(undefined);
    await render({ onRename, initialTab: 'profile' });

    const input = document.getElementById('account-rename') as HTMLInputElement;
    expect(input.value).toBe('Alex Doe');
    expect(button('Save')?.disabled).toBe(true);

    type(input, 'Sam');
    await click('Save');
    expect(onRename).toHaveBeenCalledWith('Sam');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Another user already has that name.');

    type(input, 'Alexandra');
    await click('Save');
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Name saved.');
  });

  it('asks before removing a user, inline', async () => {
    await render({ authMode: 'open', onSetLocalIdentity: vi.fn(), onRename: vi.fn(), initialTab: 'profile' });
    await click('Remove Sam from this workspace');
    expect(removeMember).not.toHaveBeenCalled();

    await click('Cancel');
    await click('Remove Sam from this workspace');
    await click('Remove');
    expect(removeMember).toHaveBeenCalledWith('ws', 'u2');
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Removed Sam from this workspace.');
  });

  it('reports a failed switch instead of swallowing it', async () => {
    const onSetLocalIdentity = vi.fn(() => Promise.reject(new Error('Server unavailable')));
    const onClose = vi.fn();
    await render({ authMode: 'open', onSetLocalIdentity, onClose, initialTab: 'profile' });
    await click('Switch');
    expect(onClose).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Server unavailable');
  });
});
