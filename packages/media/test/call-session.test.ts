import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  rooms: [] as unknown[],
  keyProviders: [] as unknown[],
  failConnect: false,
  failE2EE: false,
}));

vi.mock('livekit-client', () => {
  class FakeRoom {
    readonly handlers = new Map<string, Set<(...args: unknown[]) => void>>();
    /** Aufruf-Reihenfolge (für „E2EE-Aktivierung nach connect"). */
    readonly calls: string[] = [];
    readonly connect = vi.fn(() => {
      this.calls.push('connect');
      if (state.failConnect) {
        state.failConnect = false;
        return Promise.reject(new Error('connect failed'));
      }
      return Promise.resolve();
    });
    /** Von der `e2ee`-Extension dynamisch bereitgestellt. */
    readonly setE2EEEnabled = vi.fn(async (enabled: boolean) => {
      if (state.failE2EE) {
        state.failE2EE = false;
        throw new Error('enable failed');
      }
      this.calls.push('e2ee');
      this.isE2EEEnabled = enabled;
    });
    readonly disconnect = vi.fn().mockResolvedValue(undefined);
    readonly localParticipant = {
      identity: 'me',
      name: 'Me',
      isSpeaking: false,
      isE2EEEnabled: false,
      getTrackPublication: vi.fn(() => undefined),
      publishTrack: vi.fn().mockResolvedValue({ track: undefined }),
      unpublishTrack: vi.fn().mockResolvedValue(undefined),
    };
    readonly remoteParticipants = new Map<string, { identity: string; name?: string; isSpeaking: boolean }>();
    readonly constructorOptions: unknown;
    /** CoreRoom-Status des E2EE-Managers (primäre Quelle). */
    isE2EEEnabled = false;

    constructor(options?: unknown) {
      this.constructorOptions = options;
      this.isE2EEEnabled =
        typeof options === 'object' && options !== null && 'encryption' in options;
      state.rooms.push(this);
    }

    on(event: string, handler: (...args: unknown[]) => void): this {
      const set = this.handlers.get(event) ?? new Set();
      set.add(handler);
      this.handlers.set(event, set);
      return this;
    }

    off(event: string, handler: (...args: unknown[]) => void): this {
      this.handlers.get(event)?.delete(handler);
      return this;
    }

    emit(event: string, ...args: unknown[]): void {
      for (const handler of this.handlers.get(event) ?? []) handler(...args);
    }
  }

  class FakeExternalE2EEKeyProvider {
    key: string | null = null;
    rotation = 0;
    readonly options: unknown;
    readonly setKey = vi.fn(async (key: string) => {
      this.key = key;
      this.rotation = 0;
    });
    readonly onSetEncryptionKey = vi.fn((material: string, _identity?: string, keyIndex?: number) => {
      this.key = material;
      this.rotation = keyIndex ?? 0;
    });
    constructor(options?: unknown) {
      this.options = options;
      state.keyProviders.push(this);
    }
  }

  return {
    Room: FakeRoom,
    ExternalE2EEKeyProvider: FakeExternalE2EEKeyProvider,
    createKeyMaterialFromString: vi.fn(async (key: string) => key),
    RoomEvent: {
      Connected: 'connected',
      Disconnected: 'disconnected',
      ParticipantConnected: 'participantConnected',
      ParticipantDisconnected: 'participantDisconnected',
      TrackSubscribed: 'trackSubscribed',
      TrackUnsubscribed: 'trackUnsubscribed',
      ConnectionQualityChanged: 'connectionQualityChanged',
    },
    Track: {
      Source: { Microphone: 'microphone', ScreenShare: 'screen_share', ScreenShareAudio: 'screen_share_audio' },
    },
    LocalAudioTrack: class {},
  };
});

import { CallSession, E2EE_KEYRING_SIZE, keyIndexForRotation } from '../src/call-session';

interface FakeRoomShape {
  handlers: Map<string, Set<(...args: unknown[]) => void>>;
  calls: string[];
  connect: ReturnType<typeof vi.fn>;
  setE2EEEnabled: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  localParticipant: {
    identity: string;
    name: string;
    isSpeaking: boolean;
    isE2EEEnabled: boolean;
    getTrackPublication: ReturnType<typeof vi.fn>;
    publishTrack: ReturnType<typeof vi.fn>;
    unpublishTrack: ReturnType<typeof vi.fn>;
  };
  remoteParticipants: Map<string, { identity: string; name?: string; isSpeaking: boolean }>;
  constructorOptions: unknown;
  isE2EEEnabled: boolean;
  emit(event: string, ...args: unknown[]): void;
}

function lastRoom(): FakeRoomShape {
  const room = state.rooms.at(-1);
  if (!room) throw new Error('keine FakeRoom-Instanz');
  return room as unknown as FakeRoomShape;
}

interface FakeWorkerInstance {
  url: string;
  options: unknown;
  terminate: ReturnType<typeof vi.fn>;
}

const workers: FakeWorkerInstance[] = [];

class FakeWorker {
  readonly url: string;
  readonly options: unknown;
  readonly terminate = vi.fn();

  constructor(url: string, options?: unknown) {
    this.url = url;
    this.options = options;
    workers.push(this);
  }
}

beforeEach(() => {
  state.rooms.length = 0;
  state.keyProviders.length = 0;
  state.failConnect = false;
  state.failE2EE = false;
  workers.length = 0;
  vi.stubGlobal('Worker', FakeWorker);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function fakeVideoTrack(): {
  track: {
    kind: string;
    stop: ReturnType<typeof vi.fn>;
    getSettings: () => { width: number; height: number; frameRate: number };
    addEventListener: ReturnType<typeof vi.fn>;
    contentHint: string;
  };
} {
  const track = {
    kind: 'video',
    stop: vi.fn(),
    getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }),
    addEventListener: vi.fn(),
    contentHint: '',
  };
  return { track };
}

function fakeDisplayStream(withAudio = false): {
  stream: Record<string, unknown>;
  videoTrack: ReturnType<typeof fakeVideoTrack>['track'];
  audioTrack: { kind: string; stop: ReturnType<typeof vi.fn> };
} {
  const { track: videoTrack } = fakeVideoTrack();
  const audioTrack = { kind: 'audio', stop: vi.fn() };
  const tracks = withAudio ? [videoTrack, audioTrack] : [videoTrack];
  const stream = {
    getVideoTracks: () => [videoTrack],
    getAudioTracks: () => (withAudio ? [audioTrack] : []),
    getTracks: () => tracks,
  };
  return { stream, videoTrack, audioTrack };
}

function fakeStream(): {
  stream: { getAudioTracks: () => unknown[]; getTracks: () => unknown[] };
  track: { kind: string; enabled: boolean; stop: ReturnType<typeof vi.fn> };
} {
  const track = { kind: 'audio', enabled: true, stop: vi.fn() };
  return {
    stream: { getAudioTracks: () => [track], getTracks: () => [track] },
    track,
  };
}

describe('CallSession.connect', () => {
  it('verbindet den Raum mit URL und Token', async () => {
    await CallSession.connect({ url: 'wss://livekit.test', token: 'jwt' });
    expect(lastRoom().connect).toHaveBeenCalledWith('wss://livekit.test', 'jwt');
  });
});

describe('CallSession SFrame-E2EE', () => {
  it('erzeugt KeyProvider + Worker und übergibt e2ee an Room.connect', async () => {
    await CallSession.connect({
      url: 'ws',
      token: 't',
      e2ee: { key: 'base64url-key', workerUrl: '/assets/e2ee-worker.js' },
    });

    const room = lastRoom();
    // livekit-client 2.25: E2EE steckt in den Room-Optionen (`encryption`),
    // nicht im connect()-Aufruf.
    const options = room.constructorOptions as {
      encryption: { keyProvider: unknown; worker: unknown };
    };
    expect(options.encryption).toBeDefined();

    const provider = state.keyProviders[0] as {
      key: string | null;
      rotation: number;
      options: unknown;
      onSetEncryptionKey: ReturnType<typeof vi.fn>;
    };
    expect(provider).toBeDefined();
    expect(provider.onSetEncryptionKey).toHaveBeenCalledWith('base64url-key', undefined, 0);
    expect(provider.key).toBe('base64url-key');
    expect(provider.rotation).toBe(0);
    // Keyring hält vorherige Generationen (Rekey-Übergangsfenster).
    expect(provider.options).toEqual({ keyringSize: E2EE_KEYRING_SIZE });
    expect(options.encryption.keyProvider).toBe(provider);

    expect(workers).toHaveLength(1);
    expect(workers[0]?.url).toBe('/assets/e2ee-worker.js');
    expect(workers[0]?.options).toEqual({ type: 'module' });
    expect(options.encryption.worker).toBe(workers[0]);

    expect(room.connect).toHaveBeenCalledWith('ws', 't');
  });

  it('ohne e2ee: keine E2EE-Optionen, kein Worker/KeyProvider', async () => {
    await CallSession.connect({ url: 'ws', token: 't' });
    expect(lastRoom().constructorOptions).toBeUndefined();
    expect(lastRoom().connect).toHaveBeenCalledWith('ws', 't');
    expect(workers).toHaveLength(0);
    expect(state.keyProviders).toHaveLength(0);
  });

  it('disconnect terminiert den E2EE-Worker', async () => {
    const session = await CallSession.connect({
      url: 'ws',
      token: 't',
      e2ee: { key: 'k', workerUrl: '/w.js' },
    });
    expect(workers[0]?.terminate).not.toHaveBeenCalled();
    await session.disconnect();
    expect(workers[0]?.terminate).toHaveBeenCalledTimes(1);
  });

  it('dispose terminiert den E2EE-Worker', async () => {
    const session = await CallSession.connect({
      url: 'ws',
      token: 't',
      e2ee: { key: 'k', workerUrl: '/w.js' },
    });
    await session.dispose();
    expect(workers[0]?.terminate).toHaveBeenCalledTimes(1);
  });

  it('Connect-Fehler terminiert den Worker (kein Leak)', async () => {
    state.failConnect = true;
    await expect(
      CallSession.connect({ url: 'ws', token: 't', e2ee: { key: 'k', workerUrl: '/w.js' } }),
    ).rejects.toThrow('connect failed');

    expect(workers).toHaveLength(1);
    expect(workers[0]?.terminate).toHaveBeenCalledTimes(1);
  });

  it('aktiviert die E2EE-Extension NACH connect (vor Mic-Publish)', async () => {
    const session = await CallSession.connect({
      url: 'ws',
      token: 't',
      e2ee: { key: 'k', workerUrl: '/w.js' },
    });
    const room = lastRoom();
    expect(room.setE2EEEnabled).toHaveBeenCalledWith(true);
    expect(room.calls.slice(0, 2)).toEqual(['connect', 'e2ee']);
    expect(session.e2eeEnabled).toBe(true);
  });

  it('ohne e2ee wird die Extension nicht aktiviert', async () => {
    await CallSession.connect({ url: 'ws', token: 't' });
    expect(lastRoom().setE2EEEnabled).not.toHaveBeenCalled();
  });

  it('Fehler bei E2EE-Aktivierung → connect rejected, Worker terminiert, Room getrennt', async () => {
    state.failE2EE = true;
    await expect(
      CallSession.connect({ url: 'ws', token: 't', e2ee: { key: 'k', workerUrl: '/w.js' } }),
    ).rejects.toThrow('enable failed');

    expect(workers[0]?.terminate).toHaveBeenCalledTimes(1);
    expect(lastRoom().disconnect).toHaveBeenCalled();
  });

  it('e2eeEnabled: true nach E2EE-Connect, false nach disconnect', async () => {
    const session = await CallSession.connect({
      url: 'ws',
      token: 't',
      e2ee: { key: 'k', workerUrl: '/w.js' },
    });
    expect(session.e2eeEnabled).toBe(true);

    await session.disconnect();
    expect(session.e2eeEnabled).toBe(false);
  });

  it('e2eeEnabled nutzt CoreRoom.isE2EEEnabled (nicht localParticipant.isE2EEEnabled)', async () => {
    const session = await CallSession.connect({
      url: 'ws',
      token: 't',
      e2ee: { key: 'k', workerUrl: '/w.js' },
    });
    const room = lastRoom();
    room.localParticipant.isE2EEEnabled = false; // unzuverlässig in livekit 2.25
    room.isE2EEEnabled = true;
    expect(session.e2eeEnabled).toBe(true);
  });

  it('e2eeEnabled: per-Track-Beweis über Mikrofon-Publication (isEncrypted)', async () => {
    const session = await CallSession.connect({
      url: 'ws',
      token: 't',
      e2ee: { key: 'k', workerUrl: '/w.js' },
    });
    const room = lastRoom();
    room.isE2EEEnabled = false;
    room.localParticipant.getTrackPublication.mockReturnValue({ isEncrypted: true });
    expect(session.e2eeEnabled).toBe(true);
  });

  it('e2eeEnabled false, wenn CoreRoom und Mic-Publication false sind', async () => {
    const session = await CallSession.connect({
      url: 'ws',
      token: 't',
      e2ee: { key: 'k', workerUrl: '/w.js' },
    });
    const room = lastRoom();
    room.isE2EEEnabled = false;
    room.localParticipant.getTrackPublication.mockReturnValue(undefined);
    expect(session.e2eeEnabled).toBe(false);
  });

  it('ohne e2ee: e2eeEnabled false, setE2EEKey wirft', async () => {
    const session = await CallSession.connect({ url: 'ws', token: 't' });
    expect(session.e2eeEnabled).toBe(false);
    await expect(session.setE2EEKey('new')).rejects.toThrow(/nicht aktiv/);
  });

  it('setE2EEKey rotiert den Key auf den Rotations-Index, gleicher Key+Rotation ist No-op', async () => {
    const session = await CallSession.connect({
      url: 'ws',
      token: 't',
      e2ee: { key: 'initial-key', workerUrl: '/w.js' },
    });
    const provider = state.keyProviders[0] as {
      key: string | null;
      rotation: number;
      onSetEncryptionKey: ReturnType<typeof vi.fn>;
    };
    expect(provider.onSetEncryptionKey).toHaveBeenCalledTimes(1); // beim Connect
    expect(provider.rotation).toBe(0);

    await session.setE2EEKey('rotated-key', 1);
    expect(provider.onSetEncryptionKey).toHaveBeenLastCalledWith('rotated-key', undefined, 1);
    expect(provider.key).toBe('rotated-key');
    expect(provider.onSetEncryptionKey).toHaveBeenCalledTimes(2);

    // Idempotent: derselbe Key + dieselbe Rotation löst keine weitere Rotation aus.
    await session.setE2EEKey('rotated-key', 1);
    expect(provider.onSetEncryptionKey).toHaveBeenCalledTimes(2);

    // Gleicher Key, neue Rotation → neuer Keyring-Index (alte Generation bleibt).
    await session.setE2EEKey('rotated-key', 2);
    expect(provider.onSetEncryptionKey).toHaveBeenLastCalledWith('rotated-key', undefined, 2);
    expect(provider.onSetEncryptionKey).toHaveBeenCalledTimes(3);
  });

  it('Connect mit vorhandener Rotation belegt direkt den passenden Index', async () => {
    await CallSession.connect({
      url: 'ws',
      token: 't',
      e2ee: { key: 'peer-key', workerUrl: '/w.js', rotation: 3 },
    });
    const provider = state.keyProviders[0] as {
      rotation: number;
      onSetEncryptionKey: ReturnType<typeof vi.fn>;
    };
    expect(provider.onSetEncryptionKey).toHaveBeenCalledWith('peer-key', undefined, 3);
    expect(provider.rotation).toBe(3);
  });

  it('keyIndexForRotation bildet auf den Keyring ab (Wrap-around)', () => {
    expect(keyIndexForRotation(0)).toBe(0);
    expect(keyIndexForRotation(1)).toBe(1);
    expect(keyIndexForRotation(E2EE_KEYRING_SIZE)).toBe(0);
    expect(keyIndexForRotation(E2EE_KEYRING_SIZE + 2)).toBe(2);
    expect(keyIndexForRotation(-1)).toBe(E2EE_KEYRING_SIZE - 1);
    expect(keyIndexForRotation(Number.NaN)).toBe(0);
  });

  it('setE2EEKey propagiert Fehler beim Setzen des Keys', async () => {
    const session = await CallSession.connect({
      url: 'ws',
      token: 't',
      e2ee: { key: 'initial-key', workerUrl: '/w.js' },
    });
    const provider = state.keyProviders[0] as { onSetEncryptionKey: ReturnType<typeof vi.fn> };
    provider.onSetEncryptionKey.mockImplementationOnce(() => {
      throw new Error('rekey failed');
    });

    await expect(session.setE2EEKey('broken-key', 1)).rejects.toThrow('rekey failed');
  });
});

describe('CallSession.on — Registrierung/Abmeldung', () => {
  it("'connected' registriert genau einen Listener und liefert Payload", async () => {
    const session = await CallSession.connect({ url: 'ws', token: 't' });
    const room = lastRoom();
    const cb = vi.fn();
    const off = session.on('connected', cb);

    expect(room.handlers.get('connected')?.size).toBe(1);
    room.emit('connected');
    expect(cb).toHaveBeenCalledTimes(1);

    off();
    expect(room.handlers.get('connected')?.size).toBe(0);
  });

  it("'participant' registriert Connected+Disconnected und meldet beide ab", async () => {
    const session = await CallSession.connect({ url: 'ws', token: 't' });
    const room = lastRoom();
    const cb = vi.fn();
    const off = session.on('participant', cb);

    expect(room.handlers.get('participantConnected')?.size).toBe(1);
    expect(room.handlers.get('participantDisconnected')?.size).toBe(1);

    room.emit('participantConnected', { identity: 'alice' });
    room.emit('participantDisconnected', { identity: 'bob' });
    expect(cb).toHaveBeenNthCalledWith(1, { identity: 'alice' });
    expect(cb).toHaveBeenNthCalledWith(2, { identity: 'bob' });

    off();
    expect(room.handlers.get('participantConnected')?.size).toBe(0);
    expect(room.handlers.get('participantDisconnected')?.size).toBe(0);
  });

  it("'track' und 'quality' registrieren ihre Events", async () => {
    const session = await CallSession.connect({ url: 'ws', token: 't' });
    const room = lastRoom();
    const offTrack = session.on('track', vi.fn());
    const offQuality = session.on('quality', vi.fn());

    expect(room.handlers.get('trackSubscribed')?.size).toBe(1);
    expect(room.handlers.get('trackUnsubscribed')?.size).toBe(1);
    expect(room.handlers.get('connectionQualityChanged')?.size).toBe(1);

    offTrack();
    offQuality();
    expect(room.handlers.get('trackSubscribed')?.size).toBe(0);
    expect(room.handlers.get('connectionQualityChanged')?.size).toBe(0);
  });
});

describe('CallSession.participants', () => {
  it('mappt lokale + remote Teilnehmer', async () => {
    const session = await CallSession.connect({ url: 'ws', token: 't' });
    const room = lastRoom();
    room.remoteParticipants.set('alice', { identity: 'alice', name: 'Alice', isSpeaking: true });
    room.remoteParticipants.set('bob', { identity: 'bob', isSpeaking: false });

    expect(session.participants()).toEqual([
      { identity: 'me', name: 'Me', isSpeaking: false },
      { identity: 'alice', name: 'Alice', isSpeaking: true },
      { identity: 'bob', name: 'bob', isSpeaking: false },
    ]);
  });
});

describe('CallSession.disconnect', () => {
  it('trennt den Raum (idempotent)', async () => {
    const session = await CallSession.connect({ url: 'ws', token: 't' });
    const room = lastRoom();
    await session.disconnect();
    await session.disconnect();
    expect(room.disconnect).toHaveBeenCalledTimes(1);
    expect(room.disconnect).toHaveBeenCalledWith(true);
  });
});

describe('CallSession.setScreenShare', () => {
  it('P1: Teilfehler nach Video-Publish → Track gestoppt, unpubliziert, kein Rest', async () => {
    const session = await CallSession.connect({ url: 'ws', token: 't' });
    const room = lastRoom();
    const { stream, videoTrack } = fakeDisplayStream();
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: vi.fn().mockResolvedValue(stream) } });

    const publication = {
      track: {
        sender: {
          getParameters: () => {
            throw new Error('bitrate boom');
          },
          setParameters: vi.fn(),
        },
      },
    };
    room.localParticipant.publishTrack.mockResolvedValueOnce(publication);

    await expect(session.setScreenShare('text', true)).rejects.toThrow('bitrate boom');

    expect(videoTrack.stop).toHaveBeenCalled();
    expect(room.localParticipant.unpublishTrack).toHaveBeenCalledWith(publication.track, true);

    // Nach dem Fehler ist nichts mehr getrackt → erneutes Stoppen ist sauber.
    await session.setScreenShare('text', false);
    expect(room.localParticipant.publishTrack).toHaveBeenCalledTimes(1);
  });

  it('P2: Moduswechsel während aktiver Freigabe = Stop + Restart', async () => {
    const session = await CallSession.connect({ url: 'ws', token: 't' });
    const room = lastRoom();
    const first = fakeDisplayStream();
    const second = fakeDisplayStream();
    const getDisplayMedia = vi
      .fn()
      .mockResolvedValueOnce(first.stream)
      .mockResolvedValueOnce(second.stream);
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
    room.localParticipant.publishTrack.mockResolvedValue({ track: { sender: undefined } });

    await session.setScreenShare('text', true);
    await session.setScreenShare('motion', true);

    expect(getDisplayMedia).toHaveBeenCalledTimes(2);
    expect(first.videoTrack.stop).toHaveBeenCalled();
    expect(room.localParticipant.unpublishTrack).toHaveBeenCalledTimes(1);
    expect(room.localParticipant.publishTrack).toHaveBeenCalledTimes(2);

    await session.setScreenShare('motion', false);
    expect(second.videoTrack.stop).toHaveBeenCalled();
  });

  it('screenShareEncrypted folgt isEncrypted der Video-Publication', async () => {
    const session = await CallSession.connect({ url: 'ws', token: 't' });
    const room = lastRoom();
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: vi.fn().mockResolvedValue(fakeDisplayStream().stream) } });
    room.localParticipant.publishTrack.mockResolvedValueOnce({ track: undefined, isEncrypted: true });

    expect(session.screenShareEncrypted).toBe(false); // kein Screen
    await session.setScreenShare('text', true);
    expect(session.screenShareEncrypted).toBe(true);
    await session.setScreenShare('text', false);
    expect(session.screenShareEncrypted).toBe(false);
  });

  it('screenShareEncrypted=false bei unverschlüsselter Publication', async () => {
    const session = await CallSession.connect({ url: 'ws', token: 't' });
    const room = lastRoom();
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: vi.fn().mockResolvedValue(fakeDisplayStream().stream) } });
    room.localParticipant.publishTrack.mockResolvedValueOnce({ track: undefined, isEncrypted: false });

    await session.setScreenShare('text', true);
    expect(session.screenShareEncrypted).toBe(false);
  });

  it('gleicher Modus erneut → keine zweite Freigabe', async () => {
    const session = await CallSession.connect({ url: 'ws', token: 't' });
    const room = lastRoom();
    const getDisplayMedia = vi.fn().mockResolvedValue(fakeDisplayStream().stream);
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
    room.localParticipant.publishTrack.mockResolvedValue({ track: undefined });

    await session.setScreenShare('text', true);
    await session.setScreenShare('text', true);
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
  });
});

describe('CallSession.setMicEnabled', () => {
  it('P2: Publish-Fehler disposed das Mic und ein zweiter Versuch funktioniert', async () => {
    const session = await CallSession.connect({ url: 'ws', token: 't' });
    const room = lastRoom();
    const { stream, track } = fakeStream();
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('AudioContext', undefined); // → nativer Fallback

    room.localParticipant.publishTrack.mockRejectedValueOnce(new Error('publish failed'));
    await expect(session.setMicEnabled(true)).rejects.toThrow('publish failed');
    expect(track.stop).toHaveBeenCalled();

    room.localParticipant.publishTrack.mockResolvedValueOnce({ track: undefined });
    await session.setMicEnabled(true);
    expect(room.localParticipant.publishTrack).toHaveBeenCalledTimes(2);
  });
});
