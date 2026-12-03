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

const PERMISSION_LABELS: Record<NotificationPermissionState, string> = {
  granted: 'Erlaubt',
  denied: 'Blockiert',
  default: 'Nicht aktiviert',
  unsupported: 'Nicht unterstützt',
};

/**
 * Benachrichtigungs-Einstellungen: Berechtigung nur auf Klick (kein
 * Auto-Prompt), Status sichtbar, Inhalt standardmäßig aus.
 */
export function NotificationSettings(): ReactNode {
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
      title="Benachrichtigungen"
      description="Browser-Hinweise bei neuen Nachrichten und eingehenden Anrufen — nur wenn der Tab im Hintergrund ist."
      actions={
        <span data-testid="notifications-status" data-permission={permission}>
          <Badge tone={badgeTone}>{PERMISSION_LABELS[permission]}</Badge>
        </span>
      }
    >
      <div className="space-y-3">
        {permission === 'unsupported' ? (
          <Alert tone="info">
            Dieser Browser unterstützt keine Web-Benachrichtigungen. Desktop-App und mobile Browser
            können das über die Systemeinstellungen regeln.
          </Alert>
        ) : null}

        {permission === 'denied' ? (
          <Alert>
            Benachrichtigungen sind für diese Seite blockiert. Erlaube sie in den
            Website-Einstellungen des Browsers und lade die Seite neu.
          </Alert>
        ) : null}

        {permission === 'default' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button data-testid="notifications-enable" onClick={() => void enable()}>
              Benachrichtigungen aktivieren
            </Button>
            <span className="text-xs text-zinc-500">Der Browser fragt erst nach deinem Klick.</span>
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
              <span className="block font-medium">Benachrichtigungen aktiviert</span>
              <span className="block text-xs text-zinc-500">
                Abwählen pausiert alle Hinweise, ohne die Browser-Berechtigung zu entziehen.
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
            <span className="block font-medium">
              Nachrichtentext in Benachrichtigungen anzeigen
            </span>
            <span className="block text-xs text-zinc-500">
              Standardmäßig aus: Es erscheint nur „Neue Nachricht in …“ — kein Inhalt auf dem
              Sperrbildschirm.
            </span>
          </span>
        </label>
      </div>
    </Card>
  );
}
