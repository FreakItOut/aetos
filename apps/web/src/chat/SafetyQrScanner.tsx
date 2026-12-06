import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button } from '../components/ui';
import { useT } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/messages.de';

/**
 * Minimaler QR-Scanner auf Basis von `BarcodeDetector` + `getUserMedia`.
 *
 * Bewusst ohne externe Bibliothek: die Plattform-API reicht für einen
 * Safety-Number-Code. Fehlt sie (Firefox/Safari teils noch), meldet der Aufrufer
 * den Fallback (Text einfügen) — hier wird dann nur die Fehlermeldung gezeigt.
 */

interface DetectedBarcode {
  rawValue: string;
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

function getBarcodeDetectorCtor(): BarcodeDetectorCtor | null {
  const candidate = (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
  return typeof candidate === 'function' ? (candidate as BarcodeDetectorCtor) : null;
}

/** Kamera **und** Detector vorhanden? Nur dann bietet die UI den Scan an. */
export function supportsSafetyQrScanning(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    getBarcodeDetectorCtor() !== null
  );
}

function cameraErrorMessage(cause: unknown, t: Translate): string {
  const name =
    typeof cause === 'object' && cause !== null ? (cause as { name?: unknown }).name : undefined;
  if (name === 'NotAllowedError' || name === 'SecurityError') return t('safety.qr.cameraDenied');
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return t('safety.qr.cameraMissing');
  if (name === 'NotReadableError') return t('safety.qr.cameraBusy');
  return cause instanceof Error && cause.message !== ''
    ? cause.message
    : t('safety.qr.cameraError');
}

export function SafetyQrScanner({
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
      setError(t('safety.qr.scannerUnsupported'));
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
    <div className="space-y-2" data-testid="safety-qr-scanner">
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        aria-label={t('safety.qr.cameraPreviewAria')}
        className="aspect-square w-full max-w-[220px] rounded-lg border border-nx-border bg-black object-cover"
      />
      <p className="text-xs text-nx-faint">{t('safety.qr.cameraHint')}</p>
      {error !== null ? (
        <Alert>
          <span data-testid="safety-qr-scan-error">{error}</span>
        </Alert>
      ) : null}
      <Button type="button" variant="ghost" onClick={onCancel}>
        {t('safety.qr.cameraClose')}
      </Button>
    </div>
  );
}
