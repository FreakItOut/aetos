/**
 * Zentrale, versionierte Funktions-Einstellungen (localStorage).
 *
 * Bewusst getrennt von `appearance.ts`: Darstellung wird schon vor dem ersten
 * Render gelesen, Funktions-Preferences erst in der UI. Beide sind lokal und
 * sofort wirksam. Es gibt keine Server-Synchronisation.
 */

import { useSyncExternalStore } from 'react';

export const PREFERENCES_STORAGE_KEY = 'nexus.preferences';
export const PREFERENCES_VERSION = 4;

/** Inaktivitäts-Fenster für den E2EE-Auto-Lock; `0` = nie. */
export type AutoLockMinutes = 0 | 5 | 15 | 30 | 60;

export const AUTO_LOCK_MINUTE_OPTIONS: readonly AutoLockMinutes[] = [0, 5, 15, 30, 60];

export const DEFAULT_AUTO_LOCK_MINUTES: AutoLockMinutes = 15;

export interface NotificationPreferences {
  /** Kurzer WebAudio-Ton zusätzlich zur System-Notification. */
  sound: boolean;
  quietHoursEnabled: boolean;
  /** HH:MM, lokale Zeit. */
  quietFrom: string;
  quietTo: string;
  /** Ungelesen-Zähler in Tab-/Fenstertitel und Favicon anzeigen. */
  unreadBadge: boolean;
  /** Hinweis/System-Benachrichtigung, wenn sich ein weiteres Gerät anmeldet. */
  newDevice: boolean;
}

export interface ChatPreferences {
  readReceipts: boolean;
  typingSend: boolean;
  typingShow: boolean;
  autoLoadImages: boolean;
  enterToSend: boolean;
}

export interface PrivacyPreferences {
  /** Minuten ohne Aktivität bis zum E2EE-Lock; `0` = nie. */
  autoLockMinutes: AutoLockMinutes;
  /** Zusätzlich nach kurzer Gnadenfrist sperren, wenn der Tab verborgen wird. */
  lockOnHide: boolean;
}

export interface CallPreferences {
  micDeviceId: string | null;
  speakerDeviceId: string | null;
  startMuted: boolean;
  /** Wird beim nächsten Call-Connect an die Media-Schicht übergeben. */
  noiseSuppression: boolean;
  ringtoneMuted: boolean;
  /** 0–100. */
  ringtoneVolume: number;
}

export interface ConversationMute {
  conversationId: string;
  /** Epoch ms; `null` = unbegrenzt. */
  until: number | null;
}

export interface Preferences {
  notifications: NotificationPreferences;
  chat: ChatPreferences;
  calls: CallPreferences;
  privacy: PrivacyPreferences;
  /** Pro Chat stumm; abgelaufene Einträge werden bei der Prüfung ignoriert. */
  mutedConversations: ConversationMute[];
}

export const DEFAULT_PREFERENCES: Preferences = {
  notifications: {
    sound: true,
    quietHoursEnabled: false,
    quietFrom: '22:00',
    quietTo: '07:00',
    unreadBadge: true,
    newDevice: true,
  },
  chat: {
    readReceipts: true,
    typingSend: true,
    typingShow: true,
    autoLoadImages: true,
    enterToSend: true,
  },
  calls: {
    micDeviceId: null,
    speakerDeviceId: null,
    startMuted: false,
    noiseSuppression: true,
    ringtoneMuted: false,
    ringtoneVolume: 100,
  },
  privacy: {
    autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES,
    lockOnHide: false,
  },
  mutedConversations: [],
};

type Listener = () => void;

const listeners = new Set<Listener>();
let snapshot: Preferences | null = null;

function cloneDefaults(): Preferences {
  return {
    notifications: { ...DEFAULT_PREFERENCES.notifications },
    chat: { ...DEFAULT_PREFERENCES.chat },
    calls: { ...DEFAULT_PREFERENCES.calls },
    privacy: { ...DEFAULT_PREFERENCES.privacy },
    mutedConversations: DEFAULT_PREFERENCES.mutedConversations.map((entry) => ({
      ...entry,
    })),
  };
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function timeString(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) return fallback;
  const [hours, minutes] = value.split(':').map(Number);
  if (hours === undefined || minutes === undefined) return fallback;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return fallback;
  return value;
}

function deviceId(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function autoLockMinutes(
  value: unknown,
  fallback: AutoLockMinutes,
): AutoLockMinutes {
  return AUTO_LOCK_MINUTE_OPTIONS.includes(value as AutoLockMinutes)
    ? (value as AutoLockMinutes)
    : fallback;
}

function clampVolume(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function sanitizeMutedConversations(value: unknown): ConversationMute[] {
  if (!Array.isArray(value)) return [];
  const byId = new Map<string, ConversationMute>();
  for (const item of value) {
    // v1: reine String-IDs → unbegrenzt stumm (Migration).
    if (typeof item === 'string' && item !== '') {
      byId.set(item, { conversationId: item, until: null });
      continue;
    }
    const record = asRecord(item);
    const conversationId = deviceId(record.conversationId);
    if (conversationId === null) continue;
    const until =
      record.until === null
        ? null
        : typeof record.until === 'number' && Number.isFinite(record.until)
          ? record.until
          : null;
    byId.set(conversationId, { conversationId, until });
  }
  return [...byId.values()];
}

function sanitize(input: unknown): Preferences {
  const root = asRecord(input);
  const notifications = asRecord(root.notifications);
  const chat = asRecord(root.chat);
  const calls = asRecord(root.calls);
  const privacy = asRecord(root.privacy);
  const muted = sanitizeMutedConversations(root.mutedConversations);

  return {
    notifications: {
      sound: bool(notifications.sound, DEFAULT_PREFERENCES.notifications.sound),
      quietHoursEnabled: bool(
        notifications.quietHoursEnabled,
        DEFAULT_PREFERENCES.notifications.quietHoursEnabled,
      ),
      quietFrom: timeString(
        notifications.quietFrom,
        DEFAULT_PREFERENCES.notifications.quietFrom,
      ),
      quietTo: timeString(notifications.quietTo, DEFAULT_PREFERENCES.notifications.quietTo),
      unreadBadge: bool(
        notifications.unreadBadge,
        DEFAULT_PREFERENCES.notifications.unreadBadge,
      ),
      newDevice: bool(notifications.newDevice, DEFAULT_PREFERENCES.notifications.newDevice),
    },
    chat: {
      readReceipts: bool(chat.readReceipts, DEFAULT_PREFERENCES.chat.readReceipts),
      typingSend: bool(chat.typingSend, DEFAULT_PREFERENCES.chat.typingSend),
      typingShow: bool(chat.typingShow, DEFAULT_PREFERENCES.chat.typingShow),
      autoLoadImages: bool(chat.autoLoadImages, DEFAULT_PREFERENCES.chat.autoLoadImages),
      enterToSend: bool(chat.enterToSend, DEFAULT_PREFERENCES.chat.enterToSend),
    },
    calls: {
      micDeviceId: deviceId(calls.micDeviceId),
      speakerDeviceId: deviceId(calls.speakerDeviceId),
      startMuted: bool(calls.startMuted, DEFAULT_PREFERENCES.calls.startMuted),
      noiseSuppression: bool(
        calls.noiseSuppression,
        DEFAULT_PREFERENCES.calls.noiseSuppression,
      ),
      ringtoneMuted: bool(calls.ringtoneMuted, DEFAULT_PREFERENCES.calls.ringtoneMuted),
      ringtoneVolume: clampVolume(
        calls.ringtoneVolume,
        DEFAULT_PREFERENCES.calls.ringtoneVolume,
      ),
    },
    privacy: {
      autoLockMinutes: autoLockMinutes(
        privacy.autoLockMinutes,
        DEFAULT_PREFERENCES.privacy.autoLockMinutes,
      ),
      lockOnHide: bool(privacy.lockOnHide, DEFAULT_PREFERENCES.privacy.lockOnHide),
    },
    mutedConversations: muted,
  };
}

/** Bei defektem JSON/alter Version: Defaults (keine stillen Teil-Migrationen). */
export function readPreferences(): Preferences {
  try {
    const store = storage();
    if (store === null) return cloneDefaults();
    const raw = store.getItem(PREFERENCES_STORAGE_KEY);
    if (raw === null) return cloneDefaults();
    const parsed: unknown = JSON.parse(raw);
    const record = asRecord(parsed);
    // v1 hatte `mutedConversations: string[]`; sanitize migriert auf Dauer-Objekte.
    // v2 (vor Auto-Lock) hat kein `privacy`; sanitize setzt Defaults (15 min, aus).
    // v3 (vor Geräte-Hinweisen) hat kein `notifications.newDevice` (Default an).
    if (
      record.version !== 1 &&
      record.version !== 2 &&
      record.version !== 3 &&
      record.version !== PREFERENCES_VERSION
    ) {
      return cloneDefaults();
    }
    return sanitize(record.data);
  } catch {
    return cloneDefaults();
  }
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function writePreferences(next: Preferences): Preferences {
  const safe = sanitize(next);
  snapshot = safe;
  try {
    storage()?.setItem(
      PREFERENCES_STORAGE_KEY,
      JSON.stringify({ version: PREFERENCES_VERSION, data: safe }),
    );
  } catch {
    // Privater Modus: Einstellungen gelten für die Sitzung, ohne Persistenz.
  }
  notify();
  return safe;
}

/** Shallow-Patch; verschachtelte Objekte vollständig übergeben. */
export function updatePreferences(patch: Partial<Preferences>): Preferences {
  const current = getSnapshot();
  return writePreferences({
    notifications: { ...current.notifications, ...patch.notifications },
    chat: { ...current.chat, ...patch.chat },
    calls: { ...current.calls, ...patch.calls },
    privacy: { ...current.privacy, ...patch.privacy },
    mutedConversations: patch.mutedConversations ?? current.mutedConversations,
  });
}

/** Aktueller In-Memory-Stand (auch ohne Storage, z. B. privater Modus). */
export function currentPreferences(): Preferences {
  return getSnapshot();
}

export function resetPreferences(): Preferences {
  return writePreferences(cloneDefaults());
}

function getSnapshot(): Preferences {
  snapshot ??= readPreferences();
  return snapshot;
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** React-Hook: liest zentral und reagiert sofort auf Änderungen. */
export function usePreferences(): Preferences {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Reine Ruhezeiten-Prüfung (auch über Mitternacht). */
export function isQuietHoursActive(
  preferences: Preferences,
  date: Date = new Date(),
): boolean {
  const settings = preferences.notifications;
  if (!settings.quietHoursEnabled) return false;
  const parse = (value: string): number | null => {
    const [hours, minutes] = value.split(':').map(Number);
    if (hours === undefined || minutes === undefined) return null;
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return hours * 60 + minutes;
  };
  const from = parse(settings.quietFrom);
  const to = parse(settings.quietTo);
  if (from === null || to === null) return false;
  if (from === to) return true;
  const now = date.getHours() * 60 + date.getMinutes();
  return from < to ? now >= from && now < to : now >= from || now < to;
}

/** `undefined` = nicht stumm; `null` = unbegrenzt; Zahl = Ablauf-Epoch. */
export function conversationMuteUntil(
  conversationId: string,
  preferences: Preferences = getSnapshot(),
  now: number = Date.now(),
): number | null | undefined {
  const entry = preferences.mutedConversations.find(
    (item) => item.conversationId === conversationId,
  );
  if (entry === undefined) return undefined;
  if (entry.until === null) return null;
  return entry.until > now ? entry.until : undefined;
}

export function isConversationMuted(
  conversationId: string,
  preferences: Preferences = getSnapshot(),
  now: number = Date.now(),
): boolean {
  const until = conversationMuteUntil(conversationId, preferences, now);
  return until === null || typeof until === 'number';
}

/** `durationMs`: Zahl = relativ, `null` = immer, `'off'` = Stummschaltung aus. */
export function setConversationMuteFor(
  conversationId: string,
  durationMs: number | null | 'off',
  now: number = Date.now(),
): Preferences {
  const current = getSnapshot();
  const next = current.mutedConversations.filter(
    (entry) => entry.conversationId !== conversationId,
  );
  if (durationMs !== 'off') {
    next.push({
      conversationId,
      until: durationMs === null ? null : now + durationMs,
    });
  }
  return updatePreferences({ mutedConversations: next });
}

export function setConversationMuted(conversationId: string, muted: boolean): Preferences {
  return setConversationMuteFor(conversationId, muted ? null : 'off');
}

export function toggleConversationMuted(conversationId: string): Preferences {
  return setConversationMuted(conversationId, !isConversationMuted(conversationId));
}

/** Nur für Tests/Logout, falls ein frischer Start erzwungen werden soll. */
export function resetPreferencesCache(): void {
  snapshot = null;
  notify();
}
