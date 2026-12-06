import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  installService,
  serviceStatus,
  uninstallService,
  type ServiceInstallStatus,
  type ServiceRunState,
} from '../lib/ipc';
import { Alert, Button, Card, LampDot, type Lamp } from './ui';
import { confirmAction, usePreferences } from '../lib/preferences';

const ERROR_MESSAGE =
  'Windows-Dienst-Status konnte nicht gelesen werden. Was tun? App als Administrator starten und erneut versuchen.';

/** Anzeige-Zustand → Ampel + Text. */
export function serviceView(status: ServiceInstallStatus): {
  lamp: Lamp;
  label: string;
  badge: string;
} {
  switch (status.state) {
    case 'running':
      return { lamp: 'ok', label: 'läuft', badge: 'aktiv' };
    case 'starting':
      return { lamp: 'warn', label: 'startet', badge: 'startet' };
    case 'stopped':
      return { lamp: 'warn', label: 'gestoppt', badge: 'gestoppt' };
    case 'notInstalled':
      return { lamp: 'idle', label: 'nicht installiert', badge: 'inaktiv' };
    default:
      return { lamp: 'idle', label: 'unbekannt', badge: 'unbekannt' };
  }
}

export function stateLabel(state: ServiceRunState): string {
  switch (state) {
    case 'running':
      return 'läuft';
    case 'starting':
      return 'startet';
    case 'stopped':
      return 'gestoppt';
    case 'notInstalled':
      return 'nicht installiert';
    default:
      return 'unbekannt';
  }
}

/**
 * Karte „Windows-Dienst" in den Einstellungen.
 *
 * Kein Dienst-Zwang: Ohne Dienst bleiben die Tasks (Autostart + Watchdog) der
 * Fallback. Die Installation ist ein einziger erhöhter Vorgang und braucht
 * Adminrechte (UAC) — nie automatisch, immer per Klick + Bestätigung.
 */
export function ServiceCard(): ReactNode {
  const { preferences } = usePreferences();
  const [status, setStatus] = useState<ServiceInstallStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<'install' | 'uninstall' | null>(null);
  const [confirm, setConfirm] = useState<'install' | 'uninstall' | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setStatus(await serviceStatus());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : ERROR_MESSAGE);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function run(action: 'install' | 'uninstall'): Promise<void> {
    setConfirm(null);
    const question =
      action === 'install'
        ? 'Windows-Dienst „AetosServer" installieren? Windows zeigt eine UAC-Abfrage; danach übernimmt der Dienst Autostart und Watchdog (die Tasks werden deaktiviert).'
        : 'Windows-Dienst „AetosServer" entfernen? Der Dienst wird gestoppt und gelöscht; Autostart und Watchdog laufen wieder als Tasks.';
    if (!confirmAction(preferences, question)) return;
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      const next = action === 'install' ? await installService() : await uninstallService();
      setStatus(next);
      setNotice(
        action === 'install'
          ? 'Dienst installiert. Autostart und Watchdog laufen jetzt über den Dienst.'
          : 'Dienst entfernt. Autostart und Watchdog laufen wieder als Tasks.',
      );
    } catch (cause) {
      // Nach einem Fehlschlag zählt der echte Zustand (Rollback kann gegriffen haben).
      await refresh();
      setError(
        `${cause instanceof Error ? cause.message : 'Dienst-Aktion fehlgeschlagen.'} \
         Was tun? UAC bestätigen, als Administrator starten und erneut versuchen.`,
      );
    } finally {
      setBusy(null);
    }
  }

  const view = status === null ? null : serviceView(status);
  const blockedByAccount = status !== null && !status.accountReady;

  return (
    <Card
      title="Windows-Dienst"
      description="Optional: Startet den nativen Server als Dienst (auch ohne Anmeldung). Kein Zwang."
    >
      {error !== null ? <Alert>{error}</Alert> : null}
      {notice !== null ? <Alert tone="success">{notice}</Alert> : null}
      {status === null ? (
        <p className="muted">Dienststatus wird geladen …</p>
      ) : (
        <div className="stack" data-testid="service-card">
          {!status.supported ? (
            <Alert tone="warning">
              Der Windows-Dienst wird auf diesem System nicht unterstützt.
            </Alert>
          ) : null}
          <div className="inline" style={{ justifyContent: 'space-between' }}>
            <span className="inline">
              <LampDot lamp={view?.lamp ?? 'idle'} />
              <span>
                Status: <strong data-testid="service-state">{view?.label ?? 'unbekannt'}</strong>
              </span>
            </span>
            <span
              className={`badge ${view?.lamp === 'ok' ? 'badge-ok' : view?.lamp === 'warn' ? 'badge-warn' : 'badge-idle'}`}
            >
              {view?.badge ?? 'unbekannt'}
            </span>
          </div>
          <p className="muted text-xs" data-testid="service-binary">
            Dienst <span className="mono">{status.name}</span> führt{' '}
            <span className="mono">{status.binary}</span> aus.
          </p>
          <p className="muted text-xs">
            Fallback-Tasks: {status.tasksActive ? 'aktiv' : 'deaktiviert'} · Log:{' '}
            <span className="mono">{status.logPath}</span>
          </p>

          {blockedByAccount ? (
            <Alert tone="warning">
              <strong>Dienstkonto kann den Datenordner nicht lesen.</strong>
              <p>{status.accountHint}</p>
            </Alert>
          ) : null}

          <Alert tone="info">
            Die Installation braucht Administratorrechte: Windows zeigt eine UAC-Abfrage — bitte
            bestätigen. Ohne Dienst laufen Autostart und Watchdog unverändert als Tasks.
          </Alert>

          {confirm !== null ? (
            <div className="stack">
              <Alert tone="warning">
                {confirm === 'install'
                  ? 'Dienst jetzt installieren? Windows fragt nach Administratorrechten (UAC).'
                  : 'Dienst jetzt entfernen? Der Dienst wird gestoppt und gelöscht.'}
              </Alert>
              <div className="btn-row">
                <Button variant="ghost" onClick={() => setConfirm(null)}>
                  Abbrechen
                </Button>
                <Button
                  data-testid={`service-${confirm}-confirm`}
                  variant={confirm === 'install' ? 'primary' : 'danger'}
                  onClick={() => void run(confirm)}
                >
                  {confirm === 'install' ? 'Jetzt installieren' : 'Jetzt entfernen'}
                </Button>
              </div>
            </div>
          ) : null}

          <div className="btn-row">
            {status.installed ? (
              <Button
                data-testid="service-uninstall"
                variant="ghost"
                pending={busy === 'uninstall'}
                disabled={busy !== null}
                onClick={() => setConfirm('uninstall')}
              >
                Entfernen
              </Button>
            ) : (
              <Button
                data-testid="service-install"
                variant="primary"
                pending={busy === 'install'}
                disabled={busy !== null || !status.supported || blockedByAccount}
                title={blockedByAccount ? status.accountHint : 'Windows zeigt eine UAC-Abfrage.'}
                onClick={() => setConfirm('install')}
              >
                Installieren
              </Button>
            )}
            <Button
              data-testid="service-refresh"
              variant="ghost"
              disabled={busy !== null}
              onClick={() => void refresh()}
            >
              Aktualisieren
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
