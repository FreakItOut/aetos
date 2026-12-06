// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ChatMessage } from '@nexus/protocol';
import { flushAsync } from './helpers/timing';
import {
  DEFAULT_PREFERENCES,
  resetPreferencesCache,
  updatePreferences,
} from '../src/lib/preferences';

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
    listMessages: vi.fn(async () => ({
      messages: [
        {
          id: 'm1',
          seq: 5,
          conversationId: 'conv',
          senderUserId: 'other',
          senderDeviceId: 'd1',
          kind: 'text',
          replyToMessageId: null,
          threadRootId: null,
          createdAt: '2026-12-04T10:00:00.000Z',
          editedAt: null,
          body: null,
          attachmentIds: [],
          envelope: null,
        },
      ],
      hasMore: false,
    })),
    getConversation: vi.fn(async () => null),
    conversationDevices: vi.fn(async () => []),
    sendMessage: vi.fn(),
    markRead: vi.fn(async () => undefined),
  },
}));

import { useConversation } from '../src/hooks/useConversation';

function setChatPreferences(patch: Partial<typeof DEFAULT_PREFERENCES.chat>): void {
  updatePreferences({ chat: { ...DEFAULT_PREFERENCES.chat, ...patch } });
}

beforeEach(() => {
  localStorage.clear();
  resetPreferencesCache();
  h.listeners.clear();
  h.markConversationRead.mockClear();
  h.sendTyping.mockClear();
  h.conversations = [
    {
      id: 'conv',
      kind: 'group',
      keyEpoch: 0,
      title: null,
      members: [],
      lastMessage: null,
      lastReadSeq: 0,
      unreadCount: 0,
      e2eeMode: 'ratchet',
      createdAt: '2026-12-04T10:00:00.000Z',
    },
  ];
  h.e2ee.decryptMessage.mockReset();
  h.e2ee.decryptMessage.mockImplementation(async ({ message }: { message: ChatMessage }) => ({
    type: 'text',
    message,
    body: 'Hallo',
    replyToMessageId: null,
    clientId: null,
  }));
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  resetPreferencesCache();
});

describe('Chat-Preferences wirken im Hook', () => {
  it('sendet markRead nicht, wenn Lesebestätigungen aus sind', async () => {
    setChatPreferences({ readReceipts: false });
    const { result } = renderHook(() => useConversation('conv'));

    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    // Feste Event-Loop-Runden: der Fokus-Handler hätte Zeit zu feuern, tut es
    // aber nicht. So bleibt die Negativ-Assertion stabil statt wanduhr-abhängig.
    await act(async () => {
      await flushAsync();
    });

    expect(h.markConversationRead).not.toHaveBeenCalled();
  });

  it('sendet markRead, sobald Lesebestätigungen aktiv sind', async () => {
    setChatPreferences({ readReceipts: true });
    const { result } = renderHook(() => useConversation('conv'));

    await waitFor(() => expect(result.current.ready).toBe(true));
    await waitFor(() => expect(h.markConversationRead).toHaveBeenCalled());
  });

  it('gated notifyTyping über die Einstellung', async () => {
    setChatPreferences({ typingSend: false });
    const { result } = renderHook(() => useConversation('conv'));
    await waitFor(() => expect(result.current.ready).toBe(true));

    act(() => result.current.notifyTyping());
    expect(h.sendTyping).not.toHaveBeenCalled();

    act(() => {
      setChatPreferences({ typingSend: true });
    });
    act(() => result.current.notifyTyping());
    expect(h.sendTyping).toHaveBeenCalledWith('conv', 'start');
  });

  it('blendet eingegangene Tippindikatoren bei typingShow=aus aus', async () => {
    setChatPreferences({ typingShow: true });
    const { result } = renderHook(() => useConversation('conv'));
    await waitFor(() => expect(result.current.ready).toBe(true));

    await act(async () => {
      await waitFor(() => expect(h.listeners.size).toBe(1));
      for (const listener of h.listeners) {
        listener({ type: 'typing', conversationId: 'conv', userId: 'other', state: 'start' });
      }
    });
    await waitFor(() => expect(result.current.typingUsers).toContain('other'));

    act(() => {
      setChatPreferences({ typingShow: false });
    });
    expect(result.current.typingUsers).toEqual([]);

    act(() => {
      setChatPreferences({ typingShow: true });
    });
    expect(result.current.typingUsers).toContain('other');
  });
});
