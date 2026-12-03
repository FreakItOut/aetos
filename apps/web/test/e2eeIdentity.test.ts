// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({ create: vi.fn() }));
const client = vi.hoisted(() => ({
  currentDeviceId: 'old-device' as string | null,
  logout: vi.fn(async () => undefined),
  revokeDevice: vi.fn(async () => undefined),
}));
const install = vi.hoisted(() => ({ resetInstallId: vi.fn(() => 'new-install-id') }));

vi.mock('@nexus/sdk', () => ({ NexusE2EE: { create: sdk.create } }));

vi.mock('../src/lib/client', () => ({
  apiClient: client,
  SESSION_EXPIRED_EVENT: 'nexus:session-expired',
}));

vi.mock('../src/lib/install', () => install);

vi.mock('@nexus/crypto', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, deriveMasterKeyFromPassphrase: vi.fn(async () => new Uint8Array(32)) };
});

import {
  E2EE_IDENTITY_STORAGE_KEY,
  E2EE_SALT_STORAGE_KEY,
  E2EEIdentityChangedError,
  IDENTITY_CHANGED_MESSAGE,
  lockE2EE,
  resetLocalE2EE,
  setupE2EE,
  unlockE2EE,
} from '../src/lib/e2ee';

function fakeInstance(fingerprint: string | null) {
  return {
    identityFingerprint: fingerprint,
    bootstrap: vi.fn(async () => ({ identityFingerprint: fingerprint ?? 'fp-boot', oneTimePrekeysAvailable: 5 })),
    lock: vi.fn(),
  };
}

beforeEach(() => {
  lockE2EE();
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
  sdk.create.mockReset();
  client.currentDeviceId = 'old-device';
  client.logout.mockReset();
  client.logout.mockResolvedValue(undefined);
  client.revokeDevice.mockReset();
  client.revokeDevice.mockResolvedValue(undefined);
  install.resetInstallId.mockClear();
});

describe('E2EE-Identitäts-Fingerprint', () => {
  it('erstes Setup speichert den Fingerprint (keine Rotation)', async () => {
    const instance = fakeInstance('fp-1');
    sdk.create.mockResolvedValueOnce(instance);

    await setupE2EE('correct horse battery');

    expect(instance.bootstrap).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(E2EE_IDENTITY_STORAGE_KEY)).toBe('fp-1');
    expect(install.resetInstallId).not.toHaveBeenCalled();
    expect(client.logout).not.toHaveBeenCalled();
    expect(client.revokeDevice).not.toHaveBeenCalled();
  });

  it('Unlock mit gleichem Fingerprint: kein Fehler, keine Rotation', async () => {
    sdk.create.mockResolvedValueOnce(fakeInstance('fp-1'));
    await setupE2EE('correct horse battery');

    const instance = fakeInstance('fp-1');
    sdk.create.mockResolvedValueOnce(instance);
    await expect(unlockE2EE('correct horse battery')).resolves.toBeDefined();

    expect(instance.bootstrap).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(E2EE_IDENTITY_STORAGE_KEY)).toBe('fp-1');
    expect(install.resetInstallId).not.toHaveBeenCalled();
    expect(client.logout).not.toHaveBeenCalled();
    expect(client.revokeDevice).not.toHaveBeenCalled();
  });

  it('abweichender Fingerprint → Abbruch VOR bootstrap, Revoke, Rotation, Logout und Event', async () => {
    sdk.create.mockResolvedValueOnce(fakeInstance('fp-alt'));
    await setupE2EE('correct horse battery');
    expect(localStorage.getItem(E2EE_IDENTITY_STORAGE_KEY)).toBe('fp-alt');

    // IndexedDB evictet: neuer Store, aber Salt/Installation bleiben.
    globalThis.indexedDB = new IDBFactory();
    const next = fakeInstance('fp-neu');
    sdk.create.mockResolvedValueOnce(next);
    const expired = vi.fn();
    window.addEventListener('nexus:session-expired', expired);

    const error = await unlockE2EE('correct horse battery').catch((cause: unknown) => cause);
    window.removeEventListener('nexus:session-expired', expired);

    expect(error).toBeInstanceOf(E2EEIdentityChangedError);
    expect((error as Error).message).toBe(IDENTITY_CHANGED_MESSAGE);
    // Keine neuen Prekeys unter der alten Device-ID hochladen.
    expect(next.bootstrap).not.toHaveBeenCalled();
    expect(client.revokeDevice).toHaveBeenCalledWith('old-device');
    expect(install.resetInstallId).toHaveBeenCalledTimes(1);
    expect(client.logout).toHaveBeenCalledTimes(1);
    expect(expired).toHaveBeenCalledTimes(1);
    // Marker entfernt → nächster Login bootstrappt normal (keine Schleife).
    expect(localStorage.getItem(E2EE_IDENTITY_STORAGE_KEY)).toBeNull();
  });

  it('leerer Store (Fingerprint null) → Abbruch ohne bootstrap, Marker entfernt', async () => {
    sdk.create.mockResolvedValueOnce(fakeInstance('fp-alt'));
    await setupE2EE('correct horse battery');

    globalThis.indexedDB = new IDBFactory();
    const next = fakeInstance(null);
    sdk.create.mockResolvedValueOnce(next);
    const expired = vi.fn();
    window.addEventListener('nexus:session-expired', expired);

    const error = await unlockE2EE('correct horse battery').catch((cause: unknown) => cause);
    window.removeEventListener('nexus:session-expired', expired);

    expect(error).toBeInstanceOf(E2EEIdentityChangedError);
    expect(next.bootstrap).not.toHaveBeenCalled();
    expect(client.revokeDevice).toHaveBeenCalledWith('old-device');
    expect(install.resetInstallId).toHaveBeenCalledTimes(1);
    expect(client.logout).toHaveBeenCalledTimes(1);
    expect(expired).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(E2EE_IDENTITY_STORAGE_KEY)).toBeNull();
  });

  it('nach Abbruch läuft der nächste Versuch normal (keine Schleife)', async () => {
    sdk.create.mockResolvedValueOnce(fakeInstance('fp-alt'));
    await setupE2EE('correct horse battery');

    // Eviction → leerer Store, Abbruch.
    globalThis.indexedDB = new IDBFactory();
    sdk.create.mockResolvedValueOnce(fakeInstance(null));
    await expect(unlockE2EE('correct horse battery')).rejects.toBeInstanceOf(E2EEIdentityChangedError);
    expect(localStorage.getItem(E2EE_IDENTITY_STORAGE_KEY)).toBeNull();

    // Neuer Login (neues Gerät): kein previous → bootstrap + speichern.
    globalThis.indexedDB = new IDBFactory();
    const healthy = fakeInstance('fp-neu');
    sdk.create.mockResolvedValueOnce(healthy);
    await expect(unlockE2EE('correct horse battery')).resolves.toBeDefined();

    expect(healthy.bootstrap).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(E2EE_IDENTITY_STORAGE_KEY)).toBe('fp-neu');
  });

  it('Revoke-/Logout-Fehler blockieren den Abbruch nicht', async () => {
    sdk.create.mockResolvedValueOnce(fakeInstance('fp-alt'));
    await setupE2EE('correct horse battery');

    globalThis.indexedDB = new IDBFactory();
    client.revokeDevice.mockRejectedValueOnce(new Error('revoke failed'));
    client.logout.mockRejectedValueOnce(new Error('logout failed'));
    sdk.create.mockResolvedValueOnce(fakeInstance('fp-neu'));

    await expect(unlockE2EE('correct horse battery')).rejects.toBeInstanceOf(E2EEIdentityChangedError);
    expect(install.resetInstallId).toHaveBeenCalled();
    expect(localStorage.getItem(E2EE_IDENTITY_STORAGE_KEY)).toBeNull();
  });

  it('Reset entfernt den Identitäts-Fingerprint', async () => {
    localStorage.setItem(E2EE_IDENTITY_STORAGE_KEY, 'fp-1');
    localStorage.setItem(E2EE_SALT_STORAGE_KEY, 'salt');

    await resetLocalE2EE();

    expect(localStorage.getItem(E2EE_IDENTITY_STORAGE_KEY)).toBeNull();
  });
});
