// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ConversationSummary } from '@nexus/protocol';
import type { ChatMessageView } from '../src/chat/messageModel';

// Lazy-Chunk „nicht im Cache" (offline): der dynamische Import scheitert.
vi.mock('../src/chat/MessageMarkdown', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({ e2ee: null }),
}));

import { MessageList } from '../src/chat/MessageList';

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

function message(): ChatMessageView {
  return {
    id: 'm1',
    seq: 1,
    clientId: null,
    senderUserId: 'me',
    senderDeviceId: 'd1',
    kind: 'text',
    createdAt: '2026-01-01T10:00:00.000Z',
    editedAt: null,
    body: '**fett** bleibt lesbar',
    status: 'sent',
  };
}

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

describe('Lazy-Markdown offline', () => {
  it('fällt auf Klartext zurück statt zu crashen (Chunk-Fehler)', async () => {
    render(
      <MessageList
        messages={[message()]}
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

    // Kein Crash: die Nachricht ist sichtbar.
    await waitFor(() =>
      expect(screen.getByTestId('message-markdown-fallback').textContent).toContain(
        'bleibt lesbar',
      ),
    );
  });
});
