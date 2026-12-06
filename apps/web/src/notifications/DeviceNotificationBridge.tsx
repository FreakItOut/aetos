import { useEffect, useRef, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { subscribeNotificationMessages } from './notificationActions';

/** Ziel der Geräteprüfung: Einstellungen → Sicherheit (dort steht die Geräteliste). */
export const DEVICE_SETTINGS_PATH = '/settings?section=security';

/**
 * Globale Brücke für Klicks auf eine Geräte-System-Notification.
 *
 * Die Notification kann lokal erzeugt sein (direkt mit onClick) oder vom
 * Service Worker aus einer Server-Push-Nachricht stammen. Im SW-Fall landet
 * eine `notification-click`-Nachricht mit `data.type='device'` im Client —
 * unabhängig davon, auf welcher Route die App gerade steht.
 */
export function DeviceNotificationBridge(): ReactNode {
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useEffect(
    () =>
      subscribeNotificationMessages((message) => {
        if (message.dataType !== 'device') return;
        navigateRef.current(DEVICE_SETTINGS_PATH);
      }),
    [],
  );

  return null;
}
