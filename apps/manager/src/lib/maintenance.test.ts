import { describe, expect, it } from 'vitest';
import {
  MAINTENANCE_THRESHOLDS,
  buildMaintenanceView,
  entryState,
  formatAge,
  formatDuration,
  maintenanceSummary,
  outcomeLabel,
  outcomeTone,
  restoreDrillState,
  supportsDryRun,
} from './maintenance';
import type { MaintenanceEntry, MaintenanceReport, RestoreDrillEntry } from './ipc';

const NOW = new Date('2026-12-06T12:00:00Z');

function entry(overrides: Partial<MaintenanceEntry> = {}): MaintenanceEntry {
  return {
    id: 'retention',
    logPath: 'C:\\ProgramData\\Nexus\\retention.log',
    present: true,
    lastRunAt: '2026-12-06T04:15:00Z',
    lastFinishedAt: '2026-12-06T04:35:00Z',
    outcome: 'ok',
    summary: 'lokal:8/20; audit:3 geloescht',
    error: null,
    ...overrides,
  };
}

function drill(overrides: Partial<RestoreDrillEntry> = {}): RestoreDrillEntry {
  return {
    logPath: 'C:\\ProgramData\\Nexus\\restore-drill.log',
    present: true,
    lastSuccessAt: '2026-10-01T05:03:45Z',
    durationSeconds: 225,
    archive: 'nexus-20261001T020001Z.tar.gz.enc',
    error: null,
    ...overrides,
  };
}

function report(overrides: Partial<MaintenanceReport> = {}): MaintenanceReport {
  return {
    checkedAt: NOW.toISOString(),
    retention: entry(),
    dbMaintenance: entry({ id: 'dbMaintenance', logPath: 'db-maintenance.log' }),
    storageReport: entry({ id: 'storageReport', logPath: 'storage-report.log' }),
    restoreDrill: drill(),
    ...overrides,
  };
}

describe('Wartungszustand – Zustände', () => {
  it('bewertet das Alter eines Wartungslaufs', () => {
    const fresh = entry({ lastFinishedAt: '2026-12-06T04:35:00Z' });
    expect(entryState(fresh, MAINTENANCE_THRESHOLDS.retention, NOW)).toBe('ok');

    const wait = entry({ lastFinishedAt: '2026-12-04T04:35:00Z' }); // 55 h
    expect(entryState(wait, MAINTENANCE_THRESHOLDS.retention, NOW)).toBe('warn');

    const bad = entry({ lastFinishedAt: '2026-11-20T04:35:00Z' });
    expect(entryState(bad, MAINTENANCE_THRESHOLDS.retention, NOW)).toBe('bad');
  });

  it('markiert Fehler und unlesbare Logs als kritisch, fehlende als Info', () => {
    expect(entryState(entry({ outcome: 'fehler' }), MAINTENANCE_THRESHOLDS.retention, NOW)).toBe(
      'bad',
    );
    expect(
      entryState(
        entry({ error: 'Log lesen: Zugriff verweigert' }),
        MAINTENANCE_THRESHOLDS.retention,
        NOW,
      ),
    ).toBe('bad');
    expect(
      entryState(
        entry({ present: false, lastFinishedAt: null, outcome: null }),
        MAINTENANCE_THRESHOLDS.retention,
        NOW,
      ),
    ).toBe('idle');
  });

  it('bleibt bei unbekanntem/fehlendem Zeitstempel neutral', () => {
    expect(entryState(entry({ lastFinishedAt: null }), MAINTENANCE_THRESHOLDS.retention, NOW)).toBe(
      'idle',
    );
    expect(
      entryState(entry({ lastFinishedAt: 'kein-datum' }), MAINTENANCE_THRESHOLDS.retention, NOW),
    ).toBe('idle');
  });

  it('bewertet die DR-Zeit nach Tagen', () => {
    expect(restoreDrillState(drill({ lastSuccessAt: '2026-12-01T05:00:00Z' }), NOW)).toBe('ok');
    expect(restoreDrillState(drill({ lastSuccessAt: '2026-07-01T05:00:00Z' }), NOW)).toBe('warn');
    expect(restoreDrillState(drill({ lastSuccessAt: '2026-01-01T05:00:00Z' }), NOW)).toBe('bad');
    expect(restoreDrillState(drill({ present: false, lastSuccessAt: null }), NOW)).toBe('idle');
    expect(restoreDrillState(drill({ error: 'Log fehlt' }), NOW)).toBe('bad');
  });
});

describe('Wartungszustand – Anzeige', () => {
  it('formatiert Alter und Dauer deutsch', () => {
    expect(formatAge(null)).toBe('noch nie');
    expect(formatAge(0.5)).toBe('30 Min.');
    expect(formatAge(2.5)).toBe('2,5 Std.');
    expect(formatAge(72)).toBe('3,0 Tage');
    expect(formatDuration(null)).toBe('unbekannt');
    expect(formatDuration(45)).toBe('45 s');
    expect(formatDuration(125)).toBe('2 Min. 5 s');
    expect(formatDuration(180)).toBe('3 Min.');
    expect(formatDuration(3900)).toBe('1 Std. 5 Min.');
  });

  it('zeigt Outcome-Label und Ton', () => {
    expect(outcomeLabel('ok')).toBe('OK');
    expect(outcomeLabel('dry-run')).toBe('Dry-Run');
    expect(outcomeLabel('fehler')).toBe('Fehler');
    expect(outcomeLabel(null)).toBe('kein Ergebnis');
    expect(outcomeTone('ok')).toBe('ok');
    expect(outcomeTone('dry-run')).toBe('warn');
    expect(outcomeTone('fehler')).toBe('error');
  });

  it('baut die Zeilen und die DR-Zeile', () => {
    const view = buildMaintenanceView(report(), NOW);
    expect(view.rows.map((row) => row.label)).toEqual([
      'Retention',
      'DB-Wartung',
      'Speicher-Bericht',
    ]);
    expect(view.rows[0]?.state).toBe('ok');
    expect(view.rows[0]?.detail).toContain('OK');
    expect(view.rows[0]?.detail).toContain('audit:3 geloescht');
    expect(view.restoreDrill.duration).toBe('3 Min. 45 s');
    expect(view.restoreDrill.detail).toContain('letzter Restore-Drill');
    expect(maintenanceSummary(view)).toContain('Retention: ');
  });

  it('zeigt "noch nie", wenn kein Lauf protokolliert ist', () => {
    const empty = buildMaintenanceView(
      report({
        retention: entry({
          present: false,
          lastRunAt: null,
          lastFinishedAt: null,
          outcome: null,
          summary: null,
        }),
        restoreDrill: drill({ present: false, lastSuccessAt: null, durationSeconds: null }),
      }),
      NOW,
    );
    expect(empty.rows[0]?.detail).toBe('Noch kein Lauf protokolliert.');
    expect(empty.restoreDrill.duration).toBe('unbekannt');
    expect(empty.restoreDrill.detail).toContain('Noch kein erfolgreicher Restore-Drill');
  });

  it('kennt die Dry-Run-fähigen Aktionen (Whitelist-Vertrag)', () => {
    expect(supportsDryRun('retention')).toBe(true);
    expect(supportsDryRun('dbMaintenance')).toBe(true);
    expect(supportsDryRun('storageReport')).toBe(true);
    expect(supportsDryRun('backupNow')).toBe(false);
    expect(supportsDryRun('restoreDrill')).toBe(false);
    expect(supportsDryRun('cmd /c whoami')).toBe(false);
  });
});
