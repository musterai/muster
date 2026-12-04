// File: src/shared/theme-preference.ts
// Theme ids shared by the web client (theme.ts) and the API, which stores a
// user's choice on app_user.preferences so it follows them across browsers.

export const THEME_STYLE_IDS = ['layered', 'graphite', 'paper', 'glass'] as const;
export const COLOR_PROFILE_IDS = ['blue', 'slate', 'cyber', 'amber', 'emerald', 'violet'] as const;
/** What the user picked. 'system' follows the OS; it resolves to dark or light. */
export const MODE_PREFERENCE_IDS = ['system', 'dark', 'light'] as const;

export type ThemeStyle = typeof THEME_STYLE_IDS[number];
export type ColorProfile = typeof COLOR_PROFILE_IDS[number];
export type ModePreference = typeof MODE_PREFERENCE_IDS[number];

export interface ThemePreference {
  profile: ColorProfile;
  mode: ModePreference;
  style: ThemeStyle;
}

export interface UserPreferences {
  theme?: ThemePreference;
}
