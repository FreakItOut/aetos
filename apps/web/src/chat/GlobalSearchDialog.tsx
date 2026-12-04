import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import type { NexusE2EE } from '@nexus/sdk';
import { Alert, Button, Spinner } from '../components/ui';
import { apiClient } from '../lib/client';
import {
  GLOBAL_SEARCH_MAX_CONVERSATIONS,
  groupSearchHits,
  runGlobalSearch,
  type GlobalSearchHit,
  type GlobalSearchProgress,
  type GlobalSearchRunner,
} from './globalSearch';
import { formatConversationTime } from './timeFormat';
import { useI18n } from '../i18n/I18nProvider';

type SearchPhase = 'idle' | 'running' | 'done' | 'cancelled' | 'error';

const INITIAL_PROGRESS: GlobalSearchProgress = {
  conversationsDone: 0,
  conversationsTotal: 0,
  messagesScanned: 0,
  failedConversations: 0,
};

/**
 * Chatübergreifende Suche als Dialog. Entschlüsselung und Fetches passieren
 * ausschließlich lokal über die bestehende Pipeline; Ergebnisse leben nur im
 * Component-State (keine Persistenz).
 */
export function GlobalSearchDialog({
  conversations,
  myUserId,
  e2ee,
  onClose,
  onOpenHit,
  search,
}: {
  conversations: readonly ConversationSummary[];
  myUserId: string | null;
  e2ee: NexusE2EE | null;
  onClose: () => void;
  onOpenHit: (conversationId: string, messageId: string) => void;
  /** Test-/Alternativ-Runner; Default nutzt `apiClient` + `e2ee`. */
  search?: GlobalSearchRunner | undefined;
}): ReactNode {
  const { language, t } = useI18n();
  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [phase, setPhase] = useState<SearchPhase>('idle');
  const [progress, setProgress] = useState<GlobalSearchProgress>(INITIAL_PROGRESS);
  const [hits, setHits] = useState<GlobalSearchHit[]>([]);
  const [failure, setFailure] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runSeqRef = useRef(0);

  const defaultSearch = useMemo<GlobalSearchRunner>(
    () => (options) => {
      if (e2ee === null) {
        return Promise.reject(new Error(t('globalSearch.notUnlocked')));
      }
      return runGlobalSearch({
        ...options,
        listMessages: (input) => apiClient.listMessages(input),
        decrypt: (message, conversation) =>
          e2ee.decryptMessage({ message, conversation }),
      });
    },
    [e2ee, t],
  );
  const execute = search ?? defaultSearch;

  const maxConversations = Math.min(conversations.length, GLOBAL_SEARCH_MAX_CONVERSATIONS);
  const groups = useMemo(() => groupSearchHits(hits), [hits]);
  const running = phase === 'running';
  const percent =
    progress.conversationsTotal > 0
      ? Math.round((progress.conversationsDone / progress.conversationsTotal) * 100)
      : 0;

  // Unmount: laufende Suche beenden (keine weiteren Fetches).
  useEffect(
    () => () => {
      runSeqRef.current += 1;
      abortRef.current?.abort();
    },
    [],
  );

  function abortRunning(): void {
    runSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
  }

  async function startSearch(): Promise<void> {
    const needle = query.trim();
    if (needle === '') {
      inputRef.current?.focus();
      return;
    }
    abortRunning();
    const runId = runSeqRef.current;
    const controller = new AbortController();
    abortRef.current = controller;

    setActiveQuery(needle);
    setHits([]);
    setFailure(null);
    setPhase('running');
    setProgress({ ...INITIAL_PROGRESS, conversationsTotal: maxConversations });

    try {
      const outcome = await execute({
        conversations,
        query: needle,
        myUserId,
        signal: controller.signal,
        onProgress: (next) => {
          if (runSeqRef.current === runId && !controller.signal.aborted) setProgress(next);
        },
        onResults: (next) => {
          if (runSeqRef.current === runId && !controller.signal.aborted) setHits(next);
        },
      });
      if (runSeqRef.current !== runId) return;
      if (controller.signal.aborted || outcome.aborted) {
        setPhase('cancelled');
        return;
      }
      setHits(outcome.hits);
      setProgress({
        conversationsDone: outcome.scannedConversations,
        conversationsTotal: outcome.totalConversations,
        messagesScanned: outcome.scannedMessages,
        failedConversations: outcome.failedConversationIds.length,
      });
      setPhase('done');
    } catch (cause) {
      if (runSeqRef.current !== runId) return;
      if (controller.signal.aborted) {
        setPhase('cancelled');
        return;
      }
      setFailure(cause instanceof Error ? cause.message : t('globalSearch.error'));
      setPhase('error');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  function cancelSearch(): void {
    if (!running) return;
    abortRunning();
    setPhase('cancelled');
  }

  function changeQuery(value: string): void {
    setQuery(value);
    if (value.trim() === activeQuery) return;
    if (running) abortRunning();
    setHits([]);
    setActiveQuery('');
    setFailure(null);
    if (phase !== 'idle') setPhase('idle');
  }

  function handleDialogKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      abortRunning();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;

    // Leichtgewichtige Fokusfalle: Tab zirkuliert im Dialog.
    const root = dialogRef.current;
    if (root === null) return;
    const focusable = [
      ...root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((element) => element.tabIndex !== -1);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) return;

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const statusText = (() => {
    if (phase === 'running') {
      return t('globalSearch.status.running', {
        done: progress.conversationsDone,
        total: progress.conversationsTotal,
        scanned: progress.messagesScanned,
      });
    }
    if (phase === 'cancelled') {
      return t('globalSearch.status.cancelled', {
        done: progress.conversationsDone,
        total: progress.conversationsTotal,
      });
    }
    if (phase === 'done' || phase === 'error') {
      const failed =
        progress.failedConversations > 0
          ? ` · ${t(
              progress.failedConversations === 1
                ? 'globalSearch.status.failedChats'
                : 'globalSearch.status.failedChatsPlural',
              { count: progress.failedConversations },
            )}`
          : '';
      return `${t('globalSearch.status.done', {
        hits: hits.length,
        groups: t('globalSearch.groups', { count: groups.length }),
        scanned: progress.messagesScanned,
      })}${failed}`;
    }
    return t('globalSearch.status.idle');
  })();

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="global-search-title"
      data-testid="global-search-dialog"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-2 backdrop-blur-sm sm:items-center sm:p-4"
      onKeyDown={handleDialogKeyDown}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          abortRunning();
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="card flex max-h-[calc(100dvh-1rem)] w-full max-w-2xl flex-col overflow-hidden sm:max-h-[85vh]"
      >
        <header className="flex items-start justify-between gap-3 border-b border-white/5 px-4 py-3">
          <div className="min-w-0">
            <h2 id="global-search-title" className="text-base font-semibold text-zinc-100">
              {t('globalSearch.title')}
            </h2>
            <p className="mt-0.5 text-xs leading-relaxed text-zinc-500">
              {t('globalSearch.subtitle', { max: GLOBAL_SEARCH_MAX_CONVERSATIONS })}
            </p>
          </div>
          <button
            type="button"
            data-testid="global-search-close"
            aria-label={t('search.close')}
            title={t('search.closeTitle')}
            onClick={() => {
              abortRunning();
              onClose();
            }}
            className="focus-ring shrink-0 rounded px-2 py-1 text-zinc-400 transition hover:bg-white/5 hover:text-zinc-200"
          >
            ✕
          </button>
        </header>

        <form
          className="flex flex-wrap items-center gap-2 border-b border-white/5 px-4 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            void startSearch();
          }}
        >
          <span aria-hidden className="text-sm text-zinc-500">
            🔍
          </span>
          <input
            ref={inputRef}
            data-testid="global-search-input"
            type="search"
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            placeholder={t('globalSearch.placeholder')}
            aria-label={t('globalSearch.aria')}
            autoFocus
            className="focus-ring min-w-0 flex-1 rounded-lg border border-white/10 bg-zinc-900/80 px-2.5 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-500"
          />
          <Button
            data-testid="global-search-submit"
            type="submit"
            className="px-3 py-1.5 text-xs"
            disabled={query.trim() === '' || running}
          >
            {t('globalSearch.submit')}
          </Button>
          {running ? (
            <Button
              data-testid="global-search-cancel"
              type="button"
              variant="ghost"
              className="px-3 py-1.5 text-xs"
              onClick={cancelSearch}
            >
              {t('common.cancel')}
            </Button>
          ) : null}
        </form>

        <div className="space-y-1.5 border-b border-white/5 px-4 py-2.5">
          <p
            data-testid="global-search-progress"
            aria-live="polite"
            className="flex items-center gap-2 text-[11px] leading-relaxed text-zinc-400"
          >
            {running ? <Spinner /> : null}
            <span>{statusText}</span>
          </p>
          <div
            role="progressbar"
            aria-label={t('globalSearch.progressAria')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="h-1 overflow-hidden rounded-full bg-white/5"
          >
            <div
              data-testid="global-search-progress-bar"
              className="h-full rounded-full bg-indigo-400/80 transition-[width] duration-200"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 sm:p-3">
          {failure !== null ? (
            <div className="p-1">
              <Alert>{failure}</Alert>
            </div>
          ) : null}

          {phase === 'idle' && failure === null ? (
            <div className="px-3 py-8 text-center">
              <div className="mx-auto grid size-10 place-items-center rounded-2xl bg-white/5 text-lg ring-1 ring-white/5">
                🔎
              </div>
              <p className="mt-2 text-sm font-medium text-zinc-300">
                {t('globalSearch.hint.title')}
              </p>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-zinc-500">
                {t('globalSearch.hint.body', { max: maxConversations })}
              </p>
            </div>
          ) : null}

          {phase === 'running' && hits.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-zinc-500">
              {t('globalSearch.runningPlaceholder')}
            </p>
          ) : null}

          {(phase === 'done' || phase === 'cancelled') &&
          activeQuery !== '' &&
          hits.length === 0 ? (
            <div data-testid="global-search-empty" className="px-3 py-8 text-center">
              <p className="text-sm text-zinc-300">{t('globalSearch.noHits')}</p>
              <p className="mt-1 text-xs leading-relaxed text-zinc-500">
                {t('globalSearch.noHits.body', { query: activeQuery })}
              </p>
            </div>
          ) : null}

          {groups.length > 0 ? (
            <div data-testid="global-search-results" className="space-y-2">
              {groups.map((group) => (
                <section
                  key={group.conversationId}
                  data-testid="global-search-group"
                  aria-label={t('globalSearch.groupAria', { title: group.conversationTitle })}
                  className="overflow-hidden rounded-xl border border-white/5 bg-white/[0.02]"
                >
                  <header className="flex items-baseline justify-between gap-2 border-b border-white/5 px-3 py-2">
                    <h3 className="min-w-0 truncate text-xs font-semibold text-zinc-200">
                      {group.conversationTitle}
                    </h3>
                    <span className="shrink-0 rounded-full bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-indigo-200">
                      {group.hits.length}
                    </span>
                  </header>
                  <ul className="divide-y divide-white/5">
                    {group.hits.map((hit) => (
                      <li key={hit.messageId}>
                        <button
                          type="button"
                          data-testid="global-search-hit"
                          onClick={() => {
                            abortRunning();
                            onOpenHit(hit.conversationId, hit.messageId);
                          }}
                          className="focus-ring block w-full px-3 py-2 text-left transition hover:bg-white/5"
                        >
                          <span className="flex items-baseline justify-between gap-2 text-[11px] text-zinc-500">
                            <span className="truncate font-medium text-zinc-400">
                              {hit.senderName}
                            </span>
                            <span className="shrink-0 tabular-nums">
                              {formatConversationTime(hit.createdAt, new Date(), language)}
                            </span>
                          </span>
                          <span
                            data-testid="global-search-snippet"
                            className="mt-0.5 block line-clamp-2 text-xs leading-relaxed break-words text-zinc-300"
                          >
                            {hit.snippet.segments.map((segment, index) =>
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
                            )}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
