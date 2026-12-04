import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { LOG_LIMITS } from './logs';

export type ThemeVariant = 'graphite' | 'midnight' | 'warm' | 'light';
export type AccentColor = 'signal' | 'teal' | 'amber' | 'rose';
export type Density = 'comfortable' | 'compact';
export type FontScale = 'small' | 'normal' | 'large';
export type AutoRefreshSeconds = 0 | 15 | 30 | 60;
export type DefaultLogLines = (typeof LOG_LIMITS)[number];

export interface Preferences {
  /** Farbschema der Oberfläche. */
  theme: ThemeVariant;
  /** Akzentfarbe für Aktionen, Navigation und Fokus. */
  accent: AccentColor;
  /** Kompakte Dichte für kleine Fenster. */
  density: Density;
  /** Globale Schriftgröße. */
  fontScale: FontScale;
  /** Animationen und Übergänge minimieren. */
  reduceMotion: boolean;
  /** Kontrast von Rahmen und sekundärem Text erhöhen. */
  highContrast: boolean;
  /** Vor destruktiven Aktionen nachfragen. */
  confirmDestructive: boolean;
  /** Standard-Zeilenanzahl beim Öffnen der Logs. */
  defaultLogLines: DefaultLogLines;
  /** Automatische Aktualisierung von Dashboard/Systemzustand. */
  autoRefreshSeconds: AutoRefreshSeconds;
  /** Kurzer Ton bei Statuswechsel. */
  sounds: boolean;
}

export const PREFERENCES_STORAGE_KEY = 'nexus.manager.preferences.v1';

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'graphite',
  accent: 'signal',
  density: 'comfortable',
  fontScale: 'normal',
  reduceMotion: false,
  highContrast: false,
  confirmDestructive: true,
  defaultLogLines: 200,
  autoRefreshSeconds: 30,
  sounds: false,
};

const THEMES: readonly ThemeVariant[] = ['graphite', 'midnight', 'warm', 'light'];
const ACCENTS: readonly AccentColor[] = ['signal', 'teal', 'amber', 'rose'];
/** Alte Akzentwerte bleiben lesbar und werden auf die neue Marke abgebildet. */
const LEGACY_ACCENTS: Record<string, AccentColor> = { indigo: 'signal' };
const DENSITIES: readonly Density[] = ['comfortable', 'compact'];
const FONT_SCALES: readonly FontScale[] = ['small', 'normal', 'large'];
const AUTO_REFRESH: readonly AutoRefreshSeconds[] = [0, 15, 30, 60];

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function storage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function pick<T extends string | number>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function normalizeAccent(value: unknown): AccentColor {
  const legacy = typeof value === 'string' ? LEGACY_ACCENTS[value] : undefined;
  return legacy ?? pick(value, ACCENTS, DEFAULT_PREFERENCES.accent);
}

/** Robustes Einlesen: unbekannte oder beschädigte Werte fallen auf Defaults zurück. */
export function normalizePreferences(value: unknown): Preferences {
  if (value === null || typeof value !== 'object') return { ...DEFAULT_PREFERENCES };
  const record = value as Record<string, unknown>;
  return {
    theme: pick(record.theme, THEMES, DEFAULT_PREFERENCES.theme),
    accent: normalizeAccent(record.accent),
    density: pick(record.density, DENSITIES, DEFAULT_PREFERENCES.density),
    fontScale: pick(record.fontScale, FONT_SCALES, DEFAULT_PREFERENCES.fontScale),
    reduceMotion: asBoolean(record.reduceMotion, DEFAULT_PREFERENCES.reduceMotion),
    highContrast: asBoolean(record.highContrast, DEFAULT_PREFERENCES.highContrast),
    confirmDestructive: asBoolean(
      record.confirmDestructive,
      DEFAULT_PREFERENCES.confirmDestructive,
    ),
    defaultLogLines: pick(record.defaultLogLines, LOG_LIMITS, DEFAULT_PREFERENCES.defaultLogLines),
    autoRefreshSeconds: pick(
      record.autoRefreshSeconds,
      AUTO_REFRESH,
      DEFAULT_PREFERENCES.autoRefreshSeconds,
    ),
    sounds: asBoolean(record.sounds, DEFAULT_PREFERENCES.sounds),
  };
}

export function loadPreferences(store: StorageLike | null = storage()): Preferences {
  if (store === null) return { ...DEFAULT_PREFERENCES };
  try {
    const raw = store.getItem(PREFERENCES_STORAGE_KEY);
    if (raw === null || raw === '') return { ...DEFAULT_PREFERENCES };
    return normalizePreferences(JSON.parse(raw) as unknown);
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function savePreferences(
  preferences: Preferences,
  store: StorageLike | null = storage(),
): void {
  if (store === null) return;
  try {
    store.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Speicher voll oder blockiert: Die Einstellung gilt weiter für die Sitzung.
  }
}

export function applyPreferences(
  preferences: Preferences,
  root: HTMLElement | null = typeof document === 'undefined' ? null : document.documentElement,
): void {
  if (root === null) return;
  root.dataset.theme = preferences.theme;
  root.dataset.accent = preferences.accent;
  root.dataset.density = preferences.density;
  root.dataset.fontScale = preferences.fontScale;
  root.dataset.contrast = preferences.highContrast ? 'high' : 'normal';
  root.dataset.motion = preferences.reduceMotion ? 'reduce' : 'full';
}

/**
 * Zentrale Bestätigungslogik für destruktive Aktionen.
 * Liefert `true`, wenn die Aktion ausgeführt werden darf.
 */
export function confirmAction(preferences: Preferences, message: string): boolean {
  if (!preferences.confirmDestructive) return true;
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true;
  return window.confirm(message);
}

export interface PreferencesContextValue {
  preferences: Preferences;
  setPreference: <K extends keyof Preferences>(key: K, value: Preferences[K]) => void;
  resetPreferences: () => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

export function PreferencesProvider({ children }: { children: ReactNode }): ReactNode {
  const [preferences, setPreferences] = useState<Preferences>(loadPreferences);

  useEffect(() => {
    applyPreferences(preferences);
    savePreferences(preferences);
  }, [preferences]);

  const setPreference = useCallback(
    <K extends keyof Preferences>(key: K, value: Preferences[K]): void => {
      setPreferences((current) =>
        current[key] === value ? current : { ...current, [key]: value },
      );
    },
    [],
  );

  const resetPreferences = useCallback((): void => {
    setPreferences({ ...DEFAULT_PREFERENCES });
  }, []);

  const value = useMemo<PreferencesContextValue>(
    () => ({ preferences, setPreference, resetPreferences }),
    [preferences, setPreference, resetPreferences],
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

const FALLBACK_CONTEXT: PreferencesContextValue = {
  preferences: { ...DEFAULT_PREFERENCES },
  setPreference: () => undefined,
  resetPreferences: () => undefined,
};

/** Funktioniert auch ohne Provider (z. B. in isolierten Komponententests). */
export function usePreferences(): PreferencesContextValue {
  return useContext(PreferencesContext) ?? FALLBACK_CONTEXT;
}
