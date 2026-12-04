// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const ipc = vi.hoisted(() => ({
  systemHealth: vi.fn(),
  healthHistory: vi.fn(),
  opsActionsStatus: vi.fn(),
  runOpsAction: vi.fn(),
  createSupportBundle: vi.fn(),
  openSupportFolder: vi.fn(),
  subscribeEvent: vi.fn(
    (_event: string, _handler: (payload: unknown) => void) => () => undefined,
  ),
}));

vi.mock('../lib/ipc', () => ipc);

import { SystemHealthPanel } from './SystemHealthPanel';
import type { SystemHealth } from '../lib/ipc';

const HEALTH: SystemHealth = {
  checkedAt: '2026-12-03T10:00:00Z',
  cert: {
    path: 'C:\\ProgramData\\Nexus\\certs\\cert.pem',
    present: false,
    daysRemaining: null,
    notAfter: null,
    error: null,
  },
  tailscale: {
    installed: true,
    backendState: 'Running',
    ip: '100.64.0.5',
    hostname: 'nexus.tailnet.ts.net',
    error: null,
  },
  localBackup: {
    root: 'C:\\ProgramData\\Nexus\\native\\backups',
    present: true,
    id: '20261203T020000Z',
    ageHours: 8,
    modifiedAt: '2026-12-03T02:00:00Z',
    error: null,
  },
  offsiteBackup: {
    logPath: 'C:\\ProgramData\\Nexus\\offsite-backup.log',
    target: 'D:\\Nexus-Backups',
    present: true,
    file: 'D:\\Nexus-Backups\\nexus-20261203T020000Z.tar.gz.enc',
    ranAt: '2026-12-03 03:00:00',
    ageHours: 7,
    fileExists: true,
    error: null,
  },
  disks: [],
  watchdog: {
    logPath: 'C:\\ProgramData\\Nexus\\watchdog.log',
    lastLine: 'readyz=200',
    lastRestart: null,
    desktopFlag: false,
    flagPath: '',
    error: null,
  },
  server: {
    url: 'https://nexus.tailnet.ts.net/readyz',
    reachable: true,
    statusCode: 200,
    latencyMs: 12,
    error: null,
  },
};

const ACTION_STATUS = [
  { action: 'backupNow', available: true, reason: null },
  { action: 'offsiteBackup', available: true, reason: null },
  {
    action: 'restoreDrill',
    available: false,
    reason: 'Skript nicht gefunden: restore-drill.ps1',
  },
  { action: 'testAlert', available: true, reason: null },
  { action: 'watchdog', available: true, reason: null },
  { action: 'certRenew', available: true, reason: null },
];

beforeEach(() => {
  ipc.systemHealth.mockResolvedValue(HEALTH);
  ipc.healthHistory.mockResolvedValue([]);
  ipc.opsActionsStatus.mockResolvedValue(ACTION_STATUS);
  ipc.runOpsAction.mockResolvedValue({
    action: 'backupNow',
    ok: true,
    exitCode: null,
    output: 'Backup 20261203T100000Z erstellt (42 Bytes, Status ok).',
    timedOut: false,
    durationMs: 5,
  });
  ipc.createSupportBundle.mockResolvedValue({
    path: 'C:\\ProgramData\\Nexus\\manager\\support\\nexus-support-20261204T100000Z.zip',
    sizeBytes: 2048,
    files: ['api.log', 'health.json', 'manager.json', 'system-info.txt'],
    createdAt: '2026-12-04T10:00:00Z',
  });
  ipc.openSupportFolder.mockResolvedValue(undefined);
  ipc.subscribeEvent.mockReturnValue(() => undefined);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Systemzustand – Wartungsaktionen', () => {
  it('deaktiviert Aktionen ohne Voraussetzung und nennt den Grund', async () => {
    render(<SystemHealthPanel />);
    await screen.findByTestId('ops-actions');

    const backup = screen.getByTestId('ops-backupNow') as HTMLButtonElement;
    expect(backup.disabled).toBe(false);

    const restore = screen.getByTestId('ops-restoreDrill') as HTMLButtonElement;
    expect(restore.disabled).toBe(true);
    expect(
      screen.getByTestId('ops-action-restoreDrill').textContent,
    ).toContain('Skript nicht gefunden');
  });

  it('fragt nach, führt die Aktion aus und aktualisiert danach den Health-Status', async () => {
    render(<SystemHealthPanel />);
    await screen.findByTestId('ops-actions');

    fireEvent.click(screen.getByTestId('ops-backupNow'));

    await waitFor(() => expect(ipc.runOpsAction).toHaveBeenCalledWith('backupNow'));
    expect(window.confirm).toHaveBeenCalledTimes(1);

    const result = await screen.findByTestId('ops-result-backupNow');
    expect(result.getAttribute('data-state')).toBe('success');
    expect(result.textContent).toContain('erfolgreich');
    await waitFor(() => expect(ipc.systemHealth.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('zeigt einen klaren Fehler pro Aktion an', async () => {
    ipc.runOpsAction.mockRejectedValueOnce(new Error('PowerShell nicht verfügbar'));
    render(<SystemHealthPanel />);
    await screen.findByTestId('ops-actions');

    fireEvent.click(screen.getByTestId('ops-backupNow'));

    const result = await screen.findByTestId('ops-result-backupNow');
    expect(result.getAttribute('data-state')).toBe('error');
    expect(result.textContent).toContain('PowerShell nicht verfügbar');
    await waitFor(() => expect(ipc.systemHealth.mock.calls.length).toBeGreaterThanOrEqual(2));
  });
});

describe('Systemzustand – Verlauf und Support-Bundle', () => {
  it('zeigt "Keine Daten", wenn noch kein Verlauf existiert', async () => {
    render(<SystemHealthPanel />);
    await screen.findByTestId('health-history');

    expect(screen.getByTestId('spark-disk-c').textContent).toContain('Keine Daten');
    expect(screen.getByTestId('spark-readyz').textContent).toContain('Keine Daten');
    expect(screen.getByTestId('spark-backup').textContent).toContain('Keine Daten');
  });

  it('zeigt Sparklines für Disk, readyz-Latenz und Backup-Alter', async () => {
    ipc.healthHistory.mockResolvedValue([
      {
        at: '2026-12-04T10:00:00Z',
        diskCFreePercent: 42,
        readyzLatencyMs: 12,
        backupAgeHours: 3,
        offsiteAgeHours: null,
      },
      {
        at: '2026-12-04T10:01:00Z',
        diskCFreePercent: 40,
        readyzLatencyMs: 18,
        backupAgeHours: 3.1,
        offsiteAgeHours: null,
      },
    ]);
    render(<SystemHealthPanel />);

    expect((await screen.findByTestId('spark-disk-c-value')).textContent).toContain('40,0 %');
    expect(screen.getByTestId('spark-readyz-value').textContent).toContain('18 ms');
    expect(screen.getByTestId('spark-backup-value').textContent).toContain('3,1 Std.');
    expect(screen.getByTestId('spark-disk-c').getAttribute('data-state')).toBe('ready');
  });

  it('erstellt ein Support-Bundle und öffnet den Ordner', async () => {
    render(<SystemHealthPanel />);
    await screen.findByTestId('support-section');

    fireEvent.click(screen.getByTestId('support-create'));

    await waitFor(() => expect(ipc.createSupportBundle).toHaveBeenCalledTimes(1));
    const result = await screen.findByTestId('support-result');
    expect(result.textContent).toContain('nexus-support-20261204T100000Z.zip');
    expect(result.textContent).toContain('4 Dateien');

    fireEvent.click(screen.getByTestId('support-open-folder'));
    await waitFor(() => expect(ipc.openSupportFolder).toHaveBeenCalledTimes(1));
  });

  it('zeigt Fortschritt und Fehler beim Support-Bundle', async () => {
    let progressHandler: ((payload: unknown) => void) | undefined;
    ipc.subscribeEvent.mockImplementation(
      (event: string, handler: (payload: unknown) => void) => {
        if (event === 'support:progress') progressHandler = handler;
        return () => undefined;
      },
    );
    render(<SystemHealthPanel />);
    await screen.findByTestId('support-section');

    act(() => {
      progressHandler?.({ step: 'zip', message: 'ZIP schreiben …', percent: 75 });
    });
    expect(screen.getByTestId('support-progress').textContent).toContain('ZIP schreiben');
    expect(screen.getByTestId('support-progress').textContent).toContain('75 %');

    ipc.createSupportBundle.mockRejectedValueOnce(new Error('Datenordner gesperrt'));
    fireEvent.click(screen.getByTestId('support-create'));
    const error = await screen.findByTestId('support-error');
    expect(error.textContent).toContain('Datenordner gesperrt');
  });
});
