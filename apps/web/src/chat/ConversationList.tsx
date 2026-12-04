import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { conversationTitle } from './conversationSort';
import { conversationPreview, filterConversations } from './conversationSearch';
import { formatConversationTime } from './timeFormat';
import { useI18n } from '../i18n/I18nProvider';

const SEARCH_DEBOUNCE_MS = 180;

export function ConversationList({
  conversations,
  selectedId,
  myUserId,
  onSelect,
}: {
  conversations: ConversationSummary[];
  selectedId: string | null;
  myUserId: string | null;
  onSelect: (id: string) => void;
}): ReactNode {
  const { language, t } = useI18n();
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

  if (conversations.length === 0) {
    return (
      <div className="mx-1 rounded-xl border border-dashed border-white/10 px-3 py-8 text-center">
        <p className="text-sm text-zinc-400">{t('chat.empty.title')}</p>
        <p className="mt-1 text-xs leading-relaxed text-zinc-500">{t('chat.empty.body')}</p>
      </div>
    );
  }

  function resetSearch(): void {
    setQuery('');
    setDebouncedQuery('');
  }

  return (
    <div className="space-y-2">
      <div className="relative mx-1">
        <span
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-zinc-500"
        >
          🔍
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
          className="focus-ring w-full rounded-lg border border-white/10 bg-zinc-900/80 py-1.5 pr-8 pl-7 text-xs text-zinc-100 placeholder:text-zinc-500"
        />
        {query !== '' ? (
          <button
            type="button"
            data-testid="conversation-search-clear"
            aria-label={t('chat.filter.reset')}
            title={t('chat.filter.reset')}
            onClick={resetSearch}
            className="focus-ring absolute top-1/2 right-1 grid size-6 -translate-y-1/2 place-items-center rounded-md text-xs text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
          >
            ✕
          </button>
        ) : null}
      </div>

      {filtered.length === 0 ? (
        <div className="mx-1 rounded-xl border border-dashed border-white/10 px-3 py-6 text-center">
          <p className="text-sm text-zinc-400">{t('chat.noHits.title')}</p>
          <p className="mt-1 text-xs leading-relaxed text-zinc-500">
            {t('chat.noHits.body', { query: debouncedQuery.trim() })}
          </p>
          <button
            type="button"
            onClick={resetSearch}
            className="focus-ring mt-2 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-zinc-300 hover:bg-white/10"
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
            const title = conversationTitle(conversation, myUserId, language);
            const preview = conversationPreview(conversation, language);
            return (
              <li key={conversation.id}>
                <button
                  type="button"
                  onClick={() => onSelect(conversation.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`focus-ring group relative flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                    active
                      ? 'bg-indigo-500/15 ring-1 ring-indigo-400/20 ring-inset'
                      : 'hover:bg-white/5'
                  }`}
                >
                  {active ? (
                    <span
                      aria-hidden
                      className="absolute top-1/2 left-0 h-6 w-0.5 -translate-y-1/2 rounded-full bg-indigo-400"
                    />
                  ) : null}
                  <div
                    className={`grid size-9 shrink-0 place-items-center rounded-xl text-sm font-semibold ${
                      conversation.kind === 'group'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-gradient-to-br from-white/10 to-white/5 text-zinc-200'
                    }`}
                  >
                    {conversation.kind === 'group' ? '👥' : title.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={`truncate text-sm ${
                          unread ? 'font-semibold text-zinc-50' : 'font-medium text-zinc-100'
                        }`}
                      >
                        {title}
                      </span>
                      {last ? (
                        <span className="shrink-0 text-[10px] tabular-nums text-zinc-500">
                          {formatConversationTime(last.createdAt, new Date(), language)}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <p
                        className={`truncate text-xs ${unread ? 'text-zinc-300' : 'text-zinc-500'}`}
                      >
                        {preview}
                        {last !== null && conversation.kind === 'group' ? (
                          <span className="text-zinc-600">
                            {' '}
                            · {t('chat.members', { count: conversation.members.length })}
                          </span>
                        ) : null}
                      </p>
                      {unread ? (
                        <span
                          aria-label={t('chat.unread', { count: conversation.unreadCount })}
                          className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-indigo-500 px-1.5 text-[10px] font-semibold text-white"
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
