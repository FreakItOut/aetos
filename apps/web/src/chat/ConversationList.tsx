import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { conversationTitle } from './conversationSort';
import { conversationPreview, filterConversations } from './conversationSearch';
import { formatConversationTime } from './timeFormat';
import { useI18n } from '../i18n/I18nProvider';
import { useContacts } from '../lib/contacts';
import { isConversationMuted, conversationMuteUntil, usePreferences } from '../lib/preferences';
import { muteRemaining } from './muteLabel';
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BellOffIcon,
  CloseIcon,
  MessageIcon,
  PlusIcon,
  SearchIcon,
  StarIcon,
} from '../components/icons';
import { Avatar } from '../components/Avatar';
import { unreadMentionCountFor, useMentionSeqMap } from './mentionStore';
import { unreadMarkerFor, useUnreadMarkers } from '../lib/unreadMarkers';

const SEARCH_DEBOUNCE_MS = 180;

const MUTE_UNIT_KEYS = {
  minutes: 'chat.mute.minutes',
  hours: 'chat.mute.hours',
  days: 'chat.mute.days',
} as const;

export function ConversationList({
  conversations,
  selectedId,
  myUserId,
  onSelect,
  onCreate,
  onToggleFavorite,
  onToggleArchive,
}: {
  conversations: ConversationSummary[];
  selectedId: string | null;
  myUserId: string | null;
  onSelect: (id: string) => void;
  onCreate?: (() => void) | undefined;
  onToggleFavorite?: ((id: string, favorite: boolean) => void) | undefined;
  onToggleArchive?: ((id: string, archived: boolean) => void) | undefined;
}): ReactNode {
  const { language, t } = useI18n();
  const preferences = usePreferences();
  const contacts = useContacts();
  const mentionMap = useMentionSeqMap();
  const unreadMarkers = useUnreadMarkers();
  const [filter, setFilter] = useState<'all' | 'favorites' | 'mentions' | 'archived'>('all');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const filtered = useMemo(
    () => filterConversations(conversations, myUserId, debouncedQuery, language, contacts),
    [conversations, myUserId, debouncedQuery, language, contacts],
  );

  const visible = useMemo(
    () =>
      filtered.filter((conversation) => {
        if (filter === 'archived') return conversation.archived;
        if (conversation.archived) return false;
        if (filter === 'favorites') return conversation.favorite;
        if (filter === 'mentions') {
          return (
            unreadMentionCountFor(mentionMap, conversation.id, conversation.lastReadSeq) > 0
          );
        }
        return true;
      }),
    [filtered, filter, mentionMap],
  );

  const filterOptions = [
    { value: 'all' as const, labelKey: 'chat.filter.all' as const },
    { value: 'favorites' as const, labelKey: 'chat.filter.favorites' as const },
    { value: 'mentions' as const, labelKey: 'chat.filter.mentions' as const },
    { value: 'archived' as const, labelKey: 'chat.filter.archived' as const },
  ];

  function resetSearch(): void {
    setQuery('');
    setDebouncedQuery('');
  }

  const searchRow = (
    <div className="flex items-center gap-1.5 px-1">
      <div className="relative min-w-0 flex-1">
        <span
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-nx-faint"
        >
          <SearchIcon size={15} />
        </span>
        <input
          data-testid="conversation-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') resetSearch();
          }}
          placeholder={t('chat.filter.placeholder')}
          aria-label={t('chat.filter.aria')}
          className="nx-input focus-ring h-9 min-h-9 py-1 pr-8 pl-8 text-xs"
        />
        {query !== '' ? (
          <button
            type="button"
            data-testid="conversation-search-clear"
            aria-label={t('chat.filter.reset')}
            title={t('chat.filter.reset')}
            onClick={resetSearch}
            className="focus-ring absolute top-1/2 right-1 grid size-7 -translate-y-1/2 place-items-center rounded-md text-nx-muted hover:bg-nx-surface-3 hover:text-nx-text"
          >
            <CloseIcon size={13} />
          </button>
        ) : null}
      </div>
      {onCreate ? (
        <button
          type="button"
          data-testid="conversation-create"
          title={t('app.newConversation')}
          aria-label={t('app.newConversation')}
          onClick={onCreate}
          className="focus-ring grid size-10 shrink-0 place-items-center rounded-[var(--nx-radius-control)] border border-nx-accent-border bg-nx-accent-soft text-nx-accent transition hover:brightness-110"
        >
          <PlusIcon size={16} />
        </button>
      ) : null}
    </div>
  );

  const filterRow = (
    <div
      className="flex gap-1 overflow-x-auto px-1 pb-0.5"
      role="group"
      aria-label={t('chat.filter.group')}
    >
      {filterOptions.map((option) => (
        <button
          key={option.value}
          type="button"
          data-testid={`conversation-filter-${option.value}`}
          aria-pressed={filter === option.value}
          onClick={() => setFilter(option.value)}
          className={`nx-chip focus-ring shrink-0 transition ${
            filter === option.value
              ? 'border-nx-accent-border bg-nx-accent-soft text-nx-accent'
              : 'hover:border-nx-border-strong hover:text-nx-text'
          }`}
        >
          {t(option.labelKey)}
        </button>
      ))}
    </div>
  );

  if (conversations.length === 0) {
    return (
      <div className="space-y-2">
        {searchRow}
        {filterRow}
        <div className="nx-hex-pattern mx-1 rounded-xl border border-dashed border-nx-border px-3 py-8 text-center">
          <div className="mx-auto mb-2 grid size-9 place-items-center rounded-lg border border-nx-border bg-nx-surface-2 text-nx-faint">
            <MessageIcon size={17} />
          </div>
          <p className="text-sm font-medium text-nx-text">{t('chat.empty.title')}</p>
          <p className="mt-1 text-xs leading-relaxed text-nx-muted">{t('chat.empty.body')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {searchRow}
      {filterRow}

      {visible.length === 0 ? (
        <div className="mx-1 rounded-xl border border-dashed border-nx-border px-3 py-6 text-center">
          <p className="text-sm font-medium text-nx-text">{t('chat.noHits.title')}</p>
          <p className="mt-1 text-xs leading-relaxed text-nx-muted">
            {debouncedQuery.trim() !== ''
              ? t('chat.noHits.body', { query: debouncedQuery.trim() })
              : t('chat.filter.empty')}
          </p>
          {debouncedQuery !== '' ? (
            <button
              type="button"
              onClick={resetSearch}
              className="nx-btn nx-btn-ghost focus-ring mx-auto mt-2 min-h-8 px-3 py-1 text-xs"
            >
              {t('chat.filter.reset')}
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="space-y-0.5">
          {visible.map((conversation) => {
            const active = conversation.id === selectedId;
            const last = conversation.lastMessage;
            const unread = conversation.unreadCount > 0;
            const mutedUntil = conversationMuteUntil(conversation.id, preferences);
            const muted = isConversationMuted(conversation.id, preferences);
            const mentionCount = unreadMentionCountFor(
              mentionMap,
              conversation.id,
              conversation.lastReadSeq,
            );
            const remaining =
              typeof mutedUntil === 'number' ? muteRemaining(mutedUntil) : null;
            const muteText =
              mutedUntil === null
                ? t('chat.mute.foreverLabel')
                : remaining !== null
                  ? `${t('chat.muted')} · ${t(MUTE_UNIT_KEYS[remaining.unit], { count: remaining.count })}`
                  : t('chat.muted');
            const title = conversationTitle(conversation, myUserId, language, contacts);
            const preview = conversationPreview(conversation, language);
            const unreadMarker = unreadMarkerFor(conversation.id, unreadMarkers);
            // „Neu seit": letzte Nachricht liegt nach dem beim Öffnen gesetzten
            // Marker. Im gerade geöffneten Chat nicht anzeigen — dort sieht man
            // die Nachrichten live, und der Trenner steht ohnehin im Verlauf.
            const newSinceMarker =
              !active &&
              unreadMarker !== undefined &&
              last !== null &&
              last.seq > unreadMarker.seq;
            const newSinceLabel =
              newSinceMarker && last !== null
                ? t('chat.newSince', {
                    when: formatConversationTime(unreadMarker!.markedAt, new Date(), language),
                  })
                : null;
            const avatarMember =
              conversation.members.find((member) => member.userId !== myUserId) ??
              conversation.members[0];
            const avatarSeed =
              conversation.kind === 'group'
                ? conversation.id
                : (avatarMember?.userId ?? conversation.id);
            return (
              <li key={conversation.id}>
                <div
                  className={`group flex items-center rounded-xl border transition ${
                    active
                      ? 'border-nx-accent-border bg-nx-accent-soft'
                      : 'border-transparent hover:bg-nx-surface-2'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelect(conversation.id)}
                    aria-current={active ? 'page' : undefined}
                    className="focus-ring flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 py-2 text-left"
                  >
                    <Avatar seed={avatarSeed} name={title} size={36} className="rounded-xl" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span
                          className={`truncate text-sm ${
                            unread ? 'font-semibold text-nx-text' : 'font-medium text-nx-text'
                          }`}
                        >
                          {title}
                        </span>
                        {last ? (
                          <span className="flex shrink-0 items-center gap-1 text-[10px] tabular-nums text-nx-faint">
                            {muted ? (
                              <span
                                data-testid="conversation-muted-indicator"
                                role="img"
                                title={muteText}
                                aria-label={muteText}
                              >
                                <BellOffIcon size={11} />
                              </span>
                            ) : null}
                            {formatConversationTime(last.createdAt, new Date(), language)}
                          </span>
                        ) : muted ? (
                          <span
                            data-testid="conversation-muted-indicator"
                            role="img"
                            className="shrink-0 text-nx-faint"
                            title={muteText}
                            aria-label={muteText}
                          >
                            <BellOffIcon size={11} />
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <p
                          className={`min-w-0 truncate text-xs ${
                            unread ? 'text-nx-muted' : 'text-nx-faint'
                          }`}
                        >
                          {preview}
                          {newSinceLabel !== null ? (
                            <span
                              data-testid="conversation-new-since"
                              title={newSinceLabel}
                              className="text-nx-accent"
                            >
                              {' '}
                              · {newSinceLabel}
                            </span>
                          ) : null}
                          {last !== null && conversation.kind === 'group' ? (
                            <span className="text-nx-faint">
                              {' '}
                              · {t('chat.members', { count: conversation.members.length })}
                            </span>
                          ) : null}
                        </p>
                        <span className="flex shrink-0 items-center gap-1">
                          {mentionCount > 0 ? (
                            <span
                              data-testid="conversation-mention-badge"
                              role="img"
                              aria-label={t('chat.mentions', { count: mentionCount })}
                              title={t('chat.mentions', { count: mentionCount })}
                              className="grid h-5 min-w-5 place-items-center rounded-full border border-nx-accent-border bg-nx-accent-soft px-1.5 text-[10px] font-semibold text-nx-accent"
                            >
                              @{mentionCount > 99 ? '99+' : mentionCount}
                            </span>
                          ) : null}
                          {unread ? (
                            <span
                              role="img"
                              aria-label={t('chat.unread', { count: conversation.unreadCount })}
                              className="grid h-5 min-w-5 place-items-center rounded-full bg-[var(--nx-accent-solid)] px-1.5 text-[10px] font-semibold text-[var(--nx-accent-contrast)]"
                            >
                              {conversation.unreadCount > 99 ? '99+' : conversation.unreadCount}
                            </span>
                          ) : null}
                        </span>
                      </div>
                    </div>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5 pr-1">
                    <button
                      type="button"
                      data-testid="conversation-favorite"
                      aria-label={
                        conversation.favorite
                          ? t('chat.favorite.remove')
                          : t('chat.favorite.add')
                      }
                      title={
                        conversation.favorite
                          ? t('chat.favorite.remove')
                          : t('chat.favorite.add')
                      }
                      aria-pressed={conversation.favorite}
                      disabled={onToggleFavorite === undefined}
                      onClick={() => onToggleFavorite?.(conversation.id, !conversation.favorite)}
                      className={`focus-ring grid size-8 place-items-center rounded-lg transition disabled:opacity-40 ${
                        conversation.favorite
                          ? 'text-amber-300'
                          : 'text-nx-faint hover:bg-nx-surface-3 hover:text-nx-text'
                      }`}
                    >
                      <StarIcon size={15} filled={conversation.favorite} />
                    </button>
                    <button
                      type="button"
                      data-testid="conversation-archive"
                      aria-label={
                        conversation.archived
                          ? t('chat.archive.restore')
                          : t('chat.archive.action')
                      }
                      title={
                        conversation.archived
                          ? t('chat.archive.restore')
                          : t('chat.archive.action')
                      }
                      disabled={onToggleArchive === undefined}
                      onClick={() => onToggleArchive?.(conversation.id, !conversation.archived)}
                      className="focus-ring grid size-8 place-items-center rounded-lg text-nx-faint transition hover:bg-nx-surface-3 hover:text-nx-text disabled:opacity-40"
                    >
                      {conversation.archived ? (
                        <ArchiveRestoreIcon size={15} />
                      ) : (
                        <ArchiveIcon size={15} />
                      )}
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
