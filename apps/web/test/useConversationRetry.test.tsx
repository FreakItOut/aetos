// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ChatMessage } from '@nexus/protocol';

const h = vi.hoisted(() => {
  const listeners = new Set<(message: unknown) => void>();
  const decrypt = vi.fn();
  return {
    listeners,
    decrypt,
    // Stabile E2EE-Instanz (sonst Endlosschleife in Effects/Deps).
    e2ee: { decryptMessage: decrypt },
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

// Stabile Referenzen — sonst triggern neue Objekte bei jedem Render die Effekte.
vi.mock('../src/hooks/useChat', () => ({
  useChat: () => ({
    conversations: h.conversations,
    subscribeEvents: h.subscribeEvents,
    readState: h.readState,
    markConversationRead: h.markConversationRead,
    myUserId: '22222222-2222-4222-8222-222222222222',
    socketStatus: 'open',
    sendTyping: h.sendTyping,
  }),
}));

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({ e2ee: h.e2ee }),
}));

vi.mock('../src/lib/client', () => ({
  apiClient: {
    listMessages: vi.fn(async () => ({ messages: [], hasMore: false })),
    getConversation: vi.fn(async () => null),
    conversationDevices: vi.fn(async () => []),
    sendMessage: vi.fn(),
    markRead: vi.fn(async () => undefined),
  },
}));

import { useConversation } from '../src/hooks/useConversation';
import { waitForAssertion } from './helpers/timing';

function control(id: string, seq: number): ChatMessage {
  return {
    id,
    seq,
    conversationId: 'conv',
    senderUserId: '22222222-2222-4222-8222-222222222222',
    senderDeviceId: '33333333-3333-4333-8333-333333333333',
    kind: 'control',
    replyToMessageId: null,
    threadRootId: null,
    createdAt: '2026-11-27T10:00:00.000Z',
    editedAt: null,
    attachmentIds: [],
    envelope: null,
  };
}

const callKeyMessage = control('call-key-1', 5);
const distributionMessage = control('distribution-1', 4);

beforeEach(() => {
  h.listeners.clear();
  h.decrypt.mockReset();
  h.conversations = [{ id: 'conv', kind: 'group', keyEpoch: 0, title: null, members: [], lastMessage: null }];
});

afterEach(cleanup);

describe('useConversation Control-Retry (call_key nach Distribution)', () => {
  it('merkt undecryptable call_key und entschlüsselt ihn nach key_distribution erneut', async () => {
    let callKeyAttempts = 0;
    h.decrypt.mockImplementation(async ({ message }: { message: ChatMessage }) => {
      if (message.id === callKeyMessage.id) {
        callKeyAttempts += 1;
        if (callKeyAttempts === 1) {
          return { type: 'undecryptable', message, reason: 'unknown_sender_key' };
        }
        return {
          type: 'call_key',
          message,
          key: 'call-key',
          epoch: 0,
          ownerUserId: '22222222-2222-4222-8222-222222222222',
          expiresAt: Date.now() + 60_000,
        };
      }
      if (message.id === distributionMessage.id) {
        return { type: 'key_distribution', message, groupId: 'conv|device', epoch: 0 };
      }
      throw new Error(`unerwartete Nachricht ${message.id}`);
    });

    renderHook(() => useConversation('conv'));
    await act(async () => {
      await waitForAssertion(() => expect(h.listeners.size).toBe(1));
    });

    const emit = (message: ChatMessage): void => {
      for (const listener of h.listeners) {
        listener({ type: 'msg.new', conversationId: 'conv', message });
      }
    };

    // call_key zuerst → unknown_sender_key, wird gemerkt (kein sichtbarer Fehler).
    await act(async () => {
      emit(callKeyMessage);
      await waitForAssertion(() => expect(callKeyAttempts).toBe(1));
    });

    // key_distribution danach → Retry des gemerkten call_key.
    await act(async () => {
      emit(distributionMessage);
      await waitForAssertion(() => expect(callKeyAttempts).toBe(2));
    });

    expect(h.decrypt).toHaveBeenCalledWith(
      expect.objectContaining({ message: distributionMessage }),
    );
  });
});
