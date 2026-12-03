/**
 * Screen-Share: getDisplayMedia (1080p60, Systemaudio, contentHint) sowie
 * Bitrate-Heuristik und Sender-Cap über `RTCRtpSender.setParameters`.
 */

interface ScreenShareConstraints extends DisplayMediaStreamOptions {
  systemAudio?: 'include' | 'exclude';
  selfBrowserSurface?: 'include' | 'exclude';
}

const TARGET_WIDTH = 1920;
const TARGET_HEIGHT = 1080;
const TARGET_FPS = 60;

/** Holt einen Display-Stream; `mode` setzt den contentHint des Videotracks. */
export async function getScreenShareStream(mode: 'text' | 'motion'): Promise<MediaStream> {
  const media = globalThis.navigator?.mediaDevices;
  if (!media || typeof media.getDisplayMedia !== 'function') {
    throw new Error('getDisplayMedia wird von dieser Umgebung nicht unterstützt.');
  }

  const constraints: ScreenShareConstraints = {
    video: {
      width: { ideal: TARGET_WIDTH },
      height: { ideal: TARGET_HEIGHT },
      frameRate: { ideal: TARGET_FPS, max: TARGET_FPS },
    },
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
    systemAudio: 'include',
    selfBrowserSurface: 'exclude',
  };

  const stream = await media.getDisplayMedia(constraints);
  const videoTrack = stream.getVideoTracks()[0];
  if (videoTrack) {
    // MST content hints: Text/Schärfe vs. Bewegung/Framerate.
    videoTrack.contentHint = mode === 'text' ? 'detail' : 'motion';
  }
  return stream;
}

/**
 * Bitrate für Screen-Share nach Auflösung/Framerate. `text` bekommt mehr
 * Bits pro Pixel (Schärfe) als `motion` (Framerate). Ergebnis in bps, auf
 * ganze kbit/s gerundet, geklemmt auf 300 kbps … 12 Mbps.
 */
export function pickScreenShareBitrate(input: {
  width: number;
  height: number;
  frameRate: number;
  mode: 'text' | 'motion';
}): number {
  const width = Number.isFinite(input.width) ? Math.max(1, input.width) : 1280;
  const height = Number.isFinite(input.height) ? Math.max(1, input.height) : 720;
  const frameRate = Number.isFinite(input.frameRate) ? Math.min(Math.max(1, input.frameRate), 60) : 30;
  const bitsPerPixel = input.mode === 'text' ? 0.14 : 0.09;

  const raw = width * height * frameRate * bitsPerPixel;
  const clamped = Math.min(12_000_000, Math.max(300_000, raw));
  return Math.round(clamped / 1000) * 1000;
}

/** Setzt `maxBitrate` auf allen Encodings des Senders (Screen-Cap). */
export async function applySenderBitrate(sender: RTCRtpSender, maxBitrate: number): Promise<void> {
  const params = sender.getParameters();
  if (!Array.isArray(params.encodings) || params.encodings.length === 0) {
    params.encodings = [{}];
  }
  for (const encoding of params.encodings) {
    encoding.maxBitrate = maxBitrate;
  }
  await sender.setParameters(params);
}
