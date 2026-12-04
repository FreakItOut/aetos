// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PREFERENCES,
  PREFERENCES_STORAGE_KEY,
  applyPreferences,
  confirmAction,
  loadPreferences,
  normalizePreferences,
  savePreferences,
  type Preferences,
} from './preferences';

beforeEach(() => {
  window.localStorage.clear();
  applyPreferences(DEFAULT_PREFERENCES);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Darstellungs-Einstellungen', () => {
  it('liefert Defaults ohne gespeicherte Werte', () => {
    expect(loadPreferences()).toEqual(DEFAULT_PREFERENCES);
  });

  it('fällt bei beschädigten oder unbekannten Werten sicher auf Defaults zurück', () => {
    window.localStorage.setItem(PREFERENCES_STORAGE_KEY, '{kein json');
    expect(loadPreferences()).toEqual(DEFAULT_PREFERENCES);

    expect(
      normalizePreferences({
        theme: 'neon',
        accent: 'pink',
        density: 'mini',
        fontScale: 'riesig',
        defaultLogLines: 42,
        autoRefreshSeconds: 7,
      }),
    ).toEqual(DEFAULT_PREFERENCES);
  });

  it('migriert den alten Indigo-Akzent auf Signalrot und akzeptiert das helle Theme', () => {
    const migrated = normalizePreferences({ accent: 'indigo', theme: 'light' });

    expect(migrated.accent).toBe('signal');
    expect(migrated.theme).toBe('light');
    expect(DEFAULT_PREFERENCES.accent).toBe('signal');
  });

  it('speichert und lädt Einstellungen verlustfrei', () => {
    const preferences: Preferences = {
      ...DEFAULT_PREFERENCES,
      theme: 'midnight',
      accent: 'teal',
      density: 'compact',
      fontScale: 'large',
      reduceMotion: true,
      highContrast: true,
      confirmDestructive: false,
      defaultLogLines: 500,
      autoRefreshSeconds: 60,
      sounds: true,
    };
    savePreferences(preferences);
    expect(loadPreferences()).toEqual(preferences);
    expect(JSON.parse(window.localStorage.getItem(PREFERENCES_STORAGE_KEY) ?? '{}')).toEqual(
      preferences,
    );
  });

  it('wendet Theme, Akzent, Dichte, Schrift und Kontrast auf das Dokument an', () => {
    applyPreferences({
      ...DEFAULT_PREFERENCES,
      theme: 'warm',
      accent: 'amber',
      density: 'compact',
      fontScale: 'small',
      reduceMotion: true,
      highContrast: true,
    });

    const dataset = document.documentElement.dataset;
    expect(dataset.theme).toBe('warm');
    expect(dataset.accent).toBe('amber');
    expect(dataset.density).toBe('compact');
    expect(dataset.fontScale).toBe('small');
    expect(dataset.motion).toBe('reduce');
    expect(dataset.contrast).toBe('high');

    applyPreferences(DEFAULT_PREFERENCES);
    expect(document.documentElement.dataset.theme).toBe('graphite');
    expect(document.documentElement.dataset.motion).toBe('full');
    expect(document.documentElement.dataset.contrast).toBe('normal');
  });
});

describe('Bestätigung vor destruktiven Aktionen', () => {
  it('fragt nur nach, wenn die Einstellung aktiv ist', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);

    expect(confirmAction({ ...DEFAULT_PREFERENCES, confirmDestructive: false }, 'Wirklich?')).toBe(
      true,
    );
    expect(confirm).not.toHaveBeenCalled();

    expect(confirmAction({ ...DEFAULT_PREFERENCES, confirmDestructive: true }, 'Wirklich?')).toBe(
      true,
    );
    expect(confirm).toHaveBeenCalledWith('Wirklich?');
  });

  it('respektiert eine Ablehnung im Dialog', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(confirmAction({ ...DEFAULT_PREFERENCES, confirmDestructive: true }, 'Wirklich?')).toBe(
      false,
    );
  });
});
