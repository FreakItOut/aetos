import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { loadConfig } from '../../src/config';
import { createFakeDb, createFakePool, createFakeRedis } from '../helpers/fakes';

async function buildRateLimitedApp() {
  const config = await loadConfig({
    NODE_ENV: 'test',
    // Rate-Limits AKTIV lassen, aber ohne Redis (In-Memory-Store)
    RATE_LIMIT_DISABLED: 'false',
    LOG_LEVEL: 'silent',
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

describe('Rate-Limiting', () => {
  it('bremst Registrierungsversuche pro IP (5/Stunde)', async () => {
    const { app } = await buildRateLimitedApp();

    const attempt = () =>
      app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: {}, // absichtlich ungültig → 400, zählt aber fürs Limit
      });

    const responses = [] as Awaited<ReturnType<typeof attempt>>[];
    for (let i = 0; i < 6; i += 1) {
      responses.push(await attempt());
    }
    const statuses = responses.map((response) => response.statusCode);
    expect(statuses.slice(0, 5).every((status) => status === 400)).toBe(true);
    expect(statuses[5], JSON.stringify(responses[5]?.json())).toBe(429);
    expect(responses[5]?.json().error.code).toBe('rate_limited');
    await app.close();
  });

  it('bremst Login-Versuche pro IP (10/5 Minuten)', async () => {
    const { app } = await buildRateLimitedApp();

    const attempt = () =>
      app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { handle: 'alice', password: 'irgendwas-langes' },
      });

    let last: Awaited<ReturnType<typeof attempt>> | undefined;
    for (let i = 0; i < 11; i += 1) {
      last = await attempt();
    }
    expect(last?.statusCode, JSON.stringify(last?.json())).toBe(429);
    expect(last?.json().error.code).toBe('rate_limited');
    await app.close();
  });

  it('lässt /healthz von Limits unberührt', async () => {
    const { app } = await buildRateLimitedApp();
    for (let i = 0; i < 20; i += 1) {
      const response = await app.inject({ method: 'GET', url: '/healthz' });
      expect(response.statusCode).toBe(200);
    }
    await app.close();
  });
});
