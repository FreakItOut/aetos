import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  MemoryStore,
  SenderKeyState,
  base64UrlToBytes,
  bytesToBase64Url,
  createIdentity,
  createInboundSession,
  createOutboundSession,
  decodeFileKey,
  decryptFileBytes,
  deserializeHeader,
  deserializeInitialMessage,
  deviceKeyUploadToApi,
  encodeFileKey,
  encryptFileBytes,
  generateOneTimePrekeys,
  generateSignedPrekey,
  prekeyBundleFromApi,
  randomBytes,
  senderKeyMessageFromJson,
  senderKeyMessageToJson,
  serializeHeader,
  serializeInitialMessage,
  sha256Hash,
  utf8Decode,
  utf8Encode,
  type IdentityKeyPair,
  type OneTimePrekeyPair,
  type PrekeyBundlePublic,
  type SenderKeyMessage,
  type SignedPrekeyPair,
} from '@nexus/crypto';
import { ApiClient, NexusE2EE } from '@nexus/sdk';
import {
  createHarness,
  integrationEnabled,
  type IntegrationHarness,
  type RegisteredUser,
} from './harness';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * End-to-End-Test der Phase-3-Pipeline gegen echte Postgres/Redis und einen
 * In-Process-S3. Alle Nachrichten werden **echt** mit @nexus/crypto
 * verschlüsselt; der Server sieht ausschließlich Envelopes.
 */
describe.runIf(integrationEnabled)('Chat: Konversationen, Nachrichten, Anhänge', () => {
  let h: IntegrationHarness;

  beforeAll(async () => {
    h = await createHarness();
  });

  beforeEach(async () => {
    await h.reset();
  });

  afterAll(async () => {
    await h?.close();
  });

  /** fetch-Body braucht einen echten ArrayBuffer (DOM-Typen, kein SharedArrayBuffer). */
  function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    return copy.buffer as ArrayBuffer;
  }

  // ── Krypto-Helfer (Client-Rolle im Test) ───────────────────────────────

  interface DeviceKeys {
    identity: IdentityKeyPair;
    signedPrekey: SignedPrekeyPair;
    oneTimePrekeys: OneTimePrekeyPair[];
  }

  async function setupKeys(user: RegisteredUser, registrationId: number): Promise<DeviceKeys> {
    const identity = createIdentity();
    const signedPrekey = generateSignedPrekey(identity, 1);
    const oneTimePrekeys = generateOneTimePrekeys(1, 10);
    const response = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/keys/device',
      headers: h.bearer(user.accessToken),
      payload: deviceKeyUploadToApi({ identity, signedPrekey, oneTimePrekeys, registrationId }),
    });
    expect(response.statusCode, response.body).toBe(200);
    return { identity, signedPrekey, oneTimePrekeys };
  }

  async function claimBundle(
    claimer: RegisteredUser,
    targetUserId: string,
    targetDeviceId: string,
  ): Promise<PrekeyBundlePublic> {
    const response = await h.post('/api/v1/keys/claim', claimer.accessToken, {
      userId: targetUserId,
      deviceIds: [targetDeviceId],
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const bundles = response.body.bundles as Array<Record<string, unknown>>;
    expect(bundles).toHaveLength(1);
    return prekeyBundleFromApi(bundles[0] as never);
  }

  function senderKeyStateFromPayload(
    distribution: {
      chainKey: string;
      signingPublicKey: string;
    },
    groupId: string,
    epoch: number,
  ): SenderKeyState {
    return SenderKeyState.fromDistribution({
      groupId,
      epoch,
      chainKey: base64UrlToBytes(distribution.chainKey),
      signingPublicKey: base64UrlToBytes(distribution.signingPublicKey),
    });
  }

  function encodeSenderKeyMessage(message: SenderKeyMessage): string {
    return bytesToBase64Url(utf8Encode(JSON.stringify(senderKeyMessageToJson(message))));
  }

  function decodeSenderKeyMessage(payload: string): SenderKeyMessage {
    return senderKeyMessageFromJson(JSON.parse(utf8Decode(base64UrlToBytes(payload))));
  }

  async function createDm(alice: RegisteredUser, bob: RegisteredUser): Promise<string> {
    const created = await h.post('/api/v1/conversations', alice.accessToken, {
      kind: 'dm',
      memberHandles: [bob.handle],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body.id as string;
  }

  async function devicesOf(conversationId: string, user: RegisteredUser) {
    const response = await h.get(
      `/api/v1/conversations/${conversationId}/devices`,
      user.accessToken,
    );
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return response.body.devices as Array<Record<string, any>>;
  }

  // ── Tests ──────────────────────────────────────────────────────────────

  it('stellt eine DM zu und der Empfänger entschlüsselt sie (echtes Double Ratchet)', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const aliceKeys = await setupKeys(alice, 11);
    const bobKeys = await setupKeys(bob, 22);

    const conversationId = await createDm(alice, bob);
    const devices = await devicesOf(conversationId, alice);
    expect(devices).toHaveLength(2);
    const bobDevice = devices.find((device) => device.userId === bob.id)!;
    expect(bobDevice.hasKeys).toBe(true);

    const bundle = await claimBundle(alice, bob.id, bobDevice.deviceId);
    const outbound = createOutboundSession({ identity: aliceKeys.identity, bundle });
    const clientId = crypto.randomUUID();
    const plaintext = 'Hallo Bob — das sieht der Server nie!';
    const payload = JSON.stringify({ type: 'text', body: plaintext, clientId, sentAt: Date.now() });
    const encrypted = outbound.session.encrypt(utf8Encode(payload));

    // Beim ersten Envelope reist die X3DH-Initial-Message als opaker Blob mit
    // (wie bei Signal), damit der Empfänger eine neue Session aufbauen kann.
    const sent = await h.post(
      `/api/v1/conversations/${conversationId}/messages`,
      alice.accessToken,
      {
        clientId,
        kind: 'text',
        envelopes: [
          {
            recipientDeviceId: bobDevice.deviceId,
            header: serializeHeader(encrypted.header),
            ciphertext: bytesToBase64Url(encrypted.ciphertext),
            prekeyMessage: serializeInitialMessage(outbound.initialMessage),
          },
        ],
      },
    );
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(JSON.stringify(sent.body)).not.toContain(plaintext);

    const listed = await h.get(`/api/v1/conversations/${conversationId}/messages`, bob.accessToken);
    expect(listed.status).toBe(200);
    const message = listed.body.messages[0];
    expect(message.envelope.ciphertext).toBeTruthy();
    expect(message.envelope.groupPayload).toBeNull();
    expect(message.envelope.prekeyMessage).toBeTruthy();

    // Bob baut die Gegenseite ausschließlich aus dem Envelope-Blob auf.
    const initialMessage = deserializeInitialMessage(message.envelope.prekeyMessage);
    const inbound = createInboundSession({
      identity: bobKeys.identity,
      signedPrekey: bobKeys.signedPrekey,
      oneTimePrekey: bobKeys.oneTimePrekeys.find(
        (prekey) => prekey.id === initialMessage.oneTimePrekeyId,
      )!,
      initialMessage,
    });

    const decrypted = inbound.session.decrypt(
      deserializeHeader(message.envelope.header),
      base64UrlToBytes(message.envelope.ciphertext),
    );
    expect(JSON.parse(utf8Decode(decrypted)).body).toBe(plaintext);

    // Bob antwortet (Ratchet in die Gegenrichtung) — Alice liest es per Sync.
    const reply = inbound.session.encrypt(
      utf8Encode(JSON.stringify({ type: 'text', body: 'Antwort!', clientId: crypto.randomUUID() })),
    );
    const aliceDevice = (await devicesOf(conversationId, alice)).find(
      (device) => device.userId === alice.id,
    )!;
    const replySent = await h.post(
      `/api/v1/conversations/${conversationId}/messages`,
      bob.accessToken,
      {
        clientId: crypto.randomUUID(),
        kind: 'text',
        envelopes: [
          {
            recipientDeviceId: aliceDevice.deviceId,
            header: serializeHeader(reply.header),
            ciphertext: bytesToBase64Url(reply.ciphertext),
          },
        ],
      },
    );
    expect(replySent.status, JSON.stringify(replySent.body)).toBe(201);

    const aliceInbox = await h.get(
      `/api/v1/conversations/${conversationId}/messages`,
      alice.accessToken,
    );
    // Alice sieht nur ihr eigenes Envelope (das zweite), nicht Bobs Sicht.
    const lastForAlice = aliceInbox.body.messages.at(-1);
    const decodedForAlice = outbound.session.decrypt(
      deserializeHeader(lastForAlice.envelope.header),
      base64UrlToBytes(lastForAlice.envelope.ciphertext),
    );
    expect(JSON.parse(utf8Decode(decodedForAlice)).body).toBe('Antwort!');

    // Ungelesen-Zähler und Lesestand
    const summary = await h.get(`/api/v1/conversations/${conversationId}`, bob.accessToken);
    expect(summary.body.unreadCount).toBe(1);
    const read = await h.post(`/api/v1/conversations/${conversationId}/read`, bob.accessToken, {
      messageSeq: lastForAlice.seq,
    });
    expect(read.status).toBe(200);
    const afterRead = await h.get(`/api/v1/conversations/${conversationId}`, bob.accessToken);
    expect(afterRead.body.unreadCount).toBe(0);
  });

  it('liefert neue Nachrichten live per WebSocket-Push aus', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const aliceKeys = await setupKeys(alice, 1);
    await setupKeys(bob, 2);
    const conversationId = await createDm(alice, bob);

    const bobDevice = (await devicesOf(conversationId, alice)).find(
      (device) => device.userId === bob.id,
    )!;
    const bundle = await claimBundle(alice, bob.id, bobDevice.deviceId);

    const port = await h.ensureListening();
    const bobSocket = await h.openSocket(
      `ws://127.0.0.1:${port}/ws?ticket=${await h.wsTicket(bob.accessToken)}`,
    );
    await bobSocket.next((message) => message.type === 'hello', 8_000, 'hello (Bob)');
    bobSocket.send({ type: 'conversations.subscribe', conversationIds: [conversationId] });
    const bobAck = await bobSocket.next(
      (message) => message.type === 'conversations.subscribed',
      8_000,
      'conversations.subscribed (Bob)',
    );
    expect(bobAck.conversationIds).toEqual([conversationId]);

    const outbound = createOutboundSession({ identity: aliceKeys.identity, bundle });
    const clientId = crypto.randomUUID();
    const encrypted = outbound.session.encrypt(
      utf8Encode(JSON.stringify({ type: 'text', body: 'Push-Nachricht', clientId })),
    );
    const sent = await h.post(
      `/api/v1/conversations/${conversationId}/messages`,
      alice.accessToken,
      {
        clientId,
        kind: 'text',
        envelopes: [
          {
            recipientDeviceId: bobDevice.deviceId,
            header: serializeHeader(encrypted.header),
            ciphertext: bytesToBase64Url(encrypted.ciphertext),
          },
        ],
      },
    );
    expect(sent.status).toBe(201);

    const pushed = await bobSocket.next(
      (message) => message.type === 'msg.new' && message.conversationId === conversationId,
      8_000,
      'msg.new (Push an Bob)',
    );
    expect(pushed.message.envelope.ciphertext).toBeTruthy();

    // Typing-Indikator kommt bei Alice an (Subscription-basierter Pfad).
    const aliceSocket = await h.openSocket(
      `ws://127.0.0.1:${port}/ws?ticket=${await h.wsTicket(alice.accessToken)}`,
    );
    await aliceSocket.next((message) => message.type === 'hello', 8_000, 'hello (Alice)');
    aliceSocket.send({ type: 'conversations.subscribe', conversationIds: [conversationId] });
    await aliceSocket.next(
      (message) => message.type === 'conversations.subscribed',
      8_000,
      'conversations.subscribed (Alice)',
    );
    bobSocket.send({ type: 'typing', conversationId, state: 'start' });
    const typing = await aliceSocket.next(
      (message) => message.type === 'typing',
      8_000,
      'typing (an Alice)',
    );
    expect(typing.userId).toBe(bob.id);
    expect(typing.state).toBe('start');

    aliceSocket.close();
    bobSocket.close();
  });

  it('verteilt Sender Keys und entschlüsselt Gruppen-Nachrichten', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const carol = await h.register('carol');
    const aliceKeys = await setupKeys(alice, 1);
    const bobKeys = await setupKeys(bob, 2);
    const carolKeys = await setupKeys(carol, 3);

    const created = await h.post('/api/v1/conversations', alice.accessToken, {
      kind: 'group',
      title: 'Team Nexus',
      memberHandles: ['bob', 'carol'],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const groupId = created.body.id as string;
    expect(created.body.e2eeMode).toBe('sender_key');
    expect(created.body.keyEpoch).toBe(0);
    expect(created.body.members).toHaveLength(3);

    const devices = await devicesOf(groupId, alice);
    const bobDevice = devices.find((device) => device.userId === bob.id)!;
    const carolDevice = devices.find((device) => device.userId === carol.id)!;

    // Alice erzeugt ihren Sender Key (Epoche 0) und verteilt ihn 1:1.
    const senderKey = SenderKeyState.create({ groupId, epoch: 0 });
    const distribution = senderKey.toDistribution();
    const distributionPayload = JSON.stringify({
      type: 'key_distribution',
      groupId,
      epoch: 0,
      distribution: {
        chainKey: bytesToBase64Url(distribution.chainKey),
        signingPublicKey: bytesToBase64Url(distribution.signingPublicKey),
      },
      clientId: crypto.randomUUID(),
      sentAt: Date.now(),
    });

    const bobBundle = await claimBundle(alice, bob.id, bobDevice.deviceId);
    const carolBundle = await claimBundle(alice, carol.id, carolDevice.deviceId);
    const toBob = createOutboundSession({ identity: aliceKeys.identity, bundle: bobBundle });
    const toCarol = createOutboundSession({ identity: aliceKeys.identity, bundle: carolBundle });
    const distBob = toBob.session.encrypt(utf8Encode(distributionPayload));
    const distCarol = toCarol.session.encrypt(utf8Encode(distributionPayload));

    const distMessage = await h.post(
      `/api/v1/conversations/${groupId}/messages`,
      alice.accessToken,
      {
        clientId: crypto.randomUUID(),
        kind: 'control',
        envelopes: [
          {
            recipientDeviceId: bobDevice.deviceId,
            header: serializeHeader(distBob.header),
            ciphertext: bytesToBase64Url(distBob.ciphertext),
          },
          {
            recipientDeviceId: carolDevice.deviceId,
            header: serializeHeader(distCarol.header),
            ciphertext: bytesToBase64Url(distCarol.ciphertext),
          },
        ],
      },
    );
    expect(distMessage.status, JSON.stringify(distMessage.body)).toBe(201);

    // Bob verarbeitet die Distribution.
    const bobInbound = createInboundSession({
      identity: bobKeys.identity,
      signedPrekey: bobKeys.signedPrekey,
      oneTimePrekey: bobKeys.oneTimePrekeys.find(
        (prekey) => prekey.id === toBob.initialMessage.oneTimePrekeyId,
      )!,
      initialMessage: toBob.initialMessage,
    });
    const bobInbox = await h.get(`/api/v1/conversations/${groupId}/messages`, bob.accessToken);
    const bobDistributionMessage = bobInbox.body.messages[0];
    const decryptedDistribution = JSON.parse(
      utf8Decode(
        bobInbound.session.decrypt(
          deserializeHeader(bobDistributionMessage.envelope.header),
          base64UrlToBytes(bobDistributionMessage.envelope.ciphertext),
        ),
      ),
    );
    expect(decryptedDistribution.type).toBe('key_distribution');
    const bobSenderKey = senderKeyStateFromPayload(decryptedDistribution.distribution, groupId, 0);

    // Alice sendet eine Gruppen-Nachricht (ein Ciphertext für alle).
    const groupClientId = crypto.randomUUID();
    const groupMessage = senderKey.encrypt(
      utf8Encode(JSON.stringify({ type: 'text', body: 'Hallo Team!', clientId: groupClientId })),
    );
    const groupSent = await h.post(`/api/v1/conversations/${groupId}/messages`, alice.accessToken, {
      clientId: groupClientId,
      kind: 'text',
      groupEnvelope: { epoch: 0, payload: encodeSenderKeyMessage(groupMessage) },
    });
    expect(groupSent.status, JSON.stringify(groupSent.body)).toBe(201);

    // Bob holt die Gruppen-Nachricht und entschlüsselt sie mit seinem Sender-Key-State.
    const bobAfterGroup = await h.get(`/api/v1/conversations/${groupId}/messages`, bob.accessToken);
    const groupEntry = bobAfterGroup.body.messages.find(
      (message: Record<string, any>) => message.kind === 'text',
    );
    expect(groupEntry.envelope.groupPayload).toBeTruthy();
    expect(groupEntry.envelope.ciphertext).toBeNull();
    const decryptedGroup = JSON.parse(
      utf8Decode(bobSenderKey.decrypt(decodeSenderKeyMessage(groupEntry.envelope.groupPayload))),
    );
    expect(decryptedGroup.body).toBe('Hallo Team!');

    // Carol kann denselben Payload ebenfalls lesen (gleiche Distribution).
    const carolInbound = createInboundSession({
      identity: carolKeys.identity,
      signedPrekey: carolKeys.signedPrekey,
      oneTimePrekey: carolKeys.oneTimePrekeys.find(
        (prekey) => prekey.id === toCarol.initialMessage.oneTimePrekeyId,
      )!,
      initialMessage: toCarol.initialMessage,
    });
    const carolInbox = await h.get(`/api/v1/conversations/${groupId}/messages`, carol.accessToken);
    const carolDistributionMessage = carolInbox.body.messages[0];
    const carolDistribution = JSON.parse(
      utf8Decode(
        carolInbound.session.decrypt(
          deserializeHeader(carolDistributionMessage.envelope.header),
          base64UrlToBytes(carolDistributionMessage.envelope.ciphertext),
        ),
      ),
    );
    const carolSenderKey = senderKeyStateFromPayload(carolDistribution.distribution, groupId, 0);
    const carolGroupEntry = carolInbox.body.messages.find(
      (message: Record<string, any>) => message.kind === 'text',
    );
    expect(
      JSON.parse(
        utf8Decode(
          carolSenderKey.decrypt(decodeSenderKeyMessage(carolGroupEntry.envelope.groupPayload)),
        ),
      ).body,
    ).toBe('Hallo Team!');
  });

  it('lädt verschlüsselte Dateien hoch, verknüpft sie und stellt sie autorisiert bereit', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const carol = await h.register('carol');
    const aliceKeys = await setupKeys(alice, 1);
    await setupKeys(bob, 2);
    await setupKeys(carol, 3);

    const conversationId = await createDm(alice, bob);
    const bobDevice = (await devicesOf(conversationId, alice)).find(
      (device) => device.userId === bob.id,
    )!;

    // ── Datei client-seitig verschlüsseln (AAD bindet die Attachment-ID) ──
    const attachmentId = crypto.randomUUID();
    const plaintext = randomBytes(5_000);
    const { chunks, fileKey } = await encryptFileBytes(plaintext, {
      attachmentId,
      chunkSize: 1_024,
    });
    const ciphertextTotal = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const ciphertextBytes = new Uint8Array(ciphertextTotal);
    let offset = 0;
    for (const chunk of chunks) {
      ciphertextBytes.set(chunk, offset);
      offset += chunk.length;
    }

    const init = await h.post('/api/v1/attachments/init', alice.accessToken, {
      attachmentId,
      chunkSize: 1_024,
      chunkCount: chunks.length,
      totalBytes: ciphertextTotal,
      ciphertextSha256: bytesToBase64Url(sha256Hash(ciphertextBytes)),
    });
    expect(init.status, JSON.stringify(init.body)).toBe(201);
    expect(init.body.attachment.status).toBe('pending');
    expect(init.body.uploads).toHaveLength(chunks.length);

    // Upload direkt zu S3 (presigned URLs, nur Ciphertext).
    for (const upload of init.body.uploads as Array<{ index: number; url: string }>) {
      const chunk = chunks[upload.index];
      if (!chunk) throw new Error(`Chunk ${upload.index} fehlt`);
      const response = await fetch(upload.url, {
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream' },
        body: toArrayBuffer(chunk),
      });
      expect(response.status, `PUT chunk ${upload.index}`).toBe(200);
    }

    // Complete prüft alle Chunk-Größen im Objektspeicher.
    const complete = await h.post(
      `/api/v1/attachments/${attachmentId}/complete`,
      alice.accessToken,
    );
    expect(complete.status, JSON.stringify(complete.body)).toBe(200);
    expect(complete.body.status).toBe('complete');

    // ── Nachricht mit Attachment-Referenz (File-Key reist im Ciphertext) ──
    const bundle = await claimBundle(alice, bob.id, bobDevice.deviceId);
    const outbound = createOutboundSession({ identity: aliceKeys.identity, bundle });
    const clientId = crypto.randomUUID();
    const filePayload = JSON.stringify({
      type: 'file',
      caption: 'Die verschlüsselte Datei',
      attachments: [
        {
          id: attachmentId,
          key: encodeFileKey(fileKey),
          name: 'test.bin',
          mime: 'application/octet-stream',
          size: plaintext.length,
          chunkCount: chunks.length,
        },
      ],
      clientId,
      sentAt: Date.now(),
    });
    const encrypted = outbound.session.encrypt(utf8Encode(filePayload));
    const sent = await h.post(
      `/api/v1/conversations/${conversationId}/messages`,
      alice.accessToken,
      {
        clientId,
        kind: 'file',
        attachmentIds: [attachmentId],
        envelopes: [
          {
            recipientDeviceId: bobDevice.deviceId,
            header: serializeHeader(encrypted.header),
            ciphertext: bytesToBase64Url(encrypted.ciphertext),
          },
        ],
      },
    );
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body.attachmentIds).toEqual([attachmentId]);

    // ── Bob lädt die Datei und entschlüsselt sie ──────────────────────────
    const urls = await h.get(`/api/v1/attachments/${attachmentId}/urls`, bob.accessToken);
    expect(urls.status, JSON.stringify(urls.body)).toBe(200);
    expect(urls.body.downloads).toHaveLength(chunks.length);

    const downloaded: Uint8Array[] = [];
    for (const download of urls.body.downloads as Array<{ index: number; url: string }>) {
      const response = await fetch(download.url);
      expect(response.status).toBe(200);
      downloaded[download.index] = new Uint8Array(await response.arrayBuffer());
    }

    const restored = await decryptFileBytes(
      downloaded,
      decodeFileKey(encodeFileKey(fileKey)),
      attachmentId,
    );
    expect(Array.from(restored)).toEqual(Array.from(plaintext));

    // ── Zugriffsschutz: Carol ist kein Mitglied ──────────────────────────
    const forbidden = await h.get(`/api/v1/attachments/${attachmentId}/urls`, carol.accessToken);
    expect(forbidden.status).toBe(403);

    // Fremde Konversation: Carol kann die DM-Nachrichten nicht lesen.
    const foreign = await h.get(
      `/api/v1/conversations/${conversationId}/messages`,
      carol.accessToken,
    );
    expect(foreign.status).toBe(403);
  });

  it('ist idempotent (gleiche clientId erzeugt keine Duplikate) und erhöht die Epoche bei Mitgliederwechsel', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const dave = await h.register('dave');
    const aliceKeys = await setupKeys(alice, 1);
    await setupKeys(bob, 2);

    const conversationId = await createDm(alice, bob);
    const bobDevice = (await devicesOf(conversationId, alice)).find(
      (device) => device.userId === bob.id,
    )!;
    const bundle = await claimBundle(alice, bob.id, bobDevice.deviceId);
    const outbound = createOutboundSession({ identity: aliceKeys.identity, bundle });
    const clientId = crypto.randomUUID();
    const encrypted = outbound.session.encrypt(
      utf8Encode(JSON.stringify({ type: 'text', body: 'einmalig', clientId })),
    );
    const body = {
      clientId,
      kind: 'text',
      envelopes: [
        {
          recipientDeviceId: bobDevice.deviceId,
          header: serializeHeader(encrypted.header),
          ciphertext: bytesToBase64Url(encrypted.ciphertext),
        },
      ],
    };

    const first = await h.post(
      `/api/v1/conversations/${conversationId}/messages`,
      alice.accessToken,
      body,
    );
    const second = await h.post(
      `/api/v1/conversations/${conversationId}/messages`,
      alice.accessToken,
      body,
    );
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);

    const listed = await h.get(
      `/api/v1/conversations/${conversationId}/messages`,
      alice.accessToken,
    );
    expect(listed.body.messages).toHaveLength(1);

    // Gruppe: Mitglied hinzufügen erhöht die Schlüsselepoche.
    const group = await h.post('/api/v1/conversations', alice.accessToken, {
      kind: 'group',
      title: 'Mitwachsend',
      memberHandles: ['bob'],
    });
    expect(group.body.keyEpoch).toBe(0);
    const added = await h.post(
      `/api/v1/conversations/${group.body.id}/members`,
      alice.accessToken,
      { handle: 'dave' },
    );
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.keyEpoch).toBe(1);
    expect(added.body.members).toHaveLength(3);

    // Ein normales Mitglied darf keine Mitglieder hinzufügen.
    const forbidden = await h.post(
      `/api/v1/conversations/${group.body.id}/members`,
      bob.accessToken,
      { handle: 'carol' },
    );
    expect(forbidden.status).toBe(403);

    // Entfernen erhöht die Epoche erneut.
    const removed = await h.del(
      `/api/v1/conversations/${group.body.id}/members/${dave.id}`,
      alice.accessToken,
    );
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body.keyEpoch).toBe(2);
    expect(removed.body.members).toHaveLength(2);

    // Envelopes für fremde Geräte werden abgelehnt.
    const foreignDevice = await h.post(
      `/api/v1/conversations/${conversationId}/messages`,
      alice.accessToken,
      {
        clientId: crypto.randomUUID(),
        kind: 'text',
        envelopes: [
          {
            recipientDeviceId: dave.deviceId,
            header: serializeHeader(encrypted.header),
            ciphertext: bytesToBase64Url(encrypted.ciphertext),
          },
        ],
      },
    );
    expect(foreignDevice.status).toBe(400);
  });

  // ── Review-Findings (P1/P2) ────────────────────────────────────────────

  function sdkSessionBundle(user: RegisteredUser) {
    return {
      status: 'ok' as const,
      accessToken: {
        token: user.accessToken,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
      user: {
        id: user.id,
        handle: user.handle,
        displayName: user.handle.toUpperCase(),
        avatarUrl: null,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      device: {
        id: user.deviceId,
        name: `${user.handle}-device`,
        platform: 'web' as const,
        createdAt: '2026-01-01T00:00:00.000Z',
        lastSeenAt: null,
        revokedAt: null,
        current: true,
      },
      deviceVerified: true,
    };
  }

  async function sdkClient(user: RegisteredUser): Promise<{ api: ApiClient; e2ee: NexusE2EE }> {
    const api = new ApiClient({
      baseUrl: 'http://nexus.test/api/v1',
      fetchImpl: h.createFetchAdapter(),
    });
    api.applySession(sdkSessionBundle(user));
    const e2ee = await NexusE2EE.create({
      api,
      backend: new MemoryStore(),
      masterKey: randomBytes(32),
    });
    await e2ee.bootstrap();
    return { api, e2ee };
  }

  it('P1: NexusE2EE setzt attachmentIds — Empfänger lädt die Datei (kein 403)', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const aliceSdk = await sdkClient(alice);
    const bobSdk = await sdkClient(bob);

    const conversation = await aliceSdk.api.createConversation({
      kind: 'dm',
      memberHandles: ['bob'],
    });
    const ref = {
      id: conversation.id,
      kind: conversation.kind,
      keyEpoch: conversation.keyEpoch,
    };

    const original = randomBytes(5_000);
    const fileRef = await aliceSdk.e2ee.encryptAndUploadFile({
      bytes: original,
      name: 'sync-test.bin',
      mime: 'application/octet-stream',
      chunkSize: 1_024,
    });

    const devices = await aliceSdk.api.conversationDevices(conversation.id);
    const result = await aliceSdk.e2ee.encryptForConversation({
      conversation: ref,
      devices,
      payload: { type: 'file', caption: 'Datei', attachments: [fileRef] },
    });
    // SDK setzt die Anhang-Verknüpfung im Klartext-Request.
    expect(result.requests[0]!.attachmentIds).toEqual([fileRef.attachmentId]);
    await aliceSdk.api.sendMessage(conversation.id, result.requests[0]!);

    const inbox = await bobSdk.api.listMessages({ conversationId: conversation.id });
    const fileMessage = inbox.messages.find((m) => m.senderDeviceId === alice.deviceId)!;
    expect(fileMessage).toBeDefined();
    const event = await bobSdk.e2ee.decryptMessage({ message: fileMessage, conversation: ref });
    expect(event.type, event.type === 'undecryptable' ? event.reason : '').toBe('file');
    if (event.type !== 'file') throw new Error('erwartet file');
    expect(event.attachments).toHaveLength(1);

    // Empfänger (Konversationsmitglied) lädt über den SDK-Client — vorher 403
    // wegen fehlender message_attachments-Zeile.
    const downloaded = await bobSdk.e2ee.downloadFile(event.attachments[0]!);
    expect(Array.from(downloaded)).toEqual(Array.from(original));
  });

  it('P1: Prekey-Claim/Devices brauchen Interaktionsnachweis und ein Stundenbudget', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const carol = await h.register('carol');
    await setupKeys(alice, 1);
    await setupKeys(bob, 2);
    await setupKeys(carol, 3);

    const claimAsBob = async (): Promise<{ status: number; body: Record<string, any> }> =>
      h.post('/api/v1/keys/claim', bob.accessToken, {
        userId: alice.id,
        deviceIds: [alice.deviceId],
      });

    // (kein Nachweis) Carol hat keine gemeinsame Konversation → 403.
    const deniedClaim = await h.post('/api/v1/keys/claim', carol.accessToken, {
      userId: alice.id,
      deviceIds: [alice.deviceId],
    });
    expect(deniedClaim.status).toBe(403);
    expect((await h.get(`/api/v1/users/${alice.id}/devices`, carol.accessToken)).status).toBe(403);

    const conversationId = await createDm(alice, bob);

    // (a) Erster Claim = Bootstrap, ohne Interaktion erlaubt.
    const first = await claimAsBob();
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.bundles).toHaveLength(1);

    // (c) Zweiter Claim ohne Ziel-Nachricht → 403 (Budget hin oder her).
    const second = await claimAsBob();
    expect(second.status).toBe(403);
    expect((await h.get(`/api/v1/users/${alice.id}/devices`, bob.accessToken)).status).toBe(403);

    // Alice sendet eine Nachricht in der gemeinsamen DM → Interaktionsnachweis.
    const interaction = await h.post(
      `/api/v1/conversations/${conversationId}/messages`,
      alice.accessToken,
      {
        clientId: crypto.randomUUID(),
        kind: 'text',
        envelopes: [{ recipientDeviceId: alice.deviceId, header: null, ciphertext: 'AAAA' }],
      },
    );
    expect(interaction.status, JSON.stringify(interaction.body)).toBe(201);

    // (d) Nachricht des Ziels → Claim und Gerätesicht erlaubt.
    const afterInteraction = await claimAsBob();
    expect(afterInteraction.status, JSON.stringify(afterInteraction.body)).toBe(200);
    expect((await h.get(`/api/v1/users/${alice.id}/devices`, bob.accessToken)).status).toBe(200);

    // (b) Budget: insgesamt max. 5 Claims/Stunde pro Gerätepaar; 6. → 429.
    expect((await claimAsBob()).status).toBe(200); // 3
    expect((await claimAsBob()).status).toBe(200); // 4
    expect((await claimAsBob()).status).toBe(200); // 5
    const overBudget = await claimAsBob(); // 6
    expect(overBudget.status).toBe(429);
    expect(overBudget.body.error?.code).toBe('rate_limited');

    // Budget wird nicht durch eine neue (Gruppen-)DM zurückgesetzt.
    await h.post('/api/v1/conversations', alice.accessToken, {
      kind: 'group',
      title: 'Neue Gruppe',
      memberHandles: ['bob'],
    });
    expect((await claimAsBob()).status).toBe(429);

    // (e) Eigene Geräte sind immer erlaubt (kein Budget).
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const selfClaim = await h.post('/api/v1/keys/claim', bob.accessToken, {
        userId: bob.id,
        deviceIds: [bob.deviceId],
      });
      expect(selfClaim.status, JSON.stringify(selfClaim.body)).toBe(200);
    }
    expect((await h.get(`/api/v1/users/${bob.id}/devices`, bob.accessToken)).status).toBe(200);
  });

  it('P2: Server lehnt Gruppen-Nachrichten mit veralteter Epoche ab (400)', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    await setupKeys(alice, 1);
    await setupKeys(bob, 2);

    const group = await h.post('/api/v1/conversations', alice.accessToken, {
      kind: 'group',
      title: 'Epochen-Test',
      memberHandles: ['bob'],
    });
    expect(group.status, JSON.stringify(group.body)).toBe(201);
    expect(group.body.keyEpoch).toBe(0);

    const stale = await h.post(
      `/api/v1/conversations/${group.body.id}/messages`,
      alice.accessToken,
      {
        clientId: crypto.randomUUID(),
        kind: 'text',
        groupEnvelope: { epoch: 99, payload: 'AAAA' },
      },
    );
    expect(stale.status).toBe(400);
    expect(String(stale.body.error?.message ?? '')).toMatch(/Epoche/i);

    // Idempotenz VOR Epochenprüfung: gültige Nachricht senden, danach
    // Mitgliederwechsel (Epoche↑) und denselben clientId erneut senden →
    // die gespeicherte Nachricht (201), kein 400 wegen alter Epoche.
    const carol = await h.register('carol');
    await setupKeys(carol, 3);
    const messageBody = {
      clientId: crypto.randomUUID(),
      kind: 'text',
      groupEnvelope: { epoch: 0, payload: 'AAAA' },
    };
    const firstSend = await h.post(
      `/api/v1/conversations/${group.body.id}/messages`,
      alice.accessToken,
      messageBody,
    );
    expect(firstSend.status, JSON.stringify(firstSend.body)).toBe(201);

    const bumped = await h.post(
      `/api/v1/conversations/${group.body.id}/members`,
      alice.accessToken,
      { handle: 'carol' },
    );
    expect(bumped.status).toBe(200);
    expect(bumped.body.keyEpoch).toBe(1);

    const retry = await h.post(
      `/api/v1/conversations/${group.body.id}/messages`,
      alice.accessToken,
      messageBody,
    );
    expect(retry.status, JSON.stringify(retry.body)).toBe(201);
    expect(retry.body.id).toBe(firstSend.body.id);
  });
});
