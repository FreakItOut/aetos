// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ logout: vi.fn(async () => undefined) }));
const install = vi.hoisted(() => ({ resetInstallId: vi.fn(() => 'new-install-id') }));

vi.mock('@nexus/sdk', () => ({
  NexusE2EE: { create: vi.fn() },
}));

vi.mock('../src/lib/client', () => ({
  apiClient: client,
  SESSION_EXPIRED_EVENT: 'nexus:session-expired',
}));

vi.mock('../src/lib/install', () => install);

vi.mock('@nexus/crypto', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, deriveMasterKeyFromPassphrase: vi.fn(async () => new Uint8Array(32)) };
});

import { E2EE_SALT_STORAGE_KEY, resetLocalE2EE } from '../src/lib/e2ee';

beforeEach(() => {
  client.logout.mockReset();
  client.logout.mockResolvedValue(undefined);
  install.resetInstallId.mockClear();
  localStorage.clear();
});

describe('resetLocalE2EE – Installation/Sitzung', () => {
  it('rotiert die Install-ID, loggt aus und entfernt den Salt', async () => {
    localStorage.setItem(E2EE_SALT_STORAGE_KEY, 'salt');

    await resetLocalE2EE();

    expect(install.resetInstallId).toHaveBeenCalledTimes(1);
    expect(client.logout).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(E2EE_SALT_STORAGE_KEY)).toBeNull();
  });

  it('Logout-Fehler blockiert den Reset nicht (best effort)', async () => {
    localStorage.setItem(E2EE_SALT_STORAGE_KEY, 'salt');
    client.logout.mockRejectedValueOnce(new Error('offline'));

    await expect(resetLocalE2EE()).resolves.toBeUndefined();
    expect(install.resetInstallId).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(E2EE_SALT_STORAGE_KEY)).toBeNull();
  });
});
