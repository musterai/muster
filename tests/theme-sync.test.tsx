// @vitest-environment jsdom
// The account's saved theme wins, a theme cached for that user seeds the
// account once, and switching users never hands one user's theme to the next.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider, useTheme } from '../src/web/ThemeContext.js';
import { DEVICE_THEME_KEY, parseTheme, type ThemePreference } from '../src/web/theme.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const LIGHT_PAPER: ThemePreference = { profile: 'amber', mode: 'light', style: 'paper' };
const DARK_GLASS: ThemePreference = { profile: 'violet', mode: 'dark', style: 'glass' };

let container: HTMLDivElement;
let root: Root;
let latest: ReturnType<typeof useTheme>;

const Probe = () => {
  latest = useTheme();
  return null;
};

function render(props: { userId: string | null; savedTheme?: unknown; onSaveTheme?: (t: ThemePreference) => Promise<unknown> }) {
  act(() => {
    root.render(<ThemeProvider {...props}><Probe /></ThemeProvider>);
  });
}

/** Lets queued theme saves run. */
const flushSaves = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

function mockSystemDark(dark: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    get matches() { return dark; },
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  };
  window.matchMedia = vi.fn(() => query) as unknown as typeof window.matchMedia;
  return (next: boolean) => {
    dark = next;
    listeners.forEach((fn) => fn());
  };
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = 'dark';
  mockSystemDark(true);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('parseTheme', () => {
  it('fills missing or unknown parts with the default and rejects non-objects', () => {
    expect(parseTheme({ profile: 'violet', mode: 'system' })).toEqual({ profile: 'violet', mode: 'system', style: 'layered' });
    expect(parseTheme({ profile: 'pink', mode: 'sepia', style: 'paper' })).toEqual({ profile: 'blue', mode: 'dark', style: 'paper' });
    expect(parseTheme('dark')).toBeNull();
    expect(parseTheme(null)).toBeNull();
  });
});

describe('ThemeProvider', () => {
  it('applies the account theme over a local cache and remembers it for the next load', () => {
    localStorage.setItem('muster_user_theme_u1', JSON.stringify(DARK_GLASS));
    const save = vi.fn(() => Promise.resolve());
    render({ userId: 'u1', savedTheme: LIGHT_PAPER, onSaveTheme: save });

    expect(latest.theme).toEqual(LIGHT_PAPER);
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(document.documentElement.dataset.theme).toBe('paper');
    expect(JSON.parse(localStorage.getItem(DEVICE_THEME_KEY)!)).toEqual(LIGHT_PAPER);
    expect(save).not.toHaveBeenCalled();
  });

  it("copies a user's own cached theme to an empty account, once", async () => {
    localStorage.setItem('muster_user_theme_u1', JSON.stringify(LIGHT_PAPER));
    const save = vi.fn(() => Promise.resolve());
    render({ userId: 'u1', savedTheme: null, onSaveTheme: save });
    render({ userId: 'u1', savedTheme: null, onSaveTheme: save });

    await flushSaves();
    expect(latest.theme).toEqual(LIGHT_PAPER);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(LIGHT_PAPER);
  });

  it("never saves the previous user's theme onto the next user's account", async () => {
    const save = vi.fn(() => Promise.resolve());
    render({ userId: 'a', savedTheme: LIGHT_PAPER, onSaveTheme: save });
    render({ userId: 'b', savedTheme: null, onSaveTheme: save });
    await flushSaves();

    expect(save).not.toHaveBeenCalled();
  });

  it('saves a change to the account and the user cache', async () => {
    const save = vi.fn(() => Promise.resolve());
    render({ userId: 'u1', savedTheme: null, onSaveTheme: save });
    act(() => latest.setStyle('graphite'));
    await flushSaves();

    expect(save).toHaveBeenCalledWith(expect.objectContaining({ style: 'graphite' }));
    expect(JSON.parse(localStorage.getItem('muster_user_theme_u1')!).style).toBe('graphite');
  });

  it('keeps both of two changes made in the same tick', async () => {
    const save = vi.fn(() => Promise.resolve());
    render({ userId: 'u1', savedTheme: null, onSaveTheme: save });
    act(() => {
      latest.setMode('light');
      latest.setProfile('emerald');
    });
    await flushSaves();
    await flushSaves();
    expect(latest.theme).toMatchObject({ mode: 'light', profile: 'emerald' });
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'light', profile: 'emerald' }));
  });

  it('follows the OS in system mode, live', () => {
    const setSystemDark = mockSystemDark(false);
    render({ userId: null });
    act(() => latest.setMode('system'));

    expect(latest.resolvedMode).toBe('light');
    expect(document.documentElement.classList.contains('light')).toBe(true);

    act(() => setSystemDark(true));
    expect(latest.resolvedMode).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('keeps the last theme on this browser before anyone signs in', () => {
    localStorage.setItem(DEVICE_THEME_KEY, JSON.stringify(LIGHT_PAPER));
    render({ userId: null });
    expect(latest.theme).toEqual(LIGHT_PAPER);
  });
});
