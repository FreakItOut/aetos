import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { KEY_TRANSFER_MAX_OPEN, KEY_TRANSFER_TTL_SECONDS } from '@nexus/protocol';
import type { AuditEntry } from '../../src/services/audit-service';
import {
  KeyTransferService,
  type KeyTransferRecord,
  type KeyTransferRepository,
} from '../../src/services/key-transfer-service';

/** In-Memory-Repository: testet Einmaligkeit, Ablauf und Aufräumen ohne Postgres. */
class MemoryKeyTransferRepository implements KeyTransferRepository {
  readonly rows = new Map<string, KeyTransferRecord>();

  async deleteExpired(userId: string, now: Date): Promise<void> {
    for (const [id, row] of this.rows) {
      if (row.userId === userId && row.expiresAt.getTime() <= now.getTime()) {
        this.rows.delete(id);
      }
    }
  }

  async deleteOldestOpen(userId: string, keep: number, now: Date): Promise<void> {
    const open = [...this.rows.values()]
      .filter(
        (row) =>
          row.userId === userId &&
          row.consumedAt === null &&
          row.expiresAt.getTime() > now.getTime(),
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    for (const row of open.slice(0, Math.max(0, open.length - Math.max(0, keep)))) {
      this.rows.delete(row.id);
    }
  }

  async insert(input: {
    userId: string;
    payload: string;
    expiresAt: Date;
    createdAt: Date;
  }): Promise<KeyTransferRecord> {
    const row: KeyTransferRecord = {
      id: randomUUID(),
      userId: input.userId,
      payload: input.payload,
      expiresAt: input.expiresAt,
      consumedAt: null,
      createdAt: input.createdAt,
    };
    this.rows.set(row.id, row);
    return row;
  }

  async consume(id: string, userId: string, now: Date): Promise<KeyTransferRecord | null> {
    const row = this.rows.get(id);
    if (
      !row ||
      row.userId !== userId ||
      row.consumedAt !== null ||
      row.expiresAt.getTime() <= now.getTime()
    ) {
      return null;
    }
    row.consumedAt = now;
    return row;
  }

  async delete(id: string, userId: string): Promise<void> {
    const row = this.rows.get(id);
    if (row && row.userId === userId) this.rows.delete(id);
  }
}

function createFixture() {
  const repo = new MemoryKeyTransferRepository();
  const audits: AuditEntry[] = [];
  let now = new Date('2026-01-01T12:00:00.000Z');

  const service = new KeyTransferService({
    repo,
    audit: {
      record: async (entry) => {
        audits.push(entry);
      },
    },
    now: () => now,
  });

  return {
    service,
    repo,
    audits,
    now: () => now,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

describe('KeyTransferService', () => {
  it('legt einen Transfer mit 10-Minuten-TTL an und auditiert nur die ID', async () => {
    const f = createFixture();
    const userId = randomUUID();
    const secret = 'E2EE-VERSCHLUESSELTER-BLOB';

    const created = await f.service.create({ userId, payload: secret, ip: '203.0.113.7' });

    expect(created.id).toBeTruthy();
    expect(created.expiresAt).toBe(
      new Date(f.now().getTime() + KEY_TRANSFER_TTL_SECONDS * 1000).toISOString(),
    );
    expect(f.repo.rows.get(created.id)?.payload).toBe(secret);
    expect(f.audits).toHaveLength(1);
    expect(f.audits[0]).toMatchObject({
      action: 'key_transfer.created',
      actorUserId: userId,
      target: created.id,
    });
    expect(JSON.stringify(f.audits)).not.toContain(secret);
  });

  it('liefert den Payload genau einmal, der zweite Abruf ist 404', async () => {
    const f = createFixture();
    const userId = randomUUID();
    const secret = 'einmalig';
    const created = await f.service.create({ userId, payload: secret });

    const fetched = await f.service.consume({ userId, id: created.id });
    expect(fetched.payload).toBe(secret);
    expect(f.repo.rows.get(created.id)?.consumedAt).not.toBeNull();

    await expect(f.service.consume({ userId, id: created.id })).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(f.audits.filter((entry) => entry.action === 'key_transfer.consumed')).toHaveLength(1);
  });

  it('behandelt abgelaufene Transfers als 404 und räumt sie auf', async () => {
    const f = createFixture();
    const userId = randomUUID();
    const created = await f.service.create({ userId, payload: 'alt' });

    f.advance(KEY_TRANSFER_TTL_SECONDS * 1000 + 1);

    await expect(f.service.consume({ userId, id: created.id })).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(f.repo.rows.has(created.id)).toBe(false);
  });

  it('verweigert fremde Transfers (404) ohne ihn zu verbrauchen', async () => {
    const f = createFixture();
    const owner = randomUUID();
    const stranger = randomUUID();
    const created = await f.service.create({ userId: owner, payload: 'geheim' });

    await expect(f.service.consume({ userId: stranger, id: created.id })).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(f.repo.rows.get(created.id)?.consumedAt).toBeNull();

    await f.service.delete({ userId: stranger, id: created.id });
    expect(f.repo.rows.has(created.id)).toBe(true);
  });

  it(`hält höchstens ${KEY_TRANSFER_MAX_OPEN} offene Transfers und löscht den ältesten`, async () => {
    const f = createFixture();
    const userId = randomUUID();
    const ids: string[] = [];

    for (let index = 0; index < KEY_TRANSFER_MAX_OPEN + 1; index += 1) {
      const created = await f.service.create({ userId, payload: `blob-${index}` });
      ids.push(created.id);
      f.advance(1_000);
    }

    const open = [...f.repo.rows.values()].filter(
      (row) => row.userId === userId && row.consumedAt === null,
    );
    expect(open).toHaveLength(KEY_TRANSFER_MAX_OPEN);
    expect(f.repo.rows.has(ids[0]!)).toBe(false);

    await expect(f.service.consume({ userId, id: ids[0]! })).rejects.toMatchObject({
      statusCode: 404,
    });
    for (const id of ids.slice(1)) {
      await expect(f.service.consume({ userId, id })).resolves.toMatchObject({
        payload: expect.any(String),
      });
    }
  });

  it('löscht Einträge auch nach dem Verbrauch und räumt abgelaufene beim Delete auf', async () => {
    const f = createFixture();
    const userId = randomUUID();
    const created = await f.service.create({ userId, payload: 'blob' });
    await f.service.consume({ userId, id: created.id });

    await f.service.delete({ userId, id: created.id });
    expect(f.repo.rows.has(created.id)).toBe(false);

    const expired = await f.service.create({ userId, payload: 'alt' });
    f.advance(KEY_TRANSFER_TTL_SECONDS * 1000 + 1);
    await f.service.delete({ userId, id: expired.id });
    expect(f.repo.rows.has(expired.id)).toBe(false);
  });
});
