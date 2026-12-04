import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { ConversationDevice } from '@nexus/protocol';
import { apiClient } from '../lib/client';
import { Alert, Button, Spinner } from '../components/ui';
import { CloseIcon, CopyIcon } from '../components/icons';
import { useE2EE } from '../e2ee/E2EEProvider';
import { useT } from '../i18n/I18nProvider';

interface DeviceSafety {
  deviceId: string;
  handle: string;
  name: string;
  own: boolean;
  safetyNumber: string | null;
}

/**
 * Safety Number: Peer-Geräte der Konversation (`conversationDevices`),
 * Nummer via `safetyNumberForDevice(deviceId)`, Fallback
 * `safetyNumberFor(peerIdentitySigningPublicKey(deviceId))`.
 * Kopier-Button + Hinweis „über einen zweiten Kanal vergleichen".
 */
export function SafetyNumberDialog({
  conversationId,
  onClose,
}: {
  conversationId: string;
  onClose: () => void;
}): ReactNode {
  const t = useT();
  const { e2ee } = useE2EE();
  const [devices, setDevices] = useState<DeviceSafety[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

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
        try {
          safetyNumber = await e2ee.safetyNumberForDevice(device.deviceId);
          if (safetyNumber === null) {
            // Fallback: Peer-Signing-Key → safetyNumberFor.
            const peerKey = await e2ee.peerIdentitySigningPublicKey(device.deviceId);
            if (peerKey !== null) safetyNumber = e2ee.safetyNumberFor(peerKey);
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
        });
      }
      setDevices(resolved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('safety.loadError'));
    } finally {
      setLoading(false);
    }
  }, [conversationId, e2ee, myDeviceId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function copy(deviceId: string, value: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(deviceId);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      // ignore
    }
  }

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

        {loading ? (
          <div className="flex justify-center py-8 text-nx-muted">
            <Spinner />
          </div>
        ) : error ? (
          <Alert>{error}</Alert>
        ) : devices.length === 0 ? (
          <p className="py-6 text-center text-sm text-nx-muted">{t('safety.empty')}</p>
        ) : (
          <ul className="space-y-3">
            {devices.map((device) => (
              <li
                key={device.deviceId}
                className="rounded-xl border border-nx-border bg-nx-surface-2 p-3"
              >
                <div className="mb-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-nx-text">{device.name}</p>
                    <p className="truncate text-xs text-nx-muted">@{device.handle}</p>
                  </div>
                  {device.safetyNumber !== null ? (
                    <Button
                      variant="ghost"
                      className="px-2.5 py-1.5 text-xs"
                      onClick={() => void copy(device.deviceId, device.safetyNumber ?? '')}
                    >
                      <CopyIcon size={14} />
                      {copied === device.deviceId ? t('common.copied') : t('common.copy')}
                    </Button>
                  ) : null}
                </div>
                {device.safetyNumber !== null ? (
                  <p className="font-mono text-sm tracking-wider text-nx-text">
                    {device.safetyNumber}
                  </p>
                ) : (
                  <p className="text-xs text-nx-muted">{t('safety.noNumber')}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
