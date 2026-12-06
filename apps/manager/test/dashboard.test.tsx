// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const ipc = vi.hoisted(() => ({
  probe: vi.fn(),
  prepareServer: vi.fn(),
  writeConfig: vi.fn(),
  startStack: vi.fn(),
  stopStack: vi.fn(),
  restartStack: vi.fn(),
  stackStatus: vi.fn(),
  readLogs: vi.fn(),
  createAdmin: vi.fn(),
  pairing: vi.fn(),
  openExternal: vi.fn(),
  openDataDir: vi.fn(),
  openDocs: vi.fn(),
  exportCa: vi.fn(),
  nativeProbe: vi.fn(),
  nativePrepare: vi.fn(),
  nativeStart: vi.fn(),
  nativeStop: vi.fn(),
  nativeRestart: vi.fn(),
  nativeStatus: vi.fn(),
  nativeLogs: vi.fn(),
  nativeAutostartStatus: vi.fn(),
  installDocker: vi.fn(),
  selfTest: vi.fn(),
  repairTasks: vi.fn(),
  repairAndSelfTest: vi.fn(),
  runOpsAction: vi.fn(),
  maintenanceReport: vi.fn(),
  storageReportText: vi.fn(),
  subscribeEvent: vi.fn(() => () => undefined),
}));

vi.mock('../src/lib/ipc', () => ipc);

import { Dashboard } from '../src/pages/Dashboard';

beforeEach(() => {
  ipc.stackStatus.mockResolvedValue([
    { name: 'api', state: 'running', health: 'healthy' },
    { name: 'postgres', state: 'running', health: 'starting' },
    { name: 'livekit', state: 'exited', health: 'none' },
  ]);
  ipc.startStack.mockResolvedValue(undefined);
  ipc.stopStack.mockResolvedValue(undefined);
  ipc.restartStack.mockResolvedValue(undefined);
  ipc.readLogs.mockResolvedValue('2026-11-27 api ready\nsecond line');
  ipc.pairing.mockResolvedValue({
    url: 'http://localhost:80',
    deepLink: 'nexus://connect?url=x',
    qrPngDataUrl: 'data:image/png;base64,AAAA',
  });
  ipc.openExternal.mockResolvedValue(undefined);
  ipc.openDataDir.mockResolvedValue(undefined);
  ipc.openDocs.mockResolvedValue(undefined);
  ipc.nativeProbe.mockResolvedValue({
    supported: true,
    binariesInstalled: true,
    running: false,
    ports: { http: 18080 },
  });
  ipc.nativeStatus.mockResolvedValue({ running: false, services: [] });
  ipc.nativeLogs.mockResolvedValue([]);
  ipc.nativeAutostartStatus.mockResolvedValue({ supported: true, enabled: false, taskName: 'NexusServer' });
  ipc.nativePrepare.mockResolvedValue({ ok: true, components: [] });
  ipc.nativeStart.mockResolvedValue(undefined);
  ipc.nativeStop.mockResolvedValue(undefined);
  ipc.nativeRestart.mockResolvedValue(undefined);
  ipc.selfTest.mockResolvedValue({
    checkedAt: '2026-12-06T00:00:00Z',
    level: 'ok',
    problems: 0,
    warnings: 0,
    items: [],
  });
  ipc.repairAndSelfTest.mockResolvedValue({
    checkedAt: '2026-12-06T00:00:00Z',
    level: 'ok',
    problems: 0,
    warnings: 0,
    items: [],
  });
  ipc.maintenanceReport.mockResolvedValue({
    checkedAt: '2026-12-06T00:00:00Z',
    retention: {
      id: 'retention',
      logPath: 'retention.log',
      present: false,
      lastRunAt: null,
      lastFinishedAt: null,
      outcome: null,
      summary: null,
      error: null,
    },
    dbMaintenance: {
      id: 'dbMaintenance',
      logPath: 'db-maintenance.log',
      present: false,
      lastRunAt: null,
      lastFinishedAt: null,
      outcome: null,
      summary: null,
      error: null,
    },
    storageReport: {
      id: 'storageReport',
      logPath: 'storage-report.log',
      present: false,
      lastRunAt: null,
      lastFinishedAt: null,
      outcome: null,
      summary: null,
      error: null,
    },
    restoreDrill: {
      logPath: 'restore-drill.log',
      present: false,
      lastSuccessAt: null,
      durationSeconds: null,
      archive: null,
      error: null,
    },
  });
  ipc.storageReportText.mockResolvedValue(null);
});

describe('Dashboard', () => {
  it('rendert Status je Dienst', async () => {
    render(<Dashboard />);
    await screen.findByTestId('dash-services');
    expect(screen.getByTestId('service-api').textContent).toContain('Läuft · gesund');
    expect(screen.getByTestId('service-postgres').textContent).toContain('startet');
    expect(screen.getByTestId('service-livekit').textContent).toContain('Gestoppt');
  });

  it('Start/Stop/Restart rufen die Kommandos', async () => {
    render(<Dashboard />);
    await screen.findByTestId('dash-services');

    fireEvent.click(screen.getByTestId('dash-start'));
    await waitFor(() => expect(ipc.startStack).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('dash-stop'));
    await waitFor(() => expect(ipc.stopStack).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('dash-restart'));
    await waitFor(() => expect(ipc.restartStack).toHaveBeenCalledTimes(1));
  });

  it('lädt Logs für den gewählten Dienst und aktualisiert', async () => {
    render(<Dashboard />);
    await screen.findByTestId('logs-view');
    expect(ipc.readLogs).toHaveBeenCalledWith('api', 200);
    expect(screen.getByTestId('logs-view').textContent).toContain('api ready');

    fireEvent.change(screen.getByTestId('logs-service'), { target: { value: 'postgres' } });
    await waitFor(() => expect(ipc.readLogs).toHaveBeenCalledWith('postgres', 200));

    fireEvent.click(screen.getByTestId('logs-refresh'));
    expect((screen.getByTestId('logs-refresh') as HTMLInputElement).checked).toBe(true);
  });

  it('zeigt Pairing über "Mit Client verbinden"', async () => {
    render(<Dashboard />);
    await screen.findByTestId('dash-services');
    fireEvent.click(screen.getByText('Mit Client verbinden'));
    await screen.findByTestId('pairing-url');
    expect(ipc.pairing).toHaveBeenCalledTimes(1);
  });

  it('zeigt im Native-Modus die Prozessliste statt Docker-Status', async () => {
    ipc.nativeProbe.mockResolvedValue({
      supported: true,
      binariesInstalled: true,
      running: true,
      ports: { http: 18080 },
    });
    ipc.nativeStatus.mockResolvedValue({
      running: true,
      services: [{ name: 'api', state: 'running', health: 'healthy', pid: 77 }],
    });
    render(<Dashboard />);

    await screen.findByTestId('native-status');
    expect(screen.getByTestId('native-start')).toBeTruthy();
    expect(screen.queryByTestId('dash-start')).toBeNull();
  });

  it('zeigt Fehler mit Handlungshinweis', async () => {
    ipc.stackStatus.mockRejectedValueOnce(new Error('Docker offline'));
    render(<Dashboard />);
    await waitFor(() => expect(screen.getByText(/Docker offline/)).toBeTruthy());
  });

  it('zeigt die Selbsttest-Karte mit Ampel-Zusammenfassung', async () => {
    ipc.selfTest.mockResolvedValue({
      checkedAt: '2026-12-06T00:00:00Z',
      level: 'bad',
      problems: 2,
      warnings: 0,
      items: [
        { id: 'local-backup', level: 'bad', title: 'Lokales Backup', detail: '70 h alt', action: 'backupNow' },
        { id: 'cert', level: 'bad', title: 'TLS-Zertifikat', detail: '3 Tage', action: 'certRenew' },
      ],
    });
    render(<Dashboard />);
    await waitFor(() =>
      expect(screen.getByTestId('selftest-summary').textContent).toContain('2 Probleme'),
    );
    expect(screen.getByTestId('selftest')).toBeTruthy();
    expect(screen.getByTestId('selftest-refresh').textContent).toContain('Jetzt prüfen');
  });
});
