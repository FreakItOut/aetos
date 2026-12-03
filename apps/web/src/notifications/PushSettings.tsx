import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Alert, Badge, Button, Card } from '../components/ui';
import { apiClient, isTauriRuntime } from '../lib/client';
import {
  PUSH_STATUS_LABEL,
  PushError,
  detectPushStatus,
  disableWebPush,
  enableWebPush,
  isPushSupported,
  type PushStatus,
} from './push';

/**
 * Einstellungen-Karte „Benachrichtigungen auf dem Handy" (Web Push).
 * Kein Auto-Prompt; in der Tauri-App ausgeblendet (kein PushManager).
 */
export function PushSettings(): ReactNode {
  if (isTauriRuntime()) return null;
  return <PushSettingsCard />;
}

export function PushSettingsCard(): ReactNode {
  const [status, setStatus] = useState<PushStatus>(() =>
    isPushSupported() ? 'prompt' : 'unsupported',
  );
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    setChecking(true);
    try {
      setStatus(await detectPushStatus());
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function enable(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await enableWebPush(apiClient);
      setStatus('active');
    } catch (cause) {
      if (cause instanceof PushError && cause.code === 'denied') setStatus('denied');
      else if (cause instanceof PushError && cause.code === 'unsupported') setStatus('unsupported');
      else if (cause instanceof PushError && cause.code === 'insecure') setStatus('insecure');
      else setStatus('error');
      setError(
        cause instanceof Error && cause.message.trim() !== ''
          ? cause.message
          : 'Push-Benachrichtigungen konnten nicht aktiviert werden.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function disable(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await disableWebPush(apiClient);
      setStatus(Notification.permission === 'denied' ? 'denied' : 'prompt');
    } catch (cause) {
      setStatus('error');
      setError(
        cause instanceof Error && cause.message.trim() !== ''
          ? cause.message
          : 'Push-Benachrichtigungen konnten nicht deaktiviert werden.',
      );
    } finally {
      setBusy(false);
    }
  }

  const tone = status === 'active' ? 'success' : 'neutral';

  return (
    <Card
      title="Benachrichtigungen auf dem Handy"
      description="Klingelt auch bei geschlossenem Tab oder gesperrtem Handy — der Server schickt eine Push-Nachricht an dieses Gerät."
      actions={
        <span data-testid="push-status" data-status={status}>
          <Badge tone={tone}>
            {checking ? 'Prüfe …' : PUSH_STATUS_LABEL[status]}
          </Badge>
        </span>
      }
    >
      <div className="space-y-3">
        {status === 'unsupported' ? (
          <Alert tone="info">
            Dieser Browser unterstützt keine Web-Push-Benachrichtigungen. Auf dem Handy hilft
            „Zum Home-Bildschirm hinzufügen" in einem aktuellen Browser; in der Desktop-App wird
            Push nicht benötigt.
          </Alert>
        ) : null}

        {status === 'insecure' ? (
          <Alert tone="info">
            Benachrichtigungen benötigen eine gesicherte Verbindung (HTTPS). Lade Nexus über die
            HTTPS-Adresse deines Servers.
          </Alert>
        ) : null}

        {status === 'denied' ? (
          <Alert>
            Benachrichtigungen sind für diese Seite blockiert. Erlaube sie in den
            Website-Einstellungen des Browsers und lade die Seite neu — danach erneut aktivieren.
          </Alert>
        ) : null}

        {error !== null ? <Alert>{error}</Alert> : null}

        {status === 'active' ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-400/15 bg-emerald-500/5 px-3 py-2">
            <span className="text-xs text-emerald-200">
              Dieses Gerät ist für Anruf-Benachrichtigungen registriert.
            </span>
            <Button
              data-testid="push-disable"
              variant="ghost"
              className="px-2.5 py-1.5 text-xs"
              pending={busy}
              onClick={() => void disable()}
            >
              Deaktivieren
            </Button>
          </div>
        ) : null}

        {status === 'prompt' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              data-testid="push-enable"
              pending={busy}
              onClick={() => void enable()}
            >
              Auf diesem Gerät aktivieren
            </Button>
            <span className="text-xs text-zinc-500">
              Der Browser fragt erst nach deinem Klick nach der Berechtigung.
            </span>
          </div>
        ) : null}

        {status === 'error' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button data-testid="push-enable" pending={busy} onClick={() => void enable()}>
              Erneut versuchen
            </Button>
            <Button
              variant="subtle"
              className="px-2.5 py-1.5 text-xs"
              onClick={() => void refresh()}
            >
              Status neu prüfen
            </Button>
          </div>
        ) : null}
      </div>
    </Card>
  );
}
