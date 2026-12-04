import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationPin, WsServerMessage } from '@nexus/protocol';
import { useT } from '../i18n/I18nProvider';
import { apiClient } from '../lib/client';

type SubscribeEvents = (listener: (message: WsServerMessage) => void) => () => void;

/** Pins eines Chats: laden, umschalten und per WS aktualisieren. */
export function usePins(
  conversationId: string | null,
  subscribeEvents: SubscribeEvents,
): {
  pins: ConversationPin[];
  pinnedIds: string[];
  error: string | null;
  refresh: () => Promise<void>;
  togglePin: (messageId: string, pinned: boolean) => Promise<void>;
} {
  const t = useT();
  const [pins, setPins] = useState<ConversationPin[]>([]);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const refresh = useCallback(async (): Promise<void> => {
    const request = ++requestRef.current;
    if (conversationId === null || typeof apiClient.getConversationPins !== 'function') {
      setPins([]);
      return;
    }
    try {
      setError(null);
      const next = await apiClient.getConversationPins(conversationId);
      if (request === requestRef.current) setPins(next);
    } catch (cause) {
      if (request === requestRef.current) {
        setError(cause instanceof Error ? cause.message : t('chat.pins.loadError'));
      }
    }
  }, [conversationId, t]);

  useEffect(() => {
    setPins([]);
    setError(null);
    void refresh();
  }, [refresh]);

  useEffect(
    () =>
      subscribeEvents((event) => {
        if (
          event.type === 'conversation.pins.updated' &&
          event.conversationId === conversationId
        ) {
          void refresh();
        }
      }),
    [subscribeEvents, conversationId, refresh],
  );

  const togglePin = useCallback(
    async (messageId: string, pinned: boolean): Promise<void> => {
      if (conversationId === null) return;
      try {
        setError(null);
        if (pinned) await apiClient.unpinMessage(conversationId, messageId);
        else await apiClient.pinMessage(conversationId, messageId);
        await refresh();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : t('chat.pins.updateError'));
      }
    },
    [conversationId, refresh, t],
  );

  const pinnedIds = useMemo(() => pins.map((pin) => pin.messageId), [pins]);

  return { pins, pinnedIds, error, refresh, togglePin };
}
