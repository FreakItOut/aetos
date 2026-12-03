import { describe, expect, it, vi } from 'vitest';
import { applySenderBitrate, pickScreenShareBitrate } from '../src/screen';

describe('pickScreenShareBitrate', () => {
  it('720p30 < 1080p60 (gleicher Modus)', () => {
    const hd = pickScreenShareBitrate({ width: 1280, height: 720, frameRate: 30, mode: 'motion' });
    const fhd = pickScreenShareBitrate({ width: 1920, height: 1080, frameRate: 60, mode: 'motion' });
    expect(hd).toBeLessThan(fhd);
  });

  it('text ≥ motion bei gleicher Auflösung/Framerate', () => {
    const text = pickScreenShareBitrate({ width: 1920, height: 1080, frameRate: 60, mode: 'text' });
    const motion = pickScreenShareBitrate({ width: 1920, height: 1080, frameRate: 60, mode: 'motion' });
    expect(text).toBeGreaterThanOrEqual(motion);
  });

  it('klemmt auf sinnvolle Grenzen (300 kbps … 12 Mbps)', () => {
    const tiny = pickScreenShareBitrate({ width: 16, height: 16, frameRate: 1, mode: 'text' });
    const huge = pickScreenShareBitrate({ width: 7680, height: 4320, frameRate: 60, mode: 'text' });
    expect(tiny).toBeGreaterThanOrEqual(300_000);
    expect(huge).toBeLessThanOrEqual(12_000_000);
  });
});

function fakeSender(encodings: RTCRtpEncodingParameters[] = [{}]): {
  sender: RTCRtpSender;
  setParameters: ReturnType<typeof vi.fn>;
} {
  const params = { encodings } as RTCRtpSendParameters;
  const setParameters = vi.fn().mockResolvedValue(undefined);
  const sender = {
    getParameters: () => params,
    setParameters,
  } as unknown as RTCRtpSender;
  return { sender, setParameters };
}

describe('applySenderBitrate', () => {
  it('setzt maxBitrate über setParameters', async () => {
    const { sender, setParameters } = fakeSender();
    await applySenderBitrate(sender, 2_500_000);
    expect(setParameters).toHaveBeenCalledTimes(1);
    const passed = setParameters.mock.calls[0]?.[0] as RTCRtpSendParameters;
    expect(passed.encodings[0]?.maxBitrate).toBe(2_500_000);
  });

  it('setzt maxBitrate auf allen Encodings (Simulcast)', async () => {
    const { sender, setParameters } = fakeSender([{}, {}]);
    await applySenderBitrate(sender, 1_000_000);
    const passed = setParameters.mock.calls[0]?.[0] as RTCRtpSendParameters;
    expect(passed.encodings.map((encoding) => encoding.maxBitrate)).toEqual([1_000_000, 1_000_000]);
  });

  it('legt ein Encoding an, wenn keins vorhanden ist', async () => {
    const { sender, setParameters } = fakeSender([]);
    await applySenderBitrate(sender, 800_000);
    const passed = setParameters.mock.calls[0]?.[0] as RTCRtpSendParameters;
    expect(passed.encodings).toHaveLength(1);
    expect(passed.encodings[0]?.maxBitrate).toBe(800_000);
  });
});
