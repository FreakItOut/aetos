import type { ChatMessage, ConversationSummary } from '@nexus/protocol';
import type { DecryptedEvent } from '@nexus/sdk';
import { enqueueDecrypt } from '../lib/decryptQueue';
import { sortAndDedupeMessages, type ListMessagesFn } from './cursor';
import { conversationTitle, sortConversations } from './conversationSort';
import {
  applyDecryptedEvent,
  isPreviewDecryptable,
  type ChatMessageView,
} from './messageModel';
import { highlightSegments, messageMatchesQuery, messageSearchText, type HighlightSegment } from './messageSearch';
import { searchFilterText } from './searchFilters';

/**
 * Chatübergreifende, rein clientseitige Suche.
 *
 * Die API liefert nur Ciphertext; entschlüsselt wird ausschließlich lokal über
 * den vorhandenen serialisierten `decryptQueue`. Es gibt keinen Serverindex,
 * keine Persistenz und keine Inhalts-Logs.
 */

export const GLOBAL_SEARCH_MAX_CONVERSATIONS = 50;
export const GLOBAL_SEARCH_MESSAGES_PER_CONVERSATION = 100;
export const GLOBAL_SEARCH_TOTAL_MESSAGE_CAP = 2000;
export const GLOBAL_SEARCH_CONCURRENCY = 5;

export interface SearchSnippet {
  /** Angezeigter Ausschnitt inkl. „…"-Rändern. */
  text: string;
  /** Zerlegter Ausschnitt für die Treffer-Hervorhebung. */
  segments: HighlightSegment[];
}

export interface GlobalSearchHit {
  messageId: string;
  conversationId: string;
  conversationTitle: string;
  senderUserId: string;
  senderName: string;
  createdAt: string;
  seq: number;
  snippet: SearchSnippet;
}

export interface GlobalSearchGroup {
  conversationId: string;
  conversationTitle: string;
  hits: GlobalSearchHit[];
}

export interface GlobalSearchProgress {
  conversationsDone: number;
  conversationsTotal: number;
  messagesScanned: number;
  failedConversations: number;
}

export interface GlobalSearchOutcome {
  hits: GlobalSearchHit[];
  scannedMessages: number;
  totalConversations: number;
  scannedConversations: number;
  failedConversationIds: string[];
  aborted: boolean;
}

export interface GlobalSearchOptions {
  conversations: readonly ConversationSummary[];
  query: string;
  myUserId: string | null;
  /** Vorhandene Listen-API (nur Ciphertext). */
  listMessages: ListMessagesFn;
  /** Bestehende E2EE-Entschlüsselung; wird intern serialisiert. */
  decrypt: (
    message: ChatMessage,
    conversation: Pick<ConversationSummary, 'id' | 'kind' | 'keyEpoch'>,
  ) => Promise<DecryptedEvent>;
  signal?: AbortSignal | undefined;
  onProgress?: ((progress: GlobalSearchProgress) => void) | undefined;
  /** Zwischenstände nach jedem fertigen Chat (bereits gruppierbar). */
  onResults?: ((hits: GlobalSearchHit[]) => void) | undefined;
  onConversationError?: ((conversationId: string) => void) | undefined;
  concurrency?: number | undefined;
}

export type GlobalSearchRequest = Omit<GlobalSearchOptions, 'listMessages' | 'decrypt'>;

export type GlobalSearchRunner = (options: GlobalSearchRequest) => Promise<GlobalSearchOutcome>;

/**
 * Wie viele Nachrichten pro Chat geladen werden: bevorzugt 100, aber der
 * Gesamtdeckel von 2000 wird bei vielen Chats gleichmäßig eingehalten.
 */
export function globalSearchPerConversationLimit(conversationCount: number): number {
  if (conversationCount <= 0) return 0;
  return Math.min(
    GLOBAL_SEARCH_MESSAGES_PER_CONVERSATION,
    Math.max(1, Math.floor(GLOBAL_SEARCH_TOTAL_MESSAGE_CAP / conversationCount)),
  );
}

/** Whitespace normalisieren, damit Snippets einzeilig bleiben. */
function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Ausschnitt um den ersten Treffer (case-insensitiv). Der Ausschnitt bleibt
 * einzeilig und wird an den Rändern mit „…" markiert.
 */
export function buildSearchSnippet(text: string, query: string, maxLength = 140): SearchSnippet {
  const collapsed = collapseWhitespace(text);
  const needle = searchFilterText(query);
  const limit = Math.max(16, Math.floor(maxLength));

  if (needle === '' || collapsed === '') {
    const textPart = collapsed.slice(0, limit);
    return { text: textPart, segments: [{ text: textPart, match: false }] };
  }

  const found = collapsed.toLowerCase().indexOf(needle.toLowerCase());
  if (found === -1) {
    const textPart = collapsed.slice(0, limit);
    return { text: textPart, segments: [{ text: textPart, match: false }] };
  }

  const context = Math.max(0, Math.floor((limit - needle.length) / 2));
  let start = Math.max(0, found - context);
  const end = Math.min(collapsed.length, start + limit);
  start = Math.max(0, Math.min(start, end - limit));
  const core = collapsed.slice(start, end);
  const snippet = `${start > 0 ? '…' : ''}${core}${end < collapsed.length ? '…' : ''}`;

  return { text: snippet, segments: highlightSegments(snippet, needle) };
}

/** Treffer eines Chats aus bereits entschlüsselten Nachrichten (neueste zuerst). */
export function hitsForMessages(
  messages: readonly ChatMessageView[],
  conversation: ConversationSummary,
  myUserId: string | null,
  query: string,
): GlobalSearchHit[] {
  const needle = query.trim();
  if (needle === '') return [];
  const title = conversationTitle(conversation, myUserId);

  return [...messages]
    .filter(
      (message) =>
        isPreviewDecryptable(message.kind) &&
        messageMatchesQuery(message, needle, conversation.members),
    )
    .sort((a, b) => b.seq - a.seq)
    .map((message) => ({
      messageId: message.id,
      conversationId: conversation.id,
      conversationTitle: title,
      senderUserId: message.senderUserId,
      senderName:
        conversation.members.find((member) => member.userId === message.senderUserId)?.displayName ??
        'Unbekannt',
      createdAt: message.createdAt,
      seq: message.seq,
      snippet: buildSearchSnippet(messageSearchText(message), needle),
    }));
}

/** Treffer nach Konversation gruppieren; Reihenfolge = erster Treffer. */
export function groupSearchHits(hits: readonly GlobalSearchHit[]): GlobalSearchGroup[] {
  const groups = new Map<string, GlobalSearchGroup>();
  for (const hit of hits) {
    const existing = groups.get(hit.conversationId);
    if (existing !== undefined) {
      existing.hits.push(hit);
      continue;
    }
    groups.set(hit.conversationId, {
      conversationId: hit.conversationId,
      conversationTitle: hit.conversationTitle,
      hits: [hit],
    });
  }
  return [...groups.values()];
}

/** Chats nach letzter Aktivität, begrenzt auf das Suchbudget. */
export function selectSearchConversations(
  conversations: readonly ConversationSummary[],
): ConversationSummary[] {
  return sortConversations([...conversations]).slice(0, GLOBAL_SEARCH_MAX_CONVERSATIONS);
}

/**
 * Suchlauf über die letzten Nachrichten aller (max. 50) Chats.
 *
 * - Netzwerk-Fetches laufen blockweise (Standard: 5 Chats parallel).
 * - Entschlüsselung eines Chats läuft als EIN Block im globalen
 *   `decryptQueue`, damit Ratchet-/Sender-Key-Reihenfolge erhalten bleibt.
 * - Fehler eines Chats werden toleriert und nur gezählt.
 * - Ein Abbruch verhindert weitere Fetches/Entschlüsselungen.
 */
export async function runGlobalSearch(options: GlobalSearchOptions): Promise<GlobalSearchOutcome> {
  const needle = options.query.trim();
  const targets = selectSearchConversations(options.conversations);
  const concurrency = Math.max(1, options.concurrency ?? GLOBAL_SEARCH_CONCURRENCY);
  const perConversation = globalSearchPerConversationLimit(targets.length);

  const results: Array<GlobalSearchHit[] | undefined> = new Array(targets.length).fill(undefined);
  const failedConversationIds: string[] = [];
  let scannedMessages = 0;
  let scannedConversations = 0;
  let failedConversations = 0;

  const collectHits = (): GlobalSearchHit[] => {
    const all: GlobalSearchHit[] = [];
    for (const hits of results) {
      if (hits !== undefined) all.push(...hits);
    }
    return all;
  };

  const emit = (): void => {
    options.onProgress?.({
      conversationsDone: scannedConversations,
      conversationsTotal: targets.length,
      messagesScanned: scannedMessages,
      failedConversations,
    });
    options.onResults?.(collectHits());
  };

  if (needle === '' || targets.length === 0 || perConversation <= 0) {
    return {
      hits: [],
      scannedMessages: 0,
      totalConversations: targets.length,
      scannedConversations: 0,
      failedConversationIds,
      aborted: options.signal?.aborted === true,
    };
  }

  options.onProgress?.({
    conversationsDone: 0,
    conversationsTotal: targets.length,
    messagesScanned: 0,
    failedConversations: 0,
  });

  // Eigener Helfer statt Direktvergleich: TypeScript würde den Zustand sonst
  // über `await` hinweg fälschlich als unveränderlich einengen.
  const isAborted = (): boolean => options.signal?.aborted === true;

  async function scanConversation(
    conversation: ConversationSummary,
    index: number,
  ): Promise<void> {
    if (isAborted()) return;

    let page;
    try {
      page = await options.listMessages({
        conversationId: conversation.id,
        limit: perConversation,
      });
    } catch {
      // Ein kaputter Chat stoppt die Suche nicht.
      failedConversations += 1;
      failedConversationIds.push(conversation.id);
      scannedConversations += 1;
      options.onConversationError?.(conversation.id);
      emit();
      return;
    }

    if (isAborted()) return;

    const messages = sortAndDedupeMessages(page.messages);
    let views: ChatMessageView[] = [];
    try {
      // EINE serialisierte Entschlüsselung pro Chat (Ratchet-Reihenfolge).
      views = await enqueueDecrypt(async () => {
        let collected: ChatMessageView[] = [];
        for (const message of messages) {
          if (isAborted()) break;
          const event = await options.decrypt(message, conversation);
          collected = applyDecryptedEvent(collected, event);
        }
        return collected;
      });
    } catch {
      failedConversations += 1;
      failedConversationIds.push(conversation.id);
      scannedConversations += 1;
      options.onConversationError?.(conversation.id);
      emit();
      return;
    }

    if (isAborted()) return;

    results[index] = hitsForMessages(views, conversation, options.myUserId, needle);
    scannedMessages += messages.length;
    scannedConversations += 1;
    emit();
  }

  for (let start = 0; start < targets.length; start += concurrency) {
    if (isAborted()) break;
    const block = targets.slice(start, start + concurrency);
    await Promise.all(block.map((conversation, offset) => scanConversation(conversation, start + offset)));
  }

  return {
    hits: collectHits(),
    scannedMessages,
    totalConversations: targets.length,
    scannedConversations,
    failedConversationIds,
    aborted: isAborted(),
  };
}
