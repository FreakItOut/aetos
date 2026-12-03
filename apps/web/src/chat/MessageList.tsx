import { useEffect, useRef, type ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { Spinner } from '../components/ui';
import { MessageItem } from './MessageItem';
import { formatDayLabel, shouldShowDaySeparator } from './timeFormat';
import type { ChatMessageView, ReactionSummary } from './messageModel';

export function MessageList({
  messages,
  conversation,
  myUserId,
  loading,
  hasMore,
  loadingOlder,
  onLoadOlder,
  reactionsFor,
  readByUser,
  searchQuery = '',
  activeMatchMessageId = null,
  onReply,
  onToggleReaction,
  onEdit,
  onDelete,
  onRetry,
}: {
  messages: ChatMessageView[];
  conversation: ConversationSummary | null;
  myUserId: string | null;
  loading: boolean;
  hasMore: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  reactionsFor: (messageId: string) => ReactionSummary[];
  readByUser: Record<string, number>;
  searchQuery?: string | undefined;
  activeMatchMessageId?: string | null | undefined;
  onReply: (message: ChatMessageView) => void;
  onToggleReaction: (targetMessageId: string, emoji: string, action: 'add' | 'remove') => void;
  onEdit: (message: ChatMessageView) => void;
  onDelete: (message: ChatMessageView) => void;
  onRetry: (clientId: string) => void;
}): ReactNode {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const lastCountRef = useRef(0);

  // Ans Ende scrollen, wenn neue Nachrichten kommen (nicht beim Laden älterer).
  useEffect(() => {
    const count = messages.length;
    if (count > lastCountRef.current) {
      // Während einer aktiven Suche nicht ans Ende springen.
      if (searchQuery.trim() === '') bottomRef.current?.scrollIntoView({ block: 'end' });
    }
    lastCountRef.current = count;
  }, [messages, searchQuery]);

  // Aktiven Suchtreffer in den sichtbaren Bereich holen.
  useEffect(() => {
    if (activeMatchMessageId === null) return;
    const container = scrollRef.current;
    if (container === null) return;
    const target = container.querySelector<HTMLElement>(
      `[data-message-id="${activeMatchMessageId.replace(/"/g, '\\"')}"]`,
    );
    if (target === null) return;
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
  }, [activeMatchMessageId]);

  const byId = new Map(messages.map((m) => [m.id, m]));
  const memberName = (userId: string): string =>
    conversation?.members.find((m) => m.userId === userId)?.displayName ?? 'Unbekannt';

  const readReceiptFor = (message: ChatMessageView): string | undefined => {
    if (myUserId === null || message.senderUserId !== myUserId) return undefined;
    const others = conversation?.members.filter((m) => m.userId !== myUserId) ?? [];
    if (others.length === 0) return 'gelesen';
    const readCount = others.filter((m) => (readByUser[m.userId] ?? 0) >= message.seq).length;
    if (readCount === 0) return 'gesendet';
    if (readCount >= others.length) return 'gelesen';
    return `gelesen von ${readCount}/${others.length}`;
  };

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-4"
    >
      {hasMore ? (
        <div className="mb-4 flex justify-center">
          <button
            type="button"
            onClick={onLoadOlder}
            disabled={loadingOlder}
            className="focus-ring rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-zinc-300 transition hover:bg-white/10 disabled:opacity-50"
          >
            {loadingOlder ? <Spinner /> : 'Ältere Nachrichten laden'}
          </button>
        </div>
      ) : null}

      {loading ? (
        <div className="flex justify-center py-10 text-zinc-500">
          <Spinner />
        </div>
      ) : messages.length === 0 ? (
        <div className="mx-auto flex max-w-sm flex-col items-center gap-2 px-4 py-12 text-center">
          <div className="grid size-10 place-items-center rounded-2xl bg-white/5 text-lg ring-1 ring-white/5">
            🔒
          </div>
          <p className="text-sm font-medium text-zinc-300">Noch keine Nachrichten</p>
          <p className="text-xs leading-relaxed text-zinc-500">
            Schreib die erste — sie ist Ende-zu-Ende-verschlüsselt.
          </p>
        </div>
      ) : (
        <ol className="space-y-3">
          {messages.map((message, index) => {
            const previous = index > 0 ? messages[index - 1] : null;
            const showSeparator = shouldShowDaySeparator(
              previous?.createdAt ?? null,
              message.createdAt,
            );
            const quoted =
              message.replyToMessageId !== undefined && message.replyToMessageId !== null
                ? (byId.get(message.replyToMessageId) ?? null)
                : null;
            return (
              <li key={message.id} data-message-id={message.id} className="space-y-3">
                {showSeparator ? (
                  <div className="flex items-center justify-center py-1">
                    <span className="rounded-full border border-white/5 bg-white/5 px-3 py-0.5 text-[11px] font-medium text-zinc-400">
                      {formatDayLabel(message.createdAt)}
                    </span>
                  </div>
                ) : null}
                <MessageItem
                  message={message}
                  own={myUserId !== null && message.senderUserId === myUserId}
                  senderName={memberName(message.senderUserId)}
                  conversation={conversation}
                  quotedMessage={quoted}
                  reactions={reactionsFor(message.id)}
                  readReceipt={readReceiptFor(message)}
                  highlightQuery={searchQuery}
                  highlightActive={activeMatchMessageId === message.id}
                  onReply={onReply}
                  onToggleReaction={onToggleReaction}
                  onEdit={onEdit}
                  onDelete={onDelete}
                  onRetry={onRetry}
                />
              </li>
            );
          })}
        </ol>
      )}
      <div ref={bottomRef} />
    </div>
  );
}
