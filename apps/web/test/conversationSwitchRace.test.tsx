// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ChatMessage } from '@nexus/protocol';

const h = vi.hoisted(() => {
  const listeners = new Set<(message: unknown) => void>();
  return {
    listeners,
    e2ee: { decryptMessage: vi.fn() },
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
    listMessages: vi.fn(),
  };
});

vi.mock('../src/hooks/useChat', () => ({
  useChat: () => ({
    conversations: h.conversations,
    subscribeEvents: h.subscribeEvents,
    readState: h.readState,
    markConversationRead: h.markConversationRead,
    myUserId: 'me',
    socketStatus: 'open',
    sendTyping: h.sendTyping,
  }),
}));

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({ e2ee: h.e2ee }),
}));

vi.mock('../src/lib/client', () => ({
  apiClient: {
    listMessages: h.listMessages,
    getConversation: vi.fn(async () => null),
    conversationDevices: vi.fn(async () => []),
    sendMessage: vi.fn(),
    markRead: vi.fn(async () => undefined),
  },
}));

import { useConversation } from '../src/hooks/useConversation';

const SERVER_MESSAGE: ChatMessage = {
  id: 'server-a-1',
  seq: 5,
  conversationId: 'A',
  senderUserId: 'u1',
  senderDeviceId: 'd1',
  kind: 'text',
  replyToMessageId: null,
  threadRootId: null,
  createdAt: '2026-12-06T10:00:00.000Z',
  editedAt: null,
  body: null,
  attachmentIds: [],
  envelope: null,
} as ChatMessage;

function conversation(id: string): unknown {
  return {
    id,
    kind: 'group',
    title: id,
    e2eeMode: 'ratchet',
    keyEpoch: 0,
    createdAt: '2026-12-06T10:00:00.000Z',
    members: [
      {
        userId: 'me',
        handle: 'me',
        displayName: 'Ich',
        role: 'member',
        joinedAt: '2026-12-06T10:00:00.000Z',
      },
      {
        userId: 'u1',
        handle: 'alice',
        displayName: 'Alice',
        role: 'member',
        joinedAt: '2026-12-06T10:00:00.000Z',
      },
    ],
    lastMessage: null,
    lastReadSeq: 0,
    unreadCount: 0,
    favorite: false,
    archived: false,
  };
}

function emit(message: unknown): void {
  for (const listener of h.listeners) listener(message);
}

beforeEach(() => {
  localStorage.clear();
  h.listeners.clear();
  h.conversations = [conversation('A'), conversation('B')];
  h.listMessages.mockReset();
  h.e2ee.decryptMessage.mockReset();
  h.e2ee.decryptMessage.mockImplementation(async ({ message }: { message: ChatMessage }) => ({
    type: 'text',
    message,
    body: 'Hallo aus A',
    replyToMessageId: null,
    clientId: null,
  }));
  h.markConversationRead.mockClear();
  h.sendTyping.mockClear();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('Konversationswechsel während eines Sends', () => {
  it('puffert msg.new der alten Konversation und zeigt sie nicht in B', async () => {
    let aLoads = 0;
    h.listMessages.mockImplementation(async ({ conversationId }: { conversationId: string }) => {
      if (conversationId === 'A') {
        aLoads += 1;
        return { messages: aLoads === 1 ? [] : [], hasMore: false };
      }
      return { messages: [], hasMore: false };
    });

    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useConversation(id),
      { initialProps: { id: 'A' } },
    );
    await waitFor(() => expect(result.current.ready).toBe(true));

    rerender({ id: 'B' });
    // Serverkopie für A trifft genau im Wechsel ein.
    act(() => {
      emit({ type: 'msg.new', conversationId: 'A', message: SERVER_MESSAGE });
    });

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.messages.some((message) => message.id === SERVER_MESSAGE.id)).toBe(
      false,
    );

    // Tippen aus A darf B ebenfalls nicht anzeigen.
    act(() => {
      emit({ type: 'typing', conversationId: 'A', userId: 'u1', state: 'start' });
    });
    expect(result.current.typingUsers).toEqual([]);

    rerender({ id: 'A' });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await waitFor(() =>
      expect(
        result.current.messages.filter((message) => message.id === SERVER_MESSAGE.id),
      ).toHaveLength(1),
    );
  });

  it('dedupliziert gepufferte msg.new mit der später geladenen Serverkopie', async () => {
    let aLoads = 0;
    h.listMessages.mockImplementation(async ({ conversationId }: { conversationId: string }) => {
      if (conversationId === 'A') {
        aLoads += 1;
        return {
          messages: aLoads === 1 ? [] : [SERVER_MESSAGE],
          hasMore: false,
        };
      }
      return { messages: [], hasMore: false };
    });

    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useConversation(id),
      { initialProps: { id: 'A' } },
    );
    await waitFor(() => expect(result.current.ready).toBe(true));

    rerender({ id: 'B' });
    act(() => {
      emit({ type: 'msg.new', conversationId: 'A', message: SERVER_MESSAGE });
    });
    await waitFor(() => expect(result.current.ready).toBe(true));

    rerender({ id: 'A' });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await waitFor(() =>
      expect(
        result.current.messages.filter((message) => message.id === SERVER_MESSAGE.id),
      ).toHaveLength(1),
    );
  });
});
