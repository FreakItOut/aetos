import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../../src/config';
import type { Db } from '../../src/db/client';
import type { TokenService } from '../../src/lib/tokens';
import type { AuditEntry } from '../../src/services/audit-service';
import { SessionService } from '../../src/services/session-service';
import { createFakeRedis } from '../helpers/fakes';

interface FakeSessionRow {
  id: string;
  userId: string;
  deviceId: string | null;
  revokedAt: Date | null;
  expiresAt: Date;
}

/**
 * Minimal-DB: bildet die für `revokeOtherSessions` genutzten Drizzle-Ketten
 * nach (select der aktiven Sessions, update des Widerrufs).
 */
function createFixture(options: { expired?: boolean } = {}) {
  const now = new Date('2026-01-01T12:00:00.000Z');
  const userId = randomUUID();
  const otherDevice = randomUUID();
  const rows: FakeSessionRow[] = [
    {
      id: randomUUID(),
      userId,
      deviceId: randomUUID(),
      revokedAt: null,
      expiresAt: new Date(now.getTime() + 86_400_000),
    },
    {
      id: randomUUID(),
      userId,
      deviceId: otherDevice,
      revokedAt: null,
      expiresAt: new Date(now.getTime() + 86_400_000),
    },
    {
      id: randomUUID(),
      userId,
      deviceId: null,
      revokedAt: null,
      expiresAt: new Date(now.getTime() + 86_400_000),
    },
    {
      id: randomUUID(),
      userId,
      deviceId: otherDevice,
      revokedAt: null,
      expiresAt: new Date(now.getTime() + 86_400_000),
    },
  ];
  if (options.expired) {
    rows.push({
      id: randomUUID(),
      userId,
      deviceId: randomUUID(),
      revokedAt: null,
      expiresAt: new Date(now.getTime() - 1_000),
    });
  }

  const keep = rows[0]!;
  const activeRows = () =>
    rows.filter(
      (row) =>
        row.userId === userId && row.revokedAt === null && row.expiresAt.getTime() > now.getTime(),
    );

  const db = {
    select: () => ({
      from: () => ({
        where: async () => activeRows(),
      }),
    }),
    update: () => ({
      set: (patch: { revokedAt: Date }) => ({
        where: async () => {
          for (const row of activeRows()) {
            if (row.id !== keep.id) row.revokedAt = patch.revokedAt;
          }
        },
      }),
    }),
  } as unknown as Db;

  const audits: AuditEntry[] = [];
  const notified: string[][] = [];
  const removedDevices: string[] = [];

  const service = new SessionService({
    db,
    redis: createFakeRedis(),
    config: {} as AppConfig,
    tokens: { ttlSeconds: 900 } as TokenService,
    audit: {
      record: async (entry) => {
        audits.push(entry);
      },
    },
    notifyRevoked: async (ids) => {
      notified.push(ids);
    },
  });

  return {
    service,
    rows,
    keep,
    userId,
    otherDevice,
    audits,
    notified,
    removedDevices,
    now,
  };
}

describe('SessionService.revokeOtherSessions', () => {
  it('widerruft alle aktiven Sessions außer der aktuellen und zählt sie', async () => {
    const f = createFixture();
    const revoked = await f.service.revokeOtherSessions(f.userId, f.keep.id, {
      reason: 'revoke_others',
      actorUserId: f.userId,
      ip: '203.0.113.9',
      removeDeviceFromCalls: async (deviceId) => {
        f.removedDevices.push(deviceId);
      },
    });

    expect(revoked).toBe(3);
    expect(f.keep.revokedAt).toBeNull();
    expect(
      f.rows.filter((row) => row.id !== f.keep.id).every((row) => row.revokedAt !== null),
    ).toBe(true);
    // Die aktuelle Session taucht nie im Widerrufs-Notify auf.
    expect(f.notified.flat()).not.toContain(f.keep.id);
    expect(f.notified.flat()).toHaveLength(3);
  });

  it('entfernt betroffene Geräte einmalig aus Calls (dedupliziert)', async () => {
    const f = createFixture();
    await f.service.revokeOtherSessions(f.userId, f.keep.id, {
      reason: 'revoke_others',
      removeDeviceFromCalls: async (deviceId) => {
        f.removedDevices.push(deviceId);
      },
    });

    // Zwei Sessions teilen sich otherDevice; NULL-Gerät wird übersprungen.
    expect(f.removedDevices).toEqual([f.otherDevice]);
  });

  it('ignoriert abgelaufene Sessions und auditiert die Anzahl', async () => {
    const f = createFixture({ expired: true });
    const revoked = await f.service.revokeOtherSessions(f.userId, f.keep.id, {
      reason: 'revoke_others',
      actorUserId: f.userId,
      ip: '203.0.113.9',
    });

    expect(revoked).toBe(3);
    const expired = f.rows.at(-1)!;
    expect(expired.revokedAt).toBeNull();
    expect(f.audits).toEqual([
      expect.objectContaining({
        action: 'session.revoked_others',
        actorUserId: f.userId,
        target: f.keep.id,
        meta: { count: 3, deviceCount: 1 },
      }),
    ]);
  });

  it('liefert 0 und auditiert, wenn nur die aktuelle Session aktiv ist', async () => {
    const f = createFixture();
    // Alle anderen bereits widerrufen.
    for (const row of f.rows.slice(1)) row.revokedAt = new Date();

    const revoked = await f.service.revokeOtherSessions(f.userId, f.keep.id, {
      reason: 'revoke_others',
    });

    expect(revoked).toBe(0);
    expect(f.notified.flat()).toEqual([]);
    expect(f.removedDevices).toEqual([]);
    expect(f.audits[0]).toMatchObject({
      action: 'session.revoked_others',
      meta: { count: 0, deviceCount: 0 },
    });
  });
});
