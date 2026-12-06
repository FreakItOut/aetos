import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { Button } from '../components/ui';
import { MoreHorizontalIcon, PencilIcon, PinIcon, ReplyIcon, SmileIcon, TrashIcon, ClockIcon } from '../components/icons';
import { FileAttachment } from './FileAttachment';
import { ReactionBar } from './ReactionBar';
import { highlightSegments, messageMatchesQuery } from './messageSearch';
import { formatMessageTime } from './timeFormat';
import type { ChatMessageView, ReactionSummary } from './messageModel';
import { useI18n } from '../i18n/I18nProvider';
import { useCoarsePointer } from '../hooks/useCoarsePointer';
import { displayNameFor, useContacts } from '../lib/contacts';
import { MarkdownFallbackBoundary } from './MarkdownFallbackBoundary';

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
  pinned = false,
  onTogglePin,
  onShowEditHistory,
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
  pinned?: boolean | undefined;
  onTogglePin?: ((message: ChatMessageView, pinned: boolean) => void) | undefined;
  onReply: (message: ChatMessageView) => void;
  /** Klick auf den Zitat-Block: zur Originalnachricht springen. */
  onJumpToMessage: (messageId: string) => void;
  onToggleReaction: (targetMessageId: string, emoji: string, action: 'add' | 'remove') => void;
  onEdit: (message: ChatMessageView) => void;
  onDelete: (message: ChatMessageView) => void;
  onRetry: (clientId: string) => void;
  /** „bearbeitet" ist klickbar → Bearbeitungsverlauf öffnen. */
  onShowEditHistory?: ((message: ChatMessageView) => void) | undefined;
}): ReactNode {
  const { language, t } = useI18n();
  const contacts = useContacts();
  const failed = message.status === 'failed';
  const sending = message.status === 'sending';
  const queued = message.status === 'queued';
  const searchQuery = highlightQuery.trim();
  const searchHit =
    searchQuery !== '' &&
    messageMatchesQuery(message, searchQuery, conversation?.members ?? []);
  const memberName = (userId: string): string => {
    const member = conversation?.members.find((m) => m.userId === userId);
    if (member === undefined) return senderName;
    return displayNameFor(member.handle, member.displayName, contacts);
  };
  const mentionNames = useMemo(
    () =>
      conversation?.members.flatMap((member) => [
        `@${member.handle}`,
        `@${member.displayName}`,
      ]) ?? [],
    [conversation],
  );
  const coarsePointer = useCoarsePointer();
  const [actionsOpen, setActionsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!actionsOpen) return;
    const menu = menuRef.current;
    const items =
      menu !== null ? [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')] : [];
    if (items.length > 0) items[0]?.focus();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setActionsOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (event.key !== 'Tab' || items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (first === undefined || last === undefined) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (menuRef.current?.contains(target) === true) return;
      if (triggerRef.current?.contains(target) === true) return;
      setActionsOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [actionsOpen]);

  // Undecryptable → dezente Karte, nie Absturz.
  if (message.undecryptable !== undefined) {
    return (
      <div className={`flex ${own ? 'justify-end' : 'justify-start'}`}>
        <div
          className="max-w-[80%] rounded-xl border border-nx-warning-border bg-nx-warning-soft px-3 py-2 text-xs text-nx-warning"
          title={message.undecryptable.reason}
        >
          {t('chat.message.undecryptable')}
          <span className="mt-0.5 block text-[10px] text-nx-warning/90">
            {t('chat.message.reason', { reason: message.undecryptable.reason })}
          </span>
        </div>
      </div>
    );
  }

  const quotedSender = quotedMessage ? memberName(quotedMessage.senderUserId) : null;

  function runAction(action: () => void): void {
    setActionsOpen(false);
    action();
  }

  const actions = [
    {
      key: 'reply',
      testId: 'message-action-reply',
      label: t('chat.message.reply'),
      ariaLabel: t('chat.message.replyAria'),
      icon: <ReplyIcon size={14} />,
      onSelect: () => onReply(message),
    },
    {
      key: 'react',
      testId: 'message-action-react',
      label: t('chat.message.react'),
      ariaLabel: t('chat.message.reactAria'),
      icon: <SmileIcon size={14} />,
      onSelect: () => onToggleReaction(message.id, '👍', 'add'),
    },
    ...(onTogglePin !== undefined
      ? [
          {
            key: 'pin',
            testId: 'message-action-pin',
            label: pinned ? t('chat.message.unpin') : t('chat.message.pin'),
            ariaLabel: pinned ? t('chat.message.unpinAria') : t('chat.message.pinAria'),
            icon: <PinIcon size={14} />,
            onSelect: () => onTogglePin(message, pinned),
          },
        ]
      : []),
    ...(own && message.kind === 'text' && message.deleted !== true
      ? [
          {
            key: 'edit',
            testId: 'message-action-edit',
            label: t('chat.message.edit'),
            ariaLabel: t('chat.message.editAria'),
            icon: <PencilIcon size={14} />,
            onSelect: () => onEdit(message),
          },
        ]
      : []),
    ...(own && message.deleted !== true
      ? [
          {
            key: 'delete',
            testId: 'message-action-delete',
            label: t('chat.message.delete'),
            ariaLabel: t('chat.message.deleteAria'),
            icon: <TrashIcon size={14} />,
            onSelect: () => onDelete(message),
          },
        ]
      : []),
  ];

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
          } ${failed ? 'ring-nx-danger' : ''}`}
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
              className="focus-ring mb-1.5 block w-full rounded-lg border-l-2 border-[var(--nx-accent-border)] bg-nx-subtle px-2 py-1 text-left text-xs text-nx-muted transition hover:bg-nx-subtle-strong"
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
              className="focus-ring mb-1.5 block w-full rounded-lg border-l-2 border-nx-border-strong bg-nx-subtle px-2 py-1 text-left text-xs text-nx-muted transition hover:bg-nx-subtle-strong"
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
                  <MarkdownFallbackBoundary
                    resetKey={message.id}
                    fallback={
                      <p className="whitespace-pre-wrap break-words" data-testid="message-markdown-fallback">
                        {message.body}
                      </p>
                    }
                  >
                    <Suspense
                      fallback={<p className="whitespace-pre-wrap break-words">{message.body}</p>}
                    >
                      <MessageMarkdown content={message.body} mentionNames={mentionNames} />
                    </Suspense>
                  </MarkdownFallbackBoundary>
                )
              ) : null}
              {message.kind === 'file' && message.attachments !== undefined
                ? message.attachments.map((attachment) => (
                    <FileAttachment key={attachment.attachmentId} reference={attachment} />
                  ))
                : null}
              {message.caption ? (
                <p className="mt-1 text-xs text-nx-muted">
                  {searchQuery !== '' &&
                  messageMatchesQuery(message, searchQuery, conversation?.members ?? [])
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
            {pinned ? (
              <span
                data-testid="message-pinned-indicator"
                role="img"
                title={t('chat.message.pinned')}
                aria-label={t('chat.message.pinned')}
                className="text-nx-accent"
              >
                <PinIcon size={11} />
              </span>
            ) : null}
            <span className="tabular-nums">
              {formatMessageTime(message.createdAt, language)}
            </span>
            {message.editedAt !== null && message.deleted !== true ? (
              onShowEditHistory !== undefined ? (
                <button
                  type="button"
                  data-testid="message-edited"
                  onClick={() => onShowEditHistory(message)}
                  title={t('editHistory.openTitle')}
                  aria-label={t('editHistory.openAria')}
                  className="focus-ring rounded px-0.5 underline decoration-dotted underline-offset-2 transition hover:text-nx-text"
                >
                  {t('chat.message.edited')}
                </button>
              ) : (
                <span data-testid="message-edited">{t('chat.message.edited')}</span>
              )
            ) : null}
            {own && !message.local ? (
              <span className="text-nx-muted">{readReceipt ?? t('chat.receipt.sent')}</span>
            ) : null}
            {sending ? <span>{t('chat.message.sending')}</span> : null}
            {queued ? (
              <span
                data-testid="message-queued"
                role="img"
                title={t('chat.message.queued')}
                aria-label={t('chat.message.queued')}
                className="inline-flex items-center gap-1 text-nx-muted"
              >
                <ClockIcon size={11} />
                <span className="hidden sm:inline">{t('chat.message.queued')}</span>
              </span>
            ) : null}
          </div>
        </div>

        {/* Aktionen: Desktop-Hover-Reihe, Touch/Coarse nur ein „…“-Menü. */}
        {coarsePointer ? (
          <div className="relative flex items-end pb-1">
            <button
              ref={triggerRef}
              type="button"
              data-testid="message-actions-trigger"
              aria-label={t('chat.message.actions')}
              title={t('chat.message.actions')}
              aria-haspopup="menu"
              aria-expanded={actionsOpen}
              onClick={() => setActionsOpen((open) => !open)}
              className={`focus-ring grid size-10 shrink-0 place-items-center rounded-[var(--nx-radius-control)] transition ${
                actionsOpen
                  ? 'bg-nx-accent-soft text-nx-accent'
                  : 'text-nx-muted hover:bg-nx-surface-2 hover:text-nx-text'
              }`}
            >
              <MoreHorizontalIcon size={18} />
            </button>
            {actionsOpen ? (
              <div
                ref={menuRef}
                data-testid="message-actions-menu"
                role="menu"
                aria-label={t('chat.message.actions')}
                className="nx-card fixed bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] left-1/2 z-50 w-[min(18rem,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden p-1 shadow-[var(--nx-shadow-pop)]"
              >
                {actions.map((action) => (
                  <button
                    key={action.key}
                    type="button"
                    role="menuitem"
                    data-testid={action.testId}
                    aria-label={action.ariaLabel}
                    onClick={() => runAction(action.onSelect)}
                    className="focus-ring flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-nx-text transition hover:bg-nx-surface-2"
                  >
                    <span className="shrink-0 text-nx-muted">{action.icon}</span>
                    <span className="truncate">{action.label}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="flex items-center gap-0.5 pb-1 transition-opacity duration-150 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
            {actions.map((action) => (
              <Button
                key={action.key}
                variant="subtle"
                type="button"
                data-testid={action.testId}
                className="nx-btn-xs"
                title={action.label}
                aria-label={action.ariaLabel}
                onClick={action.onSelect}
              >
                {action.icon}
              </Button>
            ))}
          </div>
        )}
      </div>

      <div className={`max-w-[90%] sm:max-w-[80%] ${own ? 'pr-1' : 'pl-1'}`}>
        <ReactionBar
          reactions={reactions}
          onToggle={(emoji, action) => onToggleReaction(message.id, emoji, action)}
        />
      </div>

      {failed ? (
        <div className="mt-1 flex items-center gap-2 text-xs text-nx-danger">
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
