import { lazy, Suspense, type ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { Button } from '../components/ui';
import { FileAttachment } from './FileAttachment';
import { ReactionBar } from './ReactionBar';
import { highlightSegments, messageMatchesQuery } from './messageSearch';
import { formatMessageTime } from './timeFormat';
import type { ChatMessageView, ReactionSummary } from './messageModel';

/** Markdown/Syntax-Highlighting erst bei der ersten Nachricht laden (kleinerer Entry). */
const MessageMarkdown = lazy(() =>
  import('./MessageMarkdown').then((module) => ({ default: module.MessageMarkdown })),
);

export function MessageItem({
  message,
  own,
  senderName,
  conversation,
  quotedMessage,
  reactions,
  readReceipt,
  highlightQuery = '',
  highlightActive = false,
  onReply,
  onToggleReaction,
  onEdit,
  onDelete,
  onRetry,
}: {
  message: ChatMessageView;
  own: boolean;
  senderName: string;
  conversation: ConversationSummary | null;
  quotedMessage: ChatMessageView | null;
  reactions: ReactionSummary[];
  readReceipt?: string | undefined;
  /** Aktive Nachrichtensuche: Treffer im Klartext hervorheben. */
  highlightQuery?: string | undefined;
  /** Ist diese Nachricht der aktuell angesprungene Treffer? */
  highlightActive?: boolean | undefined;
  onReply: (message: ChatMessageView) => void;
  onToggleReaction: (targetMessageId: string, emoji: string, action: 'add' | 'remove') => void;
  onEdit: (message: ChatMessageView) => void;
  onDelete: (message: ChatMessageView) => void;
  onRetry: (clientId: string) => void;
}): ReactNode {
  const failed = message.status === 'failed';
  const sending = message.status === 'sending';
  const searchQuery = highlightQuery.trim();
  const searchHit = searchQuery !== '' && messageMatchesQuery(message, searchQuery);
  const memberName = (userId: string): string =>
    conversation?.members.find((m) => m.userId === userId)?.displayName ?? senderName;

  // Undecryptable → dezente Karte, nie Absturz.
  if (message.undecryptable !== undefined) {
    return (
      <div className={`flex ${own ? 'justify-end' : 'justify-start'}`}>
        <div
          className="max-w-[80%] rounded-xl border border-amber-400/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-200/90"
          title={message.undecryptable.reason}
        >
          🔒 Nachricht kann nicht entschlüsselt werden
          <span className="mt-0.5 block text-[10px] text-amber-200/50">
            Grund: {message.undecryptable.reason}
          </span>
        </div>
      </div>
    );
  }

  const quotedSender = quotedMessage ? memberName(quotedMessage.senderUserId) : null;

  return (
    <div className={`group flex flex-col ${own ? 'items-end' : 'items-start'}`}>
      {!own ? (
        <p className="mb-0.5 px-1 text-[11px] font-medium text-zinc-400">{senderName}</p>
      ) : null}

      <div
        className={`flex max-w-[88%] items-end gap-1.5 sm:max-w-[78%] ${own ? 'flex-row-reverse' : 'flex-row'}`}
      >
        <div
          className={`relative rounded-2xl px-3 py-2 ring-1 ${
            own
              ? 'rounded-br-md bg-indigo-500/20 text-zinc-50 ring-indigo-400/10'
              : 'rounded-bl-md bg-white/[0.06] text-zinc-100 ring-white/5'
          } ${failed ? 'ring-rose-400/50' : ''}`}
        >
          {quotedMessage ? (
            <div className="mb-1.5 rounded-lg border-l-2 border-indigo-400/60 bg-black/20 px-2 py-1 text-xs text-zinc-400">
              <p className="font-medium text-zinc-300">{quotedSender}</p>
              <p className="line-clamp-2">
                {quotedMessage.deleted === true
                  ? 'Nachricht gelöscht'
                  : (quotedMessage.body ?? (quotedMessage.kind === 'file' ? '📎 Anhang' : ''))}
              </p>
            </div>
          ) : null}

          {message.deleted === true ? (
            <p className="italic text-zinc-500">Nachricht gelöscht</p>
          ) : (
            <>
              {message.body !== undefined && message.body !== '' ? (
                searchHit ? (
                  <p
                    data-testid="message-search-hit"
                    data-search-active={highlightActive ? 'true' : 'false'}
                    className="break-words whitespace-pre-wrap"
                  >
                    {highlightSegments(message.body, searchQuery).map((segment, index) =>
                      segment.match ? (
                        <mark
                          key={index}
                          className={
                            highlightActive
                              ? 'rounded bg-indigo-300 px-0.5 font-medium text-zinc-950 ring-2 ring-indigo-200/80'
                              : 'rounded bg-indigo-500/40 px-0.5 text-zinc-50'
                          }
                        >
                          {segment.text}
                        </mark>
                      ) : (
                        <span key={index}>{segment.text}</span>
                      ),
                    )}
                  </p>
                ) : (
                  <Suspense
                    fallback={<p className="whitespace-pre-wrap break-words">{message.body}</p>}
                  >
                    <MessageMarkdown content={message.body} />
                  </Suspense>
                )
              ) : null}
              {message.kind === 'file' && message.attachments !== undefined
                ? message.attachments.map((attachment) => (
                    <FileAttachment key={attachment.attachmentId} reference={attachment} />
                  ))
                : null}
              {message.caption ? (
                <p className="mt-1 text-xs text-zinc-400">
                  {searchQuery !== '' && messageMatchesQuery(message, searchQuery)
                    ? highlightSegments(message.caption, searchQuery).map((segment, index) =>
                        segment.match ? (
                          <mark
                            key={index}
                            className="rounded bg-indigo-500/40 px-0.5 text-zinc-50"
                          >
                            {segment.text}
                          </mark>
                        ) : (
                          <span key={index}>{segment.text}</span>
                        ),
                      )
                    : message.caption}
                </p>
              ) : null}
            </>
          )}

          <div className="mt-1 flex items-center gap-1.5 text-[10px] text-zinc-500">
            <span className="tabular-nums">{formatMessageTime(message.createdAt)}</span>
            {message.editedAt !== null && message.deleted !== true ? (
              <span>· bearbeitet</span>
            ) : null}
            {own && !message.local ? (
              <span className="text-zinc-400/80">{readReceipt ?? 'gesendet'}</span>
            ) : null}
            {sending ? <span>· wird gesendet …</span> : null}
          </div>
        </div>

        {/* Hover-Aktionen */}
        <div
          className={`flex items-center gap-0.5 pb-1 transition-opacity duration-150 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100`}
        >
          <Button
            variant="subtle"
            className="px-1.5 py-1 text-xs"
            title="Antworten"
            onClick={() => onReply(message)}
          >
            ↩
          </Button>
          <Button
            variant="subtle"
            className="px-1.5 py-1 text-xs"
            title="Reagieren"
            onClick={() => onToggleReaction(message.id, '👍', 'add')}
          >
            😊
          </Button>
          {own && message.kind === 'text' && message.deleted !== true ? (
            <Button
              variant="subtle"
              className="px-1.5 py-1 text-xs"
              title="Bearbeiten"
              onClick={() => onEdit(message)}
            >
              ✏️
            </Button>
          ) : null}
          {own && message.deleted !== true ? (
            <Button
              variant="subtle"
              className="px-1.5 py-1 text-xs"
              title="Löschen"
              onClick={() => onDelete(message)}
            >
              🗑️
            </Button>
          ) : null}
        </div>
      </div>

      <div className={`max-w-[88%] sm:max-w-[78%] ${own ? 'pr-1' : 'pl-1'}`}>
        <ReactionBar
          reactions={reactions}
          onToggle={(emoji, action) => onToggleReaction(message.id, emoji, action)}
        />
      </div>

      {failed ? (
        <div className="mt-1 flex items-center gap-2 text-xs text-rose-300">
          <span>Nicht gesendet</span>
          {message.clientId !== null ? (
            <Button
              variant="danger"
              className="px-2 py-1 text-xs"
              onClick={() => onRetry(message.clientId ?? '')}
            >
              Erneut senden
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
