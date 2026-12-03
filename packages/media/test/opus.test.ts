import { describe, expect, it } from 'vitest';
import { livekitAudioOptions, opusProfile, screenShareVideoOptions } from '../src/opus';

describe('opusProfile', () => {
  it('speech: mono, DTX+FEC, ~32 kbps', () => {
    const profile = opusProfile('speech');
    expect(profile.maxBitrate).toBe(32_000);
    expect(profile.stereo).toBe(false);
    expect(profile.fec).toBe(true);
    expect(profile.dtx).toBe(true);
    expect(profile.ptimeMs).toBe(20);
  });

  it('music: stereo, kein DTX, hohe Bitrate', () => {
    const profile = opusProfile('music');
    expect(profile.stereo).toBe(true);
    expect(profile.dtx).toBe(false);
    expect(profile.maxBitrate).toBeGreaterThan(opusProfile('speech').maxBitrate);
  });

  it('screen-audio: stereo, kein DTX, mittlere Bitrate', () => {
    const profile = opusProfile('screen-audio');
    expect(profile.stereo).toBe(true);
    expect(profile.dtx).toBe(false);
    expect(profile.maxBitrate).toBeGreaterThan(opusProfile('speech').maxBitrate);
    expect(profile.maxBitrate).toBeLessThan(opusProfile('music').maxBitrate);
  });

  it('liefert eine Kopie (Mutation beeinflusst Profil nicht)', () => {
    const first = opusProfile('speech');
    first.maxBitrate = 1;
    expect(opusProfile('speech').maxBitrate).toBe(32_000);
  });
});

describe('livekitAudioOptions', () => {
  it('bildet maxBitrate → audioPreset, fec → red, stereo → forceStereo ab', () => {
    const options = livekitAudioOptions(opusProfile('speech'));
    expect(options['audioPreset']).toEqual({ maxBitrate: 32_000 });
    expect(options['dtx']).toBe(true);
    expect(options['red']).toBe(true);
    expect(options['forceStereo']).toBe(false);
  });

  it('musik: stereo an, dtx aus', () => {
    const options = livekitAudioOptions(opusProfile('music'));
    expect(options['forceStereo']).toBe(true);
    expect(options['dtx']).toBe(false);
  });
});

describe('screenShareVideoOptions', () => {
  it('text: Schärfe (maintain-resolution)', () => {
    const options = screenShareVideoOptions('text');
    expect(options.degradationPreference).toBe('maintain-resolution');
    expect(options.maxBitrate).toBeGreaterThan(0);
  });

  it('motion: Framerate (maintain-framerate)', () => {
    const options = screenShareVideoOptions('motion');
    expect(options.degradationPreference).toBe('maintain-framerate');
    expect(options.maxBitrate).toBeGreaterThan(0);
  });
});
