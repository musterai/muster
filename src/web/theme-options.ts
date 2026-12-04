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
  /** Plain colour name: the swatch shows the colour, the name says it. */
  name: string;
  /** Literal hue for the swatch: it previews a profile rather than being themed by one. */
  accent: string;
}

export const COLOR_PROFILES: ColorProfileMeta[] = [
  { id: 'blue', name: 'Blue', accent: '#3b82f6' },
  { id: 'slate', name: 'Slate', accent: '#64748b' },
  { id: 'cyber', name: 'Cyan', accent: '#06b6d4' },
  { id: 'amber', name: 'Amber', accent: '#f59e0b' },
  { id: 'emerald', name: 'Emerald', accent: '#10b981' },
  { id: 'violet', name: 'Violet', accent: '#8b5cf6' },
];
