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
  buildTransferCode,
  generateTransferSecret,
  parseTransferCode,
} from './transferCode';
import { intlLocale, useI18n, useT } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/messages.de';

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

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

function sendErrorMessage(cause: unknown, t: Translate): string {
  const status = apiStatus(cause);
  if (status === 413) return t('keyTransfer.error.tooLarge');
  if (status === 409 || status === 429) return t('keyTransfer.error.tooMany');
  if (status === 0) return t('keyTransfer.error.network');
  return messageOf(cause, t('keyTransfer.error.create'));
}

function receiveErrorMessage(cause: unknown, fetched: boolean, t: Translate): string {
  const status = apiStatus(cause);
  if (status === 404) return t('keyTransfer.error.abortedReceive');
  if (status === 0) return t('keyTransfer.error.network');
  const message = messageOf(cause, '');
  if (message === 'Passphrase falsch') return t('keyTransfer.error.codeMismatch');
  if (message !== '') return message;
  return fetched ? t('keyTransfer.error.fetchedNotRestored') : t('keyTransfer.error.fetch');
}

function formatExpiry(value: string, language: 'de' | 'en' = 'de'): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(intlLocale(language));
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

function cameraErrorMessage(cause: unknown, t: Translate): string {
  const name =
    typeof cause === 'object' && cause !== null ? (cause as { name?: unknown }).name : undefined;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return t('keyTransfer.error.cameraDenied');
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return t('keyTransfer.error.cameraMissing');
  }
  if (name === 'NotReadableError') return t('keyTransfer.error.cameraBusy');
  return messageOf(cause, t('keyTransfer.error.camera'));
}

function QrScanner({
  onDetected,
  onCancel,
}: {
  onDetected: (value: string) => void;
  onCancel: () => void;
}): ReactNode {
  const t = useT();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    let stream: MediaStream | null = null;
    const video = videoRef.current;
    const Detector = getBarcodeDetectorCtor();
    if (video === null || Detector === null) {
      setError(t('keyTransfer.error.scannerUnsupported'));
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
        if (!cancelled) setError(cameraErrorMessage(cause, t));
      }
    };

    void run();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
      if (video !== null) video.srcObject = null;
    };
  }, [onDetected, t]);

  return (
    <div className="space-y-2">
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        aria-label={t('keyTransfer.cameraPreviewAria')}
        className="aspect-square w-full max-w-xs rounded-lg border border-nx-border bg-black object-cover"
      />
      <p className="text-xs text-nx-faint">{t('keyTransfer.cameraHint')}</p>
      {error !== null ? (
        <Alert>
          <span data-testid="key-transfer-scan-error">{error}</span>
        </Alert>
      ) : null}
      <Button type="button" variant="ghost" onClick={onCancel}>
        {t('keyTransfer.cameraClose')}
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
  const { language, t } = useI18n();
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
      setSendError(t('keyTransfer.error.lockedSend'));
      return;
    }
    setSendBusy(true);
    let createdId: string | null = null;
    try {
      const secret = generateTransferSecret();
      const { text } = await createKeyBackup(secret);
      if (text.length > KEY_TRANSFER_MAX_PAYLOAD_BYTES) {
        throw new Error(t('keyTransfer.error.tooLarge'));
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
      setSendError(sendErrorMessage(cause, t));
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
      if (apiStatus(cause) !== 404) setSendError(sendErrorMessage(cause, t));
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
      setReceiveError(t('keyTransfer.error.lockedReceive'));
      return;
    }
    const parsed = parseTransferCode(code);
    if (parsed === null) {
      setReceiveError(t('keyTransfer.error.invalidCode'));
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
      setReceiveError(receiveErrorMessage(cause, fetched, t));
    } finally {
      setReceiveBusy(false);
    }
  }

  return (
    <section className="space-y-4 border-t border-nx-border pt-4" data-testid="key-transfer">
      <div>
        <p className="text-xs font-semibold tracking-wide text-nx-muted uppercase">
          {t('keyTransfer.section')}
        </p>
        <p className="mt-1 text-xs text-nx-faint">{t('keyTransfer.description')}</p>
      </div>

      <Alert tone="info">{t('keyTransfer.hint')}</Alert>

      <div className="grid gap-5 md:grid-cols-2">
        <div className="space-y-3">
          <p className="text-sm font-medium text-nx-text">{t('keyTransfer.send')}</p>
          <Button
            type="button"
            data-testid="key-transfer-send"
            pending={sendBusy}
            disabled={!ready || sendBusy || transfer !== null}
            onClick={() => void startSend()}
          >
            {t('keyTransfer.sendButton')}
          </Button>
          {!ready ? (
            <p className="text-xs text-nx-faint">{t('keyTransfer.locked')}</p>
          ) : null}
          {sendError !== null ? (
            <Alert>
              <span data-testid="key-transfer-send-error">{sendError}</span>
            </Alert>
          ) : null}

          {transfer !== null ? (
            <div className="space-y-3 rounded-xl border border-nx-border bg-nx-surface-2 p-3" data-testid="key-transfer-active">
              <img
                data-testid="key-transfer-qr"
                src={transfer.qrDataUrl}
                alt={t('keyTransfer.qrAlt')}
                className="mx-auto size-44 rounded-lg bg-white p-2 sm:size-48"
              />
              <div>
                <p className="text-[11px] font-semibold tracking-wide text-nx-muted uppercase">
                  {t('keyTransfer.code')}
                </p>
                <code
                  data-testid="key-transfer-code"
                  className="mt-1 block rounded-md bg-nx-bg/70 px-2 py-1.5 font-mono text-xs break-all text-nx-text select-all"
                >
                  {transfer.code}
                </code>
              </div>
              <p className="text-xs text-nx-faint" data-testid="key-transfer-expires">
                {t('keyTransfer.codeExpires', {
                  date: formatExpiry(transfer.expiresAt, language),
                })}
              </p>
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="ghost"
                  data-testid="key-transfer-cancel"
                  pending={cancelBusy}
                  onClick={() => void cancelTransfer()}
                >
                  {t('common.cancel')}
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        <form onSubmit={(event) => void submitReceive(event)} className="space-y-3">
          <p className="text-sm font-medium text-nx-text">{t('keyTransfer.receive')}</p>
          <Input
            label={t('keyTransfer.codeLabel')}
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
            <p className="text-xs text-nx-faint">{t('keyTransfer.receiveLocked')}</p>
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
                {t('keyTransfer.scan')}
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
                {t('keyTransfer.result', {
                  imported: receiveResult.imported,
                  skipped: receiveResult.skipped,
                })}
              </p>
              <p className="text-xs text-nx-faint">{t('keyTransfer.resultHint')}</p>
              <div className="flex justify-end">
                <Button type="button" data-testid="key-transfer-reload" onClick={reload}>
                  {t('keyTransfer.reload')}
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
              {t('keyTransfer.receiveButton')}
            </Button>
          </div>
        </form>
      </div>
    </section>
  );
}
