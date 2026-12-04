/**
 * Dezenter Klingelton über WebAudio — kein Asset, keine neue Dependency.
 *
 * Browser-Autoplay: Ohne vorausgegangene Nutzer-Geste bleibt der Ton aus; die
 * Klingel-UI signalisiert dann nur visuell. `prefers-reduced-motion` wird von
 * der pulsierenden UI respektiert (globales CSS), der Ton ist davon unabhängig.
 */

import { currentPreferences } from '../lib/preferences';

const RING_CYCLE_MS = 2600;
const TONE_GAIN = 0.045;

function normalizedVolume(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}

interface AudioContextCtor {
  new (): AudioContext;
}

function audioContextCtor(): AudioContextCtor | null {
  if (typeof globalThis === 'undefined') return null;
  const candidate = (globalThis as unknown as { AudioContext?: AudioContextCtor })
    .AudioContext;
  return candidate ?? null;
}

/** Darf ohne weitere Geste Ton starten? Unbekannt = Versuch wagen. */
function userGestureSeen(): boolean {
  if (typeof navigator === 'undefined') return false;
  const activation = (navigator as unknown as { userActivation?: { hasBeenActive?: boolean } })
    .userActivation;
  return activation?.hasBeenActive !== false;
}

export class Ringtone {
  #ctx: AudioContext | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running = false;
  #volume = 1;

  get running(): boolean {
    return this.#running;
  }

  /** 0–1; wirkt auf nachfolgende Töne, auch während der Klingelsequenz. */
  setVolume(volume: number): void {
    this.#volume = normalizedVolume(volume);
  }

  /**
   * Startet die Sequenz (idempotent). Fehlt AudioContext oder blockt der
   * Browser Autoplay, bleibt es still — die UI klingelt weiter.
   */
  async start(): Promise<void> {
    if (this.#running) return;
    this.#running = true;

    this.setVolume(currentPreferences().calls.ringtoneVolume / 100);
    if (!userGestureSeen()) return;
    const Ctor = audioContextCtor();
    if (Ctor === null) return;

    let ctx: AudioContext;
    try {
      ctx = new Ctor();
    } catch {
      return;
    }
    this.#ctx = ctx;

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        this.#close();
        return;
      }
    }
    if (!this.#running || ctx.state !== 'running') {
      this.#close();
      return;
    }

    this.#playCycle(ctx);
    this.#timer = setInterval(() => {
      if (this.#ctx !== null) this.#playCycle(this.#ctx);
    }, RING_CYCLE_MS);
  }

  /** Stoppt sofort und gibt den AudioContext frei. */
  stop(): void {
    this.#running = false;
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    this.#close();
  }

  #playCycle(ctx: AudioContext): void {
    const start = ctx.currentTime + 0.02;
    this.#beep(ctx, 880, start, 0.16);
    this.#beep(ctx, 660, start + 0.24, 0.16);
    this.#beep(ctx, 880, start + 0.52, 0.16);
  }

  #beep(ctx: AudioContext, frequency: number, at: number, duration: number): void {
    try {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(frequency, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, TONE_GAIN * this.#volume), at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(at);
      oscillator.stop(at + duration + 0.02);
    } catch {
      // Einzelner Ton ist optional; nie den Call-Flow stören.
    }
  }

  #close(): void {
    const ctx = this.#ctx;
    this.#ctx = null;
    if (ctx === null) return;
    void ctx.close().catch(() => undefined);
  }
}

/** Gemeinsamer Klingelton (nur einer gleichzeitig). */
export const ringtone = new Ringtone();
