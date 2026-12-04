// File: src/web/theme.ts
// Theme profiles and persistence for Muster UI Design Language

export type ColorProfile = 'blue' | 'slate' | 'cyber' | 'amber' | 'emerald' | 'violet';
export type AppearanceMode = 'dark' | 'light';
/** Surface family: neutral ramp plus elevation roles. Independent of mode and profile. */
export type ThemeStyle = 'layered' | 'graphite' | 'paper' | 'glass';

export interface ThemePreference {
  profile: ColorProfile;
  mode: AppearanceMode;
  style: ThemeStyle;
}

/** Valid ids, for reading saved preferences. Names and descriptions live in
 * theme-options.ts, which only the picker loads. */
export const THEME_STYLE_IDS: readonly ThemeStyle[] = ['layered', 'graphite', 'paper', 'glass'];
export const COLOR_PROFILE_IDS: readonly ColorProfile[] = ['blue', 'slate', 'cyber', 'amber', 'emerald', 'violet'];

export const DEFAULT_THEME: ThemePreference = { profile: 'blue', mode: 'dark', style: 'layered' };

const STORAGE_KEY_PREFIX = 'muster_user_theme_';

export function loadThemeForUser(userId: string | null): ThemePreference {
  if (!userId) return { ...DEFAULT_THEME };
  try {
    const raw = localStorage.getItem(`${STORAGE_KEY_PREFIX}${userId}`);
    if (raw) {
      // Older saves are `{ profile, mode }` with no style; they keep their
      // profile and mode and pick up the default style.
      const parsed = JSON.parse(raw) as Partial<ThemePreference>;
      const profile = parsed.profile && COLOR_PROFILE_IDS.includes(parsed.profile)
        ? parsed.profile
        : DEFAULT_THEME.profile;
      const mode: AppearanceMode = parsed.mode === 'light' ? 'light' : 'dark';
      const style = parsed.style && THEME_STYLE_IDS.includes(parsed.style)
        ? parsed.style
        : DEFAULT_THEME.style;
      return { profile, mode, style };
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_THEME };
}

export function saveThemeForUser(userId: string | null, theme: ThemePreference): void {
  if (!userId) return;
  try {
    localStorage.setItem(`${STORAGE_KEY_PREFIX}${userId}`, JSON.stringify(theme));
  } catch {
    // ignore
  }
}

/**
 * Applies the given theme to the <html> element via data attributes.
 * Tailwind `darkMode: 'class'` handles the 'dark' class for dark/light tokens.
 * The data-profile attribute drives CSS custom properties for accent colors;
 * data-theme picks the neutral ramp and elevation roles (index.css THEMES).
 */
export function applyTheme(theme: ThemePreference): void {
  const html = document.documentElement;

  // Set dark/light class for Tailwind
  if (theme.mode === 'dark') {
    html.classList.add('dark');
    html.classList.remove('light');
  } else {
    html.classList.remove('dark');
    html.classList.add('light');
  }

  // Set profile and surface-style data attributes
  html.setAttribute('data-profile', theme.profile);
  html.setAttribute('data-theme', theme.style);
}
