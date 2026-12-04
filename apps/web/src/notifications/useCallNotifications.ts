import { useEffect, useRef } from 'react';
import type { CallStatus } from '../call/callState';
import { showIncomingCallNotification } from './notifications';
import { useI18n } from '../i18n/I18nProvider';
import { currentPreferences, isConversationMuted, isQuietHoursActive } from '../lib/preferences';

/**
 * Benachrichtigt über einen Anruf, der (während der Tab im Hintergrund ist)
 * verbunden wird. Klick fokussiert das Fenster.
 */
export function useCallNotifications(input: {
  status: CallStatus;
  conversationId: string | null;
  title: string;
}): void {
  const { language } = useI18n();
  const notifiedForRef = useRef<string | null>(null);

  useEffect(() => {
    if (input.status === 'idle' || input.status === 'error') {
      notifiedForRef.current = null;
      return;
    }
    if (input.status !== 'active') return;
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') return;
    if (input.conversationId === null) return;
    if (notifiedForRef.current === input.conversationId) return;

    const preferences = currentPreferences();
    if (isQuietHoursActive(preferences)) return;
    if (isConversationMuted(input.conversationId, preferences)) return;

    notifiedForRef.current = input.conversationId;
    showIncomingCallNotification(
      input.title,
      {
        onClick: () => {
          if (typeof window !== 'undefined') window.focus();
        },
      },
      language,
      input.conversationId,
    );
  }, [input.status, input.conversationId, input.title, language]);
}
