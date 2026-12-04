// File: src/web/theme-options.ts
// Display names and descriptions for the theme picker. Kept out of theme.ts so
// the startup bundle carries only the ids it needs to apply a saved theme.
import type { ColorProfile, ThemeStyle } from './theme.js';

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

