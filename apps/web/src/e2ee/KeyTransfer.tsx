import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { KEY_TRANSFER_MAX_PAYLOAD_BYTES } from '@nexus/protocol';
import { toDataURL } from 'qrcode';
import { Alert, Button, Input } from '../components/ui';
import { apiClient } from '../lib/client';
import { createKeyBackup, restoreKeyBackup, type KeyBackupRestoreResult } from '../lib/e2ee';
import { useE2EE } from './E2EEProvider';
import {
  TRANSFER_CODE_FORMAT_HINT,
  buildTransferCode,
  generateTransferSecret,
  parseTransferCode,
} from './transferCode';

const TRANSFER_TOO_LARGE_MESSAGE =
  'Die Sicherung ist für die Übertragung zu groß (maximal 2 MiB). Bitte die Sicherung stattdessen als Datei herunterladen.';
const TRANSFER_ABORTED_MESSAGE = 'Der Code ist abgelaufen oder wurde bereits verwendet.';
const INVALID_CODE_MESSAGE = `Der Code ist ungültig. ${TRANSFER_CODE_FORMAT_HINT}`;
const NETWORK_FALLBACK = 'Der Server ist nicht erreichbar. Bitte Verbindung prüfen und erneut versuchen.';
const SCANNER_UNSUPPORTED_MESSAGE =
  'QR-Scannen wird von diesem Browser nicht unterstützt. Bitte den Code einfügen.';

interface ActiveTransfer {
  id: string;
  code: string;
  qrDataUrl: string;
  expiresAt: string;
}

export interface KeyTransferProps {
  /** Testbarer Reload (Default: `window.location.reload()`). */
  onReload?: (() => void) | undefined;
}

function apiStatus(cause: unknown): number | null {
  if (typeof cause !== 'object' || cause === null) return null;
  const status = (cause as { status?: unknown }).status;
  return typeof status === 'number' ? status : null;
}

function messageOf(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message !== '' ? cause.message : fallback;
}

function sendErrorMessage(cause: unknown): string {
  const status = apiStatus(cause);
  if (status === 413) return TRANSFER_TOO_LARGE_MESSAGE;
  if (status === 409 || status === 429) {
    return 'Es sind bereits zu viele Übertragungen offen (maximal 3). Bitte zuerst eine andere abbrechen.';
  }
  if (status === 0) return NETWORK_FALLBACK;
  return messageOf(cause, 'Übertragung konnte nicht erstellt werden.');
}

function receiveErrorMessage(cause: unknown, fetched: boolean): string {
  const status = apiStatus(cause);
  if (status === 404) {
    return `${TRANSFER_ABORTED_MESSAGE} Bitte auf dem alten Gerät einen neuen Code erzeugen.`;
  }
  if (status === 0) return NETWORK_FALLBACK;
  const message = messageOf(cause, '');
  if (message === 'Passphrase falsch') {
    return 'Der Code passt nicht zur Sicherung. Der Code ist verbraucht — bitte auf dem alten Gerät einen neuen erzeugen.';
  }
  if (message !== '') return message;
  return fetched
    ? 'Die Sicherung wurde abgerufen, konnte aber nicht eingespielt werden. Der Code ist verbraucht — bitte neu erzeugen.'
    : 'Sicherung konnte nicht abgerufen werden.';
}

function formatExpiry(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('de-DE');
}

// ── Optionaler QR-Scanner (BarcodeDetector + getUserMedia) ─────────────────

interface DetectedBarcode {
  rawValue: string;
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

function getBarcodeDetectorCtor(): BarcodeDetectorCtor | null {
  const candidate = (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
  return typeof candidate === 'function' ? (candidate as BarcodeDetectorCtor) : null;
}

function supportsQrScanning(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    getBarcodeDetectorCtor() !== null
  );
}

function cameraErrorMessage(cause: unknown): string {
  const name =
    typeof cause === 'object' && cause !== null ? (cause as { name?: unknown }).name : undefined;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Kamerazugriff wurde abgelehnt. Bitte den Code stattdessen einfügen.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'Keine geeignete Kamera gefunden. Bitte den Code stattdessen einfügen.';
  }
  if (name === 'NotReadableError') {
    return 'Die Kamera wird bereits von einer anderen App verwendet.';
  }
  return messageOf(cause, 'Kamera konnte nicht gestartet werden.');
}

function QrScanner({
  onDetected,
  onCancel,
}: {
  onDetected: (value: string) => void;
  onCancel: () => void;
}): ReactNode {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    let stream: MediaStream | null = null;
    const video = videoRef.current;
    const Detector = getBarcodeDetectorCtor();
    if (video === null || Detector === null) {
      setError(SCANNER_UNSUPPORTED_MESSAGE);
      return;
    }

    const run = async (): Promise<void> => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });
        if (cancelled) return;
        video.srcObject = stream;
        await video.play().catch(() => undefined);

        const detector = new Detector({ formats: ['qr_code'] });
        const tick = async (): Promise<void> => {
          if (cancelled) return;
          try {
            const found = await detector.detect(video);
            const raw = found[0]?.rawValue?.trim();
            if (raw !== undefined && raw !== '') {
              cancelled = true;
              onDetected(raw);
              return;
            }
          } catch {
            // Einzelnes Frame noch nicht auswertbar → weiter versuchen.
          }
          timer = window.setTimeout(() => void tick(), 300);
        };
        await tick();
      } catch (cause) {
        if (!cancelled) setError(cameraErrorMessage(cause));
      }
    };

    void run();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
      if (video !== null) video.srcObject = null;
    };
  }, [onDetected]);

  return (
    <div className="space-y-2">
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        aria-label="Kamera-Vorschau zum QR-Code scannen"
        className="aspect-square w-full max-w-xs rounded-lg border border-white/10 bg-black object-cover"
      />
      <p className="text-xs text-zinc-500">QR-Code in den Rahmen halten.</p>
      {error !== null ? (
        <Alert>
          <span data-testid="key-transfer-scan-error">{error}</span>
        </Alert>
      ) : null}
      <Button type="button" variant="ghost" onClick={onCancel}>
        Kamera schließen
      </Button>
    </div>
  );
}

// ── Hauptkomponente ────────────────────────────────────────────────────────

/**
 * „Sicherung & Geräte-Umzug": verschlüsselte Key-Sicherung per QR/Code auf ein
 * neues Gerät übertragen. Der Server sieht nur den bereits verschlüsselten
 * Blob; das 32-Zeichen-Geheimnis bleibt in Code/QR und wird nie gesendet.
 */
export function KeyTransfer({ onReload }: KeyTransferProps = {}): ReactNode {
  const { status } = useE2EE();
  const ready = status === 'ready';
  const reload = onReload ?? (() => window.location.reload());
  const [scanSupported] = useState<boolean>(() => supportsQrScanning());

  const [transfer, setTransfer] = useState<ActiveTransfer | null>(null);
  const [sendBusy, setSendBusy] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const [code, setCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const [receiveBusy, setReceiveBusy] = useState(false);
  const [receiveError, setReceiveError] = useState<string | null>(null);
  const [receiveResult, setReceiveResult] = useState<KeyBackupRestoreResult | null>(null);

  async function startSend(): Promise<void> {
    setSendError(null);
    if (!ready) {
      setSendError('E2EE ist auf diesem Gerät gesperrt. Bitte zuerst entsperren.');
      return;
    }
    setSendBusy(true);
    let createdId: string | null = null;
    try {
      const secret = generateTransferSecret();
      const { text } = await createKeyBackup(secret);
      if (text.length > KEY_TRANSFER_MAX_PAYLOAD_BYTES) {
        throw new Error(TRANSFER_TOO_LARGE_MESSAGE);
      }
      const created = await apiClient.createKeyTransfer(text);
      createdId = created.id;
      const transferCode = buildTransferCode(created.id, secret);
      const qrDataUrl = await toDataURL(transferCode, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 320,
        color: { dark: '#18181b', light: '#ffffff' },
      });
      setTransfer({
        id: created.id,
        code: transferCode,
        qrDataUrl,
        expiresAt: created.expiresAt,
      });
    } catch (cause) {
      // Kein verwaister Server-Blob, wenn QR-Erzeugung/Anzeige scheitert.
      if (createdId !== null) {
        try {
          await apiClient.deleteKeyTransfer(createdId);
        } catch {
          // Best effort: TTL räumt den Transfer ohnehin auf.
        }
      }
      setSendError(sendErrorMessage(cause));
    } finally {
      setSendBusy(false);
    }
  }

  async function cancelTransfer(): Promise<void> {
    if (transfer === null) return;
    setCancelBusy(true);
    setSendError(null);
    try {
      await apiClient.deleteKeyTransfer(transfer.id);
    } catch (cause) {
      // 404 = bereits abgelaufen/verbraucht → für den Nutzer ein Erfolg.
      if (apiStatus(cause) !== 404) setSendError(sendErrorMessage(cause));
    } finally {
      setTransfer(null);
      setCancelBusy(false);
    }
  }

  const handleScanned = useCallback((value: string): void => {
    setCode(value.trim());
    setScanning(false);
    setReceiveError(null);
  }, []);

  async function submitReceive(event: FormEvent): Promise<void> {
    event.preventDefault();
    setReceiveError(null);
    setReceiveResult(null);
    if (!ready) {
      setReceiveError('E2EE muss auf diesem Gerät zuerst entsperrt/eingerichtet sein.');
      return;
    }
    const parsed = parseTransferCode(code);
    if (parsed === null) {
      setReceiveError(INVALID_CODE_MESSAGE);
      return;
    }
    setReceiveBusy(true);
    let fetched = false;
    try {
      const payload = await apiClient.getKeyTransfer(parsed.id);
      fetched = true;
      const result = await restoreKeyBackup(payload.payload, parsed.secret);
      setReceiveResult(result);
      setCode('');
    } catch (cause) {
      setReceiveError(receiveErrorMessage(cause, fetched));
    } finally {
      setReceiveBusy(false);
    }
  }

  return (
    <section className="space-y-4 border-t border-white/10 pt-4" data-testid="key-transfer">
      <div>
        <p className="text-xs font-semibold tracking-wide text-zinc-400 uppercase">
          Geräte-Umzug per QR
        </p>
        <p className="mt-1 text-xs text-zinc-500">
          Übertragen wird nur die <strong className="font-medium text-zinc-400">verschlüsselte</strong>{' '}
          Sicherung des Verlaufs. Das Geheimnis steckt im QR-Code/Code und wird nie an den Server
          gesendet. Die lokale Geräte-Identität des neuen Geräts bleibt unverändert.
        </p>
      </div>

      <Alert tone="info">
        Auf dem neuen Gerät zuerst die E2EE einrichten bzw. entsperren. Der Code ist einmalig gültig
        und läuft nach 10 Minuten ab.
      </Alert>

      <div className="grid gap-5 md:grid-cols-2">
        <div className="space-y-3">
          <p className="text-sm font-medium text-zinc-200">Senden (dieses Gerät)</p>
          <Button
            type="button"
            data-testid="key-transfer-send"
            pending={sendBusy}
            disabled={!ready || sendBusy || transfer !== null}
            onClick={() => void startSend()}
          >
            Per QR auf neues Gerät übertragen
          </Button>
          {!ready ? (
            <p className="text-xs text-zinc-500">
              E2EE ist gesperrt — bitte zuerst oben unter „Chat-Schlüssel“ entsperren.
            </p>
          ) : null}
          {sendError !== null ? (
            <Alert>
              <span data-testid="key-transfer-send-error">{sendError}</span>
            </Alert>
          ) : null}

          {transfer !== null ? (
            <div className="space-y-3 rounded-xl border border-white/10 bg-white/5 p-3" data-testid="key-transfer-active">
              <img
                data-testid="key-transfer-qr"
                src={transfer.qrDataUrl}
                alt="QR-Code für die verschlüsselte Schlüsselübertragung"
                className="mx-auto size-44 rounded-lg bg-white p-2 sm:size-48"
              />
              <div>
                <p className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
                  Code zum Einfügen
                </p>
                <code
                  data-testid="key-transfer-code"
                  className="mt-1 block rounded-md bg-zinc-950/70 px-2 py-1.5 font-mono text-xs break-all text-zinc-200 select-all"
                >
                  {transfer.code}
                </code>
              </div>
              <p className="text-xs text-zinc-500" data-testid="key-transfer-expires">
                Einmalig gültig bis {formatExpiry(transfer.expiresAt)} · Ablauf nach 10 Minuten.
              </p>
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="ghost"
                  data-testid="key-transfer-cancel"
                  pending={cancelBusy}
                  onClick={() => void cancelTransfer()}
                >
                  Abbrechen
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        <form onSubmit={(event) => void submitReceive(event)} className="space-y-3">
          <p className="text-sm font-medium text-zinc-200">Empfangen (neues Gerät)</p>
          <Input
            label="Transfer-Code"
            data-testid="key-transfer-receive-code"
            value={code}
            placeholder="nexus-transfer:…"
            autoComplete="off"
            spellCheck={false}
            disabled={!ready || receiveBusy}
            onChange={(event) => {
              setCode(event.target.value);
              setReceiveError(null);
            }}
          />
          {!ready ? (
            <p className="text-xs text-zinc-500">
              E2EE muss auf diesem Gerät zuerst entsperrt/eingerichtet sein, bevor die Sicherung
              eingespielt werden kann.
            </p>
          ) : null}

          {scanSupported ? (
            scanning ? (
              <QrScanner onDetected={handleScanned} onCancel={() => setScanning(false)} />
            ) : (
              <Button
                type="button"
                variant="ghost"
                data-testid="key-transfer-scan"
                disabled={!ready || receiveBusy}
                onClick={() => {
                  setReceiveError(null);
                  setScanning(true);
                }}
              >
                QR scannen
              </Button>
            )
          ) : null}

          {receiveError !== null ? (
            <Alert>
              <span data-testid="key-transfer-receive-error">{receiveError}</span>
            </Alert>
          ) : null}

          {receiveResult !== null ? (
            <div className="space-y-2">
              <p className="text-sm text-emerald-200" data-testid="key-transfer-result">
                {receiveResult.imported} Einträge übernommen, {receiveResult.skipped} übersprungen
              </p>
              <p className="text-xs text-zinc-500">
                Seite neu laden, damit der übertragene Verlauf erscheint.
              </p>
              <div className="flex justify-end">
                <Button type="button" data-testid="key-transfer-reload" onClick={reload}>
                  Neu laden
                </Button>
              </div>
            </div>
          ) : null}

          <div className="flex justify-end">
            <Button
              type="submit"
              data-testid="key-transfer-receive"
              pending={receiveBusy}
              disabled={!ready || receiveBusy}
            >
              Sicherung einspielen
            </Button>
          </div>
        </form>
      </div>
    </section>
  );
}
