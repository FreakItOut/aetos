/**
 * Opus-Profile + Mapping auf livekit-client-Publish-Optionen.
 *
 * Der eigentliche Opus-Encoder sitzt in WebRTC (SDP `a=fmtp`); wir steuern
 * Bitrate/Stereo/DTX/FEC über die Publish-Optionen von LiveKit. `ptime` ist
 * Teil unseres Profils für die spätere SDP-Anpassung (LiveKit exponiert es
 * derzeit nicht als Publish-Option).
 */

export type AudioProfileName = 'speech' | 'music' | 'screen-audio';

export interface AudioProfile {
  maxBitrate: number;
  stereo: boolean;
  fec: boolean;
  dtx: boolean;
  ptimeMs: number;
}

const PROFILES: Record<AudioProfileName, AudioProfile> = {
  // Sprache: mono, DTX + FEC an, ~32 kbps Opus.
  speech: { maxBitrate: 32_000, stereo: false, fec: true, dtx: true, ptimeMs: 20 },
  // Musik: stereo, kein DTX (Kontinuität), hohe Bitrate.
  music: { maxBitrate: 128_000, stereo: true, fec: true, dtx: false, ptimeMs: 20 },
  // Screen-Audio (Systemton): stereo, kein DTX, mittlere Bitrate.
  'screen-audio': { maxBitrate: 96_000, stereo: true, fec: true, dtx: false, ptimeMs: 20 },
};

/** Profil kopieren (Aufrufer darf das Ergebnis nicht global verändern). */
export function opusProfile(name: AudioProfileName): AudioProfile {
  return { ...PROFILES[name] };
}

/**
 * livekit-client `TrackPublishOptions`-Teil für Audio. `fec` wird als Opus-RED
 * (`red`) abgebildet; `ptime` hat keine Entsprechung und wird weggelassen.
 */
export function livekitAudioOptions(profile: AudioProfile): Record<string, unknown> {
  return {
    audioPreset: { maxBitrate: profile.maxBitrate },
    dtx: profile.dtx,
    red: profile.fec,
    forceStereo: profile.stereo,
  };
}

/**
 * Video-Encoding-Vorgaben für Screen-Share. `text` priorisiert Schärfe
 * (`maintain-resolution`), `motion` die Framerate (`maintain-framerate`).
 */
export function screenShareVideoOptions(mode: 'text' | 'motion'): {
  maxBitrate: number;
  degradationPreference: RTCDegradationPreference;
} {
  if (mode === 'text') {
    return { maxBitrate: 4_000_000, degradationPreference: 'maintain-resolution' };
  }
  return { maxBitrate: 8_000_000, degradationPreference: 'maintain-framerate' };
}
