import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { S3Client } from '@aws-sdk/client-s3';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import { buildApp } from '../../src/app';
import type { AppServices } from '../../src/services/container';
import { loadConfig } from '../../src/config';
import { createDatabase, type DatabaseHandle } from '../../src/db/client';
import { createRedis, type RedisHandles } from '../../src/redis';
import { createS3Client } from '../../src/s3';
import { startS3Stub, type S3Stub } from '../helpers/s3-stub';
import { SocketProbe } from './socket-probe';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Gemeinsames Setup der Integrationstests: echte Postgres-/Redis-Verbindungen,
 * Migrationen, In-Process-S3 und Hilfsfunktionen für Registrierung und HTTP.
 *
 * Aktivierung (docker compose up -d postgres redis):
 *   NEXUS_TEST_DATABASE_URL=postgres://nexus:nexus-dev-password@localhost:5432/nexus_test
 *   NEXUS_TEST_REDIS_URL=redis://localhost:6379
 */
const DATABASE_URL = process.env['NEXUS_TEST_DATABASE_URL'];
const REDIS_URL = process.env['NEXUS_TEST_REDIS_URL'];

export const integrationEnabled = Boolean(DATABASE_URL && REDIS_URL);

const TRUNCATE_SQL = `
  TRUNCATE TABLE
    audit_log, app_settings, totp_recovery_codes, message_attachments, message_envelopes,
    conversation_pins, conversation_favorites,
    messages, attachments, calls, push_subscriptions, conversation_members, conversations,
    sessions, key_transfers, devices, device_keys, one_time_prekeys, webauthn_credentials, users
  RESTART IDENTITY CASCADE
`;

export const TEST_MANAGER_TOKEN = Buffer.alloc(32, 7).toString('base64');

export interface RegisteredUser {
  id: string;
  handle: string;
  deviceId: string;
  accessToken: string;
  cookie: string;
}

export interface IntegrationHarness {
  app: FastifyInstance;
  /** Für Spies (z. B. LiveKit-RoomClient) ohne echten SFU. */
  services: AppServices;
  database: DatabaseHandle;
  redis: RedisHandles;
  s3: S3Stub;
  s3Client: S3Client;
  managerToken: string;
  reset(): Promise<void>;
  close(): Promise<void>;
  register(
    handle: string,
    options?: { password?: string; deviceName?: string; installId?: string },
  ): Promise<RegisteredUser>;
  /**
   * Meldet einen bestehenden Nutzer mit einem **neuen Gerät** an
   * (`x-nexus-device-name` → eigenes `devices`-Row). Gleiches Rückgabeformat
   * wie `register`.
   */
  login(
    handle: string,
    options: { deviceName: string; password?: string; installId?: string },
  ): Promise<RegisteredUser>;
  bearer(token: string): Record<string, string>;
  /** Gültiges Access-Token ohne Gerätebindung (`did: null`) — für 400-Pfade. */
  tokenWithoutDevice(userId: string): Promise<string>;
  wsTicket(token: string): Promise<string>;
  ensureListening(): Promise<number>;
  openSocket(url: string): Promise<SocketProbe>;
  get(url: string, token: string): Promise<{ status: number; body: Record<string, any> }>;
  post(
    url: string,
    token: string | null,
    payload?: Record<string, unknown>,
  ): Promise<{ status: number; body: Record<string, any> }>;
  patch(
    url: string,
    token: string,
    payload?: Record<string, unknown>,
  ): Promise<{ status: number; body: Record<string, any> }>;
  put(
    url: string,
    token: string,
    payload?: Record<string, unknown>,
  ): Promise<{ status: number; body: Record<string, any> }>;
  del(url: string, token: string): Promise<{ status: number; body: Record<string, any> }>;
  /**
   * `typeof fetch`-Adapter für den SDK-`ApiClient`: bildet Requests auf
   * `app.inject` ab und liefert eine echte `Response`. Basis-URL wird entfernt.
   */
  createFetchAdapter(): typeof fetch;
}

/* eslint-disable @typescript-eslint/no-explicit-any */

export async function createHarness(
  options: { s3PublicEndpoint?: string } = {},
): Promise<IntegrationHarness> {
  const config = await loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: DATABASE_URL ?? '',
    REDIS_URL: REDIS_URL ?? '',
    RATE_LIMIT_DISABLED: 'true',
    LOG_LEVEL: process.env['NEXUS_TEST_LOG_LEVEL'] ?? 'silent',
    MANAGER_TOKEN: TEST_MANAGER_TOKEN,
    ...(options.s3PublicEndpoint ? { S3_PUBLIC_ENDPOINT: options.s3PublicEndpoint } : {}),
  });

  const database = createDatabase(config.databaseUrl, { max: 10 });
  await migrate(database.db, {
    migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
  });
  const redis = createRedis(config.redisUrl);

  const s3 = await startS3Stub({ bucket: config.s3.bucket });
  config.s3.endpoint = s3.endpoint;
  config.s3.forcePathStyle = true;
  const s3Client = createS3Client(config);

  const built = await buildApp({
    config,
    db: database.db,
    pool: database.pool,
    redis: redis.client,
    subscriber: redis.subscriber,
    s3Client,
  });
  const app = built.app;
  await app.ready();

  let listeningPort: number | null = null;

  async function reset(): Promise<void> {
    await database.pool.query(TRUNCATE_SQL);
    await database.pool.query(
      "INSERT INTO app_settings (key, value) VALUES ('registrationOpen', 'true'::jsonb) ON CONFLICT (key) DO NOTHING",
    );
    const keys = [
      ...(await redis.client.keys('presence:*')),
      ...(await redis.client.keys('revoked:*')),
      ...(await redis.client.keys('mfa:ticket:*')),
      ...(await redis.client.keys('wch:*')),
      ...(await redis.client.keys('ws:ticket:*')),
      ...(await redis.client.keys('claim-budget:*')),
      ...(await redis.client.keys('claim-first:*')),
    ];
    if (keys.length > 0) await redis.client.del(...keys);
    s3.objects.clear();
  }

  async function register(
    handle: string,
    options: { password?: string; deviceName?: string; installId?: string } = {},
  ): Promise<RegisteredUser> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      headers: {
        'x-nexus-device-name': options.deviceName ?? `${handle}-device`,
        'x-nexus-device-platform': 'web',
        ...(options.installId ? { 'x-nexus-device-install': options.installId } : {}),
      },
      payload: {
        handle,
        displayName: handle.toUpperCase(),
        password: options.password ?? 'ein-sehr-langes-passwort',
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    const body = response.json();
    return {
      id: body.user.id,
      handle,
      deviceId: body.device.id,
      accessToken: body.accessToken.token,
      cookie: cookieValue(response.headers['set-cookie']),
    };
  }

  async function login(
    handle: string,
    options: { deviceName: string; password?: string; installId?: string },
  ): Promise<RegisteredUser> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: {
        'x-nexus-device-name': options.deviceName,
        'x-nexus-device-platform': 'web',
        ...(options.installId ? { 'x-nexus-device-install': options.installId } : {}),
      },
      payload: {
        handle,
        password: options.password ?? 'ein-sehr-langes-passwort',
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    expect(body.status, response.body).toBe('ok');
    expect(body.device, response.body).not.toBeNull();
    return {
      id: body.user.id,
      handle,
      deviceId: body.device.id,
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

  async function tokenWithoutDevice(userId: string): Promise<string> {
    const signed = await built.services.tokens.signAccessToken({
      sub: userId,
      sid: randomUUID(),
      did: null,
    });
    return signed.token;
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

  async function ensureListening(): Promise<number> {
    if (listeningPort === null) {
      await app.listen({ host: '127.0.0.1', port: 0 });
      const address = app.server.address();
      if (typeof address !== 'object' || address === null) throw new Error('kein Port');
      listeningPort = address.port;
    }
    return listeningPort;
  }

  async function openSocket(url: string): Promise<SocketProbe> {
    return SocketProbe.open(url);
  }

  async function request(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    token: string | null,
    payload?: Record<string, unknown>,
  ): Promise<{ status: number; body: Record<string, any> }> {
    const response = await app.inject({
      method,
      url,
      ...(token ? { headers: bearer(token) } : {}),
      ...(payload !== undefined ? { payload } : {}),
    });
    let body: Record<string, any> = {};
    try {
      body = response.json() as Record<string, any>;
    } catch {
      body = {};
    }
    return { status: response.statusCode, body };
  }

  return {
    app,
    services: built.services,
    database,
    redis,
    s3,
    s3Client,
    managerToken: TEST_MANAGER_TOKEN,
    reset,
    async close() {
      await app.close();
      await database.pool.end();
      await redis.close();
      await s3.close();
    },
    register,
    login,
    bearer,
    tokenWithoutDevice,
    wsTicket,
    ensureListening,
    openSocket,
    get: (url, token) => request('GET', url, token),
    post: (url, token, payload) => request('POST', url, token, payload),
    patch: (url, token, payload) => request('PATCH', url, token, payload),
    put: (url, token, payload) => request('PUT', url, token, payload),
    del: (url, token) => request('DELETE', url, token),
    createFetchAdapter,
  };

  function createFetchAdapter(): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const raw =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const parsedUrl = new URL(raw, 'http://nexus.test');
      const method = (init?.method ?? 'GET').toUpperCase();

      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => {
        headers[key] = value;
      });

      let payload: string | Buffer | undefined;
      if (init?.body !== undefined && init.body !== null) {
        if (typeof init.body === 'string') payload = init.body;
        else if (init.body instanceof ArrayBuffer) payload = Buffer.from(init.body);
        else if (ArrayBuffer.isView(init.body)) {
          payload = Buffer.from(init.body.buffer, init.body.byteOffset, init.body.byteLength);
        } else payload = String(init.body);
      }

      const response = await app.inject({
        method,
        url: `${parsedUrl.pathname}${parsedUrl.search}`,
        headers,
        ...(payload !== undefined ? { payload } : {}),
      });

      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(response.headers)) {
        if (typeof value === 'string') responseHeaders.set(key, value);
        else if (Array.isArray(value)) responseHeaders.set(key, value.join(', '));
      }

      return new Response(response.body, {
        status: response.statusCode,
        headers: responseHeaders,
      });
    }) as typeof fetch;
  }
}
