import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  opsActionsStatus,
  runOpsAction as runOpsActionCommand,
  systemHealth,
  type HealthState,
  type OpsActionId,
  type OpsActionResult,
  type OpsActionStatus,
  type SystemHealth,
} from '../lib/ipc';
import {
  HEALTH_THRESHOLD_HINT,
  buildHealthRows,
  formatDateTime,
  healthBadge,
  healthSummary,
  overallState,
} from '../lib/health';
import { Alert, Button, Card, LampDot } from './ui';
import { confirmAction, usePreferences } from '../lib/preferences';

const ERROR_MESSAGE =
  'Systemzustand konnte nicht gelesen werden. Was tun? Prüfe den Datenordner und versuche es erneut.';

interface OpsActionMeta {
  id: OpsActionId;
  label: string;
  hint: string;
  confirm: string;
  warning?: string;
  dangerous?: boolean;
}

const OPS_ACTIONS: OpsActionMeta[] = [
  {
    id: 'backupNow',
    label: 'Backup jetzt',
    hint: 'Erstellt sofort ein lokales Backup über createBackup().',
    confirm: 'Lokales Backup jetzt erstellen?',
  },
  {
    id: 'offsiteBackup',
    label: 'Off-site-Backup jetzt',
    hint: 'Verschlüsselt das neueste lokale Backup und legt es am Off-site-Ziel ab.',
    confirm:
      'Off-site-Backup jetzt starten? Das neueste lokale Backup wird verschlüsselt und zum Off-site-Ziel kopiert.',
  },
  {
    id: 'restoreDrill',
    label: 'Restore-Drill jetzt',
    hint: 'Prüft das neueste Off-site-Backup (Hash, Archiv, pg_restore). Schreibt nichts in die Datenbank.',
    confirm:
      'Restore-Drill jetzt starten? Er prüft das neueste Off-site-Backup und schreibt nichts in die laufende Datenbank.',
  },
  {
    id: 'testAlert',
    label: 'Alarm testen',
    hint: 'Sendet einen Testalarm über alert.ps1 (Level info).',
    confirm: 'Testalarm jetzt senden?',
  },
  {
    id: 'watchdog',
    label: 'Watchdog jetzt',
    hint: 'Führt den Watchdog-Lauf jetzt aus und protokolliert das Ergebnis.',
    confirm: 'Watchdog jetzt ausführen?',
  },
  {
    id: 'certRenew',
    label: 'Zertifikat erneuern',
    hint: 'Erneuert das TLS-Zertifikat über cert-renew.ps1.',
    warning: 'Achtung: Stack-Neustart, ca. 1–2 Minuten nicht erreichbar.',
    confirm:
      'Zertifikat wirklich erneuern?\n\nDer Server-Stack wird dafür neu gestartet und ist etwa 1–2 Minuten nicht erreichbar. Nur fortfahren, wenn gerade keine Nutzer aktiv sind.',
    dangerous: true,
  },
];

interface ActionRun {
  pending: boolean;
  result?: OpsActionResult;
  error?: string;
}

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

function runState(run: ActionRun): 'pending' | 'success' | 'error' {
  if (run.pending) return 'pending';
  if (run.error !== undefined) return 'error';
  if (run.result !== undefined) {
    return run.result.ok && !run.result.timedOut ? 'success' : 'error';
  }
  return 'pending';
}

function resultLine(action: OpsActionMeta, run: ActionRun): string {
  if (run.pending) return `${action.label}: läuft …`;
  if (run.error !== undefined) return `${action.label} fehlgeschlagen: ${run.error}`;
  const result = run.result;
  if (result === undefined) return '';
  if (result.timedOut) {
    return `${action.label}: Zeitüberschreitung nach 15 Minuten. ${result.output}`;
  }
  if (result.ok) {
    return `${action.label}: erfolgreich. ${result.output}`;
  }
  const code = result.exitCode === null ? 'ohne Exitcode' : `Exit ${result.exitCode}`;
  return `${action.label} fehlgeschlagen (${code}). ${result.output}`;
}

/** Kompakter Gesundheitsüberblick für das Dashboard inkl. Wartungsaktionen. */
export function SystemHealthPanel(): ReactNode {
  const { preferences } = usePreferences();
  const [snapshot, setSnapshot] = useState<SystemHealth | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<Partial<
    Record<OpsActionId, OpsActionStatus>
  > | null>(null);
  const [actionStatusError, setActionStatusError] = useState<string | null>(null);
  const [actionRuns, setActionRuns] = useState<Partial<Record<OpsActionId, ActionRun>>>({});
  const mounted = useRef(true);
  const actionLock = useRef(false);

  const refresh = useCallback(async (showBusy = true): Promise<void> => {
    if (!mounted.current) return;
    if (showBusy) setBusy(true);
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
      if (mounted.current && showBusy) setBusy(false);
    }
  }, []);

  const loadActionStatus = useCallback(async (): Promise<void> => {
    try {
      if (typeof opsActionsStatus !== 'function') {
        throw new Error('IPC nicht verfügbar.');
      }
      const list = await opsActionsStatus();
      if (!mounted.current) return;
      const map: Partial<Record<OpsActionId, OpsActionStatus>> = {};
      for (const entry of list) {
        if (OPS_ACTIONS.some((action) => action.id === entry.action)) {
          map[entry.action as OpsActionId] = entry;
        }
      }
      setActionStatus(map);
      setActionStatusError(null);
    } catch (cause) {
      if (!mounted.current) return;
      setActionStatus({});
      setActionStatusError(
        cause instanceof Error
          ? `Verfügbarkeit der Wartungsaktionen konnte nicht geprüft werden: ${cause.message}`
          : 'Verfügbarkeit der Wartungsaktionen konnte nicht geprüft werden.',
      );
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    void loadActionStatus();
    return () => {
      mounted.current = false;
    };
  }, [refresh, loadActionStatus]);

  useEffect(() => {
    if (preferences.autoRefreshSeconds <= 0) return;
    const timer = setInterval(() => {
      void refresh(false);
      void loadActionStatus();
    }, preferences.autoRefreshSeconds * 1000);
    return () => clearInterval(timer);
  }, [preferences.autoRefreshSeconds, refresh, loadActionStatus]);

  const rows = snapshot === null ? [] : buildHealthRows(snapshot);
  const overall = overallState(rows);
  const actionBusy = Object.values(actionRuns).some((entry) => entry?.pending === true);
  const actions = actionStatus === null
    ? []
    : OPS_ACTIONS.filter((action) => actionStatus[action.id] !== undefined);

  async function executeAction(action: OpsActionMeta): Promise<void> {
    const status = actionStatus?.[action.id];
    if (status === undefined || !status.available || actionLock.current) return;
    if (!confirmAction(preferences, action.confirm)) return;

    actionLock.current = true;
    setActionRuns((previous) => ({
      ...previous,
      [action.id]: { pending: true },
    }));
    try {
      if (typeof runOpsActionCommand !== 'function') {
        throw new Error('IPC nicht verfügbar.');
      }
      const result = await runOpsActionCommand(action.id);
      if (!mounted.current) return;
      setActionRuns((previous) => ({
        ...previous,
        [action.id]: { pending: false, result },
      }));
    } catch (cause) {
      if (!mounted.current) return;
      setActionRuns((previous) => ({
        ...previous,
        [action.id]: {
          pending: false,
          error: cause instanceof Error ? cause.message : 'Aktion fehlgeschlagen.',
        },
      }));
    } finally {
      actionLock.current = false;
      // Nach jeder Aktion (auch nach Fehlern) den Systemzustand neu prüfen.
      if (mounted.current) await refresh();
    }
  }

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

          {actionStatusError !== null ? (
            <p className="muted text-xs" data-testid="ops-status-error">
              {actionStatusError}
            </p>
          ) : null}

          {actions.length > 0 ? (
            <div className="ops-section">
              <div className="ops-section-head">
                <h3 className="ops-section-title">Wartungsaktionen</h3>
                <span className="muted text-xs">
                  Ergebnis erscheint an der Aktion; der Systemzustand wird danach neu geprüft.
                </span>
              </div>
              <div className="ops-actions" data-testid="ops-actions">
                {actions.map((action) => {
                  const status = actionStatus?.[action.id];
                  const run = actionRuns[action.id];
                  const unavailable = status === undefined || !status.available;
                  const reason = status?.reason ?? null;
                  const hint = unavailable && reason !== null ? reason : action.hint;
                  return (
                    <div
                      className={`ops-action ${unavailable ? 'ops-action-unavailable' : ''}`}
                      key={action.id}
                      data-testid={`ops-action-${action.id}`}
                    >
                      <span className="ops-action-label">{action.label}</span>
                      <span className="ops-action-hint" title={hint}>
                        {hint}
                      </span>
                      {action.warning !== undefined && !unavailable ? (
                        <span className="ops-action-warning">{action.warning}</span>
                      ) : null}
                      <Button
                        data-testid={`ops-${action.id}`}
                        variant={action.dangerous === true ? 'danger' : 'secondary'}
                        pending={run?.pending === true}
                        disabled={unavailable || actionBusy}
                        title={unavailable ? hint : action.confirm}
                        onClick={() => void executeAction(action)}
                      >
                        {action.label}
                      </Button>
                      {run !== undefined ? (
                        <p
                          className="ops-result"
                          data-testid={`ops-result-${action.id}`}
                          data-state={runState(run)}
                        >
                          {resultLine(action, run)}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </>
      )}
    </Card>
  );
}
