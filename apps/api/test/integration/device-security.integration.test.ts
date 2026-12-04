import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { keyTransfers } from '../../src/db/schema';
import { createHarness, integrationEnabled, type IntegrationHarness } from './harness';

/**
 * Geräte-Funktionen:
 *  - kurzlebiger E2EE-Key-Transfer (Create/Get once/Delete/TTL/Limit)
 *  - „alle anderen Geräte abmelden“ (Sessions + Call-Device-Cleanup + Audit)
 */
describe.runIf(integrationEnabled)('Geräte-Sicherheit (Key-Transfer & Revoke-Others)', () => {
  let h: IntegrationHarness;

  beforeAll(async () => {
    h = await createHarness();
  });

  beforeEach(async () => {
    await h.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await h?.close();
  });

  describe('Key-Transfer-Relay', () => {
    it('legt ab, liefert genau einmal aus und löscht auch verbrauchte Einträge', async () => {
      const alice = await h.register('alice');
      const payload = JSON.stringify({ v: 1, salt: 'abc', ciphertext: 'AAECAwQ' });

      const created = await h.post('/api/v1/me/key-transfer', alice.accessToken, { payload });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body.id).toBeTruthy();
      expect(new Date(created.body.expiresAt).getTime()).toBeGreaterThan(Date.now());

      const first = await h.get(`/api/v1/me/key-transfer/${created.body.id}`, alice.accessToken);
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(first.body.payload).toBe(payload);

      const second = await h.get(`/api/v1/me/key-transfer/${created.body.id}`, alice.accessToken);
      expect(second.status).toBe(404);

      const deleted = await h.del(`/api/v1/me/key-transfer/${created.body.id}`, alice.accessToken);
      expect(deleted.status).toBe(200);
      expect(deleted.body).toEqual({ ok: true });

      const afterDelete = await h.get(
        `/api/v1/me/key-transfer/${created.body.id}`,
        alice.accessToken,
      );
      expect(afterDelete.status).toBe(404);
    });

    it('liefert fremde Transfers nicht aus und verbraucht sie nicht (404)', async () => {
      const alice = await h.register('alice');
      const bob = await h.register('bob');
      const created = await h.post('/api/v1/me/key-transfer', alice.accessToken, {
        payload: 'alice-blob',
      });
      expect(created.status).toBe(201);

      const foreign = await h.get(`/api/v1/me/key-transfer/${created.body.id}`, bob.accessToken);
      expect(foreign.status).toBe(404);

      // Fremdes DELETE ist ein No-Op; Alice kann den Transfer weiterhin abholen.
      const foreignDelete = await h.del(
        `/api/v1/me/key-transfer/${created.body.id}`,
        bob.accessToken,
      );
      expect(foreignDelete.status).toBe(200);

      const own = await h.get(`/api/v1/me/key-transfer/${created.body.id}`, alice.accessToken);
      expect(own.status).toBe(200);
      expect(own.body.payload).toBe('alice-blob');
    });

    it('behandelt abgelaufene Transfers als 404 und räumt sie auf', async () => {
      const alice = await h.register('alice');
      const created = await h.post('/api/v1/me/key-transfer', alice.accessToken, {
        payload: 'alt',
      });
      expect(created.status).toBe(201);

      await h.database.db
        .update(keyTransfers)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(keyTransfers.id, created.body.id));

      const expired = await h.get(`/api/v1/me/key-transfer/${created.body.id}`, alice.accessToken);
      expect(expired.status).toBe(404);

      const rows = await h.database.pool.query(
        'SELECT count(*)::int AS count FROM key_transfers WHERE id = $1',
        [created.body.id],
      );
      expect(rows.rows[0]?.count).toBe(0);
    });

    it('weist Payloads über 2 MiB ab (400/413), ohne sie zu speichern', async () => {
      const alice = await h.register('alice');

      const tooLarge = await h.post('/api/v1/me/key-transfer', alice.accessToken, {
        payload: 'a'.repeat(2 * 1024 * 1024 + 1),
      });
      expect([400, 413]).toContain(tooLarge.status);

      const wayTooLarge = await h.post('/api/v1/me/key-transfer', alice.accessToken, {
        payload: 'a'.repeat(3 * 1024 * 1024),
      });
      expect(wayTooLarge.status).toBe(413);

      const rows = await h.database.pool.query('SELECT count(*)::int AS count FROM key_transfers');
      expect(rows.rows[0]?.count).toBe(0);
    });

    it('hält höchstens drei offene Transfers und verwirft den ältesten', async () => {
      const alice = await h.register('alice');
      const ids: string[] = [];
      for (let index = 0; index < 4; index += 1) {
        const created = await h.post('/api/v1/me/key-transfer', alice.accessToken, {
          payload: `blob-${index}`,
        });
        expect(created.status).toBe(201);
        ids.push(created.body.id);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }

      const oldest = await h.get(`/api/v1/me/key-transfer/${ids[0]}`, alice.accessToken);
      expect(oldest.status).toBe(404);

      for (const id of ids.slice(1)) {
        const transfer = await h.get(`/api/v1/me/key-transfer/${id}`, alice.accessToken);
        expect(transfer.status).toBe(200);
      }

      const rows = await h.database.pool.query('SELECT count(*)::int AS count FROM key_transfers');
      expect(rows.rows[0]?.count).toBe(3);
    });
  });

  describe('Alle anderen Sitzungen abmelden', () => {
    it('behält die aktuelle Session, widerruft die anderen und entfernt deren Geräte aus Calls', async () => {
      const laptop = await h.register('alice', { deviceName: 'alice-laptop' });
      const tablet = await h.login('alice', { deviceName: 'alice-tablet' });
      const phone = await h.login('alice', { deviceName: 'alice-phone' });
      expect(tablet.id).toBe(laptop.id);

      const removeSpy = vi
        .spyOn(h.services.conversations, 'removeDeviceFromCalls')
        .mockResolvedValue(undefined);

      const response = await h.post('/api/v1/auth/sessions/revoke-others', laptop.accessToken);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body).toEqual({ revoked: 2 });

      // Aktuelle Session bleibt gültig und ist als current markiert.
      const sessions = await h.get('/api/v1/auth/sessions', laptop.accessToken);
      expect(sessions.status).toBe(200);
      expect(sessions.body.sessions).toHaveLength(1);
      expect(sessions.body.sessions[0]).toMatchObject({ current: true });

      // Andere Sessions sind sofort ungültig (Redis-Marker).
      for (const other of [tablet, phone]) {
        const blocked = await h.get('/api/v1/auth/sessions', other.accessToken);
        expect(blocked.status).toBe(401);
      }

      expect(new Set(removeSpy.mock.calls.map((call) => call[1]))).toEqual(
        new Set([tablet.deviceId, phone.deviceId]),
      );
      expect(removeSpy.mock.calls.every((call) => call[0] === laptop.id)).toBe(true);
      expect(removeSpy).not.toHaveBeenCalledWith(laptop.id, laptop.deviceId);

      const audit = await h.database.pool.query(
        "SELECT action, meta FROM audit_log WHERE action = 'session.revoked_others'",
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0]?.meta).toMatchObject({ count: 2 });
      // Kein Payload/Token in Audit-Meta.
      expect(JSON.stringify(audit.rows[0]?.meta)).not.toContain(laptop.accessToken);
    });

    it('meldet 0, wenn keine weitere aktive Session existiert', async () => {
      const only = await h.register('solo');
      const response = await h.post('/api/v1/auth/sessions/revoke-others', only.accessToken);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ revoked: 0 });
    });
  });
});
