import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createHarness,
  integrationEnabled,
  TEST_MANAGER_TOKEN,
  type IntegrationHarness,
} from './harness';

/**
 * Admin-/Händler-API gegen echte Postgres/Redis.
 *
 * Aktivierung:
 *   NEXUS_TEST_DATABASE_URL=postgres://nexus:nexus-dev-password@localhost:5432/nexus_test
 *   NEXUS_TEST_REDIS_URL=redis://localhost:6379
 */
describe.runIf(integrationEnabled)('Admin-API (Postgres + Redis)', () => {
  let harness: IntegrationHarness;
  const manager = TEST_MANAGER_TOKEN;
  const defaultPassword = 'ein-sehr-langes-passwort';

  beforeAll(async () => {
    harness = await createHarness();
  });

  beforeEach(async () => {
    await harness.reset();
  });

  afterAll(async () => {
    // Settings-Test darf nachfolgende Integrationstests nicht mit
    // registrationOpen=false zurücklassen (Default ist „offen“).
    if (harness) {
      await harness.database.pool.query("delete from app_settings where key = 'registrationOpen'");
    }
    await harness?.close();
  });

  async function createUser(
    handle: string,
    options: { password?: string; displayName?: string; isAdmin?: boolean } = {},
  ) {
    const response = await harness.post('/api/v1/admin/users', manager, {
      handle,
      password: options.password ?? defaultPassword,
      ...(options.displayName ? { displayName: options.displayName } : {}),
      ...(options.isAdmin === undefined ? {} : { isAdmin: options.isAdmin }),
    });
    expect(response.status).toBe(200);
    return response.body.user as {
      id: string;
      handle: string;
      displayName: string;
      isAdmin: boolean;
      isDisabled: boolean;
      createdAt: string;
      lastSeenAt: string | null;
    };
  }

  it('verlangt den Manager-Token (fehlt/falsch/fremder Nutzer → 401)', async () => {
    const missing = await harness.get('/api/v1/admin/stats', '');
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe('manager_unauthorized');

    const wrong = await harness.get('/api/v1/admin/stats', 'falscher-token');
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('manager_unauthorized');

    const user = await harness.register('normaler.nutzer');
    const userToken = await harness.get('/api/v1/admin/stats', user.accessToken);
    expect(userToken.status).toBe(401);
    expect(userToken.body.error.code).toBe('manager_unauthorized');

    const ok = await harness.get('/api/v1/admin/stats', manager);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ users: 1, disabledUsers: 0 });
  });

  it('legt Nutzer an und der neue Nutzer kann sich anmelden', async () => {
    const created = await createUser('admin.neu', { displayName: 'Admin Neu' });
    expect(created.handle).toBe('admin.neu');
    expect(created.displayName).toBe('Admin Neu');
    expect(created.isAdmin).toBe(false);
    expect(created.isDisabled).toBe(false);
    expect(created.lastSeenAt).toBeNull();

    const loggedIn = await harness.login('admin.neu', { deviceName: 'admin-neu-device' });
    const me = await harness.get('/api/v1/me', loggedIn.accessToken);
    expect(me.status).toBe(200);
    expect(me.body.user.handle).toBe('admin.neu');
  });

  it('deaktiviert Nutzer, widerruft Sessions/Geräte und blockiert Login', async () => {
    const created = await createUser('deaktiviert');
    const loggedIn = await harness.login('deaktiviert', { deviceName: 'disable-device' });

    const patched = await harness.patch(`/api/v1/admin/users/${created.id}`, manager, {
      isDisabled: true,
    });
    expect(patched.status).toBe(200);
    expect(patched.body.user.isDisabled).toBe(true);

    const login = await harness.post('/api/v1/auth/login', null, {
      handle: 'deaktiviert',
      password: defaultPassword,
    });
    expect(login.status).toBe(403);
    expect(login.body.error.code).toBe('account_disabled');

    const afterRevoke = await harness.get('/api/v1/me', loggedIn.accessToken);
    expect(afterRevoke.status).toBe(401);

    const sessions = await harness.database.pool.query(
      'select count(*)::int as count from sessions where user_id = $1 and revoked_at is null',
      [created.id],
    );
    expect(sessions.rows[0].count).toBe(0);
    const devices = await harness.database.pool.query(
      'select count(*)::int as count from devices where user_id = $1 and revoked_at is null',
      [created.id],
    );
    expect(devices.rows[0].count).toBe(0);
  });

  it('setzt ein neues Passwort, beendet Sessions und invalidiert den alten Refresh-Token', async () => {
    const created = await createUser('passwort.reset');
    const loggedIn = await harness.login('passwort.reset', { deviceName: 'reset-device' });
    const resetPassword = 'noch-ein-anderes-langes-passwort';

    const reset = await harness.post(`/api/v1/admin/users/${created.id}/password`, manager, {
      password: resetPassword,
    });
    expect(reset.status).toBe(200);
    expect(reset.body).toEqual({ ok: true, revokedSessions: 1, revokedPasskeys: 0 });

    const refresh = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie: loggedIn.cookie },
    });
    expect(refresh.statusCode).toBe(401);

    const oldLogin = await harness.post('/api/v1/auth/login', null, {
      handle: 'passwort.reset',
      password: defaultPassword,
    });
    expect(oldLogin.status).toBe(401);
    expect(oldLogin.body.error.code).toBe('invalid_credentials');

    const newLogin = await harness.post('/api/v1/auth/login', null, {
      handle: 'passwort.reset',
      password: resetPassword,
    });
    expect(newLogin.status).toBe(200);
  });

  it('löscht mit revokePasskeys=true alle Passkeys (Login damit unmöglich)', async () => {
    const created = await createUser('passkey.reset');
    await harness.database.pool.query(
      `INSERT INTO webauthn_credentials (user_id, credential_id, public_key)
       VALUES ($1, $2, $3)`,
      [created.id, Buffer.from('fake-credential-id'), Buffer.from('fake-public-key')],
    );

    const before = await harness.post('/api/v1/auth/webauthn/login/options', null, {
      handle: 'passkey.reset',
    });
    expect(before.status).toBe(200);
    expect(before.body.options.allowCredentials).toHaveLength(1);

    const reset = await harness.post(`/api/v1/admin/users/${created.id}/password`, manager, {
      password: 'passkey-reset-neues-passwort',
      revokePasskeys: true,
    });
    expect(reset.status).toBe(200);
    expect(reset.body).toEqual({ ok: true, revokedSessions: 0, revokedPasskeys: 1 });

    const after = await harness.post('/api/v1/auth/webauthn/login/options', null, {
      handle: 'passkey.reset',
    });
    expect(after.status).toBe(200);
    expect(after.body.options.allowCredentials ?? []).toHaveLength(0);

    const remaining = await harness.database.pool.query(
      'SELECT count(*)::int AS count FROM webauthn_credentials WHERE user_id = $1',
      [created.id],
    );
    expect(remaining.rows[0].count).toBe(0);

    const audit = await harness.database.pool.query(
      "SELECT count(*)::int AS count FROM audit_log WHERE action = 'admin.user.passkeys.revoke' AND target = $1",
      [created.id],
    );
    expect(audit.rows[0].count).toBe(1);
  });

  it('schließt die Registrierung, Admin-Anlage bleibt erlaubt', async () => {
    const closed = await harness.patch('/api/v1/admin/settings', manager, {
      registrationOpen: false,
    });
    expect(closed.status).toBe(200);
    expect(closed.body.registrationOpen).toBe(false);

    const settings = await harness.get('/api/v1/admin/settings', manager);
    expect(settings.body.registrationOpen).toBe(false);

    const registration = await harness.post('/api/v1/auth/register', null, {
      handle: 'sollte.scheitern',
      displayName: 'Sollte scheitern',
      password: defaultPassword,
    });
    expect(registration.status).toBe(403);
    expect(registration.body.error.code).toBe('registration_closed');

    await createUser('trotzdem.angelegt');
  });

  it('Settings-Default ist offen und PATCH persistiert', async () => {
    const initial = await harness.get('/api/v1/admin/settings', manager);
    expect(initial.status).toBe(200);
    expect(initial.body).toEqual({ registrationOpen: true });

    await harness.patch('/api/v1/admin/settings', manager, { registrationOpen: false });
    const persisted = await harness.get('/api/v1/admin/settings', manager);
    expect(persisted.body.registrationOpen).toBe(false);

    await harness.patch('/api/v1/admin/settings', manager, { registrationOpen: true });
    const reopened = await harness.get('/api/v1/admin/settings', manager);
    expect(reopened.body.registrationOpen).toBe(true);
  });

  it('fehlender oder korrupter Settings-Wert schließt die Registrierung (fail-closed)', async () => {
    await harness.database.pool.query("delete from app_settings where key = 'registrationOpen'");

    const missing = await harness.get('/api/v1/admin/settings', manager);
    expect(missing.body.registrationOpen).toBe(false);
    const registration = await harness.post('/api/v1/auth/register', null, {
      handle: 'fail.closed',
      displayName: 'Fail Closed',
      password: defaultPassword,
    });
    expect(registration.status).toBe(403);
    expect(registration.body.error.code).toBe('registration_closed');

    await harness.database.pool.query(
      `INSERT INTO app_settings (key, value) VALUES ('registrationOpen', '"yes"'::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    );
    const corrupt = await harness.get('/api/v1/admin/settings', manager);
    expect(corrupt.body.registrationOpen).toBe(false);
  });

  it('liefert plausible Stats und paginierte Nutzerliste', async () => {
    const alice = await createUser('alice.admin');
    await createUser('bob.admin');
    const carol = await createUser('carol.admin');
    await harness.patch(`/api/v1/admin/users/${carol.id}`, manager, { isDisabled: true });
    await harness.login('alice.admin', { deviceName: 'alice-device' });
    await harness.database.pool.query(
      `INSERT INTO attachments
         (uploader_user_id, status, object_prefix, chunk_size, chunk_count, total_bytes, ciphertext_sha256)
       VALUES ($1, 'complete', 'stats-complete', 1024, 1, 123, $2),
              ($1, 'pending',  'stats-pending',  1024, 1, 999, $2)`,
      [alice.id, Buffer.alloc(32, 1)],
    );

    const stats = await harness.get('/api/v1/admin/stats', manager);
    expect(stats.status).toBe(200);
    expect(stats.body.users).toBe(3);
    expect(stats.body.disabledUsers).toBe(1);
    expect(stats.body.activeSessions).toBe(1);
    expect(stats.body.conversations).toBe(0);
    expect(stats.body.messages).toBe(0);
    // Nur abgeschlossene Anhänge zählen (123), nicht der pending-Upload (999).
    expect(stats.body.storageBytes).toBe(123);

    const first = await harness.get('/api/v1/admin/users?limit=2', manager);
    expect(first.status).toBe(200);
    expect(first.body.users).toHaveLength(2);
    expect(first.body.nextCursor).toBeTruthy();

    const second = await harness.get(
      `/api/v1/admin/users?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`,
      manager,
    );
    expect(second.status).toBe(200);
    expect(second.body.users).toHaveLength(1);
    expect(second.body.users[0].id).toBe(carol.id);

    const filtered = await harness.get('/api/v1/admin/users?query=bob', manager);
    expect(filtered.body.users).toHaveLength(1);
    expect(filtered.body.users[0].handle).toBe('bob.admin');

    const aliceRow = first.body.users.find((user: { id: string }) => user.id === alice.id);
    expect(aliceRow.lastSeenAt).toBeTruthy();
  });

  it('widerruft alle Sessions über den bestehenden Revoke-Pfad', async () => {
    const created = await createUser('revoke.me');
    const loggedIn = await harness.login('revoke.me', { deviceName: 'revoke-device' });

    const revoked = await harness.post(
      `/api/v1/admin/users/${created.id}/revoke-sessions`,
      manager,
    );
    expect(revoked.status).toBe(200);
    expect(revoked.body.revoked).toBe(1);

    const after = await harness.get('/api/v1/me', loggedIn.accessToken);
    expect(after.status).toBe(401);

    // Konto ist nicht deaktiviert: erneuter Login funktioniert.
    const again = await harness.login('revoke.me', { deviceName: 'revoke-device-2' });
    expect(again.accessToken).toBeTruthy();
  });

  it('auditiert Admin-Aktionen ohne Secrets', async () => {
    const created = await createUser('audit.me');
    await harness.patch(`/api/v1/admin/users/${created.id}`, manager, { isAdmin: true });
    await harness.post(`/api/v1/admin/users/${created.id}/password`, manager, {
      password: 'audit-neues-langes-passwort',
    });
    await harness.post(`/api/v1/admin/users/${created.id}/revoke-sessions`, manager);
    await harness.patch('/api/v1/admin/settings', manager, { registrationOpen: false });

    const rows = await harness.database.pool.query(
      `select action, actor_user_id, target, meta from audit_log
       where action like 'admin.%' order by id`,
    );
    const actions = rows.rows.map((row: { action: string }) => row.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'admin.user.create',
        'admin.user.update',
        'admin.user.password',
        'admin.user.sessions.revoke',
        'admin.settings.update',
      ]),
    );
    for (const row of rows.rows) {
      expect(row.actor_user_id).toBeNull();
      expect(JSON.stringify(row.meta ?? {})).not.toMatch(/passwort|password/i);
    }
  });

  it('verlangt den Manager-Token für das Audit-Log', async () => {
    const missing = await harness.get('/api/v1/admin/audit', '');
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe('manager_unauthorized');

    const wrong = await harness.get('/api/v1/admin/audit', 'falscher-token');
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('manager_unauthorized');

    const user = await harness.register('audit.leser');
    const userToken = await harness.get('/api/v1/admin/audit', user.accessToken);
    expect(userToken.status).toBe(401);
    expect(userToken.body.error.code).toBe('manager_unauthorized');
  });

  it('liefert Audit-Log mit Filtern, Pagination und Sortierung', async () => {
    const actor = await createUser('audit.actor');
    // Die Admin-Anlage selbst erzeugt einen Audit-Eintrag — für deterministische
    // Erwartungen leeren und anschließend definierte Zeilen einfügen.
    await harness.database.pool.query('delete from audit_log');

    async function seed(row: {
      action: string;
      actorUserId?: string;
      target?: string;
      ip?: string;
      meta?: Record<string, unknown>;
      createdAt: string;
    }): Promise<number> {
      const result = await harness.database.pool.query(
        `insert into audit_log (actor_user_id, action, target, ip, meta, created_at)
         values ($1, $2, $3, $4, $5, $6) returning id`,
        [
          row.actorUserId ?? null,
          row.action,
          row.target ?? null,
          row.ip ?? null,
          row.meta === undefined ? null : JSON.stringify(row.meta),
          row.createdAt,
        ],
      );
      return Number(result.rows[0].id);
    }

    const r1 = await seed({
      actorUserId: actor.id,
      action: 'user.login',
      target: 'Alice@Example.com',
      ip: '10.0.0.1',
      meta: { kind: 'login' },
      createdAt: '2026-01-01T10:00:00Z',
    });
    const r2 = await seed({
      actorUserId: actor.id,
      action: 'session.created',
      target: 'device-1',
      createdAt: '2026-01-01T11:00:00Z',
    });
    const r3 = await seed({
      actorUserId: actor.id,
      action: 'session.revoked',
      target: 'device-2',
      createdAt: '2026-01-01T12:00:00Z',
    });
    const r4 = await seed({
      action: 'admin.settings.update',
      target: 'registrationOpen',
      meta: { registrationOpen: false },
      createdAt: '2026-01-01T13:00:00Z',
    });
    const r5 = await seed({
      action: 'user.login',
      target: 'attempt',
      createdAt: '2026-01-01T14:00:00Z',
    });

    // Sortierung: neueste (höchste ID) zuerst.
    const first = await harness.get('/api/v1/admin/audit?limit=2', manager);
    expect(first.status).toBe(200);
    expect(first.body.entries.map((entry: { id: number }) => entry.id)).toEqual([r5, r4]);
    expect(first.body.nextBefore).toBe(r4);
    expect(first.body.entries[0]).toEqual({
      id: r5,
      action: 'user.login',
      actorUserId: null,
      actorHandle: null,
      target: 'attempt',
      ip: null,
      meta: null,
      createdAt: '2026-01-01T14:00:00.000Z',
    });

    // Keyset-Pagination über `before`: keine Duplikate, letzte Seite endet.
    const second = await harness.get(
      `/api/v1/admin/audit?limit=2&before=${first.body.nextBefore}`,
      manager,
    );
    expect(second.body.entries.map((entry: { id: number }) => entry.id)).toEqual([r3, r2]);
    expect(second.body.nextBefore).toBe(r2);

    const third = await harness.get(
      `/api/v1/admin/audit?limit=2&before=${second.body.nextBefore}`,
      manager,
    );
    expect(third.body.entries.map((entry: { id: number }) => entry.id)).toEqual([r1]);
    expect(third.body.nextBefore).toBeNull();

    // Exakter Aktionsfilter inkl. Actor-Join und unverändertem meta.
    const login = await harness.get('/api/v1/admin/audit?action=user.login', manager);
    expect(login.body.entries.map((entry: { id: number }) => entry.id)).toEqual([r5, r1]);
    expect(login.body.entries[1]).toMatchObject({
      actorUserId: actor.id,
      actorHandle: 'audit.actor',
      target: 'Alice@Example.com',
      ip: '10.0.0.1',
      meta: { kind: 'login' },
    });

    // Präfixfilter.
    const sessions = await harness.get('/api/v1/admin/audit?action=session.*', manager);
    expect(sessions.body.entries.map((entry: { id: number }) => entry.id)).toEqual([r3, r2]);

    // Actor-Filter.
    const byActor = await harness.get(`/api/v1/admin/audit?actorUserId=${actor.id}`, manager);
    expect(byActor.body.entries.map((entry: { id: number }) => entry.id)).toEqual([r3, r2, r1]);

    // Target-Teilstring, case-insensitive.
    const byTarget = await harness.get('/api/v1/admin/audit?target=DEVICE', manager);
    expect(byTarget.body.entries.map((entry: { id: number }) => entry.id)).toEqual([r3, r2]);

    // Zeitraum inklusive Grenzen.
    const range = await harness.get(
      `/api/v1/admin/audit?from=${encodeURIComponent('2026-01-01T11:00:00Z')}` +
        `&to=${encodeURIComponent('2026-01-01T13:00:00Z')}`,
      manager,
    );
    expect(range.body.entries.map((entry: { id: number }) => entry.id)).toEqual([r4, r3, r2]);

    // Leerer Treffer.
    const empty = await harness.get('/api/v1/admin/audit?action=does.not.exist', manager);
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ entries: [], nextBefore: null });

    // Limit-Grenzen und ungültige Filter → 400 vor der DB-Abfrage.
    expect((await harness.get('/api/v1/admin/audit?limit=1', manager)).status).toBe(200);
    expect((await harness.get('/api/v1/admin/audit?limit=200', manager)).status).toBe(200);
    expect((await harness.get('/api/v1/admin/audit?limit=0', manager)).status).toBe(400);
    expect((await harness.get('/api/v1/admin/audit?limit=201', manager)).status).toBe(400);
    expect((await harness.get('/api/v1/admin/audit?before=0', manager)).status).toBe(400);
    expect((await harness.get('/api/v1/admin/audit?action=*', manager)).status).toBe(400);
    expect((await harness.get('/api/v1/admin/audit?action=session*foo', manager)).status).toBe(400);
    expect((await harness.get('/api/v1/admin/audit?actorUserId=kein-uuid', manager)).status).toBe(
      400,
    );
    expect(
      (
        await harness.get(
          '/api/v1/admin/audit?from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z',
          manager,
        )
      ).status,
    ).toBe(400);
  });
});
