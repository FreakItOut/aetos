import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createHarness,
  integrationEnabled,
  type IntegrationHarness,
  type RegisteredUser,
} from './harness';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Gruppenrollen + Einladungslinks gegen echte Postgres/Redis.
 *
 * Rollen-Matrix: Ersteller = Admin; nur Admins dürfen befördern/herabstufen
 * und einladen; der letzte Admin ist unentfernbar und unherabstufbar.
 * Einladungen: 7 Tage TTL, max. 5 offen, Mehrfachnutzung bis Ablauf,
 * Einladungscode wird nur gehasht gespeichert (kein Klartext in der DB).
 */
describe.runIf(integrationEnabled)('Gruppenrollen und Einladungen', () => {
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

  async function createGroup(
    creator: RegisteredUser,
    others: RegisteredUser[],
    title = 'Team',
  ): Promise<string> {
    const created = await h.post('/api/v1/conversations', creator.accessToken, {
      kind: 'group',
      title,
      memberHandles: others.map((user) => user.handle),
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body.id as string;
  }

  function memberOf(conversation: any, userId: string): any {
    return conversation.members.find((member: any) => member.userId === userId);
  }

  // ── Rollen ────────────────────────────────────────────────────────────

  it('setzt den Ersteller als Admin und neue Mitglieder als member', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await createGroup(alice, [bob]);

    const summary = await h.get(`/api/v1/conversations/${conversationId}`, alice.accessToken);
    expect(summary.status).toBe(200);
    expect(memberOf(summary.body, alice.id).role).toBe('admin');
    expect(memberOf(summary.body, bob.id).role).toBe('member');
  });

  it('Admins befördern und stufen herab; Mitglieder dürfen es nicht', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const carol = await h.register('carol');
    const conversationId = await createGroup(alice, [bob, carol]);

    // Nicht-Admin (Bob) darf Carol nicht befördern.
    const forbidden = await h.put(
      `/api/v1/conversations/${conversationId}/members/${carol.id}/role`,
      bob.accessToken,
      { role: 'admin' },
    );
    expect(forbidden.status).toBe(403);

    const promoted = await h.put(
      `/api/v1/conversations/${conversationId}/members/${bob.id}/role`,
      alice.accessToken,
      { role: 'admin' },
    );
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(200);
    expect(memberOf(promoted.body, bob.id).role).toBe('admin');

    // Jetzt darf Bob Carol befördern.
    const promoted2 = await h.put(
      `/api/v1/conversations/${conversationId}/members/${carol.id}/role`,
      bob.accessToken,
      { role: 'admin' },
    );
    expect(promoted2.status).toBe(200);
    expect(memberOf(promoted2.body, carol.id).role).toBe('admin');

    const demoted = await h.put(
      `/api/v1/conversations/${conversationId}/members/${carol.id}/role`,
      alice.accessToken,
      { role: 'member' },
    );
    expect(demoted.status).toBe(200);
    expect(memberOf(demoted.body, carol.id).role).toBe('member');
  });

  it('verhindert das Herabstufen des letzten Admins', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await createGroup(alice, [bob]);

    // Alice ist alleiniger Admin → Herabstufen scheitert (409).
    const demoteSelf = await h.put(
      `/api/v1/conversations/${conversationId}/members/${alice.id}/role`,
      alice.accessToken,
      { role: 'member' },
    );
    expect(demoteSelf.status).toBe(409);

    // Mit zweitem Admin ist es erlaubt.
    await h.put(
      `/api/v1/conversations/${conversationId}/members/${bob.id}/role`,
      alice.accessToken,
      { role: 'admin' },
    );
    const demoteAlice = await h.put(
      `/api/v1/conversations/${conversationId}/members/${alice.id}/role`,
      alice.accessToken,
      { role: 'member' },
    );
    expect(demoteAlice.status).toBe(200);
    expect(memberOf(demoteAlice.body, alice.id).role).toBe('member');
  });

  it('verhindert das Entfernen des letzten Admins, nicht aber normales Verlassen', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await createGroup(alice, [bob]);

    const removeLastAdmin = await h.del(
      `/api/v1/conversations/${conversationId}/members/${alice.id}`,
      bob.accessToken,
    );
    expect(removeLastAdmin.status).toBe(403); // Bob ist kein Admin

    // Alice (letzter Admin) kann die Gruppe nur verlassen, wenn ein Admin bleibt.
    const leaveAsLastAdmin = await h.del(
      `/api/v1/conversations/${conversationId}/members/${alice.id}`,
      alice.accessToken,
    );
    expect(leaveAsLastAdmin.status).toBe(409);

    await h.put(
      `/api/v1/conversations/${conversationId}/members/${bob.id}/role`,
      alice.accessToken,
      { role: 'admin' },
    );
    const leave = await h.del(
      `/api/v1/conversations/${conversationId}/members/${alice.id}`,
      alice.accessToken,
    );
    expect(leave.status, JSON.stringify(leave.body)).toBe(200);
    expect(memberOf(leave.body, alice.id)).toBeUndefined();
  });

  it('lehnt Rollenänderungen in DMs und für Nicht-Mitglieder ab', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const carol = await h.register('carol');

    const dm = await h.post('/api/v1/conversations', alice.accessToken, {
      kind: 'dm',
      memberHandles: [bob.handle],
    });
    expect(dm.status).toBe(201);
    const dmRole = await h.put(
      `/api/v1/conversations/${dm.body.id}/members/${bob.id}/role`,
      alice.accessToken,
      { role: 'admin' },
    );
    expect(dmRole.status).toBe(400);

    const groupId = await createGroup(alice, [bob]);
    const nonMember = await h.put(
      `/api/v1/conversations/${groupId}/members/${carol.id}/role`,
      alice.accessToken,
      { role: 'admin' },
    );
    expect(nonMember.status).toBe(404);
  });

  it('schreibt Rollenänderungen ins Audit-Log', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await createGroup(alice, [bob]);

    await h.put(
      `/api/v1/conversations/${conversationId}/members/${bob.id}/role`,
      alice.accessToken,
      { role: 'admin' },
    );
    const rows = await h.database.pool.query(
      "SELECT action, meta FROM audit_log WHERE action = 'conversation.member_role_changed' ORDER BY id",
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!.meta).toMatchObject({
      targetUserId: bob.id,
      from: 'member',
      to: 'admin',
    });
  });

  // ── Einladungen ───────────────────────────────────────────────────────

  it('erstellt einen Einladungscode (7 Tage) und speichert nur den Hash', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await createGroup(alice, [bob]);

    const created = await h.post(
      `/api/v1/conversations/${conversationId}/invites`,
      alice.accessToken,
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const invite = created.body.invite;
    expect(typeof invite.code).toBe('string');
    expect(invite.code.length).toBeGreaterThanOrEqual(6);

    const ttlMs = Date.parse(invite.expiresAt) - Date.parse(invite.createdAt);
    // 7 Tage ± 1 Minute (Servertakt/Toleranz).
    expect(Math.abs(ttlMs - 7 * 24 * 60 * 60 * 1000)).toBeLessThan(60_000);

    // Kein Klartext-Code in der DB.
    const stored = await h.database.pool.query(
      'SELECT code_hash, code_hint FROM conversation_invites WHERE conversation_id = $1',
      [conversationId],
    );
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]!.code_hash).not.toContain(invite.code);
    expect(stored.rows[0]!.code_hash).toHaveLength(64);

    const audits = await h.database.pool.query(
      "SELECT action FROM audit_log WHERE action = 'conversation.invite_created'",
    );
    expect(audits.rows).toHaveLength(1);
  });

  it('Nicht-Admins dürfen weder erstellen noch auflisten', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await createGroup(alice, [bob]);

    expect(
      (await h.post(`/api/v1/conversations/${conversationId}/invites`, bob.accessToken)).status,
    ).toBe(403);
    expect(
      (await h.get(`/api/v1/conversations/${conversationId}/invites`, bob.accessToken)).status,
    ).toBe(403);
  });

  it('begrenzt offene Einladungen auf 5 (älteste werden widerrufen)', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await createGroup(alice, [bob]);

    const codes: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      const created = await h.post(
        `/api/v1/conversations/${conversationId}/invites`,
        alice.accessToken,
      );
      expect(created.status).toBe(201);
      codes.push(created.body.invite.code);
    }

    const listed = await h.get(
      `/api/v1/conversations/${conversationId}/invites`,
      alice.accessToken,
    );
    expect(listed.status).toBe(200);
    expect(listed.body.invites).toHaveLength(5);
    // Aus der Liste geht der Klartext-Code bewusst nicht hervor.
    for (const invite of listed.body.invites) expect(invite.code).toBeNull();

    // Die zwei ältesten Codes sind widerrufen.
    const revokedRows = await h.database.pool.query(
      'SELECT COUNT(*)::int AS count FROM conversation_invites WHERE conversation_id = $1 AND revoked_at IS NOT NULL',
      [conversationId],
    );
    expect(revokedRows.rows[0].count).toBe(2);
    const preview = await h.get(`/api/v1/conversations/invites/${codes[0]}`, bob.accessToken);
    expect(preview.status).toBe(404);
  });

  it('tritt per Link bei (mehrfach bis Ablauf), erhöht usedCount und die Epoche', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const carol = await h.register('carol');
    const conversationId = await createGroup(alice, [bob]);

    const created = await h.post(
      `/api/v1/conversations/${conversationId}/invites`,
      alice.accessToken,
    );
    const code = created.body.invite.code as string;

    const before = await h.get(`/api/v1/conversations/${conversationId}`, alice.accessToken);
    const epochBefore = before.body.keyEpoch as number;

    const preview = await h.get(`/api/v1/conversations/invites/${code}`, carol.accessToken);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({
      conversationId,
      kind: 'group',
      title: 'Team',
      memberCount: 2,
      alreadyMember: false,
    });

    const accepted = await h.post(
      `/api/v1/conversations/invites/${code}/accept`,
      carol.accessToken,
    );
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(accepted.body.joined).toBe(true);
    expect(memberOf(accepted.body.conversation, carol.id).role).toBe('member');
    expect(accepted.body.conversation.keyEpoch).toBeGreaterThan(epochBefore);

    // Mehrfachnutzung bis Ablauf: ein weiterer Nutzer kann denselben Link nutzen.
    const dave = await h.register('dave');
    const acceptedAgain = await h.post(
      `/api/v1/conversations/invites/${code}/accept`,
      dave.accessToken,
    );
    expect(acceptedAgain.status).toBe(200);
    expect(acceptedAgain.body.joined).toBe(true);

    // Erneuter Beitritt desselben Nutzers: kein neuer Join.
    const repeated = await h.post(
      `/api/v1/conversations/invites/${code}/accept`,
      carol.accessToken,
    );
    expect(repeated.status).toBe(200);
    expect(repeated.body.joined).toBe(false);

    const inviteRow = await h.database.pool.query(
      'SELECT used_count FROM conversation_invites WHERE conversation_id = $1',
      [conversationId],
    );
    expect(inviteRow.rows[0].used_count).toBe(2);

    const audits = await h.database.pool.query(
      "SELECT COUNT(*)::int AS count FROM audit_log WHERE action = 'conversation.invite_accepted'",
    );
    expect(audits.rows[0].count).toBe(2);
  });

  it('lehnt abgelaufene und widerrufene Einladungen ab', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const carol = await h.register('carol');
    const conversationId = await createGroup(alice, [bob]);

    const created = await h.post(
      `/api/v1/conversations/${conversationId}/invites`,
      alice.accessToken,
    );
    const code = created.body.invite.code as string;

    // Widerruf durch Admin.
    const revoked = await h.del(
      `/api/v1/conversations/${conversationId}/invites/${code}`,
      alice.accessToken,
    );
    expect(revoked.status).toBe(200);
    expect(
      (await h.get(`/api/v1/conversations/invites/${code}`, carol.accessToken)).status,
    ).toBe(404);
    expect(
      (await h.post(`/api/v1/conversations/invites/${code}/accept`, carol.accessToken)).status,
    ).toBe(404);

    // Ablauf simulieren (Zeit in der Vergangenheit).
    const second = await h.post(
      `/api/v1/conversations/${conversationId}/invites`,
      alice.accessToken,
    );
    const expiredCode = second.body.invite.code as string;
    await h.database.pool.query(
      "UPDATE conversation_invites SET expires_at = now() - interval '1 second' WHERE conversation_id = $1 AND revoked_at IS NULL",
      [conversationId],
    );
    const expiredPreview = await h.get(
      `/api/v1/conversations/invites/${expiredCode}`,
      carol.accessToken,
    );
    expect(expiredPreview.status).toBe(404);
    const expiredAccept = await h.post(
      `/api/v1/conversations/invites/${expiredCode}/accept`,
      carol.accessToken,
    );
    expect(expiredAccept.status).toBe(404);
  });

  it('verlangt Authentifizierung für Vorschau und Beitritt', async () => {
    const alice = await h.register('alice');
    const bob = await h.register('bob');
    const conversationId = await createGroup(alice, [bob]);
    const created = await h.post(
      `/api/v1/conversations/${conversationId}/invites`,
      alice.accessToken,
    );
    const code = created.body.invite.code as string;

    expect((await h.get(`/api/v1/conversations/invites/${code}`, '')).status).toBe(401);
    expect((await h.post(`/api/v1/conversations/invites/${code}/accept`, '')).status).toBe(401);
  });
});
