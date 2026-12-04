import type { CallSummary, ConversationSummary } from '@nexus/protocol';
import { conversationTitle } from '../chat/conversationSort';
import { formatDuration } from './callState';
import { messagesFor, type Language } from '../i18n/I18nProvider';

/**
 * Klingel-Signalisierung (`call.*`) und Anrufhistorie — reine Helfer,
 * ohne Browser/React, damit Countdown, Status und Richtung testbar bleiben.
 */

/** Der Server markiert `ringing` nach 60 s als `missed`. */
export const INCOMING_CALL_TTL_MS = 60_000;

/** Ein eingehender, noch klingelnder Anruf für die Klingel-UI. */
export interface IncomingCallState {
  call: CallSummary;
  /** Anzeigename der Konversation (Fallback: Anrufer). */
  conversationTitle: string;
  /** Lokaler Empfangszeitpunkt (für robusten Countdown). */
  receivedAt: number;
}

/** Ein ausgehender Anruf, der auf Annahme wartet. */
export interface OutgoingCallState {
  call: CallSummary;
  conversationTitle: string;
}

/** Restliche Klingelzeit in ms (0 = abgelaufen). */
export function incomingCallRemainingMs(call: CallSummary, now: number = Date.now()): number {
  const startedAt = Date.parse(call.startedAt);
  if (Number.isNaN(startedAt)) return INCOMING_CALL_TTL_MS;
  return Math.max(0, INCOMING_CALL_TTL_MS - Math.max(0, now - startedAt));
}

/** Sekunden für die Anzeige (aufgerundet, nie negativ). */
export function incomingCallRemainingSeconds(
  call: CallSummary,
  now: number = Date.now(),
): number {
  return Math.ceil(incomingCallRemainingMs(call, now) / 1000);
}

/** Soll ein `call.invite` als Klingeln angezeigt werden? */
export function shouldRingForInvite(call: CallSummary): boolean {
  return call.state === 'ringing' && call.endedAt === null;
}

/** Konversationstitel für Klingel-/Call-UI. */
export function callConversationTitle(
  conversation: ConversationSummary | null | undefined,
  myUserId: string | null,
  fallback: string,
): string {
  if (conversation === null || conversation === undefined) return fallback;
  return conversationTitle(conversation, myUserId) || fallback;
}

export type CallDirection = 'incoming' | 'outgoing';

export const CALL_DIRECTION_LABEL: Record<CallDirection, string> = {
  incoming: 'Eingehend',
  outgoing: 'Ausgehend',
};

export function callDirection(call: CallSummary, myUserId: string | null): CallDirection {
  return myUserId !== null && call.initiatorUserId === myUserId ? 'outgoing' : 'incoming';
}

/** Lokalisierte Richtungs-Bezeichnung (Default Deutsch). */
export function callDirectionLabel(
  direction: CallDirection,
  language: Language = 'de',
): string {
  return messagesFor(language)[
    direction === 'incoming' ? 'call.direction.incoming' : 'call.direction.outgoing'
  ];
}

export type CallHistoryStatus = 'answered' | 'missed' | 'declined' | 'ringing' | 'ended';

export const CALL_HISTORY_STATUS_LABEL: Record<CallHistoryStatus, string> = {
  answered: 'Angenommen',
  missed: 'Verpasst',
  declined: 'Abgelehnt',
  ringing: 'Klingelt',
  ended: 'Beendet',
};

const HISTORY_STATUS_KEYS: Record<CallHistoryStatus, keyof ReturnType<typeof messagesFor>> = {
  answered: 'call.status.answered',
  missed: 'call.status.missed',
  declined: 'call.status.declined',
  ringing: 'call.status.ringing',
  ended: 'call.status.ended',
};

/** Lokalisierter Status der Anrufhistorie (Default Deutsch). */
export function callHistoryStatusLabel(
  status: CallHistoryStatus,
  language: Language = 'de',
): string {
  return messagesFor(language)[HISTORY_STATUS_KEYS[status]];
}

export function callHistoryStatus(call: CallSummary): CallHistoryStatus {
  if (call.state === 'missed') return 'missed';
  if (call.state === 'declined') return 'declined';
  if (call.state === 'ringing') return 'ringing';
  if (call.answeredAt !== null) return 'answered';
  return 'ended';
}

/** Gesprächsdauer (nur wenn angenommen und beendet). */
export function callDurationMs(call: CallSummary): number | null {
  if (call.answeredAt === null || call.endedAt === null) return null;
  const answered = Date.parse(call.answeredAt);
  const ended = Date.parse(call.endedAt);
  if (Number.isNaN(answered) || Number.isNaN(ended)) return null;
  return Math.max(0, ended - answered);
}

/** Dauer als `M:SS` / `H:MM:SS`, sonst `—`. */
export function callDurationLabel(call: CallSummary): string {
  const duration = callDurationMs(call);
  return duration === null ? '—' : formatDuration(duration);
}

/** Historie-Seiten deduplizieren und stabil zusammenführen. */
export function mergeCallPages(
  current: readonly CallSummary[],
  next: readonly CallSummary[],
): CallSummary[] {
  const seen = new Set(current.map((call) => call.id));
  const merged = [...current];
  for (const call of next) {
    if (seen.has(call.id)) continue;
    seen.add(call.id);
    merged.push(call);
  }
  return merged;
}

/** Cursor für „Mehr laden" (ältester geladener Anruf). */
export function nextCallHistoryBefore(calls: readonly CallSummary[]): string | null {
  return calls.length === 0 ? null : (calls[calls.length - 1]?.startedAt ?? null);
}
