// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ConversationSummary } from '@nexus/protocol';
import { MessageList } from '../src/chat/MessageList';
import type { ChatMessageView } from '../src/chat/messageModel';

function conversation(): ConversationSummary {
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
    ],
    lastMessage: null,
    lastReadSeq: 99,
    unreadCount: 0,
  } as ConversationSummary;
}

function queuedMessage(): ChatMessageView {
  return {
    id: 'local:c1',
    seq: Number.MAX_SAFE_INTEGER,
    clientId: 'c1',
    senderUserId: 'me',
    senderDeviceId: 'd1',
    kind: 'text',
    createdAt: '2026-01-01T10:00:00.000Z',
    editedAt: null,
    body: 'wartet',
    status: 'queued',
    local: true,
  };
}

afterEach(cleanup);

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

beforeEach(() => {
  // jsdom kennt `scrollIntoView` nicht; MessageList scrollt ans Ende.
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

describe('Outbox in der Nachrichtenliste', () => {
  it('zeigt beim Warten ein Uhr-Symbol statt eines Fehlers', () => {
    render(
      <MessageList
        messages={[queuedMessage()]}
        conversation={conversation()}
        myUserId="me"
        loading={false}
        hasMore={false}
        loadingOlder={false}
        onLoadOlder={vi.fn()}
        reactionsFor={() => []}
        readByUser={{}}
        onReply={vi.fn()}
        onToggleReaction={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByTestId('message-queued')).toBeTruthy();
    expect(screen.queryByText('Nicht gesendet')).toBeNull();
    expect(screen.queryByText('Erneut senden')).toBeNull();
  });
});
