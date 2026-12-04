import { useState, type ReactNode } from 'react';
import { Alert, Badge, Button, Card } from './ui';
import {
  getNotificationPermission,
  notificationsContentEnabled,
  notificationsEnabled,
  requestNotificationPermission,
  setNotificationsContentEnabled,
  setNotificationsEnabled,
  type NotificationPermissionState,
} from '../notifications/notifications';
import { useT } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/messages.de';

const PERMISSION_LABEL_KEYS: Record<NotificationPermissionState, TranslationKey> = {
  granted: 'notifications.permission.granted',
  denied: 'notifications.permission.denied',
  default: 'notifications.permission.default',
  unsupported: 'notifications.permission.unsupported',
};

/**
 * Benachrichtigungs-Einstellungen: Berechtigung nur auf Klick (kein
 * Auto-Prompt), Status sichtbar, Inhalt standardmäßig aus.
 */
export function NotificationSettings(): ReactNode {
  const t = useT();
  const [permission, setPermission] = useState<NotificationPermissionState>(() =>
    getNotificationPermission(),
  );
  const [enabled, setEnabled] = useState(() => notificationsEnabled());
  const [content, setContent] = useState(() => notificationsContentEnabled());

  async function enable(): Promise<void> {
    const next = await requestNotificationPermission();
    setPermission(next);
    if (next === 'granted') {
      setNotificationsEnabled(true);
      setEnabled(true);
    }
  }

  const badgeTone = permission === 'granted' ? 'success' : 'neutral';

  return (
    <Card
      title={t('notifications.title')}
      description={t('notifications.description')}
      actions={
        <span data-testid="notifications-status" data-permission={permission}>
          <Badge tone={badgeTone}>{t(PERMISSION_LABEL_KEYS[permission])}</Badge>
        </span>
      }
    >
      <div className="space-y-3">
        {permission === 'unsupported' ? (
          <Alert tone="info">{t('notifications.unsupported')}</Alert>
        ) : null}

        {permission === 'denied' ? (
          <Alert>{t('notifications.denied')}</Alert>
        ) : null}

        {permission === 'default' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button data-testid="notifications-enable" onClick={() => void enable()}>
              {t('notifications.enable')}
            </Button>
            <span className="text-xs text-zinc-500">{t('notifications.enableHint')}</span>
          </div>
        ) : null}

        {permission === 'granted' ? (
          <label className="flex items-start gap-2.5 rounded-lg border border-white/5 bg-white/[0.03] px-3 py-2 text-sm text-zinc-200">
            <input
              type="checkbox"
              data-testid="notifications-enabled"
              className="mt-0.5 size-4 accent-indigo-500"
              checked={enabled}
              onChange={(event) => {
                setNotificationsEnabled(event.target.checked);
                setEnabled(event.target.checked);
              }}
            />
            <span className="min-w-0">
              <span className="block font-medium">{t('notifications.enabled')}</span>
              <span className="block text-xs text-zinc-500">
                {t('notifications.enabledHint')}
              </span>
            </span>
          </label>
        ) : null}

        <label
          className={`flex items-start gap-2.5 rounded-lg border border-white/5 bg-white/[0.03] px-3 py-2 text-sm ${
            permission === 'granted' ? 'text-zinc-200' : 'text-zinc-500'
          }`}
        >
          <input
            type="checkbox"
            data-testid="notifications-content"
            className="mt-0.5 size-4 accent-indigo-500"
            checked={content}
            disabled={permission !== 'granted'}
            onChange={(event) => {
              setNotificationsContentEnabled(event.target.checked);
              setContent(event.target.checked);
            }}
          />
          <span className="min-w-0">
            <span className="block font-medium">{t('notifications.content')}</span>
            <span className="block text-xs text-zinc-500">
              {t('notifications.contentHint')}
            </span>
          </span>
        </label>
      </div>
    </Card>
  );
}
