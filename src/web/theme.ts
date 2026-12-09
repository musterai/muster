// File: src/web/theme.ts
// Theme preference: parsing, local caching and applying it to <html>.
//
// The account is the source of truth (app_user.preferences, via /auth/me), so
// a choice follows the user to every browser. Two localStorage keys cache it:
//  - muster_user_theme_<user_id>: that user's last known theme, used until
//    /auth/me answers and to seed the account once for older local saves;
//  - muster_theme_device: whatever this browser last applied. public/theme-boot.js
//    reads it before first paint so a light-mode user gets no dark flash.

import {
  COLOR_PROFILE_IDS,
  MODE_PREFERENCE_IDS,
  THEME_STYLE_IDS,
  type ColorProfile,
  type ModePreference,
  type ThemePreference,
  type ThemeStyle,
} from '../shared/theme-preference.js';

export { COLOR_PROFILE_IDS, THEME_STYLE_IDS };
export type { ColorProfile, ModePreference, ThemePreference, ThemeStyle };

/** The mode actually rendered: 'system' resolves to one of these. */
export type AppearanceMode = 'dark' | 'light';

export const DEFAULT_THEME: ThemePreference = { profile: 'blue', mode: 'dark', style: 'layered' };

const USER_KEY_PREFIX = 'muster_user_theme_';
/** Read by public/theme-boot.js — keep the name and shape in step with it. */
export const DEVICE_THEME_KEY = 'muster_theme_device';

/** A theme from storage or the API, or null if it isn't one. Missing parts take the default
 * (older saves are `{ profile, mode }` with no style). */
export function parseTheme(value: unknown): ThemePreference | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<Record<keyof ThemePreference, unknown>>;
  const profile = COLOR_PROFILE_IDS.includes(raw.profile as ColorProfile) ? raw.profile as ColorProfile : DEFAULT_THEME.profile;
  const mode = MODE_PREFERENCE_IDS.includes(raw.mode as ModePreference) ? raw.mode as ModePreference : DEFAULT_THEME.mode;
  const style = THEME_STYLE_IDS.includes(raw.style as ThemeStyle) ? raw.style as ThemeStyle : DEFAULT_THEME.style;
  return { profile, mode, style };
}

function readKey(key: string): ThemePreference | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? parseTheme(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeKey(key: string, theme: ThemePreference): void {
  try {
    localStorage.setItem(key, JSON.stringify(theme));
  } catch {
    // Storage full or blocked: the theme still applies for this page.
  }
}

/** This user's cached theme in this browser, or null if they never saved one here. */
export function loadCachedTheme(userId: string): ThemePreference | null {
  return readKey(`${USER_KEY_PREFIX}${userId}`);
}

export function cacheTheme(userId: string, theme: ThemePreference): void {
  writeKey(`${USER_KEY_PREFIX}${userId}`, theme);
}

/** What this browser last applied, whoever applied it. */
export function loadDeviceTheme(): ThemePreference | null {
  return readKey(DEVICE_THEME_KEY);
}

const DARK_QUERY = '(prefers-color-scheme: dark)';

export function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia(DARK_QUERY).matches;
}

/** Calls back whenever the OS switches between dark and light. Returns the unsubscribe. */
export function watchSystemMode(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

export function resolveMode(mode: ModePreference): AppearanceMode {
  if (mode === 'system') return systemPrefersDark() ? 'dark' : 'light';
  return mode;
}

/**
 * Applies the theme to <html> and remembers it for the next page load.
 * Tailwind `darkMode: 'class'` reads the dark/light class; data-profile drives
 * the accent custom properties and data-theme the neutral ramp and elevation
 * roles (index.css THEMES).
 */
export function applyTheme(theme: ThemePreference): void {
  const html = document.documentElement;
  const mode = resolveMode(theme.mode);
  html.classList.toggle('dark', mode === 'dark');
  html.classList.toggle('light', mode === 'light');
  html.setAttribute('data-profile', theme.profile);
  html.setAttribute('data-theme', theme.style);
  writeKey(DEVICE_THEME_KEY, theme);
}
