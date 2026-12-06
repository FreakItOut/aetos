import type { MessageKind } from '@nexus/protocol';
import { translate, type Language } from '../i18n/I18nProvider';
import { currentPreferences, isConversationMuted, isQuietHoursActive } from '../lib/preferences';
import { playNotificationSound } from '../lib/notificationSound';
import {
  callNotificationActions,
  messageNotificationActions,
  type NotificationActionSpec,
} from './notificationActions';

/**
 * Web-Notifications (Browser). Datenschutz-Default: Inhalt AUS — standardmäßig
 * steht nur „Neue Nachricht in <Titel>" in der Benachrichtigung.
 *
 * Keine Auto-Permission-Prompts: Die Berechtigung wird ausschließlich über
 * den Button in den Einstellungen angefragt.
 */

export const NOTIFY_ENABLED_KEY = 'nexus.notify.enabled';
export const NOTIFY_CONTENT_KEY = 'nexus.notify.content';
export const NOTIFICATIONS_CHANGED_EVENT = 'nexus:notifications-changed';

function emitNotificationsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
  }
}

/** Maximal eine Notification pro Konversation innerhalb dieses Fensters. */
export const NOTIFY_THROTTLE_MS = 5000;

export type NotificationPermissionState = NotificationPermission | 'unsupported';

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function isNotificationSupported(): boolean {
  return typeof globalThis !== 'undefined' && 'Notification' in globalThis;
}

export function getNotificationPermission(): NotificationPermissionState {
  if (!isNotificationSupported()) return 'unsupported';
  // `Notification` ist im Browser vorhanden; in Tests gemockt.
  return Notification.permission;
}

/** Fragt die Berechtigung an — nur aus einer bewussten Nutzeraktion heraus. */
export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (!isNotificationSupported()) return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  try {
    const next = await Notification.requestPermission();
    emitNotificationsChanged();
    return next;
  } catch {
    return Notification.permission;
  }
}

/** Notification-Präferenz (zusätzlich zur Browser-Berechtigung). */
export function notificationsEnabled(): boolean {
  if (getNotificationPermission() !== 'granted') return false;
  try {
    return storage()?.getItem(NOTIFY_ENABLED_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setNotificationsEnabled(enabled: boolean): void {
  try {
    storage()?.setItem(NOTIFY_ENABLED_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignorieren — Präferenz bleibt für die Sitzung ohne Persistenz.
  }
  emitNotificationsChanged();
}

/** Nachrichtentext in Benachrichtigungen? Default: aus. */
export function notificationsContentEnabled(): boolean {
  try {
    return storage()?.getItem(NOTIFY_CONTENT_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setNotificationsContentEnabled(enabled: boolean): void {
  try {
    storage()?.setItem(NOTIFY_CONTENT_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignorieren.
  }
  emitNotificationsChanged();
}

export interface MessageNotificationInput {
  conversationId: string;
  conversationTitle: string;
  kind: MessageKind;
  fromSelf: boolean;
  isActiveConversation: boolean;
  /** `document.visibilityState === 'visible'` */
  visible: boolean;
  contentEnabled: boolean;
  /** Optionaler Klartext-Preview; nur bei aktivierter Inhalts-Option. */
  preview?: string | undefined;
  now?: number | undefined;
  /** Sprache der System-Benachrichtigung (Default: Deutsch). */
  locale?: Language | undefined;
}

export type MessageNotificationDecision =
  | { notify: false; reason: 'own' | 'non-content' | 'visible' | 'active' }
  | { notify: true; title: string; body: string; tag: string };

/**
 * Reine Entscheidung (testbar, ohne Browser-APIs):
 * kein eigener Inhalt, keine Reaktionen/Control, nur wenn Tab verborgen und
 * die Konversation nicht aktiv ist.
 */
export function decideMessageNotification(
  input: MessageNotificationInput,
): MessageNotificationDecision {
  if (input.fromSelf) return { notify: false, reason: 'own' };
  if (input.kind !== 'text' && input.kind !== 'file')
    return { notify: false, reason: 'non-content' };
  if (input.visible) return { notify: false, reason: 'visible' };
  if (input.isActiveConversation) return { notify: false, reason: 'active' };

  const title = translate(input.locale ?? 'de', 'notifications.message.title', {
    title: input.conversationTitle,
  });
  const preview = input.preview?.trim() ?? '';
  const body = input.contentEnabled ? preview : '';
  return { notify: true, title, body, tag: `nexus-msg-${input.conversationId}` };
}

const lastNotifiedAt = new Map<string, number>();

/** Throttle: max. 1 Notification pro Konversation / Fenster. */
export function canNotifyConversation(
  conversationId: string,
  now: number,
  windowMs: number = NOTIFY_THROTTLE_MS,
): boolean {
  const last = lastNotifiedAt.get(conversationId);
  if (last !== undefined && now - last < windowMs) return false;
  lastNotifiedAt.set(conversationId, now);
  return true;
}

/** Nur für Tests/Logout: Throttle-Zustand zurücksetzen. */
export function resetNotificationThrottle(): void {
  lastNotifiedAt.clear();
}

interface MaybeNotifyOptions {
  onClick?: (() => void) | undefined;
  /** Aktionen für die System-Benachrichtigung (Open/Mute bzw. Accept/Decline). */
  actions?: readonly NotificationActionSpec[] | undefined;
  /** Datenblock, den der Service Worker an den Client weiterreicht. */
  data?: Record<string, unknown> | undefined;
  /** Sprache für die Aktionen (Default Deutsch). */
  locale?: Language | undefined;
}

/** Erweiterte Options (DOM-Typen kennen `actions` noch nicht überall). */
type NotificationOptionsWithActions = NotificationOptions & {
  actions?: NotificationActionSpec[];
};

/** Nur für Tests: merkt sich den zuletzt erzeugten Notification-Optionsblock. */
export const __notificationTestState = {
  lastOptions: null as NotificationOptionsWithActions | null,
  serviceWorkerUsed: false,
};

/** Browser/Service Worker unterstützen Aktions-Buttons? */
export function supportsNotificationActions(): boolean {
  if (typeof globalThis === 'undefined') return false;
  const maybe = (globalThis as { Notification?: { maxActions?: unknown } }).Notification;
  return maybe !== undefined && typeof maybe.maxActions === 'number' && maybe.maxActions > 0;
}

/**
 * Zwischengespeicherte Registrierung: `navigator.serviceWorker.ready` wird
 * einmalig angefragt, damit der synchrone Notify-Pfad die Aktionen an den
 * Service Worker geben kann (dort läuft `notificationclick`).
 */
let cachedRegistration: ServiceWorkerRegistration | null = null;
let registrationRequested = false;

function registrationCache(): ServiceWorkerRegistration | null {
  if (cachedRegistration !== null) return cachedRegistration;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  if (!registrationRequested) {
    registrationRequested = true;
    try {
      void navigator.serviceWorker.ready
        .then((registration) => {
          cachedRegistration = registration;
        })
        .catch(() => undefined);
    } catch {
      // Kein Worker: Fallback auf `new Notification`.
    }
  }
  return cachedRegistration;
}

/** Nur für Tests: Registrierung direkt setzen (oder mit `null` leeren). */
export function __setServiceWorkerRegistration(
  registration: ServiceWorkerRegistration | null,
): void {
  cachedRegistration = registration;
  registrationRequested = true;
}

/**
 * Zeigt die Benachrichtigung über den Service Worker, damit dessen
 * `notificationclick`-Handler `action` (open/mute/accept/decline) bekommt.
 * Gibt `false` zurück, wenn kein aktiver Worker bekannt ist (Fallback).
 */
export function showViaServiceWorker(
  title: string,
  options: NotificationOptionsWithActions,
): boolean {
  const registration = registrationCache();
  if (registration === null || typeof registration.showNotification !== 'function') {
    return false;
  }
  try {
    __notificationTestState.lastOptions = options;
    void registration.showNotification(title, options);
    __notificationTestState.serviceWorkerUsed = true;
    return true;
  } catch {
    return false;
  }
}

function showNotification(
  title: string,
  body: string,
  tag: string,
  options: MaybeNotifyOptions,
  notificationData: Record<string, unknown> = {},
): Notification | null {
  if (!isNotificationSupported() || Notification.permission !== 'granted') return null;
  try {
    const notification = new Notification(title, {
      tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { ...notificationData, ...(options.data ?? {}) },
      ...(body !== '' ? { body } : {}),
    });
    notification.onclick = () => {
      try {
        window.focus();
        options.onClick?.();
      } finally {
        notification.close();
      }
    };
    return notification;
  } catch {
    return null;
  }
}

/**
 * Komplette Message-Notification inkl. Präferenzen/Throttle. Gibt `true`
 * zurück, wenn tatsächlich eine Notification erzeugt wurde.
 */
export function maybeNotifyMessage(
  input: MessageNotificationInput,
  options: MaybeNotifyOptions = {},
): boolean {
  const preferences = currentPreferences();
  // Ruhezeiten und stummgeschaltete Chats unterdrücken auch den Ton.
  if (isQuietHoursActive(preferences)) return false;
  if (isConversationMuted(input.conversationId, preferences)) return false;

  const decision = decideMessageNotification(input);
  if (!decision.notify) return false;
  if (!notificationsEnabled()) return false;
  const now = input.now ?? Date.now();
  if (!canNotifyConversation(input.conversationId, now)) return false;
  const language = input.locale ?? 'de';
  const actions = options.actions ?? messageNotificationActions(language);

  // Service-Worker-Pfad: `actions` + `notificationclick` vom SW (moderne Browser).
  if (actions.length > 0 && supportsNotificationActions()) {
    const handled = showViaServiceWorker(decision.title, {
      tag: decision.tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      ...(decision.body !== '' ? { body: decision.body } : {}),
      actions: [...actions],
      data: { type: 'message', conversationId: input.conversationId },
    });
    if (handled) {
      if (preferences.notifications.sound) playNotificationSound();
      return true;
    }
  }

  const delivered = showNotification(decision.title, decision.body, decision.tag, options) !== null;
  if (delivered && preferences.notifications.sound) playNotificationSound();
  return delivered;
}

/** Eingehender Anruf (Tab im Hintergrund). Klick fokussiert das Fenster. */
export function showIncomingCallNotification(
  conversationTitle: string,
  options: MaybeNotifyOptions = {},
  language: Language = 'de',
  conversationId?: string | undefined,
  callId?: string | undefined,
): Notification | null {
  const preferences = currentPreferences();
  if (isQuietHoursActive(preferences)) return null;
  if (conversationId !== undefined && isConversationMuted(conversationId, preferences)) {
    return null;
  }
  if (!notificationsEnabled()) return null;
  const data: Record<string, unknown> = {
    type: 'call',
    ...(conversationId !== undefined ? { conversationId } : {}),
    ...(callId !== undefined ? { callId } : {}),
  };
  const actions = options.actions ?? callNotificationActions(language);
  const title = translate(language, 'notifications.call.title', { title: conversationTitle });

  // Service-Worker-Pfad: accept/decline landen als `notification-action` im Client.
  if (actions.length > 0 && supportsNotificationActions()) {
    const handled = showViaServiceWorker(title, {
      tag: 'nexus-call',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      actions: [...actions],
      data: { ...data, ...options.data },
    });
    if (handled) {
      if (preferences.notifications.sound) playNotificationSound();
      return null;
    }
  }

  const notification = showNotification(title, '', 'nexus-call', options, data);
  if (notification !== null && preferences.notifications.sound) playNotificationSound();
  return notification;
}

/** Expliziter Test aus den Einstellungen — ignoriert Ruhezeiten/Stummschaltung. */
export function showTestNotification(language: Language = 'de'): Notification | null {
  if (!isNotificationSupported() || Notification.permission !== 'granted') return null;
  return showNotification(
    translate(language, 'notifications.test.title', {
      brand: translate(language, 'brand.name'),
    }),
    translate(language, 'notifications.test.body'),
    'nexus-test',
    {},
  );
}
