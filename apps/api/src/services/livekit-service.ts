import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';
import type { AppConfig } from '../config';

/** Minimaler Ausschnitt des Room-Service (für Tests injizierbar). */
export interface RoomParticipantRemover {
  removeParticipant(room: string, identity: string): Promise<void>;
}

/**
 * Erzeugt kurzlebige LiveKit-JWTs für Mitglieder einer Konversation und
 * entfernt Teilnehmer aus laufenden Calls (z. B. bei Kick/Geräte-Widerruf).
 *
 * Der Server signiert ausschließlich die Grants; das Secret verlässt den
 * Prozess nicht. `identity` ist `${userId}:${deviceId}` (ein Gerät = ein
 * Teilnehmer), `room` ist die Konversations-ID.
 */
export class LivekitService {
  readonly #config: AppConfig;
  readonly #roomClient: RoomParticipantRemover;

  constructor(deps: { config: AppConfig; roomClient?: RoomParticipantRemover }) {
    this.#config = deps.config;
    this.#roomClient =
      deps.roomClient ??
      new RoomServiceClient(
        livekitHttpUrl(deps.config.livekit.url),
        deps.config.livekit.apiKey,
        deps.config.livekit.apiSecret,
      );
  }

  async createRoomToken(input: {
    roomName: string;
    identity: string;
    name: string;
    canPublish: boolean;
    canSubscribe: boolean;
    ttlSeconds: number;
  }): Promise<{ token: string; expiresAt: string }> {
    const { livekit } = this.#config;

    const accessToken = new AccessToken(livekit.apiKey, livekit.apiSecret, {
      identity: input.identity,
      name: input.name,
      ttl: input.ttlSeconds,
    });
    accessToken.addGrant({
      roomJoin: true,
      room: input.roomName,
      canPublish: input.canPublish,
      canSubscribe: input.canSubscribe,
      // Kein Data-Channel über den SFU (E2EE-/App-Daten laufen über die API).
      canPublishData: false,
    });

    const token = await accessToken.toJwt();
    const expiresAt = new Date(Date.now() + input.ttlSeconds * 1000).toISOString();
    return { token, expiresAt };
  }

  /** Entfernt einen Teilnehmer aus einem laufenden Raum (best effort beim Aufrufer). */
  async removeParticipant(roomName: string, identity: string): Promise<void> {
    await this.#roomClient.removeParticipant(roomName, identity);
  }
}

/** Leitet den HTTP(S)-Endpoint des SFU aus der Client-`ws(s)://`-URL ab. */
export function livekitHttpUrl(url: string): string {
  if (url.startsWith('wss://')) return `https://${url.slice('wss://'.length)}`;
  if (url.startsWith('ws://')) return `http://${url.slice('ws://'.length)}`;
  return url;
}
