/**
 * Mikrofon-Pipeline mit RNNoise (`@sapphi-red/web-noise-suppressor`, WASM +
 * AudioWorklet). Fällt auf native `noiseSuppression` zurück, wenn AudioWorklet/
 * WASM/Assets fehlen (Headless, ältere Browser) — oder wenn der Aufbau scheitert.
 *
 * Die Library wird bewusst DYNAMISCH importiert: ihre Klassen erben von
 * `AudioWorkletNode`, das in Node/Headless nicht existiert.
 */

export interface RnnoiseAssets {
  /** URL des Worklet-Moduls (`rnnoiseWorklet.js`). */
  workletUrl: string;
  /** URL des regulären WASM-Binaries (`rnnoise.wasm`). */
  wasmUrl: string;
  /** URL des SIMD-WASM-Binaries (`rnnoise_simd.wasm`). */
  simdUrl: string;
}

export interface NoiseSuppressedMicrophoneOptions {
  /** Basis-URL, unter der die kopierten Assets liegen (siehe README). */
  assetsUrl?: string | undefined;
  /** Explizite Asset-URLs (z. B. aus Vite `?url`-Imports) — haben Vorrang. */
  assets?: RnnoiseAssets | undefined;
  /** RMS-Schwelle für das optionale VAD-Gate (0 … 1). Ohne Angabe: kein Gate. */
  vadThreshold?: number | undefined;
  /** Bei fehlendem RNNoise auf native `noiseSuppression` zurückfallen (Default true). */
  fallbackToNative?: boolean | undefined;
}

export interface NoiseSuppressedMicrophone {
  track: MediaStreamTrack;
  stream: MediaStream;
  setEnabled(enabled: boolean): void;
  dispose(): void;
}

/** Dateinamen der RNNoise-Assets (für Copy-Skripte/`public/`-Ablage). */
export const RNNOISE_ASSET_FILES = {
  worklet: 'rnnoiseWorklet.js',
  wasm: 'rnnoise.wasm',
  simd: 'rnnoise_simd.wasm',
} as const;

/** Entfernt alle abschließenden `/` — ohne Regex, daher kein ReDoS-Risiko. */
function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47 /* '/' */) end -= 1;
  return value.slice(0, end);
}

/** Konventionelle Asset-Dateinamen unter einer Basis-URL. */
export function resolveRnnoiseAssets(options: NoiseSuppressedMicrophoneOptions = {}): RnnoiseAssets | null {
  if (options.assets) return { ...options.assets };
  if (options.assetsUrl) {
    const base = stripTrailingSlashes(options.assetsUrl);
    return {
      workletUrl: `${base}/${RNNOISE_ASSET_FILES.worklet}`,
      wasmUrl: `${base}/${RNNOISE_ASSET_FILES.wasm}`,
      simdUrl: `${base}/${RNNOISE_ASSET_FILES.simd}`,
    };
  }
  return null;
}

/**
 * VAD-Entscheidung: offen ab `prob >= threshold`, sonst noch `holdMs` nach der
 * letzten Sprachaktivität offen halten.
 */
export function vadShouldOpen(
  prob: number,
  threshold: number,
  nowMs: number,
  lastVoiceMs: number,
  holdMs: number,
): boolean {
  if (prob >= threshold) return true;
  return nowMs - lastVoiceMs < holdMs;
}

function mediaDevices(): MediaDevices {
  const media = globalThis.navigator?.mediaDevices;
  if (!media || typeof media.getUserMedia !== 'function') {
    throw new Error('getUserMedia wird von dieser Umgebung nicht unterstützt.');
  }
  return media;
}

/** Nativer Fallback: getUserMedia mit `noiseSuppression: true`. */
async function createNativeMicrophone(): Promise<NoiseSuppressedMicrophone> {
  const stream = await mediaDevices().getUserMedia({
    audio: { noiseSuppression: true, echoCancellation: true, autoGainControl: true },
    video: false,
  });
  const track = stream.getAudioTracks()[0];
  if (!track) throw new Error('Kein Audio-Track vom Mikrofon erhalten.');
  let disposed = false;
  return {
    track,
    stream,
    setEnabled(enabled: boolean): void {
      track.enabled = enabled;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const track of stream.getTracks()) track.stop();
    },
  };
}

function isWorkletAvailable(assets: RnnoiseAssets | null): boolean {
  if (assets === null) return false;
  const AudioContextCtor = (globalThis as { AudioContext?: unknown }).AudioContext;
  return typeof AudioContextCtor === 'function';
}

/**
 * Erzeugt ein (ggf. RNNoise-gefiltertes) Mikrofon. `dispose()` stoppt Tracks,
 * trennt die Audio-Nodes und schließt den AudioContext.
 */
export async function createNoiseSuppressedMicrophone(
  options: NoiseSuppressedMicrophoneOptions = {},
): Promise<NoiseSuppressedMicrophone> {
  const fallbackToNative = options.fallbackToNative !== false;
  const assets = resolveRnnoiseAssets(options);

  if (!isWorkletAvailable(assets)) {
    if (!fallbackToNative) {
      throw new Error('RNNoise/AudioWorklet nicht verfügbar und Fallback deaktiviert.');
    }
    return createNativeMicrophone();
  }

  const AudioContextCtor = (globalThis as { AudioContext: typeof AudioContext }).AudioContext;
  let raw: MediaStream | null = null;
  let context: AudioContext | null = null;
  /** Nodes/AudioContext aufräumen, falls ein Zwischenschritt wirft. */
  let abortCleanup: (() => void) | null = null;

  try {
    raw = await mediaDevices().getUserMedia({
      audio: { echoCancellation: true, autoGainControl: true, noiseSuppression: false },
      video: false,
    });
    if (!raw.getAudioTracks()[0]) throw new Error('Kein Audio-Track vom Mikrofon erhalten.');

    const ctx = new AudioContextCtor({ sampleRate: 48_000 });
    context = ctx;
    const worklet = ctx.audioWorklet;
    if (!worklet || typeof worklet.addModule !== 'function') {
      throw new Error('AudioWorklet ist nicht verfügbar.');
    }
    await worklet.addModule(assets!.workletUrl);

    const mod = await import('@sapphi-red/web-noise-suppressor');
    const wasmBinary = await mod.loadRnnoise({ url: assets!.wasmUrl, simdUrl: assets!.simdUrl });
    const node = new mod.RnnoiseWorkletNode(ctx, { maxChannels: 1, wasmBinary });

    const source = ctx.createMediaStreamSource(raw);
    const destination = ctx.createMediaStreamDestination();
    let gateTimer: ReturnType<typeof setInterval> | null = null;

    const cleanupNodes = (): void => {
      if (gateTimer !== null) clearInterval(gateTimer);
      try {
        source.disconnect();
        node.disconnect();
        destination.disconnect();
      } catch {
        // Nodes ggf. bereits getrennt.
      }
      node.destroy();
    };
    abortCleanup = cleanupNodes;

    const threshold = options.vadThreshold;
    if (typeof threshold === 'number') {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      const gate = ctx.createGain();
      source.connect(analyser);
      analyser.connect(gate);
      gate.connect(node);

      const buffer = new Float32Array(analyser.fftSize);
      let lastVoiceMs = 0;
      const holdMs = 250;
      gateTimer = setInterval(() => {
        analyser.getFloatTimeDomainData(buffer);
        let sum = 0;
        for (const sample of buffer) sum += sample * sample;
        const rms = Math.sqrt(sum / buffer.length);
        const now = Date.now();
        if (rms >= threshold) lastVoiceMs = now;
        gate.gain.value = vadShouldOpen(rms, threshold, now, lastVoiceMs, holdMs) ? 1 : 0;
      }, 50);
    } else {
      source.connect(node);
    }
    node.connect(destination);

    const outputTrack = destination.stream.getAudioTracks()[0];
    if (!outputTrack) throw new Error('RNNoise-Ausgabe ohne Audio-Track.');

    const rawStream = raw;
    let disposed = false;
    return {
      track: outputTrack,
      stream: destination.stream,
      setEnabled(enabled: boolean): void {
        outputTrack.enabled = enabled;
      },
      dispose(): void {
        if (disposed) return;
        disposed = true;
        cleanupNodes();
        for (const track of rawStream.getTracks()) track.stop();
        void ctx.close();
      },
    };
  } catch (cause) {
    // Teilfehler (addModule/loadRnnoise/Node-Aufbau): Nodes + AudioContext
    // vollständig aufräumen, bevor der native Fallback startet.
    abortCleanup?.();
    if (context !== null) {
      void context.close();
    }
    if (raw) {
      for (const track of raw.getTracks()) track.stop();
    }
    if (!fallbackToNative) throw cause;
    return createNativeMicrophone();
  }
}
