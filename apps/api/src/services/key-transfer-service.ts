import { and, asc, eq, gt, inArray, isNull, lte } from 'drizzle-orm';
import {
  KEY_TRANSFER_MAX_OPEN,
  KEY_TRANSFER_TTL_SECONDS,
  type CreateKeyTransferResponse,
  type KeyTransferPayload,
} from '@nexus/protocol';
import type { Db } from '../db/client';
import { keyTransfers } from '../db/schema';
import { ApiError } from '../lib/errors';
import type { AuditEntry } from './audit-service';

export interface KeyTransferRecord {
  id: string;
  userId: string;
  payload: string;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}

/**
 * Datenzugriff des Key-Transfer-Relays. Als Interface, damit die
 * Einmaligkeits-/Aufräumlogik ohne echte Postgres-Verbindung testbar ist.
 */
export interface KeyTransferRepository {
  /** Löscht abgelaufene Transfers eines Nutzers (lazy, ohne Cron). */
  deleteExpired(userId: string, now: Date): Promise<void>;
  /** Entfernt die ältesten offenen Transfers, bis nur noch `keep` übrig sind. */
  deleteOldestOpen(userId: string, keep: number, now: Date): Promise<void>;
  insert(input: {
    userId: string;
    payload: string;
    expiresAt: Date;
    createdAt: Date;
  }): Promise<KeyTransferRecord>;
  /**
   * Atomar genau einmal abholbar: setzt `consumedAt` nur, wenn der Transfer
   * dem Nutzer gehört, offen und nicht abgelaufen ist.
   */
  consume(id: string, userId: string, now: Date): Promise<KeyTransferRecord | null>;
  delete(id: string, userId: string): Promise<void>;
}

export interface KeyTransferDeps {
  repo: KeyTransferRepository;
  audit: { record(entry: AuditEntry): Promise<void> };
  now?: () => Date;
}

/**
 * Kurzlebiger Relay für ein clientseitig verschlüsseltes Key-Backup.
 *
 * Sicherheitsgrenzen:
 *  - Der Payload ist für den Server opak und wird **nie** geloggt/auditiert.
 *  - Zugriff ist strikt an den Eigentümer gebunden (fremde IDs → 404).
 *  - Ein Transfer ist einmalig (atomarer Consume) und läuft nach 10 Minuten ab.
 *  - Pro Nutzer bleiben höchstens {@link KEY_TRANSFER_MAX_OPEN} offene Transfers.
 */
export class KeyTransferService {
  constructor(private readonly deps: KeyTransferDeps) {}

  async create(input: {
    userId: string;
    payload: string;
    ip?: string;
  }): Promise<CreateKeyTransferResponse> {
    const now = this.now();
    await this.deps.repo.deleteExpired(input.userId, now);
    await this.deps.repo.deleteOldestOpen(input.userId, KEY_TRANSFER_MAX_OPEN - 1, now);

    const expiresAt = new Date(now.getTime() + KEY_TRANSFER_TTL_SECONDS * 1000);
    const row = await this.deps.repo.insert({
      userId: input.userId,
      payload: input.payload,
      expiresAt,
      createdAt: now,
    });

    // Audit enthält bewusst nur die ID — niemals den Payload.
    await this.deps.audit.record({
      action: 'key_transfer.created',
      actorUserId: input.userId,
      target: row.id,
      ...(input.ip ? { ip: input.ip } : {}),
    });

    return { id: row.id, expiresAt: row.expiresAt.toISOString() };
  }

  async consume(input: { userId: string; id: string; ip?: string }): Promise<KeyTransferPayload> {
    const now = this.now();
    await this.deps.repo.deleteExpired(input.userId, now);

    const row = await this.deps.repo.consume(input.id, input.userId, now);
    if (!row) throw ApiError.notFound('Key-Transfer nicht gefunden oder abgelaufen.');

    await this.deps.audit.record({
      action: 'key_transfer.consumed',
      actorUserId: input.userId,
      target: row.id,
      ...(input.ip ? { ip: input.ip } : {}),
    });

    return { payload: row.payload, expiresAt: row.expiresAt.toISOString() };
  }

  /**
   * Löscht einen Transfer des Nutzers. Idempotent und auch für bereits
   * verbrauchte/abgelaufene Einträge erfolgreich; fremde IDs bleiben
   * unsichtbar und werden nicht angefasst.
   */
  async delete(input: { userId: string; id: string }): Promise<void> {
    await this.deps.repo.deleteExpired(input.userId, this.now());
    await this.deps.repo.delete(input.id, input.userId);
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }
}

/** Drizzle-Implementierung; alle Abfragen sind auf den Eigentümer begrenzt. */
export class DrizzleKeyTransferRepository implements KeyTransferRepository {
  constructor(private readonly db: Db) {}

  async deleteExpired(userId: string, now: Date): Promise<void> {
    await this.db
      .delete(keyTransfers)
      .where(and(eq(keyTransfers.userId, userId), lte(keyTransfers.expiresAt, now)));
  }

  async deleteOldestOpen(userId: string, keep: number, now: Date): Promise<void> {
    const open = await this.db
      .select({ id: keyTransfers.id })
      .from(keyTransfers)
      .where(
        and(
          eq(keyTransfers.userId, userId),
          isNull(keyTransfers.consumedAt),
          gt(keyTransfers.expiresAt, now),
        ),
      )
      .orderBy(asc(keyTransfers.createdAt), asc(keyTransfers.id));
    const remove = open.slice(0, Math.max(0, open.length - Math.max(0, keep))).map((row) => row.id);
    if (remove.length === 0) return;
    await this.db.delete(keyTransfers).where(inArray(keyTransfers.id, remove));
  }

  async insert(input: {
    userId: string;
    payload: string;
    expiresAt: Date;
    createdAt: Date;
  }): Promise<KeyTransferRecord> {
    const [row] = await this.db
      .insert(keyTransfers)
      .values({
        userId: input.userId,
        payload: input.payload,
        expiresAt: input.expiresAt,
        createdAt: input.createdAt,
      })
      .returning();
    if (!row) throw ApiError.internal('Key-Transfer konnte nicht angelegt werden.');
    return row;
  }

  async consume(id: string, userId: string, now: Date): Promise<KeyTransferRecord | null> {
    const [row] = await this.db
      .update(keyTransfers)
      .set({ consumedAt: now })
      .where(
        and(
          eq(keyTransfers.id, id),
          eq(keyTransfers.userId, userId),
          isNull(keyTransfers.consumedAt),
          gt(keyTransfers.expiresAt, now),
        ),
      )
      .returning();
    return row ?? null;
  }

  async delete(id: string, userId: string): Promise<void> {
    await this.db
      .delete(keyTransfers)
      .where(and(eq(keyTransfers.id, id), eq(keyTransfers.userId, userId)));
  }
}
