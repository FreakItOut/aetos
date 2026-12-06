import { useEffect, useRef } from 'react';
import type { NotificationActionMessage } from './notificationActions';
import {
  applyNotificationMute,
  focusComposer,
  subscribeNotificationMessages,
} from './notificationActions';

/**
 * Client-Seite der Benachrichtigungs-Aktionen für Nachrichten:
 *  - `open`/Klick: Konversation öffnen, Fenster fokussieren, Composer fokussieren.
 *  - `mute`: Chat für 1 h stumm schalten (lokale Präferenz).
 *
 * Anruf-Aktionen (accept/decline) wertet `useCall` aus, weil dort der
 * Call-Zustand liegt.
 */
export function useMessageNotificationActions(input: {
  onOpenConversation: (conversationId: string) => void;
  onMuted?: ((conversationId: string) => void) | undefined;
}): void {
  // Refs halten die Subscription stabil (kein Re-Abo bei jedem Render).
  const onOpenRef = useRef(input.onOpenConversation);
  onOpenRef.current = input.onOpenConversation;
  const onMutedRef = useRef(input.onMuted);
  onMutedRef.current = input.onMuted;

  useEffect(
    () =>
      subscribeNotificationMessages((message: NotificationActionMessage) => {
        // Anruf-Aktionen gehören zu useCall.
        if (message.dataType === 'call') return;

        if (message.action === 'mute') {
          if (applyNotificationMute(message) && message.conversationId !== null) {
            onMutedRef.current?.(message.conversationId);
          }
          return;
        }

        // Reiner Klick, "open" oder "reply": Konversation öffnen und fokussieren.
        if (message.conversationId !== null) {
          try {
            if (typeof window !== 'undefined') window.focus();
          } catch {
            // Fokus ist optional.
          }
          onOpenRef.current(message.conversationId);
          focusComposer();
        }
      }),
    [],
  );
}
