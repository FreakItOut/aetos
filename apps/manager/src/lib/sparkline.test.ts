import { describe, expect, it } from 'vitest';
import type { HealthSample } from './ipc';
import {
  SPARKLINE_MAX_POINTS,
  collectSeries,
  downsample,
  formatClock,
  formatSparkValue,
  pickSeries,
  sparklineGeometry,
} from './sparkline';

function sample(overrides: Partial<HealthSample> = {}): HealthSample {
  return {
    at: '2026-12-04T10:00:00Z',
    diskCFreePercent: 42.5,
    readyzLatencyMs: 12,
    backupAgeHours: 3,
    offsiteAgeHours: null,
    ...overrides,
  };
}

describe('Sparkline-Daten', () => {
  it('filtert fehlende und kaputte Werte', () => {
    const series = collectSeries(
      [
        sample({ diskCFreePercent: null }),
        sample({ diskCFreePercent: 20 }),
        sample({ diskCFreePercent: Number.NaN }),
        sample({ diskCFreePercent: 30 }),
      ],
      (entry) => entry.diskCFreePercent,
    );
    expect(series.map((point) => point.value)).toEqual([20, 30]);
  });

  it('wählt die richtige Messreihe je Kennzahl', () => {
    const history = [
      sample({ at: '2026-12-04T10:00:00Z' }),
      sample({ at: '2026-12-04T10:01:00Z', backupAgeHours: null, readyzLatencyMs: null }),
    ];
    expect(pickSeries(history, 'disk')).toHaveLength(2);
    expect(pickSeries(history, 'readyz')).toHaveLength(1);
    expect(pickSeries(history, 'backup')).toHaveLength(1);
  });

  it('dünnt gleichmäßig aus und behält Anfang und Ende', () => {
    const items = Array.from({ length: 500 }, (_, index) => index);
    const reduced = downsample(items, 50);
    expect(reduced.length).toBeLessThanOrEqual(50);
    expect(reduced[0]).toBe(0);
    expect(reduced[reduced.length - 1]).toBe(499);
    expect(downsample(items, SPARKLINE_MAX_POINTS).length).toBeLessThanOrEqual(
      SPARKLINE_MAX_POINTS,
    );
    expect(downsample([], 10)).toEqual([]);
  });

  it('liefert keine Geometrie ohne Daten', () => {
    expect(sparklineGeometry([])).toBeNull();
    expect(sparklineGeometry([Number.NaN])).toBeNull();
  });

  it('baut einen gültigen Pfad und skaliert zwischen min/max', () => {
    const geometry = sparklineGeometry([10, 20, 30]);
    expect(geometry).not.toBeNull();
    expect(geometry?.path.startsWith('M')).toBe(true);
    expect(geometry?.path).toContain('L');
    expect(geometry?.min).toBe(10);
    expect(geometry?.max).toBe(30);
    expect(geometry?.areaPath.endsWith('Z')).toBe(true);
    // Höherer Wert liegt weiter oben (kleineres y).
    const first = geometry?.points[0];
    const last = geometry?.points[2];
    expect(first && last && last.y < first.y).toBe(true);
  });

  it('bleibt bei einem einzelnen Punkt und konstanten Werten stabil', () => {
    const single = sparklineGeometry([42]);
    expect(single?.path).toMatch(/^M[\d.]+ [\d.]+$/);
    expect(Number.isFinite(single?.points[0]?.x)).toBe(true);
    const flat = sparklineGeometry([5, 5, 5]);
    expect(flat?.points.every((point) => Number.isFinite(point.y))).toBe(true);
    expect(flat?.points[0]?.y).toBe(flat?.points[2]?.y);
  });

  it('formatiert Werte und Uhrzeiten lesbar', () => {
    expect(formatSparkValue('disk', 42.25)).toBe('42,3 %');
    expect(formatSparkValue('readyz', 12.7)).toBe('13 ms');
    expect(formatSparkValue('backup', 3)).toBe('3,0 Std.');
    expect(formatClock('kein datum')).toBe('kein datum');
    expect(formatClock('2026-12-04T10:05:00Z')).toMatch(/\d{2}:\d{2}/);
  });
});
