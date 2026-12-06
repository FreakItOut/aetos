import type { ReactNode } from 'react';
import { ClockIcon } from '../components/icons';
import { useT } from '../i18n/I18nProvider';

/**
 * Dezenter Hinweis über dem Composer: N Nachrichten warten auf Verbindung.
 * Verschwindet automatisch, sobald die Outbox leer ist.
 */
export function OutboxNotice({
  count,
  failed = 0,
  flushing = false,
  onSendNow,
}: {
  count: number;
  /** Davon endgültig fehlgeschlagen (max. Versuche) — manueller Retry nötig. */
  failed?: number | undefined;
  flushing?: boolean | undefined;
  onSendNow?: (() => void) | undefined;
}): ReactNode {
  const t = useT();
  if (count <= 0 && failed <= 0) return null;
  const pending = count;
  const label =
    pending === 0
      ? failed === 1
        ? t('chat.outbox.failedOne')
        : t('chat.outbox.failed', { count: failed })
      : pending === 1
        ? t('chat.outbox.bannerOne')
        : t('chat.outbox.banner', { count: pending });
  return (
    <div
      data-testid="outbox-banner"
      className="border-b border-nx-border bg-nx-surface/60 px-3 py-1.5 sm:px-4"
    >
      <div className="flex items-center justify-between gap-3 text-xs text-nx-muted">
        <span className="flex min-w-0 items-center gap-1.5" role="status" aria-live="polite">
          <ClockIcon
            size={13}
            className={`shrink-0 ${pending === 0 ? 'text-nx-danger' : 'text-nx-accent'}`}
          />
          <span className="truncate">{label}</span>
        </span>
        {onSendNow !== undefined ? (
          <button
            type="button"
            data-testid="outbox-send-now"
            disabled={flushing}
            onClick={onSendNow}
            className="focus-ring shrink-0 rounded px-2 py-1 font-medium text-nx-accent transition hover:bg-nx-accent-soft disabled:opacity-60"
          >
            {flushing ? t('chat.outbox.sending') : t('chat.outbox.sendNow')}
          </button>
        ) : null}
      </div>
    </div>
  );
}
