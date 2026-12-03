import { describe, expect, it } from 'vitest';
import { resolveApiBaseUrl } from '../src/lib/client';

describe('resolveApiBaseUrl', () => {
  it('Dev → relativer Pfad (Vite-Proxy)', () => {
    expect(resolveApiBaseUrl({ isTauri: false, isDev: true })).toBe('/api/v1');
  });

  it('Dev + Tauri → relativ, weil Dev über den Proxy läuft', () => {
    expect(resolveApiBaseUrl({ isTauri: true, isDev: true })).toBe('/api/v1');
  });

  it('Prod + Tauri + VITE_API_URL → konfigurierte absolute URL', () => {
    expect(
      resolveApiBaseUrl({ isTauri: true, isDev: false, envUrl: 'https://nexus.example.com/api/v1' }),
    ).toBe('https://nexus.example.com/api/v1');
  });

  it('Prod + Tauri ohne VITE_API_URL → lokaler Default', () => {
    expect(resolveApiBaseUrl({ isTauri: true, isDev: false })).toBe('http://localhost:8080/api/v1');
    expect(resolveApiBaseUrl({ isTauri: true, isDev: false, envUrl: '   ' })).toBe(
      'http://localhost:8080/api/v1',
    );
  });

  it('Prod + Web (kein Tauri) → relativ (gleiche Origin)', () => {
    expect(resolveApiBaseUrl({ isTauri: false, isDev: false })).toBe('/api/v1');
    expect(resolveApiBaseUrl({ isTauri: false, isDev: false, envUrl: 'https://ignored/api/v1' })).toBe('/api/v1');
  });
});
