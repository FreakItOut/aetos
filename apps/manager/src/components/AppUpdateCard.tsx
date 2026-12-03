import { useState, type ReactNode } from 'react';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import packageInfo from '../../package.json';
import { Alert, Button, Card, ProgressBar } from './ui';

const UNAVAILABLE_MESSAGE = 'App-Updates nur in der installierten Version.';

type Phase = 'idle' | 'checking' | 'current' | 'available' | 'installing' | 'done';

/**
 * „Händler-App"-Update (Tauri-Updater) — getrennt von Server-Updates (Bundle).
 * Kein stilles Auto-Apply: Download/Install nur nach Bestätigung.
 */
export function AppUpdateCard(): ReactNode {
  const [phase, setPhase] = useState<Phase>('idle');
  const [update, setUpdate] = useState<Update | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [percent, setPercent] = useState(0);
  const [progressText, setProgressText] = useState<string | null>(null);

  async function checkForUpdate(): Promise<void> {
    setPhase('checking');
    setError(null);
    setUpdate(null);
    try {
      const result = await check();
      setUpdate(result);
      setPhase(result === null ? 'current' : 'available');
    } catch (cause) {
      setPhase('idle');
      const detail = cause instanceof Error && cause.message !== '' ? ` (${cause.message})` : '';
      setError(`${UNAVAILABLE_MESSAGE}${detail}`);
    }
  }

  async function install(): Promise<void> {
    if (update === null) return;
    setConfirming(false);
    setPhase('installing');
    setError(null);
    setPercent(0);
    setProgressText('Update wird heruntergeladen …');
    try {
      let total = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0;
          setProgressText('Update wird heruntergeladen …');
        } else if (event.event === 'Progress') {
          if (total > 0) {
            setPercent(Math.min(99, Math.round((event.data.chunkLength / total) * 100)));
          }
        } else {
          setPercent(100);
          setProgressText('Update installiert — App startet neu …');
        }
      });
      await relaunch();
      setPhase('done');
    } catch (cause) {
      setPhase('available');
      setError(
        `${cause instanceof Error ? cause.message : 'App-Update fehlgeschlagen.'} Was tun? App neu starten und erneut versuchen.`,
      );
    }
  }

  return (
    <Card
      title="Händler-App"
      description="App-Update der Verwaltungs-App selbst (Installer). Server-Updates (Bundle) findest du unter „Updates“."
    >
      <div className="stack" data-testid="app-update-status">
        <p>
          App-Version: <strong data-testid="app-update-version">{packageInfo.version}</strong>
        </p>
        {phase === 'current' ? <Alert tone="success">Aktuell — kein App-Update verfügbar.</Alert> : null}
        {phase === 'available' && update !== null ? (
          <>
            <Alert tone="info">
              Update verfügbar: <strong>{update.version}</strong>
            </Alert>
            {update.body ? <p className="muted">{update.body}</p> : null}
          </>
        ) : null}
        {phase === 'installing' ? (
          <div className="stack">
            <p className="muted">{progressText}</p>
            <ProgressBar percent={percent} />
          </div>
        ) : null}
        {phase === 'done' ? <Alert tone="success">Update installiert. Die App startet neu.</Alert> : null}
        {error !== null ? <Alert>{error}</Alert> : null}
      </div>

      {confirming ? (
        <div className="stack">
          <Alert tone="warning">
            App wird geschlossen und neu gestartet. Jetzt installieren?
          </Alert>
          <div className="btn-row">
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Abbrechen
            </Button>
            <Button data-testid="app-update-confirm" variant="primary" onClick={() => void install()}>
              Jetzt installieren und neu starten
            </Button>
          </div>
        </div>
      ) : null}

      <div className="btn-row">
        <Button
          data-testid="app-update-check"
          variant="secondary"
          pending={phase === 'checking'}
          disabled={phase === 'installing'}
          onClick={() => void checkForUpdate()}
        >
          Nach App-Update suchen
        </Button>
        {phase === 'available' && !confirming ? (
          <Button
            data-testid="app-update-install"
            variant="primary"
            onClick={() => setConfirming(true)}
          >
            Installieren &amp; neu starten
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
