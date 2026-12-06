import { useState, type ReactNode } from 'react';
import {
  openDataDir,
  openDocs,
  openRecoveryFolder,
  readLogs,
  recoveryKit,
  type EnvProbe,
} from '../lib/ipc';
import { Alert, Button, Card, PageHeader } from '../components/ui';
import { AppUpdateCard } from '../components/AppUpdateCard';
import { API_VERSION, APP_VERSION, SERVER_VERSION } from '../lib/version';

/** Versionen kommen aus `vite.config.ts`; kein Import generierter Server-Dateien. */

function downloadText(fileName: string, text: string): void {
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function AboutPage({ probe }: { probe: EnvProbe }): ReactNode {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [kitBusy, setKitBusy] = useState(false);
  const [kitPath, setKitPath] = useState<string | null>(null);
  const [kitError, setKitError] = useState<string | null>(null);

  async function exportLogs(): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const text = await readLogs('api', 1000);
      downloadText('aetos-server-logs.txt', text);
      setNotice('Logs exportiert.');
    } catch (cause) {
      setError(
        `${cause instanceof Error ? cause.message : 'Logs konnten nicht exportiert werden.'} Was tun? Prüfe, ob der Server läuft.`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function createKit(): Promise<void> {
    setKitBusy(true);
    setKitError(null);
    setKitPath(null);
    try {
      const kit = await recoveryKit();
      setKitPath(kit.path);
    } catch (cause) {
      setKitError(
        cause instanceof Error ? cause.message : 'Wiederherstellungs-Kit konnte nicht erstellt werden.',
      );
    } finally {
      setKitBusy(false);
    }
  }

  return (
    <div className="content">
      <PageHeader title="Über & Hilfe" description="Version, Speicherort und Diagnose." />

      {notice !== null ? <Alert tone="success">{notice}</Alert> : null}
      {error !== null ? <Alert>{error}</Alert> : null}

      <Card
        title="Aetos Control Center"
        description="Lokale Verwaltungs-App für deinen Aetos-Server."
      >
        <dl className="summary">
          <div>
            <dt>Version</dt>
            <dd data-testid="about-version">
              <span className="badge badge-idle">{APP_VERSION}</span>
            </dd>
          </div>
          <div>
            <dt>Server-Version</dt>
            <dd>
              <span className="badge badge-idle" data-testid="about-server-version">
                {SERVER_VERSION}
              </span>
            </dd>
          </div>
          <div>
            <dt>API-Version</dt>
            <dd>
              <span className="badge badge-idle" data-testid="about-api-version">
                {API_VERSION}
              </span>
            </dd>
          </div>
          <div>
            <dt>Datenordner</dt>
            <dd className="path-value" data-testid="about-datadir">
              {probe.server.dir}
            </dd>
          </div>
          <div>
            <dt>Server installiert</dt>
            <dd>
              <span className={`badge ${probe.server.installed ? 'badge-ok' : 'badge-idle'}`}>
                {probe.server.installed ? 'Ja' : 'Nein'}
              </span>
            </dd>
          </div>
        </dl>
      </Card>

      <AppUpdateCard />

      <Card
        title="Wiederherstellungs-Kit"
        description="Textdatei mit Versionen, Pfaden, Tasknamen und Befehlen für den Katastrophenfall."
      >
        <p className="muted">
          Das Kit enthält bewusst keine Passphrasen, Tokens, Schlüssel oder Passwörter – nur Pfade
          und Befehle. Ablage: <span className="mono">%ProgramData%\Nexus\manager</span>.
        </p>
        {kitPath !== null ? (
          <Alert tone="success">
            Kit erstellt: <span className="mono" data-testid="recovery-kit-path">{kitPath}</span>
          </Alert>
        ) : null}
        {kitError !== null ? <Alert>{kitError}</Alert> : null}
        <div className="btn-row" style={{ justifyContent: 'flex-start' }}>
          <Button
            data-testid="recovery-kit-create"
            variant="primary"
            pending={kitBusy}
            onClick={() => void createKit()}
          >
            Wiederherstellungs-Kit erstellen
          </Button>
          <Button
            data-testid="recovery-kit-open"
            variant="ghost"
            onClick={() => {
              void openRecoveryFolder().catch((cause: unknown) =>
                setKitError(
                  cause instanceof Error ? cause.message : 'Kit-Ordner konnte nicht geöffnet werden.',
                ),
              );
            }}
          >
            Kit-Ordner öffnen
          </Button>
        </div>
      </Card>

      <Card title="Hilfe" description="Anleitung für Installation, Ports, TLS und Backups.">
        <div className="btn-row" style={{ justifyContent: 'flex-start' }}>
          <Button variant="secondary" onClick={() => void openDocs()}>
            Deployment-Anleitung öffnen
          </Button>
          <Button variant="secondary" pending={busy} onClick={() => void exportLogs()}>
            Logs exportieren
          </Button>
          <Button variant="ghost" onClick={() => void openDataDir()}>
            Datenordner öffnen
          </Button>
        </div>
        <p className="settings-note">
          Doku: <span className="mono">docs/DEPLOYMENT.md</span> · Runbook:{' '}
          <span className="mono">docs/RUNBOOK.md</span>
        </p>
        <Alert tone="info">
          Logs werden als Textdatei gespeichert. Bei Problemen zuerst Docker-Status und freie Ports
          prüfen.
        </Alert>
      </Card>
    </div>
  );
}
