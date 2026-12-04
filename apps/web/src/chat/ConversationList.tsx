import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { conversationTitle } from './conversationSort';
import { conversationPreview, filterConversations } from './conversationSearch';
import { formatConversationTime } from './timeFormat';
import { useI18n } from '../i18n/I18nProvider';
import { usePreferences } from '../lib/preferences';
import {
  BellOffIcon,
  CloseIcon,
  MessageIcon,
  PlusIcon,
  SearchIcon,
  UsersIcon,
} from '../components/icons';

const SEARCH_DEBOUNCE_MS = 180;

export function ConversationList({
  conversations,
  selectedId,
  myUserId,
  onSelect,
  onCreate,
}: {
  conversations: ConversationSummary[];
  selectedId: string | null;
  myUserId: string | null;
  onSelect: (id: string) => void;
  onCreate?: (() => void) | undefined;
}): ReactNode {
  const { language, t } = useI18n();
  const preferences = usePreferences();
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const filtered = useMemo(
    () => filterConversations(conversations, myUserId, debouncedQuery, language),
    [conversations, myUserId, debouncedQuery, language],
  );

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

  if (conversations.length === 0) {
    return (
      <div className="space-y-2">
        {searchRow}
        <div className="mx-1 rounded-xl border border-dashed border-nx-border px-3 py-8 text-center">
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

      {filtered.length === 0 ? (
        <div className="mx-1 rounded-xl border border-dashed border-nx-border px-3 py-6 text-center">
          <p className="text-sm font-medium text-nx-text">{t('chat.noHits.title')}</p>
          <p className="mt-1 text-xs leading-relaxed text-nx-muted">
            {t('chat.noHits.body', { query: debouncedQuery.trim() })}
          </p>
          <button
            type="button"
            onClick={resetSearch}
            className="nx-btn nx-btn-ghost focus-ring mx-auto mt-2 min-h-8 px-3 py-1 text-xs"
          >
            {t('chat.filter.reset')}
          </button>
        </div>
      ) : (
        <ul className="space-y-0.5">
          {filtered.map((conversation) => {
            const active = conversation.id === selectedId;
            const last = conversation.lastMessage;
            const unread = conversation.unreadCount > 0;
            const muted = preferences.mutedConversations.includes(conversation.id);
            const title = conversationTitle(conversation, myUserId, language);
            const preview = conversationPreview(conversation, language);
            return (
              <li key={conversation.id}>
                <button
                  type="button"
                  onClick={() => onSelect(conversation.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`focus-ring group relative flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition ${
                    active
                      ? 'border-nx-accent-border bg-nx-accent-soft'
                      : 'border-transparent hover:bg-nx-surface-2'
                  }`}
                >
                  <div
                    className={`grid size-9 shrink-0 place-items-center rounded-xl text-sm font-semibold ${
                      conversation.kind === 'group'
                        ? 'bg-nx-accent-soft text-nx-accent'
                        : 'bg-nx-surface-3 text-nx-text'
                    }`}
                  >
                    {conversation.kind === 'group' ? (
                      <UsersIcon size={16} />
                    ) : (
                      title.slice(0, 1).toUpperCase()
                    )}
                  </div>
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
                            <span title={t('chat.muted')} aria-label={t('chat.muted')}>
                              <BellOffIcon size={11} />
                            </span>
                          ) : null}
                          {formatConversationTime(last.createdAt, new Date(), language)}
                        </span>
                      ) : muted ? (
                        <span
                          className="shrink-0 text-nx-faint"
                          title={t('chat.muted')}
                          aria-label={t('chat.muted')}
                        >
                          <BellOffIcon size={11} />
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <p
                        className={`truncate text-xs ${
                          unread ? 'text-nx-muted' : 'text-nx-faint'
                        }`}
                      >
                        {preview}
                        {last !== null && conversation.kind === 'group' ? (
                          <span className="text-nx-faint">
                            {' '}
                            · {t('chat.members', { count: conversation.members.length })}
                          </span>
                        ) : null}
                      </p>
                      {unread ? (
                        <span
                          aria-label={t('chat.unread', { count: conversation.unreadCount })}
                          className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-[var(--nx-accent-solid)] px-1.5 text-[10px] font-semibold text-[var(--nx-accent-contrast)]"
                        >
                          {conversation.unreadCount > 99 ? '99+' : conversation.unreadCount}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
