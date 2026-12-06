// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/install', () => ({
  getOrCreateInstallId: () => 'install-test-id',
}));

import type { ApiClient } from '@nexus/sdk';
import { apiClient, apiClientOptions, createApiClient } from '../src/lib/client';
import { SERVER_URL_STORAGE_KEY } from '../src/lib/server-url';

describe('apiClient Installations-ID', () => {
  it('übergibt deviceInstallId an den ApiClient-Konstruktor', () => {
    const seen: unknown[] = [];
    class FakeApiClient {
      constructor(options: unknown) {
        seen.push(options);
      }
    }

    const created = createApiClient(FakeApiClient as unknown as typeof ApiClient);

    expect(created).toBeInstanceOf(FakeApiClient);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ deviceInstallId: 'install-test-id' });
  });

  it('der gemeinsame apiClient existiert und nutzt dieselben Optionen', () => {
    expect(apiClient).toBeTruthy();
    const options = apiClientOptions();
    expect(options.deviceInstallId).toBe('install-test-id');
    expect(typeof options.deviceName).toBe('string');
    expect(options.devicePlatform).toBe('web');
    expect(typeof options.onSessionExpired).toBe('function');
  });

  it('der Konstruktor erhält die gespeicherte Laufzeit-Server-URL', () => {
    window.localStorage.setItem(SERVER_URL_STORAGE_KEY, 'https://self.example.com/api/v1');
    try {
      const seen: Array<{ baseUrl?: string }> = [];
      class FakeApiClient {
        constructor(options: { baseUrl?: string }) {
          seen.push(options);
        }
      }

      createApiClient(FakeApiClient as unknown as typeof ApiClient);

      expect(seen[0]?.baseUrl).toBe('https://self.example.com/api/v1');
    } finally {
      window.localStorage.removeItem(SERVER_URL_STORAGE_KEY);
    }
  });

  it('initialisiert den gemeinsamen Client bei nexus:server-changed neu', () => {
    const before = apiClient;
    window.dispatchEvent(new Event('nexus:server-changed'));
    expect(apiClient).not.toBe(before);
  });

  it('meldet nach erfolgreichem Token-Refresh nexus:auth-refreshed (Outbox wecken)', async () => {
    class RefreshApiClient {
      refreshCalls = 0;
      async refresh(): Promise<{ ok: true }> {
        this.refreshCalls += 1;
        return { ok: true };
      }
    }
    const created = createApiClient(
      RefreshApiClient as unknown as typeof ApiClient,
    ) as unknown as { refresh(): Promise<unknown> };

    const seen: string[] = [];
    const listener = (): void => {
      seen.push('refreshed');
    };
    window.addEventListener('nexus:auth-refreshed', listener);
    try {
      await created.refresh();
    } finally {
      window.removeEventListener('nexus:auth-refreshed', listener);
    }

    expect(seen).toEqual(['refreshed']);
  });

  it('meldet kein auth-refreshed, wenn der Refresh scheitert', async () => {
    class FailingApiClient {
      async refresh(): Promise<never> {
        throw new Error('keine Session');
      }
    }
    const created = createApiClient(
      FailingApiClient as unknown as typeof ApiClient,
    ) as unknown as { refresh(): Promise<unknown> };

    const seen: string[] = [];
    const listener = (): void => {
      seen.push('refreshed');
    };
    window.addEventListener('nexus:auth-refreshed', listener);
    try {
      await expect(created.refresh()).rejects.toThrow('keine Session');
    } finally {
      window.removeEventListener('nexus:auth-refreshed', listener);
    }

    expect(seen).toEqual([]);
  });
});
