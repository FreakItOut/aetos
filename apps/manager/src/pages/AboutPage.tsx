import { useState, type ReactNode } from 'react';
import { openDataDir, openDocs, readLogs, type EnvProbe } from '../lib/ipc';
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

  async function exportLogs(): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const text = await readLogs('api', 1000);
      downloadText('freakitout-server-logs.txt', text);
      setNotice('Logs exportiert.');
    } catch (cause) {
      setError(
        `${cause instanceof Error ? cause.message : 'Logs konnten nicht exportiert werden.'} Was tun? Prüfe, ob der Server läuft.`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="content">
      <PageHeader title="Über & Hilfe" description="Version, Speicherort und Diagnose." />

      {notice !== null ? <Alert tone="success">{notice}</Alert> : null}
      {error !== null ? <Alert>{error}</Alert> : null}

      <Card
        title="FreakItOut Control Center"
        description="Lokale Verwaltungs-App für deinen FreakItOut-Server."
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
