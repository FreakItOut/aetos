// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, resetCallApiTokenCache } from '../src/lib/client';

const CALL = {
  id: '11111111-1111-4111-8111-111111111111',
  conversationId: '22222222-2222-4222-8222-222222222222',
  state: 'ringing' as const,
  initiatorUserId: '33333333-3333-4333-8333-333333333333',
  initiatorName: 'Alice',
  startedAt: '2026-12-03T20:00:00.000Z',
  answeredAt: null,
  endedAt: null,
  endReason: null,
};

function response(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function tokenBundle(): {
  accessToken: { token: string; expiresAt: string };
} {
  return {
    accessToken: {
      token: 'access-token',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    },
  };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetCallApiTokenCache();
  fetchMock = vi.fn(async () => response(200, { calls: [CALL] }));
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(apiClient, 'refresh').mockResolvedValue(tokenBundle() as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetCallApiTokenCache();
});

describe('API-Client: Anrufe', () => {
  it('inviteCall → POST /conversations/:id/calls/invite mit Bearer-Token', async () => {
    fetchMock.mockResolvedValueOnce(response(201, { call: CALL }));

    const call = await apiClient.inviteCall(CALL.conversationId);

    expect(call).toEqual(CALL);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain(`/conversations/${CALL.conversationId}/calls/invite`);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer access-token');
  });

  it('answer/decline/end rufen die richtigen Pfade und Methoden', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200, { call: { ...CALL, state: 'active' } }))
      .mockResolvedValueOnce(response(200, { call: { ...CALL, state: 'declined' } }))
      .mockResolvedValueOnce(response(200, { call: { ...CALL, state: 'ended' } }));

    await apiClient.answerCall(CALL.id);
    await apiClient.declineCall(CALL.id);
    await apiClient.endCall(CALL.id, 'ended');

    const urls = fetchMock.mock.calls.map((entry) => (entry as [string])[0]);
    expect(urls[0]).toContain(`/calls/${CALL.id}/answer`);
    expect(urls[1]).toContain(`/calls/${CALL.id}/decline`);
    expect(urls[2]).toContain(`/calls/${CALL.id}/end`);
    const endInit = fetchMock.mock.calls[2]?.[1] as RequestInit;
    expect(endInit.body).toBe(JSON.stringify({ reason: 'ended' }));
  });

  it('callHistory überträgt limit/before als Query', async () => {
    const before = '2026-12-01T10:00:00.000Z';
    const calls = await apiClient.callHistory({ limit: 50, before });

    expect(calls).toEqual([CALL]);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/calls?limit=50');
    expect(url).toContain(`before=${encodeURIComponent(before)}`);
  });

  it('reicht API-Fehler als ApiError mit Status/Code weiter', async () => {
    fetchMock.mockResolvedValueOnce(
      response(409, {
        error: { code: 'conflict', message: 'In dieser Konversation läuft bereits ein Anruf.' },
      }),
    );

    await expect(apiClient.inviteCall(CALL.conversationId)).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
      message: 'In dieser Konversation läuft bereits ein Anruf.',
    });
  });
});

describe('API-Client: Web Push', () => {
  it('pushPublicKey liefert den VAPID-Key', async () => {
    fetchMock.mockResolvedValueOnce(response(200, { publicKey: 'BPublicKey' }));
    await expect(apiClient.pushPublicKey()).resolves.toBe('BPublicKey');
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toContain('/push/public-key');
  });

  it('subscribePush sendet endpoint/keys/userAgent', async () => {
    fetchMock.mockResolvedValueOnce(response(201, { ok: true }));
    await apiClient.subscribePush({
      endpoint: 'https://push.example/sub/1',
      keys: { p256dh: 'pkey', auth: 'authkey' },
      userAgent: 'NexusTest',
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      endpoint: 'https://push.example/sub/1',
      keys: { p256dh: 'pkey', auth: 'authkey' },
      userAgent: 'NexusTest',
    });
  });

  it('unsubscribePush sendet DELETE mit endpoint', async () => {
    fetchMock.mockResolvedValueOnce(response(200, { ok: true }));
    await apiClient.unsubscribePush('https://push.example/sub/1');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe('DELETE');
    expect(JSON.parse(String(init.body))).toEqual({ endpoint: 'https://push.example/sub/1' });
  });
});
