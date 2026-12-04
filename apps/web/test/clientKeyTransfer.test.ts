// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, resetCallApiTokenCache } from '../src/lib/client';

const TRANSFER_ID = '11111111-1111-4111-8111-111111111111';
const EXPIRES_AT = '2026-12-04T12:10:00.000Z';

function response(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function tokenBundle(): { accessToken: { token: string; expiresAt: string } } {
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
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(apiClient, 'refresh').mockResolvedValue(tokenBundle() as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetCallApiTokenCache();
});

describe('API-Client: Key-Transfer', () => {
  it('createKeyTransfer sendet nur den verschlüsselten Blob', async () => {
    fetchMock.mockResolvedValueOnce(response(201, { id: TRANSFER_ID, expiresAt: EXPIRES_AT }));

    await expect(apiClient.createKeyTransfer('opaque-ciphertext')).resolves.toEqual({
      id: TRANSFER_ID,
      expiresAt: EXPIRES_AT,
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/me/key-transfer');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ payload: 'opaque-ciphertext' });
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer access-token');
  });

  it('getKeyTransfer und deleteKeyTransfer nutzen die Transfer-ID', async () => {
    fetchMock
      .mockResolvedValueOnce(response(200, { payload: 'opaque-ciphertext', expiresAt: EXPIRES_AT }))
      .mockResolvedValueOnce(response(200, { ok: true }));

    await expect(apiClient.getKeyTransfer(TRANSFER_ID)).resolves.toEqual({
      payload: 'opaque-ciphertext',
      expiresAt: EXPIRES_AT,
    });
    await expect(apiClient.deleteKeyTransfer(TRANSFER_ID)).resolves.toBeUndefined();

    const [getUrl, getInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(getUrl).toContain(`/me/key-transfer/${TRANSFER_ID}`);
    expect(getInit.method ?? 'GET').toBe('GET');

    const [deleteUrl, deleteInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(deleteUrl).toContain(`/me/key-transfer/${TRANSFER_ID}`);
    expect(deleteInit.method).toBe('DELETE');
  });

  it('reicht 404 (verbraucht/abgelaufen) als ApiError weiter', async () => {
    fetchMock.mockResolvedValueOnce(
      response(404, { error: { code: 'not_found', message: 'Transfer nicht gefunden.' } }),
    );

    await expect(apiClient.getKeyTransfer(TRANSFER_ID)).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    });
  });
});

describe('API-Client: andere Sitzungen abmelden', () => {
  it('ruft den revoke-others-Endpunkt auf und liefert die Anzahl', async () => {
    fetchMock.mockResolvedValueOnce(response(200, { revoked: 2 }));

    await expect(apiClient.revokeOtherSessions()).resolves.toEqual({ revoked: 2 });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/auth/sessions/revoke-others');
    expect(init.method).toBe('POST');
  });
});
