import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Badge, Button, Spinner } from '../components/ui';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  LockIcon,
  MicIcon,
  MicOffIcon,
  RefreshIcon,
  WifiIcon,
} from '../components/icons';
import { qualityLabel } from './callState';
import { routeLabel } from './callDiagnostics';
import type { UseCallResult } from './useCall';
import { useI18n } from '../i18n/I18nProvider';

/**
 * Sprachchat als angedocktes Panel (kein Modal):
 * - ab `lg` rechte Spalte im Chat-Layout (Chat bleibt voll bedienbar),
 * - darunter kompaktes Bottom-Panel, das sich auf eine Call-Leiste einklappen
 *   lÃ¤sst; Chat + Composer bleiben erreichbar.
 *
 * Escape beendet den Call bewusst NICHT â€” verlassen wird nur Ã¼ber â€žVerlassenâ€œ.
 * Remote-Audio hÃ¤ngt unsichtbar im DOM (siehe `useCall`).
 */
export function CallOverlay({ call, title }: { call: UseCallResult; title: string }): ReactNode {
  const { language, t } = useI18n();
  const { status, endCall } = call;
  const active = status === 'active';
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const remoteTrack = call.remoteScreen?.track ?? null;

  /** Mobil: Panel auf die kompakte Call-Leiste reduzieren. */
  const [collapsed, setCollapsed] = useState(false);
  /** Info-/E2EE-Details im Panel. */
  const [detailsOpen, setDetailsOpen] = useState(false);
  /** Mobil-Hinweis â€žnur im WLAN" â€” standardmÃ¤ÃŸig eingeklappt. */
  const [networkHintOpen, setNetworkHintOpen] = useState(false);

  // Remote-Screen-Video an das <video>-Element binden und beim Wechsel/Ende lÃ¶sen.
  useEffect(() => {
    const element = videoRef.current;
    if (remoteTrack === null || element === null) return;
    remoteTrack.attach(element);
    return () => {
      remoteTrack.detach(element);
    };
  }, [remoteTrack]);

  // Auf breiten Screens ist das Panel eine feste Spalte â€” Einklappen aufheben.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(min-width: 1024px)');
    const onChange = (): void => {
      if (query.matches) setCollapsed(false);
    };
    onChange();
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  if (status === 'idle') return null;

  const statusBadge = active ? (
    <Badge tone="success">
      <span className="inline-block size-1.5 animate-pulse rounded-full bg-emerald-400" />
      {t('call.connected', { duration: call.durationLabel })}
    </Badge>
  ) : status === 'ringing' ? (
    <Badge tone="brand">
      <span className="inline-block size-1.5 animate-pulse rounded-full bg-nx-accent" />
      {t('call.ringing')}
    </Badge>
  ) : status === 'connecting' ? (
    <Badge>
      <Spinner /> {t('call.connecting')}
    </Badge>
  ) : (
    <Badge tone="neutral">{t('call.error')}</Badge>
  );

  if (collapsed) {
    return (
      <aside
        aria-label={t('call.sidebar')}
        data-testid="call-overlay"
        data-collapsed="true"
        className="flex shrink-0 flex-col overflow-hidden rounded-t-2xl border-t border-nx-border bg-nx-surface/95 text-nx-text shadow-[0_-12px_32px_-18px_rgba(0,0,0,0.8)] backdrop-blur lg:hidden"
      >
        <div className="flex items-center gap-2 px-3 py-2">
          <span
            aria-hidden
            className={`size-2 shrink-0 rounded-full ${active ? 'animate-pulse bg-emerald-400' : 'bg-nx-faint'}`}
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-nx-text">{title}</p>
            <p className="truncate text-[10px] text-nx-muted">
              {active
                ? t('call.connected', { duration: call.durationLabel })
                : status === 'ringing'
                  ? t('call.ringing')
                  : status === 'connecting'
                    ? t('call.connecting')
                    : t('call.error')}
            </p>
          </div>
          {call.sframe ? (
            <span
              aria-hidden
              title="E2EE (SFrame)"
              className="shrink-0 text-[10px] text-emerald-300"
            >
              <LockIcon size={12} />
            </span>
          ) : null}
          <button
            type="button"
            data-testid="call-mute"
            aria-label={call.micEnabled ? t('call.mute') : t('call.unmute')}
            title={call.micEnabled ? t('call.mute') : t('call.unmute')}
            disabled={!active}
            onClick={() => void call.toggleMic()}
            className={`focus-ring grid size-9 shrink-0 place-items-center rounded-lg border text-sm transition disabled:cursor-not-allowed disabled:opacity-50 ${
              call.micEnabled
                ? 'border-nx-border bg-nx-surface-2 hover:bg-nx-surface-3'
                : 'border-rose-400/20 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
            }`}
          >
            {call.micEnabled ? <MicIcon size={15} /> : <MicOffIcon size={15} />}
          </button>
          <button
            type="button"
            data-testid="call-expand"
            aria-label={t('call.expand')}
            title={t('call.expand')}
            aria-expanded={false}
            onClick={() => setCollapsed(false)}
            className="focus-ring grid size-9 shrink-0 place-items-center rounded-lg border border-nx-border bg-nx-surface-2 text-nx-muted transition hover:bg-nx-surface-3"
          >
            <ChevronUpIcon size={16} />
          </button>
          <Button
            data-testid="call-leave"
            variant="danger"
            className="px-2.5 py-1.5 text-xs"
            onClick={() => void endCall()}
          >
            {t('call.leave')}
          </Button>
        </div>
      </aside>
    );
  }

  return (
    <aside
      aria-label={t('call.sidebar')}
      data-testid="call-overlay"
      className="flex max-h-[45dvh] min-h-0 shrink-0 flex-col overflow-hidden rounded-t-2xl border-t border-nx-border bg-nx-surface/95 text-nx-text shadow-[0_-12px_32px_-18px_rgba(0,0,0,0.8)] backdrop-blur lg:max-h-none lg:w-[344px] lg:rounded-none lg:border-t-0 lg:border-l lg:shadow-[-12px_0_32px_-20px_rgba(0,0,0,0.8)]"
    >
      {/* â”€â”€ Kopf: Titel, Status, QualitÃ¤t, E2EE â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */}
      <header className="flex shrink-0 items-start gap-2 border-b border-nx-border px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-semibold tracking-[0.14em] text-nx-accent uppercase">
            {t('call.sidebar')}
          </p>
          <h2 className="truncate text-sm font-semibold text-nx-text" title={title}>
            {title}
          </h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {statusBadge}
            {call.sframe && call.remoteEncryption !== 'partial' ? (
              <span data-testid="call-sframe">
                <Badge tone="success">{t('call.e2eeSframe')}</Badge>
              </span>
            ) : null}
            {call.remoteEncryption === 'partial' ? (
              <span data-testid="call-sframe-incomplete">
                <Badge tone="neutral">{t('call.e2eeIncomplete')}</Badge>
              </span>
            ) : null}
            <Badge tone={call.quality === 'poor' ? 'neutral' : 'brand'}>
              {t('call.quality', { quality: qualityLabel(call.quality, language) })}
            </Badge>
          </div>
        </div>
        <button
          type="button"
          data-testid="call-collapse"
          aria-label={t('call.collapse')}
          title={t('call.collapse')}
          aria-expanded
          onClick={() => setCollapsed(true)}
          className="focus-ring -mr-1 grid size-9 shrink-0 place-items-center rounded-lg text-nx-muted transition hover:bg-nx-surface-2 hover:text-nx-text lg:hidden"
        >
          <ChevronDownIcon size={16} />
        </button>
      </header>

      {/* â”€â”€ Inhalt (scrollbar) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */}
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain px-3 py-2.5">
        {call.error !== null ? (
          <Alert>
            <div className="flex items-start justify-between gap-2">
              <span>{call.error}</span>
              <button
                type="button"
                className="focus-ring shrink-0 rounded p-1 text-rose-200/80 hover:text-rose-100"
                aria-label={t('app.closeError')}
                onClick={call.clearError}
              >
                <CloseIcon size={14} />
              </button>
            </div>
          </Alert>
        ) : null}

        {call.notice !== null ? <Alert tone="info">{call.notice}</Alert> : null}

        {call.remoteEncryption === 'partial' ? (
          <p
            role="alert"
            className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-200"
          >
            {t('call.e2eePartialWarning')}
          </p>
        ) : null}

        {/* Teilnehmer */}
        <section className="rounded-xl border border-white/5 bg-black/20 p-2">
          <div className="mb-1 flex items-center justify-between gap-2 px-1">
            <h3 className="text-[10px] font-semibold tracking-[0.12em] text-nx-faint uppercase">
              {t('call.participants', { count: call.participants.length })}
            </h3>
            {call.participants.some((participant) => participant.isSpeaking) ? (
              <span className="text-[10px] font-medium text-emerald-300">
                {t('call.speaking')}
              </span>
            ) : null}
          </div>
          {call.participants.length === 0 ? (
            <p className="px-1 py-2 text-center text-xs text-nx-faint">{t('call.empty')}</p>
          ) : (
            <ul className="max-h-44 space-y-0.5 overflow-y-auto" data-testid="call-participants">
              {call.participants.map((participant) => (
                <li
                  key={participant.identity}
                  className="flex items-center gap-2 rounded-lg px-1 py-1"
                  data-testid="participant"
                  data-identity={participant.identity}
                >
                  <span
                    aria-hidden
                    className={`grid size-7 shrink-0 place-items-center rounded-full bg-nx-surface-2 text-[10px] font-semibold text-nx-text transition-shadow ${
                      participant.isSpeaking
                        ? 'ring-2 ring-emerald-400/80 ring-offset-2 ring-offset-[var(--nx-surface)]'
                        : 'ring-2 ring-transparent ring-offset-2 ring-offset-[var(--nx-surface)]'
                    }`}
                  >
                    {initials(participant.name)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs text-nx-text">
                    {participant.name}
                  </span>
                  <span className="sr-only">
                    {participant.isSpeaking ? t('call.speaking') : t('call.silent')}
                  </span>
                  {participant.isSpeaking ? (
                    <span
                      aria-hidden
                      className="text-[9px] font-medium tracking-wide text-emerald-300 uppercase"
                    >
                      {t('call.speaking')}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Remote-Screen-Share (Video), Audio bleibt versteckt. */}
        {call.remoteScreen !== null ? (
          <section>
            <div className="overflow-hidden rounded-lg border border-nx-border bg-black">
              <video
                ref={videoRef}
                data-testid="remote-screen"
                autoPlay
                playsInline
                muted
                className="max-h-40 w-full object-contain"
              />
            </div>
            <p className="mt-1 truncate text-[10px] text-nx-muted">
              {t('call.screenFrom', { name: call.remoteScreen.participantName })}
            </p>
          </section>
        ) : null}

        {/* E2EE-/Info-Hinweis: Kurzfassung sichtbar, Details aufklappbar. */}
        <div
          className={`rounded-lg border ${
            call.sframe
              ? 'border-emerald-400/15 bg-emerald-500/5'
              : 'border-sky-400/15 bg-sky-500/5'
          }`}
        >
          <button
            type="button"
            onClick={() => setDetailsOpen((value) => !value)}
            aria-expanded={detailsOpen}
            className="focus-ring flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left"
          >
            <span aria-hidden className="mt-px text-nx-accent">
              <LockIcon size={13} />
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={`block text-[10px] leading-snug font-medium ${
                  call.sframe ? 'text-emerald-200/90' : 'text-sky-200/90'
                }`}
              >
                {call.sframe ? t('call.e2eeOn') : t('call.e2eeTransport')}
              </span>
              <span className="mt-0.5 block text-[10px] leading-snug text-nx-muted">
                {detailsOpen ? t('call.detailsBody') : t('call.details')}
              </span>
            </span>
            <span aria-hidden className="mt-px shrink-0 text-nx-faint">
              {detailsOpen ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
            </span>
          </button>
        </div>

        {/* Mobiler, nicht aufdringlicher Netzhinweis (eingeklappt). */}
        <div className="rounded-lg border border-white/5 bg-white/[0.02]">
          <button
            type="button"
            data-testid="call-network-hint-toggle"
            aria-expanded={networkHintOpen}
            onClick={() => setNetworkHintOpen((value) => !value)}
            className="focus-ring flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left"
          >
            <span aria-hidden className="text-nx-muted">
              <WifiIcon size={13} />
            </span>
            <span className="min-w-0 flex-1 text-[10px] text-nx-muted">
              {t('call.networkHint')}
            </span>
            <span aria-hidden className="shrink-0 text-nx-faint">
              {networkHintOpen ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
            </span>
          </button>
          {networkHintOpen ? (
            <p
              data-testid="call-network-hint"
              className="px-2 pb-2 text-[10px] leading-snug text-nx-faint"
            >
              {t('call.networkHintBody')}
            </p>
          ) : null}
        </div>

        {/* Diagnose/Agreement: gleicher Fingerprint bei allen Teilnehmern. */}
        {call.diagnostics !== null && call.diagnostics !== undefined ? (
          <div
            data-testid="call-diagnostics"
            className="flex items-center justify-between gap-2 px-0.5 text-[10px] text-nx-faint"
          >
            <span className="truncate">
              {t('call.diagnostics', { route: routeLabel(call.diagnostics.route, language) })}
            </span>
            <span className="shrink-0 tabular-nums">
              {call.diagnostics.rttMs !== null
                ? t('call.rtt', { ms: call.diagnostics.rttMs })
                : t('call.rttUnknown')}
            </span>
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-2 px-0.5 text-[10px] text-nx-faint">
          <span
            data-testid="call-key-fp"
            className="font-mono"
            title={t('call.keyFingerprintTitle')}
          >
            {t('call.keyFingerprint', { fingerprint: call.keyFingerprint ?? 'â€”' })}
          </span>
          <span className="sr-only" data-testid="call-screen-encrypted">
            {call.screenEncrypted ? 'true' : 'false'}
          </span>
          <span className="sr-only" data-testid="call-remote-e2ee">
            {call.remoteEncryption}
          </span>
          <span className="truncate">
            {call.sframe ? t('call.sframeActive') : t('call.transportE2EE')}
          </span>
        </div>
      </div>

      {/* â”€â”€ Steuerung â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */}
      <footer className="shrink-0 space-y-2 border-t border-nx-border bg-nx-bg/60 px-3 py-2.5">
        <div className="grid grid-cols-2 gap-1.5">
          <Button
            data-testid="call-mute"
            variant={call.micEnabled ? 'ghost' : 'danger'}
            className="col-span-2 px-2 py-1.5 text-xs"
            disabled={!active}
            onClick={() => void call.toggleMic()}
            title={call.micEnabled ? t('call.mute') : t('call.unmute')}
          >
            {call.micEnabled ? t('call.micOn') : t('call.micOff')}
          </Button>
          <Button
            data-testid="call-share-text"
            variant={call.screenShare === 'text' ? 'primary' : 'ghost'}
            className="px-2 py-1.5 text-xs"
            disabled={!active}
            onClick={() => void call.setScreenShareMode('text')}
            title={t('call.shareTextTitle')}
          >
            {t('call.shareText')}
          </Button>
          <Button
            data-testid="call-share-motion"
            variant={call.screenShare === 'motion' ? 'primary' : 'ghost'}
            className="px-2 py-1.5 text-xs"
            disabled={!active}
            onClick={() => void call.setScreenShareMode('motion')}
            title={t('call.shareMotionTitle')}
          >
            {t('call.shareMotion')}
          </Button>
          {call.screenShare !== 'off' ? (
            <Button
              data-testid="call-share-stop"
              variant="subtle"
              className="col-span-2 px-2 py-1.5 text-xs"
              disabled={!active}
              onClick={() => void call.setScreenShareMode(null)}
            >
              {t('call.shareStop')}
            </Button>
          ) : null}
        </div>

        <div className="flex items-end gap-1.5">
          <label className="min-w-0 flex-1">
            <span className="mb-1 block text-[10px] font-medium tracking-[0.1em] text-nx-faint uppercase">
              {t('call.micSelect')}
            </span>
            <select
              value={call.activeMicDeviceId ?? ''}
              disabled={!active || call.micDevices.length === 0}
              onChange={(event) => void call.selectMicDevice(event.target.value)}
              className="focus-ring w-full rounded-lg border border-nx-border bg-nx-surface-2 px-2 py-1.5 text-xs text-nx-text disabled:opacity-60"
            >
              {call.micDevices.length === 0 ? (
                <option value="">{t('call.noMic')}</option>
              ) : null}
              {call.micDevices.map((device) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.label}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="subtle"
            className="px-2 py-1.5 text-xs"
            aria-label={t('call.refreshDevices')}
            title={t('call.refreshDevices')}
            onClick={() => void call.refreshDevices()}
          >
            <RefreshIcon size={14} />
          </Button>
        </div>

        {call.canEndCallForAll ? (
          <Button
            data-testid="call-end-all"
            variant="subtle"
            className="w-full px-2 py-1.5 text-xs text-rose-200 hover:bg-rose-500/10"
            title={t('call.endAllTitle')}
            onClick={() => void call.endCallForAll()}
          >
            {t('call.endAll')}
          </Button>
        ) : null}

        <Button
          data-testid="call-leave"
          variant="danger"
          className="w-full px-2 py-1.5 text-xs"
          onClick={() => void endCall()}
        >
          {t('call.leave')}
        </Button>
      </footer>
    </aside>
  );
}

/** Initialen fÃ¼r den Teilnehmer-Avatar (max. zwei Buchstaben). */
function initials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
  if (parts.length === 0) return '?';
  const first = parts[0]?.[0] ?? '';
  const second = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return `${first}${second}`.toUpperCase() || '?';
}

