import { useEffect, useRef } from 'react';
import type { ConversationSummary, WsServerMessage } from '@nexus/protocol';
import type { NexusE2EE } from '@nexus/sdk';
import { conversationTitle } from '../chat/conversationSort';
import { enqueueDecrypt } from '../lib/decryptQueue';
import { useI18n } from '../i18n/I18nProvider';
import { currentPreferences, isConversationMuted, isQuietHoursActive } from '../lib/preferences';
import {
  decideMessageNotification,
  maybeNotifyMessage,
  notificationsContentEnabled,
  notificationsEnabled,
} from './notifications';

/**
 * Web-Notifications für `msg.new`: nur im Hintergrund, nie für die aktive
 * Konversation, nie für eigene Nachrichten/Reaktionen. Klick fokussiert das
 * Fenster und öffnet die Konversation.
 *
 * Ist „Nachrichtentext anzeigen" aktiv, wird der Klartext über den SDK-Cache
 * (serialisiert über `decryptQueue`) gelesen — kein zusätzlicher API-Call.
 */
export function useMessageNotifications(input: {
  subscribeEvents: (listener: (message: WsServerMessage) => void) => () => void;
  conversations: ConversationSummary[];
  selectedConversationId: string | null;
  myUserId: string | null;
  e2ee: NexusE2EE | null;
  onOpenConversation: (conversationId: string) => void;
}): void {
  const { language } = useI18n();
  const languageRef = useRef(language);
  languageRef.current = language;
  const conversationsRef = useRef(input.conversations);
  conversationsRef.current = input.conversations;
  const selectedRef = useRef(input.selectedConversationId);
  selectedRef.current = input.selectedConversationId;
  const myUserIdRef = useRef(input.myUserId);
  myUserIdRef.current = input.myUserId;
  const e2eeRef = useRef(input.e2ee);
  e2eeRef.current = input.e2ee;
  const onOpenRef = useRef(input.onOpenConversation);
  onOpenRef.current = input.onOpenConversation;

  const { subscribeEvents } = input;

  useEffect(
    () =>
      subscribeEvents((event) => {
        if (event.type !== 'msg.new') return;
        const preferences = currentPreferences();
        if (isQuietHoursActive(preferences)) return;
        if (isConversationMuted(event.conversationId, preferences)) return;
        if (!notificationsEnabled()) return;

        const conversation = conversationsRef.current.find(
          (item) => item.id === event.conversationId,
        );
        if (conversation === undefined) return;

        const myUserId = myUserIdRef.current;
        const contentEnabled = notificationsContentEnabled();
        const base = {
          conversationId: conversation.id,
          conversationTitle: conversationTitle(conversation, myUserId),
          kind: event.message.kind,
          fromSelf: myUserId !== null && event.message.senderUserId === myUserId,
          isActiveConversation: selectedRef.current === conversation.id,
          visible: typeof document === 'undefined' || document.visibilityState === 'visible',
          contentEnabled,
          locale: languageRef.current,
        } as const;

        // Suppression zuerst prüfen — ohne Inhalt entschlüsseln zu müssen.
        if (!decideMessageNotification(base).notify) return;

        const deliver = (preview?: string): void => {
          maybeNotifyMessage(
            {
              ...base,
              // Zustand nach dem (optional) asynchronen Entschlüsseln neu prüfen.
              isActiveConversation: selectedRef.current === conversation.id,
              visible: typeof document === 'undefined' || document.visibilityState === 'visible',
              ...(preview !== undefined && preview.trim() !== '' ? { preview } : {}),
            },
            {
              onClick: () => onOpenRef.current(conversation.id),
            },
          );
        };

        const e2ee = e2eeRef.current;
        if (!contentEnabled || e2ee === null) {
          deliver();
          return;
        }

        void enqueueDecrypt(() => e2ee.decryptMessage({ message: event.message, conversation }))
          .then((decrypted) => {
            if (decrypted.type === 'text') deliver(decrypted.body);
            else if (decrypted.type === 'file') deliver(decrypted.caption ?? '📎 Anhang');
            else deliver();
          })
          .catch(() => deliver());
      }),
    [subscribeEvents],
  );
}
