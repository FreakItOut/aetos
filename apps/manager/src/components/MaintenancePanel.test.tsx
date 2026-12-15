// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const ipc = vi.hoisted(() => ({
  maintenanceReport: vi.fn(),
  storageReportText: vi.fn(),
  opsActionsStatus: vi.fn(),
  runOpsAction: vi.fn(),
  ensureOpsTasks: vi.fn(),
  subscribeEvent: vi.fn((_event: string, _handler: (payload: unknown) => void) => () => undefined),
}));

vi.mock('../lib/ipc', () => ipc);

import { MaintenancePanel } from './MaintenancePanel';
import type { MaintenanceReport } from '../lib/ipc';

// Zeitstempel relativ zur Testlaufzeit, damit Alters-Schwellen nicht mit der Kalenderzeit kippen.
const NOW = Date.now();

function hoursAgo(hours: number): string {
  return new Date(NOW - hours * 3_600_000).toISOString();
}

const REPORT: MaintenanceReport = {
  checkedAt: new Date(NOW).toISOString(),
  retention: {
    id: 'retention',
    logPath: 'C:\\ProgramData\\Nexus\\retention.log',
    present: true,
    lastRunAt: hoursAgo(8.33),
    lastFinishedAt: hoursAgo(8),
    outcome: 'ok',
    summary: 'lokal:8/20; audit:3 geloescht',
    error: null,
  },
  dbMaintenance: {
    id: 'dbMaintenance',
    logPath: 'C:\\ProgramData\\Nexus\\db-maintenance.log',
    present: false,
    lastRunAt: null,
    lastFinishedAt: null,
    outcome: null,
    summary: null,
    error: null,
  },
  storageReport: {
    id: 'storageReport',
    logPath: 'C:\\ProgramData\\Nexus\\storage-report.log',
    present: true,
    lastRunAt: hoursAgo(72),
    lastFinishedAt: hoursAgo(72),
    outcome: 'dry-run',
    summary: 'Dateisystem: 9 Dateien',
    error: null,
  },
  restoreDrill: {
    logPath: 'C:\\ProgramData\\Nexus\\restore-drill.log',
    present: true,
    lastSuccessAt: hoursAgo(14 * 24),
    durationSeconds: 225,
    archive: 'nexus-20261201T020001Z.tar.gz.enc',
    error: null,
  },
};

const ACTION_STATUS = [
  { action: 'retention', available: true, reason: null },
  {
    action: 'dbMaintenance',
    available: false,
    reason: 'Skript nicht gefunden: db-maintenance.ps1',
  },
  { action: 'storageReport', available: true, reason: null },
];

beforeEach(() => {
  ipc.maintenanceReport.mockResolvedValue(REPORT);
  ipc.storageReportText.mockResolvedValue('Nexus Dateispeicher-Bericht\nBelegt: 530 MB\n');
  ipc.opsActionsStatus.mockResolvedValue(ACTION_STATUS);
  ipc.runOpsAction.mockResolvedValue({
    action: 'retention',
    ok: true,
    exitCode: 0,
    output: 'ERGEBNIS: dry-run - lokal:8/20',
    timedOut: false,
    durationMs: 120,
    dryRun: true,
  });
  ipc.subscribeEvent.mockReturnValue(() => undefined);
  ipc.ensureOpsTasks.mockResolvedValue({ created: [], skipped: [], failed: [] });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Wartungskarte – Zustände', () => {
  it('zeigt letzte Läufe, DR-Dauer und den Speicher-Bericht', async () => {
    render(<MaintenancePanel />);
    await screen.findByTestId('maintenance-rows');

    expect(screen.getByTestId('maintenance-retention').getAttribute('data-state')).toBe('ok');
    expect(screen.getByTestId('maintenance-retention').textContent).toContain('audit:3 geloescht');
    expect(screen.getByTestId('maintenance-dbMaintenance').getAttribute('data-state')).toBe('idle');
    expect(screen.getByTestId('maintenance-storageReport').getAttribute('data-state')).toBe('ok');

    expect(screen.getByTestId('maintenance-dr-duration').textContent).toContain(
      'letzter Restore-Drill dauerte 3 Min. 45 s',
    );
    expect(screen.getByTestId('maintenance-storage-text').textContent).toContain(
      'Nexus Dateispeicher-Bericht',
    );
  });

  it('deaktiviert Aktionen ohne Voraussetzung und nennt den Grund', async () => {
    render(<MaintenancePanel />);
    await screen.findByTestId('maintenance-actions');

    expect((screen.getByTestId('maintenance-run-retention') as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(
      (screen.getByTestId('maintenance-run-dbMaintenance') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByTestId('maintenance-action-dbMaintenance').textContent).toContain(
      'Skript nicht gefunden',
    );
  });

  it('führt die Aktion im Dry-Run aus und zeigt das Ergebnis', async () => {
    render(<MaintenancePanel />);
    await screen.findByTestId('maintenance-actions');

    fireEvent.click(screen.getByTestId('maintenance-dry-run'));
    fireEvent.click(screen.getByTestId('maintenance-run-retention'));

    await waitFor(() =>
      expect(ipc.runOpsAction).toHaveBeenCalledWith('retention', { dryRun: true }),
    );
    const result = await screen.findByTestId('maintenance-result-retention');
    expect(result.getAttribute('data-state')).toBe('success');
    expect(result.textContent).toContain('Dry-Run');
    // Nach der Aktion wird der Zustand neu gelesen.
    await waitFor(() => expect(ipc.maintenanceReport.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('sendet ohne Dry-Run-Schalter dryRun=false', async () => {
    ipc.runOpsAction.mockResolvedValue({
      action: 'retention',
      ok: true,
      exitCode: 0,
      output: 'ERGEBNIS: ok - lokal:8/20',
      timedOut: false,
      durationMs: 80,
      dryRun: false,
    });
    render(<MaintenancePanel />);
    await screen.findByTestId('maintenance-actions');

    fireEvent.click(screen.getByTestId('maintenance-run-storageReport'));
    await waitFor(() =>
      expect(ipc.runOpsAction).toHaveBeenCalledWith('storageReport', { dryRun: false }),
    );
  });

  it('zeigt einen klaren Fehler pro Aktion', async () => {
    ipc.runOpsAction.mockRejectedValueOnce(new Error('PowerShell nicht verfügbar'));
    render(<MaintenancePanel />);
    await screen.findByTestId('maintenance-actions');

    fireEvent.click(screen.getByTestId('maintenance-run-retention'));
    const result = await screen.findByTestId('maintenance-result-retention');
    expect(result.getAttribute('data-state')).toBe('error');
    expect(result.textContent).toContain('PowerShell nicht verfügbar');
  });

  it('zeigt einen Fehler, wenn der Wartungszustand nicht lesbar ist', async () => {
    ipc.maintenanceReport.mockRejectedValueOnce(new Error('Datenordner gesperrt'));
    render(<MaintenancePanel />);
    const error = await screen.findByTestId('maintenance-error');
    expect(error.textContent).toContain('Datenordner gesperrt');
  });

  it('zeigt einen Hinweis, wenn noch kein Speicher-Bericht existiert', async () => {
    ipc.storageReportText.mockResolvedValue(null);
    render(<MaintenancePanel />);
    await screen.findByTestId('maintenance-storage-report');
    await waitFor(() =>
      expect(screen.getByTestId('maintenance-storage-report').textContent).toContain(
        'Noch kein Bericht',
      ),
    );
  });

  it('bietet das Anlegen fehlender Wartungs-Aufgaben an', async () => {
    ipc.opsActionsStatus.mockResolvedValue([
      { action: 'retention', available: true, reason: null },
      {
        action: 'dbMaintenance',
        available: false,
        reason: 'Skript nicht gefunden: db-maintenance.ps1',
      },
      { action: 'storageReport', available: true, reason: null },
    ]);
    let statusCalls = 0;
    ipc.opsActionsStatus.mockImplementation(async () => {
      statusCalls += 1;
      if (statusCalls > 1) {
        return [
          { action: 'retention', available: true, reason: null },
          { action: 'dbMaintenance', available: true, reason: null },
          { action: 'storageReport', available: true, reason: null },
        ];
      }
      return [
        { action: 'retention', available: true, reason: null },
        {
          action: 'dbMaintenance',
          available: false,
          reason: 'Skript nicht gefunden: db-maintenance.ps1',
        },
        { action: 'storageReport', available: true, reason: null },
      ];
    });
    ipc.ensureOpsTasks.mockResolvedValue({
      created: ['Nexus Native DB Maintenance'],
      skipped: [],
      failed: [],
    });

    render(<MaintenancePanel />);
    const install = await screen.findByTestId('maintenance-install-tasks');
    expect(install.textContent).toContain('Wartungs-Aufgaben fehlen');

    fireEvent.click(screen.getByTestId('maintenance-install-tasks-button'));
    await waitFor(() => expect(ipc.ensureOpsTasks).toHaveBeenCalledTimes(1));
    expect((await screen.findByTestId('maintenance-install-notice')).textContent).toContain(
      'Nexus Native DB Maintenance',
    );
  });

  it('meldet Fehler beim Anlegen von Wartungs-Aufgaben', async () => {
    ipc.opsActionsStatus.mockResolvedValue([
      {
        action: 'dbMaintenance',
        available: false,
        reason: 'Skript nicht gefunden: db-maintenance.ps1',
      },
    ]);
    ipc.ensureOpsTasks.mockResolvedValue({
      created: [],
      skipped: [],
      failed: [['Nexus Native DB Maintenance', 'Zugriff verweigert']],
    });
    render(<MaintenancePanel />);
    await screen.findByTestId('maintenance-install-tasks');
    fireEvent.click(screen.getByTestId('maintenance-install-tasks-button'));
    const error = await screen.findByTestId('maintenance-install-error');
    expect(error.textContent).toContain('Zugriff verweigert');
  });
});
