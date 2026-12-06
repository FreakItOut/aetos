/**
 * Benachrichtigungs-Aktionen (Open/Mute/Accept/Decline).
 *
 * Aktionen selbst rendert der Service Worker (siehe `public/sw.js`); diese
 * Datei enthält die reinen Payloads, die Zuordnung der Klick-Aktionen und den
 * kleinen Client-Bridge, der die `notification-action`-Nachrichten an die UI
 * verteilt. Es gibt bewusst keinen Server-/API-Aufruf: Stummschalten ist eine
 * lokale Präferenz, Annehmen/Ablehnen nutzen die bestehenden Call-Aufrufe.
 */

import type { Language } from '../i18n/I18nProvider';
import { messagesFor } from '../i18n/I18nProvider';
import { setConversationMuteFor } from '../lib/preferences';

/** Eine Aktion, wie sie `showNotification`/Push erwartet. */
export interface NotificationActionSpec {
  action: string;
  title: string;
}

export type NotificationActionKind = 'open' | 'mute' | 'accept' | 'decline' | 'reply';

/** Stummschaltung über die Notification-Aktion: 1 Stunde. */
export const NOTIFICATION_MUTE_MS = 60 * 60 * 1000;

/** Aktionen für eine Nachricht (Klick öffnet, Aktion schaltet stumm). */
export function messageNotificationActions(language: Language = 'de'): NotificationActionSpec[] {
  const t = messagesFor(language);
  return [
    { action: 'open', title: t['notifications.action.open'] },
    { action: 'mute', title: t['notifications.action.mute'] },
  ];
}

/** Aktionen für einen eingehenden Anruf. */
export function callNotificationActions(language: Language = 'de'): NotificationActionSpec[] {
  const t = messagesFor(language);
  return [
    { action: 'accept', title: t['notifications.action.accept'] },
    { action: 'decline', title: t['notifications.action.decline'] },
  ];
}

/** Datenblock, den der Service Worker an den Client weiterreicht. */
export interface NotificationMessageData {
  type?: string | undefined;
  conversationId?: string | undefined;
  callId?: string | undefined;
  [key: string]: unknown;
}

export interface NotificationActionMessage {
  /** Klick ohne explizite Aktion. */
  kind: 'click' | 'action';
  /** Leer bei einem reinen Klick. */
  action: NotificationActionKind | '';
  data: NotificationMessageData;
  conversationId: string | null;
  callId: string | null;
  /** `call`, `message` oder unbekannt. */
  dataType: string | null;
}

const KNOWN_ACTIONS: readonly NotificationActionKind[] = [
  'open',
  'mute',
  'accept',
  'decline',
  'reply',
];

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** Rohe SW-Nachricht → getypte Aktion (rein, ohne DOM). */
export function parseNotificationActionMessage(raw: unknown): NotificationActionMessage | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as { type?: unknown; action?: unknown; data?: unknown };
  if (record.type !== 'notification-click' && record.type !== 'notification-action') {
    return null;
  }
  const data =
    typeof record.data === 'object' && record.data !== null
      ? (record.data as NotificationMessageData)
      : {};

  const actionValue = stringOrUndefined(record.action) as NotificationActionKind | undefined;
  const action =
    record.type === 'notification-action' &&
    actionValue !== undefined &&
    KNOWN_ACTIONS.includes(actionValue)
      ? actionValue
      : '';

  return {
    kind: action === '' ? 'click' : 'action',
    action,
    data,
    conversationId: stringOrUndefined(data.conversationId) ?? null,
    callId: stringOrUndefined(data.callId) ?? null,
    dataType: stringOrUndefined(data.type) ?? null,
  };
}

/** Nachricht als `mute`-Aktion auswerten (1 h stumm). */
export function applyNotificationMute(
  message: NotificationActionMessage,
  now = Date.now(),
): boolean {
  if (message.action !== 'mute' || message.conversationId === null) return false;
  setConversationMuteFor(message.conversationId, NOTIFICATION_MUTE_MS, now);
  return true;
}

/** Fokussiert den Nachrichten-Composer, sobald er im DOM ist. */
export function focusComposer(attempts = 4): void {
  if (typeof document === 'undefined') return;
  const tryFocus = (remaining: number): void => {
    const input = document.querySelector<HTMLTextAreaElement>('[data-testid="message-input"]');
    if (input !== null) {
      input.focus();
      return;
    }
    if (remaining <= 0) return;
    setTimeout(() => tryFocus(remaining - 1), 60);
  };
  tryFocus(attempts);
}

export type NotificationMessageHandler = (message: NotificationActionMessage) => void;

/**
 * Abonniert `notification-click`/`notification-action` vom Service Worker.
 * Ohne Service-Worker-Unterstützung ist das ein No-op.
 */
export function subscribeNotificationMessages(handler: NotificationMessageHandler): () => void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return () => undefined;
  }
  const listener = (event: MessageEvent): void => {
    const message = parseNotificationActionMessage(event.data);
    if (message === null) return;
    handler(message);
  };
  navigator.serviceWorker.addEventListener('message', listener);
  return () => navigator.serviceWorker.removeEventListener('message', listener);
}
