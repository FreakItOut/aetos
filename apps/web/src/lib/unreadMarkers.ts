/**
 * Dauerhafter „ab hier neu"-Marker pro Chat (lokal).
 *
 * Unterschied zum flüchtigen Lesestand-Separator in `MessageList`:
 *  - Der Lesestand wird beim Öffnen sofort weitergeschoben; der Trenner gilt
 *    nur für diese Sitzung.
 *  - Dieser Marker wird **beim Öffnen gesetzt** und **beim Verlassen
 *    beibehalten**: die Liste kann so dauerhaft „neu seit" anzeigen, und im
 *    Chat lässt sich der Einstiegspunkt erneut finden.
 *
 * Gespeichert wird die **Server-`seq`** (monoton, chatweit), nicht die
 * Message-ID: Nachrichten derselben Konversation sind damit vergleichbar,
 * auch wenn ältere IDs nachgeladen werden. Ohne Server-`seq` (optimistische
 * lokale Nachrichten) gibt es keinen Marker.
 *
 * Speicher: `nexus.unreadMarker` (ein Objekt statt Key-pro-Chat — begrenzt
 * auf `MAX_MESSAGES` Einträge, damit die Liste nicht unbegrenzt wächst).
 */
import { useSyncExternalStore } from 'react';

export const UNREAD_MARKER_STORAGE_KEY = 'nexus.unreadMarker';
export const UNREAD_MARKER_VERSION = 1;
/** Obergrenze gespeicherter Chats (jüngste zuerst). */
export const MAX_MARKER_ENTRIES = 500;

export interface UnreadMarker {
  conversationId: string;
  /** Höchste `seq`, die beim Setzen bereits sichtbar/gelesen war. */
  seq: number;
  /** Wann der Marker gesetzt wurde (ISO) — für „neu seit …". */
  markedAt: string;
}

export type UnreadMarkers = Record<string, UnreadMarker>;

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

function sanitize(input: unknown): UnreadMarkers {
  const root = asRecord(input);
  const raw = asRecord(root.markers);
  const markers: UnreadMarkers = {};
  for (const [conversationId, value] of Object.entries(raw)) {
    if (conversationId === '') continue;
    const record = asRecord(value);
    const seq = typeof record.seq === 'number' && Number.isFinite(record.seq) ? record.seq : null;
    if (seq === null || seq < 0) continue;
    const markedAt =
      typeof record.markedAt === 'string' && Number.isFinite(Date.parse(record.markedAt))
        ? record.markedAt
        : new Date(0).toISOString();
    markers[conversationId] = {
      conversationId,
      seq: Math.floor(seq),
      markedAt,
    };
  }
  return markers;
}

export function readUnreadMarkers(): UnreadMarkers {
  try {
    const store = storage();
    if (store === null) return {};
    const raw = store.getItem(UNREAD_MARKER_STORAGE_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    const root = asRecord(parsed);
    if (root.version !== UNREAD_MARKER_VERSION) return {};
    return sanitize({ markers: root.markers });
  } catch {
    return {};
  }
}

let snapshot: UnreadMarkers | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function write(next: UnreadMarkers): UnreadMarkers {
  // Auf die jüngsten Einträge begrenzen.
  const kept = Object.values(next)
    .sort((a, b) => Date.parse(b.markedAt) - Date.parse(a.markedAt))
    .slice(0, MAX_MARKER_ENTRIES);
  const safe: UnreadMarkers = {};
  for (const marker of kept) safe[marker.conversationId] = marker;

  snapshot = safe;
  try {
    storage()?.setItem(
      UNREAD_MARKER_STORAGE_KEY,
      JSON.stringify({ version: UNREAD_MARKER_VERSION, markers: safe }),
    );
  } catch {
    // Privater Modus: Marker gilt nur für die Sitzung.
  }
  notify();
  return safe;
}

function getSnapshot(): UnreadMarkers {
  snapshot ??= readUnreadMarkers();
  return snapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Setzt den Marker. `seq` ist die höchste **bereits gelesene** Sequenz beim
 * Öffnen; die „neu seit"-Anzeige zählt Nachrichten mit `seq > marker.seq`.
 *
 * Der Marker wird beim Verlassen **nicht** entfernt. Nur ein erneutes Öffnen
 * verschiebt ihn weiter nach vorne (nie rückwärts) — sonst würde ein später
 * gesetzter, kleinerer Wert die Anzeige zurücksetzen.
 */
export function setUnreadMarker(
  conversationId: string,
  seq: number,
  now: Date = new Date(),
): UnreadMarkers {
  const current = getSnapshot();
  const existing = current[conversationId];
  const safeSeq = Math.max(0, Math.floor(Number.isFinite(seq) ? seq : 0));
  if (existing !== undefined && existing.seq >= safeSeq) return current;
  return write({
    ...current,
    [conversationId]: { conversationId, seq: safeSeq, markedAt: now.toISOString() },
  });
}

/** Marker eines Chats (oder `undefined`). */
export function unreadMarkerFor(
  conversationId: string,
  markers: UnreadMarkers = getSnapshot(),
): UnreadMarker | undefined {
  return markers[conversationId];
}

/**
 * Wie viele Nachrichten liegen nach dem Marker? `seqs` sind die sichtbaren
 * Server-Sequenzen; gezählt wird strikt größer als der Marker.
 */
export function newSinceCount(
  conversationId: string,
  seqs: readonly number[],
  markers: UnreadMarkers = getSnapshot(),
): number {
  const marker = markers[conversationId];
  if (marker === undefined) return 0;
  return seqs.filter((seq) => seq > marker.seq).length;
}

/**
 * Höchste `seq` des Verlaufs, die zum Zeitpunkt des Öffnens „gelesen" ist.
 *
 * Bewusst die **letzte** Nachricht beim Öffnen: der Marker bedeutet „ab hier
 * begann diese Sitzung", nicht „ab hier ungelesen". Alles, was während der
 * Sitzung eintrifft, liegt danach.
 */
export function baselineSeqFor(messages: readonly { seq: number; local?: boolean | undefined }[]): number | null {
  let max: number | null = null;
  for (const message of messages) {
    if (message.local === true) continue;
    if (max === null || message.seq > max) max = message.seq;
  }
  return max;
}

/** Marker eines Chats entfernen (nur für „Marker löschen" in der UI/Tests). */
export function clearUnreadMarker(conversationId: string): UnreadMarkers {
  const current = getSnapshot();
  if (!(conversationId in current)) return current;
  const next = { ...current };
  delete next[conversationId];
  return write(next);
}

/** Alle Marker löschen (Einstellungen → Daten). Liefert die Anzahl. */
export function clearAllUnreadMarkers(): number {
  const count = Object.keys(getSnapshot()).length;
  write({});
  try {
    storage()?.removeItem(UNREAD_MARKER_STORAGE_KEY);
  } catch {
    // ignorieren
  }
  return count;
}

/** React-Hook: alle Marker, reagiert sofort auf Änderungen. */
export function useUnreadMarkers(): UnreadMarkers {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Nur für Tests/Logout: In-Memory-Stand verwerfen. */
export function resetUnreadMarkerCache(): void {
  snapshot = null;
  notify();
}
