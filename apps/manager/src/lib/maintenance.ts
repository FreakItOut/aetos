/**
 * Reine Auswertung des Wartungszustands (Retention, DB-Wartung,
 * Speicher-Bericht, DR-Dauer). Alle Schwellen liegen zentral in
 * `MAINTENANCE_THRESHOLDS`; das Rust-Backend liefert nur Messwerte.
 */

import type { HealthState, MaintenanceEntry, MaintenanceReport, RestoreDrillEntry } from './ipc';

export const MAINTENANCE_THRESHOLDS = Object.freeze({
  /** Retention läuft täglich: > 48 h ohne Lauf ist eine Warnung, > 7 Tage kritisch. */
  retention: Object.freeze({ okBelowHours: 48, warnBelowHours: 168 }),
  /** DB-Wartung läuft monatlich: > 40 Tage Warnung, > 70 Tage kritisch. */
  dbMaintenance: Object.freeze({ okBelowHours: 40 * 24, warnBelowHours: 70 * 24 }),
  /** Speicher-Bericht läuft wöchentlich: > 10 Tage Warnung, > 21 Tage kritisch. */
  storageReport: Object.freeze({ okBelowHours: 10 * 24, warnBelowHours: 21 * 24 }),
  /** Restore-Drill läuft quartalsweise: > 120 Tage Hinweis, > 210 Tage kritisch. */
  restoreDrill: Object.freeze({ okBelowDays: 120, warnBelowDays: 210 }),
});

export const MAINTENANCE_HINT =
  'Retention: täglich · DB-Wartung: monatlich · Speicher-Bericht: wöchentlich · Restore-Drill: quartalsweise';

/** Welche Aktionen bieten einen Dry-Run an? Muss zur Rust-Whitelist passen. */
export const DRY_RUN_ACTIONS: ReadonlySet<string> = new Set([
  'retention',
  'dbMaintenance',
  'storageReport',
]);

export function supportsDryRun(action: string): boolean {
  return DRY_RUN_ACTIONS.has(action);
}

/** Alter in Stunden; `null` bei fehlendem/unlesbarem Zeitstempel. */
export function ageHours(value: string | null, now: Date = new Date()): number | null {
  if (value === null || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const hours = (now.getTime() - date.getTime()) / 3_600_000;
  return hours < 0 ? 0 : hours;
}

function hoursState(
  hours: number | null,
  thresholds: { okBelowHours: number; warnBelowHours: number },
): HealthState {
  if (hours === null || !Number.isFinite(hours)) return 'idle';
  if (hours < thresholds.okBelowHours) return 'ok';
  if (hours < thresholds.warnBelowHours) return 'warn';
  return 'bad';
}

/** Zustand eines Wartungs-Eintrags: Fehler > fehlender Lauf > Alter. */
export function entryState(
  entry: MaintenanceEntry,
  thresholds: { okBelowHours: number; warnBelowHours: number },
  now: Date = new Date(),
): HealthState {
  if (entry.error !== null) return 'bad';
  // Ein gemeldeter Fehler-Lauf bleibt sichtbar, auch wenn er frisch ist.
  if (entry.outcome === 'fehler') return 'bad';
  if (!entry.present) return 'idle';
  return hoursState(ageHours(entry.lastFinishedAt, now), thresholds);
}

export function restoreDrillState(entry: RestoreDrillEntry, now: Date = new Date()): HealthState {
  if (entry.error !== null) return 'bad';
  if (!entry.present || entry.lastSuccessAt === null) return 'idle';
  const days = (ageHours(entry.lastSuccessAt, now) ?? 0) / 24;
  if (days < MAINTENANCE_THRESHOLDS.restoreDrill.okBelowDays) return 'ok';
  if (days < MAINTENANCE_THRESHOLDS.restoreDrill.warnBelowDays) return 'warn';
  return 'bad';
}

function germanNumber(value: number, digits: number): string {
  return value.toFixed(digits).replace('.', ',');
}

/** Alter wie im Health-Panel ("2,5 Std.", "3 Tage"). */
export function formatAge(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours)) return 'noch nie';
  if (hours < 1) return `${Math.max(0, Math.round(hours * 60))} Min.`;
  if (hours < 48) return `${germanNumber(hours, 1)} Std.`;
  return `${germanNumber(hours / 24, 1)} Tage`;
}

/** DR-Dauer menschenlesbar (analog zu Rust `format_duration`). */
export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return 'unbekannt';
  const total = Math.round(seconds);
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) {
    const rest = total % 60;
    return rest === 0 ? `${minutes} Min.` : `${minutes} Min. ${rest} s`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} Std.` : `${hours} Std. ${rest} Min.`;
}

export type OutcomeTone = 'ok' | 'warn' | 'error' | 'neutral';

export function outcomeTone(outcome: string | null): OutcomeTone {
  if (outcome === null) return 'neutral';
  if (outcome === 'ok') return 'ok';
  if (outcome === 'dry-run') return 'warn';
  if (outcome === 'fehler') return 'error';
  return 'neutral';
}

export function outcomeLabel(outcome: string | null): string {
  if (outcome === null) return 'kein Ergebnis';
  if (outcome === 'ok') return 'OK';
  if (outcome === 'dry-run') return 'Dry-Run';
  if (outcome === 'fehler') return 'Fehler';
  return outcome;
}

export interface MaintenanceRow {
  id: 'retention' | 'dbMaintenance' | 'storageReport';
  label: string;
  state: HealthState;
  badge: string;
  detail: string;
  error: string | null;
}

function stateBadge(state: HealthState): string {
  return state === 'ok'
    ? 'OK'
    : state === 'warn'
      ? 'Warnung'
      : state === 'bad'
        ? 'Kritisch'
        : 'Info';
}

function entryRow(
  id: MaintenanceRow['id'],
  label: string,
  entry: MaintenanceEntry,
  thresholds: { okBelowHours: number; warnBelowHours: number },
  now: Date,
): MaintenanceRow {
  const state = entryState(entry, thresholds, now);
  const age = ageHours(entry.lastFinishedAt, now);
  let detail: string;
  if (entry.error !== null) {
    detail = 'Wartungs-Log ist nicht lesbar.';
  } else if (!entry.present) {
    detail = 'Noch kein Lauf protokolliert.';
  } else {
    const parts: string[] = [`zuletzt ${formatAge(age)}`];
    const label = outcomeLabel(entry.outcome);
    parts.push(label);
    if (entry.summary !== null && entry.summary !== '') parts.push(entry.summary);
    detail = parts.join(' · ');
  }
  return {
    id,
    label,
    state,
    badge: stateBadge(state),
    detail,
    error: entry.error,
  };
}

export interface MaintenanceView {
  rows: MaintenanceRow[];
  restoreDrill: {
    state: HealthState;
    badge: string;
    detail: string;
    duration: string;
    archive: string | null;
    error: string | null;
  };
}

/** Baut die Anzeige für die Wartungskarte; rein funktional. */
export function buildMaintenanceView(
  report: MaintenanceReport,
  now: Date = new Date(),
): MaintenanceView {
  const rows: MaintenanceRow[] = [
    entryRow('retention', 'Retention', report.retention, MAINTENANCE_THRESHOLDS.retention, now),
    entryRow(
      'dbMaintenance',
      'DB-Wartung',
      report.dbMaintenance,
      MAINTENANCE_THRESHOLDS.dbMaintenance,
      now,
    ),
    entryRow(
      'storageReport',
      'Speicher-Bericht',
      report.storageReport,
      MAINTENANCE_THRESHOLDS.storageReport,
      now,
    ),
  ];

  const drill = report.restoreDrill;
  const drillState = restoreDrillState(drill, now);
  let drillDetail: string;
  if (drill.error !== null) {
    drillDetail = 'Restore-Drill-Log ist nicht lesbar.';
  } else if (!drill.present || drill.lastSuccessAt === null) {
    drillDetail = 'Noch kein erfolgreicher Restore-Drill protokolliert.';
  } else {
    const age = ageHours(drill.lastSuccessAt, now);
    const days = age === null ? null : Math.floor(age / 24);
    drillDetail =
      `letzter Restore-Drill vor ${formatAge(age)}` +
      (days === null ? '' : ` (${days} Tage)`) +
      (drill.archive !== null ? ` · ${drill.archive}` : '');
  }

  return {
    rows,
    restoreDrill: {
      state: drillState,
      badge: stateBadge(drillState),
      detail: drillDetail,
      duration:
        typeof drill.durationLabel === 'string' && drill.durationLabel !== ''
          ? drill.durationLabel
          : formatDuration(drill.durationSeconds),
      archive: drill.archive,
      error: drill.error,
    },
  };
}

/** Kompaktzeile für die Karte ("Retention zuletzt 2,1 Std. · OK …"). */
export function maintenanceSummary(view: MaintenanceView): string {
  return view.rows.map((row) => `${row.label}: ${row.detail}`).join(' · ');
}
