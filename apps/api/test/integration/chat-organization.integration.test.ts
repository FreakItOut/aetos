import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createHarness,
  integrationEnabled,
  type IntegrationHarness,
  type RegisteredUser,
} from './harness';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Chat-Organisation (Pins, Favoriten, Archiv) gegen echte Postgres/Redis.
 * Pins referenzieren ausschließlich Message-IDs — es wird nie Inhalt geprüft.
 */
describe.runIf(integrationEnabled)('Chat-Organisation: Pins, Favoriten, Archiv', () => {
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

  async function createDm(alice: RegisteredUser, bob: RegisteredUser): Promise<string> {
    const created = await h.post('/api/v1/conversations', alice.accessToken, {
      kind: 'dm',
      memberHandles: [bob.handle],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body.id as string;
  }

  /** Legt eine Nachricht direkt an (Server sieht ohnehin nur Envelopes). */
  async function insertMessage(conversationId: string, sender: RegisteredUser): Promise<string> {
    const id = randomUUID();
    await h.database.pool.query(
      `INSERT INTO messages (id, conversation_id, sender_user_id, sender_device_id, client_id, kind)
       VALUES ($1, $2, $3, $4, $5, 'text')`,
      [id, conversationId, sender.id, sender.deviceId, randomUUID()],
    );
    return id;
  }

  async function pinActions(): Promise<Array<{ action: string; meta: any }>> {
    const result = await h.database.pool.query(
      "SELECT action, meta FROM audit_log WHERE action LIKE 'conversation.pin.%' ORDER BY id",
    );
    return result.rows;
  }

  it('pinnt idempotent, listet und entfernt (inkl. Audit)', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await createDm(alice, bob);
    const messageId = await insertMessage(conversationId, alice);

    const first = await h.put(
      `/api/v1/conversations/${conversationId}/pins/${messageId}`,
      alice.accessToken,
    );
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toEqual({ pinned: true });

    // Idempotent: kein Duplikat, gleiche Antwort.
    const second = await h.put(
      `/api/v1/conversations/${conversationId}/pins/${messageId}`,
      bob.accessToken,
    );
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(second.body).toEqual({ pinned: true });

    const listed = await h.get(`/api/v1/conversations/${conversationId}/pins`, bob.accessToken);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(listed.body.pins).toHaveLength(1);
    expect(listed.body.pins[0]).toMatchObject({
      messageId,
      pinnedByUserId: alice.id,
    });
    expect(typeof listed.body.pins[0].createdAt).toBe('string');

    // Nur der erste Pin wird auditiert (idempotenter zweiter nicht).
    let actions = await pinActions();
    expect(actions.map((row) => row.action)).toEqual(['conversation.pin.added']);
    expect(actions[0]!.meta).toEqual({ messageId });

    const removed = await h.del(
      `/api/v1/conversations/${conversationId}/pins/${messageId}`,
      bob.accessToken,
    );
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body).toEqual({ pinned: false });

    // Erneutes Entfernen ist idempotent und schreibt kein zweites Audit.
    const removedAgain = await h.del(
      `/api/v1/conversations/${conversationId}/pins/${messageId}`,
      bob.accessToken,
    );
    expect(removedAgain.status).toBe(200);
    expect(removedAgain.body).toEqual({ pinned: false });

    const after = await h.get(`/api/v1/conversations/${conversationId}/pins`, alice.accessToken);
    expect(after.body.pins).toEqual([]);

    actions = await pinActions();
    expect(actions.map((row) => row.action)).toEqual([
      'conversation.pin.added',
      'conversation.pin.removed',
    ]);
    expect(actions[1]!.meta).toEqual({ messageId });
  });

  it('lehnt fremde Nachrichten und Nicht-Mitglieder ab', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const carol = await h.register('carol');
    const dave = await h.register('dave');

    const conversationId = await createDm(alice, bob);
    const otherConversationId = await createDm(alice, carol);
    const foreignMessageId = await insertMessage(otherConversationId, alice);

    // Nachricht gehört zu einer anderen Konversation → 404 (kein Leak).
    const foreign = await h.put(
      `/api/v1/conversations/${conversationId}/pins/${foreignMessageId}`,
      alice.accessToken,
    );
    expect(foreign.status).toBe(404);

    // Carol ist kein Mitglied der DM Alice/Bob → 403.
    const messageId = await insertMessage(conversationId, alice);
    const nonMemberPut = await h.put(
      `/api/v1/conversations/${conversationId}/pins/${messageId}`,
      carol.accessToken,
    );
    expect(nonMemberPut.status).toBe(403);
    expect(
      (await h.get(`/api/v1/conversations/${conversationId}/pins`, carol.accessToken)).status,
    ).toBe(403);
    expect(
      (await h.del(`/api/v1/conversations/${conversationId}/pins/${messageId}`, carol.accessToken))
        .status,
    ).toBe(403);

    // Dave sieht die DM ebenfalls nicht.
    expect(
      (await h.get(`/api/v1/conversations/${conversationId}/pins`, dave.accessToken)).status,
    ).toBe(403);
  });

  it('publiziert conversation.pins.updated an Mitglieder per WebSocket', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await createDm(alice, bob);
    const messageId = await insertMessage(conversationId, alice);

    const port = await h.ensureListening();
    const bobSocket = await h.openSocket(
      `ws://127.0.0.1:${port}/ws?ticket=${await h.wsTicket(bob.accessToken)}`,
    );
    await bobSocket.next((message) => message.type === 'hello', 8_000, 'hello (Bob)');

    const pinned = await h.put(
      `/api/v1/conversations/${conversationId}/pins/${messageId}`,
      alice.accessToken,
    );
    expect(pinned.status).toBe(200);

    const added = await bobSocket.next(
      (message) => message.type === 'conversation.pins.updated',
      8_000,
      'conversation.pins.updated (add)',
    );
    expect(added).toMatchObject({
      conversationId,
      messageId,
      pinned: true,
    });

    const removed = await h.del(
      `/api/v1/conversations/${conversationId}/pins/${messageId}`,
      alice.accessToken,
    );
    expect(removed.status).toBe(200);

    const removedEvent = await bobSocket.next(
      (message) => message.type === 'conversation.pins.updated',
      8_000,
      'conversation.pins.updated (remove)',
    );
    expect(removedEvent).toMatchObject({
      conversationId,
      messageId,
      pinned: false,
    });

    bobSocket.close();
  });

  it('speichert Favoriten pro Nutzer getrennt und liefert sie im DTO', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await createDm(alice, bob);

    const favorite = await h.put(
      `/api/v1/conversations/${conversationId}/favorite`,
      alice.accessToken,
    );
    expect(favorite.status, JSON.stringify(favorite.body)).toBe(200);
    expect(favorite.body).toEqual({ favorite: true });

    const aliceList = await h.get('/api/v1/conversations', alice.accessToken);
    const aliceConversation = aliceList.body.conversations.find(
      (conversation: any) => conversation.id === conversationId,
    );
    expect(aliceConversation.favorite).toBe(true);
    expect(aliceConversation.archived).toBe(false);

    // Bobs Favorit ist unabhängig.
    const bobList = await h.get('/api/v1/conversations', bob.accessToken);
    const bobConversation = bobList.body.conversations.find(
      (conversation: any) => conversation.id === conversationId,
    );
    expect(bobConversation.favorite).toBe(false);

    const unfavorite = await h.del(
      `/api/v1/conversations/${conversationId}/favorite`,
      alice.accessToken,
    );
    expect(unfavorite.status).toBe(200);
    expect(unfavorite.body).toEqual({ favorite: false });

    const after = await h.get('/api/v1/conversations', alice.accessToken);
    expect(
      after.body.conversations.find((conversation: any) => conversation.id === conversationId)
        .favorite,
    ).toBe(false);
  });

  it('blendet archivierte Konversationen standardmäßig aus; includeArchived liefert sie', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await createDm(alice, bob);

    const archived = await h.put(
      `/api/v1/conversations/${conversationId}/archive`,
      alice.accessToken,
    );
    expect(archived.status, JSON.stringify(archived.body)).toBe(200);
    expect(archived.body).toEqual({ archived: true });

    const defaultList = await h.get('/api/v1/conversations', alice.accessToken);
    expect(
      defaultList.body.conversations.some(
        (conversation: any) => conversation.id === conversationId,
      ),
    ).toBe(false);

    const withArchived = await h.get(
      '/api/v1/conversations?includeArchived=true',
      alice.accessToken,
    );
    const archivedConversation = withArchived.body.conversations.find(
      (conversation: any) => conversation.id === conversationId,
    );
    expect(archivedConversation).toBeDefined();
    expect(archivedConversation.archived).toBe(true);

    // Bob hat nichts archiviert.
    const bobList = await h.get('/api/v1/conversations', bob.accessToken);
    expect(
      bobList.body.conversations.some((conversation: any) => conversation.id === conversationId),
    ).toBe(true);

    // Wiederherstellen macht die Konversation erneut sichtbar.
    const restored = await h.del(
      `/api/v1/conversations/${conversationId}/archive`,
      alice.accessToken,
    );
    expect(restored.status).toBe(200);
    expect(restored.body).toEqual({ archived: false });

    const restoredList = await h.get('/api/v1/conversations', alice.accessToken);
    expect(
      restoredList.body.conversations.find(
        (conversation: any) => conversation.id === conversationId,
      ).archived,
    ).toBe(false);
  });
});
