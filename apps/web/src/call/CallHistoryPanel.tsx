import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { CallSummary, ConversationSummary } from '@nexus/protocol';
import { Alert, Badge, Button, Spinner } from '../components/ui';
import {
  ArrowDownLeftIcon,
  ArrowUpRightIcon,
  CloseIcon,
  PhoneIcon,
} from '../components/icons';
import { formatConversationTime } from '../chat/timeFormat';
import { conversationTitle } from '../chat/conversationSort';
import { apiClient } from '../lib/client';
import {
  callDirection,
  callDirectionLabel,
  callDurationLabel,
  callHistoryStatus,
  callHistoryStatusLabel,
  mergeCallPages,
  nextCallHistoryBefore,
} from './callSignaling';
import { useI18n } from '../i18n/I18nProvider';

const PAGE_SIZE = 50;

/**
 * Anrufhistorie der letzten 50 Anrufe mit „Mehr laden" (Cursor `before`).
 * Klick öffnet die Konversation; „Zurückrufen" startet direkt einen neuen Anruf.
 */
export function CallHistoryPanel({
  myUserId,
  conversations,
  onClose,
  onOpenConversation,
  onRedial,
}: {
  myUserId: string | null;
  conversations: ConversationSummary[];
  onClose: () => void;
  onOpenConversation: (conversationId: string) => void;
  onRedial: (conversationId: string) => void;
}): ReactNode {
  const { language, t } = useI18n();
  const [calls, setCalls] = useState<CallSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const page = await apiClient.callHistory({ limit: PAGE_SIZE });
        if (cancelled) return;
        setCalls(page);
        setHasMore(page.length >= PAGE_SIZE);
      } catch (cause) {
        if (cancelled) return;
        setError(cause instanceof Error ? cause.message : t('call.history.loadError'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function loadMore(): Promise<void> {
    const before = nextCallHistoryBefore(calls);
    if (before === null || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await apiClient.callHistory({ limit: PAGE_SIZE, before });
      if (!mountedRef.current) return;
      setCalls((current) => mergeCallPages(current, page));
      setHasMore(page.length >= PAGE_SIZE);
    } catch (cause) {
      if (!mountedRef.current) return;
      setError(cause instanceof Error ? cause.message : t('call.history.loadMoreError'));
    } finally {
      if (mountedRef.current) setLoadingMore(false);
    }
  }

  function titleFor(conversationId: string): string {
    const conversation = conversations.find((item) => item.id === conversationId);
    return conversation !== undefined
      ? conversationTitle(conversation, myUserId, language)
      : t('call.history.unknownConversation');
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-nx-overlay p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="presentation"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={t('call.history.title')}
        data-testid="call-history"
        className="card flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-b-none sm:max-w-lg sm:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-center justify-between gap-3 border-b border-nx-border px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-nx-text">{t('call.history.title')}</h2>
            <p className="text-[11px] text-nx-faint">
              {t('call.history.subtitle', {
                count: calls.length > 0 ? calls.length : PAGE_SIZE,
              })}
            </p>
          </div>
          <div className="flex items-center gap-1">
            <Button
              data-testid="call-history-close"
              variant="ghost"
              className="nx-btn-icon"
              aria-label={t('call.history.close')}
              onClick={onClose}
            >
              <CloseIcon size={16} />
            </Button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-nx-muted">
              <Spinner /> {t('call.history.loading')}
            </div>
          ) : null}

          {error !== null ? (
            <div className="p-2">
              <Alert>{error}</Alert>
            </div>
          ) : null}

          {!loading && error === null && calls.length === 0 ? (
            <div className="px-3 py-10 text-center text-sm text-nx-faint">
              {t('call.history.empty')}
            </div>
          ) : null}

          {calls.length > 0 ? (
            <ul data-testid="call-history-list" className="divide-y divide-nx-border">
              {calls.map((call) => {
                const direction = callDirection(call, myUserId);
                const status = callHistoryStatus(call);
                const title = titleFor(call.conversationId);
                const counterpart =
                  direction === 'outgoing'
                    ? title
                    : (call.initiatorName.trim() !== '' ? call.initiatorName : title);
                return (
                  <li
                    key={call.id}
                    data-testid="call-history-item"
                    data-direction={direction}
                    data-status={status}
                    className="flex items-center gap-2 px-1 py-2"
                  >
                    <button
                      type="button"
                      className="focus-ring flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-nx-surface-2"
                      title={`${callDirectionLabel(direction, language)} · ${title}`}
                      onClick={() => onOpenConversation(call.conversationId)}
                    >
                      <span
                        aria-hidden
                        className={`grid size-8 shrink-0 place-items-center rounded-full text-sm ${
                          direction === 'outgoing'
                            ? 'bg-nx-info-soft text-nx-info'
                            : status === 'missed' || status === 'declined'
                              ? 'bg-nx-danger-soft text-nx-danger'
                              : 'bg-nx-success-soft text-nx-success'
                        }`}
                      >
                        {direction === 'outgoing' ? (
                          <ArrowUpRightIcon size={14} />
                        ) : (
                          <ArrowDownLeftIcon size={14} />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-nx-text">
                            {counterpart}
                          </span>
                          <Badge tone={status === 'answered' ? 'success' : 'neutral'}>
                            {callHistoryStatusLabel(status, language)}
                          </Badge>
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-nx-faint">
                          <span>{callDirectionLabel(direction, language)}</span>
                          <span aria-hidden>·</span>
                          <span>
                            {formatConversationTime(call.startedAt, new Date(), language)}
                          </span>
                          <span aria-hidden>·</span>
                          <span data-testid="call-history-duration" className="tabular-nums">
                            {callDurationLabel(call)}
                          </span>
                        </span>
                      </span>
                    </button>
                    <Button
                      data-testid="call-history-redial"
                      variant="ghost"
                      className="shrink-0 px-2 py-1 text-[11px]"
                      title={t('call.history.redial')}
                      aria-label={t('call.history.redialAria', { name: counterpart })}
                      onClick={() => onRedial(call.conversationId)}
                    >
                      <PhoneIcon size={14} />
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : null}

          {hasMore && !loading ? (
            <div className="flex justify-center p-2">
              <Button
                data-testid="call-history-load-more"
                variant="ghost"
                className="px-3 py-1.5 text-xs"
                pending={loadingMore}
                onClick={() => void loadMore()}
              >
                {t('call.history.loadMore')}
              </Button>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
