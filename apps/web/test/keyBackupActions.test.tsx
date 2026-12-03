// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  status: 'ready' as 'locked' | 'unlocking' | 'ready',
  create: vi.fn(),
  restore: vi.fn(),
}));

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({ status: mocks.status }),
}));

vi.mock('../src/lib/e2ee', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    createKeyBackup: mocks.create,
    restoreKeyBackup: mocks.restore,
  };
});

import { KeyBackupActions } from '../src/e2ee/KeyBackupActions';
import { KEY_BACKUP_MAX_BYTES } from '../src/lib/e2ee';

const PASSPHRASE = 'backup passphrase';

function typeInto(testId: string, value: string): void {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

function jsonFile(): File {
  return new File(['{"format":"nexus-keybackup"}'], 'backup.json', { type: 'application/json' });
}

function selectFile(file: File): void {
  fireEvent.change(screen.getByTestId('e2ee-backup-file'), { target: { files: [file] } });
}

let clickSpy: ReturnType<typeof vi.spyOn>;
let createObjectUrl: ReturnType<typeof vi.fn>;
let revokeObjectUrl: ReturnType<typeof vi.fn>;

beforeEach(() => {
  mocks.status = 'ready';
  mocks.create.mockReset();
  mocks.restore.mockReset();
  mocks.create.mockResolvedValue({ fileName: 'nexus-keybackup-20261127-0905.json', text: '{"x":1}' });
  mocks.restore.mockResolvedValue({ imported: 3, skipped: 1 });

  createObjectUrl = vi.fn(() => 'blob:backup');
  revokeObjectUrl = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrl });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrl });
  clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  clickSpy.mockRestore();
  vi.restoreAllMocks();
});

describe('KeyBackupActions – Sicherung erstellen', () => {
  it('validiert Mindestlänge', async () => {
    render(<KeyBackupActions />);
    typeInto('e2ee-backup-passphrase', 'short');
    typeInto('e2ee-backup-confirm', 'short');
    fireEvent.click(screen.getByTestId('e2ee-backup-create'));

    await waitFor(() => expect(screen.getByText(/mindestens 12 Zeichen/)).toBeTruthy());
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('validiert Gleichheit der Passphrasen', async () => {
    render(<KeyBackupActions />);
    typeInto('e2ee-backup-passphrase', PASSPHRASE);
    typeInto('e2ee-backup-confirm', 'andere passphrase');
    fireEvent.click(screen.getByTestId('e2ee-backup-create'));

    await waitFor(() => expect(screen.getByText(/stimmen nicht überein/)).toBeTruthy());
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('lädt die Datei herunter und zeigt Erfolg', async () => {
    render(<KeyBackupActions />);
    typeInto('e2ee-backup-passphrase', PASSPHRASE);
    typeInto('e2ee-backup-confirm', PASSPHRASE);
    fireEvent.click(screen.getByTestId('e2ee-backup-create'));

    await waitFor(() => expect(screen.getByText('Sicherung heruntergeladen.')).toBeTruthy());
    expect(mocks.create).toHaveBeenCalledWith(PASSPHRASE);
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:backup');
  });

  it('zeigt Fehler vom Backup-Export', async () => {
    mocks.create.mockRejectedValueOnce(new Error('Sicherung ist zu groß (maximal 64 MiB).'));
    render(<KeyBackupActions />);
    typeInto('e2ee-backup-passphrase', PASSPHRASE);
    typeInto('e2ee-backup-confirm', PASSPHRASE);
    fireEvent.click(screen.getByTestId('e2ee-backup-create'));

    await waitFor(() => expect(screen.getByText(/zu groß/)).toBeTruthy());
  });
});

describe('KeyBackupActions – Sicherung einspielen', () => {
  it('zeigt Ergebnis-Counts und lädt neu', async () => {
    const reload = vi.fn();
    render(<KeyBackupActions onReload={reload} />);
    selectFile(jsonFile());
    typeInto('e2ee-backup-import-passphrase', PASSPHRASE);
    fireEvent.click(screen.getByTestId('e2ee-backup-import'));

    await waitFor(() =>
      expect(screen.getByTestId('e2ee-backup-result').textContent).toBe(
        '3 Einträge übernommen, 1 übersprungen',
      ),
    );
    expect(screen.getByText(/Seite neu laden/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('e2ee-backup-reload'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('verlangt eine Datei', async () => {
    render(<KeyBackupActions />);
    typeInto('e2ee-backup-import-passphrase', PASSPHRASE);
    fireEvent.click(screen.getByTestId('e2ee-backup-import'));

    await waitFor(() => expect(screen.getByText(/Sicherungsdatei auswählen/)).toBeTruthy());
    expect(mocks.restore).not.toHaveBeenCalled();
  });

  it('bricht bei > 64 MiB ab, ohne die Datei einzulesen', async () => {
    const textSpy = vi.fn(async () => '{"format":"nexus-keybackup"}');
    const oversized = { size: KEY_BACKUP_MAX_BYTES + 1, text: textSpy } as unknown as File;
    render(<KeyBackupActions />);
    selectFile(oversized);
    typeInto('e2ee-backup-import-passphrase', PASSPHRASE);
    fireEvent.click(screen.getByTestId('e2ee-backup-import'));

    await waitFor(() => expect(screen.getByText(/Sicherung ist zu groß/)).toBeTruthy());
    expect(textSpy).not.toHaveBeenCalled();
    expect(mocks.restore).not.toHaveBeenCalled();
  });

  it('zeigt falsche Passphrase sichtbar', async () => {
    mocks.restore.mockRejectedValueOnce(new Error('Passphrase falsch'));
    render(<KeyBackupActions />);
    selectFile(jsonFile());
    typeInto('e2ee-backup-import-passphrase', PASSPHRASE);
    fireEvent.click(screen.getByTestId('e2ee-backup-import'));

    await waitFor(() => expect(screen.getByText('Passphrase falsch')).toBeTruthy());
    expect(mocks.restore).toHaveBeenCalledWith('{"format":"nexus-keybackup"}', PASSPHRASE);
  });
});

describe('KeyBackupActions – Status', () => {
  it('Buttons/Inputs sind gesperrt, wenn E2EE nicht ready ist', () => {
    mocks.status = 'locked';
    render(<KeyBackupActions />);
    expect((screen.getByTestId('e2ee-backup-create') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('e2ee-backup-import') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('e2ee-backup-passphrase') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId('e2ee-backup-file') as HTMLInputElement).disabled).toBe(true);
  });
});
