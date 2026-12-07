import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createNoiseSuppressedMicrophone,
  resolveRnnoiseAssets,
  vadShouldOpen,
} from '../src/noise';

function fakeStream(): { stream: MediaStream; track: MediaStreamTrack & { stop: ReturnType<typeof vi.fn> } } {
  const track = { kind: 'audio', enabled: true, stop: vi.fn() };
  const stream = {
    getAudioTracks: () => [track],
    getTracks: () => [track],
  };
  return { stream: stream as unknown as MediaStream, track: track as unknown as MediaStreamTrack & { stop: ReturnType<typeof vi.fn> } };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('vadShouldOpen', () => {
  it('öffnet ab Threshold', () => {
    expect(vadShouldOpen(0.5, 0.2, 1000, 0, 200)).toBe(true);
    expect(vadShouldOpen(0.2, 0.2, 1000, 0, 200)).toBe(true);
  });

  it('hält nach Sprachaktivität für holdMs offen', () => {
    expect(vadShouldOpen(0.05, 0.2, 1100, 1000, 200)).toBe(true); // 100ms < 200ms
    expect(vadShouldOpen(0.05, 0.2, 1200, 1000, 200)).toBe(false); // 200ms, nicht mehr < hold
  });

  it('ohne je Sprache bleibt zu', () => {
    expect(vadShouldOpen(0.01, 0.2, 10_000, 0, 200)).toBe(false);
  });
});

describe('resolveRnnoiseAssets', () => {
  it('nutzt explizite Assets bevorzugt', () => {
    const assets = { workletUrl: 'w', wasmUrl: 'a', simdUrl: 'b' };
    expect(resolveRnnoiseAssets({ assets })).toEqual(assets);
  });

  it('leitet konventionelle Dateinamen aus assetsUrl ab (ohne Doppel-Slash)', () => {
    expect(resolveRnnoiseAssets({ assetsUrl: '/rnnoise/' })).toEqual({
      workletUrl: '/rnnoise/rnnoiseWorklet.js',
      wasmUrl: '/rnnoise/rnnoise.wasm',
      simdUrl: '/rnnoise/rnnoise_simd.wasm',
    });
  });

  it('entfernt alle abschließenden Schrägstriche der Basis-URL', () => {
    const withAssets = (assetsUrl: string) =>
      resolveRnnoiseAssets({ assetsUrl });

    // "/" wird zu "" → Dateinamen beginnen direkt mit dem Trenner.
    expect(withAssets('/')).toEqual({
      workletUrl: '/rnnoiseWorklet.js',
      wasmUrl: '/rnnoise.wasm',
      simdUrl: '/rnnoise_simd.wasm',
    });
    expect(withAssets('a//')?.workletUrl).toBe('a/rnnoiseWorklet.js');
    expect(withAssets('a')?.workletUrl).toBe('a/rnnoiseWorklet.js');
    // Leerer String bleibt wie bisher ein "keine Assets"-Fall (falsy).
    expect(withAssets('')).toBeNull();
  });

  it('ohne Assets null', () => {
    expect(resolveRnnoiseAssets({})).toBeNull();
  });
});

describe('createNoiseSuppressedMicrophone — Fallback ohne AudioWorklet', () => {
  it('nutzt native noiseSuppression, wenn AudioContext/AudioWorklet fehlt', async () => {
    const { stream, track } = fakeStream();
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('AudioContext', undefined);

    const mic = await createNoiseSuppressedMicrophone({
      assets: { workletUrl: 'w', wasmUrl: 'a', simdUrl: 'b' },
    });

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    const constraints = getUserMedia.mock.calls[0]?.[0] as MediaStreamConstraints;
    expect((constraints.audio as MediaTrackConstraints).noiseSuppression).toBe(true);
    expect(mic.track).toBe(track);

    mic.setEnabled(false);
    expect(track.enabled).toBe(false);
    mic.dispose();
    expect(track.stop).toHaveBeenCalled();
  });

  it('P2: AudioContext wird bei Worklet-Fehler geschlossen, dann nativer Fallback', async () => {
    const first = fakeStream();
    const second = fakeStream();
    const getUserMedia = vi.fn().mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

    const close = vi.fn().mockResolvedValue(undefined);
    class FakeAudioContext {
      readonly audioWorklet = { addModule: vi.fn().mockRejectedValue(new Error('worklet fail')) };
      close = close;
    }
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('AudioWorkletNode', class {});

    const mic = await createNoiseSuppressedMicrophone({
      assets: { workletUrl: 'w', wasmUrl: 'a', simdUrl: 'b' },
    });

    expect(close).toHaveBeenCalledTimes(1);
    expect(first.track.stop).toHaveBeenCalled();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(mic.track).toBe(second.track);
  });

  it('wirft, wenn Fallback deaktiviert ist und RNNoise fehlt', async () => {
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } });
    vi.stubGlobal('AudioContext', undefined);
    await expect(
      createNoiseSuppressedMicrophone({
        assets: { workletUrl: 'w', wasmUrl: 'a', simdUrl: 'b' },
        fallbackToNative: false,
      }),
    ).rejects.toThrow();
  });
});
