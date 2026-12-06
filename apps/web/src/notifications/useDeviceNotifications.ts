import { useCallback, useEffect, useRef, useState } from 'react';
import type { WsServerMessage } from '@nexus/protocol';
import { currentPreferences } from '../lib/preferences';
import {
  markDeviceAlertSeen,
  wasDeviceAlertSeen,
  type NewDeviceAlert,
} from '../lib/deviceAlerts';

/**
 * Verarbeitet `device.new` aus dem bestehenden WS-Event-Strom.
 *
 *  - eigenes Gerät: kein Hinweis (Server schickt das Event ohnehin nicht an
 *    das neue Gerät selbst — der Guard ist nur eine zweite Sicherung),
 *  - Dedupe pro deviceId und App-Sitzung,
 *  - nur im sichtbaren Tab: dezenter In-App-Hinweis (kein Ton),
 *  - verborgener Tab: bewusst nichts. Der Server schickt für Hintergrund-Tabs
 *    bereits Web Push; eine clientseitige Notification würde doppelt melden.
 *  - abgeschaltet über `notifications.newDevice`.
 */
export function useDeviceNotifications(input: {
  subscribeEvents: (listener: (message: WsServerMessage) => void) => () => void;
  currentDeviceId: string | null;
}): { alert: NewDeviceAlert | null; dismiss: () => void } {
  const currentDeviceIdRef = useRef(input.currentDeviceId);
  currentDeviceIdRef.current = input.currentDeviceId;

  const [alert, setAlert] = useState<NewDeviceAlert | null>(null);
  const { subscribeEvents } = input;

  useEffect(
    () =>
      subscribeEvents((event) => {
        if (event.type !== 'device.new') return;
        if (event.deviceId === currentDeviceIdRef.current) return;
        if (!currentPreferences().notifications.newDevice) return;
        if (wasDeviceAlertSeen(event.deviceId)) return;
        markDeviceAlertSeen(event.deviceId);

        // Hintergrund: Web Push vom Server übernimmt (keine Doppelmeldung).
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

        setAlert({
          deviceId: event.deviceId,
          name: event.name,
          platform: event.platform,
        });
      }),
    [subscribeEvents],
  );

  const dismiss = useCallback((): void => {
    setAlert(null);
  }, []);

  return { alert, dismiss };
}
