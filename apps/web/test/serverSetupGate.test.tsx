// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { ServerSetupGate } from '../src/components/ServerSetupGate';
import { setServerUrl } from '../src/lib/server-url';

function setTauriMarker(name: '__TAURI_INTERNALS__' | '__TAURI__', present: boolean): void {
  const target = window as unknown as Record<string, unknown>;
  if (present) {
    target[name] = {};
  } else {
    delete target[name];
  }
}

function renderGate(): void {
  render(
    <I18nProvider>
      <ServerSetupGate>
        <div data-testid="app-content">App</div>
      </ServerSetupGate>
    </I18nProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubEnv('VITE_API_URL', '');
  // Vitest läuft im Dev-Modus; die Sperrseite gilt nur im Release-Build.
  vi.stubEnv('DEV', false);
});

afterEach(() => {
  setTauriMarker('__TAURI_INTERNALS__', false);
  setTauriMarker('__TAURI__', false);
  vi.unstubAllEnvs();
  window.localStorage.clear();
});

describe('ServerSetupGate', () => {
  it('Web-Laufzeit: rendert die App ohne Sperrseite', () => {
    renderGate();

    expect(screen.getByTestId('app-content')).toBeTruthy();
    expect(screen.queryByTestId('server-setup-gate')).toBeNull();
  });

  it('Desktop ohne Server-URL: zeigt die Sperrseite und keine App', () => {
    setTauriMarker('__TAURI_INTERNALS__', true);
    renderGate();

    expect(screen.getByTestId('server-setup-gate')).toBeTruthy();
    expect(screen.queryByTestId('app-content')).toBeNull();
    expect(document.body.textContent).toContain('Mit Server verbinden');
    expect(screen.getByTestId('server-url-input')).toBeTruthy();
    expect(screen.getByTestId('server-url-save').textContent).toContain(
      'Verbinden und fortfahren',
    );
    // Auf der Sperrseite gibt es weder Zurücksetzen noch Schließen.
    expect(screen.queryByTestId('server-url-reset')).toBeNull();
    expect(screen.queryByTestId('server-url-open')).toBeNull();
  });

  it('verschwindet, sobald eine Server-URL gespeichert ist', () => {
    setTauriMarker('__TAURI_INTERNALS__', true);
    renderGate();
    expect(screen.getByTestId('server-setup-gate')).toBeTruthy();

    // `setServerUrl` dispatcht SERVER_CHANGED_EVENT → Gate berechnet neu.
    act(() => {
      setServerUrl('https://chat.example.com');
    });

    expect(screen.queryByTestId('server-setup-gate')).toBeNull();
    expect(screen.getByTestId('app-content')).toBeTruthy();
  });
});
