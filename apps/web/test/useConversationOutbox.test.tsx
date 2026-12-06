// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ChatMessage, SendMessageRequest } from '@nexus/protocol';

const h = vi.hoisted(() => {
  const listeners = new Set<(message: unknown) => void>();
  return {
    listeners,
    socketStatus: 'closed' as string,
    conversations: [] as unknown[],
    readState: {},
    markConversationRead: vi.fn(async () => undefined),
    sendTyping: vi.fn(),
    subscribeEvents: (listener: (message: unknown) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    encrypt: vi.fn(),
    decryptMessage: vi.fn(async () => ({ type: 'undecryptable', message: {}, reason: 'x' })),
    conversationDevices: vi.fn(async () => []),
    sendMessage: vi.fn(),
  };
});

vi.mock('../src/hooks/useChat', () => ({
  useChat: () => ({
    conversations: h.conversations,
    subscribeEvents: h.subscribeEvents,
    readState: h.readState,
    markConversationRead: h.markConversationRead,
    myUserId: '22222222-2222-4222-8222-222222222222',
    socketStatus: h.socketStatus,
    sendTyping: h.sendTyping,
  }),
}));

const e2eeHoisted = vi.hoisted(() => ({ instance: null as unknown }));
vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({ e2ee: e2eeHoisted.instance }),
}));

vi.mock('../src/lib/client', () => ({
  apiClient: {
    currentDeviceId: '33333333-3333-4333-8333-333333333333',
    listMessages: vi.fn(async () => ({ messages: [], hasMore: false })),
    getConversation: vi.fn(async () => null),
    conversationDevices: h.conversationDevices,
    sendMessage: h.sendMessage,
    markRead: vi.fn(async () => undefined),
  },
}));

import { useConversation } from '../src/hooks/useConversation';
import { listOutboxEntries, resetOutboxStorageForTests, type OutboxEntry } from '../src/lib/outbox';
import { resetOutboxRuntimeForTests, awaitOutboxIdleForTests } from '../src/lib/outboxQueue';
import { flushAsync } from './helpers/timing';

const ME = '22222222-2222-4222-8222-222222222222';
const CONV = 'conv-1';

function request(clientId: string): SendMessageRequest {
  return {
    clientId: clientId as SendMessageRequest['clientId'],
    kind: 'text',
    envelopes: [
      {
        recipientDeviceId: '44444444-4444-4444-8444-444444444444',
        header: 'aGVhZA',
        ciphertext: 'Y2lwaGVy',
      },
    ],
  };
}

function serverMessage(clientId: string): ChatMessage {
  return {
    id: '55555555-5555-4555-8555-555555555555',
    seq: 9,
    conversationId: CONV,
    senderUserId: ME,
    senderDeviceId: '33333333-3333-4333-8333-333333333333',
    kind: 'text',
    replyToMessageId: null,
    threadRootId: null,
    createdAt: '2026-12-06T10:00:05.000Z',
    editedAt: null,
    attachmentIds: [],
    envelope: {
      header: null,
      ciphertext: null,
      groupPayload: null,
      epoch: null,
      prekeyMessage: null,
    },
    clientId,
  } as ChatMessage;
}

function pendingEntry(clientId: string, createdAt: string): OutboxEntry {
  return {
    clientId,
    conversationId: CONV,
    payload: { kind: 'text', requests: [request(clientId)] },
    createdAt,
    attempts: 1,
    lastError: 'offline',
    lastAttemptAt: new Date(Date.now() - 60_000).toISOString(),
  };
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  resetOutboxStorageForTests();
  resetOutboxRuntimeForTests();
  h.listeners.clear();
  h.socketStatus = 'closed';
  h.sendMessage.mockReset();
  h.conversationDevices.mockReset();
  h.conversationDevices.mockResolvedValue([]);
  h.conversations = [
    {
      id: CONV,
      kind: 'group',
      keyEpoch: 0,
      title: null,
      members: [],
      lastMessage: null,
      lastReadSeq: 0,
      unreadCount: 0,
      e2eeMode: 'ratchet',
      createdAt: '2026-12-06T10:00:00.000Z',
    },
  ];
  e2eeHoisted.instance = {
    decryptMessage: h.decryptMessage,
    encryptForConversation: h.encrypt,
  };
});

afterEach(async () => {
  cleanup();
  await awaitOutboxIdleForTests();
  resetOutboxStorageForTests();
  resetOutboxRuntimeForTests();
});

function seed(entry: OutboxEntry): Promise<void> {
  return import('../src/lib/outbox').then(({ putOutboxEntry }) => putOutboxEntry(entry));
}

describe('useConversation Offline-Outbox', () => {
  it('sendet beim Laden automatisch (Reload: Outbox wird abgearbeitet)', async () => {
    await seed(pendingEntry('11111111-1111-4111-8111-111111111111', '2026-12-06T09:00:00.000Z'));
    h.sendMessage.mockResolvedValue(serverMessage('11111111-1111-4111-8111-111111111111'));

    const { result } = renderHook(() => useConversation(CONV));

    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1));
    await waitFor(async () => expect(await listOutboxEntries()).toEqual([]));
    await waitFor(() => expect(result.current.outboxPending).toBe(0));
  });

  it('sendet bei online-Event nach', async () => {
    await seed(pendingEntry('11111111-1111-4111-8111-111111111111', '2026-12-06T09:00:00.000Z'));
    // Erst der automatische Lauf beim Mount schlägt fehl ...
    h.sendMessage.mockRejectedValueOnce(Object.assign(new Error('offline'), { status: 0 }));

    const { result } = renderHook(() => useConversation(CONV));
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1));
    // Der Mount-Lauf ist nach dem abgelehnten Send noch nicht fertig (Retry
    // persistieren, Zähler lesen, Folgepfad). Ein Trigger WÄHREND des Laufs
    // wird bewusst zusammengelegt (`flushOutboxNow` kehrt ohne neuen Lauf
    // zurück) — er wäre also dauerhaft verloren, nicht nur verzögert. Deshalb
    // erst echte Ruhe abwarten (Flushing-Flag + ausreichend Event-Loop-Runden,
    // damit der Ref-Cleanup und die IndexedDB-Zähler durch sind), dann `online`.
    await act(async () => {
      await awaitOutboxIdleForTests();
    });
    await waitFor(() => expect(result.current.outboxFlushing).toBe(false));
    await act(async () => {
      await flushAsync(8);
    });
    expect(result.current.outboxFlushing).toBe(false);
    // ... dann ist das Netz wieder da.
    h.sendMessage.mockResolvedValue(serverMessage('11111111-1111-4111-8111-111111111111'));

    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(2));
    await waitFor(async () => expect(await listOutboxEntries()).toEqual([]));
  });

  it('sendet bei socket open nach', async () => {
    await seed(pendingEntry('11111111-1111-4111-8111-111111111111', '2026-12-06T09:00:00.000Z'));
    h.sendMessage.mockRejectedValueOnce(Object.assign(new Error('offline'), { status: 0 }));

    const { rerender } = renderHook(() => useConversation(CONV));
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1));

    h.sendMessage.mockResolvedValue(serverMessage('11111111-1111-4111-8111-111111111111'));
    h.socketStatus = 'open';
    rerender();

    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(2));
  });

  it('sendet kein Duplikat, wenn zwei Trigger gleichzeitig feuern', async () => {
    await seed(pendingEntry('11111111-1111-4111-8111-111111111111', '2026-12-06T09:00:00.000Z'));
    let resolveSend: (message: ChatMessage) => void = () => undefined;
    h.sendMessage.mockImplementation(
      () =>
        new Promise<ChatMessage>((resolve) => {
          resolveSend = resolve;
        }),
    );

    renderHook(() => useConversation(CONV));
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1));

    // Zweiter Trigger, während der erste Versuch noch läuft.
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      h.socketStatus = 'open';
    });

    await act(async () => {
      resolveSend(serverMessage('11111111-1111-4111-8111-111111111111'));
    });

    await waitFor(async () => expect(await listOutboxEntries()).toEqual([]));
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('Nachricht wartet bei Netzfehler (queued) statt „fehlgeschlagen"', async () => {
    h.encrypt.mockResolvedValue({
      requests: [request('66666666-6666-4666-8666-666666666666')],
      local: { clientId: '66666666-6666-4666-8666-666666666666', kind: 'text', payload: {} },
    });
    h.sendMessage.mockRejectedValue(Object.assign(new Error('offline'), { status: 0 }));

    const { result } = renderHook(() => useConversation(CONV));
    await waitFor(() => expect(result.current.ready).toBe(true));

    await act(async () => {
      await result.current.sendText('Hallo');
    });

    const own = result.current.messages.find(
      (message) => message.clientId === '66666666-6666-4666-8666-666666666666',
    );
    expect(own?.status).toBe('queued');
    expect(result.current.sendError).toBeNull();
    // Nur Ciphertext persistiert — kein Klartext im Eintrag.
    const stored = await listOutboxEntries(CONV);
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain('Hallo');
    expect(result.current.outboxPending).toBe(1);
  });

  it('4xx bleibt endgültig: „fehlgeschlagen" + kein Outbox-Eintrag', async () => {
    h.encrypt.mockResolvedValue({
      requests: [request('77777777-7777-4777-8777-777777777777')],
      local: { clientId: '77777777-7777-4777-8777-777777777777', kind: 'text', payload: {} },
    });
    h.sendMessage.mockRejectedValue(Object.assign(new Error('Kein Zugriff'), { status: 403 }));

    const { result } = renderHook(() => useConversation(CONV));
    await waitFor(() => expect(result.current.ready).toBe(true));

    await act(async () => {
      await result.current.sendText('Hallo').catch(() => undefined);
    });

    const own = result.current.messages.find(
      (message) => message.clientId === '77777777-7777-4777-8777-777777777777',
    );
    expect(own?.status).toBe('failed');
    expect(result.current.sendError).toContain('Kein Zugriff');
    expect(await listOutboxEntries(CONV)).toEqual([]);
  });

  it('E2EE gesperrt: Outbox bleibt liegen, erst nach Entsperren wird gesendet', async () => {
    await seed(pendingEntry('11111111-1111-4111-8111-111111111111', '2026-12-06T09:00:00.000Z'));
    e2eeHoisted.instance = null; // gesperrt

    const { rerender } = renderHook(() => useConversation(CONV));
    // Mehrere Effekt-Runden abwarten: ein gesperrter Client sendet nichts.
    // Deterministisch über Event-Loop-Runden statt eines echten 100-ms-Sleeps.
    await act(async () => {
      await flushAsync();
      await awaitOutboxIdleForTests();
    });
    expect(h.sendMessage).not.toHaveBeenCalled();
    expect(await listOutboxEntries(CONV)).toHaveLength(1);

    // Entsperren → sofortiger Lauf.
    e2eeHoisted.instance = {
      decryptMessage: h.decryptMessage,
      encryptForConversation: h.encrypt,
    };
    h.sendMessage.mockResolvedValue(serverMessage('11111111-1111-4111-8111-111111111111'));
    rerender();

    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1));
    await waitFor(async () => expect(await listOutboxEntries(CONV)).toEqual([]));
  });

  it('neue Nachricht überholt keine ältere wartende (Reihenfolge)', async () => {
    // Ältere Nachricht wartet auf ihren Backoff (bewusst weit in der Vergangenheit).
    await seed(pendingEntry('11111111-1111-4111-8111-111111111111', '2020-01-01T09:00:00.000Z'));
    h.sendMessage.mockRejectedValue(Object.assign(new Error('offline'), { status: 0 }));

    const { result } = renderHook(() => useConversation(CONV));
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1)); // alter Eintrag
    h.sendMessage.mockClear();

    h.encrypt.mockResolvedValue({
      requests: [request('88888888-8888-4888-8888-888888888888')],
      local: { clientId: '88888888-8888-4888-8888-888888888888', kind: 'text', payload: {} },
    });

    await act(async () => {
      await result.current.sendText('neu');
    });

    // Die neue Nachricht wurde NICHT sofort gesendet (ältere ist noch offen).
    expect(h.sendMessage).not.toHaveBeenCalled();
    const own = result.current.messages.find(
      (message) => message.clientId === '88888888-8888-4888-8888-888888888888',
    );
    expect(own?.status).toBe('queued');
    expect(await listOutboxEntries(CONV)).toHaveLength(2);
  });
});
