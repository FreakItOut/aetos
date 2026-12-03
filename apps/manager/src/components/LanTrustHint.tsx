import { useState, type ReactNode } from 'react';
import { Alert, Button } from './ui';

export interface LanTrustHintProps {
  onOpenDataDir: () => void | Promise<void>;
  onExportCa: () => Promise<string>;
}

/**
 * LAN-Hinweis: eigene CA von Caddy. Der Export legt `caddy-root.crt` im
 * Datenordner ab; das Zertifikat muss auf allen Geräten vertraut werden.
 * Kein DNS-Eintrag nötig: LiveKit läuft über denselben Host unter `/rtc`.
 */
export function LanTrustHint({ onOpenDataDir, onExportCa }: LanTrustHintProps): ReactNode {
  const [path, setPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function exportCertificate(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      setPath(await onExportCa());
    } catch (cause) {
      setError(
        `${cause instanceof Error ? cause.message : 'Export fehlgeschlagen.'} Was tun? Prüfe, ob der Server läuft, und versuche es erneut.`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" data-testid="lan-ca-hint">
      <Alert tone="warning">
        <strong>Eigene CA — Zertifikat muss vertraut werden.</strong> Der LAN-Modus nutzt eine eigene
        Zertifizierungsstelle (Caddy). Kein DNS-Eintrag nötig — der Sprachserver läuft über denselben
        Host (<span className="mono">/rtc</span>).
      </Alert>
      <div className="btn-row" style={{ justifyContent: 'flex-start' }}>
        <Button
          variant="secondary"
          data-testid="lan-export-ca"
          pending={busy}
          onClick={() => void exportCertificate()}
        >
          {error === null ? 'CA-Zertifikat exportieren' : 'Erneut versuchen'}
        </Button>
        <Button variant="ghost" data-testid="open-data-dir" onClick={() => void onOpenDataDir()}>
          Datenordner öffnen
        </Button>
      </div>
      {error !== null ? <Alert>{error}</Alert> : null}
      {path !== null ? (
        <Alert tone="success">
          <div className="stack">
            <p>
              Zertifikat exportiert: <span className="mono" data-testid="lan-ca-path">{path}</span>
            </p>
            <p>
              <strong>Server-PC:</strong> Datei doppelklicken → „Vertrauenswürdige
              Stammzertifizierungsstellen“ auswählen.
            </p>
            <p>
              <strong>Andere Geräte (Handy/Tablet):</strong> dieselbe Datei übertragen, installieren und
              als vertrauenswürdig bestätigen.
            </p>
          </div>
        </Alert>
      ) : null}
    </div>
  );
}
