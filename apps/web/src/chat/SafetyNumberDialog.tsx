import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { ConversationDevice } from '@nexus/protocol';
import { apiClient } from '../lib/client';
import { Alert, Button, Spinner } from '../components/ui';
import { useE2EE } from '../e2ee/E2EEProvider';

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
      setError(cause instanceof Error ? cause.message : 'Geräte konnten nicht geladen werden.');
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="card max-h-[85vh] w-full max-w-lg overflow-y-auto p-5">
        <header className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">Safety Number</h2>
            <p className="text-xs text-zinc-500">Verschlüsselung verifizieren</p>
          </div>
          <button type="button" onClick={onClose} className="focus-ring rounded px-2 py-1 text-zinc-400 hover:text-zinc-200">
            ✕
          </button>
        </header>

        <p className="mb-4 rounded-lg border border-indigo-400/20 bg-indigo-500/5 px-3 py-2 text-xs text-indigo-200/90">
          Vergleiche die Nummer <strong>über einen zweiten Kanal</strong> (Telefon, persönlich) mit
          deinen Gegenüber. Stimmt sie überein, sind die Schlüssel authentisch.
        </p>

        {loading ? (
          <div className="flex justify-center py-8 text-zinc-500">
            <Spinner />
          </div>
        ) : error ? (
          <Alert>{error}</Alert>
        ) : devices.length === 0 ? (
          <p className="py-6 text-center text-sm text-zinc-500">
            Noch keine Peer-Geräte mit Schlüsseln. Sobald jemand schreibt, erscheint hier eine Nummer.
          </p>
        ) : (
          <ul className="space-y-3">
            {devices.map((device) => (
              <li key={device.deviceId} className="rounded-xl border border-white/5 bg-white/5 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-zinc-100">{device.name}</p>
                    <p className="truncate text-xs text-zinc-500">@{device.handle}</p>
                  </div>
                  {device.safetyNumber !== null ? (
                    <Button
                      variant="ghost"
                      className="px-2.5 py-1.5 text-xs"
                      onClick={() => void copy(device.deviceId, device.safetyNumber ?? '')}
                    >
                      {copied === device.deviceId ? 'Kopiert ✓' : 'Kopieren'}
                    </Button>
                  ) : null}
                </div>
                {device.safetyNumber !== null ? (
                  <p className="font-mono text-sm tracking-wider text-zinc-200">{device.safetyNumber}</p>
                ) : (
                  <p className="text-xs text-zinc-500">Noch keine Safety Number (keine Session).</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
