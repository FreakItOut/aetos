// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SERVER_CHANGED_EVENT,
  SERVER_URL_STORAGE_KEY,
  clearServerUrl,
  displayServerUrl,
  getBuildDefaultServerUrl,
  getServerUrl,
  getServerUrlSource,
  getStoredServerUrl,
  healthCheckUrl,
  normalizeServerUrl,
  setServerUrl,
} from '../src/lib/server-url';

describe('normalizeServerUrl', () => {
  it('ergänzt /api/v1 an einer Origin', () => {
    expect(normalizeServerUrl('https://nexus.example.com')).toBe(
      'https://nexus.example.com/api/v1',
    );
    expect(normalizeServerUrl('https://nexus.example.com:8443')).toBe(
      'https://nexus.example.com:8443/api/v1',
    );
  });

  it('akzeptiert bereits vollständige API-URLs und entfernt Trailing Slashes', () => {
    expect(normalizeServerUrl('https://nexus.example.com/api/v1')).toBe(
      'https://nexus.example.com/api/v1',
    );
    expect(normalizeServerUrl('https://nexus.example.com/api/v1/')).toBe(
      'https://nexus.example.com/api/v1',
    );
    expect(normalizeServerUrl('  https://nexus.example.com/  ')).toBe(
      'https://nexus.example.com/api/v1',
    );
  });

  it('erlaubt http nur für Loopback-Hosts', () => {
    expect(normalizeServerUrl('http://localhost:8080')).toBe('http://localhost:8080/api/v1');
    expect(normalizeServerUrl('http://127.0.0.1:8080/api/v1')).toBe('http://127.0.0.1:8080/api/v1');
    expect(normalizeServerUrl('http://[::1]:8080')).toBe('http://[::1]:8080/api/v1');
  });

  it('lehnt http auf entfernten Hosts ab', () => {
    expect(normalizeServerUrl('http://nexus.example.com')).toBeNull();
    expect(normalizeServerUrl('http://192.168.1.10:8080')).toBeNull();
  });

  it('lehnt ungültige Eingaben ab', () => {
    expect(normalizeServerUrl('')).toBeNull();
    expect(normalizeServerUrl('   ')).toBeNull();
    expect(normalizeServerUrl('nexus.example.com')).toBeNull();
    expect(normalizeServerUrl('ftp://nexus.example.com')).toBeNull();
    expect(normalizeServerUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeServerUrl('https://user:pass@nexus.example.com')).toBeNull();
    expect(normalizeServerUrl('https://nexus.example.com/?x=1')).toBeNull();
  });

  it('behält einen Pfad-Präfix vor /api/v1', () => {
    expect(normalizeServerUrl('https://host.example.com/nexus')).toBe(
      'https://host.example.com/nexus/api/v1',
    );
  });
});

describe('Server-URL-Speicher', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.stubEnv('VITE_API_URL', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    window.localStorage.clear();
  });

  it('fällt ohne Speicher und ohne Build-Default auf same-origin /api/v1 zurück', () => {
    expect(getStoredServerUrl()).toBeNull();
    expect(getBuildDefaultServerUrl()).toBeNull();
    expect(getServerUrl()).toBe('/api/v1');
    expect(getServerUrlSource()).toBe('same-origin');
  });

  it('nutzt VITE_API_URL als Build-Default', () => {
    vi.stubEnv('VITE_API_URL', 'https://build.example.com');
    expect(getBuildDefaultServerUrl()).toBe('https://build.example.com/api/v1');
    expect(getServerUrl()).toBe('https://build.example.com/api/v1');
    expect(getServerUrlSource()).toBe('build');
  });

  it('gespeicherte URL gewinnt und wird normalisiert abgelegt', () => {
    setServerUrl('https://self.example.com/');
    expect(window.localStorage.getItem(SERVER_URL_STORAGE_KEY)).toBe(
      'https://self.example.com/api/v1',
    );
    expect(getServerUrl()).toBe('https://self.example.com/api/v1');
    expect(getServerUrlSource()).toBe('stored');
  });

  it('ignoriert ungültige Eingaben beim Speichern', () => {
    setServerUrl('ftp://nope');
    expect(window.localStorage.getItem(SERVER_URL_STORAGE_KEY)).toBeNull();
  });

  it('dispatcht nexus:server-changed bei set und clear', () => {
    const listener = vi.fn();
    window.addEventListener(SERVER_CHANGED_EVENT, listener);

    setServerUrl('https://self.example.com');
    expect(listener).toHaveBeenCalledTimes(1);

    clearServerUrl();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(window.localStorage.getItem(SERVER_URL_STORAGE_KEY)).toBeNull();

    window.removeEventListener(SERVER_CHANGED_EVENT, listener);
  });
});

describe('Hilfsfunktionen', () => {
  it('healthCheckUrl zeigt an die Server-Wurzel', () => {
    expect(healthCheckUrl('https://nexus.example.com/api/v1')).toBe(
      'https://nexus.example.com/healthz',
    );
    expect(healthCheckUrl('https://nexus.example.com/nexus/api/v1')).toBe(
      'https://nexus.example.com/nexus/healthz',
    );
    expect(healthCheckUrl('/api/v1')).toBe(`${window.location.origin}/healthz`);
  });

  it('displayServerUrl macht relative Pfade absolut', () => {
    expect(displayServerUrl('https://nexus.example.com/api/v1')).toBe(
      'https://nexus.example.com/api/v1',
    );
    expect(displayServerUrl('/api/v1')).toBe(`${window.location.origin}/api/v1`);
  });
});
