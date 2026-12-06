import { useEffect } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { useMentionSeqMap } from '../chat/mentionStore';
import { usePreferences } from '../lib/preferences';
import { computeUnreadBadge, syncUnreadBadge, type UnreadBadgeCounts } from '../lib/unreadBadge';

/**
 * Hält Tab-/Fenstertitel und Favicon-Badge aktuell. Kein Netzwerkzugriff:
 * alle Zahlen stammen aus den geladenen Konversationen, `readState` und dem
 * lokalen Mention-Index.
 *
 * Bei 0 oder deaktivierter Einstellung wird der Originaltitel wiederhergestellt.
 * Beim Verlassen des Chats (Logout, Einstellungen) wird der Zähler entfernt.
 */
export function useUnreadBadge(input: {
  conversations: ConversationSummary[];
  myUserId: string | null;
  readState: Record<string, Record<string, number>>;
  /** Einstellung „Ungelesen-Zähler anzeigen" (Default an). */
  enabled?: boolean | undefined;
}): UnreadBadgeCounts {
  const mentionSeqs = useMentionSeqMap();
  const preferences = usePreferences();
  const enabled = input.enabled ?? preferences.notifications.unreadBadge;

  const counts = computeUnreadBadge({
    conversations: input.conversations,
    myUserId: input.myUserId,
    readState: input.readState,
    mentionSeqs,
  });

  useEffect(() => {
    syncUnreadBadge({ count: counts.total, enabled });
  }, [counts.total, enabled]);

  // Verlässt man den Chat (Einstellungen, Logout), keine veraltete Zahl zeigen.
  useEffect(
    () => () => {
      syncUnreadBadge({ count: 0, enabled: true });
    },
    [],
  );

  return counts;
}
