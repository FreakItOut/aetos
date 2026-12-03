// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CryptoError } from '@nexus/crypto';

const nexus = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock('@nexus/sdk', () => ({
  NexusE2EE: { create: nexus.create },
}));

vi.mock('../src/lib/client', () => ({ apiClient: {} }));

vi.mock('@nexus/crypto', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, deriveMasterKeyFromPassphrase: vi.fn(async () => new Uint8Array(32)) };
});

import {
  E2EEUnavailableError,
  KEY_BACKUP_MAX_BYTES,
  WrongPassphraseError,
  createKeyBackup,
  keyBackupFileName,
  lockE2EE,
  restoreKeyBackup,
  setupE2EE,
} from '../src/lib/e2ee';

interface FakeInstance {
  bootstrap: ReturnType<typeof vi.fn>;
  lock: ReturnType<typeof vi.fn>;
  exportBackup: ReturnType<typeof vi.fn>;
  restoreBackup: ReturnType<typeof vi.fn>;
}

function fakeInstance(): FakeInstance {
  return {
    bootstrap: vi.fn(async () => ({ identityFingerprint: 'fp', oneTimePrekeysAvailable: 10 })),
    lock: vi.fn(),
    exportBackup: vi.fn(async () => '{"format":"nexus-keybackup"}'),
    restoreBackup: vi.fn(async () => ({ imported: 2, skipped: 1 })),
  };
}

async function unlockWith(instance: FakeInstance): Promise<void> {
  lockE2EE();
  nexus.create.mockResolvedValueOnce(instance);
  await setupE2EE('correct horse battery');
}

beforeEach(() => {
  lockE2EE();
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
  nexus.create.mockReset();
});

describe('createKeyBackup', () => {
  it('ruft exportBackup mit der Passphrase und liefert Dateiname + Text', async () => {
    const instance = fakeInstance();
    await unlockWith(instance);

    const result = await createKeyBackup('backup passphrase');
    expect(instance.exportBackup).toHaveBeenCalledWith('backup passphrase');
    expect(result.text).toBe('{"format":"nexus-keybackup"}');
    expect(result.fileName).toMatch(/^nexus-keybackup-\d{8}-\d{4}\.json$/);
  });

  it('gesperrt/nicht eingerichtet → E2EEUnavailableError', async () => {
    await expect(createKeyBackup('backup passphrase')).rejects.toBeInstanceOf(E2EEUnavailableError);
    await expect(createKeyBackup('backup passphrase')).rejects.toThrow(/gesperrt/);
  });

  it('zu kurze Passphrase → Fehlertext wie validatePassphrase', async () => {
    await unlockWith(fakeInstance());
    await expect(createKeyBackup('short')).rejects.toThrow(/mindestens 12 Zeichen/);
  });

  it('keyBackupFileName nutzt lokalen Zeitstempel', () => {
    expect(keyBackupFileName(new Date(2026, 10, 27, 9, 5))).toBe('nexus-keybackup-20261127-0905.json');
  });
});

describe('restoreKeyBackup', () => {
  it('Erfolg liefert importierte/übersprungene Einträge', async () => {
    const instance = fakeInstance();
    instance.restoreBackup.mockResolvedValueOnce({ imported: 7, skipped: 2 });
    await unlockWith(instance);

    await expect(restoreKeyBackup('{"format":"nexus-keybackup"}', 'backup passphrase')).resolves.toEqual({
      imported: 7,
      skipped: 2,
    });
    expect(instance.restoreBackup).toHaveBeenCalledWith('{"format":"nexus-keybackup"}', 'backup passphrase');
  });

  it('falsche Backup-Passphrase → WrongPassphraseError (authentication_failed)', async () => {
    const instance = fakeInstance();
    instance.restoreBackup.mockRejectedValueOnce(new CryptoError('authentication_failed', 'falsch'));
    await unlockWith(instance);

    await expect(restoreKeyBackup('{}', 'backup passphrase')).rejects.toBeInstanceOf(WrongPassphraseError);
  });

  it('gesperrt → E2EEUnavailableError', async () => {
    await expect(restoreKeyBackup('{}', 'backup passphrase')).rejects.toThrow(/gesperrt/);
  });

  it('Text über 64 MiB → klarer Größenfehler', async () => {
    const tooLarge = 'a'.repeat(KEY_BACKUP_MAX_BYTES + 1);
    await expect(restoreKeyBackup(tooLarge, 'backup passphrase')).rejects.toThrow(/zu groß/);
  });
});
