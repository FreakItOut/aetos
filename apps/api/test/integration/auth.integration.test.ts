import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createIdentity,
  createInboundSession,
  createOutboundSession,
  deviceKeyUploadToApi,
  generateOneTimePrekeys,
  generateSignedPrekey,
  prekeyBundleFromApi,
  utf8Decode,
  utf8Encode,
} from '@nexus/crypto';
import { buildApp } from '../../src/app';
import { SocketProbe, openSocketRaw } from './socket-probe';
import { loadConfig } from '../../src/config';
import { createDatabase, type DatabaseHandle } from '../../src/db/client';
import { totpCode } from '../../src/lib/totp';
import { createRedis, type RedisHandles } from '../../src/redis';

/**
 * Integrationstests gegen echte Postgres-/Redis-Instanzen.
 *
 * Aktivieren (docker compose up -d postgres redis):
 *   NEXUS_TEST_DATABASE_URL=postgres://nexus:nexus-dev-password@localhost:5432/nexus_test \
 *   NEXUS_TEST_REDIS_URL=redis://localhost:6379 \
 *   pnpm --filter @nexus/api test:integration
 *
 * Testdatenbank getrennt halten von der Entwicklungsdatenbank!
 */
const DATABASE_URL = process.env['NEXUS_TEST_DATABASE_URL'];
const REDIS_URL = process.env['NEXUS_TEST_REDIS_URL'];
const enabled = Boolean(DATABASE_URL && REDIS_URL);

if (!enabled) {
  // Sichtbarer Hinweis statt stiller Überspringung.
  console.info(
    '[integration] übersprungen — setze NEXUS_TEST_DATABASE_URL und NEXUS_TEST_REDIS_URL.',
  );
}

describe.runIf(enabled)('Auth- & Echtzeit-Flows (Postgres + Redis)', () => {
  let app: FastifyInstance;
  let database: DatabaseHandle;
  let redis: RedisHandles;
  let listening = false;

  beforeAll(async () => {
    const config = await loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: DATABASE_URL ?? '',
      REDIS_URL: REDIS_URL ?? '',
      RATE_LIMIT_DISABLED: 'true',
      LOG_LEVEL: 'silent',
      // Entwicklungsschlüssel sind flüchtig — im Test in Ordnung.
    });
    database = createDatabase(config.databaseUrl, { max: 5 });
    await migrate(database.db, {
      migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
    });
    redis = createRedis(config.redisUrl);
    const built = await buildApp({
      config,
      db: database.db,
      pool: database.pool,
      redis: redis.client,
      subscriber: redis.subscriber,
    });
    app = built.app;
    await app.ready();
  });

  beforeEach(async () => {
    await database.pool.query(
      'TRUNCATE TABLE audit_log, app_settings, totp_recovery_codes, sessions, devices, webauthn_credentials, users RESTART IDENTITY CASCADE',
    );
    await database.pool.query(
      "INSERT INTO app_settings (key, value) VALUES ('registrationOpen', 'true'::jsonb) ON CONFLICT (key) DO NOTHING",
    );
    const keys = [
      ...(await redis.client.keys('presence:*')),
      ...(await redis.client.keys('revoked:*')),
      ...(await redis.client.keys('mfa:ticket:*')),
      ...(await redis.client.keys('wch:*')),
      ...(await redis.client.keys('claim-budget:*')),
      ...(await redis.client.keys('claim-first:*')),
    ];
    if (keys.length > 0) await redis.client.del(...keys);
  });

  afterAll(async () => {
    await app?.close();
    await database?.pool.end();
    await redis?.close();
  });

  // ── Helfer ─────────────────────────────────────────────────────────

  interface Registered {
    id: string;
    accessToken: string;
    cookie: string;
  }

  async function register(
    handle: string,
    password = 'ein-sehr-langes-passwort',
  ): Promise<Registered> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { handle, displayName: handle.toUpperCase(), password },
    });
    expect(response.statusCode).toBe(201);
    const body = response.json();
    return {
      id: body.user.id,
      accessToken: body.accessToken.token,
      cookie: cookieValue(response.headers['set-cookie']),
    };
  }

  function cookieValue(header: string | string[] | undefined): string {
    const raw = Array.isArray(header) ? header[0] : header;
    if (!raw) throw new Error('Set-Cookie fehlt');
    return raw.split(';')[0] ?? '';
  }

  function bearer(token: string): Record<string, string> {
    return { authorization: `Bearer ${token}` };
  }

  async function openSocket(url: string): Promise<SocketProbe> {
    return SocketProbe.open(url);
  }

  async function ensureListening(): Promise<number> {
    if (!listening) {
      await app.listen({ host: '127.0.0.1', port: 0 });
      listening = true;
    }
    const address = app.server.address();
    if (typeof address !== 'object' || address === null) throw new Error('kein Port');
    return address.port;
  }

  async function wsTicket(token: string): Promise<string> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/ws/ticket',
      headers: bearer(token),
    });
    expect(response.statusCode).toBe(200);
    return response.json().ticket as string;
  }

  // ── Tests ──────────────────────────────────────────────────────────

  it('registriert, authentifiziert und rotiert Refresh-Tokens mit Reuse-Erkennung', async () => {
    const alice = await register('alice');

    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: bearer(alice.accessToken),
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.handle).toBe('alice');
    expect(me.json().totpEnabled).toBe(false);
    expect(me.json().passkeyCount).toBe(0);

    // Anmeldung mit denselben Zugangsdaten
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { handle: 'alice', password: 'ein-sehr-langes-passwort' },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().status).toBe('ok');

    // Rotation
    const rotated = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie: alice.cookie },
    });
    expect(rotated.statusCode).toBe(200);
    const newCookie = cookieValue(rotated.headers['set-cookie']);
    const newToken = rotated.json().accessToken.token as string;
    expect(newCookie).not.toBe(alice.cookie);

    // Alter Token innerhalb des Toleranzfensters → klarer 401 ohne Familien-Revoke
    const reuse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie: alice.cookie },
    });
    expect(reuse.statusCode).toBe(401);
    expect(reuse.json().error.code).toBe('refresh_rotated');

    // Neuer Cookie funktioniert weiterhin (kein Revoke durch das Toleranzfenster)
    const again = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie: newCookie },
    });
    expect(again.statusCode).toBe(200);

    // Der per Rotation ausgestellte Access-Token ist gültig
    const meAgain = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: bearer(newToken),
    });
    expect(meAgain.statusCode).toBe(200);
  });

  it('gibt bei falschen Zugangsdaten keine Nutzerexistenz preis', async () => {
    await register('alice');

    const wrongPassword = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { handle: 'alice', password: 'definitiv-falsch-lang' },
    });
    expect(wrongPassword.statusCode).toBe(401);
    expect(wrongPassword.json().error.code).toBe('invalid_credentials');

    const unknownUser = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { handle: 'gibtesnicht', password: 'definitiv-falsch-lang' },
    });
    expect(unknownUser.statusCode).toBe(401);
    expect(unknownUser.json().error.code).toBe('invalid_credentials');
    expect(unknownUser.json().error.message).toBe(wrongPassword.json().error.message);
  });

  it('macht Access-Tokens beim Session-Widerruf sofort ungültig', async () => {
    const alice = await register('alice');

    const sessions = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/sessions',
      headers: bearer(alice.accessToken),
    });
    expect(sessions.statusCode).toBe(200);
    const current = sessions.json().sessions.find((entry: { current: boolean }) => entry.current);
    expect(current).toBeTruthy();

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/auth/sessions/${current.id}`,
      headers: bearer(alice.accessToken),
    });

    const afterRevoke = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: bearer(alice.accessToken),
    });
    expect(afterRevoke.statusCode).toBe(401);
    expect(afterRevoke.json().error.code).toBe('session_revoked');
  });

  it('beendet beim Geräte-Widerruf alle Sitzungen dieses Geräts', async () => {
    const alice = await register('alice');
    const devices = await app.inject({
      method: 'GET',
      url: '/api/v1/devices',
      headers: bearer(alice.accessToken),
    });
    expect(devices.statusCode).toBe(200);
    expect(devices.json().devices).toHaveLength(1);

    const deviceId = devices.json().devices[0].id as string;
    const revoke = await app.inject({
      method: 'POST',
      url: `/api/v1/devices/${deviceId}/revoke`,
      headers: bearer(alice.accessToken),
    });
    expect(revoke.statusCode).toBe(200);

    const afterRevoke = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: bearer(alice.accessToken),
    });
    expect(afterRevoke.statusCode).toBe(401);
  });

  it('führt das Nutzerverzeichnis mit Präsenz-Schnappschuss', async () => {
    await register('alice');
    await register('bob');
    const alice = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { handle: 'alice', password: 'ein-sehr-langes-passwort' },
    });
    const token = alice.json().accessToken.token as string;

    const users = await app.inject({ method: 'GET', url: '/api/v1/users', headers: bearer(token) });
    expect(users.statusCode).toBe(200);
    const handles = users.json().users.map((entry: { handle: string }) => entry.handle);
    expect(handles).toEqual(['bob']);
    expect(users.json().users[0].presence.status).toBe('offline');
  });

  it('verteilt Präsenz live über zwei WebSocket-Verbindungen', async () => {
    const alice = await register('alice');
    const bob = await register('bob');
    const port = await ensureListening();

    const aliceSocket = await openSocket(
      `ws://127.0.0.1:${port}/ws?ticket=${await wsTicket(alice.accessToken)}`,
    );
    const bobSocket = await openSocket(
      `ws://127.0.0.1:${port}/ws?ticket=${await wsTicket(bob.accessToken)}`,
    );

    const aliceHello = await aliceSocket.next((msg) => msg.type === 'hello');
    expect(aliceHello.userId).toBe(alice.id);
    const bobHello = await bobSocket.next((msg) => msg.type === 'hello');
    expect(bobHello.userId).toBe(bob.id);

    // Alice abonniert Bobs Präsenz
    aliceSocket.send({ type: 'presence.subscribe', userIds: [bob.id] });
    const snapshot = await aliceSocket.next(
      (msg) => msg.type === 'presence.snapshot',
      15_000,
      'presence.snapshot',
    );
    expect(snapshot.entries).toHaveLength(1);

    // Bobs Online-Broadcast kann vor dem Abonnement eingetroffen sein. Deshalb
    // das Event nach dem Subscribe bewusst erneut auslösen und bei Timeout
    // genau einmal wiederholen (echte Live-Zustellung, keine Assertion-Schwächung).
    bobSocket.send({ type: 'presence.set', status: 'online' });
    const update = await aliceSocket.nextWithRetry(
      (msg) => msg.type === 'presence.updated' && msg.entry.userId === bob.id,
      {
        timeoutMs: 15_000,
        attempts: 2,
        label: 'presence.updated',
        onRetry: () => bobSocket.send({ type: 'presence.set', status: 'online' }),
      },
    );
    expect(['online', 'idle', 'dnd']).toContain(update.entry.status);

    // Ping/Pong über die Verbindung
    aliceSocket.send({ type: 'ping', t: 42 });
    const pong = await aliceSocket.next((msg) => msg.type === 'pong', 15_000, 'pong');
    expect(pong.t).toBe(42);

    aliceSocket.close();
    bobSocket.close();
  }, 30_000);

  it('erzwingt TOTP beim Login und liefert Recovery-Codes', async () => {
    const alice = await register('alice');

    const setup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/setup',
      headers: bearer(alice.accessToken),
    });
    expect(setup.statusCode).toBe(200);
    const secret = setup.json().secret as string;
    expect(setup.json().qrDataUrl).toMatch(/^data:image\/png;base64,/);

    const enable = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/enable',
      headers: bearer(alice.accessToken),
      payload: { code: totpCode(secret) },
    });
    expect(enable.statusCode).toBe(200);
    const recoveryCodes = enable.json().recoveryCodes as string[];
    expect(recoveryCodes).toHaveLength(10);

    // Login verlangt jetzt den zweiten Faktor
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { handle: 'alice', password: 'ein-sehr-langes-passwort' },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().status).toBe('mfa_required');
    const mfaToken = login.json().mfaToken as string;

    // Falscher Code
    const wrong = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/verify',
      payload: { mfaToken, code: '000000' },
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error.code).toBe('mfa_invalid');

    // MFA-Ticket ist verbraucht → erneut anmelden
    const login2 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { handle: 'alice', password: 'ein-sehr-langes-passwort' },
    });
    const mfaToken2 = login2.json().mfaToken as string;

    // Gültiger TOTP-Code
    const verified = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/verify',
      payload: { mfaToken: mfaToken2, code: totpCode(secret) },
    });
    expect(verified.statusCode).toBe(200);
    expect(verified.json().status).toBe('ok');

    // Recovery-Code funktioniert ebenfalls (einmalig)
    const login3 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { handle: 'alice', password: 'ein-sehr-langes-passwort' },
    });
    const recovery = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/verify',
      payload: { mfaToken: login3.json().mfaToken, code: recoveryCodes[0] },
    });
    expect(recovery.statusCode, JSON.stringify(recovery.json())).toBe(200);

    const login4 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { handle: 'alice', password: 'ein-sehr-langes-passwort' },
    });
    const secondUse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/totp/verify',
      payload: { mfaToken: login4.json().mfaToken, code: recoveryCodes[0] },
    });
    expect(secondUse.statusCode).toBe(401);
  });

  it('verweigert WebSocket-Verbindungen mit ungültigem oder verbrauchtem Ticket', async () => {
    const alice = await register('alice');
    const port = await ensureListening();
    const ticket = await wsTicket(alice.accessToken);

    const first = await openSocket(`ws://127.0.0.1:${port}/ws?ticket=${ticket}`);
    await first.next((msg) => msg.type === 'hello');
    first.close();

    // Einmaligkeit: dasselbe Ticket ist verbraucht
    const reused = await openSocketRaw(`ws://127.0.0.1:${port}/ws?ticket=${ticket}`);
    const closeCode = await reused.closed;
    expect(closeCode).toBeGreaterThanOrEqual(4000);

    const bogus = await openSocketRaw(`ws://127.0.0.1:${port}/ws?ticket=voelliger-quatsch`);
    expect(await bogus.closed).toBeGreaterThanOrEqual(4000);
  });

  // ── Phase 2: E2EE-Schlüsselverteilung ─────────────────────────────────

  it('lädt Schlüssel hoch, claimt One-Time-Prekeys genau einmal und erlaubt echtes X3DH', async () => {
    const alice = await register('alice');
    const bob = await register('bob');

    // Gemeinsame Konversation ist Voraussetzung für Geräte-/Prekey-Zugriff.
    const conversation = await app.inject({
      method: 'POST',
      url: '/api/v1/conversations',
      headers: bearer(alice.accessToken),
      payload: { kind: 'dm', memberHandles: ['bob'] },
    });
    expect(conversation.statusCode, conversation.body).toBe(201);

    const aliceDevices = await app.inject({
      method: 'GET',
      url: '/api/v1/devices',
      headers: bearer(alice.accessToken),
    });
    expect(aliceDevices.statusCode).toBe(200);
    const aliceDeviceId = aliceDevices.json().devices[0].id as string;

    // Alice erzeugt echte Prekeys und lädt sie hoch.
    const aliceIdentity = createIdentity();
    const aliceSignedPrekey = generateSignedPrekey(aliceIdentity, 1);
    const aliceOneTimePrekeys = generateOneTimePrekeys(1, 5);
    const upload = deviceKeyUploadToApi({
      identity: aliceIdentity,
      signedPrekey: aliceSignedPrekey,
      oneTimePrekeys: aliceOneTimePrekeys,
      registrationId: 4711,
    });

    const uploadResponse = await app.inject({
      method: 'PUT',
      url: '/api/v1/keys/device',
      headers: bearer(alice.accessToken),
      payload: upload,
    });
    expect(uploadResponse.statusCode).toBe(200);
    expect(uploadResponse.json().storedOneTimePrekeys).toBe(5);
    expect(uploadResponse.json().availableOneTimePrekeys).toBe(5);
    expect(uploadResponse.json().identityFingerprint).toMatch(/^[0-9a-f]{16}$/);

    // Eigene Gerätesicht zeigt hasKeys.
    const devices = await app.inject({
      method: 'GET',
      url: `/api/v1/users/${alice.id}/devices`,
      headers: bearer(alice.accessToken),
    });
    expect(devices.statusCode).toBe(200);
    expect(devices.json().devices[0].hasKeys).toBe(true);

    // Bob claimt alice-Gerät: erster Claim = Bootstrap (ohne Interaktion
    // erlaubt). Weitere brauchen eine Nachricht des Ziels; Budget 5/Stunde.
    const bundles: Array<Record<string, unknown>> = [];
    const claimOnce = async (): Promise<number> => {
      const claim = await app.inject({
        method: 'POST',
        url: '/api/v1/keys/claim',
        headers: bearer(bob.accessToken),
        payload: { userId: alice.id, deviceIds: [aliceDeviceId] },
      });
      if (claim.statusCode === 200) {
        const claimBundles = claim.json().bundles as Array<Record<string, unknown>>;
        expect(claimBundles).toHaveLength(1);
        bundles.push(claimBundles[0]!);
      }
      return claim.statusCode;
    };

    expect(await claimOnce()).toBe(200);

    // Alice sendet eine Nachricht in der gemeinsamen DM → Interaktionsnachweis.
    const interaction = await app.inject({
      method: 'POST',
      url: `/api/v1/conversations/${conversation.json().id}/messages`,
      headers: bearer(alice.accessToken),
      payload: {
        clientId: crypto.randomUUID(),
        kind: 'text',
        envelopes: [{ recipientDeviceId: aliceDeviceId, header: null, ciphertext: 'AAAA' }],
      },
    });
    expect(interaction.statusCode, interaction.body).toBe(201);

    // Fremde Gerätesicht jetzt erlaubt.
    const bobSeesAlice = await app.inject({
      method: 'GET',
      url: `/api/v1/users/${alice.id}/devices`,
      headers: bearer(bob.accessToken),
    });
    expect(bobSeesAlice.statusCode).toBe(200);

    for (let attempt = 1; attempt < 5; attempt += 1) {
      expect(await claimOnce()).toBe(200);
    }
    expect(await claimOnce()).toBe(429);

    const opkIds = bundles.map((bundle) => {
      const oneTimePrekey = bundle['oneTimePrekey'] as { id: number } | null;
      return oneTimePrekey ? oneTimePrekey.id : null;
    });
    expect(opkIds).toHaveLength(5);
    expect(opkIds.every((id) => typeof id === 'number')).toBe(true);
    expect(new Set(opkIds).size).toBe(5);

    // Jetzt der kryptografische Beweis: Bob baut aus dem geclaimten Bundle
    // eine echte X3DH-Session, Alice die Gegenseite — die Nachricht entschlüsselt.
    const bobIdentity = createIdentity();
    const claimedBundle = prekeyBundleFromApi(bundles[0] as never);
    const outbound = createOutboundSession({ identity: bobIdentity, bundle: claimedBundle });

    const usedOpkId = outbound.initialMessage.oneTimePrekeyId!;
    const aliceInbound = createInboundSession({
      identity: aliceIdentity,
      signedPrekey: aliceSignedPrekey,
      oneTimePrekey: aliceOneTimePrekeys.find((prekey) => prekey.id === usedOpkId)!,
      initialMessage: outbound.initialMessage,
    });

    const encrypted = outbound.session.encrypt(utf8Encode('verschlüsselte Grüße über den Server'));
    expect(utf8Decode(aliceInbound.session.decrypt(encrypted.header, encrypted.ciphertext))).toBe(
      'verschlüsselte Grüße über den Server',
    );
  });

  it('weist Schlüssel mit falschen Längen ab', async () => {
    const alice = await register('alice');
    const response = await app.inject({
      method: 'PUT',
      url: '/api/v1/keys/device',
      headers: bearer(alice.accessToken),
      payload: {
        identityDhPublicKey: 'AAAA',
        identitySigningPublicKey: 'AAAA',
        registrationId: 1,
        signedPrekey: { id: 1, publicKey: 'AAAA', signature: 'AAAA' },
        oneTimePrekeys: [],
      },
    });
    expect(response.statusCode).toBe(400);
  });

  it('verweigert Prekey-Claims ohne Anmeldung', async () => {
    const alice = await register('alice');
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/keys/claim',
      payload: { userId: alice.id, deviceIds: [alice.id] },
    });
    expect(response.statusCode).toBe(401);
  });
});
