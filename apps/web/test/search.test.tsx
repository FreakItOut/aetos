// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConversationSummary } from '@nexus/protocol';
import { ConversationList } from '../src/chat/ConversationList';
import { MessageSearchBar } from '../src/chat/MessageSearchBar';
import { highlightSegments, matchingMessageIds } from '../src/chat/messageSearch';
import type { ChatMessageView } from '../src/chat/messageModel';

function conversation(overrides: Partial<ConversationSummary>): ConversationSummary {
  return {
    id: 'c1',
    kind: 'dm',
    title: null,
    e2eeMode: 'ratchet',
    keyEpoch: 0,
    createdAt: '2026-01-01T10:00:00.000Z',
    members: [
      {
        userId: 'me',
        handle: 'me',
        displayName: 'Ich',
        role: 'member',
        joinedAt: '2026-01-01T10:00:00.000Z',
      },
      {
        userId: 'u1',
        handle: 'alice',
        displayName: 'Alice',
        role: 'member',
        joinedAt: '2026-01-01T10:00:00.000Z',
      },
    ],
    lastMessage: {
      seq: 3,
      senderUserId: 'u1',
      kind: 'text',
      createdAt: '2026-01-01T10:05:00.000Z',
    },
    lastReadSeq: 0,
    unreadCount: 0,
    ...overrides,
  } as ConversationSummary;
}

function message(id: string, body: string): ChatMessageView {
  return {
    id,
    seq: 1,
    clientId: null,
    senderUserId: 'u1',
    senderDeviceId: 'd1',
    kind: 'text',
    createdAt: '2026-01-01T10:00:00.000Z',
    editedAt: null,
    body,
    status: 'sent',
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Nachrichtensuche', () => {
  it('Trefferzähler zeigt „3 von 12"', () => {
    render(
      <MessageSearchBar
        query="projekt"
        total={12}
        currentIndex={2}
        onChange={vi.fn()}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('message-search-count').textContent).toBe('3 von 12');
  });

  it('Leerzustand im Trefferzähler', () => {
    render(
      <MessageSearchBar
        query="nichts"
        total={0}
        currentIndex={0}
        onChange={vi.fn()}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('message-search-count').textContent).toBe('0 Treffer');
  });

  it('findet Treffer case-insensitiv im entschlüsselten Verlauf', () => {
    const messages = [
      message('m1', 'Hallo Projekt'),
      message('m2', 'anderes'),
      message('m3', 'PROJEKT fertig'),
    ];
    expect(matchingMessageIds(messages, 'projekt')).toEqual(['m1', 'm3']);
    expect(matchingMessageIds(messages, '  ')).toEqual([]);
  });

  it('zerlegt Text für die Hervorhebung in Segmente', () => {
    const segments = highlightSegments('Hallo Projekt, Projekt!', 'projekt');
    expect(segments.filter((segment) => segment.match).map((segment) => segment.text)).toEqual([
      'Projekt',
      'Projekt',
    ]);
    expect(segments.map((segment) => segment.text).join('')).toBe('Hallo Projekt, Projekt!');
  });
});

describe('Konversationsliste Suche', () => {
  it('filtert nach Titel und zeigt den Leerzustand', async () => {
    const conversations = [
      conversation({ id: 'c1', title: 'Projekt Alpha' }),
      conversation({
        id: 'c2',
        title: 'Familie',
        members: [
          {
            userId: 'me',
            handle: 'me',
            displayName: 'Ich',
            role: 'member',
            joinedAt: '2026-01-01T10:00:00.000Z',
          },
          {
            userId: 'u2',
            handle: 'bob',
            displayName: 'Bob',
            role: 'member',
            joinedAt: '2026-01-01T10:00:00.000Z',
          },
        ],
      }),
    ];
    render(
      <ConversationList
        conversations={conversations}
        selectedId={null}
        myUserId="me"
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByText('Projekt Alpha')).toBeTruthy();
    expect(screen.getByText('Familie')).toBeTruthy();

    fireEvent.change(screen.getByTestId('conversation-search'), { target: { value: 'alpha' } });
    await waitFor(() => expect(screen.queryByText('Familie')).toBeNull());
    expect(screen.getByText('Projekt Alpha')).toBeTruthy();

    fireEvent.change(screen.getByTestId('conversation-search'), { target: { value: 'zzz' } });
    await waitFor(() => expect(screen.getByText('Keine Treffer')).toBeTruthy());

    fireEvent.click(screen.getByTestId('conversation-search-clear'));
    await waitFor(() => expect(screen.getByText('Familie')).toBeTruthy());
  });
});
