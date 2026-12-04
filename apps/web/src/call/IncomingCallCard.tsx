import type { ReactNode } from 'react';
import { Button } from '../components/ui';
import { BellIcon, BellOffIcon, PhoneIcon } from '../components/icons';
import type { IncomingCallState } from './callSignaling';
import { useT } from '../i18n/I18nProvider';

/**
 * Kleine, global sichtbare Klingel-Karte (kein Vollbild-Modal): Anrufer,
 * Konversation, Countdown, Annehmen/Ablehnen, Ton stumm.
 */
export function IncomingCallCard({
  incoming,
  remainingMs,
  muted,
  busy,
  onAccept,
  onDecline,
  onToggleMute,
}: {
  incoming: IncomingCallState;
  remainingMs: number;
  muted: boolean;
  /** Es läuft bereits ein Call → nur „Besetzt"-Ablehnung anbieten. */
  busy: boolean;
  onAccept: () => void;
  onDecline: (busy: boolean) => void;
  onToggleMute: () => void;
}): ReactNode {
  const t = useT();
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const title = incoming.conversationTitle;
  const caller = incoming.call.initiatorName;
  const progress = Math.max(0, Math.min(100, (remainingMs / 60_000) * 100));

  return (
    <section
      role="alertdialog"
      aria-label={t('call.incomingAria')}
      aria-describedby="incoming-call-desc"
      data-testid="incoming-call"
      className="fixed inset-x-3 bottom-3 z-50 mx-auto w-auto max-w-sm overflow-hidden rounded-2xl border border-nx-accent-border bg-nx-surface/95 text-nx-text shadow-[var(--nx-shadow-pop)] backdrop-blur sm:inset-x-auto sm:right-4 sm:bottom-4 sm:mx-0 sm:w-[22rem]"
    >
      <div className="h-0.5 bg-nx-surface-2" aria-hidden>
        <div
          className="h-full bg-[var(--nx-accent)] transition-[width] duration-1000 ease-linear"
          style={{ width: `${progress}%` }}
        />
      </div>

      <div className="flex items-start gap-3 p-3.5">
        <span
          aria-hidden
          className="relative grid size-10 shrink-0 place-items-center rounded-full bg-nx-accent-soft text-nx-accent ring-1 ring-[var(--nx-accent-border)]"
        >
          <span className="absolute inset-0 animate-ping rounded-full bg-[var(--nx-accent-soft)]" />
          <PhoneIcon size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-semibold tracking-[0.14em] text-nx-accent uppercase">
            {t('call.incoming')}
          </p>
          <p className="truncate text-sm font-semibold text-nx-text" title={caller}>
            {caller}
          </p>
          <p id="incoming-call-desc" className="truncate text-xs text-nx-muted" title={title}>
            {title}
          </p>
          <p
            data-testid="incoming-countdown"
            className="mt-1 text-[11px] tabular-nums text-nx-faint"
            aria-live="off"
          >
            {t('call.remaining', { seconds })}
          </p>
        </div>
        <button
          type="button"
          data-testid="incoming-mute"
          aria-label={muted ? t('call.ringToneOn') : t('call.ringToneOff')}
          title={muted ? t('call.ringToneOn') : t('call.ringToneOff')}
          aria-pressed={muted}
          onClick={onToggleMute}
          className={`focus-ring grid size-10 shrink-0 place-items-center rounded-[var(--nx-radius-control)] border transition ${
            muted
              ? 'border-nx-warning-border bg-nx-warning-soft text-nx-warning hover:bg-nx-warning-soft-strong'
              : 'border-nx-border bg-nx-surface-2 text-nx-muted hover:bg-nx-surface-3'
          }`}
        >
          {muted ? <BellOffIcon size={16} /> : <BellIcon size={16} />}
        </button>
      </div>

      <div className="flex gap-2 border-t border-nx-border bg-nx-bg/40 px-3.5 py-2.5">
        <Button
          data-testid={busy ? 'incoming-busy' : 'incoming-accept'}
          className="min-w-0 flex-1 px-2.5 py-1.5 text-xs"
          variant={busy ? 'danger' : 'primary'}
          onClick={busy ? () => onDecline(true) : onAccept}
        >
          {busy ? t('call.busy') : t('call.accept')}
        </Button>
        <Button
          data-testid="incoming-decline"
          className="min-w-0 flex-1 px-2.5 py-1.5 text-xs"
          variant="danger"
          onClick={() => onDecline(false)}
        >
          {t('call.decline')}
        </Button>
      </div>
    </section>
  );
}
