/**
 * Reine Auswertung des Systemzustands (Ampel-Schwellen, Formatierung, Zeilen).
 *
 * Alle Schwellen liegen zentral in `HEALTH_THRESHOLDS`. Das Rust-Backend
 * liefert nur Messwerte; so ist die Bewertung ohne IPC testbar.
 */

import type { HealthState, SystemHealth } from './ipc';

export const HEALTH_THRESHOLDS = Object.freeze({
  /** Zertifikat: > 30 Tage ok, 8–30 Tage Warnung, <= 7 Tage kritisch. */
  cert: Object.freeze({ okAboveDays: 30, warnFromDays: 8 }),
  /** Backups: < 30 h ok, < 54 h Warnung, sonst kritisch. */
  backup: Object.freeze({ okBelowHours: 30, warnBelowHours: 54 }),
  /** Datenträger: >= 20 % frei ok, >= 10 % Warnung, sonst kritisch. */
  disk: Object.freeze({ okFromPercent: 20, warnFromPercent: 10 }),
});

export const HEALTH_THRESHOLD_HINT =
  'Zertifikat: > 30 T ok · 8–30 T Warnung · ≤ 7 T kritisch · ' +
  'Backups: < 30 h ok · < 54 h Warnung · Datenträger: ≥ 20 % frei ok · ≥ 10 % Warnung';

export function certificateState(daysRemaining: number | null): HealthState {
  if (daysRemaining === null || !Number.isFinite(daysRemaining)) return 'idle';
  if (daysRemaining > HEALTH_THRESHOLDS.cert.okAboveDays) return 'ok';
  if (daysRemaining >= HEALTH_THRESHOLDS.cert.warnFromDays) return 'warn';
  return 'bad';
}

export function backupAgeState(ageHours: number | null): HealthState {
  if (ageHours === null || !Number.isFinite(ageHours)) return 'idle';
  if (ageHours < HEALTH_THRESHOLDS.backup.okBelowHours) return 'ok';
  if (ageHours < HEALTH_THRESHOLDS.backup.warnBelowHours) return 'warn';
  return 'bad';
}

export function diskFreeState(freePercent: number | null): HealthState {
  if (freePercent === null || !Number.isFinite(freePercent)) return 'warn';
  if (freePercent >= HEALTH_THRESHOLDS.disk.okFromPercent) return 'ok';
  if (freePercent >= HEALTH_THRESHOLDS.disk.warnFromPercent) return 'warn';
  return 'bad';
}

export function healthBadge(state: HealthState): string {
  return state === 'ok' ? 'OK' : state === 'warn' ? 'Warnung' : state === 'bad' ? 'Kritisch' : 'Info';
}

export function healthLamp(state: HealthState): HealthState {
  return state;
}

export function overallState(rows: HealthRow[]): HealthState {
  if (rows.some((row) => row.state === 'bad')) return 'bad';
  if (rows.some((row) => row.state === 'warn')) return 'warn';
  if (rows.length === 0 || rows.every((row) => row.state === 'idle')) return 'idle';
  return 'ok';
}

export function healthSummary(rows: HealthRow[]): string {
  const counts = { ok: 0, warn: 0, bad: 0, idle: 0 };
  for (const row of rows) counts[row.state] += 1;
  const parts: string[] = [];
  if (counts.ok > 0) parts.push(`${counts.ok} ok`);
  if (counts.warn > 0) parts.push(`${counts.warn} Warnung${counts.warn === 1 ? '' : 'en'}`);
  if (counts.bad > 0) parts.push(`${counts.bad} kritisch`);
  if (counts.idle > 0 && parts.length === 0) parts.push(`${counts.idle} ohne Daten`);
  return parts.join(' · ');
}

export interface HealthRow {
  id: string;
  label: string;
  state: HealthState;
  badge: string;
  detail: string;
  error: string | null;
}

function germanNumber(value: number, digits: number): string {
  return value.toFixed(digits).replace('.', ',');
}

export function formatAgeHours(ageHours: number | null): string {
  if (ageHours === null || !Number.isFinite(ageHours)) return 'unbekannt';
  if (ageHours < 1) return `${Math.max(0, Math.round(ageHours * 60))} Min.`;
  if (ageHours < 48) return `${germanNumber(ageHours, 1)} Std.`;
  return `${germanNumber(ageHours / 24, 1)} Tage`;
}

export function formatDays(days: number): string {
  return `${germanNumber(days, 1)} Tage`;
}

export function formatGigabytes(bytes: number): string {
  return `${germanNumber(bytes / 1024 ** 3, 1)} GB`;
}

export function formatPercent(percent: number): string {
  return `${germanNumber(percent, 1)} %`;
}

export function formatDateTime(value: string | null): string {
  if (value === null || value === '') return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('de-DE');
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function buildCertRow(cert: SystemHealth['cert']): HealthRow {
  const state: HealthState = !cert.present
    ? 'idle'
    : cert.error !== null
      ? 'bad'
      : certificateState(cert.daysRemaining);
  let detail: string;
  if (!cert.present) {
    detail = 'Keine cert.pem gefunden (nur für HTTPS/Tailscale nötig).';
  } else if (cert.error !== null) {
    detail = 'Ablaufdatum des Zertifikats ist nicht lesbar.';
  } else if (cert.daysRemaining !== null && cert.daysRemaining < 0) {
    detail = `Abgelaufen seit ${formatDays(Math.abs(cert.daysRemaining))}.`;
  } else {
    detail = `Noch ${formatDays(cert.daysRemaining ?? 0)} gültig · bis ${formatDateTime(cert.notAfter)}`;
  }
  return {
    id: 'cert',
    label: 'TLS-Zertifikat',
    state,
    badge: healthBadge(state),
    detail,
    error: cert.error,
  };
}

function buildTailscaleRow(tailscale: SystemHealth['tailscale']): HealthRow {
  let state: HealthState;
  let detail: string;
  if (!tailscale.installed) {
    state = 'idle';
    detail = 'Tailscale ist nicht installiert.';
  } else if (tailscale.error !== null) {
    state = 'bad';
    detail = 'Tailscale-Status nicht verfügbar.';
  } else if (tailscale.backendState === 'Running') {
    state = 'ok';
    detail = `${tailscale.backendState} · online · ${tailscale.ip ?? 'ohne IPv4'}${tailscale.hostname ? ` · ${tailscale.hostname}` : ''}`;
  } else {
    state = 'bad';
    detail = `${tailscale.backendState ?? 'unbekannt'} · offline${tailscale.ip ? ` · ${tailscale.ip}` : ''}`;
  }
  return {
    id: 'tailscale',
    label: 'Tailscale',
    state,
    badge: healthBadge(state),
    detail,
    error: tailscale.error,
  };
}

function buildLocalBackupRow(backup: SystemHealth['localBackup']): HealthRow {
  const state: HealthState =
    backup.error !== null ? 'bad' : !backup.present ? 'bad' : backupAgeState(backup.ageHours);
  const detail = backup.error !== null
    ? 'Backup-Ordner ist nicht lesbar.'
    : !backup.present
      ? 'Noch kein lokales Backup gefunden.'
      : `Letztes Backup ${formatAgeHours(backup.ageHours)} alt · ${backup.id ?? '—'}`;
  return {
    id: 'local-backup',
    label: 'Letztes lokales Backup',
    state,
    badge: healthBadge(state),
    detail,
    error: backup.error,
  };
}

function buildOffsiteRow(backup: SystemHealth['offsiteBackup']): HealthRow {
  let state: HealthState;
  let detail: string;
  if (backup.error !== null) {
    state = 'bad';
    detail = 'Off-site-Log ist nicht lesbar.';
  } else if (!backup.present) {
    state = 'bad';
    detail = 'Noch kein erfolgreicher Off-site-Lauf protokolliert.';
  } else if (!backup.fileExists) {
    state = 'bad';
    detail = `Datei fehlt in ${backup.target}.`;
  } else {
    state = backupAgeState(backup.ageHours);
    detail =
      `${formatAgeHours(backup.ageHours)} alt · ${basename(backup.file ?? '')}` +
      `${backup.ranAt ? ` · ${backup.ranAt}` : ''} → ${backup.target}`;
  }
  return {
    id: 'offsite-backup',
    label: 'Off-site-Backup',
    state,
    badge: healthBadge(state),
    detail,
    error: backup.error,
  };
}

function buildDiskRow(disk: SystemHealth['disks'][number]): HealthRow {
  const state: HealthState = disk.error !== null ? 'warn' : diskFreeState(disk.freePercent);
  const detail = disk.error !== null
    ? 'Laufwerk nicht verfügbar.'
    : `${formatPercent(disk.freePercent)} frei · ${formatGigabytes(disk.freeBytes)} von ${formatGigabytes(disk.totalBytes)}`;
  return {
    id: `disk-${disk.name.toLowerCase()}`,
    label: `Datenträger ${disk.name}:`,
    state,
    badge: healthBadge(state),
    detail,
    error: disk.error,
  };
}

function buildWatchdogRow(watchdog: SystemHealth['watchdog']): HealthRow {
  let state: HealthState;
  let detail: string;
  if (watchdog.error !== null) {
    state = 'bad';
    detail = 'Watchdog-Log ist nicht lesbar.';
  } else if (watchdog.desktopFlag) {
    state = 'bad';
    detail = `Störungs-Flag auf dem Desktop: ${watchdog.flagPath}`;
  } else if (watchdog.lastLine === null) {
    state = 'idle';
    detail = 'Kein Watchdog-Log gefunden (nur im Native-Modus aktiv) · kein Störungs-Flag.';
  } else {
    state = 'ok';
    detail =
      `${watchdog.lastLine} · kein Störungs-Flag` +
      `${watchdog.lastRestart ? ` · letzter Neustart ${formatDateTime(watchdog.lastRestart)}` : ''}`;
  }
  return {
    id: 'watchdog',
    label: 'Watchdog',
    state,
    badge: healthBadge(state),
    detail,
    error: watchdog.error,
  };
}

function buildServerRow(server: SystemHealth['server']): HealthRow {
  const state: HealthState = server.reachable ? 'ok' : 'bad';
  const detail = server.reachable
    ? `HTTP ${server.statusCode ?? 200}${server.latencyMs !== null ? ` · ${server.latencyMs} ms` : ''}`
    : server.statusCode !== null
      ? `HTTP ${server.statusCode} · nicht bereit`
      : 'Nicht erreichbar.';
  return {
    id: 'server',
    label: 'Server-Health (readyz)',
    state,
    badge: healthBadge(state),
    detail,
    error: server.error,
  };
}

/** Baut die Anzeigezeilen; jede Zeile trägt ihren eigenen Zustand und Fehler. */
export function buildHealthRows(snapshot: SystemHealth): HealthRow[] {
  return [
    buildCertRow(snapshot.cert),
    buildTailscaleRow(snapshot.tailscale),
    buildLocalBackupRow(snapshot.localBackup),
    buildOffsiteRow(snapshot.offsiteBackup),
    ...snapshot.disks.map(buildDiskRow),
    buildWatchdogRow(snapshot.watchdog),
    buildServerRow(snapshot.server),
  ];
}
