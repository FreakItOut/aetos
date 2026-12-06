// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useMessageNotificationActions } from '../src/notifications/useMessageNotificationActions';
import { useUnreadBadge } from '../src/notifications/useUnreadBadge';
import { conversationMuteUntil, resetPreferencesCache } from '../src/lib/preferences';
import { resetUnreadBadgeCache } from '../src/lib/unreadBadge';
import type { ConversationSummary } from '@nexus/protocol';

type Listener = (event: MessageEvent) => void;

const swListeners = new Set<Listener>();

function emitServiceWorkerMessage(payload: unknown): void {
  act(() => {
    for (const listener of swListeners) listener({ data: payload } as MessageEvent);
  });
}

function conversation(overrides: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id: 'c1',
    kind: 'dm',
    title: null,
    e2eeMode: 'ratchet',
    keyEpoch: 0,
    createdAt: '2026-12-01T10:00:00.000Z',
    members: [],
    lastMessage: {
      seq: 5,
      senderUserId: 'other',
      kind: 'text',
      createdAt: '2026-12-01T10:05:00.000Z',
    },
    lastReadSeq: 0,
    unreadCount: 2,
    favorite: false,
    archived: false,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  resetPreferencesCache();
  resetUnreadBadgeCache();
  document.title = 'Aetos';
  document.head.innerHTML = '<link rel="icon" href="/favicon.svg" type="image/svg+xml" />';
  swListeners.clear();
  // jsdom: Fokus ohne echte Fenster-API, Canvas ohne 2D-Kontext.
  vi.spyOn(window, 'focus').mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      addEventListener: (type: string, listener: Listener) => {
        if (type === 'message') swListeners.add(listener);
      },
      removeEventListener: (type: string, listener: Listener) => {
        if (type === 'message') swListeners.delete(listener);
      },
    },
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  resetPreferencesCache();
  resetUnreadBadgeCache();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('Nachrichten-Benachrichtigung: Aktionen im Client', () => {
  it('open öffnet die Konversation und fokussiert den Composer', () => {
    const textarea = document.createElement('textarea');
    textarea.setAttribute('data-testid', 'message-input');
    document.body.appendChild(textarea);
    const focus = vi.spyOn(textarea, 'focus');
    const onOpen = vi.fn();

    renderHook(() => useMessageNotificationActions({ onOpenConversation: onOpen }));

    emitServiceWorkerMessage({
      type: 'notification-action',
      action: 'open',
      data: { type: 'message', conversationId: 'c7' },
    });

    expect(onOpen).toHaveBeenCalledWith('c7');
    expect(focus).toHaveBeenCalled();
  });

  it('reiner Klick öffnet ebenfalls die Konversation', () => {
    const onOpen = vi.fn();
    renderHook(() => useMessageNotificationActions({ onOpenConversation: onOpen }));

    emitServiceWorkerMessage({
      type: 'notification-click',
      data: { type: 'message', conversationId: 'c8' },
    });

    expect(onOpen).toHaveBeenCalledWith('c8');
  });

  it('mute schaltet den Chat 1 h stumm und meldet die ID', () => {
    const onOpen = vi.fn();
    const onMuted = vi.fn();
    const now = Date.now();

    renderHook(() => useMessageNotificationActions({ onOpenConversation: onOpen, onMuted }));

    emitServiceWorkerMessage({
      type: 'notification-action',
      action: 'mute',
      data: { type: 'message', conversationId: 'c11' },
    });

    expect(onMuted).toHaveBeenCalledWith('c11');
    expect(onOpen).not.toHaveBeenCalled();
    const until = conversationMuteUntil('c11', undefined, now + 1000);
    expect(typeof until).toBe('number');
  });

  it('Anruf-Aktionen werden hier nicht verarbeitet', () => {
    const onOpen = vi.fn();
    renderHook(() => useMessageNotificationActions({ onOpenConversation: onOpen }));

    emitServiceWorkerMessage({
      type: 'notification-action',
      action: 'accept',
      data: { type: 'call', callId: 'call-1', conversationId: 'c1' },
    });

    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe('Ungelesen-Badge im Chat', () => {
  it('setzt den Titel aus Konversationen und räumt bei 0 auf', () => {
    const { rerender } = renderHook(
      (props: { unreadCount: number }) =>
        useUnreadBadge({
          conversations: [conversation({ unreadCount: props.unreadCount })],
          myUserId: 'me',
          readState: { c1: { me: 3 } },
          enabled: true,
        }),
      { initialProps: { unreadCount: 2 } },
    );

    expect(document.title).toBe('(2) Aetos');

    rerender({ unreadCount: 0 });
    expect(document.title).toBe('Aetos');
  });

  it('beachtet die Einstellung sofort', () => {
    const { rerender } = renderHook(
      (props: { enabled: boolean }) =>
        useUnreadBadge({
          conversations: [conversation()],
          myUserId: 'me',
          readState: {},
          enabled: props.enabled,
        }),
      { initialProps: { enabled: true } },
    );

    expect(document.title).toBe('(2) Aetos');
    rerender({ enabled: false });
    expect(document.title).toBe('Aetos');
  });
});
