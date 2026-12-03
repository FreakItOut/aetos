import { useEffect, useState, type ReactNode } from 'react';
import packageInfo from '../../package.json';
import {
  applyUpdate,
  checkUpdate,
  getMode,
  nativeStatus,
  rollbackUpdate,
  stackStatus,
  subscribeEvent,
  type Mode,
  type UpdateInfo,
} from '../lib/ipc';
import { Alert, Button, Card, PageHeader, ProgressBar } from '../components/ui';

function messageOf(cause: unknown, fallback: string): string {
  return `${cause instanceof Error ? cause.message : fallback} Was tun? Prüfe die Verbindung und den Server-Status; bei Fehlern kannst du auf die vorherige Version zurückrollen.`;
}

export function UpdatesPage({
  version = packageInfo.version,
}: {
  version?: string | undefined;
}): ReactNode {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [busy, setBusy] = useState<'check' | 'apply' | 'rollback' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ message: string; percent: number } | null>(null);
  const [confirmAction, setConfirmAction] = useState<'apply' | 'rollback' | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  const [health, setHealth] = useState<'healthy' | 'unhealthy' | 'unknown'>('unknown');

  useEffect(() => {
    let cancelled = false;
    void getMode()
      .then((value) => {
        if (!cancelled) setMode(value);
      })
      .catch(() => {
        if (!cancelled) setMode('local');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return subscribeEvent('update:progress', (payload) => {
      const value = payload as Partial<{ message: string; percent: number }> | null;
      if (value && typeof value.percent === 'number') {
        setProgress({ message: String(value.message ?? ''), percent: value.percent });
      }
    });
  }, []);

  async function refreshHealth(): Promise<void> {
    try {
      if (mode === 'native') {
        const status = await nativeStatus();
        const healthy =
          status.services.length > 0 && status.services.every((service) => service.health !== 'unhealthy');
        setHealth(status.running && healthy ? 'healthy' : 'unhealthy');
      } else {
        const services = await stackStatus();
        const healthy = services.length > 0 && services.every((service) => service.health !== 'unhealthy');
        setHealth(healthy ? 'healthy' : 'unhealthy');
      }
    } catch {
      setHealth('unknown');
    }
  }

  async function run(action: 'check' | 'apply' | 'rollback'): Promise<void> {
    setConfirmAction(null);
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      if (action === 'check') {
        setInfo(await checkUpdate());
      } else if (action === 'apply') {
        await applyUpdate();
        setNotice('Update installiert. Der Server wurde neu gestartet.');
        setInfo(await checkUpdate());
        await refreshHealth();
      } else {
        await rollbackUpdate();
        setNotice('Rollback abgeschlossen.');
        setInfo(await checkUpdate());
        await refreshHealth();
      }
    } catch (cause) {
      setError(
        messageOf(cause, action === 'apply' ? 'Update fehlgeschlagen.' : 'Aktion fehlgeschlagen.'),
      );
    } finally {
      setBusy(null);
    }
  }

  const current = info?.current ?? version;
  const unsignedAllowed = info?.unsignedAllowed === true;
  const signature =
    info === null
      ? 'unknown'
      : info.verified === false
        ? unsignedAllowed
          ? 'unsigned'
          : 'invalid'
        : info.signed === false
          ? unsignedAllowed
            ? 'unsigned'
            : 'invalid'
          : 'verified';
  const applyDisabled = busy !== null || info === null || !info.available || signature === 'invalid';
  const native = mode === 'native';

  return (
    <div className="content">
      <PageHeader
        title="Updates"
        description="Updates werden nie automatisch installiert. Vor dem Update wird eine Sicherung erstellt."
        actions={
          <Button
            data-testid="update-check"
            variant="secondary"
            pending={busy === 'check'}
            onClick={() => void run('check')}
          >
            Nach Updates suchen
          </Button>
        }
      />

      {error !== null ? <Alert>{error}</Alert> : null}
      {notice !== null ? <Alert tone="success">{notice}</Alert> : null}

      {native ? (
        <Alert tone="info">
          Native-Update: erstellt ein Backup, stoppt/startet den Server; die Händler-App selbst wird per
          Installer aktualisiert.
        </Alert>
      ) : null}

      <Card title="Version" description="Aktueller Stand, Update-Status und Signaturprüfung.">
        <div className="stack" data-testid="update-status">
          <div className="version-panel">
            <div className="version-main">
              <span className="stat-label">Aktuelle Version</span>
              <strong className="version-value">{current}</strong>
            </div>
            <div className="version-facts">
              <div className="version-fact">
                <span>Signatur</span>
                <div>
                  <span
                    data-testid="update-signature"
                    className={`badge ${
                      signature === 'verified'
                        ? 'badge-ok'
                        : signature === 'invalid'
                          ? 'badge-bad'
                          : signature === 'unsigned'
                            ? 'badge-warn'
                            : 'badge-idle'
                    }`}
                  >
                    {signature === 'verified'
                      ? 'Signiert & verifiziert'
                      : signature === 'invalid'
                        ? 'Signatur fehlt/ungültig'
                        : signature === 'unsigned'
                          ? 'Unsigniert erlaubt (Dev)'
                          : 'Nicht geprüft'}
                  </span>
                </div>
              </div>
              {health !== 'unknown' ? (
                <div className="version-fact">
                  <span>Server-Health</span>
                  <div>
                    <span
                      data-testid="update-health"
                      className={`badge ${health === 'healthy' ? 'badge-ok' : 'badge-bad'}`}
                    >
                      {health === 'healthy' ? 'gesund' : 'bitte Dashboard prüfen'}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          {info !== null ? (
            info.available ? (
              <>
                <Alert tone="info">
                  Update verfügbar: <strong>{info.version ?? 'neue Version'}</strong>
                </Alert>
                {info.notes ? <p className="muted">{info.notes}</p> : null}
              </>
            ) : (
              <p className="muted">Dein Server ist aktuell.</p>
            )
          ) : (
            <p className="muted">Noch nicht geprüft.</p>
          )}
          {signature === 'invalid' ? (
            <Alert>
              Die Update-Signatur fehlt oder ist ungültig — Installieren ist blockiert. Was tun? Prüfe
              die Update-Quelle und lade das Update erneut.
            </Alert>
          ) : null}
        </div>

        {progress !== null ? (
          <div className="stack">
            <p className="muted">{progress.message}</p>
            <ProgressBar percent={progress.percent} />
          </div>
        ) : null}

        {confirmAction !== null ? (
          <div className="stack">
            <Alert tone="warning">
              {confirmAction === 'apply'
                ? 'Installieren? Es wird zuerst eine Sicherung erstellt; der Server startet neu und ist kurz nicht erreichbar.'
                : 'Wirklich auf die vorherige Version zurückrollen? Der Server startet neu.'}
            </Alert>
            <div className="btn-row">
              <Button variant="ghost" onClick={() => setConfirmAction(null)}>
                Abbrechen
              </Button>
              <Button
                data-testid={confirmAction === 'apply' ? 'update-confirm' : 'update-rollback-confirm'}
                variant={confirmAction === 'apply' ? 'primary' : 'danger'}
                onClick={() => void run(confirmAction)}
              >
                {confirmAction === 'apply' ? 'Jetzt installieren' : 'Jetzt zurückrollen'}
              </Button>
            </div>
          </div>
        ) : null}

        <Alert tone="warning">
          Beim Installieren wird eine Sicherung erstellt und der Server startet neu. Währenddessen
          sind Clients kurz nicht erreichbar.
        </Alert>
        <div className="btn-row">
          <Button
            data-testid="update-rollback"
            variant="ghost"
            pending={busy === 'rollback'}
            disabled={busy !== null}
            onClick={() => setConfirmAction('rollback')}
          >
            Zurückrollen
          </Button>
          <Button
            data-testid="update-apply"
            variant="primary"
            pending={busy === 'apply'}
            disabled={applyDisabled}
            onClick={() => setConfirmAction('apply')}
          >
            Installieren
          </Button>
        </div>
      </Card>
    </div>
  );
}
