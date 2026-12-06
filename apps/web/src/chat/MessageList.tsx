import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { Spinner } from '../components/ui';
import { ArrowDownIcon, LockIcon } from '../components/icons';
import { MessageItem } from './MessageItem';
import { formatDayLabel, shouldShowDaySeparator } from './timeFormat';
import type { ChatMessageView, ReactionSummary } from './messageModel';
import { useI18n } from '../i18n/I18nProvider';
import { displayNameFor, useContacts } from '../lib/contacts';
import { unreadMarkerFor, useUnreadMarkers } from '../lib/unreadMarkers';

/** Wie lange eine angesprungene Nachricht hervorgehoben bleibt. */
const HIGHLIGHT_DURATION_MS = 1800;
/** Wie lange der Hinweis „Original nicht geladen" sichtbar bleibt. */
const JUMP_NOTICE_DURATION_MS = 4000;
/** Abstand zum Ende, ab dem „am Ende" angenommen wird. */
const NEAR_BOTTOM_PX = 120;
/** Max. automatisch nachgeladene Seiten beim Sprung zu einem Suchtreffer. */
const MAX_JUMP_LOAD_PAGES = 20;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function escapeAttributeValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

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
  jumpToMessageId = null,
  onJumpToMessageHandled,
  onReply,
  onToggleReaction,
  onEdit,
  onDelete,
  onRetry,
  pinnedIds = [],
  onTogglePin,
  onShowEditHistory,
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
  /** Ziel aus der chatübergreifenden Suche (springt ggf. über „älter laden"). */
  jumpToMessageId?: string | null | undefined;
  onJumpToMessageHandled?: (() => void) | undefined;
  pinnedIds?: readonly string[] | undefined;
  onTogglePin?: ((message: ChatMessageView, pinned: boolean) => void) | undefined;
  onReply: (message: ChatMessageView) => void;
  onToggleReaction: (targetMessageId: string, emoji: string, action: 'add' | 'remove') => void;
  onEdit: (message: ChatMessageView) => void;
  onDelete: (message: ChatMessageView) => void;
  onRetry: (clientId: string) => void;
  onShowEditHistory?: ((message: ChatMessageView) => void) | undefined;
}): ReactNode {
  const { language, t } = useI18n();
  const contacts = useContacts();
  const unreadMarkers = useUnreadMarkers();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const lastCountRef = useRef(0);
  const nearBottomRef = useRef(true);
  const initialScrollRef = useRef<string | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressNewButtonRef = useRef(false);
  const suppressNewButtonTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Zustand für den Sprung aus der chatübergreifenden Suche. */
  const jumpLoadRef = useRef<{ id: string; pages: number } | null>(null);
  const jumpFetchingRef = useRef(false);
  const resolvedJumpRef = useRef<string | null>(null);

  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);
  const [showNewButton, setShowNewButton] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  /**
   * Lesestand beim Öffnen der Konversation. Der laufende Read-State wird beim
   * Öffnen sofort weitergeschoben — der Trenner soll aber bleiben, bis der
   * Nutzer die Konversation wechselt.
   */
  const [unreadBaseline, setUnreadBaseline] = useState<{
    conversationId: string;
    seq: number;
  } | null>(null);

  const conversationId = conversation?.id ?? null;

  useEffect(() => {
    if (conversation === null) {
      setUnreadBaseline(null);
      return;
    }
    setUnreadBaseline((current) =>
      current !== null && current.conversationId === conversation.id
        ? current
        : { conversationId: conversation.id, seq: conversation.lastReadSeq },
    );
  }, [conversation]);

  const unreadAnchor = useMemo(() => {
    if (unreadBaseline === null || conversationId === null) return null;
    if (unreadBaseline.conversationId !== conversationId) return null;
    return (
      messages.find((message) => message.local !== true && message.seq > unreadBaseline.seq) ?? null
    );
  }, [messages, unreadBaseline, conversationId]);

  /** Gibt es vor dem Öffnen einen echten Lesestand? (0 = nie gelesen) */
  const hasReadMarker = unreadBaseline !== null && unreadBaseline.seq > 0;

  /**
   * Dauerhafter Marker („ab hier neu"): erste Nachricht mit `seq` größer als
   * der beim Öffnen gespeicherte Stand. Anders als `unreadAnchor` überlebt er
   * den Chat-Wechsel und wird nur beim erneuten Öffnen weitergeschoben.
   */
  const persistedMarker = conversationId !== null ? unreadMarkerFor(conversationId, unreadMarkers) : undefined;
  const persistedAnchor = useMemo(() => {
    if (persistedMarker === undefined || conversationId === null) return null;
    if (persistedMarker.seq <= 0) return null;
    return (
      messages.find(
        (message) => message.local !== true && message.seq > persistedMarker.seq,
      ) ?? null
    );
  }, [messages, persistedMarker, conversationId]);

  function findMessageElement(messageId: string): HTMLElement | null {
    const container = scrollRef.current;
    if (container === null || messageId === '') return null;
    return container.querySelector<HTMLElement>(
      `[data-message-id="${escapeAttributeValue(messageId)}"]`,
    );
  }

  function scrollToMessage(
    messageId: string,
    options: { highlight: boolean; block?: ScrollLogicalPosition | undefined },
  ): boolean {
    const target = findMessageElement(messageId);
    if (target === null) return false;
    target.scrollIntoView({
      block: options.block ?? 'center',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
    if (options.highlight) {
      setHighlightedId(messageId);
      if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedId(null);
        highlightTimerRef.current = null;
      }, HIGHLIGHT_DURATION_MS);
    }
    return true;
  }

  function jumpToMessage(messageId: string): void {
    if (scrollToMessage(messageId, { highlight: true })) {
      setJumpNotice(null);
      return;
    }
    // Original ist (noch) nicht geladen — nicht stillschweigend nichts tun.
    setJumpNotice(t('chat.jump.originalMissing'));
    if (jumpNoticeTimerRef.current !== null) clearTimeout(jumpNoticeTimerRef.current);
    jumpNoticeTimerRef.current = setTimeout(() => {
      setJumpNotice(null);
      jumpNoticeTimerRef.current = null;
    }, JUMP_NOTICE_DURATION_MS);
  }

  function isMessageVisible(messageId: string): boolean {
    const container = scrollRef.current;
    const target = findMessageElement(messageId);
    if (container === null || target === null) return false;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    return targetRect.bottom >= containerRect.top && targetRect.top <= containerRect.bottom;
  }

  function handleScroll(): void {
    const container = scrollRef.current;
    if (container === null) return;
    const distance = container.scrollHeight - container.scrollTop - container.clientHeight;
    nearBottomRef.current = distance <= NEAR_BOTTOM_PX;
    if (suppressNewButtonRef.current) return;
    if (unreadAnchor !== null && hasReadMarker) {
      setShowNewButton(!nearBottomRef.current && !isMessageVisible(unreadAnchor.id));
    } else {
      setShowNewButton(distance > NEAR_BOTTOM_PX * 2);
    }
  }

  function jumpToNewMessages(): void {
    setShowNewButton(false);
    suppressNewButtonRef.current = true;
    if (suppressNewButtonTimerRef.current !== null) clearTimeout(suppressNewButtonTimerRef.current);
    suppressNewButtonTimerRef.current = setTimeout(() => {
      suppressNewButtonRef.current = false;
      suppressNewButtonTimerRef.current = null;
    }, 1000);
    if (unreadAnchor !== null && hasReadMarker) {
      scrollToMessage(unreadAnchor.id, { highlight: true });
      return;
    }
    bottomRef.current?.scrollIntoView({
      block: 'end',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }

  // Beim Öffnen: an die erste ungelesene Nachricht springen, sonst ans Ende.
  // Nicht bei einer aktiven Suche (dort führt der Suchtreffer).
  useEffect(() => {
    if (messages.length === 0) {
      initialScrollRef.current = null;
      lastCountRef.current = 0;
      return;
    }
    if (loading) return;
    if (conversationId === null || initialScrollRef.current === conversationId) return;
    initialScrollRef.current = conversationId;
    lastCountRef.current = messages.length;
    if (unreadAnchor !== null && hasReadMarker) {
      scrollToMessage(unreadAnchor.id, { highlight: false, block: 'center' });
    } else if (searchQuery.trim() === '') {
      bottomRef.current?.scrollIntoView({
        block: 'end',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- bewusst nur beim Öffnen
  }, [messages, loading, conversationId, unreadAnchor, searchQuery, hasReadMarker]);

  // Neue Nachrichten: nur ans Ende springen, wenn der Nutzer dort bereits liest.
  useEffect(() => {
    const count = messages.length;
    const previous = lastCountRef.current;
    lastCountRef.current = count;
    if (count <= previous || count === 0) return;
    if (searchQuery.trim() !== '') return;
    if (initialScrollRef.current !== conversationId) return;
    if (!nearBottomRef.current) return;
    bottomRef.current?.scrollIntoView({
      block: 'end',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, [messages, searchQuery, conversationId]);

  // Aktiven Suchtreffer in den sichtbaren Bereich holen.
  useEffect(() => {
    if (activeMatchMessageId === null) return;
    const target = findMessageElement(activeMatchMessageId);
    if (target === null) return;
    target.scrollIntoView({
      block: 'center',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, [activeMatchMessageId]);

  // Sprung aus der chatübergreifenden Suche: ggf. ältere Seiten nachladen,
  // bis die Nachricht im DOM ist — mit sichtbarem Ladehinweis.
  useEffect(() => {
    if (!loadingOlder) jumpFetchingRef.current = false;
  }, [loadingOlder]);

  useEffect(() => {
    const targetId = jumpToMessageId ?? null;
    if (targetId === null || targetId === '') {
      jumpLoadRef.current = null;
      resolvedJumpRef.current = null;
      return;
    }
    if (resolvedJumpRef.current === targetId) return;

    if (loading) {
      setJumpNotice(t('chat.jump.loading'));
      return;
    }

    if (jumpLoadRef.current === null || jumpLoadRef.current.id !== targetId) {
      jumpLoadRef.current = { id: targetId, pages: 0 };
    }

    if (scrollToMessage(targetId, { highlight: true })) {
      jumpLoadRef.current = null;
      resolvedJumpRef.current = targetId;
      if (jumpNoticeTimerRef.current !== null) clearTimeout(jumpNoticeTimerRef.current);
      setJumpNotice(null);
      onJumpToMessageHandled?.();
      return;
    }

    const state = jumpLoadRef.current;
    if (hasMore && !loadingOlder && !jumpFetchingRef.current && state.pages < MAX_JUMP_LOAD_PAGES) {
      state.pages += 1;
      jumpFetchingRef.current = true;
      setJumpNotice(t('chat.jump.loading'));
      onLoadOlder();
      return;
    }

    if (hasMore) {
      // Seite lädt gerade — Hinweis bleibt sichtbar.
      setJumpNotice(t('chat.jump.loading'));
      return;
    }

    // Verlauf vollständig geladen, Ziel aber nicht dabei.
    resolvedJumpRef.current = targetId;
    jumpLoadRef.current = null;
    if (jumpNoticeTimerRef.current !== null) clearTimeout(jumpNoticeTimerRef.current);
    setJumpNotice(t('chat.jump.messageMissing'));
    jumpNoticeTimerRef.current = setTimeout(() => {
      setJumpNotice(null);
      jumpNoticeTimerRef.current = null;
    }, JUMP_NOTICE_DURATION_MS);
    onJumpToMessageHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nur Ziel/Ladezustand steuern den Sprung
  }, [jumpToMessageId, messages, loading, hasMore, loadingOlder, onLoadOlder, onJumpToMessageHandled]);

  // Screenreader: neue eingehende Nachrichten ansagen (nicht die erste Ladung).
  const announcedConversationRef = useRef<string | null>(null);
  const lastAnnouncedIdRef = useRef<string | null>(null);
  useEffect(() => {
    const latest = messages[messages.length - 1];
    if (announcedConversationRef.current !== conversationId) {
      announcedConversationRef.current = conversationId;
      lastAnnouncedIdRef.current = latest?.id ?? null;
      setAnnouncement('');
      return;
    }
    if (latest === undefined || lastAnnouncedIdRef.current === latest.id) return;
    lastAnnouncedIdRef.current = latest.id;
    if (myUserId !== null && latest.senderUserId === myUserId) return;
    const sender =
      conversation?.members.find((member) => member.userId === latest.senderUserId) !== undefined
        ? displayNameFor(
            conversation.members.find((member) => member.userId === latest.senderUserId)!.handle,
            conversation.members.find((member) => member.userId === latest.senderUserId)!
              .displayName,
            contacts,
          )
        : t('common.unknown');
    setAnnouncement(t('chat.announcement.newFrom', { name: sender }));
  }, [messages, conversationId, conversation, myUserId, contacts]);

  // Trenner-/Button-Zustand beim Konversationswechsel zurücksetzen.
  useEffect(() => {
    setShowNewButton(false);
  }, [conversationId, unreadAnchor?.id]);

  useEffect(
    () => () => {
      if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);
      if (jumpNoticeTimerRef.current !== null) clearTimeout(jumpNoticeTimerRef.current);
      if (suppressNewButtonTimerRef.current !== null) clearTimeout(suppressNewButtonTimerRef.current);
    },
    [],
  );

  const byId = new Map(messages.map((m) => [m.id, m]));
  const memberName = (userId: string): string => {
    const member = conversation?.members.find((m) => m.userId === userId);
    if (member === undefined) return t('common.unknown');
    return displayNameFor(member.handle, member.displayName, contacts);
  };

  const readReceiptFor = (message: ChatMessageView): string | undefined => {
    if (myUserId === null || message.senderUserId !== myUserId) return undefined;
    const others = conversation?.members.filter((m) => m.userId !== myUserId) ?? [];
    if (others.length === 0) return t('chat.receipt.read');
    const readCount = others.filter((m) => (readByUser[m.userId] ?? 0) >= message.seq).length;
    if (readCount === 0) return t('chat.receipt.sent');
    if (readCount >= others.length) return t('chat.receipt.read');
    return t('chat.receipt.readBy', { read: readCount, total: others.length });
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        data-testid="message-list"
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-5"
      >
        <p role="status" aria-live="polite" className="sr-only">
          {announcement}
        </p>

        {jumpNotice !== null ? (
          <div
            data-testid="reply-jump-notice"
            role="status"
            aria-live="polite"
            className="sticky top-0 z-20 mx-auto mb-2 w-fit rounded-full border border-nx-border bg-nx-surface/95 px-3 py-1 text-center text-xs text-nx-muted shadow-[var(--nx-shadow-card)] backdrop-blur"
          >
            {jumpNotice}
          </div>
        ) : null}

        {hasMore ? (
          <div className="mb-4 flex justify-center">
            <button
              type="button"
              onClick={onLoadOlder}
              disabled={loadingOlder}
              className="nx-btn nx-btn-ghost focus-ring min-h-8 rounded-full px-3 py-1 text-xs"
            >
              {loadingOlder ? <Spinner /> : t('chat.loadOlder')}
            </button>
          </div>
        ) : null}

        {loading ? (
          <div className="flex justify-center py-10 text-nx-muted">
            <Spinner />
          </div>
        ) : messages.length === 0 ? (
          <div className="mx-auto flex max-w-sm flex-col items-center gap-2 px-4 py-12 text-center">
            <div className="grid size-10 place-items-center rounded-2xl border border-nx-border bg-nx-surface-2 text-nx-accent">
              <LockIcon size={18} />
            </div>
            <p className="text-sm font-medium text-nx-text">
              {t('chat.messages.empty.title')}
            </p>
            <p className="text-xs leading-relaxed text-nx-muted">
              {t('chat.messages.empty.body')}
            </p>
          </div>
        ) : (
          <ol className="space-y-2.5">
            {messages.map((message, index) => {
              const previous = index > 0 ? messages[index - 1] : null;
              const showSeparator = shouldShowDaySeparator(
                previous?.createdAt ?? null,
                message.createdAt,
              );
              const showUnread = unreadAnchor?.id === message.id;
              // Dauerhafter Marker nur zeigen, wenn kein flüchtiger Trenner an
              // derselben Stelle steht (sonst zwei Linien übereinander).
              const showPersisted =
                !showUnread && persistedAnchor?.id === message.id;
              const quoted =
                message.replyToMessageId !== undefined && message.replyToMessageId !== null
                  ? (byId.get(message.replyToMessageId) ?? null)
                  : null;
              return (
                <li
                  key={message.id}
                  data-message-id={message.id}
                  className="message-row space-y-2.5"
                >
                  {showSeparator ? (
                    <div className="flex items-center gap-2 py-1">
                      <span aria-hidden className="h-px flex-1 bg-nx-border" />
                      <span className="text-[11px] font-medium text-nx-muted">
                        {formatDayLabel(message.createdAt, new Date(), language)}
                      </span>
                      <span aria-hidden className="h-px flex-1 bg-nx-border" />
                    </div>
                  ) : null}
                  {showUnread ? (
                    <div
                      data-testid="unread-separator"
                      role="separator"
                      aria-label={t('chat.newMessages')}
                      className="flex items-center gap-2 py-1"
                    >
                      <span aria-hidden className="h-px flex-1 bg-[var(--nx-accent-border)]" />
                      <span className="rounded-full border border-nx-accent-border bg-nx-accent-soft px-2.5 py-0.5 text-[11px] font-medium text-nx-accent">
                        {t('chat.newMessages')}
                      </span>
                      <span aria-hidden className="h-px flex-1 bg-[var(--nx-accent-border)]" />
                    </div>
                  ) : null}
                  {showPersisted ? (
                    <div
                      data-testid="new-since-separator"
                      role="separator"
                      aria-label={t('chat.newSinceShort')}
                      className="flex items-center gap-2 py-1"
                    >
                      <span aria-hidden className="h-px flex-1 bg-[var(--nx-accent-border)]" />
                      <span className="rounded-full border border-nx-accent-border bg-nx-surface-2 px-2.5 py-0.5 text-[11px] font-medium text-nx-muted">
                        {t('chat.newSinceShort')}
                      </span>
                      <span aria-hidden className="h-px flex-1 bg-[var(--nx-accent-border)]" />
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
                    highlighted={highlightedId === message.id}
                    pinned={pinnedIds.includes(message.id)}
                    onTogglePin={onTogglePin}
                    onReply={onReply}
                    onJumpToMessage={jumpToMessage}
                    onToggleReaction={onToggleReaction}
                    onEdit={onEdit}
                    onDelete={onDelete}
                    onRetry={onRetry}
                    onShowEditHistory={onShowEditHistory}
                  />
                </li>
              );
            })}
          </ol>
        )}
        <div ref={bottomRef} />
      </div>

      {showNewButton ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center">
          <button
            type="button"
            data-testid="jump-to-new"
            onClick={jumpToNewMessages}
            className="focus-ring pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-nx-accent-border bg-nx-surface/95 px-3.5 py-1.5 text-xs font-medium text-nx-accent shadow-[var(--nx-shadow-card)] backdrop-blur transition hover:bg-nx-accent-soft"
          >
            <ArrowDownIcon size={14} />
            {unreadAnchor !== null && hasReadMarker
              ? t('chat.jump.newMessages')
              : t('chat.jump.bottom')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
