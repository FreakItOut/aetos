/**
 * Darstellungs-Einstellungen (Theme, Akzent, Dichte, Schriftgröße, Bewegung,
 * Kontrast). Alles liegt in localStorage und wird als `data-*` auf `<html>`
 * gesetzt, damit reine CSS-Tokens die gesamte App umschalten.
 *
 * Das Init-Skript in `index.html` liest denselben Schlüssel vor dem ersten
 * Render; `initAppearance()` in `main.tsx` ist der zweite, React-nahe Pfad
 * (z. B. für Tests und Tauri).
 */

export const APPEARANCE_STORAGE_KEY = 'nexus.appearance';
export const APPEARANCE_EVENT = 'nexus:appearance';

/** Media-Query, die "System" live auf Hell/Dunkel abbildet. */
export const SYSTEM_THEME_QUERY = '(prefers-color-scheme: light)';

export type ThemeVariant = 'graphite' | 'midnight' | 'warm' | 'light' | 'system';
export type ResolvedColorScheme = 'light' | 'dark';
export type AccentColor =
  | 'red'
  | 'indigo'
  | 'violet'
  | 'emerald'
  | 'amber'
  | 'rose'
  | 'sky'
  | 'steel';
export type Density = 'comfortable' | 'compact';
export type FontScale = 'small' | 'standard' | 'large';
/** system = OS-Einstellung, reduce = Animationen aus, full = Animationen an. */
export type MotionPreference = 'system' | 'reduce' | 'full';
export type ContrastPreference = 'normal' | 'high';

export interface AppearanceSettings {
  theme: ThemeVariant;
  accent: AccentColor;
  density: Density;
  fontScale: FontScale;
  motion: MotionPreference;
  contrast: ContrastPreference;
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  theme: 'graphite',
  accent: 'red',
  density: 'comfortable',
  fontScale: 'standard',
  motion: 'system',
  contrast: 'normal',
};

const THEMES: readonly ThemeVariant[] = ['graphite', 'midnight', 'warm', 'light', 'system'];
const ACCENTS: readonly AccentColor[] = [
  'red',
  'indigo',
  'violet',
  'emerald',
  'amber',
  'rose',
  'sky',
  'steel',
];
const DENSITIES: readonly Density[] = ['comfortable', 'compact'];
const FONT_SCALES: readonly FontScale[] = ['small', 'standard', 'large'];
const MOTIONS: readonly MotionPreference[] = ['system', 'reduce', 'full'];
const CONTRASTS: readonly ContrastPreference[] = ['normal', 'high'];

const THEME_COLORS: Record<Exclude<ThemeVariant, 'system'>, string> = {
  graphite: '#08090c',
  midnight: '#05060a',
  warm: '#15110d',
  light: '#f4f5f7',
};

const LIGHT_BACKGROUND = '#f4f5f7';
const DARK_BACKGROUND = THEME_COLORS.graphite;

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

/** Gespeicherte Darstellung lesen; defekte Werte fallen einzeln auf Defaults zurück. */
export function readAppearance(): AppearanceSettings {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_APPEARANCE };
    const raw = localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (raw === null) return { ...DEFAULT_APPEARANCE };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return { ...DEFAULT_APPEARANCE };
    const record = parsed as Record<string, unknown>;
    return {
      theme: pick(record.theme, THEMES, DEFAULT_APPEARANCE.theme),
      accent: pick(record.accent, ACCENTS, DEFAULT_APPEARANCE.accent),
      density: pick(record.density, DENSITIES, DEFAULT_APPEARANCE.density),
      fontScale: pick(record.fontScale, FONT_SCALES, DEFAULT_APPEARANCE.fontScale),
      motion: pick(record.motion, MOTIONS, DEFAULT_APPEARANCE.motion),
      contrast: pick(record.contrast, CONTRASTS, DEFAULT_APPEARANCE.contrast),
    };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

/** Effektives Schema für Theme "System" (bzw. festes Hell/Dunkel). */
export function resolvedColorScheme(theme: ThemeVariant): ResolvedColorScheme {
  if (theme === 'light') return 'light';
  if (theme === 'system') {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia(SYSTEM_THEME_QUERY).matches ? 'light' : 'dark';
    }
    return 'dark';
  }
  return 'dark';
}

function themeColor(theme: ThemeVariant, resolved: ResolvedColorScheme): string {
  if (theme === 'system') {
    return resolved === 'light' ? LIGHT_BACKGROUND : DARK_BACKGROUND;
  }
  return THEME_COLORS[theme];
}

let lastAppliedSettings: AppearanceSettings | null = null;
let systemMediaQuery: MediaQueryList | null = null;
let systemMediaListener: (() => void) | null = null;
let systemListenerMode: 'event' | 'legacy' | null = null;

function attachSystemListener(): void {
  if (
    systemMediaQuery !== null ||
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return;
  }
  const query = window.matchMedia(SYSTEM_THEME_QUERY);
  const listener = (): void => {
    if (lastAppliedSettings?.theme === 'system') applyAppearance(lastAppliedSettings);
  };
  systemMediaQuery = query;
  systemMediaListener = listener;
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', listener);
    systemListenerMode = 'event';
  } else if (typeof query.addListener === 'function') {
    query.addListener(listener);
    systemListenerMode = 'legacy';
  }
}

function detachSystemListener(): void {
  if (systemMediaQuery === null || systemMediaListener === null) return;
  if (systemListenerMode === 'event') {
    systemMediaQuery.removeEventListener?.('change', systemMediaListener);
  } else if (systemListenerMode === 'legacy') {
    systemMediaQuery.removeListener?.(systemMediaListener);
  }
  systemMediaQuery = null;
  systemMediaListener = null;
  systemListenerMode = null;
}

/** Einstellungen auf `<html>` anwenden (idempotent, ohne Persistenz). */
export function applyAppearance(settings: AppearanceSettings): void {
  if (typeof document === 'undefined') {
    lastAppliedSettings = { ...settings };
    return;
  }
  const root = document.documentElement;
  const resolved = resolvedColorScheme(settings.theme);
  lastAppliedSettings = { ...settings };

  root.dataset.theme = settings.theme;
  root.dataset.themeResolved = resolved;
  root.dataset.accent = settings.accent;
  root.dataset.density = settings.density;
  root.dataset.fontscale = settings.fontScale;
  root.dataset.motion = settings.motion;
  root.dataset.contrast = settings.contrast;
  // Native Controls/Scrollbars passend zum effektiven Schema.
  root.style.colorScheme = resolved;
  root.classList.toggle('dark', resolved === 'dark');
  root.classList.toggle('light', resolved === 'light');

  if (settings.theme === 'system') attachSystemListener();
  else detachSystemListener();

  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', themeColor(settings.theme, resolved));
}

/** Einstellungen speichern und sofort anwenden. */
export function writeAppearance(settings: AppearanceSettings): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(settings));
    }
  } catch {
    // Privater Modus: Darstellung gilt für die Sitzung, ohne Persistenz.
  }
  applyAppearance(settings);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(APPEARANCE_EVENT));
  }
}

/** Teil-Update: aktuelle Werte lesen, patchen, speichern, anwenden. */
export function updateAppearance(patch: Partial<AppearanceSettings>): AppearanceSettings {
  const next: AppearanceSettings = { ...readAppearance(), ...patch };
  writeAppearance(next);
  return next;
}

/** Auf Defaults zurück; persistiert und wendet sofort an. */
export function resetAppearance(): AppearanceSettings {
  const next = { ...DEFAULT_APPEARANCE };
  writeAppearance(next);
  return next;
}

/** Beim App-Start vor dem ersten Render aufrufen. */
export function initAppearance(): AppearanceSettings {
  const settings = readAppearance();
  applyAppearance(settings);
  return settings;
}
