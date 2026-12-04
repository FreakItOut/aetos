/**
 * Reine SVG-Sparkline-Geometrie für den Health-Verlauf.
 *
 * Keine Chart-Bibliothek: nur Pfadpunkte, Downsampling und Formatierung.
 * Alles hier ist ohne DOM/IPC testbar; die Darstellung liegt in
 * `components/Sparkline.tsx`.
 */

import type { HealthSample } from './ipc';
import { formatAgeHours } from './health';

export const SPARKLINE_WIDTH = 180;
export const SPARKLINE_HEIGHT = 44;
export const SPARKLINE_PADDING = 4;
/** Mehr Punkte bringen in einer 180-px-SVG keine Information. */
export const SPARKLINE_MAX_POINTS = 60;

export interface SparkSample {
  at: string;
  value: number;
}

export interface SparkPoint {
  x: number;
  y: number;
  value: number;
}

export interface SparkGeometry {
  path: string;
  areaPath: string;
  points: SparkPoint[];
  min: number;
  max: number;
  width: number;
  height: number;
}

export type SparkMetric = 'disk' | 'readyz' | 'backup';

/** Filtert fehlende/kaputte Messwerte, ohne die Reihenfolge zu ändern. */
export function collectSeries(
  history: readonly HealthSample[],
  pick: (sample: HealthSample) => number | null | undefined,
): SparkSample[] {
  const series: SparkSample[] = [];
  for (const sample of history) {
    const value = pick(sample);
    if (typeof value === 'number' && Number.isFinite(value)) {
      series.push({ at: sample.at, value });
    }
  }
  return series;
}

/** Gleichmäßige Ausdünnung inklusive erstem und letztem Punkt. */
export function downsample<T>(items: readonly T[], max: number = SPARKLINE_MAX_POINTS): T[] {
  if (max <= 0 || items.length === 0) return [];
  if (items.length <= max) return items.slice();
  if (max === 1) return [items[items.length - 1] as T];
  const out: T[] = [];
  const step = (items.length - 1) / (max - 1);
  for (let index = 0; index < max; index += 1) {
    const source = Math.round(index * step);
    const item = items[source];
    if (item !== undefined && out[out.length - 1] !== item) out.push(item);
  }
  return out;
}

export function sparklineGeometry(
  values: readonly number[],
  width: number = SPARKLINE_WIDTH,
  height: number = SPARKLINE_HEIGHT,
  padding: number = SPARKLINE_PADDING,
): SparkGeometry | null {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) return null;

  const innerWidth = Math.max(1, width - padding * 2);
  const innerHeight = Math.max(1, height - padding * 2);
  const min = Math.min(...finite);
  const max = Math.max(...finite);
  const span = max - min;
  const points: SparkPoint[] = finite.map((value, index) => {
    const ratioX = finite.length === 1 ? 0.5 : index / (finite.length - 1);
    const ratioY = span === 0 ? 0.5 : (value - min) / span;
    return {
      x: padding + ratioX * innerWidth,
      y: height - padding - ratioY * innerHeight,
      value,
    };
  });

  const path = points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${round(point.x)} ${round(point.y)}`)
    .join(' ');
  const first = points[0];
  const last = points[points.length - 1];
  const areaPath =
    first !== undefined && last !== undefined
      ? `${path} L${round(last.x)} ${height - padding} L${round(first.x)} ${height - padding} Z`
      : '';

  return { path, areaPath, points, min, max, width, height };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

export function formatClock(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

export function formatSparkValue(metric: SparkMetric, value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (metric === 'disk') return `${value.toFixed(1).replace('.', ',')} %`;
  if (metric === 'readyz') return `${Math.round(value)} ms`;
  return formatAgeHours(value);
}

export function sparkMetricLabel(metric: SparkMetric): string {
  if (metric === 'disk') return 'Freier Speicher C:';
  if (metric === 'readyz') return 'readyz-Latenz';
  return 'Backup-Alter';
}

export function pickSeries(
  history: readonly HealthSample[],
  metric: SparkMetric,
): SparkSample[] {
  if (metric === 'disk') return collectSeries(history, (sample) => sample.diskCFreePercent);
  if (metric === 'readyz') return collectSeries(history, (sample) => sample.readyzLatencyMs);
  return collectSeries(history, (sample) => sample.backupAgeHours);
}
