// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ConversationSummary } from '@nexus/protocol';
import { ConversationList } from '../src/chat/ConversationList';
import { recordMentionSeqs, resetMentionStore } from '../src/chat/mentionStore';

function conversation(
  id: string,
  title: string,
  overrides: Partial<ConversationSummary> = {},
): ConversationSummary {
  return {
    id,
    kind: 'group',
    title,
    e2eeMode: 'ratchet',
    keyEpoch: 0,
    createdAt: '2026-12-04T10:00:00.000Z',
    members: [
      {
        userId: 'me',
        handle: 'me',
        displayName: 'Ich',
        role: 'member',
        joinedAt: '2026-12-04T10:00:00.000Z',
      },
      {
        userId: 'u1',
        handle: 'alice',
        displayName: 'Alice',
        role: 'member',
        joinedAt: '2026-12-04T10:00:00.000Z',
      },
    ],
    lastMessage: {
      seq: 5,
      senderUserId: 'u1',
      kind: 'text',
      createdAt: '2026-12-04T10:00:00.000Z',
    },
    lastReadSeq: 0,
    unreadCount: 0,
    favorite: false,
    archived: false,
    ...overrides,
  } as ConversationSummary;
}

const conversations = [
  conversation('c1', 'Favorit', { favorite: true }),
  conversation('c2', 'Normal'),
  conversation('c3', 'Alt', { archived: true }),
];

const onSelect = vi.fn();
const onToggleFavorite = vi.fn();
const onToggleArchive = vi.fn();

function renderList(): void {
  render(
    <ConversationList
      conversations={conversations}
      selectedId={null}
      myUserId="me"
      onSelect={onSelect}
      onToggleFavorite={onToggleFavorite}
      onToggleArchive={onToggleArchive}
    />,
  );
}

afterEach(() => {
  cleanup();
  resetMentionStore();
  vi.clearAllMocks();
});

describe('Chat-Organisation in der Liste', () => {
  it('blendet archivierte Chats standardmäßig aus', () => {
    renderList();
    expect(screen.getByText('Favorit')).toBeTruthy();
    expect(screen.getByText('Normal')).toBeTruthy();
    expect(screen.queryByText('Alt')).toBeNull();
  });

  it('filtert Favoriten und schaltet den Stern ohne Hover', () => {
    renderList();
    fireEvent.click(screen.getByTestId('conversation-filter-favorites'));
    expect(screen.getByText('Favorit')).toBeTruthy();
    expect(screen.queryByText('Normal')).toBeNull();

    fireEvent.click(screen.getAllByTestId('conversation-favorite')[0]!);
    expect(onToggleFavorite).toHaveBeenCalledWith('c1', false);
  });

  it('zeigt das Archiv und stellt Chats wieder her', () => {
    renderList();
    fireEvent.click(screen.getByTestId('conversation-filter-archived'));
    expect(screen.getByText('Alt')).toBeTruthy();
    expect(screen.queryByText('Normal')).toBeNull();

    fireEvent.click(screen.getByTestId('conversation-archive'));
    expect(onToggleArchive).toHaveBeenCalledWith('c3', false);
  });

  it('filtert ungelesene Erwähnungen und zeigt das Badge', () => {
    recordMentionSeqs('c2', [4]);
    renderList();
    fireEvent.click(screen.getByTestId('conversation-filter-mentions'));
    expect(screen.getByText('Normal')).toBeTruthy();
    expect(screen.getByTestId('conversation-mention-badge').textContent).toContain('@1');
    expect(screen.queryByText('Favorit')).toBeNull();
  });
});
