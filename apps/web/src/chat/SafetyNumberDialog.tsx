import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ConversationDevice } from '@nexus/protocol';
import { toDataURL } from 'qrcode';
import { apiClient } from '../lib/client';
import { Alert, Badge, Button, Spinner } from '../components/ui';import { CloseIcon, CopyIcon, ShieldCheckIcon } from '../components/icons';
import { useE2EE } from '../e2ee/E2EEProvider';
import { useI18n, useT } from '../i18n/I18nProvider';
import { deviceFingerprintFromKey } from '../lib/identityFingerprint';
import {
  buildSafetyQr,
  compareSafetyText,
  formatSafetyNumber,
  type SafetyQrVerdict,
} from './safetyQr';
import {
  resolveSafetyConfirmation,
  saveSafetyConfirmation,
  safetyFingerprintKey,
  type SafetyConfirmationState,
} from './safetyVerification';
import { SafetyQrScanner, supportsSafetyQrScanning } from './SafetyQrScanner';

interface DeviceSafety {
  deviceId: string;
  handle: string;
  name: string;
  own: boolean;
  safetyNumber: string | null;
  /** Fingerprint des Peer-Geräts (hex) — bindet die Bestätigung an die Keys. */
  peerFingerprint: string | null;
}

interface ScanFeedback {
  verdict: SafetyQrVerdict;
  /** Geräte, deren Nummer zum gescannten/eingefügten Code passt. */
  matched: string[];
}

/**
 * Safety Numbers der Konversation als QR (anzeigen **und** scannen), inklusive
 * lokaler Bestätigung pro Kontakt + Fingerprint-Paar.
 *
 * - Anzeigen: pro Peer-Gerät ein QR mit eigener Identität + dieser Nummer.
 * - Scannen: `BarcodeDetector`, sonst Code einfügen.
 * - Übereinstimmung speichert die Bestätigung; ein anderes Fingerprint-Paar
 *   setzt sie zurück und zeigt eine Warnung.
 */
export function SafetyNumberDialog({
  conversationId,
  onClose,
}: {
  conversationId: string;
  onClose: () => void;
}): ReactNode {
  const t = useT();
  const { locale } = useI18n();
  const { e2ee, fingerprint: ownFingerprint } = useE2EE();
  const [devices, setDevices] = useState<DeviceSafety[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [showQrFor, setShowQrFor] = useState<string | null>(null);
  const [qrData, setQrData] = useState<Record<string, string>>({});
  const [qrError, setQrError] = useState<string | null>(null);

  const [manualCode, setManualCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const [scanSupported] = useState<boolean>(() => supportsSafetyQrScanning());
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null);
  const [confirmTick, setConfirmTick] = useState(0);

  const myDeviceId = apiClient.currentDeviceId;

  const load = useCallback(async (): Promise<void> => {
    if (!e2ee) return;
    setLoading(true);
    setError(null);
    try {
      const list: ConversationDevice[] = await apiClient.conversationDevices(conversationId);
      const peers = list.filter((device) => device.deviceId !== myDeviceId);
      const resolved: DeviceSafety[] = [];
      for (const device of peers) {
        let safetyNumber: string | null = null;
        let peerKey: string | null = null;
        try {
          safetyNumber = await e2ee.safetyNumberForDevice(device.deviceId);
          peerKey = await e2ee.peerIdentitySigningPublicKey(device.deviceId);
          if (safetyNumber === null && peerKey !== null) {
            safetyNumber = e2ee.safetyNumberFor(peerKey);
          }
        } catch {
          safetyNumber = null;
        }
        resolved.push({
          deviceId: device.deviceId,
          handle: device.handle,
          name: device.name,
          own: device.own,
          safetyNumber,
          peerFingerprint: deviceFingerprintFromKey(peerKey),
        });
      }
      setDevices(resolved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('safety.loadError'));
    } finally {
      setLoading(false);
    }
  }, [conversationId, e2ee, myDeviceId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Bestätigungszustand je Gerät (pairKey-basiert, reagiert auf confirmTick). */
  const confirmations = useMemo(() => {
    const map = new Map<string, SafetyConfirmationState>();
    for (const device of devices) {
      const pairKey =
        ownFingerprint !== null && device.peerFingerprint !== null
          ? safetyFingerprintKey(ownFingerprint, device.peerFingerprint)
          : null;
      map.set(device.deviceId, resolveSafetyConfirmation(conversationId, pairKey));
    }
    return map;
    // confirmTick erzwingt Neuberechnung nach dem Speichern.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devices, ownFingerprint, conversationId, confirmTick]);

  const resetDevices = devices.filter(
    (device) => confirmations.get(device.deviceId)?.state === 'reset',
  );

  async function copy(deviceId: string, value: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(deviceId);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      // ignore
    }
  }

  async function toggleQr(device: DeviceSafety): Promise<void> {
    if (showQrFor === device.deviceId) {
      setShowQrFor(null);
      return;
    }
    setQrError(null);
    if (device.safetyNumber === null || ownFingerprint === null) {
      setQrError(t('safety.qr.unavailable'));
      return;
    }
    try {
      const text = buildSafetyQr({
        generatorFingerprint: ownFingerprint,
        number: device.safetyNumber,
      });
      const dataUrl = await toDataURL(text, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 240,
        color: { dark: '#18181b', light: '#ffffff' },
      });
      setQrData((previous) => ({ ...previous, [device.deviceId]: dataUrl }));
      setShowQrFor(device.deviceId);
    } catch {
      setQrError(t('safety.qr.unavailable'));
    }
  }

  /** Prüft gescannten/eingefügten Text gegen alle Peer-Geräte. */
  const evaluate = useCallback(
    (raw: string): void => {
      const matched: string[] = [];
      let verdict: SafetyQrVerdict = 'invalid';
      for (const device of devices) {
        const result = compareSafetyText(raw, {
          peerFingerprint: device.peerFingerprint,
          number: device.safetyNumber,
        });
        if (result === 'match') {
          matched.push(device.deviceId);
          verdict = 'match';
        } else if (result === 'fingerprint-mismatch' && verdict !== 'match') {
          verdict = 'fingerprint-mismatch';
        } else if (result === 'number-mismatch' && verdict === 'invalid') {
          verdict = 'number-mismatch';
        }
      }
      setFeedback({ verdict, matched });
    },
    [devices],
  );

  /** Speichert Bestätigungen für alle passenden Geräte des Kontakts. */
  function confirmMatched(matched: readonly string[]): void {
    if (ownFingerprint === null) return;
    for (const device of devices) {
      if (!matched.includes(device.deviceId)) continue;
      if (device.peerFingerprint === null) continue;
      const pairKey = safetyFingerprintKey(ownFingerprint, device.peerFingerprint);
      saveSafetyConfirmation(conversationId, pairKey);
    }
    setConfirmTick((value) => value + 1);
    setManualCode('');
  }

  function handleScanned(value: string): void {
    setScanning(false);
    evaluate(value);
  }

  const feedbackText = ((): string | null => {
    if (feedback === null) return null;
    if (feedback.verdict === 'match') return t('safety.qr.match');
    if (feedback.verdict === 'number-mismatch') return t('safety.qr.numberMismatch');
    if (feedback.verdict === 'fingerprint-mismatch') return t('safety.qr.fingerprintMismatch');
    return t('safety.qr.invalid');
  })();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-nx-overlay p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="nx-card max-h-[85vh] w-full max-w-lg overflow-y-auto p-5">
        <header className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-[15px] font-semibold text-nx-text">{t('safety.title')}</h2>
            <p className="text-xs text-nx-muted">{t('safety.subtitle')}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="focus-ring grid size-10 place-items-center rounded-[var(--nx-radius-control)] text-nx-muted hover:bg-nx-surface-2 hover:text-nx-text"
          >
            <CloseIcon size={17} />
          </button>
        </header>

        <p className="mb-4 rounded-[var(--nx-radius-control)] border border-nx-accent-border bg-nx-accent-soft px-3 py-2 text-xs leading-relaxed text-nx-text/90">
          {t('safety.hint')}
        </p>

        {resetDevices.length > 0 ? (
          <Alert>
            <span data-testid="safety-reset-warning">
              {t('safety.resetWarning', { count: resetDevices.length })}
            </span>
          </Alert>
        ) : null}

        {/* ── Scan / manuell vergleichen ─────────────────────────────── */}
        <section className="mt-4 space-y-2 rounded-xl border border-nx-border bg-nx-surface-2 p-3">
          <p className="text-sm font-medium text-nx-text">{t('safety.qr.verifyTitle')}</p>
          <p className="text-xs leading-relaxed text-nx-muted">{t('safety.qr.verifyHint')}</p>

          <div className="flex flex-wrap gap-2">
            {scanSupported ? (
              <Button
                type="button"
                variant="ghost"
                data-testid="safety-qr-scan"
                onClick={() => {
                  setFeedback(null);
                  setScanning(true);
                }}
              >
                {t('safety.qr.scan')}
              </Button>
            ) : (
              <p className="text-xs text-nx-faint" data-testid="safety-qr-scan-unsupported">
                {t('safety.qr.scanUnsupported')}
              </p>
            )}
          </div>

          {scanning ? (
            <SafetyQrScanner onDetected={handleScanned} onCancel={() => setScanning(false)} />
          ) : null}

          <label className="block space-y-1.5">
            <span className="nx-label">{t('safety.qr.manualLabel')}</span>
            <textarea
              data-testid="safety-qr-manual"
              value={manualCode}
              onChange={(event) => {
                setManualCode(event.target.value);
                setFeedback(null);
              }}
              rows={2}
              spellCheck={false}
              placeholder={t('safety.qr.manualPlaceholder')}
              className="nx-input focus-ring resize-none font-mono text-xs"
            />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-nx-faint">{t('safety.qr.manualHint')}</span>
            <Button
              type="button"
              variant="ghost"
              data-testid="safety-qr-compare"
              disabled={manualCode.trim() === '' || devices.length === 0}
              onClick={() => evaluate(manualCode)}
            >
              {t('safety.qr.compare')}
            </Button>
          </div>

          {feedbackText !== null ? (
            <div className="space-y-2" data-testid="safety-qr-result">
              <Alert tone={feedback?.verdict === 'match' ? 'success' : 'error'}>
                <span>{feedbackText}</span>
              </Alert>
              {feedback !== null && feedback.verdict === 'match' && feedback.matched.length > 0 ? (
                <Button
                  type="button"
                  data-testid="safety-qr-confirm"
                  onClick={() => confirmMatched(feedback.matched)}
                >
                  <ShieldCheckIcon size={14} />
                  {t('safety.qr.markVerified')}
                </Button>
              ) : null}
              {feedback?.verdict === 'fingerprint-mismatch' ? (
                <p className="text-xs leading-relaxed text-nx-danger">
                  {t('safety.qr.fingerprintMismatchHint')}
                </p>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* ── Peer-Geräte mit Nummer, QR und Bestätigung ──────────────── */}
        {loading ? (
          <div className="flex justify-center py-8 text-nx-muted">
            <Spinner />
          </div>
        ) : error ? (
          <Alert>{error}</Alert>
        ) : devices.length === 0 ? (
          <p className="py-6 text-center text-sm text-nx-muted">{t('safety.empty')}</p>
        ) : (
          <>
            {qrError !== null ? <Alert>{qrError}</Alert> : null}
            <ul className="mt-4 space-y-3">
              {devices.map((device) => {
                const state = confirmations.get(device.deviceId);
                return (
                  <li
                    key={device.deviceId}
                    data-testid={`safety-device-${device.deviceId}`}
                    className="rounded-xl border border-nx-border bg-nx-surface-2 p-3"
                  >
                    <div className="mb-2 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-nx-text">{device.name}</p>
                        <p className="truncate text-xs text-nx-muted">@{device.handle}</p>
                      </div>
                      <SafetyStateBadge state={state} locale={locale} />
                    </div>

                    {device.safetyNumber !== null ? (
                      <>
                        <p className="font-mono text-sm tracking-wider break-all text-nx-text">
                          {formatSafetyNumber(device.safetyNumber)}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <Button
                            variant="ghost"
                            className="px-2.5 py-1.5 text-xs"
                            onClick={() => void copy(device.deviceId, device.safetyNumber ?? '')}
                          >
                            <CopyIcon size={14} />
                            {copied === device.deviceId ? t('common.copied') : t('common.copy')}
                          </Button>
                          <Button
                            variant="ghost"
                            className="px-2.5 py-1.5 text-xs"
                            data-testid={`safety-qr-toggle-${device.deviceId}`}
                            onClick={() => void toggleQr(device)}
                          >
                            {showQrFor === device.deviceId ? t('safety.qr.hide') : t('safety.qr.show')}
                          </Button>
                        </div>

                        {showQrFor === device.deviceId ? (
                          <div className="mt-3 space-y-2" data-testid={`safety-qr-${device.deviceId}`}>
                            {qrData[device.deviceId] ? (
                              <img
                                src={qrData[device.deviceId]}
                                alt={t('safety.qr.alt')}
                                className="mx-auto size-40 rounded-lg bg-white p-2"
                              />
                            ) : null}
                            <p className="text-[11px] leading-relaxed text-nx-faint">
                              {t('safety.qr.showHint')}
                            </p>
                            <p className="text-[11px] text-nx-faint">
                              {t('safety.qr.ownFingerprint', {
                                fingerprint: ownFingerprint ?? t('common.unknown'),
                              })}
                            </p>
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <p className="text-xs text-nx-muted">{t('safety.noNumber')}</p>
                    )}

                    {state?.state === 'reset' ? (
                      <p className="mt-2 text-xs leading-relaxed text-nx-danger">
                        {t('safety.resetDevice', {
                          date: new Date(state.previousConfirmedAt).toLocaleDateString(locale),
                        })}
                      </p>
                    ) : null}
                    {device.peerFingerprint !== null ? (
                      <p className="mt-2 font-mono text-[10px] break-all text-nx-faint">
                        {t('safety.qr.peerFingerprint', { fingerprint: device.peerFingerprint })}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

function SafetyStateBadge({
  state,
  locale,
}: {
  state: SafetyConfirmationState | undefined;
  locale: string;
}): ReactNode {
  const t = useT();
  if (state === undefined || state.state === 'unconfirmed') return <Badge>{t('safety.state.unconfirmed')}</Badge>;
  if (state.state === 'reset') return <Badge>{t('safety.state.reset')}</Badge>;
  return (
    <Badge tone="success">
      {t('safety.state.confirmedAt', {
        date: new Date(state.confirmedAt).toLocaleDateString(locale),
      })}
    </Badge>
  );
}
