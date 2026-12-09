// File: src/web/ThemeContext.tsx
import React, { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react';
import {
  ThemePreference,
  ColorProfile,
  ModePreference,
  ThemeStyle,
  AppearanceMode,
  DEFAULT_THEME,
  applyTheme,
  cacheTheme,
  loadCachedTheme,
  loadDeviceTheme,
  parseTheme,
  resolveMode,
  watchSystemMode,
} from './theme.js';

interface ThemeContextValue {
  theme: ThemePreference;
  /** The mode on screen: theme.mode with 'system' resolved. */
  resolvedMode: AppearanceMode;
  setProfile: (profile: ColorProfile) => void;
  setMode: (mode: ModePreference) => void;
  setStyle: (style: ThemeStyle) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: DEFAULT_THEME,
  resolvedMode: 'dark',
  setProfile: () => {},
  setMode: () => {},
  setStyle: () => {},
});

export const useTheme = () => useContext(ThemeContext);

interface ThemeProviderProps {
  userId: string | null;
  /** The theme saved on the account (from /auth/me), or null if none. */
  savedTheme?: unknown;
  /** Stores a changed theme on the account. Only called while a user is known. */
  onSaveTheme?: (theme: ThemePreference) => Promise<unknown>;
  children: React.ReactNode;
}

/** Before anyone is known: whatever this browser used last, else the default. */
const initialTheme = () => loadDeviceTheme() ?? { ...DEFAULT_THEME };

export const ThemeProvider: React.FC<ThemeProviderProps> = ({ userId, savedTheme, onSaveTheme, children }) => {
  const [theme, setTheme] = useState<ThemePreference>(() => {
    const t = initialTheme();
    applyTheme(t);
    return t;
  });
  // The latest theme, read synchronously so two changes in one tick both land.
  const themeRef = useRef(theme);
  const [systemTick, setSystemTick] = useState(0);
  const saveRef = useRef(onSaveTheme);
  saveRef.current = onSaveTheme;
  const seededRef = useRef<string | null>(null);

  // Saves go one at a time, so the account always ends on the last choice.
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const persist = useCallback((next: ThemePreference) => {
    saveQueueRef.current = saveQueueRef.current
      .then(() => saveRef.current?.(next))
      .catch((err) => console.error('Could not save theme to your account:', err));
  }, []);

  // Pick the theme for whoever is signed in. The account wins; a theme cached
  // for this user in this browser fills in until the account has one, and is
  // copied to the account once (older saves lived only in localStorage). Never
  // copy whatever happens to be applied: in open mode that would hand the
  // previous user's theme to the next one.
  useEffect(() => {
    let next: ThemePreference;
    if (!userId) {
      next = initialTheme();
    } else {
      const fromAccount = parseTheme(savedTheme);
      const cached = loadCachedTheme(userId);
      if (fromAccount) {
        next = fromAccount;
        cacheTheme(userId, fromAccount);
      } else if (cached) {
        next = cached;
        if (seededRef.current !== userId) {
          seededRef.current = userId;
          persist(cached);
        }
      } else {
        next = initialTheme();
      }
    }
    themeRef.current = next;
    setTheme(next);
    applyTheme(next);
  }, [userId, savedTheme, persist]);

  // Follow the OS while on 'system'.
  useEffect(() => {
    if (theme.mode !== 'system') return;
    return watchSystemMode(() => {
      applyTheme(theme);
      setSystemTick((tick) => tick + 1);
    });
  }, [theme]);

  const updateTheme = useCallback((change: Partial<ThemePreference>) => {
    const next = { ...themeRef.current, ...change };
    themeRef.current = next;
    setTheme(next);
    applyTheme(next);
    if (userId) {
      cacheTheme(userId, next);
      persist(next);
    }
  }, [userId, persist]);

  const setProfile = useCallback((profile: ColorProfile) => updateTheme({ profile }), [updateTheme]);
  const setMode = useCallback((mode: ModePreference) => updateTheme({ mode }), [updateTheme]);
  const setStyle = useCallback((style: ThemeStyle) => updateTheme({ style }), [updateTheme]);

  // systemTick only forces a re-read of the OS setting.
  void systemTick;
  const resolvedMode = resolveMode(theme.mode);

  return (
    <ThemeContext.Provider value={{ theme, resolvedMode, setProfile, setMode, setStyle }}>
      {children}
    </ThemeContext.Provider>
  );
};
