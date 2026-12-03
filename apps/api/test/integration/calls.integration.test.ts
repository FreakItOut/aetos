import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarness, integrationEnabled, type IntegrationHarness } from './harness';

/**
 * Klingel-Signalisierung über echte REST-Routen + Postgres. WS-Ereignisse
 * werden am EventBus-Spion geprüft (keine Socket-Verbindung nötig).
 */
describe.runIf(integrationEnabled)('Calls (REST)', () => {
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

  it('invite → answer → end mit Events und Historie', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await dm(alice.accessToken, 'bob');
    const publish = vi
      .spyOn(h.services.eventBus, 'publishGatewayEvent')
      .mockResolvedValue(undefined);

    const invited = await h.post(
      `/api/v1/conversations/${conversationId}/calls/invite`,
      alice.accessToken,
    );
    expect(invited.status, JSON.stringify(invited.body)).toBe(201);
    const callId = invited.body.call.id as string;
    expect(invited.body.call).toMatchObject({
      conversationId,
      state: 'ringing',
      initiatorUserId: alice.id,
      initiatorName: 'ALICE',
    });
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'call',
        variant: 'invite',
        excludeDeviceId: alice.deviceId,
      }),
    );

    // Doppel-Invite in derselben Konversation ist verboten.
    const duplicate = await h.post(
      `/api/v1/conversations/${conversationId}/calls/invite`,
      alice.accessToken,
    );
    expect(duplicate.status).toBe(409);

    const answered = await h.post(`/api/v1/calls/${callId}/answer`, bob.accessToken);
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    expect(answered.body.call.state).toBe('active');
    expect(answered.body.call.answeredAt).not.toBeNull();
    // Initiator-Gerät darf nicht ausgeschlossen werden — sonst bleibt seine UI ringing.
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'call',
        variant: 'updated',
        excludeDeviceId: null,
        call: expect.objectContaining({ id: callId, state: 'active' }),
      }),
    );

    const declinedAfterAnswer = await h.post(`/api/v1/calls/${callId}/decline`, bob.accessToken);
    expect(declinedAfterAnswer.status).toBe(409);

    const ended = await h.post(`/api/v1/calls/${callId}/end`, alice.accessToken, {
      reason: 'hangup',
    });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    expect(ended.body.call).toMatchObject({ state: 'ended', endReason: 'hangup' });
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'call-ended',
        callId,
        reason: 'hangup',
        excludeDeviceId: null,
      }),
    );

    const history = await h.get('/api/v1/calls?limit=50', bob.accessToken);
    expect(history.status, JSON.stringify(history.body)).toBe(200);
    expect(history.body.calls[0]).toMatchObject({ id: callId, state: 'ended' });
  });

  it('weist Nicht-Mitglieder ab (Invite 403, Answer 403)', async () => {
    const alice = await h.register('alice');
    await h.register('bob');
    const carol = await h.register('carol');
    const conversationId = await dm(alice.accessToken, 'bob');

    const invite = await h.post(
      `/api/v1/conversations/${conversationId}/calls/invite`,
      carol.accessToken,
    );
    expect(invite.status).toBe(403);

    const call = await h.post(
      `/api/v1/conversations/${conversationId}/calls/invite`,
      alice.accessToken,
    );
    expect(call.status).toBe(201);
    const answer = await h.post(`/api/v1/calls/${call.body.call.id}/answer`, carol.accessToken);
    expect(answer.status).toBe(403);
  });

  it('markiert ringing nach Ablauf als missed und endet nur einmal', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await dm(alice.accessToken, 'bob');

    const invited = await h.post(
      `/api/v1/conversations/${conversationId}/calls/invite`,
      alice.accessToken,
    );
    expect(invited.status, JSON.stringify(invited.body)).toBe(201);
    const callId = invited.body.call.id as string;

    await h.database.pool.query(
      "UPDATE calls SET started_at = now() - interval '2 minutes' WHERE id = $1",
      [callId],
    );

    const history = await h.get('/api/v1/calls', bob.accessToken);
    expect(history.status).toBe(200);
    expect(history.body.calls[0]).toMatchObject({
      id: callId,
      state: 'missed',
      endReason: 'timeout',
    });

    const end = await h.post(`/api/v1/calls/${callId}/end`, alice.accessToken, {});
    expect(end.status).toBe(409);
  });

  it('liefert 404 für unbekannte Anrufe und 401 ohne Auth', async () => {
    const alice = await h.register('alice');
    const missing = await h.post(
      '/api/v1/calls/11111111-1111-4111-8111-111111111111/answer',
      alice.accessToken,
    );
    expect(missing.status).toBe(404);

    const anonymous = await h.post(
      '/api/v1/calls/11111111-1111-4111-8111-111111111111/answer',
      null,
    );
    expect(anonymous.status).toBe(401);
  });
});
