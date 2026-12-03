import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { systemHealth, type HealthState, type SystemHealth } from '../lib/ipc';
import {
  HEALTH_THRESHOLD_HINT,
  buildHealthRows,
  formatDateTime,
  healthBadge,
  healthSummary,
  overallState,
} from '../lib/health';
import { Alert, Button, Card, LampDot } from './ui';

const ERROR_MESSAGE =
  'Systemzustand konnte nicht gelesen werden. Was tun? Prüfe den Datenordner und versuche es erneut.';

function badgeClass(state: HealthState): string {
  return state === 'ok'
    ? 'badge-ok'
    : state === 'warn'
      ? 'badge-warn'
      : state === 'bad'
        ? 'badge-bad'
        : 'badge-idle';
}

function overallLabel(state: HealthState): string {
  if (state === 'bad') return 'Handlungsbedarf';
  if (state === 'warn') return 'Beobachten';
  if (state === 'idle') return 'Keine Daten';
  return 'Alles in Ordnung';
}

/** Kompakter Gesundheitsüberblick für das Dashboard (nur lesend). */
export function SystemHealthPanel(): ReactNode {
  const [snapshot, setSnapshot] = useState<SystemHealth | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  const refresh = useCallback(async (): Promise<void> => {
    if (!mounted.current) return;
    setBusy(true);
    setError(null);
    try {
      if (typeof systemHealth !== 'function') {
        throw new Error('IPC nicht verfügbar.');
      }
      const next = await systemHealth();
      if (!mounted.current) return;
      setSnapshot(next);
    } catch (cause) {
      if (!mounted.current) return;
      setError(cause instanceof Error ? cause.message : ERROR_MESSAGE);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  const rows = snapshot === null ? [] : buildHealthRows(snapshot);
  const overall = overallState(rows);

  return (
    <Card
      title="Systemzustand"
      description="Zertifikat, Tailscale, Backups, Datenträger, Watchdog und Server-Health auf einen Blick."
      actions={
        <Button
          data-testid="health-refresh"
          variant="secondary"
          pending={busy}
          onClick={() => void refresh()}
        >
          Jetzt prüfen
        </Button>
      }
    >
      {error !== null ? (
        <Alert>
          <span data-testid="health-error">{error}</span>
        </Alert>
      ) : null}

      {snapshot === null ? (
        <p className="muted" data-testid="health-loading" aria-busy={busy}>
          {busy ? 'Systemzustand wird geprüft …' : 'Noch keine Werte.'}
        </p>
      ) : (
        <>
          <div className="health-summary" data-testid="health-summary" data-state={overall}>
            <LampDot lamp={overall} />
            <span className="health-summary-label">{overallLabel(overall)}</span>
            <span className={`badge ${badgeClass(overall)}`}>{healthBadge(overall)}</span>
            <span className="health-summary-meta">
              {healthSummary(rows)}
              {snapshot.checkedAt ? ` · Geprüft ${formatDateTime(snapshot.checkedAt)}` : ''}
            </span>
          </div>

          <div className="health-grid" data-testid="health-grid">
            {rows.map((row) => (
              <div
                key={row.id}
                className={`health-item health-${row.state}`}
                data-testid={`health-${row.id}`}
                data-state={row.state}
                title={row.error ?? row.detail}
              >
                <div className="health-head">
                  <LampDot lamp={row.state} />
                  <span className="health-label">{row.label}</span>
                  <span className={`badge ${badgeClass(row.state)}`}>{row.badge}</span>
                </div>
                <p className="health-detail">{row.detail}</p>
                {row.error !== null ? <p className="health-error">{row.error}</p> : null}
              </div>
            ))}
          </div>

          <p className="health-legend">{HEALTH_THRESHOLD_HINT}</p>
        </>
      )}
    </Card>
  );
}
