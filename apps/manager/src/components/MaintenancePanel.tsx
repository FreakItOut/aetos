import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ensureOpsTasks,
  maintenanceReport,
  opsActionsStatus,
  runOpsAction as runOpsActionCommand,
  storageReportText,
  type MaintenanceReport,
  type OpsActionResult,
  type OpsActionStatus,
} from '../lib/ipc';
import {
  MAINTENANCE_HINT,
  buildMaintenanceView,
  supportsDryRun,
  type MaintenanceRow,
} from '../lib/maintenance';
import { formatDateTime } from '../lib/health';
import { Alert, Button, Card, LampDot, Toggle } from './ui';
import { confirmAction, usePreferences } from '../lib/preferences';

interface MaintenanceAction {
  id: 'retention' | 'dbMaintenance' | 'storageReport';
  label: string;
  hint: string;
  confirm: string;
  dryRunConfirm: string;
}

const ACTIONS: MaintenanceAction[] = [
  {
    id: 'retention',
    label: 'Retention jetzt',
    hint: 'Löscht alte Backups (GFS), Off-site-Monatsarchiv und DB-Einträge älter als 12 Monate.',
    confirm: 'Retention jetzt ausführen? Alte Backups und DB-Einträge werden endgültig gelöscht.',
    dryRunConfirm: 'Retention als Dry-Run starten? Es wird nur berichtet, nichts gelöscht.',
  },
  {
    id: 'dbMaintenance',
    label: 'DB-Wartung jetzt',
    hint: 'VACUUM (ANALYZE) auf der Live-DB, danach Größe/Zeilenzahl und Bloat-Hinweis.',
    confirm: 'DB-Wartung jetzt ausführen? Sie läuft online und blockiert keine Verbindungen.',
    dryRunConfirm: 'DB-Wartung als Dry-Run starten? Kein VACUUM, nur Größe/Bloat-Bericht.',
  },
  {
    id: 'storageReport',
    label: 'Speicher-Bericht jetzt',
    hint: 'Zählt Objekte/Größe, listet die größten Objekte und Anhänge ohne Nachricht.',
    confirm: 'Speicher-Bericht jetzt erstellen?',
    dryRunConfirm: 'Speicher-Bericht als Dry-Run anzeigen (wird nicht gespeichert)?',
  },
];

interface ActionRun {
  pending: boolean;
  result?: OpsActionResult;
  error?: string;
}

function badgeClass(state: string): string {
  return state === 'ok'
    ? 'badge-ok'
    : state === 'warn'
      ? 'badge-warn'
      : state === 'bad'
        ? 'badge-bad'
        : 'badge-idle';
}

function runState(run: ActionRun): 'pending' | 'success' | 'error' {
  if (run.pending) return 'pending';
  if (run.error !== undefined) return 'error';
  if (run.result !== undefined) {
    return run.result.ok && !run.result.timedOut ? 'success' : 'error';
  }
  return 'pending';
}

function resultLine(action: MaintenanceAction, run: ActionRun): string {
  if (run.pending) return `${action.label}: läuft …`;
  if (run.error !== undefined) return `${action.label} fehlgeschlagen: ${run.error}`;
  const result = run.result;
  if (result === undefined) return '';
  const prefix = result.dryRun === true ? `${action.label} (Dry-Run)` : action.label;
  if (result.timedOut) return `${prefix}: Zeitüberschreitung nach 15 Minuten. ${result.output}`;
  if (result.ok) return `${prefix}: erfolgreich. ${result.output}`;
  const code = result.exitCode === null ? 'ohne Exitcode' : `Exit ${result.exitCode}`;
  return `${prefix} fehlgeschlagen (${code}). ${result.output}`;
}

/** Wartungskarte: letzte Läufe, DR-Dauer und manuelle Aktionen mit Dry-Run. */
export function MaintenancePanel(): ReactNode {
  const { preferences } = usePreferences();
  const [report, setReport] = useState<MaintenanceReport | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<Partial<Record<string, OpsActionStatus>> | null>(
    null,
  );
  const [actionStatusError, setActionStatusError] = useState<string | null>(null);
  const [actionRuns, setActionRuns] = useState<Partial<Record<string, ActionRun>>>({});
  const [dryRun, setDryRun] = useState(false);
  const [storageText, setStorageText] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [taskInstallBusy, setTaskInstallBusy] = useState(false);
  const [taskInstallNotice, setTaskInstallNotice] = useState<string | null>(null);
  const [taskInstallError, setTaskInstallError] = useState<string | null>(null);
  const mounted = useRef(true);
  const actionLock = useRef(false);

  const refresh = useCallback(async (showBusy = true): Promise<void> => {
    if (!mounted.current) return;
    if (showBusy) setBusy(true);
    setError(null);
    try {
      if (typeof maintenanceReport !== 'function') {
        throw new Error('IPC nicht verfügbar.');
      }
      const next = await maintenanceReport();
      if (!mounted.current) return;
      setReport(next);
    } catch (cause) {
      if (!mounted.current) return;
      setError(
        cause instanceof Error ? cause.message : 'Wartungszustand konnte nicht gelesen werden.',
      );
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
      const map: Partial<Record<string, OpsActionStatus>> = {};
      for (const entry of list) {
        if (ACTIONS.some((action) => action.id === entry.action)) {
          map[entry.action] = entry;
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

  const loadStorageText = useCallback(async (): Promise<void> => {
    try {
      if (typeof storageReportText !== 'function') return;
      const text = await storageReportText();
      if (!mounted.current) return;
      setStorageText(typeof text === 'string' && text.trim() !== '' ? text : null);
      setStorageError(null);
    } catch (cause) {
      if (!mounted.current) return;
      setStorageError(
        cause instanceof Error ? cause.message : 'Speicher-Bericht konnte nicht geladen werden.',
      );
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    void loadActionStatus();
    void loadStorageText();
    return () => {
      mounted.current = false;
    };
  }, [refresh, loadActionStatus, loadStorageText]);

  useEffect(() => {
    if (preferences.autoRefreshSeconds <= 0) return;
    const timer = setInterval(() => {
      void refresh(false);
      void loadActionStatus();
    }, preferences.autoRefreshSeconds * 1000);
    return () => clearInterval(timer);
  }, [preferences.autoRefreshSeconds, refresh, loadActionStatus]);

  const view = report === null ? null : buildMaintenanceView(report);
  const actionBusy = Object.values(actionRuns).some((entry) => entry?.pending === true);

  async function executeAction(action: MaintenanceAction): Promise<void> {
    const status = actionStatus?.[action.id];
    if (status === undefined || !status.available || actionLock.current) return;
    const useDryRun = dryRun && supportsDryRun(action.id);
    if (!confirmAction(preferences, useDryRun ? action.dryRunConfirm : action.confirm)) return;

    actionLock.current = true;
    setActionRuns((previous) => ({ ...previous, [action.id]: { pending: true } }));
    try {
      if (typeof runOpsActionCommand !== 'function') {
        throw new Error('IPC nicht verfügbar.');
      }
      const result = await runOpsActionCommand(action.id, { dryRun: useDryRun });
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
      if (mounted.current) {
        await refresh(false);
        await loadStorageText();
      }
    }
  }

  function rowTestId(id: MaintenanceRow['id']): string {
    return `maintenance-${id}`;
  }

  /** Fehlende Task-Skripte melden sich als "Skript nicht gefunden" – dafür
   *  gibt es einen expliziten Nachzieh-Button (Tasks werden sonst nie
   *  automatisch angelegt). */
  const missingScripts = ACTIONS.filter((action) => {
    const status = actionStatus?.[action.id];
    return (
      actionStatus !== null &&
      status !== undefined &&
      !status.available &&
      (status.reason ?? '').includes('Skript nicht gefunden')
    );
  });

  async function installTasks(): Promise<void> {
    setTaskInstallBusy(true);
    setTaskInstallNotice(null);
    setTaskInstallError(null);
    try {
      if (typeof ensureOpsTasks !== 'function') {
        throw new Error('IPC nicht verfügbar.');
      }
      const result = await ensureOpsTasks();
      if (!mounted.current) return;
      if (result.failed.length > 0) {
        setTaskInstallError(result.failed.map(([name, error]) => `${name}: ${error}`).join(' · '));
      } else {
        setTaskInstallNotice(
          result.created.length > 0
            ? `Aufgaben angelegt: ${result.created.join(', ')}.`
            : 'Aufgaben waren bereits vorhanden.',
        );
      }
      await loadActionStatus();
    } catch (cause) {
      if (!mounted.current) return;
      setTaskInstallError(
        cause instanceof Error ? cause.message : 'Aufgaben konnten nicht angelegt werden.',
      );
    } finally {
      if (mounted.current) setTaskInstallBusy(false);
    }
  }

  return (
    <Card
      title="Wartung"
      description="Retention, DB-Wartung, Dateispeicher-Bericht und Restore-Drill auf einen Blick."
      actions={
        <Button
          data-testid="maintenance-refresh"
          variant="secondary"
          pending={busy}
          onClick={() => {
            void refresh();
            void loadStorageText();
          }}
        >
          Jetzt prüfen
        </Button>
      }
    >
      {error !== null ? (
        <Alert>
          <span data-testid="maintenance-error">{error}</span>
        </Alert>
      ) : null}

      {view === null ? (
        <p className="muted" data-testid="maintenance-loading" aria-busy={busy}>
          {busy ? 'Wartungszustand wird gelesen …' : 'Noch keine Wartungsdaten.'}
        </p>
      ) : (
        <>
          <div className="maintenance-grid" data-testid="maintenance-rows">
            {view.rows.map((row) => (
              <div
                key={row.id}
                className={`maintenance-item maintenance-${row.state}`}
                data-testid={rowTestId(row.id)}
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

          <div
            className={`maintenance-dr ${view.restoreDrill.state === 'bad' ? 'maintenance-bad' : ''}`}
            data-testid="maintenance-restore-drill"
            data-state={view.restoreDrill.state}
          >
            <div className="health-head">
              <LampDot lamp={view.restoreDrill.state} />
              <span className="health-label">Restore-Drill (DR-Zeit)</span>
              <span className={`badge ${badgeClass(view.restoreDrill.state)}`}>
                {view.restoreDrill.badge}
              </span>
            </div>
            <p className="health-detail" data-testid="maintenance-dr-duration">
              letzter Restore-Drill dauerte {view.restoreDrill.duration}
            </p>
            <p className="muted text-xs">{view.restoreDrill.detail}</p>
          </div>

          <p className="health-legend">{MAINTENANCE_HINT}</p>

          {actionStatusError !== null ? (
            <p className="muted text-xs" data-testid="maintenance-status-error">
              {actionStatusError}
            </p>
          ) : null}

          {missingScripts.length > 0 || taskInstallNotice !== null || taskInstallError !== null ? (
            <div className="maintenance-install" data-testid="maintenance-install-tasks">
              <p className="muted text-xs">
                Wartungs-Aufgaben fehlen auf diesem Rechner. Der Manager legt sie nicht automatisch
                an – hier nachziehen (vorhandene Tasks bleiben unverändert).
              </p>
              <Button
                data-testid="maintenance-install-tasks-button"
                variant="secondary"
                pending={taskInstallBusy}
                onClick={() => void installTasks()}
              >
                Wartungs-Aufgaben anlegen
              </Button>
              {taskInstallNotice !== null ? (
                <p className="muted text-xs" data-testid="maintenance-install-notice">
                  {taskInstallNotice}
                </p>
              ) : null}
              {taskInstallError !== null ? (
                <Alert>
                  <span data-testid="maintenance-install-error">{taskInstallError}</span>
                </Alert>
              ) : null}
            </div>
          ) : null}

          <div className="maintenance-controls">
            <Toggle
              testId="maintenance-dry-run"
              label="Dry-Run (nur berichten, nichts löschen)"
              checked={dryRun}
              onChange={setDryRun}
            />
            <span className="muted text-xs">
              Dry-Run gilt für Retention, DB-Wartung und Speicher-Bericht.
            </span>
          </div>

          <div className="ops-actions" data-testid="maintenance-actions">
            {ACTIONS.map((action) => {
              const status = actionStatus?.[action.id];
              const run = actionRuns[action.id];
              const unavailable = status === undefined || !status.available;
              const reason = status?.reason ?? null;
              const hint = unavailable && reason !== null ? reason : action.hint;
              return (
                <div
                  className={`ops-action ${unavailable ? 'ops-action-unavailable' : ''}`}
                  key={action.id}
                  data-testid={`maintenance-action-${action.id}`}
                >
                  <span className="ops-action-label">{action.label}</span>
                  <span className="ops-action-hint" title={hint}>
                    {hint}
                  </span>
                  <Button
                    data-testid={`maintenance-run-${action.id}`}
                    variant="secondary"
                    pending={run?.pending === true}
                    disabled={unavailable || actionBusy}
                    title={unavailable ? hint : action.confirm}
                    onClick={() => void executeAction(action)}
                  >
                    {dryRun && supportsDryRun(action.id) ? 'Dry-Run starten' : 'Jetzt ausführen'}
                  </Button>
                  {run !== undefined ? (
                    <p
                      className="ops-result"
                      data-testid={`maintenance-result-${action.id}`}
                      data-state={runState(run)}
                    >
                      {resultLine(action, run)}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </>
      )}

      <div className="maintenance-storage" data-testid="maintenance-storage-report">
        <div className="ops-section-head">
          <h3 className="ops-section-title">Letzter Speicher-Bericht</h3>
          {report?.checkedAt ? (
            <span className="muted text-xs">Geprüft {formatDateTime(report.checkedAt)}</span>
          ) : null}
        </div>
        {storageError !== null ? <Alert>{storageError}</Alert> : null}
        {storageText === null ? (
          <p className="muted text-xs">Noch kein Bericht. „Speicher-Bericht jetzt“ ausführen.</p>
        ) : (
          <pre className="log-view maintenance-report-text" data-testid="maintenance-storage-text">
            {storageText}
          </pre>
        )}
      </div>
    </Card>
  );
}
