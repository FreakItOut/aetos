import { describe, expect, it } from 'vitest';
import type { ChatMessage, ConversationDevice, ConversationSummary } from '@nexus/protocol';
import {
  MemoryStore,
  NexusKeyStore,
  base64UrlToBytes,
  bytesToBase64Url,
  createIdentity,
  createOutboundSession,
  openKeyBackup,
  randomBytes,
  sealKeyBackup,
  serializeHeader,
  serializeInitialMessage,
  utf8Encode,
  type KeyValueStore,
  type PrekeyBundlePublic,
} from '@nexus/crypto';
import { ApiClient } from '../src/api';
import { NexusE2EE, E2EEError, incomingPayloadSchema, type CallKey } from '../src/e2ee';

// ── In-Memory-Fake des Nexus-Servers (nur über fetchImpl) ──────────────

interface StoredOneTimePrekey {
  id: number;
  publicKey: string;
  used: boolean;
}

interface StoredDevice {
  deviceId: string;
  userId: string;
  identityDhPublicKey: string;
  identitySigningPublicKey: string;
  registrationId: number;
  signedPrekey: { id: number; publicKey: string; signature: string };
  oneTimePrekeys: StoredOneTimePrekey[];
}

interface StoredEnvelope {
  recipientDeviceId: string;
  header: string | null;
  ciphertext: string;
  prekeyMessage: string | null;
}

interface StoredMessage {
  id: string;
  seq: number;
  conversationId: string;
  senderUserId: string;
  senderDeviceId: string;
  kind: string;
  createdAt: string;
  envelopes: StoredEnvelope[];
  groupPayload: string | null;
  groupEpoch: number | null;
}

class FakeServer {
  readonly devices = new Map<string, StoredDevice>();
  readonly messages: StoredMessage[] = [];
  #seq = 0;

  /** fetchImpl für einen konkreten angemeldeten Nutzer/Gerät. */
  fetchFor(userId: string, deviceId: string): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://fake.test');
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      return this.#handle(userId, deviceId, method, url, body);
    }) as typeof fetch;
  }

  #json(status: number, payload: unknown): Response {
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  async #handle(
    userId: string,
    deviceId: string,
    method: string,
    url: URL,
    body: Record<string, unknown>,
  ): Promise<Response> {
    const path = url.pathname;

    // PUT /api/v1/keys/device
    if (method === 'PUT' && path.endsWith('/keys/device')) {
      const existing = this.devices.get(deviceId);
      const incomingOps =
        (body['oneTimePrekeys'] as Array<{ id: number; publicKey: string }>) ?? [];
      const kept = existing?.oneTimePrekeys ?? [];
      const merged: StoredOneTimePrekey[] = [...kept];
      for (const op of incomingOps) {
        if (!merged.some((m) => m.id === op.id)) merged.push({ ...op, used: false });
      }
      const device: StoredDevice = {
        deviceId,
        userId,
        identityDhPublicKey: body['identityDhPublicKey'] as string,
        identitySigningPublicKey: body['identitySigningPublicKey'] as string,
        registrationId: body['registrationId'] as number,
        signedPrekey: body['signedPrekey'] as StoredDevice['signedPrekey'],
        oneTimePrekeys: merged,
      };
      this.devices.set(deviceId, device);
      const available = device.oneTimePrekeys.filter((p) => !p.used).length;
      return this.#json(200, {
        storedOneTimePrekeys: incomingOps.length,
        availableOneTimePrekeys: available,
        identityFingerprint: 'fp',
      });
    }

    // POST /api/v1/keys/claim
    if (method === 'POST' && path.endsWith('/keys/claim')) {
      const deviceIds = (body['deviceIds'] as string[]) ?? [];
      const bundles = deviceIds.map((id) => {
        const device = this.devices.get(id);
        if (!device) return null;
        const opk = device.oneTimePrekeys.find((p) => !p.used) ?? null;
        if (opk) opk.used = true; // atomar verbraucht
        return {
          userId: device.userId,
          deviceId: device.deviceId,
          registrationId: device.registrationId,
          identityDhPublicKey: device.identityDhPublicKey,
          identitySigningPublicKey: device.identitySigningPublicKey,
          signedPrekey: device.signedPrekey,
          oneTimePrekey: opk ? { id: opk.id, publicKey: opk.publicKey } : null,
        };
      });
      return this.#json(200, { bundles: bundles.filter((b) => b !== null) });
    }

    // POST /api/v1/conversations/:id/messages
    const sendMatch = path.match(/\/conversations\/([^/]+)\/messages$/);
    if (method === 'POST' && sendMatch) {
      const conversationId = sendMatch[1]!;
      this.#seq += 1;
      const message: StoredMessage = {
        id: crypto.randomUUID(),
        seq: this.#seq,
        conversationId,
        senderUserId: userId,
        senderDeviceId: deviceId,
        kind: (body['kind'] as string) ?? 'text',
        createdAt: new Date().toISOString(),
        envelopes: ((body['envelopes'] as StoredEnvelope[]) ?? []).map((e) => ({
          recipientDeviceId: e.recipientDeviceId,
          header: e.header ?? null,
          ciphertext: e.ciphertext,
          prekeyMessage: e.prekeyMessage ?? null,
        })),
        groupPayload: (body['groupEnvelope'] as { payload?: string } | undefined)?.payload ?? null,
        groupEpoch: (body['groupEnvelope'] as { epoch?: number } | undefined)?.epoch ?? null,
      };
      this.messages.push(message);
      return this.#json(201, this.#view(message, deviceId));
    }

    // GET /api/v1/conversations/:id/messages
    if (method === 'GET' && sendMatch) {
      const conversationId = sendMatch[1]!;
      const list = this.messages
        .filter((m) => m.conversationId === conversationId)
        .filter(
          (m) =>
            m.envelopes.some((e) => e.recipientDeviceId === deviceId) || m.groupPayload !== null,
        )
        .sort((a, b) => a.seq - b.seq)
        .map((m) => this.#view(m, deviceId));
      return this.#json(200, { messages: list, hasMore: false });
    }

    return this.#json(404, { error: { code: 'not_found', message: `no route ${method} ${path}` } });
  }

  #view(message: StoredMessage, deviceId: string): Record<string, unknown> {
    const env = message.envelopes.find((e) => e.recipientDeviceId === deviceId);
    let envelope: Record<string, unknown> | null = null;
    if (env) {
      envelope = {
        header: env.header,
        ciphertext: env.ciphertext,
        groupPayload: null,
        epoch: message.groupEpoch,
        prekeyMessage: env.prekeyMessage,
      };
    } else if (message.groupPayload !== null) {
      envelope = {
        header: null,
        ciphertext: null,
        groupPayload: message.groupPayload,
        epoch: message.groupEpoch,
        prekeyMessage: null,
      };
    }
    return {
      id: message.id,
      seq: message.seq,
      conversationId: message.conversationId,
      senderUserId: message.senderUserId,
      senderDeviceId: message.senderDeviceId,
      kind: message.kind,
      replyToMessageId: null,
      threadRootId: null,
      createdAt: message.createdAt,
      editedAt: null,
      attachmentIds: [],
      envelope,
    };
  }
}

// ── Test-Helfer ─────────────────────────────────────────────────────────

function makeSessionBundle(userId: string, deviceId: string, handle: string) {
  return {
    status: 'ok' as const,
    accessToken: { token: 't', expiresAt: new Date(Date.now() + 600_000).toISOString() },
    user: {
      id: userId,
      handle,
      displayName: handle,
      avatarUrl: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    device: {
      id: deviceId,
      name: `${handle}-device`,
      platform: 'unknown' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: null,
      revokedAt: null,
      current: true,
    },
    deviceVerified: true,
  };
}

async function makeParty(
  server: FakeServer,
  userId: string,
  deviceId: string,
  handle: string,
): Promise<{ e2ee: NexusE2EE; api: ApiClient; userId: string; deviceId: string }> {
  const api = new ApiClient({
    baseUrl: 'http://fake.test/api/v1',
    fetchImpl: server.fetchFor(userId, deviceId),
  });
  api.applySession(makeSessionBundle(userId, deviceId, handle));
  const e2ee = await NexusE2EE.create({
    api,
    backend: new MemoryStore(),
    masterKey: randomBytes(32),
  });
  return { e2ee, api, userId, deviceId };
}

const ALICE_USER = '11111111-1111-4111-8111-111111111111';
const ALICE_DEVICE = 'aaaaaaaa-1111-4111-8111-111111111111';
const BOB_USER = '22222222-2222-4222-8222-222222222222';
const BOB_DEVICE = 'bbbbbbbb-2222-4222-8222-222222222222';
const CAROL_USER = '33333333-3333-4333-8333-333333333333';
const CAROL_DEVICE = 'cccccccc-3333-4333-8333-333333333333';

const DM = '99999999-9999-4999-8999-999999999999';
const GROUP = '88888888-8888-4888-8888-888888888888';

function device(
  userId: string,
  deviceId: string,
  handle: string,
  own: boolean,
): ConversationDevice {
  return {
    deviceId,
    userId,
    handle,
    name: `${handle}-device`,
    platform: 'web',
    hasKeys: true,
    own,
  };
}

const dmConversation: Pick<ConversationSummary, 'id' | 'kind' | 'keyEpoch'> = {
  id: DM,
  kind: 'dm',
  keyEpoch: 0,
};

// ── Tests ────────────────────────────────────────────────────────────────

// Argon2/PBKDF2-Backup-Tests sind auf CI-Runnern deutlich langsamer; 90 s
// gelten für die ganze Suite, ohne globale Timeouts zu deaktivieren.
describe('NexusE2EE', { timeout: 90_000 }, () => {
  it('bootstrap() legt Identität, registrationId, SPK + 100 OPKs an und lädt Keys hoch', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');

    const result = await alice.e2ee.bootstrap();

    expect(result.identityFingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(result.oneTimePrekeysAvailable).toBeGreaterThanOrEqual(20);

    const stored = server.devices.get(ALICE_DEVICE);
    expect(stored).toBeDefined();
    expect(stored!.signedPrekey.id).toBe(1);
    expect(stored!.oneTimePrekeys.length).toBe(100);
    expect(typeof stored!.registrationId).toBe('number');
    expect(stored!.identityDhPublicKey.length).toBeGreaterThan(0);
    expect(stored!.identitySigningPublicKey.length).toBeGreaterThan(0);
  });

  it('identityFingerprint ist vor bootstrap() lesbar und identisch danach', async () => {
    const server = new FakeServer();
    const backend = new MemoryStore();
    const masterKey = randomBytes(32);

    // Vorherige Installation: Identität liegt bereits im Store.
    const store = await NexusKeyStore.create({ backend, masterKey });
    await store.saveIdentity(createIdentity());

    const bob = await persistentClient(server, BOB_USER, BOB_DEVICE, 'bob', backend, masterKey);
    const before = bob.e2ee.identityFingerprint;
    expect(before).toMatch(/^[0-9a-f]{16}$/);

    const result = await bob.e2ee.bootstrap();
    expect(before).toBe(result.identityFingerprint);
    expect(bob.e2ee.identityFingerprint).toBe(before);
  });

  it('identityFingerprint ist null ohne geladene Identität', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    expect(alice.e2ee.identityFingerprint).toBeNull();
  });

  it('bootstrap() füllt One-Time-Prekeys nach, wenn availableOneTimePrekeys < 20', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');

    await alice.e2ee.bootstrap();
    const stored = server.devices.get(ALICE_DEVICE)!;
    // Alle OPKs als verbraucht markieren → available < 20 beim Re-Bootstrap.
    for (const opk of stored.oneTimePrekeys) opk.used = true;

    const before = stored.oneTimePrekeys.length;
    await alice.e2ee.bootstrap();
    const after = server.devices.get(ALICE_DEVICE)!;
    // Nachfüllen mit fortlaufenden IDs (höchste vorhandene + 1).
    expect(after.oneTimePrekeys.length).toBeGreaterThan(before);
    const ids = after.oneTimePrekeys.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('DM: mehrere Nachrichten hin und zurück (X3DH + Double Ratchet)', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];

    // Alice → Bob, Nachricht 1 (trägt prekeyMessage für X3DH).
    const r1 = await alice.e2ee.encryptForConversation({
      conversation: dmConversation,
      devices,
      payload: { type: 'text', body: 'Hallo Bob' },
    });
    expect(r1.requests).toHaveLength(1);
    const firstEnvelopeForBob = r1.requests[0]!.envelopes.find(
      (e) => e.recipientDeviceId === BOB_DEVICE,
    )!;
    expect(firstEnvelopeForBob.prekeyMessage).toBeTruthy();

    const req1 = r1.requests[0]!;
    // request über api senden (wie die UI es täte)
    await alice.api.sendMessage(DM, req1);

    // Nachricht 2 (Session besteht jetzt, kein prekeyMessage mehr).
    const r2 = await alice.e2ee.encryptForConversation({
      conversation: dmConversation,
      devices,
      payload: { type: 'text', body: 'zweite' },
    });
    const env2 = r2.requests[0]!.envelopes.find((e) => e.recipientDeviceId === BOB_DEVICE)!;
    expect(env2.prekeyMessage ?? null).toBeNull();
    await alice.api.sendMessage(DM, r2.requests[0]!);

    // Bob empfängt
    const inbox = await bob.api.listMessages({ conversationId: DM });
    const bobMessages = inbox.messages.filter((m) => m.senderDeviceId === ALICE_DEVICE);
    expect(bobMessages.length).toBe(2);

    const e1 = await bob.e2ee.decryptMessage({
      message: bobMessages[0]!,
      conversation: dmConversation,
    });
    expect(e1.type).toBe('text');
    expect(e1.type === 'text' && e1.body).toBe('Hallo Bob');

    const e2 = await bob.e2ee.decryptMessage({
      message: bobMessages[1]!,
      conversation: dmConversation,
    });
    expect(e2.type === 'text' && e2.body).toBe('zweite');

    // Bob antwortet (Ratchet in Gegenrichtung).
    const reply = await bob.e2ee.encryptForConversation({
      conversation: dmConversation,
      devices,
      payload: { type: 'text', body: 'Antwort!' },
    });
    await bob.api.sendMessage(DM, reply.requests[0]!);

    const aliceInbox = await alice.api.listMessages({ conversationId: DM });
    const aliceReply = aliceInbox.messages.filter((m) => m.senderDeviceId === BOB_DEVICE).at(-1)!;
    const e3 = await alice.e2ee.decryptMessage({
      message: aliceReply,
      conversation: dmConversation,
    });
    expect(e3.type === 'text' && e3.body).toBe('Antwort!');
  });

  it('Gruppe: erster Request ist Key-Distribution, zweiter Gruppen-Ciphertext; alle entschlüsseln', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    const carol = await makeParty(server, CAROL_USER, CAROL_DEVICE, 'carol');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();
    await carol.e2ee.bootstrap();

    const conversation = { id: GROUP, kind: 'group' as const, keyEpoch: 0 };
    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
      device(CAROL_USER, CAROL_DEVICE, 'carol', false),
    ];

    const result = await alice.e2ee.encryptForConversation({
      conversation,
      devices,
      payload: { type: 'text', body: 'Hallo Team' },
    });

    // 1–2 Requests in Sendereihenfolge: erst Distribution, dann Inhalt.
    expect(result.requests.length).toBe(2);
    expect(result.requests[0]!.kind).toBe('control');
    expect(result.requests[1]!.groupEnvelope).toBeDefined();
    expect(result.requests[1]!.envelopes).toHaveLength(0);

    // Distribution senden, dann Inhalt.
    await alice.api.sendMessage(GROUP, result.requests[0]!);
    await alice.api.sendMessage(GROUP, result.requests[1]!);

    for (const party of [bob, carol]) {
      const inbox = await party.api.listMessages({ conversationId: GROUP });
      // key_distribution zuerst verarbeiten
      const distMsg = inbox.messages.find((m) => m.kind === 'control')!;
      const distEvent = await party.e2ee.decryptMessage({ message: distMsg, conversation });
      expect(distEvent.type).toBe('key_distribution');

      const groupMsg = inbox.messages.find((m) => m.envelope?.groupPayload !== null)!;
      const event = await party.e2ee.decryptMessage({ message: groupMsg, conversation });
      expect(event.type).toBe('text');
      expect(event.type === 'text' && event.body).toBe('Hallo Team');
    }
  });

  it('undecryptable bei unbekanntem Sender-Key (kein Wurf)', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const conversation = { id: GROUP, kind: 'group' as const, keyEpoch: 0 };
    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];

    const result = await alice.e2ee.encryptForConversation({
      conversation,
      devices,
      payload: { type: 'text', body: 'x' },
    });
    // NUR den Gruppen-Ciphertext an Bob schicken, NICHT die Distribution.
    await alice.api.sendMessage(GROUP, result.requests.at(-1)!);

    const inbox = await bob.api.listMessages({ conversationId: GROUP });
    const groupMsg = inbox.messages.find((m) => m.envelope?.groupPayload !== null)!;
    const event = await bob.e2ee.decryptMessage({ message: groupMsg, conversation });

    expect(event.type).toBe('undecryptable');
    expect(event.type === 'undecryptable' && event.reason).toMatch(/Sender-Key unbekannt/);
  });

  it('OPK wird bei Inbound-Aufbau genau einmal verbraucht', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const before = server.devices.get(BOB_DEVICE)!.oneTimePrekeys.filter((p) => !p.used).length;

    const result = await alice.e2ee.encryptForConversation({
      conversation: dmConversation,
      devices,
      payload: { type: 'text', body: 'einmalig' },
    });
    await alice.api.sendMessage(DM, result.requests[0]!);

    const inbox = await bob.api.listMessages({ conversationId: DM });
    const msg = inbox.messages.find((m) => m.senderDeviceId === ALICE_DEVICE)!;

    // Erstes Entschlüsseln baut Inbound-Session auf (nutzt OPK einmalig).
    const first = await bob.e2ee.decryptMessage({ message: msg, conversation: dmConversation });
    expect(first.type).toBe('text');

    // Server-seitig hat Alice einen OPK von Bob geclaimt (atomar verbraucht).
    const afterServer = server.devices
      .get(BOB_DEVICE)!
      .oneTimePrekeys.filter((p) => !p.used).length;
    expect(afterServer).toBe(before - 1);

    // Zweites Entschlüsseln derselben Nachricht würde replay/… → undecryptable, kein OPK erneut.
    const again = await bob.e2ee.decryptMessage({ message: msg, conversation: dmConversation });
    const stillAfter = server.devices.get(BOB_DEVICE)!.oneTimePrekeys.filter((p) => !p.used).length;
    expect(stillAfter).toBe(afterServer);
    expect(['undecryptable', 'text'].includes(again.type)).toBe(true);
  });

  it('decryptMessage wirft nie: ungültiges Envelope → undecryptable', async () => {
    const server = new FakeServer();
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await bob.e2ee.bootstrap();

    const broken = {
      id: crypto.randomUUID(),
      seq: 1,
      conversationId: DM,
      senderUserId: ALICE_USER,
      senderDeviceId: ALICE_DEVICE,
      kind: 'text' as const,
      replyToMessageId: null,
      threadRootId: null,
      createdAt: new Date().toISOString(),
      editedAt: null,
      attachmentIds: [],
      envelope: null,
    };
    const e1 = await bob.e2ee.decryptMessage({ message: broken, conversation: dmConversation });
    expect(e1.type).toBe('undecryptable');

    const brokenCipher = {
      ...broken,
      envelope: {
        header: 'AAAA',
        ciphertext: 'AAAA',
        groupPayload: null,
        epoch: null,
        prekeyMessage: null,
      },
    };
    const e2 = await bob.e2ee.decryptMessage({
      message: brokenCipher,
      conversation: dmConversation,
    });
    expect(e2.type).toBe('undecryptable');
  });

  it('safetyNumberFor ist symmetrisch', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const aliceKey = server.devices.get(ALICE_DEVICE)!.identitySigningPublicKey;
    const bobKey = server.devices.get(BOB_DEVICE)!.identitySigningPublicKey;

    const aliceSeesBob = alice.e2ee.safetyNumberFor(bobKey);
    const bobSeesAlice = bob.e2ee.safetyNumberFor(aliceKey);
    expect(aliceSeesBob).toBe(bobSeesAlice);
    expect(aliceSeesBob).toMatch(/^\d{5}( \d{5}){11}$/);
  });

  it('encryptForConversation überspringt Geräte ohne Keys und wirft no_keys, wenn keines da ist', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const noKeyDevice: ConversationDevice = {
      deviceId: 'dddddddd-4444-4444-8444-444444444444',
      userId: BOB_USER,
      handle: 'bob',
      name: 'no-keys',
      platform: 'web',
      hasKeys: false,
      own: false,
    };

    // hasKeys===false wird übersprungen → nur ein Envelope ans echte Bob-Gerät.
    const ok = await alice.e2ee.encryptForConversation({
      conversation: dmConversation,
      devices: [
        device(ALICE_USER, ALICE_DEVICE, 'alice', true),
        noKeyDevice,
        device(BOB_USER, BOB_DEVICE, 'bob', false),
      ],
      payload: { type: 'text', body: 'x' },
    });
    expect(
      ok.requests[0]!.envelopes.some((e) => e.recipientDeviceId === noKeyDevice.deviceId),
    ).toBe(false);

    // own:true-Geräte bekommen ebenfalls ein Envelope (Sync-Kopie).
    expect(ok.requests[0]!.envelopes.some((e) => e.recipientDeviceId === ALICE_DEVICE)).toBe(true);

    await expect(
      alice.e2ee.encryptForConversation({
        conversation: dmConversation,
        devices: [noKeyDevice],
        payload: { type: 'text', body: 'x' },
      }),
    ).rejects.toMatchObject({ name: 'E2EEError', code: 'no_keys' });
  });

  it('not_bootstrapped: ohne Identität/Gerät', async () => {
    const server = new FakeServer();
    const api = new ApiClient({
      baseUrl: 'http://fake.test/api/v1',
      fetchImpl: server.fetchFor(ALICE_USER, ALICE_DEVICE),
    });
    // Kein applySession → keine Geräte-ID; und keine Identität.
    const e2ee = await NexusE2EE.create({
      api,
      backend: new MemoryStore(),
      masterKey: randomBytes(32),
    });

    await expect(e2ee.bootstrap()).rejects.toMatchObject({
      name: 'E2EEError',
      code: 'not_bootstrapped',
    });
    expect(() => e2ee.safetyNumberFor('AAAA')).toThrowError(E2EEError);
  });

  it('reaction/edit/delete werden korrekt ver- und entschlüsselt', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const target = crypto.randomUUID();

    const payloads = [
      { type: 'reaction' as const, targetMessageId: target, emoji: '👍', action: 'add' as const },
      { type: 'edit' as const, targetMessageId: target, body: 'bearbeitet' },
      { type: 'delete' as const, targetMessageId: target },
    ];

    const conv = dmConversation;
    for (const payload of payloads) {
      const result = await alice.e2ee.encryptForConversation({
        conversation: conv,
        devices,
        payload,
      });
      await alice.api.sendMessage(DM, result.requests[0]!);
    }

    const inbox = await bob.api.listMessages({ conversationId: DM });
    const msgs = inbox.messages.filter((m) => m.senderDeviceId === ALICE_DEVICE);
    const kinds: string[] = [];
    for (const message of msgs) {
      const event = await bob.e2ee.decryptMessage({ message, conversation: conv });
      kinds.push(event.type);
      if (event.type === 'edit') expect(event.body).toBe('bearbeitet');
      if (event.type === 'reaction') {
        expect(event.emoji).toBe('👍');
        expect(event.action).toBe('add');
        expect(event.targetMessageId).toBe(target);
      }
    }
    expect(kinds).toEqual(['reaction', 'edit', 'delete']);
  });

  /** Baut eine DM-Session in beide Richtungen (Alice→Bob senden, Bob entschlüsseln). */
  async function establishDmSession(): Promise<{
    server: FakeServer;
    alice: Awaited<ReturnType<typeof makeParty>>;
    bob: Awaited<ReturnType<typeof makeParty>>;
  }> {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const outgoing = await alice.e2ee.encryptForConversation({
      conversation: dmConversation,
      devices,
      payload: { type: 'text', body: 'session aufbauen' },
    });
    await alice.api.sendMessage(DM, outgoing.requests[0]!);

    const bobInbox = await bob.api.listMessages({ conversationId: DM });
    const fromAlice = bobInbox.messages.find((m) => m.senderDeviceId === ALICE_DEVICE)!;
    const decrypted = await bob.e2ee.decryptMessage({
      message: fromAlice,
      conversation: dmConversation,
    });
    expect(decrypted.type).toBe('text');
    return { server, alice, bob };
  }

  it('peerIdentitySigningPublicKey liefert den Peer-Key aus dem Session-State (null ohne Session)', async () => {
    const { server, alice, bob } = await establishDmSession();

    const bobSigningKey = server.devices.get(BOB_DEVICE)!.identitySigningPublicKey;
    const aliceSigningKey = server.devices.get(ALICE_DEVICE)!.identitySigningPublicKey;

    expect(await alice.e2ee.peerIdentitySigningPublicKey(BOB_DEVICE)).toBe(bobSigningKey);
    expect(await bob.e2ee.peerIdentitySigningPublicKey(ALICE_DEVICE)).toBe(aliceSigningKey);

    // Keine Session → null.
    expect(
      await alice.e2ee.peerIdentitySigningPublicKey('dddddddd-4444-4444-8444-444444444444'),
    ).toBeNull();
  });

  it('safetyNumberForDevice ist symmetrisch (Alice↔Bob) und null ohne Session', async () => {
    const { server, alice, bob } = await establishDmSession();

    // Vor jeder Session gibt es keine Nummer (frisches Gerät ohne DM-Session).
    const carol = await makeParty(server, CAROL_USER, CAROL_DEVICE, 'carol');
    await carol.e2ee.bootstrap();
    expect(await carol.e2ee.safetyNumberForDevice(ALICE_DEVICE)).toBeNull();

    const aliceNumber = await alice.e2ee.safetyNumberForDevice(BOB_DEVICE);
    const bobNumber = await bob.e2ee.safetyNumberForDevice(ALICE_DEVICE);
    expect(aliceNumber).toBeTruthy();
    expect(aliceNumber).toBe(bobNumber);
    expect(aliceNumber).toMatch(/^\d{5}( \d{5}){11}$/);

    // Unbekanntes Gerät → null.
    expect(
      await alice.e2ee.safetyNumberForDevice('dddddddd-4444-4444-8444-444444444444'),
    ).toBeNull();
  });

  // ── Review-Findings (P0/P1/P2) ─────────────────────────────────────────

  async function persistentClient(
    server: FakeServer,
    userId: string,
    deviceId: string,
    handle: string,
    backend: KeyValueStore,
    masterKey: Uint8Array,
    plaintextCacheLimit?: number,
  ): Promise<{ api: ApiClient; e2ee: NexusE2EE }> {
    const api = new ApiClient({
      baseUrl: 'http://fake.test/api/v1',
      fetchImpl: server.fetchFor(userId, deviceId),
    });
    api.applySession(makeSessionBundle(userId, deviceId, handle));
    const e2ee = await NexusE2EE.create({
      api,
      backend,
      masterKey,
      ...(plaintextCacheLimit === undefined ? {} : { plaintextCacheLimit }),
    });
    return { api, e2ee };
  }

  async function deliverText(
    alice: { api: ApiClient; e2ee: NexusE2EE },
    devices: ConversationDevice[],
    body: string,
  ): Promise<void> {
    const result = await alice.e2ee.encryptForConversation({
      conversation: dmConversation,
      devices,
      payload: { type: 'text', body },
    });
    await alice.api.sendMessage(DM, result.requests[0]!);
  }

  function bobMessagesOf(messages: ChatMessage[]): ChatMessage[] {
    return messages.filter((m) => m.senderDeviceId === ALICE_DEVICE);
  }

  /** Baut echte (verschlüsselte) Bob-Nachrichten mit beliebigem Inner-Payload. */
  async function buildInboundMessages(
    server: FakeServer,
    payloads: unknown[],
    options: { kind?: ChatMessage['kind']; senderUserId?: string } = {},
  ): Promise<{ bob: { api: ApiClient; e2ee: NexusE2EE }; messages: ChatMessage[] }> {
    const bobBackend = new MemoryStore();
    const bobMaster = randomBytes(32);
    const bob = await persistentClient(server, BOB_USER, BOB_DEVICE, 'bob', bobBackend, bobMaster);
    await bob.e2ee.bootstrap();

    const bobStore = await NexusKeyStore.create({ backend: bobBackend, masterKey: bobMaster });
    const bobIdentity = (await bobStore.loadIdentity())!;
    const prekeys = (await bobStore.loadPrekeys())!;
    const opk = prekeys.oneTimePrekeys[0]!;

    const sender = createIdentity();
    const bundle: PrekeyBundlePublic = {
      identityDhPublicKey: bobIdentity.dhPublicKey,
      identitySigningPublicKey: bobIdentity.signingPublicKey,
      registrationId: 1,
      signedPrekey: {
        id: prekeys.signedPrekey.id,
        publicKey: prekeys.signedPrekey.publicKey,
        signature: prekeys.signedPrekey.signature,
      },
      oneTimePrekey: { id: opk.id, publicKey: opk.publicKey },
    };
    const outbound = createOutboundSession({ identity: sender, bundle });

    const messages = payloads.map((payload, index): ChatMessage => {
      const encrypted = outbound.session.encrypt(utf8Encode(JSON.stringify(payload)));
      return {
        id: crypto.randomUUID(),
        seq: index + 1,
        conversationId: DM,
        senderUserId: options.senderUserId ?? ALICE_USER,
        senderDeviceId: ALICE_DEVICE,
        kind: options.kind ?? 'control',
        replyToMessageId: null,
        threadRootId: null,
        createdAt: new Date().toISOString(),
        editedAt: null,
        attachmentIds: [],
        envelope: {
          header: serializeHeader(encrypted.header),
          ciphertext: bytesToBase64Url(encrypted.ciphertext),
          groupPayload: null,
          epoch: null,
          prekeyMessage: serializeInitialMessage(outbound.initialMessage),
        },
      };
    });

    return { bob, messages };
  }

  it('P0: Plaintext-Cache nach Reload (zwei Instanzen, gleicher Store) liefert text statt replay', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    await alice.e2ee.bootstrap();

    const bobBackend = new MemoryStore();
    const bobMaster = randomBytes(32);
    const bob1 = await persistentClient(server, BOB_USER, BOB_DEVICE, 'bob', bobBackend, bobMaster);
    await bob1.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    await deliverText(alice, devices, 'erste');
    await deliverText(alice, devices, 'zweite');

    const inbox = await bob1.api.listMessages({ conversationId: DM });
    const messages = bobMessagesOf(inbox.messages);
    expect(messages).toHaveLength(2);
    for (const message of messages) {
      const event = await bob1.e2ee.decryptMessage({ message, conversation: dmConversation });
      expect(event.type).toBe('text');
    }

    // „Reload": neue Instanz auf demselben Store/Master-Key.
    const bob2 = await persistentClient(server, BOB_USER, BOB_DEVICE, 'bob', bobBackend, bobMaster);
    for (const message of messages) {
      const event = await bob2.e2ee.decryptMessage({ message, conversation: dmConversation });
      expect(event.type, event.type === 'undecryptable' ? event.reason : '').toBe('text');
    }
  });

  it('P0: Pruning entfernt älteste Cache-Einträge; evakuierte/alte Nachricht bleibt ehrlich undecryptable', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    await alice.e2ee.bootstrap();

    const bobBackend = new MemoryStore();
    const bobMaster = randomBytes(32);
    // Kleines Limit, um Pruning ohne 2000 Nachrichten zu testen.
    const bob1 = await persistentClient(
      server,
      BOB_USER,
      BOB_DEVICE,
      'bob',
      bobBackend,
      bobMaster,
      2,
    );
    await bob1.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    await deliverText(alice, devices, 'eins');
    await deliverText(alice, devices, 'zwei');
    await deliverText(alice, devices, 'drei');

    const inbox = await bob1.api.listMessages({ conversationId: DM });
    const messages = bobMessagesOf(inbox.messages);
    expect(messages).toHaveLength(3);
    for (const message of messages) {
      expect((await bob1.e2ee.decryptMessage({ message, conversation: dmConversation })).type).toBe(
        'text',
      );
    }

    // Limit=2 → älteste (m1) wurde gepruned.
    const bob2 = await persistentClient(
      server,
      BOB_USER,
      BOB_DEVICE,
      'bob',
      bobBackend,
      bobMaster,
      2,
    );
    const evicted = await bob2.e2ee.decryptMessage({
      message: messages[0]!,
      conversation: dmConversation,
    });
    expect(evicted.type).toBe('undecryptable');
    expect(evicted.type === 'undecryptable' && evicted.reason).toBe(
      'bereits verarbeitet oder abgelaufen',
    );

    const newest = await bob2.e2ee.decryptMessage({
      message: messages[2]!,
      conversation: dmConversation,
    });
    expect(newest.type).toBe('text');

    // Alte, nie gecachte Nachricht (gleiche Ratchet-Position, neue ID) → ehrlich undecryptable.
    const clone = {
      ...messages[0]!,
      id: crypto.randomUUID(),
    };
    const old = await bob2.e2ee.decryptMessage({ message: clone, conversation: dmConversation });
    expect(old.type).toBe('undecryptable');
    expect(old.type === 'undecryptable' && old.reason).toBe('bereits verarbeitet oder abgelaufen');
  });

  it('P2: Cache ist an Konversation + Sender gebunden (manipulierte conversationId → kein Fremdinhalt)', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    await deliverText(alice, devices, 'geheim');

    const inbox = await bob.api.listMessages({ conversationId: DM });
    const real = bobMessagesOf(inbox.messages)[0]!;
    const first = await bob.e2ee.decryptMessage({ message: real, conversation: dmConversation });
    expect(first.type).toBe('text');

    // Server schiebt dieselbe messageId in eine andere Konversation unter.
    const forged = { ...real, conversationId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' };
    const forgedEvent = await bob.e2ee.decryptMessage({
      message: forged,
      conversation: { ...dmConversation, id: forged.conversationId },
    });
    expect(forgedEvent.type).toBe('undecryptable');
    expect(forgedEvent.type === 'undecryptable' ? forgedEvent.reason : '').not.toContain('geheim');
  });

  it('P2: innere Sender-Key-Epoche wird ebenfalls durchgesetzt', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const groupConversation = { id: GROUP, kind: 'group' as const, keyEpoch: 0 };
    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const result = await alice.e2ee.encryptForConversation({
      conversation: groupConversation,
      devices,
      payload: { type: 'text', body: 'x' },
    });
    for (const request of result.requests) await alice.api.sendMessage(GROUP, request);

    const inbox = await bob.api.listMessages({ conversationId: GROUP });
    const groupMessage = inbox.messages.find((m) => m.envelope?.groupPayload !== null)!;
    // Äußere envelope-Epoche passt zur (frischen) Client-Sicht, innere Sender-Key-
    // Epoche ist aber die alte → muss abgelehnt werden.
    const forged = {
      ...groupMessage,
      envelope: { ...groupMessage.envelope!, epoch: 1 },
    };
    const event = await bob.e2ee.decryptMessage({
      message: forged,
      conversation: { ...groupConversation, keyEpoch: 1 },
    });
    expect(event.type).toBe('undecryptable');
    expect(event.type === 'undecryptable' && event.reason).toBe('Epoche veraltet');
  });

  it('P1: gefälschte prekeyMessage verbrennt die OPK nicht; echte Nachricht bleibt lesbar', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    await deliverText(alice, devices, 'echt');

    const inbox = await bob.api.listMessages({ conversationId: DM });
    const real = bobMessagesOf(inbox.messages)[0]!;
    expect(real.envelope?.prekeyMessage).toBeTruthy();

    // Manipulierter Ciphertext (gleiche prekeyMessage/Session-Eröffnung).
    const ciphertext = base64UrlToBytes(real.envelope!.ciphertext!);
    ciphertext[0] = ciphertext[0]! ^ 0xff;
    const forged = {
      ...real,
      id: crypto.randomUUID(),
      envelope: { ...real.envelope!, ciphertext: bytesToBase64Url(ciphertext) },
    };

    const forgedEvent = await bob.e2ee.decryptMessage({
      message: forged,
      conversation: dmConversation,
    });
    expect(forgedEvent.type).toBe('undecryptable');

    // OPK wurde NICHT verbrannt → echte Nachricht (gleiche prekeyMessage) ist lesbar.
    const realEvent = await bob.e2ee.decryptMessage({
      message: real,
      conversation: dmConversation,
    });
    expect(realEvent.type, realEvent.type === 'undecryptable' ? realEvent.reason : '').toBe('text');
    expect(realEvent.type === 'text' && realEvent.body).toBe('echt');
  });

  it('P1: file-Request enthält attachmentIds (Download-Autorisierung für Mitglieder)', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const attachmentId = crypto.randomUUID();
    const result = await alice.e2ee.encryptForConversation({
      conversation: dmConversation,
      devices,
      payload: {
        type: 'file',
        caption: 'Testdatei',
        attachments: [
          {
            attachmentId,
            fileKey: 'nexus-file-key:1:AAAA:AAAA',
            name: 'test.bin',
            mime: 'application/octet-stream',
            size: 123,
            chunkCount: 1,
          },
        ],
      },
    });
    expect(result.requests[0]!.attachmentIds).toEqual([attachmentId]);
  });

  it('P2: Gruppen-Epoche wird durchgesetzt (veraltete Epoche → undecryptable)', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const groupConversation = { id: GROUP, kind: 'group' as const, keyEpoch: 0 };
    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const result = await alice.e2ee.encryptForConversation({
      conversation: groupConversation,
      devices,
      payload: { type: 'text', body: 'Hallo Team' },
    });
    for (const request of result.requests) await alice.api.sendMessage(GROUP, request);

    const inbox = await bob.api.listMessages({ conversationId: GROUP });
    const dist = inbox.messages.find((m) => m.kind === 'control')!;
    await bob.e2ee.decryptMessage({ message: dist, conversation: groupConversation });

    const groupMessage = inbox.messages.find((m) => m.envelope?.groupPayload !== null)!;
    // Veraltete Client-Sicht (keyEpoch 1) → Nachricht aus Epoche 0 wird abgelehnt.
    const stale = await bob.e2ee.decryptMessage({
      message: groupMessage,
      conversation: { ...groupConversation, keyEpoch: 1 },
    });
    expect(stale.type).toBe('undecryptable');
    expect(stale.type === 'undecryptable' && stale.reason).toBe('Epoche veraltet');
  });

  it('P2: key_distribution mit falschem groupId wird nicht angewendet', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const groupConversation = { id: GROUP, kind: 'group' as const, keyEpoch: 0 };
    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const result = await alice.e2ee.encryptForConversation({
      conversation: groupConversation,
      devices,
      payload: { type: 'text', body: 'Hallo Team' },
    });
    for (const request of result.requests) await alice.api.sendMessage(GROUP, request);

    const inbox = await bob.api.listMessages({ conversationId: GROUP });
    const dist = inbox.messages.find((m) => m.kind === 'control')!;
    // Konversationskontext manipuliert (anderer groupId erwartet) → Bindung schlägt fehl.
    const forged = { ...dist, conversationId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' };
    const event = await bob.e2ee.decryptMessage({
      message: forged,
      conversation: groupConversation,
    });
    expect(event.type).toBe('undecryptable');

    // Sender-Key wurde nicht angewendet → Gruppen-Nachricht bleibt unbekannt.
    const groupMessage = inbox.messages.find((m) => m.envelope?.groupPayload !== null)!;
    const content = await bob.e2ee.decryptMessage({
      message: groupMessage,
      conversation: groupConversation,
    });
    expect(content.type).toBe('undecryptable');
  });

  it('P2: eigene Sender-Keys werden durch eine (Selbst-)Distribution nicht überschrieben', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const groupConversation = { id: GROUP, kind: 'group' as const, keyEpoch: 0 };
    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const first = await alice.e2ee.encryptForConversation({
      conversation: groupConversation,
      devices,
      payload: { type: 'text', body: 'eins' },
    });
    for (const request of first.requests) await alice.api.sendMessage(GROUP, request);

    // Alice verarbeitet ihre eigene (an das eigene Gerät adressierte) Distribution.
    const inbox = await alice.api.listMessages({ conversationId: GROUP });
    const dist = inbox.messages.find((m) => m.kind === 'control')!;
    const distEvent = await alice.e2ee.decryptMessage({
      message: dist,
      conversation: groupConversation,
    });
    expect(distEvent.type, distEvent.type === 'undecryptable' ? distEvent.reason : '').toBe(
      'key_distribution',
    );

    // Eigener Sender-Key ist intakt: zweite Nachricht braucht KEINE neue Distribution.
    const second = await alice.e2ee.encryptForConversation({
      conversation: groupConversation,
      devices,
      payload: { type: 'text', body: 'zwei' },
    });
    expect(second.requests).toHaveLength(1);
    expect(second.requests[0]!.groupEnvelope).toBeDefined();
  });

  it('P2: lock() verwirft Identität/Cache, schließt das Backend und blockt weitere Nutzung', async () => {
    const server = new FakeServer();
    let closeCalls = 0;
    const inner = new MemoryStore();
    const backend: KeyValueStore & { close: () => void } = {
      get: (key) => inner.get(key),
      set: (key, value) => inner.set(key, value),
      delete: (key) => inner.delete(key),
      keys: (prefix) => inner.keys(prefix),
      clear: () => inner.clear(),
      close: () => {
        closeCalls += 1;
      },
    };

    const api = new ApiClient({
      baseUrl: 'http://fake.test/api/v1',
      fetchImpl: server.fetchFor(ALICE_USER, ALICE_DEVICE),
    });
    api.applySession(makeSessionBundle(ALICE_USER, ALICE_DEVICE, 'alice'));
    const e2ee = await NexusE2EE.create({ api, backend, masterKey: randomBytes(32) });
    await e2ee.bootstrap();

    const keysBefore = await inner.keys();
    expect(keysBefore.length).toBeGreaterThan(0);

    e2ee.lock();
    expect(e2ee.isLocked).toBe(true);
    expect(closeCalls).toBe(1);

    // Weitere Nutzung wirft not_bootstrapped.
    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    await expect(
      e2ee.encryptForConversation({
        conversation: dmConversation,
        devices,
        payload: { type: 'text', body: 'x' },
      }),
    ).rejects.toMatchObject({ name: 'E2EEError', code: 'not_bootstrapped' });

    const message = {
      id: crypto.randomUUID(),
      seq: 1,
      conversationId: DM,
      senderUserId: BOB_USER,
      senderDeviceId: BOB_DEVICE,
      kind: 'text' as const,
      replyToMessageId: null,
      threadRootId: null,
      createdAt: new Date().toISOString(),
      editedAt: null,
      attachmentIds: [],
      envelope: null,
    };
    await expect(
      e2ee.decryptMessage({ message, conversation: dmConversation }),
    ).rejects.toMatchObject({ name: 'E2EEError', code: 'not_bootstrapped' });

    // Store bleibt unangetastet (verschlüsselte Daten weiterhin vorhanden).
    const keysAfter = await inner.keys();
    expect(keysAfter.length).toBe(keysBefore.length);

    // Zweiter lock()-Aufruf ist idempotent.
    e2ee.lock();
    expect(closeCalls).toBe(1);
  });

  // ── Phase 5a: SFrame-Call-Keys ─────────────────────────────────────────

  it('call_key: encryptCallKey erzeugt kontroll-Request mit 32-Byte-Key (nicht im Klartext)', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const result = await alice.e2ee.encryptCallKey({
      conversation: dmConversation,
      devices,
      ownerUserId: ALICE_USER,
    });

    expect(result.requests).toHaveLength(1);
    expect(result.requests[0]!.kind).toBe('control');
    expect(result.local.kind).toBe('control');
    expect(result.local.payload.type).toBe('call_key');
    expect(base64UrlToBytes(result.callKey.key).length).toBe(32);
    expect(result.callKey.epoch).toBe(dmConversation.keyEpoch);
    expect(result.callKey.ownerUserId).toBe(ALICE_USER);
    expect(result.callKey.expiresAt).toBeGreaterThan(Date.now());

    // Der Key liegt nur im Ciphertext, nie als Klartext im Request.
    expect(JSON.stringify(result.requests)).not.toContain(result.callKey.key);
    // P1-2: encryptCallKey committet NICHT — erst nach erfolgreichem Senden.
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)).toBeNull();
    alice.e2ee.commitCallKey(DM, result.callKey);
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.key).toBe(result.callKey.key);
  });

  it('call_key: B entschlüsselt die control-Nachricht und erhält denselben Key', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const result = await alice.e2ee.encryptCallKey({
      conversation: dmConversation,
      devices,
      ownerUserId: ALICE_USER,
    });
    for (const request of result.requests) await alice.api.sendMessage(DM, request);

    const inbox = await bob.api.listMessages({ conversationId: DM });
    const controlMessage = bobMessagesOf(inbox.messages).find((m) => m.kind === 'control')!;
    expect(controlMessage).toBeDefined();

    const event = await bob.e2ee.decryptMessage({
      message: controlMessage,
      conversation: dmConversation,
    });
    expect(event.type).toBe('call_key');
    if (event.type !== 'call_key') throw new Error('erwartet call_key');
    expect(event.key).toBe(result.callKey.key);
    expect(event.ownerUserId).toBe(ALICE_USER);
    expect(event.epoch).toBe(dmConversation.keyEpoch);

    expect(bob.e2ee.getCallKey(DM, dmConversation.keyEpoch)).toEqual({
      key: result.callKey.key,
      ownerUserId: ALICE_USER,
      expiresAt: result.callKey.expiresAt,
      rotation: result.callKey.rotation,
    });
  });

  it('call_key: Auswahl nach niedrigster ownerUserId, Ablauf/Epoche ignoriert, commit/clear/lock', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    await alice.e2ee.bootstrap();
    const devices = [device(ALICE_USER, ALICE_DEVICE, 'alice', true)];

    const highOwner = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const lowOwner = '00000000-0000-4000-8000-000000000001';
    const expiredOwner = '00000000-0000-4000-8000-000000000000';

    const high = await alice.e2ee.encryptCallKey({
      conversation: dmConversation,
      devices,
      ownerUserId: highOwner,
    });
    const low = await alice.e2ee.encryptCallKey({
      conversation: dmConversation,
      devices,
      ownerUserId: lowOwner,
    });
    alice.e2ee.commitCallKey(DM, high.callKey);
    alice.e2ee.commitCallKey(DM, low.callKey);
    // Abgelaufener Key (past expiresAt) ist erlaubt zu committen, wird aber ignoriert.
    alice.e2ee.commitCallKey(DM, {
      key: bytesToBase64Url(randomBytes(32)),
      epoch: dmConversation.keyEpoch,
      ownerUserId: expiredOwner,
      expiresAt: Date.now() - 1_000,
      rotation: 0,
    });

    expect(high.callKey.ownerUserId).toBe(highOwner);
    // Niedrigste nicht-abgelaufene ownerUserId ('lowOwner') gewinnt.
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.ownerUserId).toBe(lowOwner);
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.key).toBe(low.callKey.key);

    // Falsche Epoche → kein Treffer.
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch + 1)).toBeNull();

    // clearCallKeys entfernt alle Keys der Konversation.
    await alice.e2ee.clearCallKeys(DM);
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)).toBeNull();

    // lock() leert den Call-Key-Speicher.
    alice.e2ee.commitCallKey(DM, low.callKey);
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.key).toBe(low.callKey.key);
    alice.e2ee.lock();
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)).toBeNull();
  });

  it('call_key: nach Reload (Cache-Decrypt) wird der Key erneut gespeichert', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    await alice.e2ee.bootstrap();

    const bobBackend = new MemoryStore();
    const bobMaster = randomBytes(32);
    const bob1 = await persistentClient(server, BOB_USER, BOB_DEVICE, 'bob', bobBackend, bobMaster);
    await bob1.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const result = await alice.e2ee.encryptCallKey({
      conversation: dmConversation,
      devices,
      ownerUserId: ALICE_USER,
    });
    for (const request of result.requests) await alice.api.sendMessage(DM, request);

    const inbox = await bob1.api.listMessages({ conversationId: DM });
    const controlMessage = bobMessagesOf(inbox.messages).find((m) => m.kind === 'control')!;
    expect(
      (await bob1.e2ee.decryptMessage({ message: controlMessage, conversation: dmConversation }))
        .type,
    ).toBe('call_key');
    expect(bob1.e2ee.getCallKey(DM, 0)?.key).toBe(result.callKey.key);

    // Reload: neue Instanz auf demselben Store → Cache-Decrypt füllt den Call-Key erneut.
    const bob2 = await persistentClient(server, BOB_USER, BOB_DEVICE, 'bob', bobBackend, bobMaster);
    const cached = await bob2.e2ee.decryptMessage({
      message: controlMessage,
      conversation: dmConversation,
    });
    expect(cached.type).toBe('call_key');
    expect(bob2.e2ee.getCallKey(DM, 0)?.key).toBe(result.callKey.key);
  });

  it('call_key: malformed Key (falsche Länge / fehlende Felder) → undecryptable', async () => {
    const server = new FakeServer();
    const bobBackend = new MemoryStore();
    const bobMaster = randomBytes(32);
    const bob = await persistentClient(server, BOB_USER, BOB_DEVICE, 'bob', bobBackend, bobMaster);
    await bob.e2ee.bootstrap();

    const bobStore = await NexusKeyStore.create({ backend: bobBackend, masterKey: bobMaster });
    const bobIdentity = (await bobStore.loadIdentity())!;
    const prekeys = (await bobStore.loadPrekeys())!;
    const opk = prekeys.oneTimePrekeys[0]!;

    const sender = createIdentity();
    const bundle: PrekeyBundlePublic = {
      identityDhPublicKey: bobIdentity.dhPublicKey,
      identitySigningPublicKey: bobIdentity.signingPublicKey,
      registrationId: 1,
      signedPrekey: {
        id: prekeys.signedPrekey.id,
        publicKey: prekeys.signedPrekey.publicKey,
        signature: prekeys.signedPrekey.signature,
      },
      oneTimePrekey: { id: opk.id, publicKey: opk.publicKey },
    };
    const outbound = createOutboundSession({ identity: sender, bundle });

    const malformed = JSON.stringify({
      type: 'call_key',
      key: 'AAAA', // keine 32 Byte
      epoch: 0,
      ownerUserId: 'x',
      expiresAt: Date.now() + 1_000,
      rotation: 0,
    });
    expect(incomingPayloadSchema.safeParse(JSON.parse(malformed)).success).toBe(false);

    const encrypted = outbound.session.encrypt(utf8Encode(malformed));
    const message: ChatMessage = {
      id: crypto.randomUUID(),
      seq: 1,
      conversationId: DM,
      senderUserId: ALICE_USER,
      senderDeviceId: ALICE_DEVICE,
      kind: 'control',
      replyToMessageId: null,
      threadRootId: null,
      createdAt: new Date().toISOString(),
      editedAt: null,
      attachmentIds: [],
      envelope: {
        header: serializeHeader(encrypted.header),
        ciphertext: bytesToBase64Url(encrypted.ciphertext),
        groupPayload: null,
        epoch: null,
        prekeyMessage: serializeInitialMessage(outbound.initialMessage),
      },
    };

    const event = await bob.e2ee.decryptMessage({ message, conversation: dmConversation });
    expect(event.type).toBe('undecryptable');
  });

  it('call_key: Owner-Spoof, Nicht-UUID, zu langes expiresAt, kind≠control → undecryptable', async () => {
    const now = Date.now();
    const validKey = bytesToBase64Url(randomBytes(32));

    const { bob, messages } = await buildInboundMessages(new FakeServer(), [
      // Owner ist nicht der Sender (ALICE_USER).
      {
        type: 'call_key',
        key: validKey,
        epoch: 0,
        ownerUserId: BOB_USER,
        expiresAt: now + 60_000,
        rotation: 0,
      },
      // ownerUserId keine UUID.
      {
        type: 'call_key',
        key: validKey,
        epoch: 0,
        ownerUserId: 'not-a-uuid',
        expiresAt: now + 60_000,
        rotation: 0,
      },
      // expiresAt über dem 24h-Limit.
      {
        type: 'call_key',
        key: validKey,
        epoch: 0,
        ownerUserId: ALICE_USER,
        expiresAt: now + 25 * 60 * 60 * 1000,
        rotation: 0,
      },
    ]);

    for (const message of messages) {
      const event = await bob.e2ee.decryptMessage({ message, conversation: dmConversation });
      expect(event.type).toBe('undecryptable');
    }

    // Gültiger call_key-Inner, aber äußere Nachricht ist `text` → fail closed.
    const { bob: textBob, messages: textMessages } = await buildInboundMessages(
      new FakeServer(),
      [
        {
          type: 'call_key',
          key: validKey,
          epoch: 0,
          ownerUserId: ALICE_USER,
          expiresAt: now + 60_000,
          rotation: 0,
        },
      ],
      { kind: 'text' },
    );
    expect(
      (
        await textBob.e2ee.decryptMessage({
          message: textMessages[0]!,
          conversation: dmConversation,
        })
      ).type,
    ).toBe('undecryptable');
  });

  it('call_key: TTL-Cap, commit-Validierung und Entry-Limit pro Epoche', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    await alice.e2ee.bootstrap();
    const devices = [device(ALICE_USER, ALICE_DEVICE, 'alice', true)];
    const validKey = bytesToBase64Url(randomBytes(32));
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;

    // commitCallKey validiert Key/Owner/TTL.
    expect(() =>
      alice.e2ee.commitCallKey(DM, {
        key: 'AAAA',
        epoch: 0,
        ownerUserId: ALICE_USER,
        expiresAt: now + 1_000,
        rotation: 0,
      }),
    ).toThrow();
    expect(() =>
      alice.e2ee.commitCallKey(DM, {
        key: validKey,
        epoch: 0,
        ownerUserId: 'not-a-uuid',
        expiresAt: now + 1_000,
        rotation: 0,
      }),
    ).toThrow();
    expect(() =>
      alice.e2ee.commitCallKey(DM, {
        key: validKey,
        epoch: 0,
        ownerUserId: ALICE_USER,
        expiresAt: now + DAY + 60_000,
        rotation: 0,
      }),
    ).toThrow();
    // Rotation muss eine ganze Zahl ≥ 0 sein.
    expect(() =>
      alice.e2ee.commitCallKey(DM, {
        key: validKey,
        epoch: 0,
        ownerUserId: ALICE_USER,
        expiresAt: now + 1_000,
        rotation: -1,
      }),
    ).toThrow();

    // Ausgehende TTL wird auf [1 min, 24 h] geklemmt.
    const longTtl = await alice.e2ee.encryptCallKey({
      conversation: dmConversation,
      devices,
      ownerUserId: ALICE_USER,
      ttlMs: 48 * 60 * 60 * 1000,
    });
    expect(longTtl.callKey.expiresAt).toBeLessThanOrEqual(now + DAY + 1_000);
    const shortTtl = await alice.e2ee.encryptCallKey({
      conversation: dmConversation,
      devices,
      ownerUserId: ALICE_USER,
      ttlMs: 1,
    });
    expect(shortTtl.callKey.expiresAt).toBeGreaterThanOrEqual(now + 60_000 - 1_000);

    // Entry-Limit: 33 Owner → ältester (frühestes expiresAt) wird verworfen.
    const owners = Array.from(
      { length: 33 },
      (_, index) => `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, '0')}`,
    );
    for (let index = 0; index < owners.length; index += 1) {
      alice.e2ee.commitCallKey(DM, {
        key: bytesToBase64Url(randomBytes(32)),
        epoch: dmConversation.keyEpoch,
        ownerUserId: owners[index]!,
        expiresAt: now + 10 * 60_000 + index * 1_000,
        rotation: 0,
      });
    }
    // owners[0] (frühestes expiresAt) verworfen → niedrigster verbleibender = owners[1].
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.ownerUserId).toBe(owners[1]);
  });

  // ── Owner-Re-Broadcast ─────────────────────────────────────────────────

  function existingCallKey(ownerUserId = ALICE_USER, rotation = 0): CallKey {
    return {
      key: bytesToBase64Url(randomBytes(32)),
      epoch: dmConversation.keyEpoch,
      ownerUserId,
      expiresAt: Date.now() + 6 * 60 * 60 * 1000,
      rotation,
    };
  }

  it('call_key: broadcastCallKey sendet denselben Key erneut und ändert den Store nicht', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();
    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];

    const callKey = existingCallKey();
    alice.e2ee.commitCallKey(DM, callKey);
    const before = alice.e2ee.getCallKey(DM, callKey.epoch);
    expect(before?.key).toBe(callKey.key);

    const result = await alice.e2ee.broadcastCallKey({
      conversation: dmConversation,
      devices,
      callKey,
      ownerUserId: ALICE_USER,
    });

    expect(result.requests).toHaveLength(1);
    expect(result.requests[0]!.kind).toBe('control');
    expect(JSON.stringify(result.requests)).not.toContain(callKey.key);

    // Kein Store-Change / kein neuer Key: derselbe Key bleibt gespeichert.
    expect(alice.e2ee.getCallKey(DM, callKey.epoch)).toEqual(before);
    expect(alice.e2ee.getCallKey(DM, callKey.epoch)?.key).toBe(callKey.key);
    expect(alice.e2ee.getCallKey(DM, callKey.epoch)?.ownerUserId).toBe(ALICE_USER);
  });

  it('call_key: broadcastCallKey validiert Owner/Epoche/Ablauf/Key', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    await alice.e2ee.bootstrap();
    const devices = [device(ALICE_USER, ALICE_DEVICE, 'alice', true)];
    const callKey = existingCallKey();

    await expect(
      alice.e2ee.broadcastCallKey({
        conversation: dmConversation,
        devices,
        callKey,
        ownerUserId: BOB_USER, // fremd
      }),
    ).rejects.toThrow();

    await expect(
      alice.e2ee.broadcastCallKey({
        conversation: { ...dmConversation, keyEpoch: dmConversation.keyEpoch + 1 },
        devices,
        callKey,
        ownerUserId: ALICE_USER,
      }),
    ).rejects.toThrow();

    await expect(
      alice.e2ee.broadcastCallKey({
        conversation: dmConversation,
        devices,
        callKey: { ...callKey, expiresAt: Date.now() - 1_000 },
        ownerUserId: ALICE_USER,
      }),
    ).rejects.toThrow();

    await expect(
      alice.e2ee.broadcastCallKey({
        conversation: dmConversation,
        devices,
        callKey: { ...callKey, key: 'AAAA' },
        ownerUserId: ALICE_USER,
      }),
    ).rejects.toThrow();

    await expect(
      alice.e2ee.broadcastCallKey({
        conversation: dmConversation,
        devices,
        callKey: { ...callKey, ownerUserId: 'not-a-uuid' },
        ownerUserId: 'not-a-uuid',
      }),
    ).rejects.toThrow();

    await expect(
      alice.e2ee.broadcastCallKey({
        conversation: dmConversation,
        devices,
        callKey: { ...callKey, rotation: -1 },
        ownerUserId: ALICE_USER,
      }),
    ).rejects.toThrow();
  });

  it('call_key: Empfänger adoptiert den re-broadcasteten Key', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();
    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];

    const callKey = existingCallKey();
    const result = await alice.e2ee.broadcastCallKey({
      conversation: dmConversation,
      devices,
      callKey,
      ownerUserId: ALICE_USER,
    });
    for (const request of result.requests) await alice.api.sendMessage(DM, request);

    const inbox = await bob.api.listMessages({ conversationId: DM });
    const controlMessage = bobMessagesOf(inbox.messages).find((m) => m.kind === 'control')!;
    const event = await bob.e2ee.decryptMessage({
      message: controlMessage,
      conversation: dmConversation,
    });
    expect(event.type).toBe('call_key');
    if (event.type !== 'call_key') throw new Error('erwartet call_key');
    expect(event.key).toBe(callKey.key);
    expect(event.ownerUserId).toBe(callKey.ownerUserId);
    expect(event.epoch).toBe(callKey.epoch);

    expect(event.rotation).toBe(callKey.rotation);
    expect(bob.e2ee.getCallKey(DM, callKey.epoch)).toEqual({
      key: callKey.key,
      ownerUserId: callKey.ownerUserId,
      expiresAt: callKey.expiresAt,
      rotation: callKey.rotation,
    });
  });

  it('call_key: höchste Rotation gewinnt (Tie → niedrigster Owner)', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    await alice.e2ee.bootstrap();
    const devices = [device(ALICE_USER, ALICE_DEVICE, 'alice', true)];

    const ownerHigh = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const ownerLow = '00000000-0000-4000-8000-000000000001';

    const rotated = await alice.e2ee.encryptCallKey({
      conversation: dmConversation,
      devices,
      ownerUserId: ownerLow,
      rotation: 2,
    });
    const stale = await alice.e2ee.encryptCallKey({
      conversation: dmConversation,
      devices,
      ownerUserId: ownerHigh,
      rotation: 1,
    });
    alice.e2ee.commitCallKey(DM, rotated.callKey);
    alice.e2ee.commitCallKey(DM, stale.callKey);

    // Höhere Rotation ('rotated', niedriger Owner) gewinnt trotz gleicher Epoche.
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.rotation).toBe(2);
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.key).toBe(rotated.callKey.key);

    // Tie bei gleicher Rotation → niedrigster ownerUserId.
    const tieHigh = await alice.e2ee.encryptCallKey({
      conversation: dmConversation,
      devices,
      ownerUserId: ownerHigh,
      rotation: 3,
    });
    const tieLow = await alice.e2ee.encryptCallKey({
      conversation: dmConversation,
      devices,
      ownerUserId: ownerLow,
      rotation: 3,
    });
    alice.e2ee.commitCallKey(DM, tieHigh.callKey);
    alice.e2ee.commitCallKey(DM, tieLow.callKey);
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.rotation).toBe(3);
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.ownerUserId).toBe(ownerLow);
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.key).toBe(tieLow.callKey.key);
  });

  it('call_key: broadcastCallKey behält die Rotation bei', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    const bob = await makeParty(server, BOB_USER, BOB_DEVICE, 'bob');
    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();
    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];

    // Rotation 1 ist für den Empfänger plausibel (knownMax 0 → +1).
    const callKey = existingCallKey(ALICE_USER, 1);
    const result = await alice.e2ee.broadcastCallKey({
      conversation: dmConversation,
      devices,
      callKey,
      ownerUserId: ALICE_USER,
    });
    for (const request of result.requests) await alice.api.sendMessage(DM, request);

    const inbox = await bob.api.listMessages({ conversationId: DM });
    const controlMessage = bobMessagesOf(inbox.messages).find((m) => m.kind === 'control')!;
    const event = await bob.e2ee.decryptMessage({
      message: controlMessage,
      conversation: dmConversation,
    });
    expect(event.type).toBe('call_key');
    if (event.type !== 'call_key') throw new Error('erwartet call_key');
    expect(event.rotation).toBe(1);
    expect(bob.e2ee.getCallKey(DM, callKey.epoch)?.rotation).toBe(1);
  });

  it('call_key: clearCallKeys entfernt auch gecachte call_key-Nachrichten', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    await alice.e2ee.bootstrap();

    const bobBackend = new MemoryStore();
    const bobMaster = randomBytes(32);
    const bob1 = await persistentClient(server, BOB_USER, BOB_DEVICE, 'bob', bobBackend, bobMaster);
    await bob1.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const callKey = existingCallKey();
    const result = await alice.e2ee.broadcastCallKey({
      conversation: dmConversation,
      devices,
      callKey,
      ownerUserId: ALICE_USER,
    });
    for (const request of result.requests) await alice.api.sendMessage(DM, request);

    const inbox = await bob1.api.listMessages({ conversationId: DM });
    const controlMessage = bobMessagesOf(inbox.messages).find((m) => m.kind === 'control')!;
    expect(
      (await bob1.e2ee.decryptMessage({ message: controlMessage, conversation: dmConversation }))
        .type,
    ).toBe('call_key');
    expect(bob1.e2ee.getCallKey(DM, 0)?.key).toBe(callKey.key);

    await bob1.e2ee.clearCallKeys(DM);
    expect(bob1.e2ee.getCallKey(DM, 0)).toBeNull();

    // Reload: Cache-Eintrag wurde gelöscht → kein Rematerialisieren aus dem Cache.
    const bob2 = await persistentClient(server, BOB_USER, BOB_DEVICE, 'bob', bobBackend, bobMaster);
    const afterReload = await bob2.e2ee.decryptMessage({
      message: controlMessage,
      conversation: dmConversation,
    });
    expect(afterReload.type).toBe('undecryptable');
    expect(bob2.e2ee.getCallKey(DM, 0)).toBeNull();
  });

  // ── Rotationshärtung ──────────────────────────────────────────────────

  function keyWith(rotation: number, expiresAt: number, ownerUserId = ALICE_USER): CallKey {
    return {
      key: bytesToBase64Url(randomBytes(32)),
      epoch: dmConversation.keyEpoch,
      ownerUserId,
      expiresAt,
      rotation,
    };
  }

  it('call_key: höhere Rotation wird nicht von 0/später überschrieben', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    await alice.e2ee.bootstrap();
    const now = Date.now();

    const highRotation = keyWith(5, now + 60_000);
    const lowRotationLater = keyWith(0, now + 10 * 60_000);
    alice.e2ee.commitCallKey(DM, highRotation);
    alice.e2ee.commitCallKey(DM, lowRotationLater);

    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.rotation).toBe(5);
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.key).toBe(highRotation.key);

    // Gleiche Rotation: späteres expiresAt ersetzt.
    const sameRotationLater = keyWith(5, now + 5 * 60_000);
    alice.e2ee.commitCallKey(DM, sameRotationLater);
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.key).toBe(sameRotationLater.key);

    // Gleiche Rotation: früheres expiresAt bleibt verworfen.
    const sameRotationEarlier = keyWith(5, now + 30_000);
    alice.e2ee.commitCallKey(DM, sameRotationEarlier);
    expect(alice.e2ee.getCallKey(DM, dmConversation.keyEpoch)?.key).toBe(sameRotationLater.key);
  });

  it('call_key: eingehend wird jede Rotation bis zum Cap akzeptiert', async () => {
    const now = Date.now();

    // knownMax 0 → Rotation 5 (Owner-Broadcast) wird adoptiert; danach 6, 7.
    const validKey = bytesToBase64Url(randomBytes(32));
    const remoteKey = (rotation: number) => ({
      type: 'call_key',
      key: validKey,
      epoch: 0,
      ownerUserId: ALICE_USER,
      expiresAt: now + 60_000,
      rotation,
    });
    const { bob, messages } = await buildInboundMessages(new FakeServer(), [
      remoteKey(5),
      remoteKey(6),
      remoteKey(7),
    ]);
    const types: string[] = [];
    const rotations: number[] = [];
    for (const message of messages) {
      const event = await bob.e2ee.decryptMessage({ message, conversation: dmConversation });
      types.push(event.type);
      if (event.type === 'call_key') rotations.push(event.rotation);
    }
    expect(types).toEqual(['call_key', 'call_key', 'call_key']);
    expect(rotations).toEqual([5, 6, 7]);
    expect(bob.e2ee.getCallKey(DM, 0)?.rotation).toBe(7);

    // Neues Gerät ohne Historie (leerer Store) adoptiert Rotation 5.
    const fresh = await buildInboundMessages(new FakeServer(), [remoteKey(5)]);
    const freshEvent = await fresh.bob.e2ee.decryptMessage({
      message: fresh.messages[0]!,
      conversation: dmConversation,
    });
    expect(freshEvent.type).toBe('call_key');
    expect(fresh.bob.e2ee.getCallKey(DM, 0)?.rotation).toBe(5);

    // Cap gilt weiterhin: 1_000_001 eingehend → undecryptable (fail closed).
    const overCap = await buildInboundMessages(new FakeServer(), [remoteKey(1_000_001)]);
    const overCapEvent = await overCap.bob.e2ee.decryptMessage({
      message: overCap.messages[0]!,
      conversation: dmConversation,
    });
    expect(overCapEvent.type).toBe('undecryptable');
    expect(overCap.bob.e2ee.getCallKey(DM, 0)).toBeNull();
  });

  it('call_key: Rotation am Cap liefert einen klaren Fehler', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    await alice.e2ee.bootstrap();
    const devices = [device(ALICE_USER, ALICE_DEVICE, 'alice', true)];
    const now = Date.now();

    // Cap selbst ist erlaubt …
    expect(() => alice.e2ee.commitCallKey(DM, keyWith(1_000_000, now + 60_000))).not.toThrow();
    // … ein weiterer Schritt darüber hinaus nicht (kein stiller No-op).
    expect(() => alice.e2ee.commitCallKey(DM, keyWith(1_000_001, now + 60_000))).toThrow(/1000000/);
    await expect(
      alice.e2ee.encryptCallKey({
        conversation: dmConversation,
        devices,
        ownerUserId: ALICE_USER,
        rotation: 1_000_001,
      }),
    ).rejects.toThrow(/1000000/);
    await expect(
      alice.e2ee.encryptCallKey({
        conversation: dmConversation,
        devices,
        ownerUserId: ALICE_USER,
        rotation: 2_000_000_000,
      }),
    ).rejects.toThrow(/1000000/);
  });

  it('call_key: Owner-Eviction verwirft niedrigste Rotation (nicht höchste)', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    await alice.e2ee.bootstrap();
    const now = Date.now();
    const ownerFor = (index: number) =>
      `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, '0')}`;

    // 33 Owner mit aufsteigender Rotation 0..32; Cap-Eviction entfernt Rotation 0.
    for (let rotation = 0; rotation < 33; rotation += 1) {
      alice.e2ee.commitCallKey(DM, {
        key: bytesToBase64Url(randomBytes(32)),
        epoch: dmConversation.keyEpoch,
        ownerUserId: ownerFor(rotation),
        expiresAt: now + 10 * 60_000 + rotation * 1_000,
        rotation,
      });
    }

    const chosen = alice.e2ee.getCallKey(DM, dmConversation.keyEpoch);
    expect(chosen?.rotation).toBe(32);
    expect(chosen?.ownerUserId).toBe(ownerFor(32));
  });

  // ── Key-Backup (Geräte-Umzug) ─────────────────────────────────────────

  const BACKUP_PASS = 'eine-sehr-lange-backup-passphrase';

  it('backup: Export enthält nur plaintext/, session/ und senderkey/', async () => {
    const server = new FakeServer();
    const aliceBackend = new MemoryStore();
    const aliceMaster = randomBytes(32);
    const alice = await persistentClient(
      server,
      ALICE_USER,
      ALICE_DEVICE,
      'alice',
      aliceBackend,
      aliceMaster,
    );
    await alice.e2ee.bootstrap();

    const bob = await persistentClient(
      server,
      BOB_USER,
      BOB_DEVICE,
      'bob',
      new MemoryStore(),
      randomBytes(32),
    );
    await bob.e2ee.bootstrap();

    // Verlauf: Bob → Alice (erzeugt Plaintext-Cache + Session auf Alice).
    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const encrypted = await bob.e2ee.encryptForConversation({
      conversation: dmConversation,
      devices,
      payload: { type: 'text', body: 'Backup-Verlauf' },
    });
    await bob.api.sendMessage(DM, encrypted.requests[0]!);
    const inbox = await alice.api.listMessages({ conversationId: DM });
    const message = inbox.messages.find((m) => m.senderDeviceId === BOB_DEVICE)!;
    expect((await alice.e2ee.decryptMessage({ message, conversation: dmConversation })).type).toBe(
      'text',
    );

    // Gruppen-Sender-Key im selben Store ablegen.
    const aliceStore = await NexusKeyStore.create({
      backend: aliceBackend,
      masterKey: aliceMaster,
    });
    await aliceStore.writeEntry('senderkey/group-backup/1', { chainKey: 'AA' });

    const backup = await alice.e2ee.exportBackup(BACKUP_PASS);
    const { entries } = await openKeyBackup(backup, BACKUP_PASS);
    const keys = Object.keys(entries);

    expect(keys.some((key) => key.startsWith('plaintext/'))).toBe(true);
    expect(keys.some((key) => key.startsWith('senderkey/'))).toBe(true);
    // Ratchet-Sessions sind gerätegebunden → niemals im Backup.
    expect(keys.some((key) => key.startsWith('session/'))).toBe(false);
    expect(keys.some((key) => key.startsWith('identity/'))).toBe(false);
    expect(keys.some((key) => key.startsWith('prekeys/'))).toBe(false);
    expect(keys.some((key) => key.startsWith('meta/'))).toBe(false);
    for (const key of keys) {
      expect(key.startsWith('plaintext/') || key.startsWith('senderkey/')).toBe(true);
    }
    // Kein Einzel-Timeout: es gilt das Suite-Limit (90 s). Ein eigener, kleinerer
    // Deckel (vorher 15 s) riss auf langsamen Runnern, obwohl die Suite 90 s hat.
  });

  it('backup: Restore füllt frischen Store, Cache + Sender-Key nutzbar, neue Sessions', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    await alice.e2ee.bootstrap();

    const bobBackend = new MemoryStore();
    const bobMaster = randomBytes(32);
    const bob1 = await persistentClient(server, BOB_USER, BOB_DEVICE, 'bob', bobBackend, bobMaster);
    await bob1.e2ee.bootstrap();

    const devices = [
      device(ALICE_USER, ALICE_DEVICE, 'alice', true),
      device(BOB_USER, BOB_DEVICE, 'bob', false),
    ];
    const encrypted = await alice.e2ee.encryptForConversation({
      conversation: dmConversation,
      devices,
      payload: { type: 'text', body: 'Hallo neues Gerät' },
    });
    await alice.api.sendMessage(DM, encrypted.requests[0]!);

    const inbox = await bob1.api.listMessages({ conversationId: DM });
    const message = inbox.messages.find((m) => m.senderDeviceId === ALICE_DEVICE)!;
    const decrypted = await bob1.e2ee.decryptMessage({
      message,
      conversation: dmConversation,
    });
    expect(decrypted.type).toBe('text');

    const bob1Store = await NexusKeyStore.create({
      backend: bobBackend,
      masterKey: bobMaster,
    });
    await bob1Store.writeEntry('senderkey/group-backup/2', { chainKey: 'BB' });

    const backup = await bob1.e2ee.exportBackup(BACKUP_PASS);
    // Sessions sind gerätegebunden und dürfen nicht im Backup landen.
    const { entries } = await openKeyBackup(backup, BACKUP_PASS);
    expect(Object.keys(entries).some((key) => key.startsWith('session/'))).toBe(false);
    const total = Object.keys(entries).length;

    // Gerät B: neue E2EE-Identität, neuer Salt/Master-Key, frischer Store.
    const freshBackend = new MemoryStore();
    const freshMaster = randomBytes(32);
    const bob2 = await persistentClient(
      server,
      BOB_USER,
      BOB_DEVICE,
      'bob',
      freshBackend,
      freshMaster,
    );
    await bob2.e2ee.bootstrap();
    const freshStore = await NexusKeyStore.create({
      backend: freshBackend,
      masterKey: freshMaster,
    });
    expect(await freshStore.listEntryKeys('session/')).toEqual([]);

    const first = await bob2.e2ee.restoreBackup(backup, BACKUP_PASS);
    expect(first).toEqual({ imported: total, skipped: 0 });
    // Kein Session-State importiert.
    expect(await freshStore.listEntryKeys('session/')).toEqual([]);
    expect(await freshStore.listSenderKeyEpochs('group-backup')).toEqual([2]);

    // Cache-Eintrag ist auf dem neuen Gerät lesbar (kein Session-State nötig).
    const restored = await bob2.e2ee.decryptMessage({
      message,
      conversation: dmConversation,
    });
    expect(restored.type).toBe('text');
    if (restored.type === 'text') expect(restored.body).toBe('Hallo neues Gerät');

    // Neues Senden erzeugt eine frische X3DH-Session mit Prekey (kein
    // Wiederverwenden des alten Ratchet-States von Gerät A).
    const outbound = await bob2.e2ee.encryptForConversation({
      conversation: dmConversation,
      devices,
      payload: { type: 'text', body: 'Von Gerät B' },
    });
    const envelope = outbound.requests[0]!.envelopes.find(
      (candidate) => candidate.recipientDeviceId === ALICE_DEVICE,
    )!;
    expect(envelope).toBeDefined();
    expect(envelope.prekeyMessage).not.toBeNull();
    expect(await freshStore.listEntryKeys('session/')).toContain(`session/${ALICE_DEVICE}`);

    // Zweiter Restore: alles bereits vorhanden → skipped.
    const second = await bob2.e2ee.restoreBackup(backup, BACKUP_PASS);
    expect(second).toEqual({ imported: 0, skipped: total });
  });

  it('backup: Whitelist-Verstoß wird fail-closed abgelehnt (nichts importiert)', async () => {
    const server = new FakeServer();
    const backend = new MemoryStore();
    const master = randomBytes(32);
    const bob = await persistentClient(server, BOB_USER, BOB_DEVICE, 'bob', backend, master);

    const backup = await sealKeyBackup({
      entries: {
        'plaintext/m1': { conversationId: DM, senderDeviceId: ALICE_DEVICE },
        'identity/main': { evil: true },
      },
      passphrase: BACKUP_PASS,
      params: { t: 1, m: 8_192, p: 1 },
    });

    await expect(bob.e2ee.restoreBackup(backup, BACKUP_PASS)).rejects.toMatchObject({
      name: 'E2EEError',
      code: 'invalid_message',
    });

    const store = await NexusKeyStore.create({ backend, masterKey: master });
    expect(await store.listEntryKeys()).toEqual([]);
  });

  it('backup: falsche Passphrase und lock() werden abgelehnt', async () => {
    const server = new FakeServer();
    const alice = await makeParty(server, ALICE_USER, ALICE_DEVICE, 'alice');
    await alice.e2ee.bootstrap();

    const backup = await alice.e2ee.exportBackup(BACKUP_PASS);
    await expect(
      alice.e2ee.restoreBackup(backup, 'eine-voellig-andere-passphrase'),
    ).rejects.toMatchObject({ name: 'CryptoError', code: 'authentication_failed' });

    alice.e2ee.lock();
    await expect(alice.e2ee.exportBackup(BACKUP_PASS)).rejects.toMatchObject({
      name: 'E2EEError',
      code: 'not_bootstrapped',
    });
    await expect(alice.e2ee.restoreBackup(backup, BACKUP_PASS)).rejects.toMatchObject({
      name: 'E2EEError',
      code: 'not_bootstrapped',
    });
  });
});
