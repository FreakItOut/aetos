// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/install', () => ({
  getOrCreateInstallId: () => 'install-test-id',
}));

import type { ApiClient } from '@nexus/sdk';
import { createApiClient, resetCallApiTokenCache } from '../src/lib/client';

/**
 * Verträge der Gruppenverwaltungs-Endpunkte (Rollen, Einladungen).
 *
 * `requestCallApi` arbeitet mit `globalThis.fetch` und einem über
 * `client.refresh()` geholten Access-Token. Deshalb stubben wir genau diese
 * beiden Stellen; Methode/Pfad/Body der Requests sind das Prüfziel.
 */
const conversationId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const now = '2026-12-06T10:00:00.000Z';

interface Captured {
  url: string;
  method: string;
  body?: unknown;
}

/** Minimal-Client: `baseUrl`, `refresh` und `currentDeviceId` genügen. */
class StubClient {
  baseUrl = 'http://localhost/api/v1';
  currentDeviceId: string | null = null;
  refresh = async (): Promise<unknown> => ({
    accessToken: { token: 'access-token', expiresAt: '2099-01-01T00:00:00.000Z' },
  });
}

const originalFetch = globalThis.fetch;

function stubFetch(captured: Captured[], response: () => unknown): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push({
      url: String(input),
      method: (init?.method ?? 'GET').toUpperCase(),
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    return new Response(JSON.stringify(response()), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

function client(): ReturnType<typeof createApiClient> {
  return createApiClient(StubClient as unknown as typeof ApiClient);
}

beforeEach(() => {
  resetCallApiTokenCache();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetCallApiTokenCache();
});

const conversation = {
  id: conversationId,
  kind: 'group',
  title: 'Team',
  e2eeMode: 'sender_key',
  keyEpoch: 1,
  createdAt: now,
  members: [],
  lastMessage: null,
  lastReadSeq: 0,
  unreadCount: 0,
  favorite: false,
  archived: false,
};

describe('Gruppen-API im Web-Client', () => {
  it('setzt eine Mitgliedsrolle per PUT', async () => {
    const captured: Captured[] = [];
    stubFetch(captured, () => conversation);

    await client().setConversationMemberRole(conversationId, userId, 'admin');

    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      url: `http://localhost/api/v1/conversations/${conversationId}/members/${userId}/role`,
      method: 'PUT',
      body: { role: 'admin' },
    });
  });

  it('erstellt und listet Einladungen', async () => {
    const invite = { code: 'abcd2345', expiresAt: now, createdAt: now, usedCount: 0 };

    const created: Captured[] = [];
    stubFetch(created, () => ({ invite }));
    expect((await client().createConversationInvite(conversationId)).code).toBe('abcd2345');
    expect(created[0]).toMatchObject({
      url: `http://localhost/api/v1/conversations/${conversationId}/invites`,
      method: 'POST',
    });

    const listed: Captured[] = [];
    stubFetch(listed, () => ({ invites: [{ ...invite, code: null }] }));
    const invites = await client().listConversationInvites(conversationId);
    expect(invites).toHaveLength(1);
    expect(invites[0]?.code).toBeNull();
    expect(listed[0]).toMatchObject({
      url: `http://localhost/api/v1/conversations/${conversationId}/invites`,
      method: 'GET',
    });
  });

  it('lädt Vorschau und tritt per Code bei', async () => {
    const previewCaptured: Captured[] = [];
    stubFetch(previewCaptured, () => ({
      conversationId,
      kind: 'group',
      title: 'Team',
      memberCount: 2,
      expiresAt: now,
      alreadyMember: false,
    }));
    const preview = await client().previewConversationInvite('abcd2345');
    expect(preview.memberCount).toBe(2);
    expect(previewCaptured[0]).toMatchObject({
      url: 'http://localhost/api/v1/conversations/invites/abcd2345',
      method: 'GET',
    });

    const acceptCaptured: Captured[] = [];
    stubFetch(acceptCaptured, () => ({ conversation, joined: true }));
    const result = await client().acceptConversationInvite('abcd2345');
    expect(result.joined).toBe(true);
    expect(acceptCaptured[0]).toMatchObject({
      url: 'http://localhost/api/v1/conversations/invites/abcd2345/accept',
      method: 'POST',
    });
  });

  it('widerruft einen Einladungscode per DELETE', async () => {
    const captured: Captured[] = [];
    stubFetch(captured, () => ({ ok: true }));
    await client().revokeConversationInvite(conversationId, 'abcd2345');
    expect(captured[0]).toMatchObject({
      url: `http://localhost/api/v1/conversations/${conversationId}/invites/abcd2345`,
      method: 'DELETE',
    });
  });
});
