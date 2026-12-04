import { describe, expect, it } from 'vitest';
import { COLOR_PROFILE_IDS, THEME_STYLE_IDS } from '../src/web/theme.js';
import { COLOR_PROFILES, THEME_STYLES } from '../src/web/theme-options.js';

describe('theme options', () => {
  // theme.ts validates saved preferences against the id lists; the picker
  // offers the options. A theme added to one but not the other would either
  // never be offered or be reset on every reload.
  it('offers exactly the theme and profile ids that saved preferences accept', () => {
    expect(THEME_STYLES.map((style) => style.id)).toEqual([...THEME_STYLE_IDS]);
    expect(COLOR_PROFILES.map((profile) => profile.id)).toEqual([...COLOR_PROFILE_IDS]);
  });
});
