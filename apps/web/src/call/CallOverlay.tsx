import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Badge, Button, Spinner } from '../components/ui';
import { qualityLabel } from './callState';
import { routeLabel } from './callDiagnostics';
import type { UseCallResult } from './useCall';

/**
 * Sprachchat als angedocktes Panel (kein Modal):
 * - ab `lg` rechte Spalte im Chat-Layout (Chat bleibt voll bedienbar),
 * - darunter kompaktes Bottom-Panel, das sich auf eine Call-Leiste einklappen
 *   lässt; Chat + Composer bleiben erreichbar.
 *
 * Escape beendet den Call bewusst NICHT — verlassen wird nur über „Verlassen“.
 * Remote-Audio hängt unsichtbar im DOM (siehe `useCall`).
 */
export function CallOverlay({ call, title }: { call: UseCallResult; title: string }): ReactNode {
  const { status, endCall } = call;
  const active = status === 'active';
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const remoteTrack = call.remoteScreen?.track ?? null;

  /** Mobil: Panel auf die kompakte Call-Leiste reduzieren. */
  const [collapsed, setCollapsed] = useState(false);
  /** Info-/E2EE-Details im Panel. */
  const [detailsOpen, setDetailsOpen] = useState(false);
  /** Mobil-Hinweis „nur im WLAN" — standardmäßig eingeklappt. */
  const [networkHintOpen, setNetworkHintOpen] = useState(false);

  // Remote-Screen-Video an das <video>-Element binden und beim Wechsel/Ende lösen.
  useEffect(() => {
    const element = videoRef.current;
    if (remoteTrack === null || element === null) return;
    remoteTrack.attach(element);
    return () => {
      remoteTrack.detach(element);
    };
  }, [remoteTrack]);

  // Auf breiten Screens ist das Panel eine feste Spalte — Einklappen aufheben.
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
      Verbunden · {call.durationLabel}
    </Badge>
  ) : status === 'ringing' ? (
    <Badge tone="brand">
      <span className="inline-block size-1.5 animate-pulse rounded-full bg-indigo-300" />
      Klingelt …
    </Badge>
  ) : status === 'connecting' ? (
    <Badge>
      <Spinner /> Warte auf Verbindung
    </Badge>
  ) : (
    <Badge tone="neutral">Fehler</Badge>
  );

  if (collapsed) {
    return (
      <aside
        aria-label="Sprachchat"
        data-testid="call-overlay"
        data-collapsed="true"
        className="flex shrink-0 flex-col overflow-hidden rounded-t-2xl border-t border-white/10 bg-zinc-900/90 text-zinc-100 shadow-[0_-12px_32px_-18px_rgba(0,0,0,0.8)] backdrop-blur lg:hidden"
      >
        <div className="flex items-center gap-2 px-3 py-2">
          <span
            aria-hidden
            className={`size-2 shrink-0 rounded-full ${active ? 'animate-pulse bg-emerald-400' : 'bg-zinc-500'}`}
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-zinc-100">{title}</p>
            <p className="truncate text-[10px] text-zinc-400">
              {active
                ? `Verbunden · ${call.durationLabel}`
                : status === 'ringing'
                  ? 'Klingelt …'
                  : status === 'connecting'
                    ? 'Warte auf Verbindung'
                    : 'Fehler'}
            </p>
          </div>
          {call.sframe ? (
            <span
              aria-hidden
              title="E2EE (SFrame)"
              className="shrink-0 text-[10px] text-emerald-300"
            >
              🔒
            </span>
          ) : null}
          <button
            type="button"
            data-testid="call-mute"
            aria-label={call.micEnabled ? 'Mikrofon stummschalten' : 'Mikrofon aktivieren'}
            title={call.micEnabled ? 'Mikrofon stummschalten' : 'Mikrofon aktivieren'}
            disabled={!active}
            onClick={() => void call.toggleMic()}
            className={`focus-ring grid size-8 shrink-0 place-items-center rounded-lg border text-sm transition disabled:cursor-not-allowed disabled:opacity-50 ${
              call.micEnabled
                ? 'border-white/10 bg-white/5 hover:bg-white/10'
                : 'border-rose-400/20 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
            }`}
          >
            {call.micEnabled ? '🎙️' : '🔇'}
          </button>
          <button
            type="button"
            data-testid="call-expand"
            aria-label="Call vergrößern"
            title="Call vergrößern"
            aria-expanded={false}
            onClick={() => setCollapsed(false)}
            className="focus-ring grid size-8 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/5 text-xs text-zinc-300 transition hover:bg-white/10"
          >
            ▴
          </button>
          <Button
            data-testid="call-leave"
            variant="danger"
            className="px-2.5 py-1.5 text-xs"
            onClick={() => void endCall()}
          >
            Verlassen
          </Button>
        </div>
      </aside>
    );
  }

  return (
    <aside
      aria-label="Sprachchat"
      data-testid="call-overlay"
      className="flex max-h-[45dvh] min-h-0 shrink-0 flex-col overflow-hidden rounded-t-2xl border-t border-white/10 bg-zinc-900/85 text-zinc-100 shadow-[0_-12px_32px_-18px_rgba(0,0,0,0.8)] backdrop-blur lg:max-h-none lg:w-[344px] lg:rounded-none lg:border-t-0 lg:border-l lg:shadow-[-12px_0_32px_-20px_rgba(0,0,0,0.8)]"
    >
      {/* ── Kopf: Titel, Status, Qualität, E2EE ─────────────────────────── */}
      <header className="flex shrink-0 items-start gap-2 border-b border-white/10 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-semibold tracking-[0.14em] text-indigo-300 uppercase">
            Sprachchat
          </p>
          <h2 className="truncate text-sm font-semibold text-zinc-100" title={title}>
            {title}
          </h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {statusBadge}
            {call.sframe && call.remoteEncryption !== 'partial' ? (
              <span data-testid="call-sframe">
                <Badge tone="success">🔒 E2EE (SFrame)</Badge>
              </span>
            ) : null}
            {call.remoteEncryption === 'partial' ? (
              <span data-testid="call-sframe-incomplete">
                <Badge tone="neutral">⚠ E2EE unvollständig</Badge>
              </span>
            ) : null}
            <Badge tone={call.quality === 'poor' ? 'neutral' : 'brand'}>
              Qualität: {qualityLabel(call.quality)}
            </Badge>
          </div>
        </div>
        <button
          type="button"
          data-testid="call-collapse"
          aria-label="Call einklappen"
          title="Call einklappen"
          aria-expanded
          onClick={() => setCollapsed(true)}
          className="focus-ring -mr-1 grid size-8 shrink-0 place-items-center rounded-lg text-sm text-zinc-400 transition hover:bg-white/5 hover:text-zinc-200 lg:hidden"
        >
          ▾
        </button>
      </header>

      {/* ── Inhalt (scrollbar) ──────────────────────────────────────────── */}
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain px-3 py-2.5">
        {call.error !== null ? (
          <Alert>
            <div className="flex items-start justify-between gap-2">
              <span>{call.error}</span>
              <button
                type="button"
                className="focus-ring shrink-0 rounded px-1 text-xs text-rose-200/80 hover:text-rose-100"
                aria-label="Fehler schließen"
                onClick={call.clearError}
              >
                ✕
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
            Mindestens ein Teilnehmer nutzt keine SFrame-Verschlüsselung.
          </p>
        ) : null}

        {/* Teilnehmer */}
        <section className="rounded-xl border border-white/5 bg-black/20 p-2">
          <div className="mb-1 flex items-center justify-between gap-2 px-1">
            <h3 className="text-[10px] font-semibold tracking-[0.12em] text-zinc-500 uppercase">
              Teilnehmer ({call.participants.length})
            </h3>
            {call.participants.some((participant) => participant.isSpeaking) ? (
              <span className="text-[10px] font-medium text-emerald-300">spricht</span>
            ) : null}
          </div>
          {call.participants.length === 0 ? (
            <p className="px-1 py-2 text-center text-xs text-zinc-500">Noch niemand im Raum.</p>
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
                    className={`grid size-7 shrink-0 place-items-center rounded-full bg-white/5 text-[10px] font-semibold text-zinc-200 transition-shadow ${
                      participant.isSpeaking
                        ? 'ring-2 ring-emerald-400/80 ring-offset-2 ring-offset-zinc-900'
                        : 'ring-2 ring-transparent ring-offset-2 ring-offset-zinc-900'
                    }`}
                  >
                    {initials(participant.name)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs text-zinc-200">
                    {participant.name}
                  </span>
                  <span className="sr-only">{participant.isSpeaking ? 'spricht' : 'still'}</span>
                  {participant.isSpeaking ? (
                    <span
                      aria-hidden
                      className="text-[9px] font-medium tracking-wide text-emerald-300 uppercase"
                    >
                      spricht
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
            <div className="overflow-hidden rounded-lg border border-white/10 bg-black">
              <video
                ref={videoRef}
                data-testid="remote-screen"
                autoPlay
                playsInline
                muted
                className="max-h-40 w-full object-contain"
              />
            </div>
            <p className="mt-1 truncate text-[10px] text-zinc-400">
              Bildschirm von {call.remoteScreen.participantName}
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
            <span aria-hidden className="mt-px text-[11px]">
              🔒
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={`block text-[10px] leading-snug font-medium ${
                  call.sframe ? 'text-emerald-200/90' : 'text-sky-200/90'
                }`}
              >
                {call.sframe
                  ? 'Medien sind Ende-zu-Ende-verschlüsselt (SFrame); der SFU sieht nur Chiffrat.'
                  : 'Medien sind transportverschlüsselt (DTLS-SRTP); SFrame-E2EE folgt.'}
              </span>
              <span className="mt-0.5 block text-[10px] leading-snug text-zinc-400">
                {detailsOpen
                  ? 'Beim Screen-Share wird auch Systemaudio übertragen, sofern Browser und Betriebssystem es freigeben.'
                  : 'Details'}
              </span>
            </span>
            <span aria-hidden className="mt-px shrink-0 text-[10px] text-zinc-500">
              {detailsOpen ? '▴' : '▾'}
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
            <span aria-hidden className="text-[11px]">
              📶
            </span>
            <span className="min-w-0 flex-1 text-[10px] text-zinc-400">
              Handy-Anrufe nur im WLAN
            </span>
            <span aria-hidden className="shrink-0 text-[10px] text-zinc-500">
              {networkHintOpen ? '▴' : '▾'}
            </span>
          </button>
          {networkHintOpen ? (
            <p
              data-testid="call-network-hint"
              className="px-2 pb-2 text-[10px] leading-snug text-zinc-500"
            >
              Sprachanrufe übertragen dauerhaft Daten. Im Mobilfunknetz kann das Datenvolumen
              belasten — im WLAN ist es stabiler und günstiger.
            </p>
          ) : null}
        </div>

        {/* Diagnose/Agreement: gleicher Fingerprint bei allen Teilnehmern. */}
        {call.diagnostics !== null && call.diagnostics !== undefined ? (
          <div
            data-testid="call-diagnostics"
            className="flex items-center justify-between gap-2 px-0.5 text-[10px] text-zinc-500"
          >
            <span className="truncate">Verbindung: {routeLabel(call.diagnostics.route)}</span>
            <span className="shrink-0 tabular-nums">
              {call.diagnostics.rttMs !== null ? `${call.diagnostics.rttMs} ms RTT` : 'RTT —'}
            </span>
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-2 px-0.5 text-[10px] text-zinc-500">
          <span
            data-testid="call-key-fp"
            className="font-mono"
            title="Call-Key-Fingerprint (SHA-256, 8 Hex)"
          >
            Key {call.keyFingerprint ?? '—'}
          </span>
          <span className="sr-only" data-testid="call-screen-encrypted">
            {call.screenEncrypted ? 'true' : 'false'}
          </span>
          <span className="sr-only" data-testid="call-remote-e2ee">
            {call.remoteEncryption}
          </span>
          <span className="truncate">{call.sframe ? 'SFrame aktiv' : 'Transport-E2EE'}</span>
        </div>
      </div>

      {/* ── Steuerung ───────────────────────────────────────────────────── */}
      <footer className="shrink-0 space-y-2 border-t border-white/10 bg-zinc-950/40 px-3 py-2.5">
        <div className="grid grid-cols-2 gap-1.5">
          <Button
            data-testid="call-mute"
            variant={call.micEnabled ? 'ghost' : 'danger'}
            className="col-span-2 px-2 py-1.5 text-xs"
            disabled={!active}
            onClick={() => void call.toggleMic()}
            title={call.micEnabled ? 'Mikrofon stummschalten' : 'Mikrofon aktivieren'}
          >
            {call.micEnabled ? '🎙️ Mikrofon an' : '🔇 Stumm'}
          </Button>
          <Button
            data-testid="call-share-text"
            variant={call.screenShare === 'text' ? 'primary' : 'ghost'}
            className="px-2 py-1.5 text-xs"
            disabled={!active}
            onClick={() => void call.setScreenShareMode('text')}
            title="Bildschirm teilen (Text/Schärfe)"
          >
            🖥️ Text
          </Button>
          <Button
            data-testid="call-share-motion"
            variant={call.screenShare === 'motion' ? 'primary' : 'ghost'}
            className="px-2 py-1.5 text-xs"
            disabled={!active}
            onClick={() => void call.setScreenShareMode('motion')}
            title="Bildschirm teilen (Bewegung/Framerate)"
          >
            🎞️ Bewegung
          </Button>
          {call.screenShare !== 'off' ? (
            <Button
              data-testid="call-share-stop"
              variant="subtle"
              className="col-span-2 px-2 py-1.5 text-xs"
              disabled={!active}
              onClick={() => void call.setScreenShareMode(null)}
            >
              Teilen beenden
            </Button>
          ) : null}
        </div>

        <div className="flex items-end gap-1.5">
          <label className="min-w-0 flex-1">
            <span className="mb-1 block text-[10px] font-medium tracking-[0.1em] text-zinc-500 uppercase">
              Mikrofon
            </span>
            <select
              value={call.activeMicDeviceId ?? ''}
              disabled={!active || call.micDevices.length === 0}
              onChange={(event) => void call.selectMicDevice(event.target.value)}
              className="focus-ring w-full rounded-lg border border-white/10 bg-zinc-900/80 px-2 py-1.5 text-xs text-zinc-100 disabled:opacity-60"
            >
              {call.micDevices.length === 0 ? (
                <option value="">Kein Mikrofon gefunden</option>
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
            aria-label="Geräteliste aktualisieren"
            title="Geräteliste aktualisieren"
            onClick={() => void call.refreshDevices()}
          >
            ⟳
          </Button>
        </div>

        {call.canEndCallForAll ? (
          <Button
            data-testid="call-end-all"
            variant="subtle"
            className="w-full px-2 py-1.5 text-xs text-rose-200 hover:bg-rose-500/10"
            title="Beendet den Anruf für alle Teilnehmer (nur Initiator)"
            onClick={() => void call.endCallForAll()}
          >
            Für alle beenden
          </Button>
        ) : null}

        <Button
          data-testid="call-leave"
          variant="danger"
          className="w-full px-2 py-1.5 text-xs"
          onClick={() => void endCall()}
        >
          Verlassen
        </Button>
      </footer>
    </aside>
  );
}

/** Initialen für den Teilnehmer-Avatar (max. zwei Buchstaben). */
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
