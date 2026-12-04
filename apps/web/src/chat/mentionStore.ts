import { useSyncExternalStore } from 'react';

/**
 * Lokaler Mention-Index: nur für bereits entschlüsselte, geladene Verläufe.
 * Speichert Sequenznummern, damit die Anzeige nach lastReadSeq filtern kann.
 */
type MentionMap = Record<string, number[]>;

let snapshot: MentionMap = {};
const listeners = new Set<() => void>();

function same(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

export function recordMentionSeqs(conversationId: string, seqs: readonly number[]): void {
  const sorted = [...new Set(seqs)].sort((a, b) => a - b);
  const previous = snapshot[conversationId] ?? [];
  if (same(previous, sorted)) return;
  snapshot = { ...snapshot, [conversationId]: sorted };
  for (const listener of listeners) listener();
}

export function getMentionSeqMap(): MentionMap {
  return snapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useMentionSeqMap(): MentionMap {
  return useSyncExternalStore(subscribe, getMentionSeqMap, getMentionSeqMap);
}

export function unreadMentionCountFor(
  map: MentionMap,
  conversationId: string,
  lastReadSeq: number,
): number {
  return (map[conversationId] ?? []).filter((seq) => seq > lastReadSeq).length;
}

/** Nur für Tests/Logout. */
export function resetMentionStore(): void {
  snapshot = {};
  for (const listener of listeners) listener();
}
