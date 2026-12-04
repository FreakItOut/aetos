import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Alert, Badge, Button, Card } from '../components/ui';
import { apiClient, isTauriRuntime } from '../lib/client';
import { useT } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/messages.de';
import {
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

const PUSH_STATUS_KEYS: Record<PushStatus, TranslationKey> = {
  unsupported: 'push.status.unsupported',
  insecure: 'push.status.insecure',
  denied: 'push.status.denied',
  prompt: 'push.status.prompt',
  active: 'push.status.active',
  error: 'push.status.error',
};

export function PushSettingsCard(): ReactNode {
  const t = useT();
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
          : t('push.error.enable'),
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
          : t('push.error.disable'),
      );
    } finally {
      setBusy(false);
    }
  }

  const tone = status === 'active' ? 'success' : 'neutral';

  return (
    <Card
      title={t('push.title')}
      description={t('push.description')}
      actions={
        <span data-testid="push-status" data-status={status}>
          <Badge tone={tone}>
            {checking ? t('push.checking') : t(PUSH_STATUS_KEYS[status])}
          </Badge>
        </span>
      }
    >
      <div className="space-y-3">
        {status === 'unsupported' ? (
          <Alert tone="info">{t('push.unsupported')}</Alert>
        ) : null}

        {status === 'insecure' ? (
          <Alert tone="info">{t('push.insecure', { brand: t('brand.name') })}</Alert>
        ) : null}

        {status === 'denied' ? (
          <Alert>{t('push.denied')}</Alert>
        ) : null}

        {error !== null ? <Alert>{error}</Alert> : null}

        {status === 'active' ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-nx-success-border bg-nx-success-soft px-3 py-2">
            <span className="text-xs text-nx-success">{t('push.registered')}</span>
            <Button
              data-testid="push-disable"
              variant="ghost"
              className="px-2.5 py-1.5 text-xs"
              pending={busy}
              onClick={() => void disable()}
            >
              {t('push.disable')}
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
              {t('push.enable')}
            </Button>
            <span className="text-xs text-nx-muted">{t('push.enableHint')}</span>
          </div>
        ) : null}

        {status === 'error' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button data-testid="push-enable" pending={busy} onClick={() => void enable()}>
              {t('push.retry')}
            </Button>
            <Button
              variant="subtle"
              className="px-2.5 py-1.5 text-xs"
              onClick={() => void refresh()}
            >
              {t('push.recheck')}
            </Button>
          </div>
        ) : null}
      </div>
    </Card>
  );
}
