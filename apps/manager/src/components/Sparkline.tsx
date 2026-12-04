import { useMemo, type ReactNode } from 'react';
import {
  SPARKLINE_HEIGHT,
  SPARKLINE_WIDTH,
  downsample,
  formatClock,
  formatSparkValue,
  sparkMetricLabel,
  sparklineGeometry,
  type SparkMetric,
  type SparkSample,
} from '../lib/sparkline';

/**
 * Kleine SVG-Sparkline ohne Chart-Bibliothek.
 * `title` je Punkt liefert den minimalen Tooltip; Achsen sind auf
 * Min/Max und den Zeitraum reduziert.
 */
export function Sparkline({
  testId,
  metric,
  samples,
}: {
  testId: string;
  metric: SparkMetric;
  samples: SparkSample[];
}): ReactNode {
  const points = useMemo(() => downsample(samples), [samples]);
  const geometry = useMemo(
    () => sparklineGeometry(points.map((point) => point.value)),
    [points],
  );
  const label = sparkMetricLabel(metric);

  if (points.length === 0 || geometry === null) {
    return (
      <div className="sparkline" data-testid={testId} data-state="empty">
        <div className="sparkline-head">
          <span className="sparkline-label">{label}</span>
          <span className="sparkline-last">Keine Daten</span>
        </div>
        <p className="sparkline-empty">
          Noch keine Messwerte. Der Verlauf wird automatisch ergänzt.
        </p>
      </div>
    );
  }

  const first = points[0];
  const last = points[points.length - 1];
  const summary =
    first !== undefined && last !== undefined
      ? `${formatSparkValue(metric, last.value)}${
          points.length > 1
            ? ` · ${formatSparkValue(metric, geometry.min)}–${formatSparkValue(metric, geometry.max)}`
            : ''
        }`
      : '';

  return (
    <div className="sparkline" data-testid={testId} data-state="ready">
      <div className="sparkline-head">
        <span className="sparkline-label">{label}</span>
        <span className="sparkline-last" data-testid={`${testId}-value`}>
          {summary}
        </span>
      </div>
      <div className="sparkline-body">
        <span className="sparkline-axis" aria-hidden="true">
          {formatSparkValue(metric, geometry.max)}
        </span>
        <svg
          className="sparkline-svg"
          viewBox={`0 0 ${SPARKLINE_WIDTH} ${SPARKLINE_HEIGHT}`}
          role="img"
          aria-label={`${label}: ${summary}`}
          preserveAspectRatio="none"
        >
          <path className="sparkline-area" d={geometry.areaPath} />
          <path className="sparkline-line" d={geometry.path} />
          {geometry.points.map((point, index) => {
            const sample = points[index];
            return (
              <circle
                key={`${point.x}-${point.y}-${index}`}
                className="sparkline-dot"
                cx={point.x}
                cy={point.y}
                r={index === geometry.points.length - 1 ? 1.8 : 0.9}
              >
                {sample !== undefined ? (
                  <title>
                    {`${formatClock(sample.at)} · ${formatSparkValue(metric, point.value)}`}
                  </title>
                ) : null}
              </circle>
            );
          })}
        </svg>
        <span className="sparkline-axis" aria-hidden="true">
          {formatSparkValue(metric, geometry.min)}
        </span>
      </div>
      <div className="sparkline-times" aria-hidden="true">
        <span>{formatClock(first?.at ?? '')}</span>
        <span>{formatClock(last?.at ?? '')}</span>
      </div>
    </div>
  );
}
