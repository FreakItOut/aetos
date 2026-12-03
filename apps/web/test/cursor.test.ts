import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nexus/protocol';
import {
  INITIAL_CATCH_UP_TRACKER,
  fetchCatchUp,
  fetchOlderPage,
  nextCatchUp,
  sortAndDedupeMessages,
  type ListMessagesFn,
} from '../src/chat/cursor';
import { highestSeq, oldestSeq, insertMessageSorted, type ChatMessageView } from '../src/chat/messageModel';

function msg(id: string, seq: number): ChatMessage {
  return {
    id,
    seq,
    conversationId: '11111111-1111-4111-8111-111111111111',
    senderUserId: '22222222-2222-4222-8222-222222222222',
    senderDeviceId: '33333333-3333-4333-8333-333333333333',
    kind: 'text',
    replyToMessageId: null,
    threadRootId: null,
    createdAt: '2026-11-26T10:00:00.000Z',
    editedAt: null,
    attachmentIds: [],
    envelope: null,
  };
}

function view(seq: number, id = `m${seq}`): ChatMessageView {
  return {
    id,
    seq,
    clientId: null,
    senderUserId: 'u',
    senderDeviceId: 'd',
    kind: 'text',
    createdAt: '2026-11-26T10:00:00.000Z',
    editedAt: null,
  };
}

describe('Cursor-Handling „älter laden"', () => {
  it('holt mit before=<älteste seq> die nächstältere Seite', async () => {
    const listMessages = vi.fn<ListMessagesFn>().mockResolvedValue({
      messages: [msg('a', 1), msg('b', 2)],
      hasMore: true,
    });
    // aktuell geladen: seq 3..10; älteste = 3
    const page = await fetchOlderPage(listMessages, 'conv', 3, 50);
    expect(listMessages).toHaveBeenCalledWith({ conversationId: 'conv', before: 3, limit: 50 });
    expect(page.before).toBe(3);
    expect(page.hasMore).toBe(true);
    expect(page.messages.map((m) => m.seq)).toEqual([1, 2]);
  });

  it('macht keine Anfrage, wenn kein Cursor (null)', async () => {
    const listMessages = vi.fn<ListMessagesFn>();
    const page = await fetchOlderPage(listMessages, 'conv', null, 50);
    expect(listMessages).not.toHaveBeenCalled();
    expect(page).toEqual({ before: null, hasMore: false, messages: [] });
  });

  it('hasMore=false propagiert (Ende erreicht)', async () => {
    const listMessages = vi.fn<ListMessagesFn>().mockResolvedValue({ messages: [msg('a', 1)], hasMore: false });
    const page = await fetchOlderPage(listMessages, 'conv', 3, 50);
    expect(page.hasMore).toBe(false);
  });

  it('Cursor nach einer älteren Seite wandert auf neue älteste seq', async () => {
    // Zustand nach Laden älterer Seite: vorher älteste 3, nachher 1.
    let list: ChatMessageView[] = [view(3), view(4), view(5)];
    expect(oldestSeq(list)).toBe(3);
    list = insertMessageSorted(insertMessageSorted(list, view(1)), view(2));
    expect(oldestSeq(list)).toBe(1);
    expect(highestSeq(list)).toBe(5);
  });
});

describe('sortAndDedupeMessages', () => {
  it('sortiert aufsteigend + entfernt Duplikate per id', () => {
    const input = [msg('a', 3), msg('b', 1), msg('a', 3), msg('c', 2)];
    expect(sortAndDedupeMessages(input).map((m) => m.id)).toEqual(['b', 'c', 'a']);
  });
});

describe('Catch-up nach Reconnect (nextCatchUp)', () => {
  it('erster open (nicht ladend) → catch-up', () => {
    const step = nextCatchUp(INITIAL_CATCH_UP_TRACKER, true, false);
    expect(step.shouldCatchUp).toBe(true);
    expect(step.tracker.done).toBe(true);
  });

  it('open während Initial-Load → (noch) kein catch-up, danach ja', () => {
    const first = nextCatchUp(INITIAL_CATCH_UP_TRACKER, true, true);
    expect(first.shouldCatchUp).toBe(false);
    expect(first.tracker.done).toBe(false);
    const after = nextCatchUp(first.tracker, true, false);
    expect(after.shouldCatchUp).toBe(true);
  });

  it('kein erneuter catch-up solange die Verbindung offen bleibt', () => {
    const first = nextCatchUp(INITIAL_CATCH_UP_TRACKER, true, false);
    const second = nextCatchUp(first.tracker, true, false);
    expect(second.shouldCatchUp).toBe(false);
  });

  it('Reconnect (open → nicht offen → open) löst erneut catch-up aus', () => {
    const first = nextCatchUp(INITIAL_CATCH_UP_TRACKER, true, false);
    const closed = nextCatchUp(first.tracker, false, false);
    expect(closed.shouldCatchUp).toBe(false);
    expect(closed.tracker).toEqual({ wasOpen: false, done: false });
    const reopened = nextCatchUp(closed.tracker, true, false);
    expect(reopened.shouldCatchUp).toBe(true);
  });
});

describe('fetchCatchUp (after=<seq>, paginiert)', () => {
  it('lädt mit after=höchste bekannte seq', async () => {
    const listMessages = vi.fn<ListMessagesFn>().mockResolvedValue({
      messages: [msg('a', 11), msg('b', 12)],
      hasMore: false,
    });
    const result = await fetchCatchUp(listMessages, 'conv', 10);
    expect(listMessages).toHaveBeenCalledWith({ conversationId: 'conv', after: 10, limit: 100 });
    expect(result.messages.map((m) => m.seq)).toEqual([11, 12]);
    expect(result.truncated).toBe(false);
  });

  it('Seitengröße bleibt ≤ API-Limit (100): 250 Nachrichten über 3 Seiten, Cursor läuft weiter', async () => {
    const all = Array.from({ length: 250 }, (_, index) => msg(`m${index + 1}`, index + 1));
    const calls: Array<{ after?: number | undefined; limit?: number | undefined }> = [];
    const listMessages: ListMessagesFn = async (input) => {
      const limit = input.limit ?? 100;
      // API validiert `limit` mit .max(100) → größere Werte würden 400 liefern.
      if (limit > 100) throw new Error('limit > 100 (API max)');
      calls.push({ after: input.after, limit });
      const after = input.after ?? 0;
      const remaining = all.filter((message) => message.seq > after);
      const page = remaining.slice(0, limit);
      return { messages: page, hasMore: remaining.length > page.length };
    };

    const result = await fetchCatchUp(listMessages, 'conv', 0);

    // Immer genau die API-Seitengröße, nie mehr.
    expect(calls.map((call) => call.limit)).toEqual([100, 100, 100]);
    expect(Math.max(...calls.map((call) => call.limit ?? 0))).toBeLessThanOrEqual(100);
    // after-Cursor läuft korrekt weiter (0 → 100 → 200).
    expect(calls.map((call) => call.after)).toEqual([0, 100, 200]);
    expect(result.truncated).toBe(false);
    expect(result.messages).toHaveLength(250);
    expect(result.messages.map((message) => message.seq)).toEqual(all.map((message) => message.seq));
  });

  it('ohne bekannte seq → keine Anfrage', async () => {
    const listMessages = vi.fn<ListMessagesFn>();
    const result = await fetchCatchUp(listMessages, 'conv', null);
    expect(listMessages).not.toHaveBeenCalled();
    expect(result).toEqual({ messages: [], truncated: false });
  });

  it('paginiert bis hasMore === false (zwei Seiten → vollständiger Merge)', async () => {
    const listMessages = vi
      .fn<ListMessagesFn>()
      .mockResolvedValueOnce({ messages: [msg('a', 11), msg('b', 12)], hasMore: true })
      .mockResolvedValueOnce({ messages: [msg('c', 13)], hasMore: false });

    const result = await fetchCatchUp(listMessages, 'conv', 10, { pageSize: 2, maxMessages: 100 });

    expect(result.truncated).toBe(false);
    expect(result.messages.map((m) => m.seq)).toEqual([11, 12, 13]);
    expect(listMessages).toHaveBeenCalledTimes(2);
    // Zweite Seite mit dem nächsten after-Cursor (höchste geladene seq = 12).
    expect(listMessages).toHaveBeenNthCalledWith(2, { conversationId: 'conv', after: 12, limit: 2 });
  });

  it('dedupliziert Nachrichten über Seitengrenzen per id', async () => {
    const listMessages = vi
      .fn<ListMessagesFn>()
      .mockResolvedValueOnce({ messages: [msg('a', 11), msg('b', 12)], hasMore: true })
      .mockResolvedValueOnce({ messages: [msg('b', 12), msg('c', 13)], hasMore: false });

    const result = await fetchCatchUp(listMessages, 'conv', 10, { pageSize: 2, maxMessages: 100 });
    expect(result.messages.map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  it('Obergrenze greift und markiert truncated', async () => {
    const listMessages = vi
      .fn<ListMessagesFn>()
      .mockResolvedValueOnce({ messages: [msg('a', 1), msg('b', 2)], hasMore: true })
      .mockResolvedValueOnce({ messages: [msg('c', 3), msg('d', 4)], hasMore: true })
      .mockResolvedValue({ messages: [msg('e', 5)], hasMore: false });

    const result = await fetchCatchUp(listMessages, 'conv', 0, { pageSize: 2, maxMessages: 3 });

    expect(result.truncated).toBe(true);
    expect(result.messages.length).toBe(3);
    expect(result.messages.map((m) => m.seq)).toEqual([1, 2, 3]);
  });
});
