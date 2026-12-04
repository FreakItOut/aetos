import type { ReactNode } from 'react';
import { Button } from '../components/ui';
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
      className="fixed inset-x-3 bottom-3 z-50 mx-auto w-auto max-w-sm overflow-hidden rounded-2xl border border-indigo-400/25 bg-zinc-900/95 text-zinc-100 shadow-2xl shadow-black/50 backdrop-blur sm:inset-x-auto sm:right-4 sm:bottom-4 sm:mx-0 sm:w-[22rem]"
    >
      <div className="h-0.5 bg-white/5" aria-hidden>
        <div
          className="h-full bg-indigo-400 transition-[width] duration-1000 ease-linear"
          style={{ width: `${progress}%` }}
        />
      </div>

      <div className="flex items-start gap-3 p-3.5">
        <span
          aria-hidden
          className="relative grid size-10 shrink-0 place-items-center rounded-full bg-indigo-500/20 text-lg ring-1 ring-indigo-400/30"
        >
          <span className="absolute inset-0 animate-ping rounded-full bg-indigo-400/10" />
          📞
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-semibold tracking-[0.14em] text-indigo-300 uppercase">
            {t('call.incoming')}
          </p>
          <p className="truncate text-sm font-semibold text-zinc-50" title={caller}>
            {caller}
          </p>
          <p id="incoming-call-desc" className="truncate text-xs text-zinc-400" title={title}>
            {title}
          </p>
          <p
            data-testid="incoming-countdown"
            className="mt-1 text-[11px] tabular-nums text-zinc-500"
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
          className={`focus-ring grid size-8 shrink-0 place-items-center rounded-lg border text-sm transition ${
            muted
              ? 'border-amber-400/20 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
              : 'border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10'
          }`}
        >
          {muted ? '🔕' : '🔔'}
        </button>
      </div>

      <div className="flex gap-2 border-t border-white/5 bg-black/20 px-3.5 py-2.5">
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
