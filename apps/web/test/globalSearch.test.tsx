// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ChatMessage, ConversationSummary } from '@nexus/protocol';
import type { DecryptedEvent } from '@nexus/sdk';
import { GlobalSearchDialog } from '../src/chat/GlobalSearchDialog';
import { MessageList } from '../src/chat/MessageList';
import {
  buildSearchSnippet,
  globalSearchPerConversationLimit,
  groupSearchHits,
  hitsForMessages,
  runGlobalSearch,
  type GlobalSearchHit,
  type GlobalSearchRunner,
} from '../src/chat/globalSearch';
import type { ChatMessageView } from '../src/chat/messageModel';

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

function conversation(id: string, title: string): ConversationSummary {
  return {
    id,
    kind: 'dm',
    title,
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
    lastMessage: null,
    lastReadSeq: 0,
    unreadCount: 0,
  } as ConversationSummary;
}

function view(id: string, seq: number, body: string, overrides: Partial<ChatMessageView> = {}): ChatMessageView {
  return {
    id,
    seq,
    clientId: null,
    senderUserId: 'u1',
    senderDeviceId: 'd1',
    kind: 'text',
    createdAt: '2026-01-01T10:00:00.000Z',
    editedAt: null,
    body,
    status: 'sent',
    ...overrides,
  };
}

function chatMessage(id: string, conversationId: string, seq: number): ChatMessage {
  return {
    id,
    seq,
    conversationId,
    senderUserId: 'u1',
    senderDeviceId: 'd1',
    kind: 'text',
    replyToMessageId: null,
    threadRootId: null,
    createdAt: `2026-01-01T10:0${seq}:00.000Z`,
    editedAt: null,
    attachmentIds: [],
    envelope: null,
  } as ChatMessage;
}

function textEvent(message: ChatMessage, body: string): DecryptedEvent {
  return { type: 'text', message, body, replyToMessageId: null, clientId: null };
}

function hit(overrides: Partial<GlobalSearchHit> = {}): GlobalSearchHit {
  return {
    messageId: 'm1',
    conversationId: 'c1',
    conversationTitle: 'Projekt Alpha',
    senderUserId: 'u1',
    senderName: 'Alice',
    createdAt: '2026-01-01T10:05:00.000Z',
    seq: 3,
    snippet: buildSearchSnippet('Ein Treffer im Projekt Alpha', 'projekt'),
    ...overrides,
  };
}

describe('Globale Suche: Filter, Snippets, Gruppierung', () => {
  it('liefert nur Texttreffer, case-insensitiv, ohne gelöschte/undecryptable', () => {
    const conversationC1 = conversation('c1', 'Projekt Alpha');
    const messages = [
      view('m1', 1, 'Hallo PROJEKT'),
      view('m2', 2, 'ohne Treffer'),
      view('m3', 3, 'Projekt gelöscht', { deleted: true }),
      view('m4', 4, 'Projekt kaputt', { undecryptable: { reason: 'Kein Envelope' } }),
      view('m5', 5, 'Noch ein Projekt', { kind: 'file', caption: null }),
    ];

    const hits = hitsForMessages(messages, conversationC1, 'me', 'projekt');
    expect(hits.map((entry) => entry.messageId)).toEqual(['m5', 'm1']);
    expect(hits.every((entry) => entry.conversationTitle === 'Projekt Alpha')).toBe(true);
    expect(hits.every((entry) => entry.senderName === 'Alice')).toBe(true);
  });

  it('baut ein einzeiliges Snippet mit Hervorhebung und „…"-Rändern', () => {
    const snippet = buildSearchSnippet(`${'Vorspann '.repeat(30)}Projekt\nAlpha${' Nachspann'.repeat(30)}`, 'projekt', 80);
    expect(snippet.text.includes('\n')).toBe(false);
    expect(snippet.text.startsWith('…')).toBe(true);
    expect(snippet.text.endsWith('…')).toBe(true);
    expect(snippet.segments.map((segment) => segment.text).join('')).toBe(snippet.text);
    expect(snippet.segments.filter((segment) => segment.match).map((segment) => segment.text)).toEqual([
      'Projekt',
    ]);
  });

  it('gruppiert Treffer nach Konversation in Treffer-Reihenfolge', () => {
    const groups = groupSearchHits([
      hit({ messageId: 'm1', conversationId: 'c1', conversationTitle: 'Alpha' }),
      hit({ messageId: 'm2', conversationId: 'c2', conversationTitle: 'Beta' }),
      hit({ messageId: 'm3', conversationId: 'c1', conversationTitle: 'Alpha' }),
    ]);
    expect(groups.map((group) => group.conversationId)).toEqual(['c1', 'c2']);
    expect(groups[0]?.hits.map((entry) => entry.messageId)).toEqual(['m1', 'm3']);
  });

  it('hält den Gesamtdeckel von 2000 Nachrichten ein', () => {
    expect(globalSearchPerConversationLimit(5)).toBe(100);
    expect(globalSearchPerConversationLimit(20)).toBe(100);
    expect(globalSearchPerConversationLimit(50)).toBe(40);
    expect(globalSearchPerConversationLimit(0)).toBe(0);
  });
});

describe('Globale Suche: Suchlauf', () => {
  it('toleriert einen fehlerhaften Chat und liefert die übrigen Treffer', async () => {
    const conversations = [conversation('c1', 'Alpha'), conversation('c2', 'Kaputt'), conversation('c3', 'Gamma')];
    const listMessages = vi.fn(async (input: { conversationId: string }) => {
      if (input.conversationId === 'c2') throw new Error('Netzwerkfehler');
      const message = chatMessage(`m-${input.conversationId}`, input.conversationId, 1);
      return { messages: [message], hasMore: false };
    });
    const decrypt = vi.fn(async (message: ChatMessage) => textEvent(message, 'Ein Projekt-Treffer'));

    const outcome = await runGlobalSearch({
      conversations,
      query: 'projekt',
      myUserId: 'me',
      listMessages,
      decrypt,
      concurrency: 3,
    });

    expect(outcome.hits.map((entry) => entry.conversationId).sort()).toEqual(['c1', 'c3']);
    expect(outcome.failedConversationIds).toEqual(['c2']);
    expect(outcome.scannedConversations).toBe(3);
    expect(outcome.scannedMessages).toBe(2);
    expect(outcome.aborted).toBe(false);
  });

  it('beendet nach Abbruch weitere Fetches', async () => {
    const conversations = Array.from({ length: 6 }, (_, index) =>
      conversation(`c${index}`, `Chat ${index}`),
    );
    const controller = new AbortController();
    const listMessages = vi.fn(async (input: { conversationId: string }) => {
      controller.abort();
      return {
        messages: [chatMessage(`m-${input.conversationId}`, input.conversationId, 1)],
        hasMore: false,
      };
    });
    const decrypt = vi.fn(async (message: ChatMessage) => textEvent(message, 'Projekt'));

    const outcome = await runGlobalSearch({
      conversations,
      query: 'projekt',
      myUserId: 'me',
      listMessages,
      decrypt,
      signal: controller.signal,
      concurrency: 1,
    });

    expect(listMessages).toHaveBeenCalledTimes(1);
    expect(outcome.aborted).toBe(true);
    expect(outcome.hits).toEqual([]);
  });

  it('liefert keinen Treffer, wenn nichts passt', async () => {
    const listMessages = vi.fn(async () => ({
      messages: [chatMessage('m1', 'c1', 1)],
      hasMore: false,
    }));
    const decrypt = vi.fn(async (message: ChatMessage) => textEvent(message, 'völlig anderes'));

    const outcome = await runGlobalSearch({
      conversations: [conversation('c1', 'Alpha')],
      query: 'projekt',
      myUserId: 'me',
      listMessages,
      decrypt,
    });

    expect(outcome.hits).toEqual([]);
    expect(outcome.scannedMessages).toBe(1);
  });
});

describe('Globale Suche: Dialog', () => {
  it('zeigt gruppierte Treffer, Fortschritt und öffnet den Chat per Klick', async () => {
    const search: GlobalSearchRunner = async (options) => {
      const result = [
        hit({ messageId: 'm1', conversationId: 'c1', conversationTitle: 'Alpha' }),
        hit({ messageId: 'm2', conversationId: 'c2', conversationTitle: 'Beta' }),
      ];
      options.onProgress?.({
        conversationsDone: 2,
        conversationsTotal: 2,
        messagesScanned: 8,
        failedConversations: 0,
      });
      options.onResults?.(result);
      return {
        hits: result,
        scannedMessages: 8,
        totalConversations: 2,
        scannedConversations: 2,
        failedConversationIds: [],
        aborted: false,
      };
    };
    const onOpenHit = vi.fn();
    render(
      <GlobalSearchDialog
        conversations={[conversation('c1', 'Alpha'), conversation('c2', 'Beta')]}
        myUserId="me"
        e2ee={null}
        onClose={vi.fn()}
        onOpenHit={onOpenHit}
        search={search}
      />,
    );

    fireEvent.change(screen.getByTestId('global-search-input'), { target: { value: 'projekt' } });
    fireEvent.submit(screen.getByTestId('global-search-input').closest('form') as HTMLFormElement);

    await waitFor(() => expect(screen.getAllByTestId('global-search-group')).toHaveLength(2));
    // Der Abschluss-Status (phase 'done') wird erst im Microtask nach dem
    // `await execute(...)` gesetzt; die Gruppen erscheinen aber schon über
    // `onResults`. Deshalb auf den finalen Statustext warten statt sofort
    // gegen den noch laufenden Zwischenstand zu prüfen.
    await waitFor(() =>
      expect(screen.getByTestId('global-search-progress').textContent).toContain('2 Treffer'),
    );
    expect(screen.getAllByTestId('global-search-snippet')[0]?.querySelector('mark')?.textContent).toBe(
      'Projekt',
    );

    fireEvent.click(screen.getAllByTestId('global-search-hit')[0] as HTMLElement);
    expect(onOpenHit).toHaveBeenCalledWith('c1', 'm1');
  });

  it('Escape schließt den Dialog', () => {
    const onClose = vi.fn();
    render(
      <GlobalSearchDialog
        conversations={[conversation('c1', 'Alpha')]}
        myUserId="me"
        e2ee={null}
        onClose={onClose}
        onOpenHit={vi.fn()}
        search={vi.fn() as unknown as GlobalSearchRunner}
      />,
    );
    fireEvent.keyDown(screen.getByTestId('global-search-dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Abbrechen beendet den laufenden Suchlauf', async () => {
    let aborted = false;
    const search: GlobalSearchRunner = (options) =>
      new Promise((resolve) => {
        options.signal?.addEventListener('abort', () => {
          aborted = true;
          resolve({
            hits: [],
            scannedMessages: 0,
            totalConversations: 1,
            scannedConversations: 0,
            failedConversationIds: [],
            aborted: true,
          });
        });
      });
    render(
      <GlobalSearchDialog
        conversations={[conversation('c1', 'Alpha')]}
        myUserId="me"
        e2ee={null}
        onClose={vi.fn()}
        onOpenHit={vi.fn()}
        search={search}
      />,
    );

    fireEvent.change(screen.getByTestId('global-search-input'), { target: { value: 'projekt' } });
    fireEvent.submit(screen.getByTestId('global-search-input').closest('form') as HTMLFormElement);
    await waitFor(() => expect(screen.getByTestId('global-search-cancel')).toBeTruthy());
    fireEvent.click(screen.getByTestId('global-search-cancel'));

    expect(aborted).toBe(true);
    await waitFor(() =>
      expect(screen.getByTestId('global-search-progress').textContent).toContain('Abgebrochen'),
    );
  });

  it('zeigt bei null Treffern den Leerzustand', async () => {
    const search: GlobalSearchRunner = async (options) => {
      options.onResults?.([]);
      return {
        hits: [],
        scannedMessages: 4,
        totalConversations: 1,
        scannedConversations: 1,
        failedConversationIds: [],
        aborted: false,
      };
    };
    render(
      <GlobalSearchDialog
        conversations={[conversation('c1', 'Alpha')]}
        myUserId="me"
        e2ee={null}
        onClose={vi.fn()}
        onOpenHit={vi.fn()}
        search={search}
      />,
    );

    fireEvent.change(screen.getByTestId('global-search-input'), { target: { value: 'nichts' } });
    fireEvent.submit(screen.getByTestId('global-search-input').closest('form') as HTMLFormElement);

    await waitFor(() => expect(screen.getByTestId('global-search-empty')).toBeTruthy());
    expect(screen.getByTestId('global-search-progress').textContent).toContain('0 Treffer');
  });
});

describe('Globale Suche: Sprung im Verlauf', () => {
  function renderJump(jumpToMessageId: string, onHandled = vi.fn()): ReturnType<typeof vi.fn> {
    HTMLElement.prototype.scrollIntoView = vi.fn() as typeof HTMLElement.prototype.scrollIntoView;

    render(
      <MessageList
        messages={[view('m1', 1, 'Projekt Alpha'), view('m2', 2, 'Anderes')]}
        conversation={conversation('c1', 'Alpha')}
        myUserId="me"
        loading={false}
        hasMore={false}
        loadingOlder={false}
        onLoadOlder={vi.fn()}
        reactionsFor={() => []}
        readByUser={{}}
        jumpToMessageId={jumpToMessageId}
        onJumpToMessageHandled={onHandled}
        onReply={vi.fn()}
        onToggleReaction={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    return onHandled;
  }

  it('springt zur gefundenen Nachricht und meldet den erledigten Sprung', async () => {
    const onHandled = renderJump('m1');
    await waitFor(() => expect(onHandled).toHaveBeenCalledTimes(1));
    expect(
      document.querySelector('[data-message-id="m1"] [data-highlighted="true"]'),
    ).not.toBeNull();
  });

  it('zeigt einen Ladehinweis, wenn die Nachricht nicht geladen ist', async () => {
    const onHandled = renderJump('fehlt');
    const notice = await screen.findByTestId('reply-jump-notice');
    expect(notice.textContent).toContain('nicht geladen');
    await waitFor(() => expect(onHandled).toHaveBeenCalledTimes(1));
  });
});
