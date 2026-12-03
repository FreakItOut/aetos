import { describe, expect, it } from 'vitest';
import {
  HEALTH_THRESHOLDS,
  backupAgeState,
  certificateState,
  diskFreeState,
  formatAgeHours,
  formatGigabytes,
  overallState,
  type HealthRow,
} from './health';

function row(state: HealthRow['state']): HealthRow {
  return { id: state, label: state, state, badge: state, detail: '', error: null };
}

describe('Systemzustand-Schwellen', () => {
  it('bewertet Zertifikatstage: >30 ok, 8–30 Warnung, <=7 kritisch', () => {
    expect(certificateState(null)).toBe('idle');
    expect(certificateState(31)).toBe('ok');
    expect(certificateState(30)).toBe('warn');
    expect(certificateState(8)).toBe('warn');
    expect(certificateState(7)).toBe('bad');
    expect(certificateState(0)).toBe('bad');
    expect(certificateState(-3)).toBe('bad');
    expect(HEALTH_THRESHOLDS.cert.okAboveDays).toBe(30);
    expect(HEALTH_THRESHOLDS.cert.warnFromDays).toBe(8);
  });

  it('bewertet Backup-Alter: <30h ok, <54h Warnung, sonst kritisch', () => {
    expect(backupAgeState(null)).toBe('idle');
    expect(backupAgeState(0)).toBe('ok');
    expect(backupAgeState(29.9)).toBe('ok');
    expect(backupAgeState(30)).toBe('warn');
    expect(backupAgeState(53.9)).toBe('warn');
    expect(backupAgeState(54)).toBe('bad');
    expect(backupAgeState(120)).toBe('bad');
    expect(HEALTH_THRESHOLDS.backup.okBelowHours).toBe(30);
    expect(HEALTH_THRESHOLDS.backup.warnBelowHours).toBe(54);
  });

  it('bewertet freien Datenträger: >=20% ok, >=10% Warnung, sonst kritisch', () => {
    expect(diskFreeState(20)).toBe('ok');
    expect(diskFreeState(19.9)).toBe('warn');
    expect(diskFreeState(10)).toBe('warn');
    expect(diskFreeState(9.9)).toBe('bad');
    expect(diskFreeState(null)).toBe('warn');
    expect(HEALTH_THRESHOLDS.disk.okFromPercent).toBe(20);
    expect(HEALTH_THRESHOLDS.disk.warnFromPercent).toBe(10);
  });

  it('fasst Gesamtzustand zusammen (bad schlägt warn schlägt ok)', () => {
    expect(overallState([row('ok'), row('idle')])).toBe('ok');
    expect(overallState([row('ok'), row('warn')])).toBe('warn');
    expect(overallState([row('warn'), row('bad')])).toBe('bad');
    expect(overallState([row('idle')])).toBe('idle');
    expect(overallState([])).toBe('idle');
  });

  it('formatiert Alter und Größen lesbar', () => {
    expect(formatAgeHours(0.5)).toBe('30 Min.');
    expect(formatAgeHours(12.34)).toBe('12,3 Std.');
    expect(formatAgeHours(72)).toBe('3,0 Tage');
    expect(formatAgeHours(null)).toBe('unbekannt');
    expect(formatGigabytes(1024 ** 3)).toBe('1,0 GB');
  });
});
