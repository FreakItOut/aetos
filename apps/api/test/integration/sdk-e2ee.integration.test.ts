import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MemoryStore, randomBytes } from '@nexus/crypto';
import type { ConversationSummary } from '@nexus/protocol';
import { ApiClient, ApiError, NexusE2EE } from '@nexus/sdk';
import { createHarness, integrationEnabled, type IntegrationHarness } from './harness';

/**
 * Auftrag 2: NexusE2EE-Orchestrierung Ende-zu-Ende gegen die echte App
 * (Harness, `createFetchAdapter`, echte Postgres/Redis + In-Process-S3).
 */
describe.runIf(integrationEnabled)('NexusE2EE (SDK) gegen echte API', () => {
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

  const PASSWORD = 'ein-sehr-langes-passwort';
  const BASE_URL = 'http://nexus.test/api/v1';

  interface Party {
    api: ApiClient;
    e2ee: NexusE2EE;
    userId: string;
    deviceId: string;
    handle: string;
  }

  async function registerParty(handle: string): Promise<Party> {
    const api = new ApiClient({ baseUrl: BASE_URL, fetchImpl: h.createFetchAdapter() });
    const session = await api.register({
      handle,
      displayName: handle.toUpperCase(),
      password: PASSWORD,
    });
    const userId = session.user.id;
    const deviceId = api.currentDeviceId;
    if (!deviceId) throw new Error('keine deviceId nach register');
    const e2ee = await NexusE2EE.create({
      api,
      backend: new MemoryStore(),
      masterKey: randomBytes(32),
    });
    return { api, e2ee, userId, deviceId, handle };
  }

  function conversationRef(
    conversation: ConversationSummary,
  ): Pick<ConversationSummary, 'id' | 'kind' | 'keyEpoch'> {
    return { id: conversation.id, kind: conversation.kind, keyEpoch: conversation.keyEpoch };
  }

  async function sendAll(
    party: Party,
    conversationId: string,
    result: { requests: Parameters<ApiClient['sendMessage']>[1][] },
  ): Promise<void> {
    for (const request of result.requests) {
      await party.api.sendMessage(conversationId, request);
    }
  }

  it('DM: bootstrap → Text senden/empfangen → Antwort (X3DH-Blob transportiert)', async () => {
    const alice = await registerParty('alice');
    const bob = await registerParty('bob');

    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const conversation = await alice.api.createConversation({ kind: 'dm', memberHandles: ['bob'] });
    const ref = conversationRef(conversation);
    const devices = await alice.api.conversationDevices(conversation.id);

    // Text senden
    const outgoing = await alice.e2ee.encryptForConversation({
      conversation: ref,
      devices,
      payload: { type: 'text', body: 'Hallo Bob — Ende-zu-Ende!' },
    });
    // erstes Geräte-Envelope trägt prekeyMessage
    const bobEnvelope = outgoing.requests[0]!.envelopes.find(
      (e) => e.recipientDeviceId === bob.deviceId,
    )!;
    expect(bobEnvelope.prekeyMessage).toBeTruthy();

    await sendAll(alice, conversation.id, outgoing);

    // empfangen
    const inbox = await bob.api.listMessages({ conversationId: conversation.id });
    const fromAlice = inbox.messages.filter((m) => m.senderDeviceId === alice.deviceId);
    expect(fromAlice.length).toBe(1);
    const received = await bob.e2ee.decryptMessage({ message: fromAlice[0]!, conversation: ref });
    expect(received.type).toBe('text');
    expect(received.type === 'text' && received.body).toBe('Hallo Bob — Ende-zu-Ende!');

    // prekeyMessage kommt vom Server explizit ausgeliefert
    expect(fromAlice[0]!.envelope?.prekeyMessage).toBeTruthy();

    // Antwort
    const bobDevices = await bob.api.conversationDevices(conversation.id);
    const reply = await bob.e2ee.encryptForConversation({
      conversation: ref,
      devices: bobDevices,
      payload: { type: 'text', body: 'Antwort!' },
    });
    await sendAll(bob, conversation.id, reply);

    const aliceInbox = await alice.api.listMessages({ conversationId: conversation.id });
    const aliceReply = aliceInbox.messages.filter((m) => m.senderDeviceId === bob.deviceId).at(-1)!;
    const decryptedReply = await alice.e2ee.decryptMessage({
      message: aliceReply,
      conversation: ref,
    });
    expect(decryptedReply.type === 'text' && decryptedReply.body).toBe('Antwort!');
  });

  it('Gruppe mit drittem Nutzer: Distribution + Gruppen-Nachricht, alle drei entschlüsseln', async () => {
    const alice = await registerParty('alice');
    const bob = await registerParty('bob');
    const carol = await registerParty('carol');

    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();
    await carol.e2ee.bootstrap();

    const conversation = await alice.api.createConversation({
      kind: 'group',
      title: 'Team',
      memberHandles: ['bob', 'carol'],
    });
    const ref = conversationRef(conversation);
    expect(conversation.kind).toBe('group');

    const devices = await alice.api.conversationDevices(conversation.id);

    const result = await alice.e2ee.encryptForConversation({
      conversation: ref,
      devices,
      payload: { type: 'text', body: 'Hallo Team!' },
    });
    expect(result.requests.length).toBe(2); // Distribution + Inhalt
    expect(result.requests[0]!.kind).toBe('control');
    expect(result.requests[1]!.groupEnvelope).toBeDefined();

    // in Sendereihenfolge senden
    await sendAll(alice, conversation.id, result);

    const parties = [alice, bob, carol];
    for (const party of parties) {
      const inbox = await party.api.listMessages({ conversationId: conversation.id });
      const senderMessages = inbox.messages.filter((m) => m.senderDeviceId === alice.deviceId);

      // key_distribution (geräteweise) zuerst verarbeiten — wird auch als Event ausgeliefert.
      const distMessage = senderMessages.find((m) => m.kind === 'control');
      if (distMessage && !(party === alice)) {
        const distEvent = await party.e2ee.decryptMessage({
          message: distMessage,
          conversation: ref,
        });
        expect(distEvent.type).toBe('key_distribution');
      } else if (distMessage) {
        await party.e2ee.decryptMessage({ message: distMessage, conversation: ref });
      }

      const groupMessage = senderMessages.find((m) => m.envelope?.groupPayload !== null);
      expect(groupMessage, `Gruppen-Nachricht für ${party.handle}`).toBeDefined();
      const event = await party.e2ee.decryptMessage({ message: groupMessage!, conversation: ref });
      expect(event.type, `Entschlüsselung für ${party.handle}`).toBe('text');
      expect(event.type === 'text' && event.body).toBe('Hallo Team!');
    }
  });

  it('Datei-Upload/Download mit Byte-Vergleich + Zugriffsschutz für Fremde', async () => {
    const alice = await registerParty('alice');
    const bob = await registerParty('bob');
    const dave = await registerParty('dave'); // Fremder

    await alice.e2ee.bootstrap();
    await bob.e2ee.bootstrap();

    const conversation = await alice.api.createConversation({ kind: 'dm', memberHandles: ['bob'] });
    void conversation;

    const original = randomBytes(5_000);
    const reference = await alice.e2ee.encryptAndUploadFile({
      bytes: original,
      name: 'geheim.bin',
      mime: 'application/octet-stream',
      chunkSize: 1024,
    });

    expect(reference.attachmentId).toMatch(/[0-9a-f-]{36}/);
    expect(reference.chunkCount).toBeGreaterThan(1);
    expect(reference.fileKey).toMatch(/^nexus-file-key:1:/);

    // Upload/Download byte-genau
    const restored = await alice.e2ee.downloadFile(reference);
    expect(Array.from(restored)).toEqual(Array.from(original));

    // Zugriffsschutz: Fremder (nicht Uploader, nicht Konversationsmitglied) → 403.
    await expect(dave.api.attachmentUrls(reference.attachmentId)).rejects.toMatchObject({
      name: 'ApiError',
      status: 403,
    });
    await expect(dave.api.attachmentUrls(reference.attachmentId)).rejects.toBeInstanceOf(ApiError);
  });
});
