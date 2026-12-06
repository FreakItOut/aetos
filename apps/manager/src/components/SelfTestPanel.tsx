import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  repairAndSelfTest,
  runOpsAction as runOpsActionCommand,
  selfTest,
  type OpsActionId,
  type SelfTestItem,
  type SelfTestLevel,
  type SelfTestReport,
} from '../lib/ipc';
import { Alert, Button, LampDot } from './ui';
import { confirmAction, usePreferences } from '../lib/preferences';

const LOAD_ERROR =
  'Selbsttest konnte nicht ausgeführt werden. Was tun? Prüfe den Datenordner und versuche es erneut.';

/** Ziele der Problem-Aktionen: feste Ops-Aktion oder Reparatur/Navigation. */
const ACTION_TARGETS: Record<string, { label: string; ops?: OpsActionId }> = {
  backupNow: { label: 'Backup jetzt', ops: 'backupNow' },
  offsiteBackup: { label: 'Off-site-Backup jetzt', ops: 'offsiteBackup' },
  certRenew: { label: 'Zertifikat erneuern', ops: 'certRenew' },
  restoreDrill: { label: 'Restore-Drill', ops: 'restoreDrill' },
  watchdog: { label: 'Watchdog jetzt', ops: 'watchdog' },
  repairTasks: { label: 'Tasks reparieren' },
  restartStack: { label: 'Stack neu starten' },
};

const ACTION_CONFIRM: Record<string, string> = {
  backupNow: 'Lokales Backup jetzt erstellen?',
  offsiteBackup: 'Off-site-Backup jetzt starten? Das neueste lokale Backup wird verschlüsselt und kopiert.',
  restoreDrill: 'Restore-Drill jetzt starten? Er schreibt nichts in die laufende Datenbank.',
  watchdog: 'Watchdog jetzt ausführen?',
  certRenew:
    'Zertifikat wirklich erneuern?\n\nDer Server-Stack wird dafür neu gestartet und ist etwa 1–2 Minuten nicht erreichbar.',
  repairTasks: 'Abweichende Windows-Tasks jetzt auf die erwartete Aktion setzen?',
  restartStack: 'Den Server-Stack jetzt neu starten?',
};

function badgeClass(level: SelfTestLevel): string {
  return level === 'ok' ? 'badge-ok' : level === 'warn' ? 'badge-warn' : 'badge-bad';
}

export function levelLabel(level: SelfTestLevel): string {
  return level === 'ok' ? 'OK' : level === 'warn' ? 'Warnung' : 'Problem';
}

/** Kurzfassung der Dashboard-Karte: „Alles ok“ / „3 Probleme“ / „1 Warnung“. */
export function selfTestSummary(report: SelfTestReport | null): string {
  if (report === null) return 'Wird geprüft …';
  if (report.problems > 0) return `${report.problems} Problem${report.problems === 1 ? '' : 'e'}`;
  if (report.warnings > 0) return `${report.warnings} Warnung${report.warnings === 1 ? '' : 'en'}`;
  return 'Alles ok';
}

interface ActionRun {
  pending: boolean;
  error?: string;
}

export interface SelfTestPanelProps {
  /** Kennzeichnet die Aktion „Stack neu starten“ für die Dashboard-Navigation. */
  onRestartStack?: (() => void) | undefined;
}

export function SelfTestPanel({ onRestartStack }: SelfTestPanelProps = {}): ReactNode {
  const { preferences } = usePreferences();
  const [report, setReport] = useState<SelfTestReport | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [runs, setRuns] = useState<Record<string, ActionRun>>({});
  const mounted = useRef(true);
  const lock = useRef(false);

  const load = useCallback(async (refresh: boolean): Promise<void> => {
    if (!mounted.current) return;
    setBusy(true);
    setError(null);
    try {
      const next = await selfTest(refresh);
      if (!mounted.current) return;
      setReport(next);
      // Bei Problemen direkt aufklappen, damit nichts untergeht.
      if (next.level !== 'ok') setOpen(true);
    } catch (cause) {
      if (!mounted.current) return;
      setError(cause instanceof Error ? cause.message : LOAD_ERROR);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    // Beim Start das gecachte Ergebnis zeigen, ohne neue Prüfung.
    void load(false);
    return () => {
      mounted.current = false;
    };
  }, [load]);

  const setRun = useCallback((key: string, run: ActionRun): void => {
    setRuns((previous) => ({ ...previous, [key]: run }));
  }, []);

  async function repair(): Promise<void> {
    if (lock.current) return;
    if (!confirmAction(preferences, ACTION_CONFIRM['repairTasks'] ?? 'Tasks reparieren?')) return;
    lock.current = true;
    setRun('repairTasks', { pending: true });
    try {
      const next = await repairAndSelfTest();
      if (!mounted.current) return;
      setReport(next);
      setRun('repairTasks', { pending: false });
    } catch (cause) {
      if (!mounted.current) return;
      setRun('repairTasks', {
        pending: false,
        error: cause instanceof Error ? cause.message : 'Reparatur fehlgeschlagen.',
      });
    } finally {
      lock.current = false;
    }
  }

  async function runItemAction(item: SelfTestItem): Promise<void> {
    const key = item.action;
    if (key === null || lock.current) return;
    const target = ACTION_TARGETS[key];
    if (target === undefined) return;

    if (key === 'repairTasks') {
      await repair();
      return;
    }
    if (key === 'restartStack') {
      onRestartStack?.();
      return;
    }
    if (target.ops === undefined) return;
    if (!confirmAction(preferences, ACTION_CONFIRM[key] ?? `${target.label} starten?`)) return;

    lock.current = true;
    setRun(key, { pending: true });
    try {
      const result = await runOpsActionCommand(target.ops);
      if (!mounted.current) return;
      setRun(key, result.ok ? { pending: false } : { pending: false, error: result.output });
    } catch (cause) {
      if (!mounted.current) return;
      setRun(key, {
        pending: false,
        error: cause instanceof Error ? cause.message : 'Aktion fehlgeschlagen.',
      });
    } finally {
      lock.current = false;
      // Nach jeder Aktion den Selbsttest neu bewerten.
      await load(true);
    }
  }

  const level: SelfTestLevel = report?.level ?? 'ok';
  const problems = report?.items.filter((item) => item.level !== 'ok') ?? [];

  return (
    <div className="selftest-card" data-testid="selftest">
      <div className="selftest-head">
        <div className="selftest-title">
          <LampDot lamp={level} />
          <h2 className="card-title">Selbsttest</h2>
          <span
            className={`badge ${badgeClass(level)}`}
            data-testid="selftest-summary"
            data-level={level}
          >
            {selfTestSummary(report)}
          </span>
        </div>
        <div className="selftest-actions">
          <Button
            data-testid="selftest-refresh"
            variant="secondary"
            pending={busy}
            onClick={() => void load(true)}
          >
            Jetzt prüfen
          </Button>
          <Button
            data-testid="selftest-toggle"
            variant="ghost"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
          >
            {open ? 'Einklappen' : 'Details'}
          </Button>
        </div>
      </div>

      <p className="muted text-xs selftest-meta">
        {report !== null
          ? `${report.items.length} Prüfungen · ${report.problems} Probleme · ${report.warnings} Warnungen`
          : 'Noch keine Werte.'}
      </p>

      {error !== null ? (
        <Alert>
          <span data-testid="selftest-error">{error}</span>
        </Alert>
      ) : null}

      {open ? (
        <div className="selftest-list" data-testid="selftest-list">
          {(report?.items ?? []).map((item) => {
            const run = item.action === null ? undefined : runs[item.action];
            const target = item.action === null ? undefined : ACTION_TARGETS[item.action];
            const isProblem = item.level !== 'ok';
            const disabled =
              item.action === 'restartStack' ? onRestartStack === undefined : target === undefined;
            return (
              <div
                className={`selftest-item selftest-${item.level}`}
                key={item.id}
                data-testid={`selftest-${item.id}`}
                data-level={item.level}
              >
                <div className="selftest-item-head">
                  <LampDot lamp={item.level} />
                  <span className="selftest-item-title">{item.title}</span>
                  <span className={`badge ${badgeClass(item.level)}`}>{levelLabel(item.level)}</span>
                </div>
                <p className="selftest-item-detail">{item.detail}</p>
                {isProblem && target !== undefined ? (
                  <div className="selftest-item-action">
                    <Button
                      data-testid={`selftest-action-${item.action}`}
                      variant="secondary"
                      pending={run?.pending === true}
                      disabled={disabled}
                      onClick={() => void runItemAction(item)}
                    >
                      {target.label}
                    </Button>
                    {run?.error !== undefined ? (
                      <span className="selftest-item-error" data-testid={`selftest-error-${item.id}`}>
                        {run.error}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : problems.length > 0 ? (
        <p className="muted text-xs" data-testid="selftest-collapsed">
          {problems.map((item) => item.title).join(' · ')}
        </p>
      ) : null}
    </div>
  );
}
