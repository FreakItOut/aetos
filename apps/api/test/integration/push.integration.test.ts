import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, integrationEnabled, type IntegrationHarness } from './harness';

/**
 * Web-Push-Verwaltung: Public-Key sowie Subscribe/Unsubscribe. Es wird kein
 * echter Push-Dienst kontaktiert.
 */
describe.runIf(integrationEnabled)('Web Push (REST)', () => {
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

  it('liefert den VAPID-Public-Key und speichert/entfernt Abonnements', async () => {
    const alice = await h.register('alice');

    const key = await h.get('/api/v1/push/public-key', alice.accessToken);
    expect(key.status, JSON.stringify(key.body)).toBe(200);
    expect(typeof key.body.publicKey).toBe('string');
    expect((key.body.publicKey as string).length).toBeGreaterThan(10);

    const endpoint = 'https://push.example/subscription/integration-1';
    const subscribed = await h.post('/api/v1/push/subscribe', alice.accessToken, {
      endpoint,
      keys: { p256dh: 'integration-p256dh', auth: 'integration-auth' },
      userAgent: 'Integrationstest',
    });
    expect(subscribed.status, JSON.stringify(subscribed.body)).toBe(201);
    expect(subscribed.body).toEqual({ ok: true });

    const removed = await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/push/subscribe',
      headers: h.bearer(alice.accessToken),
      payload: { endpoint },
    });
    expect(removed.statusCode, removed.body).toBe(200);
    expect(removed.json()).toEqual({ ok: true });
  });

  it('verlangt Authentifizierung', async () => {
    const response = await h.app.inject({ method: 'GET', url: '/api/v1/push/public-key' });
    expect(response.statusCode).toBe(401);
  });
});
