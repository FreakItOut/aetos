import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { loadConfig } from '../../src/config';
import { createFakeDb, createFakePool, createFakeRedis } from '../helpers/fakes';

async function buildTestApp(overrides: Record<string, string> = {}) {
  const config = await loadConfig({
    NODE_ENV: 'test',
    RATE_LIMIT_DISABLED: 'true',
    LOG_LEVEL: 'silent',
    ...overrides,
  });
  const fakeRedis = createFakeRedis();
  return buildApp({
    config,
    db: createFakeDb(),
    pool: createFakePool(),
    redis: fakeRedis,
    subscriber: fakeRedis,
    rateLimitRedis: null,
  });
}

describe('App-Grundverhalten (ohne DB/Redis)', () => {
  it('liefert /healthz mit Status ok', async () => {
    const { app } = await buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.status).toBe('ok');
    expect(body.name).toBe('nexus-api');
    await app.close();
  });

  it('meldet /readyz als 200, wenn alle Abhängigkeiten antworten', async () => {
    const { app } = await buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(200);
    expect(response.json().checks.postgres.ok).toBe(true);
    expect(response.json().checks.redis.ok).toBe(true);
    await app.close();
  });

  it('meldet /readyz als 503, wenn Postgres nicht antwortet', async () => {
    const config = await loadConfig({
      NODE_ENV: 'test',
      RATE_LIMIT_DISABLED: 'true',
      LOG_LEVEL: 'silent',
    });
    const fakeRedis = createFakeRedis();
    const { app } = await buildApp({
      config,
      db: createFakeDb(),
      pool: createFakePool(async () => {
        throw new Error('keine Verbindung');
      }),
      redis: fakeRedis,
      subscriber: fakeRedis,
      rateLimitRedis: null,
    });
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(503);
    expect(response.json().status).toBe('degraded');
    expect(response.json().checks.postgres.ok).toBe(false);
    await app.close();
  });

  it('setzt Sicherheits-Header (Helmet)', async () => {
    const { app } = await buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toContain("default-src 'none'");
    await app.close();
  });

  it('antwortet auf unbekannte Routen mit 404 im ApiError-Format', async () => {
    const { app } = await buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/api/v1/gibt-es-nicht' });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('not_found');
    expect(response.json().error.requestId).toBeTruthy();
    await app.close();
  });
});

describe('Eingabevalidierung (Zod)', () => {
  it('lehnt ungültige Registrierungen mit 400 und Feldpfaden ab', async () => {
    const { app } = await buildTestApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { handle: 'A', displayName: '' },
    });
    expect(response.statusCode).toBe(400);
    const body = response.json();
    expect(body.error.code).toBe('validation_failed');
    expect(Array.isArray(body.error.details)).toBe(true);
    expect(body.error.details.length).toBeGreaterThan(0);
    await app.close();
  });

  it('lehnt zu kurzes Passwort ab, bevor die DB berührt wird', async () => {
    const { app } = await buildTestApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { handle: 'alice', displayName: 'Alice', password: 'kurz' },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it('lehnt Login mit leerem Passwort ab', async () => {
    const { app } = await buildTestApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { handle: 'alice', password: '' },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });
});

describe('Authentifizierungspflicht', () => {
  it.each([
    ['GET', '/api/v1/me'],
    ['GET', '/api/v1/auth/sessions'],
    ['GET', '/api/v1/devices'],
    ['GET', '/api/v1/users'],
    ['POST', '/api/v1/ws/ticket'],
    ['POST', '/api/v1/auth/totp/setup'],
  ])('%s %s ohne Token → 401 unauthorized', async (method, url) => {
    const { app } = await buildTestApp();
    const response = await app.inject({
      method: method as 'GET' | 'POST',
      url,
      ...(method === 'POST' ? { payload: {} } : {}),
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('unauthorized');
    await app.close();
  });

  it('weist gefälschte Bearer-Tokens zurück', async () => {
    const { app } = await buildTestApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: 'Bearer voellig-ausgedacht' },
    });
    expect(response.statusCode).toBe(401);
    await app.close();
  });
});

describe('Admin-Audit-Route (ohne DB)', () => {
  const managerToken = Buffer.alloc(32, 7).toString('base64');
  const authorization = `Bearer ${managerToken}`;

  it('verlangt den Manager-Token', async () => {
    const { app } = await buildTestApp({ MANAGER_TOKEN: managerToken });
    const missing = await app.inject({ method: 'GET', url: '/api/v1/admin/audit' });
    expect(missing.statusCode).toBe(401);
    expect(missing.json().error.code).toBe('manager_unauthorized');

    const wrong = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/audit',
      headers: { authorization: 'Bearer falsch' },
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error.code).toBe('manager_unauthorized');
    await app.close();
  });

  it.each([
    'limit=0',
    'limit=201',
    'before=0',
    'action=*',
    'action=session*foo',
    'actorUserId=kein-uuid',
    'from=gestern',
    'from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z',
  ])('lehnt ungültige Query %s vor der DB-Abfrage ab', async (query) => {
    const { app } = await buildTestApp({ MANAGER_TOKEN: managerToken });
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/audit?${query}`,
      headers: { authorization },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('validation_failed');
    await app.close();
  });
});

describe('CSRF-Origin-Check', () => {
  it('blockiert zustandsändernde Requests von fremden Origins', async () => {
    const { app } = await buildTestApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'https://boese.example' },
      payload: { handle: 'alice', password: 'irgendwas-langes' },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('forbidden');
    await app.close();
  });

  it('erlaubt Requests von allowlisteten Origins', async () => {
    const { app } = await buildTestApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'http://localhost:5173' },
      payload: { handle: 'alice', password: 'irgendwas-langes' },
    });
    // Kein 403: die Anfrage erreicht die Validierungs-/Service-Schicht.
    expect(response.statusCode).not.toBe(403);
    await app.close();
  });
});
