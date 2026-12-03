// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CryptoError, IndexedDbStore } from '@nexus/crypto';

const nexus = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock('@nexus/sdk', () => ({
  NexusE2EE: { create: nexus.create },
}));

vi.mock('../src/lib/client', () => ({ apiClient: {} }));

vi.mock('@nexus/crypto', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  // Argon2 im Test überspringen (Verhalten von `create` wird gemockt).
  return { ...actual, deriveMasterKeyFromPassphrase: vi.fn(async () => new Uint8Array(32)) };
});

import {
  E2EE_DB_NAME,
  OrphanedKeyStoreError,
  WrongPassphraseError,
  classifyE2EEError,
  hasStoredSalt,
  lockE2EE,
  readStoredSalt,
  resetLocalE2EE,
  setupE2EE,
  unlockE2EE,
} from '../src/lib/e2ee';

function okInstance(): { bootstrap: ReturnType<typeof vi.fn>; lock: ReturnType<typeof vi.fn> } {
  return {
    bootstrap: vi.fn(async () => ({ identityFingerprint: 'fp', oneTimePrekeysAvailable: 100 })),
    lock: vi.fn(),
  };
}

beforeEach(() => {
  lockE2EE();
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
  nexus.create.mockReset();
});

describe('Setup-Salt-Konsistenz', () => {
  it('bootstrap wirft → Salt ist persistiert; Unlock mit gleicher Passphrase retryt', async () => {
    let saltAtBootstrap = false;
    const failing = {
      bootstrap: vi.fn(async () => {
        saltAtBootstrap = hasStoredSalt();
        throw new Error('relation "device_keys" does not exist');
      }),
      lock: vi.fn(),
    };
    nexus.create.mockResolvedValueOnce(failing);

    await expect(setupE2EE('correct horse battery')).rejects.toThrow(/device_keys/);

    // Salt wurde VOR dem (fehlgeschlagenen) Upload geschrieben.
    expect(saltAtBootstrap).toBe(true);
    expect(hasStoredSalt()).toBe(true);

    const ok = okInstance();
    nexus.create.mockResolvedValueOnce(ok);
    await expect(unlockE2EE('correct horse battery')).resolves.toBe(ok);
  });
});

describe('Orphan-Store', () => {
  it('Store ohne Salt + authentication_failed → OrphanedKeyStoreError; Reset löscht DB + Salt', async () => {
    // Verschluesselten Store vorhanden, aber kein Salt (abgebrochenes Setup).
    const seed = await IndexedDbStore.open({ dbName: E2EE_DB_NAME });
    await seed.set('identity/main', new Uint8Array([1, 2, 3]));
    seed.close();

    nexus.create.mockRejectedValueOnce(new CryptoError('authentication_failed', 'falscher Key'));

    await expect(setupE2EE('some passphrase 123')).rejects.toBeInstanceOf(OrphanedKeyStoreError);
    expect(hasStoredSalt()).toBe(false);

    await resetLocalE2EE();
    expect(readStoredSalt()).toBeNull();

    const reopened = await IndexedDbStore.open({ dbName: E2EE_DB_NAME });
    expect(await reopened.keys()).toEqual([]);
    reopened.close();
  });

  it('Unlock mit vorhandenem Salt + authentication_failed → WrongPassphraseError', async () => {
    nexus.create.mockResolvedValueOnce(okInstance());
    await setupE2EE('correct horse battery');
    expect(hasStoredSalt()).toBe(true);

    nexus.create.mockRejectedValueOnce(new CryptoError('authentication_failed', 'falsch'));
    await expect(unlockE2EE('correct horse battery')).rejects.toBeInstanceOf(WrongPassphraseError);
  });

  it('Reset ist idempotent (auch ohne Daten)', async () => {
    await expect(resetLocalE2EE()).resolves.toBeUndefined();
    expect(readStoredSalt()).toBeNull();
  });
});

describe('classifyE2EEError', () => {
  it('auth failure: Setup → orphaned-store, Unlock → wrong-passphrase', () => {
    const auth = new CryptoError('authentication_failed', 'x');
    expect(classifyE2EEError(auth, 'setup')).toBe('orphaned-store');
    expect(classifyE2EEError(auth, 'unlock')).toBe('wrong-passphrase');
  });

  it('Orphan-Fehler bleibt orphaned-store; sonstige → unavailable', () => {
    expect(classifyE2EEError(new OrphanedKeyStoreError(), 'unlock')).toBe('orphaned-store');
    expect(classifyE2EEError(new Error('upload failed'), 'setup')).toBe('unavailable');
  });
});
