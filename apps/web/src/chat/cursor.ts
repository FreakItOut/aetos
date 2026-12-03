import type { ChatMessage, MessagesResponse } from '@nexus/protocol';

/**
 * Cursor-Pagination („Älter laden"). Cursor = niedrigste geladene `seq`;
 * `before=<seq>` holt die nächstältere Seite. `hasMore` kommt vom Server.
 */

export type ListMessagesFn = (input: {
  conversationId: string;
  after?: number;
  before?: number;
  limit?: number;
}) => Promise<MessagesResponse>;

export interface OlderPage {
  /** Cursor, mit dem gefragt wurde (null = nichts zu laden). */
  before: number | null;
  hasMore: boolean;
  messages: ChatMessage[];
}

/** Nächstältere Seite holen; `currentOldestSeq === null` → keine Anfrage. */
export async function fetchOlderPage(
  listMessages: ListMessagesFn,
  conversationId: string,
  currentOldestSeq: number | null,
  limit = 50,
): Promise<OlderPage> {
  if (currentOldestSeq === null) {
    return { before: null, hasMore: false, messages: [] };
  }
  const before = currentOldestSeq;
  const page = await listMessages({ conversationId, before, limit });
  return { before, hasMore: page.hasMore, messages: page.messages };
}

// ── Catch-up nach WS-Reconnect (PROTOCOL §11: `after=<seq>`) ──────────────

/**
 * Zustand für den Catch-up pro Verbindung. `wasOpen`: war der Socket zuletzt
 * offen? `done`: wurde seit dem letzten `open` schon nachgeladen?
 */
export interface CatchUpTracker {
  wasOpen: boolean;
  done: boolean;
}

export const INITIAL_CATCH_UP_TRACKER: CatchUpTracker = { wasOpen: false, done: false };

/**
 * Braucht es jetzt einen Catch-up? `true` beim ersten `open` und bei jedem
 * Übergang nach `open`, sobald der Initial-Load fertig ist (`!loading`).
 */
export function nextCatchUp(
  tracker: CatchUpTracker,
  isOpen: boolean,
  loading: boolean,
): { tracker: CatchUpTracker; shouldCatchUp: boolean } {
  if (!isOpen) return { tracker: { wasOpen: false, done: false }, shouldCatchUp: false };
  const justOpened = !tracker.wasOpen;
  const shouldCatchUp = !loading && (justOpened || !tracker.done);
  return { tracker: { wasOpen: true, done: tracker.done || shouldCatchUp }, shouldCatchUp };
}

/**
 * Seitengröße für den Catch-up. MUSS zum API-Limit passen: `GET
 * /conversations/:id/messages` validiert `limit` mit `.max(100)` — größere
 * Werte ergeben 400 „Ungültige Eingabe".
 */
export const CATCH_UP_PAGE_SIZE = 100;
/** Harte Obergrenze pro Catch-up (danach sichtbarer Hinweis). */
export const CATCH_UP_MAX_MESSAGES = 1000;

export interface CatchUpResult {
  messages: ChatMessage[];
  /** true = Obergrenze erreicht/überschritten; es können noch Nachrichten fehlen. */
  truncated: boolean;
}

export interface CatchUpOptions {
  pageSize?: number;
  maxMessages?: number;
}

/**
 * ALLE verpassten Nachrichten seit `afterSeq` paginiert nachladen
 * (`after=<seq>`), bis `hasMore === false` oder `maxMessages` erreicht ist.
 * Nachrichten werden per `id` dedupliziert und aufsteigend nach `seq` sortiert.
 * `afterSeq === null` → keine Anfrage (Initial-Load übernimmt).
 */
export async function fetchCatchUp(
  listMessages: ListMessagesFn,
  conversationId: string,
  afterSeq: number | null,
  options: CatchUpOptions = {},
): Promise<CatchUpResult> {
  if (afterSeq === null) return { messages: [], truncated: false };

  const pageSize = options.pageSize ?? CATCH_UP_PAGE_SIZE;
  const maxMessages = options.maxMessages ?? CATCH_UP_MAX_MESSAGES;
  const byId = new Map<string, ChatMessage>();
  let after = afterSeq;
  let truncated = false;

  while (true) {
    const page = await listMessages({ conversationId, after, limit: pageSize });
    const pageMessages = [...page.messages].sort((a, b) => a.seq - b.seq);
    for (const message of pageMessages) byId.set(message.id, message);

    if (!page.hasMore) break;
    if (byId.size >= maxMessages) {
      truncated = true;
      break;
    }
    // Nächster Cursor = höchste geladene seq; ohne Fortschritt abbrechen.
    const nextAfter = pageMessages.reduce((max, message) => Math.max(max, message.seq), after);
    if (nextAfter <= after) break;
    after = nextAfter;
  }

  let messages = [...byId.values()].sort((a, b) => a.seq - b.seq);
  if (messages.length > maxMessages) {
    messages = messages.slice(0, maxMessages);
    truncated = true;
  }
  return { messages, truncated };
}

/** Aufsteigend nach `seq` sortieren + Duplikate (id) entfernen. */
export function sortAndDedupeMessages(messages: ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const message of messages) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}
