import type { ChatMessageView } from './messageModel';

export interface SearchFilters {
  /** Freitext ohne erkannte Filter-Tokens. */
  text: string;
  fromHandle: string | null;
  beforeDate: string | null;
  afterDate: string | null;
  hasFile: boolean;
  hasFilters: boolean;
}

export interface SearchMember {
  userId: string;
  handle: string;
  displayName: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function normalizeHandle(value: string): string {
  return value.trim().replace(/^@/, '').toLowerCase();
}

/**
 * Erkennt `von:handle`, `vor:YYYY-MM-DD`, `nach:YYYY-MM-DD`, `hat:datei`.
 * Unbekannte Tokens bleiben Freitext.
 */
export function parseSearchQuery(query: string): SearchFilters {
  const tokens = query.trim().split(/\s+/).filter((token) => token !== '');
  const textTokens: string[] = [];
  let fromHandle: string | null = null;
  let beforeDate: string | null = null;
  let afterDate: string | null = null;
  let hasFile = false;

  for (const raw of tokens) {
    const token = raw.toLocaleLowerCase();
    if (token.startsWith('von:') && raw.length > 4) {
      fromHandle = normalizeHandle(raw.slice(4));
      continue;
    }
    if (token.startsWith('vor:') && DATE.test(raw.slice(4))) {
      beforeDate = raw.slice(4);
      continue;
    }
    if (token.startsWith('nach:') && DATE.test(raw.slice(5))) {
      afterDate = raw.slice(5);
      continue;
    }
    if (token === 'hat:datei') {
      hasFile = true;
      continue;
    }
    textTokens.push(raw);
  }

  return {
    text: textTokens.join(' '),
    fromHandle,
    beforeDate,
    afterDate,
    hasFile,
    hasFilters:
      fromHandle !== null || beforeDate !== null || afterDate !== null || hasFile,
  };
}

export function searchFilterText(query: string): string {
  return parseSearchQuery(query).text;
}

function senderMatches(
  message: ChatMessageView,
  handle: string,
  members: readonly SearchMember[],
): boolean {
  if (message.senderUserId === handle) return true;
  const member = members.find((item) => item.userId === message.senderUserId);
  if (member === undefined) return false;
  return (
    member.handle.toLowerCase() === handle || member.displayName.toLowerCase() === handle
  );
}

/** Reine Filterprüfung ohne Textsuche. */
export function messageMatchesFilters(
  message: ChatMessageView,
  filters: SearchFilters,
  members: readonly SearchMember[] = [],
): boolean {
  if (message.deleted === true || message.undecryptable !== undefined) return false;

  if (filters.hasFile) {
    const isFile = message.kind === 'file' || (message.attachments?.length ?? 0) > 0;
    if (!isFile) return false;
  }

  if (filters.fromHandle !== null && !senderMatches(message, filters.fromHandle, members)) {
    return false;
  }

  const day = message.createdAt.slice(0, 10);
  if (filters.beforeDate !== null && !(day < filters.beforeDate)) return false;
  if (filters.afterDate !== null && !(day > filters.afterDate)) return false;

  return true;
}
