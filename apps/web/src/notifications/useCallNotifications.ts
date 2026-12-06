import { useEffect, useRef } from 'react';
import type { CallStatus } from '../call/callState';
import { showIncomingCallNotification } from './notifications';
import { useI18n } from '../i18n/I18nProvider';
import { currentPreferences, isConversationMuted, isQuietHoursActive } from '../lib/preferences';

/**
 * Benachrichtigt über einen Anruf, während der Tab im Hintergrund ist.
 *
 * Klingelt ein *eingehender* Anruf, trägt die Benachrichtigung die Aktionen
 * Annehmen/Ablehnen (der Service Worker schickt sie als `notification-action`
 * zurück, `useCall` antwortet dann). Ein ausgehender Anruf oder ein bereits
 * verbundener Anruf behält die bisherige Benachrichtigung ohne Aktionen.
 * Drossel/Ruhezeiten bleiben unverändert wirksam.
 */
export function useCallNotifications(input: {
  status: CallStatus;
  conversationId: string | null;
  title: string;
  /** `true`, wenn ein eingehender Anruf klingelt (nicht bei ausgehenden). */
  incoming?: boolean | undefined;
  /** ID des klingelnden Anrufs (für die Aktions-Buttons accept/decline). */
  callId?: string | null | undefined;
}): void {
  const { language } = useI18n();
  /** Konversation, für die zuletzt (verbunden) benachrichtigt wurde. */
  const notifiedForRef = useRef<string | null>(null);
  /** Anruf-IDs, für die schon einmal benachrichtigt wurde. */
  const notifiedCallsRef = useRef<Set<string>>(new Set());

  const incoming = input.incoming === true;

  useEffect(() => {
    if (input.status === 'idle' || input.status === 'error') {
      notifiedForRef.current = null;
      notifiedCallsRef.current.clear();
      return;
    }
    // Klingel-Benachrichtigung nur für eingehende Anrufe.
    const ringing = incoming && input.status === 'ringing';
    if (!ringing && input.status !== 'active') return;
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') return;
    if (input.conversationId === null) return;

    const callId = ringing ? (input.callId ?? null) : null;
    if (callId !== null && notifiedCallsRef.current.has(callId)) return;
    if (callId === null && notifiedForRef.current === input.conversationId) return;

    const preferences = currentPreferences();
    if (isQuietHoursActive(preferences)) return;
    if (isConversationMuted(input.conversationId, preferences)) return;

    if (callId !== null) notifiedCallsRef.current.add(callId);
    else notifiedForRef.current = input.conversationId;

    showIncomingCallNotification(
      input.title,
      {
        onClick: () => {
          if (typeof window !== 'undefined') window.focus();
        },
      },
      language,
      input.conversationId,
      callId ?? undefined,
    );
  }, [incoming, input.status, input.conversationId, input.title, input.callId, language]);
}
