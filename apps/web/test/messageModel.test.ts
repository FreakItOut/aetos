import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@nexus/protocol';
import {
  insertMessageSorted,
  isKnownMessage,
  isPreviewDecryptable,
  mergeOlderMessages,
  highestSeq,
  oldestSeq,
  sortMessages,
  LOCAL_SEQ,
  makeOptimisticText,
  type ChatMessageView,
} from '../src/chat/messageModel';

function serverMsg(overrides: Partial<ChatMessage> & { id: string; seq: number }): ChatMessage {
  return {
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
    ...overrides,
  };
}

function view(overrides: Partial<ChatMessageView> & { id: string; seq: number }): ChatMessageView {
  return {
    clientId: null,
    senderUserId: '22222222-2222-4222-8222-222222222222',
    senderDeviceId: '33333333-3333-4333-8333-333333333333',
    kind: 'text',
    createdAt: '2026-11-26T10:00:00.000Z',
    editedAt: null,
    ...overrides,
  };
}

describe('Sortierung', () => {
  it('sortiert aufsteigend nach seq', () => {
    const list = [view({ id: 'c', seq: 3 }), view({ id: 'a', seq: 1 }), view({ id: 'b', seq: 2 })];
    expect(sortMessages(list).map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  it('lokale (nicht gesendete) Nachrichten landen am Ende', () => {
    const local = view({ id: 'local:x', seq: LOCAL_SEQ, local: true, clientId: 'x' });
    const list = [local, view({ id: 'a', seq: 5 })];
    expect(sortMessages(list).map((m) => m.id)).toEqual(['a', 'local:x']);
  });

  it('insertMessageSorted fügt korrekt ein', () => {
    const base = [view({ id: 'a', seq: 1 }), view({ id: 'c', seq: 3 })];
    expect(insertMessageSorted(base, view({ id: 'b', seq: 2 })).map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('Dedupe per clientId', () => {
  it('ersetzt die optimistische Nachricht durch den Server-Stand (gleiche clientId)', () => {
    const optimistic = makeOptimisticText({
      clientId: 'client-1',
      senderUserId: 'me',
      senderDeviceId: 'dev',
      body: 'hallo',
      createdAt: '2026-11-26T10:00:00.000Z',
    });
    let list: ChatMessageView[] = insertMessageSorted([], optimistic);
    expect(list).toHaveLength(1);
    expect(list[0]?.status).toBe('sending');

    const server = view({
      id: 'srv-1',
      seq: 7,
      clientId: 'client-1',
      body: 'hallo',
      status: 'sent',
      senderUserId: 'me',
    });
    list = insertMessageSorted(list, server);
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe('srv-1');
    expect(list[0]?.seq).toBe(7);
    expect(list[0]?.local).toBeUndefined();
  });

  it('verhindert Duplikate, wenn Server-Antwort UND Sync-Push kommen (gleiche id + clientId)', () => {
    const optimistic = makeOptimisticText({
      clientId: 'client-1',
      senderUserId: 'me',
      senderDeviceId: 'dev',
      body: 'hi',
      createdAt: '2026-11-26T10:00:00.000Z',
    });
    let list: ChatMessageView[] = insertMessageSorted([], optimistic);
    const serverA = view({ id: 'srv-1', seq: 7, clientId: 'client-1', body: 'hi', senderUserId: 'me' });
    list = insertMessageSorted(list, serverA); // Server-Antwort
    list = insertMessageSorted(list, serverA); // Sync-Push
    expect(list.filter((m) => m.id === 'srv-1')).toHaveLength(1);
    expect(list.filter((m) => m.clientId === 'client-1')).toHaveLength(1);
    expect(list).toHaveLength(1);
  });

  it('dedupt gleiche Server-id', () => {
    const a = view({ id: 'srv-1', seq: 1, body: 'x' });
    let list = insertMessageSorted([], a);
    list = insertMessageSorted(list, { ...a, body: 'x' });
    expect(list).toHaveLength(1);
  });
});

describe('isPreviewDecryptable (Preview nie für Control/Reaction)', () => {
  it('nur text/file dürfen für die Vorschau entschlüsselt werden', () => {
    expect(isPreviewDecryptable('text')).toBe(true);
    expect(isPreviewDecryptable('file')).toBe(true);
    expect(isPreviewDecryptable('control')).toBe(false);
    expect(isPreviewDecryptable('reaction')).toBe(false);
    expect(isPreviewDecryptable('system')).toBe(false);
  });
});

describe('isKnownMessage (Dedupe vor decrypt)', () => {
  it('erkennt bekannte Server-id', () => {
    const list = [view({ id: 'srv-1', seq: 1 })];
    expect(isKnownMessage(list, 'srv-1')).toBe(true);
    expect(isKnownMessage(list, 'srv-2')).toBe(false);
  });
});

describe('undecryptable überschreibt keine gute Nachricht', () => {
  it('insertMessageSorted behält die entschlüsselte Nachricht bei gleicher id', () => {
    const good = view({ id: 'srv-1', seq: 1, body: 'gut' });
    const card = view({ id: 'srv-1', seq: 1, undecryptable: { reason: 'x' } });
    const list = insertMessageSorted([good], card);
    expect(list).toHaveLength(1);
    expect(list[0]?.body).toBe('gut');
    expect(list[0]?.undecryptable).toBeUndefined();
  });

  it('eine gute Nachricht ersetzt eine vorhandene undecryptable-Karte', () => {
    const card = view({ id: 'srv-1', seq: 1, undecryptable: { reason: 'x' } });
    const good = view({ id: 'srv-1', seq: 1, body: 'jetzt lesbar' });
    const list = insertMessageSorted([card], good);
    expect(list).toHaveLength(1);
    expect(list[0]?.body).toBe('jetzt lesbar');
  });
});

describe('Cursor-Grenzen', () => {
  it('highestSeq / oldestSeq ignorieren lokale Nachrichten', () => {
    const list = [
      view({ id: 'a', seq: 2 }),
      view({ id: 'b', seq: 9 }),
      view({ id: 'local', seq: LOCAL_SEQ, local: true, clientId: 'x' }),
    ];
    expect(highestSeq(list)).toBe(9);
    expect(oldestSeq(list)).toBe(2);
  });

  it('leere Liste → null', () => {
    expect(highestSeq([])).toBeNull();
    expect(oldestSeq([])).toBeNull();
  });
});

describe('mergeOlderMessages', () => {
  it('fügt ältere Seite davor ein + deduped', () => {
    const current = [view({ id: 'c', seq: 5 }), view({ id: 'd', seq: 6 })];
    const older = [view({ id: 'a', seq: 1 }), view({ id: 'b', seq: 2 })];
    expect(mergeOlderMessages(current, older).map((m) => m.seq)).toEqual([1, 2, 5, 6]);
  });
});

// Referenz, dass serverMsg-Helfer gültig ist (Typcheck der Fixture).
it('serverMsg Fixture ist gültig', () => {
  expect(serverMsg({ id: 'x', seq: 1 }).seq).toBe(1);
});
