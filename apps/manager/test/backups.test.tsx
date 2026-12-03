// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BackupInfo, ServiceStatus } from '../src/lib/ipc';

const ipc = vi.hoisted(() => ({
  createBackup: vi.fn(),
  listBackups: vi.fn(),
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

beforeEach(() => {
  ipc.listBackups.mockResolvedValue([backup]);
  ipc.createBackup.mockResolvedValue({ ...backup, id: 'b2' });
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
