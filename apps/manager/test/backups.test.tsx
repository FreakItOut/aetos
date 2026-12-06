// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BackupInfo, RestorePreflight, ServiceStatus } from '../src/lib/ipc';

const ipc = vi.hoisted(() => ({
  createBackup: vi.fn(),
  listBackups: vi.fn(),
  checkRestore: vi.fn(),
  restoreBackup: vi.fn(),
  deleteBackup: vi.fn(),
  getBackupSchedule: vi.fn(),
  getMode: vi.fn(),
  setBackupSchedule: vi.fn(),
  stackStatus: vi.fn(),
  subscribeEvent: vi.fn((_event: string, _handler: (payload: unknown) => void) => () => undefined),
}));

vi.mock('../src/lib/ipc', () => ipc);

import { BackupsPage } from '../src/pages/BackupsPage';

const backup: BackupInfo = {
  id: 'b1',
  createdAt: '2026-11-27T02:00:00.000Z',
  sizeBytes: 2 * 1024 * 1024,
  status: 'ok',
  version: '0.1.0',
};

const running: ServiceStatus[] = [{ name: 'api', state: 'running', health: 'healthy' }];

const preflight: RestorePreflight = {
  id: 'b1',
  createdAt: '2026-11-27T02:00:00.000Z',
  sizeBytes: 2 * 1024 * 1024,
  files: ['db.dump', 'config.tar.gz'],
  dataDir: 'C:\\ProgramData\\Nexus',
  cli: 'C:\\Aetos Control Center\\nexus-setup.exe',
  stackRunning: true,
  stackSummary: '1/1 Dienste laufen',
  preRestoreBackup: true,
  warnings: [],
};

beforeEach(() => {
  ipc.listBackups.mockResolvedValue([backup]);
  ipc.createBackup.mockResolvedValue({ ...backup, id: 'b2' });
  ipc.checkRestore.mockResolvedValue(preflight);
  ipc.restoreBackup.mockResolvedValue(undefined);
  ipc.deleteBackup.mockResolvedValue(undefined);
  ipc.getBackupSchedule.mockResolvedValue({ enabled: false, time: '02:00', keep: 7 });
  ipc.getMode.mockResolvedValue('local');
  ipc.setBackupSchedule.mockResolvedValue(undefined);
  ipc.stackStatus.mockResolvedValue(running);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

describe('BackupsPage', () => {
  it('listet Sicherungen mit Datum/Größe/Status/Version', async () => {
    render(<BackupsPage />);
    await screen.findByTestId('backup-row-b1');
    const list = screen.getByTestId('backup-list');
    expect(list.textContent).toContain('OK');
    expect(list.textContent).toContain('Version 0.1.0');
    expect(list.textContent).toContain('2.0 MB');
  });

  it('erstellt eine Sicherung und zeigt Fortschritt', async () => {
    let progressHandler: ((payload: unknown) => void) | null = null;
    ipc.subscribeEvent.mockImplementation((event: string, handler: (payload: unknown) => void) => {
      if (event === 'backup:progress') progressHandler = handler;
      return () => undefined;
    });
    render(<BackupsPage />);
    await screen.findByTestId('backup-list');

    fireEvent.click(screen.getByTestId('backup-create'));
    await waitFor(() => expect(ipc.createBackup).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(ipc.listBackups).toHaveBeenCalledTimes(2));

    act(() => progressHandler?.({ step: 'dump', message: 'Sichere Datenbank', percent: 40 }));
    expect(screen.getByTestId('backup-progress')).toBeTruthy();
    expect(screen.getByText('Sichere Datenbank')).toBeTruthy();
  });

  it('stellt nur mit Bestätigungswort wieder her', async () => {
    render(<BackupsPage />);
    const row = await screen.findByTestId('backup-row-b1');
    fireEvent.click(within(row).getByTestId('backup-restore'));

    const confirmButton = screen.getByTestId('backup-restore-confirm') as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('backup-restore-word'), { target: { value: 'WIEDERHERSTELLEN' } });
    expect(confirmButton.disabled).toBe(false);

    fireEvent.click(confirmButton);
    await waitFor(() => expect(ipc.restoreBackup).toHaveBeenCalledWith('b1'));
    await waitFor(() => expect(ipc.stackStatus).toHaveBeenCalled());
    expect(screen.getByText(/Wiederherstellung abgeschlossen/)).toBeTruthy();
  });

  it('prüft vor dem Einspielen und zeigt Pre-Restore-Hinweis', async () => {
    render(<BackupsPage />);
    const row = await screen.findByTestId('backup-row-b1');
    fireEvent.click(within(row).getByTestId('backup-restore'));

    expect(screen.getByText(/werden mit dem Stand der Sicherung überschrieben/)).toBeTruthy();
    expect(screen.getAllByText(/Pre-Restore-Backup/).length).toBeGreaterThan(0);

    const checkButton = screen.getByTestId('backup-restore-check') as HTMLButtonElement;
    expect(checkButton.disabled).toBe(true);
    // Bestätigung per Backup-Namen (ID).
    fireEvent.change(screen.getByTestId('backup-restore-word'), { target: { value: 'b1' } });
    expect(checkButton.disabled).toBe(false);

    fireEvent.click(checkButton);
    await screen.findByTestId('backup-restore-preflight');
    expect(ipc.checkRestore).toHaveBeenCalledWith('b1');
    const preflightText = screen.getByTestId('backup-restore-preflight').textContent ?? '';
    expect(preflightText).toContain('2 Dateien');
    expect(preflightText).toContain('SHA256');
    expect(ipc.restoreBackup).not.toHaveBeenCalled();
  });

  it('zeigt bei Fehler eine klare Meldung und verhindert Doppelklick', async () => {
    ipc.restoreBackup.mockRejectedValue(new Error('Restore fehlgeschlagen: pg_restore'));
    render(<BackupsPage />);
    const row = await screen.findByTestId('backup-row-b1');
    fireEvent.click(within(row).getByTestId('backup-restore'));
    fireEvent.change(screen.getByTestId('backup-restore-word'), { target: { value: 'b1' } });

    const confirmButton = screen.getByTestId('backup-restore-confirm');
    fireEvent.click(confirmButton);
    fireEvent.click(confirmButton);

    await screen.findByTestId('backup-restore-error');
    const text = screen.getByTestId('backup-restore-error').textContent ?? '';
    expect(text).toContain('Restore fehlgeschlagen');
    expect(text).toContain('Pre-Restore-Backup vorhanden');
    expect(ipc.restoreBackup).toHaveBeenCalledTimes(1);
  });

  it('löscht nach Bestätigung', async () => {
    render(<BackupsPage />);
    const row = await screen.findByTestId('backup-row-b1');
    fireEvent.click(within(row).getByTestId('backup-delete'));
    await waitFor(() => expect(ipc.deleteBackup).toHaveBeenCalledWith('b1'));
  });

  it('zeigt Backups auch im Native-Modus (Commands verfügbar)', async () => {
    ipc.getMode.mockResolvedValue('native');
    render(<BackupsPage />);

    await screen.findByTestId('backup-row-b1');
    expect(screen.getByTestId('backup-create')).toBeTruthy();
    expect(ipc.listBackups).toHaveBeenCalled();
    expect(screen.queryByText(/Im Native-Modus/)).toBeNull();
  });

  it('speichert den Zeitplan', async () => {
    render(<BackupsPage />);
    await screen.findByTestId('backup-list');

    fireEvent.click(screen.getByTestId('backup-schedule-enabled'));
    fireEvent.change(screen.getByTestId('backup-schedule-time'), { target: { value: '03:30' } });
    fireEvent.change(screen.getByTestId('backup-schedule-keep'), { target: { value: '14' } });
    fireEvent.click(screen.getByTestId('backup-schedule-save'));

    await waitFor(() =>
      expect(ipc.setBackupSchedule).toHaveBeenCalledWith({ enabled: true, time: '03:30', keep: 14 }),
    );
    expect(screen.getByText('Zeitplan gespeichert.')).toBeTruthy();
  });
});
