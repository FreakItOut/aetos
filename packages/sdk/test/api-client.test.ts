import { describe, expect, it } from 'vitest';
import { ApiClient, ApiError } from '../src/api';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const USER = {
  id: '11111111-1111-4111-8111-111111111111',
  handle: 'alice',
  displayName: 'Alice',
  avatarUrl: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const sessionBundle = {
  status: 'ok' as const,
  accessToken: {
    token: 'access-1',
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
  },
  user: USER,
  device: null,
  deviceVerified: true,
};

const profile = { user: USER, email: null, totpEnabled: false, passkeyCount: 0 };

describe('ApiClient', () => {
  it('entfernt abschließende Schrägstriche aus baseUrl', () => {
    expect(new ApiClient({ baseUrl: '/' }).baseUrl).toBe('');
    expect(new ApiClient({ baseUrl: 'a//' }).baseUrl).toBe('a');
    expect(new ApiClient({ baseUrl: 'a' }).baseUrl).toBe('a');
    expect(new ApiClient({ baseUrl: '' }).baseUrl).toBe('');
  });

  it('übernimmt den Access-Token nach Login und sendet ihn als Bearer', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith('/auth/login')) return jsonResponse(200, sessionBundle);
      if (url.endsWith('/me')) return jsonResponse(200, profile);
      return jsonResponse(404, { error: { code: 'not_found', message: 'x' } });
    }) as typeof fetch;

    const client = new ApiClient({ baseUrl: 'http://test/api/v1', fetchImpl });
    const login = await client.login({ handle: 'alice', password: 'geheim-1234' });
    expect(login.status).toBe('ok');

    const me = await client.me();
    expect(me.user.handle).toBe('alice');

    const meCall = calls.find((call) => call.url.endsWith('/me'));
    const headers = new Headers(meCall?.init?.headers);
    expect(headers.get('authorization')).toBe('Bearer access-1');
    expect(headers.get('accept')).toBe('application/json');
  });

  it('erneuert bei 401 den Access-Token genau einmal und wiederholt die Anfrage', async () => {
    let meCalls = 0;
    let refreshCalls = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/refresh')) {
        refreshCalls += 1;
        return jsonResponse(200, {
          ...sessionBundle,
          accessToken: {
            token: `access-${refreshCalls + 1}`,
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
          },
        });
      }
      if (url.endsWith('/me')) {
        meCalls += 1;
        if (meCalls === 1) {
          return jsonResponse(401, { error: { code: 'unauthorized', message: 'abgelaufen' } });
        }
        return jsonResponse(200, profile);
      }
      return jsonResponse(404, { error: { code: 'not_found', message: 'x' } });
    }) as typeof fetch;

    const client = new ApiClient({ baseUrl: 'http://test/api/v1', fetchImpl });
    client.applySession(sessionBundle);

    const me = await client.me();
    expect(me.user.handle).toBe('alice');
    expect(refreshCalls).toBe(1);
    expect(meCalls).toBe(2);
  });

  it('wirft ApiError mit stabilem Code bei Fehlantworten', async () => {
    const fetchImpl = (async () =>
      jsonResponse(401, {
        error: { code: 'invalid_credentials', message: 'Handle oder Passwort ist falsch.' },
      })) as typeof fetch;
    const client = new ApiClient({ baseUrl: 'http://test/api/v1', fetchImpl });
    await expect(
      client.login({ handle: 'alice', password: 'irgendein-langes-passwort' }),
    ).rejects.toMatchObject({ code: 'invalid_credentials', status: 401 });
  });

  it('meldet unerwartete Antwortstrukturen statt sie durchzureichen', async () => {
    const fetchImpl = (async () => jsonResponse(200, { voellig: 'anders' })) as typeof fetch;
    const client = new ApiClient({ baseUrl: 'http://test/api/v1', fetchImpl });
    await expect(
      client.login({ handle: 'alice', password: 'irgendein-langes-passwort' }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('meldet Netzwerkfehler als network_error', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const client = new ApiClient({ baseUrl: 'http://test/api/v1', fetchImpl });
    await expect(client.register({ handle: 'alice', displayName: 'Alice' })).rejects.toMatchObject({
      code: 'network_error',
    });
  });

  it('sendet Geräte-Header für die Geräteverwaltung mit', async () => {
    let captured: Headers | undefined;
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      captured = new Headers(init?.headers);
      return jsonResponse(200, sessionBundle);
    }) as typeof fetch;
    const client = new ApiClient({
      baseUrl: 'http://test/api/v1',
      fetchImpl,
      deviceName: 'Firefox auf Laptop',
      devicePlatform: 'web',
      deviceInstallId: 'install-12345678',
    });
    await client.login({ handle: 'alice', password: 'irgendein-langes-passwort' });
    expect(captured?.get('x-nexus-device-name')).toBe('Firefox auf Laptop');
    expect(captured?.get('x-nexus-device-platform')).toBe('web');
    expect(captured?.get('x-nexus-device-install')).toBe('install-12345678');
  });
});
// ── Konversationen, Nachrichten & Anhänge ──────────────────────────────

const CONVERSATION_ID = '22222222-2222-4222-8222-222222222222';
const DEVICE_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_DEVICE_ID = '44444444-4444-4444-8444-444444444444';

const conversationSummary = {
  id: CONVERSATION_ID,
  kind: 'dm',
  title: null,
  e2eeMode: 'ratchet',
  keyEpoch: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  members: [
    {
      userId: USER.id,
      handle: 'alice',
      displayName: 'Alice',
      role: 'owner',
      joinedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  lastMessage: null,
  lastReadSeq: 0,
  unreadCount: 0,
};

const chatMessage = {
  id: '55555555-5555-4555-8555-555555555555',
  seq: 1,
  conversationId: CONVERSATION_ID,
  senderUserId: USER.id,
  senderDeviceId: DEVICE_ID,
  kind: 'text',
  replyToMessageId: null,
  threadRootId: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  editedAt: null,
  attachmentIds: [],
  envelope: {
    header: 'AAAA',
    ciphertext: 'AAAA',
    groupPayload: null,
    epoch: null,
    prekeyMessage: null,
  },
};

function sessionClient(fetchImpl: typeof fetch): ApiClient {
  const client = new ApiClient({ baseUrl: 'http://test/api/v1', fetchImpl });
  client.applySession(sessionBundle);
  return client;
}

describe('ApiClient: Konversationen, Nachrichten & Anhänge', () => {
  it('sendMessage validiert die Antwortstruktur und wirft bei unerwarteter Struktur', async () => {
    // Gültige Antwort (inkl. explizitem prekeyMessage: null) → durchgereicht.
    const ok = sessionClient((async () => jsonResponse(201, chatMessage)) as typeof fetch);
    const sent = await ok.sendMessage(CONVERSATION_ID, {
      clientId: '66666666-6666-4666-8666-666666666666',
      kind: 'text',
      envelopes: [{ recipientDeviceId: OTHER_DEVICE_ID, header: null, ciphertext: 'AAAA' }],
    });
    expect(sent.seq).toBe(1);
    expect(sent.envelope?.prekeyMessage).toBeNull();

    // Unerwartete Struktur → ApiError, nicht durchgereicht.
    const broken = sessionClient((async () =>
      jsonResponse(201, { ...chatMessage, seq: 'nicht-eine-zahl' })) as typeof fetch);
    await expect(
      broken.sendMessage(CONVERSATION_ID, {
        clientId: '66666666-6666-4666-8666-666666666666',
        kind: 'text',
        envelopes: [{ recipientDeviceId: OTHER_DEVICE_ID, header: null, ciphertext: 'AAAA' }],
      }),
    ).rejects.toBeInstanceOf(ApiError);

    // Unerwartete Struktur (fehlendes prekeyMessage im Envelope) → ApiError.
    const { prekeyMessage: _omit, ...envelopeWithout } = chatMessage.envelope;
    const missingPrekey = sessionClient((async () =>
      jsonResponse(201, { ...chatMessage, envelope: envelopeWithout })) as typeof fetch);
    await expect(
      missingPrekey.sendMessage(CONVERSATION_ID, {
        clientId: '66666666-6666-4666-8666-666666666666',
        kind: 'text',
        envelopes: [{ recipientDeviceId: OTHER_DEVICE_ID, header: null, ciphertext: 'AAAA' }],
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('sendMessage sendet prekeyMessage im Envelope mit', async () => {
    let capturedBody: unknown;
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
      return jsonResponse(201, chatMessage);
    }) as typeof fetch;
    const client = sessionClient(fetchImpl);

    await client.sendMessage(CONVERSATION_ID, {
      clientId: '66666666-6666-4666-8666-666666666666',
      kind: 'text',
      envelopes: [
        {
          recipientDeviceId: OTHER_DEVICE_ID,
          header: 'AAAA',
          ciphertext: 'AAAA',
          prekeyMessage: 'eyJ2ZXJzaW9uIjoxfQ',
        },
      ],
    });

    const body = capturedBody as { envelopes: Array<{ prekeyMessage?: string }> };
    expect(body.envelopes[0]?.prekeyMessage).toBe('eyJ2ZXJzaW9uIjoxfQ');
  });

  it('listMessages reicht after/before/limit korrekt in die Query-String', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return jsonResponse(200, { messages: [], hasMore: false });
    }) as typeof fetch;
    const client = sessionClient(fetchImpl);

    await client.listMessages({
      conversationId: CONVERSATION_ID,
      after: 5,
      before: 100,
      limit: 25,
    });
    await client.listMessages({ conversationId: CONVERSATION_ID });
    await client.listMessages({ conversationId: CONVERSATION_ID, after: 0, limit: 1 });

    const first = new URL(urls[0]!);
    expect(first.pathname).toBe(`/api/v1/conversations/${CONVERSATION_ID}/messages`);
    expect(first.searchParams.get('after')).toBe('5');
    expect(first.searchParams.get('before')).toBe('100');
    expect(first.searchParams.get('limit')).toBe('25');

    const second = new URL(urls[1]!);
    expect(second.search).toBe('');

    const third = new URL(urls[2]!);
    expect(third.searchParams.get('after')).toBe('0');
    expect(third.searchParams.has('before')).toBe(false);
    expect(third.searchParams.get('limit')).toBe('1');
  });

  it('listMessages validiert die Antwortstruktur', async () => {
    const fetchImpl = (async () =>
      jsonResponse(200, { messages: [{}], hasMore: false })) as typeof fetch;
    const client = sessionClient(fetchImpl);
    await expect(client.listMessages({ conversationId: CONVERSATION_ID })).rejects.toBeInstanceOf(
      ApiError,
    );
  });

  it('Fehlerantworten werden zu ApiError (auch bei den neuen Methoden)', async () => {
    const fetchImpl = (async () =>
      jsonResponse(403, {
        error: { code: 'forbidden', message: 'Kein Mitglied.' },
      })) as typeof fetch;
    const client = sessionClient(fetchImpl);

    await expect(client.listConversations()).rejects.toMatchObject({
      name: 'ApiError',
      status: 403,
      code: 'forbidden',
    });
    await expect(client.getConversation(CONVERSATION_ID)).rejects.toBeInstanceOf(ApiError);
    await expect(
      client.sendMessage(CONVERSATION_ID, {
        clientId: '66666666-6666-4666-8666-666666666666',
        kind: 'text',
        envelopes: [{ recipientDeviceId: OTHER_DEVICE_ID, header: null, ciphertext: 'AAAA' }],
      }),
    ).rejects.toBeInstanceOf(ApiError);
    await expect(client.markRead(CONVERSATION_ID, 1)).rejects.toBeInstanceOf(ApiError);
    await expect(
      client.attachmentUrls('55555555-5555-4555-8555-555555555555'),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('Konversations-Endpunkte (create/list/get/title/members/devices)', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url.endsWith('/conversations') && (init?.method ?? 'GET') === 'GET') {
        return jsonResponse(200, { conversations: [conversationSummary] });
      }
      if (url.endsWith('/devices')) return jsonResponse(200, { devices: [] });
      return jsonResponse(200, conversationSummary);
    }) as typeof fetch;
    const client = sessionClient(fetchImpl);

    const created = await client.createConversation({ kind: 'dm', memberHandles: ['bob'] });
    expect(created.id).toBe(CONVERSATION_ID);
    expect(calls.at(-1)).toMatchObject({
      url: 'http://test/api/v1/conversations',
      method: 'POST',
      body: { kind: 'dm', memberHandles: ['bob'] },
    });

    const listed = await client.listConversations();
    expect(listed).toHaveLength(1);

    const fetched = await client.getConversation(CONVERSATION_ID);
    expect(fetched.id).toBe(CONVERSATION_ID);

    await client.updateConversationTitle(CONVERSATION_ID, 'Neuer Titel');
    expect(calls.at(-1)).toMatchObject({
      method: 'PATCH',
      body: { title: 'Neuer Titel' },
    });

    await client.addConversationMember(CONVERSATION_ID, 'bob');
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { handle: 'bob' } });

    await client.removeConversationMember(CONVERSATION_ID, USER.id);
    expect(calls.at(-1)?.method).toBe('DELETE');
    expect(calls.at(-1)?.url).toBe(
      `http://test/api/v1/conversations/${CONVERSATION_ID}/members/${USER.id}`,
    );

    const devices = await client.conversationDevices(CONVERSATION_ID);
    expect(devices).toEqual([]);
  });

  it('markRead postet den Lesestand', async () => {
    let captured: { url: string; body?: unknown } | undefined;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      captured = {
        url: String(input),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      };
      return jsonResponse(200, { ok: true });
    }) as typeof fetch;
    const client = sessionClient(fetchImpl);

    await expect(client.markRead(CONVERSATION_ID, 42)).resolves.toBeUndefined();
    expect(captured?.url).toBe(`http://test/api/v1/conversations/${CONVERSATION_ID}/read`);
    expect(captured?.body).toEqual({ messageSeq: 42 });
  });

  it('Anhang-Endpunkte (init/complete/urls)', async () => {
    const attachmentId = '77777777-7777-4777-8777-777777777777';
    const attachment = {
      id: attachmentId,
      status: 'complete',
      chunkSize: 1024,
      chunkCount: 1,
      totalBytes: 10,
      ciphertextSha256: 'AAAA',
      createdAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:00.000Z',
    };
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/attachments/init')) {
        return jsonResponse(201, { attachment, uploads: [] });
      }
      if (url.endsWith('/complete')) return jsonResponse(200, attachment);
      return jsonResponse(200, { attachment, downloads: [] });
    }) as typeof fetch;
    const client = sessionClient(fetchImpl);

    const init = await client.initAttachment({
      attachmentId,
      chunkSize: 1024,
      chunkCount: 1,
      totalBytes: 10,
      ciphertextSha256: 'AAAA',
    });
    expect(init.attachment.id).toBe(attachmentId);
    expect(calls.at(-1)).toBe('POST http://test/api/v1/attachments/init');

    const completed = await client.completeAttachment(attachmentId);
    expect(completed.status).toBe('complete');
    expect(calls.at(-1)).toBe(`POST http://test/api/v1/attachments/${attachmentId}/complete`);

    const urls = await client.attachmentUrls(attachmentId);
    expect(urls.attachment.id).toBe(attachmentId);
    expect(calls.at(-1)).toBe(`GET http://test/api/v1/attachments/${attachmentId}/urls`);
  });

  it('rtcToken postet die conversationId und validiert die Antwort', async () => {
    let captured: { url: string; method: string; body: unknown } | undefined;
    const tokenResponse = {
      token: 'livekit.jwt.token',
      url: 'ws://localhost:7880',
      roomName: CONVERSATION_ID,
      expiresAt: '2026-01-01T00:10:00.000Z',
    };
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      captured = {
        url: String(input),
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      };
      return jsonResponse(200, tokenResponse);
    }) as typeof fetch;
    const client = sessionClient(fetchImpl);

    const result = await client.rtcToken(CONVERSATION_ID);

    expect(result).toEqual(tokenResponse);
    expect(captured).toMatchObject({
      url: 'http://test/api/v1/rtc/token',
      method: 'POST',
      body: { conversationId: CONVERSATION_ID },
    });

    // Unerwartete Struktur → ApiError.
    const broken = sessionClient((async () => jsonResponse(200, { token: 'x' })) as typeof fetch);
    await expect(broken.rtcToken(CONVERSATION_ID)).rejects.toBeInstanceOf(ApiError);
  });
});
