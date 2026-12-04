// File: src/web/components/ThemePicker.tsx
import React from 'react';
import { Moon, Sun, Check, Sparkles, Palette, Layers } from 'lucide-react';
import { useTheme } from '../ThemeContext.js';
import type { ThemeStyle } from '../theme.js';
import { COLOR_PROFILES, THEME_STYLES } from '../theme-options.js';

/** Selected-state classes shared by every option tile in the picker. */
const optionClass = (isActive: boolean) =>
  isActive
    ? 'bg-brand-500/10 border-brand-500 shadow-sm ring-1 ring-brand-500/50'
    : 'bg-muster-surface border-muster-border hover:border-neutral-600 hover:bg-muster-surface-hover';

/** A miniature board rendered in the given theme (and the current mode/profile). */
const ThemePreview: React.FC<{ style: ThemeStyle }> = ({ style }) => (
  <div data-theme={style} className="muster-theme-preview" aria-hidden="true">
    <div className="muster-theme-preview-chrome">
      <span className="muster-theme-preview-tab" data-active="" />
      <span className="muster-theme-preview-tab" />
      <span className="muster-theme-preview-tab" />
    </div>
    <div className="muster-theme-preview-lanes">
      <div className="muster-theme-preview-well">
        <div className="muster-theme-preview-card" data-priority="critical" />
        <div className="muster-theme-preview-card" />
      </div>
      <div className="muster-theme-preview-well">
        <div className="muster-theme-preview-card" />
      </div>
      <div className="muster-theme-preview-well">
        <div className="muster-theme-preview-card" />
        <div className="muster-theme-preview-card" />
      </div>
    </div>
  </div>
);

export const ThemePicker: React.FC = () => {
  const { theme, setProfile, setMode, setStyle } = useTheme();

  return (
    <div className="space-y-6 w-full font-sans">
      {/* Light / Dark Mode */}
      <div>
        <h3 className="text-xs font-bold uppercase tracking-wider muster-text-muted mb-2 flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 muster-accent" /> Appearance Mode
        </h3>
        <div className="grid grid-cols-2 gap-3 max-w-md" role="radiogroup" aria-label="Appearance mode">
          {([
            { id: 'dark', label: 'Dark Mode', Icon: Moon },
            { id: 'light', label: 'Light Mode', Icon: Sun },
          ] as const).map(({ id, label, Icon }) => {
            const isActive = theme.mode === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={isActive}
                onClick={() => setMode(id)}
                className={`flex items-center justify-center gap-2 p-3 rounded-lg border text-xs font-semibold cursor-pointer transition-all ${optionClass(isActive)}`}
              >
                <Icon className={`w-4 h-4 ${isActive ? 'muster-accent' : 'muster-text-muted'}`} />
                <span className="muster-text-primary">{label}</span>
                {isActive && <Check className="w-3.5 h-3.5 muster-accent ml-auto" />}
              </button>
            );
          })}
        </div>
      </div>

      <div className="border-t border-muster-border/60" />

      {/* Theme (surface style) */}
      <div>
        <h3 className="text-xs font-bold uppercase tracking-wider muster-text-muted mb-2 flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 muster-accent" /> Theme
        </h3>
        <p className="text-xs muster-text-secondary mb-3">
          How surfaces, lanes and cards are layered. Each theme works in dark and light mode.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Theme">
          {THEME_STYLES.map((style) => {
            const isActive = theme.style === style.id;
            return (
              <button
                key={style.id}
                type="button"
                role="radio"
                aria-checked={isActive}
                onClick={() => setStyle(style.id)}
                className={`flex flex-col gap-2.5 p-2.5 rounded-lg border text-left cursor-pointer transition-all ${optionClass(isActive)}`}
              >
                <ThemePreview style={style.id} />
                <div className="px-1 pb-0.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-xs muster-text-primary">{style.name}</span>
                    {isActive && <Check className="w-4 h-4 muster-accent shrink-0" />}
                  </div>
                  <span className="block text-[11px] muster-text-muted mt-0.5 leading-snug">
                    {style.description}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="border-t border-muster-border/60" />

      {/* Accent colour profile */}
      <div>
        <h3 className="text-xs font-bold uppercase tracking-wider muster-text-muted mb-2 flex items-center gap-1.5">
          <Palette className="w-3.5 h-3.5 muster-accent" /> Accent Colour
        </h3>
        <p className="text-xs muster-text-secondary mb-3">
          The colour for primary actions, selection and focus.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Color profile">
          {COLOR_PROFILES.map((profile) => {
            const isActive = theme.profile === profile.id;
            return (
              <button
                key={profile.id}
                type="button"
                role="radio"
                aria-checked={isActive}
                onClick={() => setProfile(profile.id)}
                className={`flex items-start gap-3 p-3.5 rounded-lg border text-left cursor-pointer transition-all ${optionClass(isActive)}`}
              >
                <span
                  className="w-5 h-5 rounded-full shrink-0 mt-0.5 shadow-sm border border-black/20"
                  style={{ backgroundColor: profile.accent }}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-xs muster-text-primary">
                      {profile.name}
                    </span>
                    {isActive && <Check className="w-4 h-4 muster-accent shrink-0" />}
                  </div>
                  <span className="block text-[11px] muster-text-muted mt-0.5 leading-snug">
                    {profile.description}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
