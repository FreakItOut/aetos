// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ConversationPin, WsServerMessage } from '@nexus/protocol';

const mocks = vi.hoisted(() => ({
  getConversationPins: vi.fn(),
  pinMessage: vi.fn(),
  unpinMessage: vi.fn(),
}));

vi.mock('../src/lib/client', () => ({
  apiClient: {
    getConversationPins: mocks.getConversationPins,
    pinMessage: mocks.pinMessage,
    unpinMessage: mocks.unpinMessage,
  },
}));

import { usePins } from '../src/hooks/usePins';

const listeners = new Set<(message: WsServerMessage) => void>();
const subscribeEvents = (listener: (message: WsServerMessage) => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function pin(messageId: string): ConversationPin {
  return {
    messageId,
    pinnedByUserId: 'u1',
    createdAt: '2026-12-04T10:00:00.000Z',
  };
}

beforeEach(() => {
  listeners.clear();
  mocks.getConversationPins.mockReset();
  mocks.pinMessage.mockReset();
  mocks.unpinMessage.mockReset();
  mocks.pinMessage.mockResolvedValue({ pinned: true });
  mocks.unpinMessage.mockResolvedValue({ pinned: false });
});

afterEach(cleanup);

describe('usePins', () => {
  it('lädt Pins und pinnt/entpinnt über die API', async () => {
    let current: ConversationPin[] = [];
    mocks.getConversationPins.mockImplementation(async () => current);
    const { result } = renderHook(() => usePins('c1', subscribeEvents));

    await waitFor(() => expect(result.current.pins).toEqual([]));

    current = [pin('m1')];
    await act(async () => {
      await result.current.togglePin('m1', false);
    });
    expect(mocks.pinMessage).toHaveBeenCalledWith('c1', 'm1');
    expect(result.current.pins).toEqual([pin('m1')]);
    expect(result.current.pinnedIds).toEqual(['m1']);

    current = [];
    await act(async () => {
      await result.current.togglePin('m1', true);
    });
    expect(mocks.unpinMessage).toHaveBeenCalledWith('c1', 'm1');
    expect(result.current.pins).toEqual([]);
  });

  it('aktualisiert die Liste bei conversation.pins.updated', async () => {
    mocks.getConversationPins.mockResolvedValue([]);
    renderHook(() => usePins('c1', subscribeEvents));

    await waitFor(() => expect(mocks.getConversationPins).toHaveBeenCalledTimes(1));

    await act(async () => {
      for (const listener of listeners) {
        listener({
          type: 'conversation.pins.updated',
          conversationId: 'c1',
          messageId: 'm1',
          pinned: true,
        });
      }
    });

    await waitFor(() => expect(mocks.getConversationPins).toHaveBeenCalledTimes(2));
  });

  it('ignoriert Pin-Events anderer Chats und Fehler bleiben sichtbar', async () => {
    mocks.getConversationPins.mockRejectedValue(new Error('kaputt'));
    const { result } = renderHook(() => usePins('c1', subscribeEvents));
    await waitFor(() => expect(result.current.error).toContain('kaputt'));

    const before = mocks.getConversationPins.mock.calls.length;
    await act(async () => {
      for (const listener of listeners) {
        listener({
          type: 'conversation.pins.updated',
          conversationId: 'other',
          messageId: 'm1',
          pinned: true,
        });
      }
    });
    expect(mocks.getConversationPins).toHaveBeenCalledTimes(before);
  });
});
