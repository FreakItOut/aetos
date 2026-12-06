import { useState, type ReactNode } from 'react';
import { Alert, Badge, Button, Card, Input, Switch } from './ui';
import {
  getNotificationPermission,
  notificationsEnabled,
  requestNotificationPermission,
  setNotificationsEnabled,
  showTestNotification,
  type NotificationPermissionState,
} from '../notifications/notifications';
import { useI18n, useT } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/messages.de';
import { updatePreferences, usePreferences } from '../lib/preferences';

const PERMISSION_LABEL_KEYS: Record<NotificationPermissionState, TranslationKey> = {
  granted: 'notifications.permission.granted',
  denied: 'notifications.permission.denied',
  default: 'notifications.permission.default',
  unsupported: 'notifications.permission.unsupported',
};

/**
 * Benachrichtigungs-Einstellungen: Berechtigung nur auf Klick (kein
 * Auto-Prompt), Status sichtbar, Ton + Ruhezeiten + Test.
 */
export function NotificationSettings(): ReactNode {
  const t = useT();
  const { language } = useI18n();
  const preferences = usePreferences();
  const [permission, setPermission] = useState<NotificationPermissionState>(() =>
    getNotificationPermission(),
  );
  const [enabled, setEnabled] = useState(() => notificationsEnabled());
  const [testState, setTestState] = useState<'idle' | 'sent' | 'blocked'>('idle');

  async function enable(): Promise<void> {
    const next = await requestNotificationPermission();
    setPermission(next);
    if (next === 'granted') {
      setNotificationsEnabled(true);
      setEnabled(true);
    }
  }

  function updateNotifications(
    patch: Partial<typeof preferences.notifications>,
  ): void {
    updatePreferences({
      notifications: { ...preferences.notifications, ...patch },
    });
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
            <span className="text-xs text-nx-muted">{t('notifications.enableHint')}</span>
          </div>
        ) : null}

        {permission === 'granted' ? (
          <label className="flex items-start gap-2.5 rounded-lg border border-nx-border bg-nx-surface-2 px-3 py-2 text-sm text-nx-text">
            <input
              type="checkbox"
              data-testid="notifications-enabled"
              className="mt-0.5 size-4 accent-[var(--nx-accent-solid)]"
              checked={enabled}
              onChange={(event) => {
                setNotificationsEnabled(event.target.checked);
                setEnabled(event.target.checked);
              }}
            />
            <span className="min-w-0">
              <span className="block font-medium">{t('notifications.enabled')}</span>
              <span className="block text-xs text-nx-muted">
                {t('notifications.enabledHint')}
              </span>
            </span>
          </label>
        ) : null}

        <hr className="nx-divider" />

        <Switch
          checked={preferences.notifications.sound}
          onChange={(sound) => updateNotifications({ sound })}
          label={t('notifications.sound.title')}
          description={t('notifications.sound.body')}
          testId="notifications-sound"
        />

        <Switch
          checked={preferences.notifications.unreadBadge}
          onChange={(unreadBadge) => updateNotifications({ unreadBadge })}
          label={t('notifications.badge.title')}
          description={t('notifications.badge.body')}
          testId="notifications-unread-badge"
        />

        <Switch
          checked={preferences.notifications.newDevice}
          onChange={(newDevice) => updateNotifications({ newDevice })}
          label={t('notifications.newDevice.title')}
          description={t('notifications.newDevice.body')}
          testId="notifications-new-device"
        />

        <Switch
          checked={preferences.notifications.quietHoursEnabled}
          onChange={(quietHoursEnabled) => updateNotifications({ quietHoursEnabled })}
          label={t('notifications.quiet.title')}
          description={t('notifications.quiet.body')}
          testId="quiet-hours-enabled"
        />

        <div className="grid grid-cols-2 gap-3">
          <Input
            label={t('notifications.quiet.from')}
            type="time"
            value={preferences.notifications.quietFrom}
            disabled={!preferences.notifications.quietHoursEnabled}
            onChange={(event) => updateNotifications({ quietFrom: event.target.value })}
            data-testid="quiet-hours-from"
          />
          <Input
            label={t('notifications.quiet.to')}
            type="time"
            value={preferences.notifications.quietTo}
            disabled={!preferences.notifications.quietHoursEnabled}
            onChange={(event) => updateNotifications({ quietTo: event.target.value })}
            data-testid="quiet-hours-to"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            data-testid="notifications-test"
            variant="ghost"
            disabled={permission !== 'granted'}
            onClick={() => {
              const notification = showTestNotification(language);
              setTestState(notification === null ? 'blocked' : 'sent');
            }}
          >
            {t('notifications.test.action')}
          </Button>
          <span className="text-xs text-nx-muted" role="status" aria-live="polite">
            {testState === 'sent'
              ? t('notifications.test.sent')
              : testState === 'blocked'
                ? t('notifications.test.blocked')
                : t('notifications.test.hint')}
          </span>
        </div>
      </div>
    </Card>
  );
}
