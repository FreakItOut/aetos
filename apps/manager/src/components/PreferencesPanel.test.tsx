// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PreferencesPanel } from './PreferencesPanel';
import {
  DEFAULT_PREFERENCES,
  PREFERENCES_STORAGE_KEY,
  PreferencesProvider,
  applyPreferences,
  loadPreferences,
} from '../lib/preferences';

function renderPanel(): void {
  render(
    <PreferencesProvider>
      <PreferencesPanel />
    </PreferencesProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  applyPreferences(DEFAULT_PREFERENCES);
});

describe('Einstellungen – Darstellung', () => {
  it('startet mit Signalrot und bietet das helle Theme an', async () => {
    renderPanel();

    expect((screen.getByTestId('settings-accent') as HTMLSelectElement).value).toBe('signal');

    fireEvent.change(screen.getByTestId('settings-theme'), {
      target: { value: 'light' },
    });

    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe('light');
      expect(document.documentElement.dataset.accent).toBe('signal');
    });
  });

  it('übernimmt Theme, Akzent, Dichte und Schriftgröße sofort und persistiert sie', async () => {
    renderPanel();

    fireEvent.change(screen.getByTestId('settings-theme'), {
      target: { value: 'midnight' },
    });
    fireEvent.change(screen.getByTestId('settings-accent'), {
      target: { value: 'teal' },
    });
    fireEvent.change(screen.getByTestId('settings-density'), {
      target: { value: 'compact' },
    });
    fireEvent.change(screen.getByTestId('settings-font-scale'), {
      target: { value: 'large' },
    });

    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe('midnight');
      expect(document.documentElement.dataset.accent).toBe('teal');
      expect(document.documentElement.dataset.density).toBe('compact');
      expect(document.documentElement.dataset.fontScale).toBe('large');
    });

    const stored = loadPreferences();
    expect(stored).toMatchObject({
      theme: 'midnight',
      accent: 'teal',
      density: 'compact',
      fontScale: 'large',
    });
  });

  it('schaltet Bewegung und hohen Kontrast um', async () => {
    renderPanel();

    fireEvent.click(screen.getByTestId('settings-reduce-motion'));
    fireEvent.click(screen.getByTestId('settings-high-contrast'));

    await waitFor(() => {
      expect(document.documentElement.dataset.motion).toBe('reduce');
      expect(document.documentElement.dataset.contrast).toBe('high');
    });
    expect(loadPreferences().reduceMotion).toBe(true);
    expect(loadPreferences().highContrast).toBe(true);
  });
});

describe('Einstellungen – Verhalten', () => {
  it('persistiert den Bestätigungs-Schalter', async () => {
    renderPanel();

    const toggle = screen.getByTestId('settings-confirm-destructive') as HTMLInputElement;
    expect(toggle.checked).toBe(true);

    fireEvent.click(toggle);

    await waitFor(() => expect(loadPreferences().confirmDestructive).toBe(false));
    expect(toggle.checked).toBe(false);

    const raw = JSON.parse(window.localStorage.getItem(PREFERENCES_STORAGE_KEY) ?? '{}');
    expect(raw.confirmDestructive).toBe(false);
  });

  it('übernimmt die Standard-Zeilenanzahl für Logs', async () => {
    renderPanel();

    fireEvent.change(screen.getByTestId('settings-default-log-lines'), {
      target: { value: '500' },
    });

    await waitFor(() => expect(loadPreferences().defaultLogLines).toBe(500));
    expect((screen.getByTestId('settings-default-log-lines') as HTMLSelectElement).value).toBe(
      '500',
    );
  });

  it('übernimmt das Auto-Refresh-Intervall und die Ton-Einstellung', async () => {
    renderPanel();

    fireEvent.change(screen.getByTestId('settings-auto-refresh'), {
      target: { value: '15' },
    });
    fireEvent.click(screen.getByTestId('settings-sounds'));

    await waitFor(() => {
      expect(loadPreferences().autoRefreshSeconds).toBe(15);
      expect(loadPreferences().sounds).toBe(true);
    });
  });
});
