import { useEffect, useState, type ReactNode } from 'react';
import packageInfo from '../../package.json';
import { Alert, Button, Card, ProgressBar } from './ui';
import { APP_UPDATE_CARD_ID, useAppUpdate } from '../lib/appUpdate';

/**
 * „Händler-App"-Update (Tauri-Updater) — getrennt von Server-Updates (Bundle).
 * Kein stilles Auto-Apply: Download/Install nur nach Bestätigung. Der Zustand
 * kommt aus `useAppUpdate`, damit ein Start-Check ein gefundenes Update direkt
 * hier anzeigt (Phase `available`).
 */
export function AppUpdateCard(): ReactNode {
  const { phase, update, error, percent, progressText, checkForUpdate, installUpdate } =
    useAppUpdate();
  const [confirming, setConfirming] = useState(false);

  // Ein neuer Check/Phasenwechsel darf keine wirkungslose Bestätigungsbox
  // stehen lassen.
  useEffect(() => {
    if (phase !== 'available') setConfirming(false);
  }, [phase]);

  async function handleManualCheck(): Promise<void> {
    if (confirming || phase === 'installing') return;
    setConfirming(false);
    await checkForUpdate();
  }

  return (
    <Card
      id={APP_UPDATE_CARD_ID}
      tabIndex={-1}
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
            <Button
              data-testid="app-update-confirm"
              variant="primary"
              onClick={() => {
                setConfirming(false);
                void installUpdate();
              }}
            >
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
          disabled={phase === 'installing' || confirming}
          onClick={() => void handleManualCheck()}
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
