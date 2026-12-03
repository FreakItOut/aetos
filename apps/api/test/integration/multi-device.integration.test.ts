import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MemoryStore, randomBytes } from '@nexus/crypto';
import type { ConversationSummary } from '@nexus/protocol';
import { ApiClient, NexusE2EE } from '@nexus/sdk';
import {
  createHarness,
  integrationEnabled,
  type IntegrationHarness,
  type RegisteredUser,
} from './harness';

/**
 * Multi-Device-E2EE: eigene Zweitgeräte erhalten Sync-Kopien (`own: true`)
 * und müssen dieselben Nachrichten entschlüsseln können wie ein fremder Peer.
 */
describe.runIf(integrationEnabled)('Multi-Device: Sync-Kopien für eigene Geräte', () => {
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

  interface Client {
    user: RegisteredUser;
    api: ApiClient;
    e2ee: NexusE2EE;
  }

  function sessionBundleFor(user: RegisteredUser) {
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

  async function makeClient(user: RegisteredUser): Promise<Client> {
    const api = new ApiClient({
      baseUrl: 'http://nexus.test/api/v1',
      fetchImpl: h.createFetchAdapter(),
    });
    api.applySession(sessionBundleFor(user));
    const e2ee = await NexusE2EE.create({
      api,
      backend: new MemoryStore(),
      masterKey: randomBytes(32),
    });
    await e2ee.bootstrap();
    return { user, api, e2ee };
  }

  function conversationRef(
    conversation: ConversationSummary,
  ): Pick<ConversationSummary, 'id' | 'kind' | 'keyEpoch'> {
    return { id: conversation.id, kind: conversation.kind, keyEpoch: conversation.keyEpoch };
  }

  async function sendAll(
    client: Client,
    conversationId: string,
    result: { requests: Parameters<ApiClient['sendMessage']>[1][] },
  ): Promise<void> {
    for (const request of result.requests) {
      await client.api.sendMessage(conversationId, request);
    }
  }

  /** Alice (Laptop + Tablet) und Bob, alle gebootstrappt, DM von Alice-Laptop angelegt. */
  async function setup(): Promise<{
    aliceLaptop: Client;
    aliceTablet: Client;
    bob: Client;
    conversation: ConversationSummary;
  }> {
    const aliceLaptopUser = await h.register('alice', { deviceName: 'alice-laptop' });
    const aliceTabletUser = await h.login('alice', { deviceName: 'alice-tablet' });
    const bobUser = await h.register('bob');

    // Zweite Sitzung = gleicher Nutzer, aber neues Gerät.
    expect(aliceTabletUser.id).toBe(aliceLaptopUser.id);
    expect(aliceTabletUser.deviceId).not.toBe(aliceLaptopUser.deviceId);

    const aliceLaptop = await makeClient(aliceLaptopUser);
    const aliceTablet = await makeClient(aliceTabletUser);
    const bob = await makeClient(bobUser);

    const conversation = await aliceLaptop.api.createConversation({
      kind: 'dm',
      memberHandles: ['bob'],
    });
    return { aliceLaptop, aliceTablet, bob, conversation };
  }

  it('Laptop sendet an Bob, Tablet entschlüsselt ihre Sync-Kopie, beide Alice-Geräte lesen Bobs Antwort', async () => {
    const { aliceLaptop, aliceTablet, bob, conversation } = await setup();
    const ref = conversationRef(conversation);

    const devices = await aliceLaptop.api.conversationDevices(conversation.id);
    const outgoing = await aliceLaptop.e2ee.encryptForConversation({
      conversation: ref,
      devices,
      payload: { type: 'text', body: 'Hallo von Alice-Laptop' },
    });
    // Envelopes für Bob + beide Alice-Geräte (eigene Sync-Kopien).
    expect(outgoing.requests).toHaveLength(1);
    expect(outgoing.requests[0]!.envelopes).toHaveLength(3);
    await sendAll(aliceLaptop, conversation.id, outgoing);

    // ── Assertion 1: Bob entschlüsselt ─────────────────────────────────
    const bobInbox = await bob.api.listMessages({ conversationId: conversation.id });
    const bobMessage = bobInbox.messages.find(
      (m) => m.senderDeviceId === aliceLaptop.user.deviceId && m.envelope,
    )!;
    expect(bobMessage).toBeDefined();
    const bobEvent = await bob.e2ee.decryptMessage({ message: bobMessage, conversation: ref });
    expect(bobEvent.type).toBe('text');
    expect(bobEvent.type === 'text' && bobEvent.body).toBe('Hallo von Alice-Laptop');

    // ── Assertion 2: Alice-Tablet entschlüsselt die Sync-Kopie (kein undecryptable) ──
    const tabletInbox = await aliceTablet.api.listMessages({ conversationId: conversation.id });
    const syncMessage = tabletInbox.messages.find(
      (m) => m.senderDeviceId === aliceLaptop.user.deviceId && m.envelope,
    )!;
    expect(syncMessage).toBeDefined();
    expect(syncMessage.envelope?.prekeyMessage).toBeTruthy(); // X3DH-Blob fürs Tablet
    const syncEvent = await aliceTablet.e2ee.decryptMessage({
      message: syncMessage,
      conversation: ref,
    });
    expect(syncEvent.type, syncEvent.type === 'undecryptable' ? syncEvent.reason : '').toBe('text');
    expect(syncEvent.type === 'text' && syncEvent.body).toBe('Hallo von Alice-Laptop');

    // ── Bob antwortet; beide Alice-Geräte entschlüsseln ─────────────────
    const bobDevices = await bob.api.conversationDevices(conversation.id);
    const reply = await bob.e2ee.encryptForConversation({
      conversation: ref,
      devices: bobDevices,
      payload: { type: 'text', body: 'Antwort von Bob' },
    });
    await sendAll(bob, conversation.id, reply);

    for (const aliceClient of [aliceLaptop, aliceTablet]) {
      const inbox = await aliceClient.api.listMessages({ conversationId: conversation.id });
      const replyMessage = inbox.messages
        .filter((m) => m.senderDeviceId === bob.user.deviceId && m.envelope)
        .at(-1)!;
      expect(replyMessage).toBeDefined();
      const event = await aliceClient.e2ee.decryptMessage({
        message: replyMessage,
        conversation: ref,
      });
      expect(event.type, `Antwort für ${aliceClient.user.deviceId}`).toBe('text');
      expect(event.type === 'text' && event.body).toBe('Antwort von Bob');
    }
  });

  it('conversationDevices liefert alle drei Geräte (beide Alice-Geräte als own) mit hasKeys', async () => {
    const { aliceLaptop, aliceTablet, bob, conversation } = await setup();

    // ── Assertion 3 ────────────────────────────────────────────────────
    const devices = await aliceLaptop.api.conversationDevices(conversation.id);
    expect(devices).toHaveLength(3);
    expect(devices.every((device) => device.hasKeys)).toBe(true);
    expect(new Set(devices.map((d) => d.deviceId))).toEqual(
      new Set([aliceLaptop.user.deviceId, aliceTablet.user.deviceId, bob.user.deviceId]),
    );
    expect(new Set(devices.filter((d) => d.own).map((d) => d.deviceId))).toEqual(
      new Set([aliceLaptop.user.deviceId, aliceTablet.user.deviceId]),
    );

    // Bobs Sicht: nur sein eigenes Gerät ist `own`.
    const bobView = await bob.api.conversationDevices(conversation.id);
    expect(new Set(bobView.filter((d) => d.own).map((d) => d.deviceId))).toEqual(
      new Set([bob.user.deviceId]),
    );
  });
});
