// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { AppearanceSettings } from '../src/components/AppearanceSettings';
import {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_APPEARANCE,
  applyAppearance,
  readAppearance,
  resetAppearance,
  updateAppearance,
} from '../src/lib/appearance';

beforeEach(() => {
  localStorage.clear();
  applyAppearance(DEFAULT_APPEARANCE);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  applyAppearance(DEFAULT_APPEARANCE);
  vi.unstubAllGlobals();
});

/** Minimaler MediaQueryList-Mock für den System-Theme-Test. */
function mockSystemPreference(initialLight: boolean): {
  setLight: (light: boolean) => void;
} {
  let matches = initialLight;
  const listeners = new Set<() => void>();
  const media = {
    get matches() {
      return matches;
    },
    media: '(prefers-color-scheme: light)',
    onchange: null,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    addListener: (listener: () => void) => listeners.add(listener),
    removeListener: (listener: () => void) => listeners.delete(listener),
    dispatchEvent: () => true,
  };
  vi.stubGlobal('matchMedia', () => media);
  return {
    setLight(light: boolean): void {
      matches = light;
      for (const listener of listeners) listener();
    },
  };
}

describe('Darstellung: Persistenz und Anwendung', () => {
  it('liefert ohne gespeicherte Werte die Defaults', () => {
    expect(readAppearance()).toEqual(DEFAULT_APPEARANCE);
  });

  it('liest gespeicherte Werte und setzt die data-Attribute auf <html>', () => {
    localStorage.setItem(
      APPEARANCE_STORAGE_KEY,
      JSON.stringify({
        theme: 'warm',
        accent: 'amber',
        density: 'compact',
        fontScale: 'large',
        motion: 'reduce',
        contrast: 'high',
      }),
    );

    const settings = readAppearance();
    applyAppearance(settings);

    const root = document.documentElement;
    expect(root.dataset.theme).toBe('warm');
    expect(root.dataset.accent).toBe('amber');
    expect(root.dataset.density).toBe('compact');
    expect(root.dataset.fontscale).toBe('large');
    expect(root.dataset.motion).toBe('reduce');
    expect(root.dataset.contrast).toBe('high');
    expect(root.style.colorScheme).toBe('dark');
  });

  it('fällt bei defektem JSON und unbekannten Werten auf Defaults zurück', () => {
    localStorage.setItem(APPEARANCE_STORAGE_KEY, '{kaputt');
    expect(readAppearance()).toEqual(DEFAULT_APPEARANCE);

    localStorage.setItem(
      APPEARANCE_STORAGE_KEY,
      JSON.stringify({ theme: 'neon', accent: 'pink', density: 'riesig' }),
    );
    expect(readAppearance()).toEqual(DEFAULT_APPEARANCE);
  });

  it('update/reset schreiben und wenden sofort an', () => {
    const next = updateAppearance({ theme: 'midnight', accent: 'sky' });
    expect(next.theme).toBe('midnight');
    expect(document.documentElement.dataset.theme).toBe('midnight');
    expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) ?? '{}').accent).toBe('sky');

    resetAppearance();
    expect(document.documentElement.dataset.theme).toBe('graphite');
    expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) ?? '{}')).toEqual(
      DEFAULT_APPEARANCE,
    );
  });

  it('Hell setzt data-theme, color-scheme und persistiert die Auswahl', () => {
    const next = updateAppearance({ theme: 'light' });
    const root = document.documentElement;

    expect(next.theme).toBe('light');
    expect(root.dataset.theme).toBe('light');
    expect(root.dataset.themeResolved).toBe('light');
    expect(root.style.colorScheme).toBe('light');
    expect(root.classList.contains('light')).toBe(true);
    expect(root.classList.contains('dark')).toBe(false);
    expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) ?? '{}').theme).toBe('light');
    expect(readAppearance().theme).toBe('light');
  });

  it('System folgt prefers-color-scheme live', () => {
    const system = mockSystemPreference(false);
    updateAppearance({ theme: 'system' });

    const root = document.documentElement;
    expect(root.dataset.theme).toBe('system');
    expect(root.dataset.themeResolved).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');

    system.setLight(true);
    expect(root.dataset.themeResolved).toBe('light');
    expect(root.style.colorScheme).toBe('light');
    expect(root.classList.contains('light')).toBe(true);

    system.setLight(false);
    expect(root.dataset.themeResolved).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
  });
});

describe('Darstellung: Einstellungen-UI', () => {
  function renderAppearance(): void {
    render(
      <I18nProvider>
        <AppearanceSettings />
      </I18nProvider>,
    );
  }

  it('Theme, Akzent, Dichte, Schriftgröße, Bewegung und Kontrast wirken sofort', () => {
    renderAppearance();

    fireEvent.click(screen.getByTestId('appearance-theme-midnight'));
    expect(document.documentElement.dataset.theme).toBe('midnight');

    fireEvent.click(screen.getByTestId('appearance-accent-emerald'));
    expect(document.documentElement.dataset.accent).toBe('emerald');

    fireEvent.click(screen.getByTestId('appearance-density-compact'));
    expect(document.documentElement.dataset.density).toBe('compact');

    fireEvent.click(screen.getByTestId('appearance-fontscale-large'));
    expect(document.documentElement.dataset.fontscale).toBe('large');

    fireEvent.click(screen.getByTestId('appearance-motion-reduce'));
    expect(document.documentElement.dataset.motion).toBe('reduce');

    fireEvent.click(screen.getByTestId('appearance-contrast-high'));
    expect(document.documentElement.dataset.contrast).toBe('high');

    const stored = JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) ?? '{}');
    expect(stored).toMatchObject({
      theme: 'midnight',
      accent: 'emerald',
      density: 'compact',
      fontScale: 'large',
      motion: 'reduce',
      contrast: 'high',
    });
    expect(readAppearance().theme).toBe('midnight');
  });

  it('markiert die aktive Auswahl und ist per Tastatur fokussierbar', () => {
    renderAppearance();
    const option = screen.getByTestId('appearance-theme-warm');

    option.focus();
    expect(document.activeElement).toBe(option);
    expect(option.getAttribute('aria-pressed')).toBe('false');
    expect(option.className).toContain('focus-ring');

    fireEvent.click(option);
    expect(option.getAttribute('aria-pressed')).toBe('true');
    expect(document.documentElement.dataset.theme).toBe('warm');
  });

  it('bietet Hell und System in der Theme-Auswahl an', () => {
    renderAppearance();

    fireEvent.click(screen.getByTestId('appearance-theme-light'));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(screen.getByTestId('appearance-theme-light').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('appearance-theme-system'));
    expect(document.documentElement.dataset.theme).toBe('system');
    expect(screen.getByTestId('appearance-theme-system').getAttribute('aria-pressed')).toBe('true');
    expect(readAppearance().theme).toBe('system');
  });

  it('setzt alle Werte über „Zurücksetzen" zurück', () => {
    renderAppearance();
    fireEvent.click(screen.getByTestId('appearance-theme-warm'));
    fireEvent.click(screen.getByTestId('appearance-accent-rose'));
    expect(document.documentElement.dataset.theme).toBe('warm');

    fireEvent.click(screen.getByTestId('appearance-reset'));

    expect(document.documentElement.dataset.theme).toBe('graphite');
    expect(document.documentElement.dataset.accent).toBe('indigo');
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).toBe(
      JSON.stringify(DEFAULT_APPEARANCE),
    );
  });
});
