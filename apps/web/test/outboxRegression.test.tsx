// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { StrictMode } from 'react';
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
    conversationDevices: vi.fn(),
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
import { listOutboxEntries, resetOutboxStorageForTests } from '../src/lib/outbox';
import { awaitOutboxIdleForTests, resetOutboxRuntimeForTests } from '../src/lib/outboxQueue';
import { flushAsync } from './helpers/timing';

const ME = '22222222-2222-4222-8222-222222222222';
const CONV_A = 'conv-a';
const CONV_B = 'conv-b';

const DEVICE = {
  deviceId: '44444444-4444-4444-8444-444444444444',
  userId: ME,
  handle: 'me',
  name: 'Browser',
  platform: 'web',
  hasKeys: true,
  own: true,
};

/** fetch-Schlag beim Offline-Sein: ApiError(0, network_error) wie im SDK. */
function networkError(): Error {
  return Object.assign(new Error('Server nicht erreichbar.'), {
    status: 0,
    code: 'network_error',
  });
}

function request(clientId: string): SendMessageRequest {
  return {
    clientId: clientId as SendMessageRequest['clientId'],
    kind: 'text',
    envelopes: [
      {
        recipientDeviceId: DEVICE.deviceId,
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
    conversationId: CONV_A,
    senderUserId: ME,
    senderDeviceId: '33333333-3333-4333-8333-333333333333',
    kind: 'text',
    replyToMessageId: null,
    threadRootId: null,
    createdAt: '2026-12-06T10:00:05.000Z',
    editedAt: null,
    attachmentIds: [],
    envelope: null,
    clientId,
  } as ChatMessage;
}

function conversation(id: string): unknown {
  return {
    id,
    kind: 'group',
    keyEpoch: 0,
    title: null,
    members: [],
    lastMessage: null,
    lastReadSeq: 0,
    unreadCount: 0,
    e2eeMode: 'ratchet',
    createdAt: '2026-12-06T10:00:00.000Z',
  };
}

function readyE2EE(): void {
  e2eeHoisted.instance = {
    decryptMessage: h.decryptMessage,
    encryptForConversation: h.encrypt,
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
  h.conversationDevices.mockResolvedValue([DEVICE]);
  h.encrypt.mockReset();
  h.conversations = [conversation(CONV_A), conversation(CONV_B)];
  readyE2EE();
});

afterEach(async () => {
  cleanup();
  const { awaitOutboxIdleForTests } = await import('../src/lib/outboxQueue');
  await awaitOutboxIdleForTests();
  resetOutboxStorageForTests();
  resetOutboxRuntimeForTests();
});

describe('Outbox: StrictMode-Remount (Regression: outboxAliveRef blieb false)', () => {
  it('sendet nach dem StrictMode-Remount, sobald entsperrt wird', async () => {
    const { putOutboxEntry } = await import('../src/lib/outbox');
    const clientId = '11111111-1111-4111-8111-111111111111';
    await putOutboxEntry({
      clientId,
      conversationId: CONV_A,
      payload: { kind: 'text', requests: [request(clientId)] },
      createdAt: '2026-12-06T09:00:00.000Z',
      attempts: 0,
      lastError: null,
      lastAttemptAt: null,
    });
    h.sendMessage.mockResolvedValue(serverMessage(clientId));

    // Start gesperrt: der Mount-/Remount-Lauf kann nichts senden und der
    // StrictMode-Cleanup setzt `outboxAliveRef` auf false.
    e2eeHoisted.instance = null;
    const { rerender } = renderHook(() => useConversation(CONV_A), { wrapper: StrictMode });
    await act(async () => {
      // Mount-/Cleanup-Läufe deterministisch zu Ende laufen lassen: feste Zahl
      // Event-Loop-Runden statt eines echten 30-ms-Sleeps (lastabhängig).
      await flushAsync();
      await awaitOutboxIdleForTests();
    });
    expect(h.sendMessage).not.toHaveBeenCalled();

    // Entsperren: jetzt muss die Outbox abgearbeitet werden. Vor dem Fix war
    // der Ref nach dem Cleanup dauerhaft false und dieser Lauf lief ins Leere.
    e2eeHoisted.instance = {
      decryptMessage: h.decryptMessage,
      encryptForConversation: h.encrypt,
    };
    rerender();

    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1));
    await waitFor(async () => expect(await listOutboxEntries()).toEqual([]));
  });

  it('„Jetzt senden" funktioniert auch nach dem StrictMode-Remount', async () => {
    const { putOutboxEntry } = await import('../src/lib/outbox');
    const clientId = '22222222-2222-4222-8222-222222222222';
    await putOutboxEntry({
      clientId,
      conversationId: CONV_A,
      payload: { kind: 'text', requests: [request(clientId)] },
      createdAt: '2026-12-06T09:00:00.000Z',
      // Erschöpft: wird nur durch einen manuellen Lauf gesendet.
      attempts: 10,
      lastError: 'offline',
      lastAttemptAt: new Date().toISOString(),
    });
    h.sendMessage.mockResolvedValue(serverMessage(clientId));

    const { result } = renderHook(() => useConversation(CONV_A), { wrapper: StrictMode });
    await waitFor(() => expect(result.current.ready).toBe(true));
    // Mount-Läufe vollständig auslaufen lassen (sonst landet der manuelle
    // Trigger im laufenden Durchlauf und wird bewusst nur nachgeholt, wenn
    // neue Arbeit entstanden ist).
    await act(async () => {
      await flushAsync();
      await awaitOutboxIdleForTests();
    });
    expect(h.sendMessage).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.sendOutboxNow();
    });

    expect(h.sendMessage).toHaveBeenCalledTimes(1);
  });
});

describe('Outbox: echtes Offline-Senden (Regression: Geräteabfrage scheiterte endgültig)', () => {
  it('setOffline beim Senden → queued → online → genau einmal zugestellt', async () => {
    // Offline: Geräteabfrage scheitert am Netz.
    h.conversationDevices.mockRejectedValue(networkError());
    h.encrypt.mockResolvedValue({
      requests: [request('66666666-6666-4666-8666-666666666666')],
      local: { clientId: '66666666-6666-4666-8666-666666666666', kind: 'text', payload: {} },
    });

    const { result } = renderHook(() => useConversation(CONV_A));
    await waitFor(() => expect(result.current.ready).toBe(true));
    // Mount-Läufe (hier gibt es nichts zu senden) ausklingen lassen, damit der
    // `online`-Trigger einen eigenen Durchlauf startet statt sich anzuhängen.
    await act(async () => {
      await flushAsync();
      await awaitOutboxIdleForTests();
    });

    await act(async () => {
      await result.current.sendText('Hallo offline');
    });

    // NICHT „Nicht gesendet": Nachricht wartet auf Verbindung.
    const waiting = result.current.messages.find((m) => m.local === true);
    expect(waiting?.status).toBe('queued');
    expect(result.current.sendError).toBeNull();
    expect(result.current.outboxPending).toBe(1);
    // Noch kein Ciphertext → Outbox (IndexedDB) bleibt leer …
    expect(await listOutboxEntries()).toEqual([]);
    // … und es wurde auch nichts gesendet.
    expect(h.sendMessage).not.toHaveBeenCalled();

    // Online: Geräte sind wieder da, Nachricht wird verschlüsselt + gesendet.
    h.conversationDevices.mockResolvedValue([DEVICE]);
    h.sendMessage.mockResolvedValue(serverMessage('66666666-6666-4666-8666-666666666666'));

    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1));
    await waitFor(async () => expect(await listOutboxEntries()).toEqual([]));
    await waitFor(() => expect(result.current.outboxPending).toBe(0));
    // Kein Duplikat: ein weiterer Trigger sendet nicht erneut.
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      h.socketStatus = 'open';
    });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('4xx bei der Geräteabfrage bleibt endgültig („Nicht gesendet")', async () => {
    h.conversationDevices.mockRejectedValue(
      Object.assign(new Error('Kein Zugriff'), { status: 403, code: 'forbidden' }),
    );

    const { result } = renderHook(() => useConversation(CONV_A));
    await waitFor(() => expect(result.current.ready).toBe(true));

    await act(async () => {
      await result.current.sendText('Hallo').catch(() => undefined);
    });

    const own = result.current.messages.find((m) => m.local === true);
    expect(own?.status).toBe('failed');
    expect(result.current.sendError).toContain('Kein Zugriff');
    expect(result.current.outboxPending).toBe(0);
    expect(await listOutboxEntries()).toEqual([]);
  });
});

describe('Outbox: Konversationswechsel während des Sendens', () => {
  it('schiebt das Send-Ergebnis nicht in den neuen Thread', async () => {
    let resolveSend: (message: ChatMessage) => void = () => undefined;
    h.sendMessage.mockImplementation(
      () =>
        new Promise<ChatMessage>((resolve) => {
          resolveSend = resolve;
        }),
    );
    h.conversationDevices.mockResolvedValue([DEVICE]);
    h.encrypt.mockResolvedValue({
      requests: [request('77777777-7777-4777-8777-777777777777')],
      local: { clientId: '77777777-7777-4777-8777-777777777777', kind: 'text', payload: {} },
    });

    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useConversation(id),
      { initialProps: { id: CONV_A } },
    );
    await waitFor(() => expect(result.current.ready).toBe(true));

    // Senden in A starten (noch offen) …
    let sendPromise: Promise<void> = Promise.resolve();
    await act(async () => {
      sendPromise = result.current.sendText('Hallo A');
    });
    await waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(1));

    // … währenddessen nach B wechseln.
    rerender({ id: CONV_B });
    await waitFor(() => expect(result.current.conversation?.id).toBe(CONV_B));

    await act(async () => {
      resolveSend(serverMessage('77777777-7777-4777-8777-777777777777'));
      await sendPromise;
    });

    // In B darf die Nachricht aus A nicht auftauchen.
    const inB = result.current.messages.filter(
      (m) => m.clientId === '77777777-7777-4777-8777-777777777777',
    );
    expect(inB).toEqual([]);
  });
});
