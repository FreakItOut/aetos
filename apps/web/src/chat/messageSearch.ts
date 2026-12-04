import type { ChatMessageView } from './messageModel';
import {
  messageMatchesFilters,
  parseSearchQuery,
  searchFilterText,
  type SearchMember,
} from './searchFilters';

/**
 * Clientseitige Nachrichtensuche über den bereits entschlüsselten,
 * geladenen Verlauf. Kein Server-/Volltextindex, kein zusätzlicher API-Call.
 */

export interface HighlightSegment {
  text: string;
  match: boolean;
}

/** Suchtext einer Nachricht (Body + Datei-Caption). */
export function messageSearchText(message: ChatMessageView): string {
  const parts: string[] = [];
  if (message.body !== undefined) parts.push(message.body);
  if (message.caption !== undefined && message.caption !== null) parts.push(message.caption);
  return parts.join('\n');
}

/** Darf diese Nachricht Treffer liefern? (keine gelöschten/undecryptable) */
export function isSearchableMessage(message: ChatMessageView): boolean {
  if (message.deleted === true) return false;
  if (message.undecryptable !== undefined) return false;
  return messageSearchText(message).length > 0;
}

/** Case-insensitiver Treffer im entschlüsselten Text; Filter werden geparst. */
export function messageMatchesQuery(
  message: ChatMessageView,
  query: string,
  members: readonly SearchMember[] = [],
): boolean {
  const filters = parseSearchQuery(query);
  if (filters.text === '' && !filters.hasFilters) return false;
  if (!messageMatchesFilters(message, filters, members)) return false;
  const needle = filters.text.trim().toLowerCase();
  if (needle === '') return true;
  if (!isSearchableMessage(message)) return false;
  return messageSearchText(message).toLowerCase().includes(needle);
}

/** IDs aller Treffer in Anzeigereihenfolge (für „x von y" + Springen). */
export function matchingMessageIds(
  messages: readonly ChatMessageView[],
  query: string,
  members: readonly SearchMember[] = [],
): string[] {
  if (query.trim() === '') return [];
  return messages
    .filter((message) => messageMatchesQuery(message, query, members))
    .map((message) => message.id);
}

/**
 * Text in Treffer/Nicht-Treffer zerlegen (case-insensitiv). Wird beim
 * Rendern der Treffer-Hervorhebung genutzt.
 */
export function highlightSegments(text: string, query: string): HighlightSegment[] {
  const needle = searchFilterText(query);
  if (needle === '' || text === '') return [{ text, match: false }];

  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const segments: HighlightSegment[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const found = lowerText.indexOf(lowerNeedle, cursor);
    if (found === -1) {
      segments.push({ text: text.slice(cursor), match: false });
      break;
    }
    if (found > cursor) segments.push({ text: text.slice(cursor, found), match: false });
    segments.push({ text: text.slice(found, found + needle.length), match: true });
    cursor = found + needle.length;
  }

  return segments.length > 0 ? segments : [{ text, match: false }];
}
