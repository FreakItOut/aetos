/**
 * Kurzer WebAudio-Hinweis für Benachrichtigungen. Kein Asset, keine Dependency.
 * Fehler/Autoplay-Blockaden bleiben still und stören den Notification-Flow nie.
 */

interface AudioContextCtor {
  new (): AudioContext;
}

let context: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (typeof globalThis === 'undefined') return null;
  const Ctor = (globalThis as unknown as { AudioContext?: AudioContextCtor }).AudioContext;
  if (Ctor === undefined) return null;
  try {
    context ??= new Ctor();
    return context;
  } catch {
    return null;
  }
}

/** Zwei dezente, kurze Töne (D5 → A4). */
export function playNotificationSound(): void {
  const ctx = audioContext();
  if (ctx === null) return;
  try {
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const start = ctx.currentTime + 0.02;
    const beep = (frequency: number, at: number): void => {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(frequency, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.035, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.14);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.16);
    };
    beep(740, start);
    beep(560, start + 0.16);
  } catch {
    // Ton ist optional; nie eine Notification blockieren.
  }
}

/** Nur für Tests: AudioContext beim nächsten Aufruf neu erzeugen. */
export function resetNotificationSound(): void {
  context = null;
}
