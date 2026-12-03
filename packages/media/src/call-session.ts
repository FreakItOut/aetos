import {
  ExternalE2EEKeyProvider,
  LocalAudioTrack,
  Room,
  RoomEvent,
  Track,
  createKeyMaterialFromString,
  type LocalTrackPublication,
  type Participant,
  type RoomOptions,
  type TrackPublishOptions,
} from 'livekit-client';
import { livekitAudioOptions, opusProfile, screenShareVideoOptions } from './opus';
import {
  createNoiseSuppressedMicrophone,
  type NoiseSuppressedMicrophone,
  type NoiseSuppressedMicrophoneOptions,
  type RnnoiseAssets,
} from './noise';
import { applySenderBitrate, getScreenShareStream, pickScreenShareBitrate } from './screen';

export type CallEventName = 'connected' | 'disconnected' | 'participant' | 'track' | 'quality';

export interface CallParticipant {
  identity: string;
  name: string;
  isSpeaking: boolean;
}

export interface CallSessionConnectInput {
  url: string;
  token: string;
  useNoiseSuppression?: boolean | undefined;
  /** Explizite RNNoise-Assets (Vite `?url`); sonst `rnnoiseAssetsUrl`. */
  rnnoiseAssets?: RnnoiseAssets | undefined;
  /** Basis-URL für kopierte RNNoise-Assets (siehe README). */
  rnnoiseAssetsUrl?: string | undefined;
  /**
   * SFrame-E2EE (LiveKit). `key` ist ein base64url-String (32 B), `workerUrl`
   * die von Vite emittierte Worker-URL (`livekit-client/e2ee-worker`).
   * `rotation` bildet auf den Keyring-Index ab, damit in-flight Frames der
   * vorherigen Generation während des Übergangs noch entschlüsselbar sind.
   * Der Worker wird hier erzeugt/terminiert; die Key-Aushandlung macht der Web-Teil.
   */
  e2ee?: { key: string; workerUrl: string; rotation?: number | undefined } | undefined;
}

export type CallEventListener = (payload: unknown) => void;

type AnyHandler = (...args: unknown[]) => void;

const EVENT_MAP: Record<CallEventName, RoomEvent[]> = {
  connected: [RoomEvent.Connected],
  disconnected: [RoomEvent.Disconnected],
  participant: [RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected],
  track: [RoomEvent.TrackSubscribed, RoomEvent.TrackUnsubscribed],
  quality: [RoomEvent.ConnectionQualityChanged],
};

function onAny(room: Room, event: RoomEvent, handler: AnyHandler): void {
  (room.on as unknown as (event: RoomEvent, handler: AnyHandler) => void)(event, handler);
}

function offAny(room: Room, event: RoomEvent, handler: AnyHandler): void {
  (room.off as unknown as (event: RoomEvent, handler: AnyHandler) => void)(event, handler);
}

/**
 * Anzahl der SFrame-Generationen im Worker-Keyring. 16 Slots decken deutlich
 * mehr als das Übergangsfenster eines Rekeys ab (Rotation wird modulo gerechnet).
 */
export const E2EE_KEYRING_SIZE = 16;

/**
 * Deterministischer Keyring-Index einer Call-Key-Rotation. Sender und Empfänger
 * leiten denselben Index aus derselben Rotation ab, sodass alte Frames (alter
 * Index) weiter entschlüsselbar bleiben.
 */
export function keyIndexForRotation(rotation: number): number {
  const safe = Number.isFinite(rotation) ? Math.trunc(rotation) : 0;
  return ((safe % E2EE_KEYRING_SIZE) + E2EE_KEYRING_SIZE) % E2EE_KEYRING_SIZE;
}

/**
 * ExternalE2EEKeyProvider mit rotierenden Key-Indizes: `setKey` belegt immer
 * Index 0; `setRotatedKey` belegt den aus der Rotation abgeleiteten Index und
 * macht ihn zum aktuellen Sender-Index. Der Keyring hält die alten Indizes,
 * daher sind in-flight Frames der vorherigen Generation weiter lesbar.
 */
class RotationKeyProvider extends ExternalE2EEKeyProvider {
  async setRotatedKey(key: string, rotation: number): Promise<void> {
    const material = await createKeyMaterialFromString(key);
    // Protected API der Subklasse: setzt den Key am Index und aktualisiert den
    // Sender-Index; vorherige Indizes bleiben im Ring erhalten.
    this.onSetEncryptionKey(material, undefined, keyIndexForRotation(rotation));
  }
}

/**
 * Dünner Wrapper um `livekit-client`: Verbindung, Mikrofon (RNNoise → Opus
 * `speech`), Screen-Share (Video + Systemaudio) und aufgeräumtes Teardown.
 * Die Call-UI (4c) muss nur noch Methoden/Events verdrahten.
 */
export class CallSession {
  readonly room: Room;

  readonly #useNoiseSuppression: boolean;
  readonly #rnnoiseAssets: RnnoiseAssets | undefined;
  readonly #rnnoiseAssetsUrl: string | undefined;

  #mic: NoiseSuppressedMicrophone | null = null;
  #screenStream: MediaStream | null = null;
  #screenVideoTrack: MediaStreamTrack | null = null;
  #screenVideoPublication: LocalTrackPublication | null = null;
  #screenAudioPublication: LocalTrackPublication | null = null;
  #screenShareMode: 'text' | 'motion' | null = null;
  #e2eeWorker: Worker | null = null;
  #e2eeKeyProvider: RotationKeyProvider | null = null;
  #lastE2EEKey: string | null = null;
  #lastE2EERotation: number | null = null;
  #disposed = false;

  private constructor(
    input: CallSessionConnectInput,
    roomOptions?: RoomOptions,
    e2eeWorker?: Worker | null,
    e2eeKeyProvider?: RotationKeyProvider | null,
  ) {
    // E2EE wird in livekit-client 2.25 über die Room-Optionen (`encryption`)
    // konfiguriert, nicht über `connect(url, token, { e2ee })`.
    this.room = new Room(roomOptions);
    this.#e2eeWorker = e2eeWorker ?? null;
    this.#e2eeKeyProvider = e2eeKeyProvider ?? null;
    this.#useNoiseSuppression = input.useNoiseSuppression !== false;
    this.#rnnoiseAssets = input.rnnoiseAssets;
    this.#rnnoiseAssetsUrl = input.rnnoiseAssetsUrl;
  }

  static async connect(input: CallSessionConnectInput): Promise<CallSession> {
    let worker: Worker | null = null;
    let keyProvider: RotationKeyProvider | null = null;
    let session: CallSession | null = null;
    try {
      let roomOptions: RoomOptions | undefined;
      if (input.e2ee !== undefined) {
        // SFrame-E2EE: KeyProvider + dedizierter Worker pro Room. Keine stille
        // Fallback-Logik — scheitert der Aufbau, wird der Fehler propagiert.
        // Keyring hält vorherige Rotationen für das Rekey-Übergangsfenster.
        keyProvider = new RotationKeyProvider({ keyringSize: E2EE_KEYRING_SIZE });
        await keyProvider.setRotatedKey(input.e2ee.key, input.e2ee.rotation ?? 0);
        worker = new Worker(input.e2ee.workerUrl, { type: 'module' });
        roomOptions = { encryption: { keyProvider, worker } };
      }

      session = new CallSession(input, roomOptions, worker, keyProvider);
      if (input.e2ee !== undefined) {
        session.#lastE2EEKey = input.e2ee.key;
        session.#lastE2EERotation = input.e2ee.rotation ?? 0;
      }
      await session.room.connect(input.url, input.token);

      if (input.e2ee !== undefined) {
        // LiveKit 2.25 stellt die Aktivierung über die `e2ee`-Extension bereit
        // (nicht in der Room-Typdeklaration). WICHTIG: vor dem Mic-Publish,
        // damit der lokale Cryptor aktiv ist und Tracks verschlüsselt werden.
        const roomWithE2ee = session.room as unknown as {
          setE2EEEnabled?: (enabled: boolean) => Promise<void>;
        };
        if (typeof roomWithE2ee.setE2EEEnabled !== 'function') {
          throw new Error('E2EE-Extension nicht verfügbar');
        }
        await roomWithE2ee.setE2EEEnabled(true);
      }
      return session;
    } catch (cause) {
      // Auch bei Fehler Worker/Room aufräumen (kein Worker-Leak, kein Doppel-
      // Terminate: disconnect() terminiert den im Session gespeicherten Worker).
      if (session !== null) {
        await session.disconnect().catch(() => undefined);
      } else {
        worker?.terminate();
      }
      throw cause;
    }
  }

  participants(): CallParticipant[] {
    const all: Participant[] = [this.room.localParticipant, ...this.room.remoteParticipants.values()];
    return all.map((participant) => ({
      identity: participant.identity,
      name: participant.name !== undefined && participant.name !== '' ? participant.name : participant.identity,
      isSpeaking: participant.isSpeaking,
    }));
  }

  on(event: CallEventName, cb: CallEventListener): () => void {
    const registrations = EVENT_MAP[event].map((roomEvent) => {
      const handler: AnyHandler = (...args) => cb(args[0]);
      onAny(this.room, roomEvent, handler);
      return { roomEvent, handler };
    });
    return () => {
      for (const { roomEvent, handler } of registrations) offAny(this.room, roomEvent, handler);
    };
  }

  async setMicEnabled(enabled: boolean): Promise<void> {
    if (this.#disposed) return;
    if (!enabled) {
      this.#mic?.setEnabled(false);
      return;
    }
    if (this.#mic !== null) {
      this.#mic.setEnabled(true);
      return;
    }
    // Mic-Pipeline erst nach erfolgreichem Publish als aktiv merken, damit ein
    // Fehler sauber aufgeräumt wird und ein zweiter Versuch möglich ist.
    const mic = await createNoiseSuppressedMicrophone(this.#micOptions());
    try {
      const localTrack = new LocalAudioTrack(mic.track, undefined, true);
      await this.room.localParticipant.publishTrack(localTrack, {
        source: Track.Source.Microphone,
        ...livekitAudioOptions(opusProfile('speech')),
      } as TrackPublishOptions);
    } catch (cause) {
      mic.dispose();
      throw cause;
    }
    this.#mic = mic;
  }

  async setScreenShare(mode: 'text' | 'motion', enabled: boolean): Promise<void> {
    if (this.#disposed) return;
    if (!enabled) {
      await this.#stopScreenShare();
      return;
    }
    if (this.#screenStream !== null) {
      // Gleicher Modus → nichts tun; anderer Modus → Stop + Neustart.
      if (this.#screenShareMode === mode) return;
      await this.#stopScreenShare();
    }

    const stream = await getScreenShareStream(mode);
    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) {
      for (const track of stream.getTracks()) track.stop();
      throw new Error('Kein Video-Track beim Screen-Share erhalten.');
    }

    const settings = videoTrack.getSettings();
    const frameRate = settings.frameRate ?? 60;
    const bitrate = pickScreenShareBitrate({
      width: settings.width ?? 1920,
      height: settings.height ?? 1080,
      frameRate,
      mode,
    });

    const videoPublication = await this.room.localParticipant.publishTrack(videoTrack, {
      source: Track.Source.ScreenShare,
      screenShareEncoding: { maxBitrate: bitrate, maxFramerate: frameRate },
      degradationPreference: screenShareVideoOptions(mode).degradationPreference,
    } as TrackPublishOptions);

    // Ab hier sofort getrackt — damit ein späterer Fehler den bereits
    // publizierten Track zuverlässig wieder abbauen kann (Privacy).
    this.#screenStream = stream;
    this.#screenVideoTrack = videoTrack;
    this.#screenVideoPublication = videoPublication;
    this.#screenShareMode = mode;

    // Beendet der Nutzer die Freigabe über die Browser-UI → sauber aufräumen.
    videoTrack.addEventListener('ended', () => {
      if (this.#screenVideoTrack !== videoTrack) return;
      void this.setScreenShare(mode, false).catch(() => undefined);
    });

    try {
      const sender = videoPublication.track?.sender;
      if (sender) await applySenderBitrate(sender, bitrate);

      const audioTrack = stream.getAudioTracks()[0];
      if (audioTrack) {
        this.#screenAudioPublication = await this.room.localParticipant.publishTrack(audioTrack, {
          source: Track.Source.ScreenShareAudio,
          ...livekitAudioOptions(opusProfile('screen-audio')),
        } as TrackPublishOptions);
      }
    } catch (cause) {
      // Teilfehler: nichts bleibt publiziert/aktiv.
      await this.#stopScreenShare();
      throw cause;
    }
  }

  /** Alias für `disconnect()` (einheitliches Teardown inkl. E2EE-Worker). */
  async dispose(): Promise<void> {
    await this.disconnect();
  }

  /**
   * Rekey im laufenden Call: verteilt einen neuen SFrame-Key an den Worker,
   * ohne die Verbindung zu trennen. Nur bei aktivem SFrame möglich.
   * `rotation` wählt den Keyring-Index (alte Generationen bleiben lesbar).
   */
  async setE2EEKey(key: string, rotation = 0): Promise<void> {
    if (this.#disposed) throw new Error('Call ist bereits beendet.');
    const keyProvider = this.#e2eeKeyProvider;
    if (keyProvider === null) throw new Error('SFrame-E2EE ist für diesen Call nicht aktiv.');
    // Idempotent: gleicher Key + gleiche Rotation lösen keine erneute Rotation aus.
    if (key === this.#lastE2EEKey && rotation === this.#lastE2EERotation) return;
    await keyProvider.setRotatedKey(key, rotation);
    this.#lastE2EEKey = key;
    this.#lastE2EERotation = rotation;
  }

  /** true, wenn die lokale Screen-Share-Video-Publication verschlüsselt ist. */
  get screenShareEncrypted(): boolean {
    return this.#screenVideoPublication?.isEncrypted === true;
  }

  /** true nur, wenn SFrame tatsächlich aktiv ist (nicht nur angefordert). */
  get e2eeEnabled(): boolean {
    if (this.#disposed || this.#e2eeKeyProvider === null) return false;

    // Primär: CoreRoom-Status des E2EE-Managers (dokumentierter Sender-Status).
    // `LocalParticipant.isE2EEEnabled` ist hier NICHT verlässlich — es liest
    // `encryptionType`, das erst bei `setE2EEEnabled`/Re-Publish gesetzt wird.
    const roomFlag = (this.room as { isE2EEEnabled?: unknown }).isE2EEEnabled;
    if (roomFlag === true) return true;

    // Zusätzlich: per-Track-Beweis, sobald das Mikrofon publiziert ist.
    try {
      const publication = this.room.localParticipant.getTrackPublication(Track.Source.Microphone);
      return publication?.isEncrypted === true;
    } catch {
      return false;
    }
  }

  async disconnect(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#terminateE2EEWorker();
    this.#e2eeKeyProvider = null;
    this.#lastE2EEKey = null;
    this.#lastE2EERotation = null;
    try {
      await this.#stopScreenShare();
    } catch {
      // Teardown best-effort.
    }
    const mic = this.#mic;
    this.#mic = null;
    mic?.dispose();
    try {
      await this.room.disconnect(true);
    } catch {
      // Bereits getrennt.
    }
  }

  #terminateE2EEWorker(): void {
    const worker = this.#e2eeWorker;
    this.#e2eeWorker = null;
    worker?.terminate();
  }

  #micOptions(): NoiseSuppressedMicrophoneOptions {
    if (!this.#useNoiseSuppression) return { fallbackToNative: true };
    return {
      assets: this.#rnnoiseAssets,
      assetsUrl: this.#rnnoiseAssetsUrl,
      fallbackToNative: true,
    };
  }

  async #stopScreenShare(): Promise<void> {
    const videoPublication = this.#screenVideoPublication;
    const audioPublication = this.#screenAudioPublication;
    const stream = this.#screenStream;
    this.#screenVideoPublication = null;
    this.#screenAudioPublication = null;
    this.#screenVideoTrack = null;
    this.#screenShareMode = null;
    this.#screenStream = null;

    if (videoPublication?.track) {
      await this.room.localParticipant.unpublishTrack(videoPublication.track, true).catch(() => undefined);
    }
    if (audioPublication?.track) {
      await this.room.localParticipant.unpublishTrack(audioPublication.track, true).catch(() => undefined);
    }
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
    }
  }
}
