import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeJwt } from 'jose';
import { createHarness, integrationEnabled, type IntegrationHarness } from './harness';

/**
 * Phase 4a: autorisierter RTC-Token-Endpoint (LiveKit). Die Tests brauchen
 * keinen laufenden SFU — nur die signierten JWTs werden geprüft.
 */
describe.runIf(integrationEnabled)('RTC-Token (LiveKit)', () => {
  let h: IntegrationHarness;

  beforeAll(async () => {
    h = await createHarness();
  });

  beforeEach(async () => {
    await h.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await h?.close();
  });

  async function dm(aliceToken: string, memberHandle: string): Promise<string> {
    const created = await h.post('/api/v1/conversations', aliceToken, {
      kind: 'dm',
      memberHandles: [memberHandle],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body.id as string;
  }

  it('Mitglied erhält ein gültiges, kurzlebiges LiveKit-JWT', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await dm(alice.accessToken, 'bob');

    const response = await h.post('/api/v1/rtc/token', bob.accessToken, { conversationId });
    expect(response.status, JSON.stringify(response.body)).toBe(200);

    expect(response.body.roomName).toBe(conversationId);
    expect(typeof response.body.url).toBe('string');
    expect((response.body.url as string).length).toBeGreaterThan(0);

    const payload = decodeJwt(response.body.token as string);
    expect(payload.sub).toBe(`${bob.id}:${bob.deviceId}`);
    expect(payload.video).toMatchObject({
      roomJoin: true,
      room: conversationId,
      canPublish: true,
      canSubscribe: true,
      canPublishData: false,
    });
    expect(payload.name).toBe('bob');

    // expiresAt (ISO) entspricht `exp` (Sekunden).
    expect(typeof payload.exp).toBe('number');
    expect(
      Math.abs(Date.parse(response.body.expiresAt as string) - Number(payload.exp) * 1000),
    ).toBeLessThan(5_000);
  });

  it('Fremder ohne Mitgliedschaft erhält 403', async () => {
    const alice = await h.register('alice');
    await h.register('bob');
    const carol = await h.register('carol');
    const conversationId = await dm(alice.accessToken, 'bob');

    const response = await h.post('/api/v1/rtc/token', carol.accessToken, { conversationId });
    expect(response.status).toBe(403);
  });

  it('Session ohne Gerätebindung erhält 400', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await dm(alice.accessToken, 'bob');

    const token = await h.tokenWithoutDevice(bob.id);
    const response = await h.post('/api/v1/rtc/token', token, { conversationId });
    expect(response.status).toBe(400);
  });

  it('protokolliert rtc.token_issued (Audit)', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await dm(alice.accessToken, 'bob');

    const auditSpy = vi.spyOn(h.services.audit, 'record').mockResolvedValue(undefined);
    const response = await h.post('/api/v1/rtc/token', bob.accessToken, { conversationId });
    expect(response.status).toBe(200);
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'rtc.token_issued', actorUserId: bob.id }),
    );
  });

  it('entfernt beim Kick (removeMember) alle Geräte des Mitglieds aus dem Call', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const created = await h.post('/api/v1/conversations', alice.accessToken, {
      kind: 'group',
      title: 'Call-Team',
      memberHandles: ['bob'],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const conversationId = created.body.id as string;

    const removeSpy = vi
      .spyOn(h.services.livekit, 'removeParticipant')
      .mockResolvedValue(undefined);

    const removed = await h.del(
      `/api/v1/conversations/${conversationId}/members/${bob.id}`,
      alice.accessToken,
    );
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);

    expect(removeSpy).toHaveBeenCalledWith(conversationId, `${bob.id}:${bob.deviceId}`);
  });

  it('entfernt beim Geräte-Widerruf das Gerät aus allen aktiven Calls und rotiert die Epoche', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await dm(alice.accessToken, 'bob');

    const before = await h.get(`/api/v1/conversations/${conversationId}`, alice.accessToken);
    expect(before.status).toBe(200);
    const epochBefore = Number(before.body.keyEpoch);

    const removeSpy = vi
      .spyOn(h.services.livekit, 'removeParticipant')
      .mockResolvedValue(undefined);

    const revoked = await h.post(`/api/v1/devices/${bob.deviceId}/revoke`, bob.accessToken);
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);

    expect(removeSpy).toHaveBeenCalledWith(conversationId, `${bob.id}:${bob.deviceId}`);

    const after = await h.get(`/api/v1/conversations/${conversationId}`, alice.accessToken);
    expect(after.body.keyEpoch).toBe(epochBefore + 1);
  });

  it('entfernt beim Session-Widerruf das Gerät aus Calls und rotiert die Epoche', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await dm(alice.accessToken, 'bob');

    const before = await h.get(`/api/v1/conversations/${conversationId}`, alice.accessToken);
    const epochBefore = Number(before.body.keyEpoch);

    const sessions = await h.get('/api/v1/auth/sessions', bob.accessToken);
    expect(sessions.status).toBe(200);
    const bobSession = (
      sessions.body.sessions as Array<{ id: string; deviceId: string | null }>
    ).find((session) => session.deviceId === bob.deviceId);
    expect(bobSession).toBeDefined();

    const removeSpy = vi
      .spyOn(h.services.livekit, 'removeParticipant')
      .mockResolvedValue(undefined);

    const revoked = await h.del(`/api/v1/auth/sessions/${bobSession!.id}`, bob.accessToken);
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);

    expect(removeSpy).toHaveBeenCalledWith(conversationId, `${bob.id}:${bob.deviceId}`);

    const after = await h.get(`/api/v1/conversations/${conversationId}`, alice.accessToken);
    expect(after.body.keyEpoch).toBe(epochBefore + 1);
  });
});
