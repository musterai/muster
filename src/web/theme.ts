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

export interface ThemeStyleMeta {
  id: ThemeStyle;
  name: string;
  description: string;
}

export const THEME_STYLES: ThemeStyleMeta[] = [
  {
    id: 'layered',
    name: 'Layered',
    description: 'Cool slate with clear depth: lanes recede, cards lift',
  },
  {
    id: 'graphite',
    name: 'Graphite',
    description: 'Neutral zinc, close to the original Muster look',
  },
  {
    id: 'paper',
    name: 'Paper',
    description: 'Warm stone tones, easy on the eyes for long sessions',
  },
  {
    id: 'glass',
    name: 'Glass',
    description: 'Frosted translucent panels over a colour wash',
  },
];

export const DEFAULT_THEME: ThemePreference = { profile: 'blue', mode: 'dark', style: 'layered' };

export interface ColorProfileMeta {
  id: ColorProfile;
  name: string;
  /** Literal hue for the swatch: it previews a profile rather than being themed by one. */
  accent: string;
  description: string;
}

export const COLOR_PROFILES: ColorProfileMeta[] = [
  {
    id: 'blue',
    name: 'Signal Blue',
    accent: '#3b82f6',
    description: 'Clear, familiar blue that stands apart from status colours',
  },
  {
    id: 'slate',
    name: 'Modern Slate',
    accent: '#64748b',
    description: 'Sleek neutral modern workplace',
  },
  {
    id: 'cyber',
    name: 'Tactical Cyber',
    accent: '#06b6d4',
    description: 'High-tech tactical mission control',
  },
  {
    id: 'amber',
    name: 'Amber Command',
    accent: '#f59e0b',
    description: 'Command console & priority alerts',
  },
  {
    id: 'emerald',
    name: 'Emerald Matrix',
    accent: '#10b981',
    description: 'System health & code execution',
  },
  {
    id: 'violet',
    name: 'Deep Space',
    accent: '#8b5cf6',
    description: 'Agent coordination suite',
  },
];

const STORAGE_KEY_PREFIX = 'muster_user_theme_';

export function loadThemeForUser(userId: string | null): ThemePreference {
  if (!userId) return { ...DEFAULT_THEME };
  try {
    const raw = localStorage.getItem(`${STORAGE_KEY_PREFIX}${userId}`);
    if (raw) {
      // Older saves are `{ profile, mode }` with no style; they keep their
      // profile and mode and pick up the default style.
      const parsed = JSON.parse(raw) as Partial<ThemePreference>;
      const profile = parsed.profile && COLOR_PROFILES.some(p => p.id === parsed.profile)
        ? parsed.profile
        : DEFAULT_THEME.profile;
      const mode: AppearanceMode = parsed.mode === 'light' ? 'light' : 'dark';
      const style = parsed.style && THEME_STYLES.some(t => t.id === parsed.style)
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
