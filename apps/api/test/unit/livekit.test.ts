import { describe, expect, it } from 'vitest';
import { decodeJwt } from 'jose';
import type { AppConfig } from '../../src/config';
import { LivekitService } from '../../src/services/livekit-service';

const API_KEY = 'devkey';
const API_SECRET = 'devsecret-nexus-livekit-change-me-32bytes';

function configFor(ttlSeconds = 600): AppConfig {
  return {
    livekit: {
      url: 'ws://localhost:7880',
      apiKey: API_KEY,
      apiSecret: API_SECRET,
      tokenTtlSeconds: ttlSeconds,
    },
  } as AppConfig;
}

function makeService(ttlSeconds = 600): LivekitService {
  return new LivekitService({ config: configFor(ttlSeconds) });
}

describe('LivekitService.createRoomToken', () => {
  it('signiert ein JWT mit RoomJoin-Grants, Identity und TTL', async () => {
    const service = makeService(600);
    const before = Math.floor(Date.now() / 1000);

    const { token, expiresAt } = await service.createRoomToken({
      roomName: 'conversation-1',
      identity: 'user-1:device-1',
      name: 'alice',
      canPublish: true,
      canSubscribe: true,
      ttlSeconds: 600,
    });

    const payload = decodeJwt(token);

    // LiveKit legt die Grants unter `video` ab.
    expect(payload.video).toMatchObject({
      roomJoin: true,
      room: 'conversation-1',
      canPublish: true,
      canSubscribe: true,
      canPublishData: false,
    });
    expect(payload.sub).toBe('user-1:device-1'); // identity
    expect(payload.iss).toBe(API_KEY);
    expect(payload.name).toBe('alice');

    // exp ≈ jetzt + TTL (Sekunden)
    expect(payload.exp).toBeGreaterThanOrEqual(before + 590);
    expect(payload.exp).toBeLessThanOrEqual(before + 610);

    // expiresAt (ISO) entspricht derselben TTL.
    expect(Math.abs(Date.parse(expiresAt) - (Date.now() + 600_000))).toBeLessThan(5_000);
  });

  it('respektiert eine abweichende TTL', async () => {
    const service = makeService(120);
    const before = Math.floor(Date.now() / 1000);

    const { token } = await service.createRoomToken({
      roomName: 'room-x',
      identity: 'u:d',
      name: 'bob',
      canPublish: false,
      canSubscribe: true,
      ttlSeconds: 120,
    });

    const payload = decodeJwt(token);
    expect(payload.exp).toBeGreaterThanOrEqual(before + 110);
    expect(payload.exp).toBeLessThanOrEqual(before + 130);
    expect(payload.video).toMatchObject({ canPublish: false, canSubscribe: true });
  });

  it('removeParticipant delegiert an den (injizierbaren) Room-Client', async () => {
    const calls: Array<[string, string]> = [];
    const service = new LivekitService({
      config: configFor(),
      roomClient: {
        removeParticipant: async (room, identity) => {
          calls.push([room, identity]);
        },
      },
    });

    await service.removeParticipant('conversation-1', 'user-1:device-1');

    expect(calls).toEqual([['conversation-1', 'user-1:device-1']]);
  });
});
