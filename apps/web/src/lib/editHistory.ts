/**
 * Lokale Bearbeitungshistorie eigener Nachrichten.
 *
 * Der Server speichert nur den aktuellen Stand (`editedAt`), keine früheren
 * Fassungen. Diese Datei ergänzt das **bewusst nur lokal**:
 *  - Es werden ausschließlich Klartexte **eigener** Nachrichten gespeichert.
 *  - Gespeichert wird in localStorage (`nexus.editHistory.<conversationId>`),
 *    nicht in IndexedDB: die Mengen sind klein (letzte Fassungen), und so
 *    bleibt die E2EE-Grenze sichtbar — wer das Gerät liest, sieht diese
 *    Klartexte; deshalb ist die UI-Kennzeichnung „nur lokal verfügbar" klar.
 *  - Maximal `MAX_VERSIONS` Fassungen pro Nachricht, maximal `MAX_MESSAGES`
 *    Nachrichten pro Chat (LRU), damit der Speicher nicht unbegrenzt wächst.
 *
 * Wichtig: Ein Edit-Event kann mehrfach eintreffen (eigene Sync-Kopie +
 * Server-Antwort). Der Schreibpfad ist deshalb idempotent über
 * `(messageId, body)`.
 */

import { useSyncExternalStore } from 'react';

export const EDIT_HISTORY_KEY_PREFIX = 'nexus.editHistory.';
export const EDIT_HISTORY_VERSION = 1;
/** Fassungen pro Nachricht (inkl. der aktuellen). */
export const MAX_VERSIONS = 20;
/** Nachrichten pro Chat, für die Historie gehalten wird. */
export const MAX_MESSAGES = 300;

export interface MessageRevision {
  /** Klartext der Fassung. */
  body: string;
  /** Zeitpunkt, zu dem diese Fassung **ersetzt** wurde (ISO). */
  replacedAt: string;
}

export interface EditHistoryEntry {
  messageId: string;
  versions: MessageRevision[];
  updatedAt: string;
}

export interface EditHistoryState {
  entries: Record<string, EditHistoryEntry>;
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function storageKey(conversationId: string): string {
  return `${EDIT_HISTORY_KEY_PREFIX}${conversationId}`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function sanitizeEntry(value: unknown): EditHistoryEntry | null {
  const record = asRecord(value);
  const messageId = typeof record.messageId === 'string' ? record.messageId : '';
  if (messageId === '') return null;
  if (!Array.isArray(record.versions)) return null;
  const versions: MessageRevision[] = [];
  for (const item of record.versions) {
    const entry = asRecord(item);
    if (typeof entry.body !== 'string') continue;
    const replacedAt =
      typeof entry.replacedAt === 'string' && Number.isFinite(Date.parse(entry.replacedAt))
        ? entry.replacedAt
        : new Date(0).toISOString();
    versions.push({ body: entry.body, replacedAt });
  }
  if (versions.length === 0) return null;
  const updatedAt =
    typeof record.updatedAt === 'string' && Number.isFinite(Date.parse(record.updatedAt))
      ? record.updatedAt
      : (versions[versions.length - 1]?.replacedAt ?? new Date(0).toISOString());
  return { messageId, versions: versions.slice(-MAX_VERSIONS), updatedAt };
}

export function readEditHistory(conversationId: string): Record<string, EditHistoryEntry> {
  try {
    const store = storage();
    if (store === null) return {};
    const raw = store.getItem(storageKey(conversationId));
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    const root = asRecord(parsed);
    if (root.version !== EDIT_HISTORY_VERSION) return {};
    const entriesRaw = asRecord(root.entries);
    const entries: Record<string, EditHistoryEntry> = {};
    for (const [messageId, value] of Object.entries(entriesRaw)) {
      const entry = sanitizeEntry({ ...asRecord(value), messageId });
      if (entry !== null) entries[messageId] = entry;
    }
    return entries;
  } catch {
    return {};
  }
}

const snapshots = new Map<string, Record<string, EditHistoryEntry>>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function getSnapshot(conversationId: string): Record<string, EditHistoryEntry> {
  let snapshot = snapshots.get(conversationId);
  if (snapshot === undefined) {
    snapshot = readEditHistory(conversationId);
    snapshots.set(conversationId, snapshot);
  }
  return snapshot;
}

function writeHistory(
  conversationId: string,
  entries: Record<string, EditHistoryEntry>,
): Record<string, EditHistoryEntry> {
  // LRU über `updatedAt`: nur die jüngsten MAX_MESSAGES Nachrichten behalten.
  const kept = Object.values(entries)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, MAX_MESSAGES);
  const next: Record<string, EditHistoryEntry> = {};
  for (const entry of kept) next[entry.messageId] = entry;

  snapshots.set(conversationId, next);
  try {
    const store = storage();
    if (store !== null) {
      if (kept.length === 0) store.removeItem(storageKey(conversationId));
      else
        store.setItem(
          storageKey(conversationId),
          JSON.stringify({ version: EDIT_HISTORY_VERSION, entries: next }),
        );
    }
  } catch {
    // Speicher voll/blockiert: Historie gilt dann nur für die Sitzung.
  }
  notify();
  return next;
}

/**
 * Fassung vormerken. `previousBody` ist der Text **vor** dem Edit, `newBody`
 * der Text danach. Die aktuelle Fassung steht immer am Ende der Liste.
 *
 * No-op, wenn sich der Text nicht ändert (kein sinnloser History-Eintrag).
 */
export function recordRevision(input: {
  conversationId: string;
  messageId: string;
  previousBody: string | undefined;
  newBody: string;
  at?: Date;
}): Record<string, EditHistoryEntry> {
  // Ohne Konversation gibt es keinen Ablageort; niemals einen Waisen-Key anlegen.
  if (input.conversationId.trim() === '' || input.messageId.trim() === '') return {};
  const at = input.at ?? new Date();
  const current = getSnapshot(input.conversationId);
  const existing = current[input.messageId];
  const versions = existing?.versions.map((version) => ({ ...version })) ?? [];

  const latest = versions[versions.length - 1]?.body;
  const before = input.previousBody ?? latest ?? '';
  if (before === input.newBody) return current;

  // Vorherige Fassung archivieren (nur wenn sie nicht schon die letzte ist).
  if (before !== '' && latest !== before) {
    versions.push({ body: before, replacedAt: at.toISOString() });
  }
  // Aktuellen Stand als letzte Fassung führen (dedupliziert).
  if (versions[versions.length - 1]?.body !== input.newBody) {
    versions.push({ body: input.newBody, replacedAt: at.toISOString() });
  }

  return writeHistory(input.conversationId, {
    ...current,
    [input.messageId]: {
      messageId: input.messageId,
      versions: versions.slice(-MAX_VERSIONS),
      updatedAt: at.toISOString(),
    },
  });
}

/** Historie einer Nachricht (ältere zuerst, aktuelle zuletzt) oder `[]`. */
export function revisionsFor(
  conversationId: string,
  messageId: string,
  entries: Record<string, EditHistoryEntry> = getSnapshot(conversationId),
): MessageRevision[] {
  return entries[messageId]?.versions ?? [];
}

/** Hat diese Nachricht lokal mehr als die aktuelle Fassung? */
export function hasLocalHistory(
  conversationId: string,
  messageId: string,
  entries: Record<string, EditHistoryEntry> = getSnapshot(conversationId),
): boolean {
  return revisionsFor(conversationId, messageId, entries).length > 1;
}

/** Alle Historien eines Chats löschen (Einstellungen → Daten). Liefert Anzahl. */
export function clearEditHistory(conversationId: string): number {
  const count = Object.keys(getSnapshot(conversationId)).length;
  writeHistory(conversationId, {});
  return count;
}

/** Alle lokalen Edit-Historien löschen (Storage-Keys mit Präfix). */
export function clearAllEditHistory(): number {
  try {
    const store = storage();
    if (store === null) return 0;
    const keys: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key !== null && key.startsWith(EDIT_HISTORY_KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
    snapshots.clear();
    notify();
    return keys.length;
  } catch {
    return 0;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** React-Hook: Historie eines Chats, reagiert sofort auf Änderungen. */
export function useEditHistory(conversationId: string | null): Record<string, EditHistoryEntry> {
  const empty: Record<string, EditHistoryEntry> = {};
  return useSyncExternalStore(
    subscribe,
    () => (conversationId === null ? empty : getSnapshot(conversationId)),
    () => (conversationId === null ? empty : getSnapshot(conversationId)),
  );
}

/** Nur für Tests/Logout: In-Memory-Stand verwerfen. */
export function resetEditHistoryCache(): void {
  snapshots.clear();
  notify();
}
