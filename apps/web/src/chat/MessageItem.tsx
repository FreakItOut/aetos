import { lazy, Suspense, type ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { Button } from '../components/ui';
import { PencilIcon, ReplyIcon, SmileIcon, TrashIcon } from '../components/icons';
import { FileAttachment } from './FileAttachment';
import { ReactionBar } from './ReactionBar';
import { highlightSegments, messageMatchesQuery } from './messageSearch';
import { formatMessageTime } from './timeFormat';
import type { ChatMessageView, ReactionSummary } from './messageModel';
import { useI18n } from '../i18n/I18nProvider';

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
  highlighted = false,
  onReply,
  onJumpToMessage,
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
  /** Kurzzeitig hervorgehoben (Sprung zur Originalnachricht). */
  highlighted?: boolean | undefined;
  onReply: (message: ChatMessageView) => void;
  /** Klick auf den Zitat-Block: zur Originalnachricht springen. */
  onJumpToMessage: (messageId: string) => void;
  onToggleReaction: (targetMessageId: string, emoji: string, action: 'add' | 'remove') => void;
  onEdit: (message: ChatMessageView) => void;
  onDelete: (message: ChatMessageView) => void;
  onRetry: (clientId: string) => void;
}): ReactNode {
  const { language, t } = useI18n();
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
          {t('chat.message.undecryptable')}
          <span className="mt-0.5 block text-[10px] text-amber-200/50">
            {t('chat.message.reason', { reason: message.undecryptable.reason })}
          </span>
        </div>
      </div>
    );
  }

  const quotedSender = quotedMessage ? memberName(quotedMessage.senderUserId) : null;

  return (
    <div
      className={`group flex flex-col ${own ? 'items-end' : 'items-start'} ${highlighted ? 'message-highlight rounded-xl ring-1 ring-[var(--nx-accent-border)]' : ''}`}
      data-highlighted={highlighted ? 'true' : undefined}
    >
      {!own ? (
        <p className="mb-0.5 px-1 text-[11px] font-medium text-nx-muted">{senderName}</p>
      ) : null}

      <div
        className={`flex max-w-[90%] items-end gap-1 sm:max-w-[80%] ${own ? 'flex-row-reverse' : 'flex-row'}`}
      >
        <div
          className={`relative rounded-2xl px-3 py-2 ring-1 ${
            own
              ? 'rounded-br-md bg-[var(--nx-accent-soft)] text-nx-text ring-[var(--nx-accent-border)]'
              : 'rounded-bl-md bg-nx-surface-2 text-nx-text ring-nx-border'
          } ${failed ? 'ring-rose-400/60' : ''}`}
        >
          {quotedMessage ? (
            <button
              type="button"
              data-testid="reply-jump"
              onClick={() => onJumpToMessage(quotedMessage.id)}
              aria-label={t('chat.message.jumpOriginalAria', {
                name: quotedSender ?? t('common.unknown'),
              })}
              title={t('chat.message.jumpOriginal')}
              className="focus-ring mb-1.5 block w-full rounded-lg border-l-2 border-[var(--nx-accent-border)] bg-black/20 px-2 py-1 text-left text-xs text-nx-muted transition hover:bg-black/30"
            >
              <p className="font-medium text-nx-text/90">{quotedSender}</p>
              <p className="line-clamp-2">
                {quotedMessage.deleted === true
                  ? t('chat.message.deleted')
                  : (quotedMessage.body ??
                    (quotedMessage.kind === 'file' ? t('chat.message.attachment') : ''))}
              </p>
            </button>
          ) : message.replyToMessageId !== undefined && message.replyToMessageId !== null ? (
            <button
              type="button"
              data-testid="reply-jump"
              onClick={() => onJumpToMessage(message.replyToMessageId ?? '')}
              aria-label={t('chat.message.originalNotLoadedAria')}
              title={t('chat.message.originalNotLoadedTitle')}
              className="focus-ring mb-1.5 block w-full rounded-lg border-l-2 border-nx-border-strong bg-black/20 px-2 py-1 text-left text-xs text-nx-muted transition hover:bg-black/30"
            >
              {t('chat.message.replyNotLoaded')}
            </button>
          ) : null}

          {message.deleted === true ? (
            <p className="italic text-nx-faint">{t('chat.message.deleted')}</p>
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
                              ? 'rounded bg-[var(--nx-accent)] px-0.5 font-medium text-[var(--nx-accent-contrast)] ring-2 ring-[var(--nx-accent-border)]'
                              : 'rounded bg-nx-accent-soft px-0.5 text-nx-text'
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
                <p className="mt-1 text-xs text-nx-muted">
                  {searchQuery !== '' && messageMatchesQuery(message, searchQuery)
                    ? highlightSegments(message.caption, searchQuery).map((segment, index) =>
                        segment.match ? (
                          <mark
                            key={index}
                            className="rounded bg-nx-accent-soft px-0.5 text-nx-text"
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

          <div className="mt-1 flex items-center gap-1.5 text-[10px] text-nx-faint">
            <span className="tabular-nums">
              {formatMessageTime(message.createdAt, language)}
            </span>
            {message.editedAt !== null && message.deleted !== true ? (
              <span>{t('chat.message.edited')}</span>
            ) : null}
            {own && !message.local ? (
              <span className="text-nx-muted">{readReceipt ?? t('chat.receipt.sent')}</span>
            ) : null}
            {sending ? <span>{t('chat.message.sending')}</span> : null}
          </div>
        </div>

        {/* Hover-Aktionen */}
        <div
          className={`flex items-center gap-0.5 pb-1 transition-opacity duration-150 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100`}
        >
          <Button
            variant="subtle"
            type="button"
            className="nx-btn-xs"
            title={t('chat.message.reply')}
            aria-label={t('chat.message.replyAria')}
            onClick={() => onReply(message)}
          >
            <ReplyIcon size={14} />
          </Button>
          <Button
            variant="subtle"
            type="button"
            className="nx-btn-xs"
            title={t('chat.message.react')}
            aria-label={t('chat.message.reactAria')}
            onClick={() => onToggleReaction(message.id, '👍', 'add')}
          >
            <SmileIcon size={14} />
          </Button>
          {own && message.kind === 'text' && message.deleted !== true ? (
            <Button
              variant="subtle"
              type="button"
              className="nx-btn-xs"
              title={t('chat.message.edit')}
              aria-label={t('chat.message.editAria')}
              onClick={() => onEdit(message)}
            >
              <PencilIcon size={14} />
            </Button>
          ) : null}
          {own && message.deleted !== true ? (
            <Button
              variant="subtle"
              type="button"
              className="nx-btn-xs"
              title={t('chat.message.delete')}
              aria-label={t('chat.message.deleteAria')}
              onClick={() => onDelete(message)}
            >
              <TrashIcon size={14} />
            </Button>
          ) : null}
        </div>
      </div>

      <div className={`max-w-[90%] sm:max-w-[80%] ${own ? 'pr-1' : 'pl-1'}`}>
        <ReactionBar
          reactions={reactions}
          onToggle={(emoji, action) => onToggleReaction(message.id, emoji, action)}
        />
      </div>

      {failed ? (
        <div className="mt-1 flex items-center gap-2 text-xs text-rose-300">
          <span>{t('chat.message.notSent')}</span>
          {message.clientId !== null ? (
            <Button
              variant="danger"
              className="px-2 py-1 text-xs"
              onClick={() => onRetry(message.clientId ?? '')}
            >
              {t('chat.message.resend')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
