// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthMe } from '../src/web/types.js';

const getMe = vi.hoisted(() => vi.fn());
vi.mock('../src/web/api.js', () => ({ api: { getMe, logout: vi.fn() } }));

import { AuthGate, gateFor, signInHref } from '../src/web/components/AuthGate.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const me = (overrides: Partial<AuthMe>): AuthMe => ({
  authenticated: false, admitted: false, user: null, role: null, workspace: null, auth_mode: 'enforced', ...overrides,
});

describe('gateFor', () => {
  it('lets open mode and admitted users through, and stops everyone else', () => {
    expect(gateFor(me({ auth_mode: 'open' })).kind).toBe('app');
    expect(gateFor(me({})).kind).toBe('sign-in');
    expect(gateFor(me({ authenticated: true })).kind).toBe('no-access');
    expect(gateFor(me({ authenticated: true, admitted: true })).kind).toBe('app');
  });

  it('returns to the requested page after signing in', () => {
    expect(signInHref({ pathname: '/projects/muster/kb', search: '?kb_view=facts', hash: '' }))
      .toBe('/api/v1/auth/login?redirect_to=%2Fprojects%2Fmuster%2Fkb%3Fkb_view%3Dfacts');
  });
});

describe('AuthGate', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    getMe.mockReset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = async () => {
    await act(async () => root.render(<AuthGate><p>the app</p></AuthGate>));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };

  it('shows a sign-in link instead of the app when nobody is signed in', async () => {
    getMe.mockResolvedValue(me({}));
    await render();
    expect(container.textContent).not.toContain('the app');
    expect(container.querySelector('a')?.getAttribute('href')).toMatch(/^\/api\/v1\/auth\/login\?redirect_to=/);
  });

  it('explains a missing membership', async () => {
    getMe.mockResolvedValue(me({ authenticated: true, user: { id: 'u', email: 'a@b.c', display_name: 'A', avatar_url: null, status: 'active' } }));
    await render();
    expect(container.textContent).toContain('not a member of this workspace');
    expect(container.textContent).toContain('a@b.c');
  });

  it('renders the app in open mode and when /auth/me fails', async () => {
    getMe.mockResolvedValue(me({ auth_mode: 'open' }));
    await render();
    expect(container.textContent).toContain('the app');
    getMe.mockRejectedValue(new Error('offline'));
    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    expect(container.textContent).toContain('the app');
  });
});
