import { useState, type ReactNode } from 'react';
import { Alert, Button } from './ui';
import type { Pairing } from '../lib/ipc';

export interface PairingPanelProps {
  pairing: Pairing;
  onOpenExternal: (url: string) => void | Promise<void>;
}

/** URL, QR, Deep-Link und Kopier-/Öffnen-Aktionen. */
export function PairingPanel({ pairing, onOpenExternal }: PairingPanelProps): ReactNode {
  const [copied, setCopied] = useState<'url' | 'deepLink' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function copy(kind: 'url' | 'deepLink'): Promise<void> {
    setError(null);
    try {
      await navigator.clipboard.writeText(kind === 'url' ? pairing.url : pairing.deepLink);
      setCopied(kind);
    } catch {
      setError('Kopieren nicht möglich. Bitte den Text markieren und selbst kopieren.');
    }
  }

  return (
    <div className="stack">
      <div className="grid grid-2">
        <div className="stack">
          <p className="eyebrow">Server-Adresse</p>
          <p className="mono url-box" data-testid="pairing-url">
            {pairing.url}
          </p>
          <div className="link-box">
            <Button data-testid="pairing-copy" variant="secondary" onClick={() => void copy('url')}>
              URL kopieren
            </Button>
            <Button
              data-testid="pairing-copy-deeplink"
              variant="secondary"
              onClick={() => void copy('deepLink')}
            >
              Deep-Link kopieren
            </Button>
          </div>
          <p className="field-label" style={{ marginTop: 2 }}>
            Deep-Link
          </p>
          <p className="mono url-box">{pairing.deepLink}</p>
          {copied !== null ? (
            <Alert tone="success">
              {copied === 'url' ? 'URL kopiert.' : 'Deep-Link kopiert.'}
            </Alert>
          ) : null}
          {error !== null ? <Alert>{error}</Alert> : null}
          <div className="link-box">
            <Button variant="primary" onClick={() => void onOpenExternal(pairing.url)}>
              Im Browser öffnen
            </Button>
          </div>
        </div>
        <div className="stack">
          <p className="eyebrow">QR-Code</p>
          <img
            className="qr"
            data-testid="pairing-qr"
            src={pairing.qrPngDataUrl}
            alt="QR-Code zum Verbinden mit dem Server"
          />
          <p className="muted" style={{ fontSize: 11.5 }}>
            Mit der Kamera scannen oder im Client die Server-Adresse eintragen.
          </p>
        </div>
      </div>
      <Alert tone="info">
        <strong>Desktop-Client:</strong> Server-Adresse im Client eintragen oder den QR-/Deep-Link
        nutzen.
      </Alert>
    </div>
  );
}
