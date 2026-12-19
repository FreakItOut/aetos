// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isServerConfigured,
  isServerSetupRequired,
  setServerUrl,
} from '../src/lib/server-url';

/** Setzt/entfernt einen Tauri-Marker genau so, wie die Erkennung ihn sucht. */
function setTauriMarker(name: '__TAURI_INTERNALS__' | '__TAURI__', present: boolean): void {
  const target = window as unknown as Record<string, unknown>;
  if (present) {
    target[name] = {};
  } else {
    delete target[name];
  }
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubEnv('VITE_API_URL', '');
  // Vitest läuft im Dev-Modus; für die Produktions-Regel explizit aus.
  vi.stubEnv('DEV', false);
});

afterEach(() => {
  setTauriMarker('__TAURI_INTERNALS__', false);
  setTauriMarker('__TAURI__', false);
  vi.unstubAllEnvs();
  window.localStorage.clear();
});

describe('isServerSetupRequired', () => {
  it('Web-Laufzeit: keine Einrichtung nötig (same-origin)', () => {
    expect(isServerSetupRequired()).toBe(false);
  });

  it('Desktop ohne gespeicherte und ohne eingebackene URL: Einrichtung nötig', () => {
    setTauriMarker('__TAURI_INTERNALS__', true);

    expect(isServerSetupRequired()).toBe(true);
  });

  it('Desktop erkennt auch den älteren __TAURI__-Marker', () => {
    setTauriMarker('__TAURI__', true);

    expect(isServerSetupRequired()).toBe(true);
  });

  it('Desktop mit gespeicherter URL: keine Einrichtung', () => {
    setTauriMarker('__TAURI_INTERNALS__', true);
    setServerUrl('https://chat.example.com');

    expect(isServerSetupRequired()).toBe(false);
  });

  it('Desktop mit Build-Default (VITE_API_URL): keine Einrichtung', () => {
    setTauriMarker('__TAURI_INTERNALS__', true);
    vi.stubEnv('VITE_API_URL', 'https://build.example.com');

    expect(isServerSetupRequired()).toBe(false);
  });

  it('Dev-Modus: keine Einrichtung', () => {
    setTauriMarker('__TAURI_INTERNALS__', true);
    vi.stubEnv('DEV', true);

    expect(isServerSetupRequired()).toBe(false);
  });
});

describe('isServerConfigured', () => {
  it('Web-Laufzeit: same-origin gilt als konfiguriert', () => {
    expect(isServerConfigured()).toBe(true);
  });

  it('Desktop-Release ohne URL: nicht konfiguriert', () => {
    setTauriMarker('__TAURI_INTERNALS__', true);
    expect(isServerConfigured()).toBe(false);
  });

  it('Desktop mit gespeicherter URL oder Build-Default: konfiguriert', () => {
    setTauriMarker('__TAURI_INTERNALS__', true);
    setServerUrl('https://chat.example.com');
    expect(isServerConfigured()).toBe(true);

    window.localStorage.clear();
    vi.stubEnv('VITE_API_URL', 'https://build.example.com');
    expect(isServerConfigured()).toBe(true);
  });

  it('Desktop-Dev-Modus: wie isServerSetupRequired konfiguriert', () => {
    setTauriMarker('__TAURI_INTERNALS__', true);
    vi.stubEnv('DEV', true);
    expect(isServerSetupRequired()).toBe(false);
    expect(isServerConfigured()).toBe(true);
  });
});
