/**
 * Kurze, leise WebAudio-Töne für Statuswechsel.
 * Fehlt WebAudio (z. B. in Tests oder älteren Webviews), bleibt die Funktion stumm.
 */

type ToneKind = 'up' | 'down';

let context: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (typeof Ctor !== 'function') return null;
  try {
    context ??= new Ctor();
    return context;
  } catch {
    return null;
  }
}

export function playStatusTone(kind: ToneKind): void {
  const audio = audioContext();
  if (audio === null) return;
  try {
    if (audio.state === 'suspended') void audio.resume().catch(() => undefined);
    const now = audio.currentTime;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(kind === 'up' ? 660 : 330, now);
    oscillator.frequency.exponentialRampToValueAtTime(kind === 'up' ? 880 : 220, now + 0.14);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.045, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
    oscillator.connect(gain);
    gain.connect(audio.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.24);
    oscillator.addEventListener('ended', () => {
      oscillator.disconnect();
      gain.disconnect();
    });
  } catch {
    // Ton ist Komfort, nie kritisch.
  }
}
