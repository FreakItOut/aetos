import { createHash } from 'node:crypto';
import { and, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import type {
  ClaimPrekeysRequest,
  DeviceKeyUpload,
  KeyUploadResponse,
  PrekeyBundle,
  UserDevicesResponse,
} from '@nexus/protocol';
import { ErrorCodes, base64UrlSchema } from '@nexus/protocol';
import type { Db } from '../db/client';
import { conversationMembers, deviceKeys, devices, messages, oneTimePrekeys } from '../db/schema';
import { ApiError } from '../lib/errors';
import type { RedisClient } from '../redis';
import type { AuditService } from './audit-service';

/** Server bewahrt höchstens so viele unverbrauchte One-Time-Prekeys pro Gerät auf. */
const MAX_STORED_ONE_TIME_PREKEYS = 100;
/** Claim-Budget pro (Requester-Gerät → Zielgerät) im 1-Stunden-Fenster. */
const CLAIM_BUDGET_PER_HOUR = 5;
const CLAIM_BUDGET_TTL_SECONDS = 3_600;
const CLAIM_FIRST_TTL_SECONDS = 30 * 24 * 3_600;

export interface KeyServiceDeps {
  db: Db;
  audit: AuditService;
  redis: RedisClient;
}

/**
 * Verwaltung des öffentlichen E2EE-Schlüsselmaterials.
 *
 * Wichtig: Dieser Service prüft **Formate und Längen**, aber keine
 * Kryptografie. Die Signed-Prekey-Signatur wird ausschließlich im Client
 * verifiziert (siehe @nexus/crypto/x3dh) — der Server soll kein Vertrauen
 * genießen müssen.
 */
export class KeyService {
  constructor(private readonly deps: KeyServiceDeps) {}

  async uploadDeviceKeys(input: {
    userId: string;
    deviceId: string;
    upload: DeviceKeyUpload;
  }): Promise<KeyUploadResponse> {
    const identityDhPublicKey = decodeKey(input.upload.identityDhPublicKey, 32);
    const identitySigningPublicKey = decodeKey(input.upload.identitySigningPublicKey, 32);
    const signedPrekeyPublic = decodeKey(input.upload.signedPrekey.publicKey, 32);
    const signedPrekeySignature = decodeKey(input.upload.signedPrekey.signature, 64);

    const [device] = await this.deps.db
      .select({ id: devices.id, revokedAt: devices.revokedAt })
      .from(devices)
      .where(and(eq(devices.id, input.deviceId), eq(devices.userId, input.userId)))
      .limit(1);
    if (!device) throw ApiError.notFound('Gerät nicht gefunden.');
    if (device.revokedAt) {
      throw ApiError.forbidden('Dieses Gerät wurde widerrufen.');
    }

    const now = new Date();
    await this.deps.db
      .insert(deviceKeys)
      .values({
        deviceId: input.deviceId,
        userId: input.userId,
        registrationId: input.upload.registrationId,
        identityDhPublicKey: Buffer.from(identityDhPublicKey),
        identitySigningPublicKey: Buffer.from(identitySigningPublicKey),
        signedPrekeyId: input.upload.signedPrekey.id,
        signedPrekeyPublic: Buffer.from(signedPrekeyPublic),
        signedPrekeySignature: Buffer.from(signedPrekeySignature),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: deviceKeys.deviceId,
        set: {
          registrationId: input.upload.registrationId,
          identityDhPublicKey: Buffer.from(identityDhPublicKey),
          identitySigningPublicKey: Buffer.from(identitySigningPublicKey),
          signedPrekeyId: input.upload.signedPrekey.id,
          signedPrekeyPublic: Buffer.from(signedPrekeyPublic),
          signedPrekeySignature: Buffer.from(signedPrekeySignature),
          updatedAt: now,
        },
      });

    let stored = 0;
    if (input.upload.oneTimePrekeys.length > 0) {
      const rows = input.upload.oneTimePrekeys.map((prekey) => ({
        deviceId: input.deviceId,
        keyId: prekey.id,
        publicKey: Buffer.from(decodeKey(prekey.publicKey, 32)),
      }));
      const inserted = await this.deps.db
        .insert(oneTimePrekeys)
        .values(rows)
        .onConflictDoNothing({ target: [oneTimePrekeys.deviceId, oneTimePrekeys.keyId] })
        .returning({ keyId: oneTimePrekeys.keyId });
      stored = inserted.length;
    }

    // Vorrat begrenzen: älteste unverbrauchte Prekeys über dem Limit verwerfen.
    await this.deps.db.execute(sql`
      DELETE FROM one_time_prekeys
      WHERE device_id = ${input.deviceId}
        AND used_at IS NULL
        AND key_id NOT IN (
          SELECT key_id FROM one_time_prekeys
          WHERE device_id = ${input.deviceId} AND used_at IS NULL
          ORDER BY key_id DESC
          LIMIT ${MAX_STORED_ONE_TIME_PREKEYS}
        )
    `);

    const available = await this.countAvailableOneTimePrekeys(input.deviceId);

    await this.deps.db
      .update(devices)
      .set({ lastSeenAt: now })
      .where(eq(devices.id, input.deviceId));

    await this.deps.audit.record({
      action: 'keys.uploaded',
      actorUserId: input.userId,
      target: input.deviceId,
      meta: { storedOneTimePrekeys: stored, availableOneTimePrekeys: available },
    });

    return {
      storedOneTimePrekeys: stored,
      availableOneTimePrekeys: available,
      identityFingerprint: fingerprint(identitySigningPublicKey),
    };
  }

  /**
   * Claimt für die angegebenen Geräte je einen Prekey-Bundle.
   * One-Time-Prekeys werden atomar verbraucht (`FOR UPDATE SKIP LOCKED`),
   * damit parallele Claims nie denselben Schlüssel erhalten.
   */
  async claimPrekeys(
    input: ClaimPrekeysRequest & { requesterUserId: string; requesterDeviceId: string },
  ): Promise<PrekeyBundle[]> {
    const uniqueDeviceIds = [...new Set(input.deviceIds)].slice(0, 50);
    if (uniqueDeviceIds.length === 0) return [];

    // Autorisierung pro Zielgerät (Budget ist gerätebezogen, Interaktion
    // nutzerbezogen). Eigene Geräte sind immer erlaubt.
    const owners = await this.deps.db
      .select({ id: devices.id, userId: devices.userId })
      .from(devices)
      .where(inArray(devices.id, uniqueDeviceIds));
    for (const owner of owners) {
      await this.#assertClaimAuthorized({
        requesterUserId: input.requesterUserId,
        requesterDeviceId: input.requesterDeviceId,
        targetUserId: owner.userId,
        targetDeviceId: owner.id,
      });
    }

    const deviceRows = await this.deps.db
      .select({
        id: devices.id,
        userId: devices.userId,
        revokedAt: devices.revokedAt,
        registrationId: deviceKeys.registrationId,
        identityDhPublicKey: deviceKeys.identityDhPublicKey,
        identitySigningPublicKey: deviceKeys.identitySigningPublicKey,
        signedPrekeyId: deviceKeys.signedPrekeyId,
        signedPrekeyPublic: deviceKeys.signedPrekeyPublic,
        signedPrekeySignature: deviceKeys.signedPrekeySignature,
      })
      .from(devices)
      .innerJoin(deviceKeys, eq(deviceKeys.deviceId, devices.id))
      .where(
        and(
          eq(devices.userId, input.userId),
          isNull(devices.revokedAt),
          inArray(devices.id, uniqueDeviceIds),
        ),
      );

    const bundles: PrekeyBundle[] = [];
    for (const row of deviceRows) {
      const oneTimePrekey = await this.consumeOneTimePrekey(row.id);
      bundles.push({
        userId: row.userId,
        deviceId: row.id,
        registrationId: row.registrationId,
        identityDhPublicKey: toBase64(row.identityDhPublicKey),
        identitySigningPublicKey: toBase64(row.identitySigningPublicKey),
        signedPrekey: {
          id: row.signedPrekeyId,
          publicKey: toBase64(row.signedPrekeyPublic),
          signature: toBase64(row.signedPrekeySignature),
        },
        oneTimePrekey: oneTimePrekey
          ? { id: oneTimePrekey.keyId, publicKey: toBase64(oneTimePrekey.publicKey) }
          : null,
      });
    }
    return bundles;
  }

  async listUserDevices(
    viewerUserId: string,
    userId: string,
  ): Promise<UserDevicesResponse['devices']> {
    // Eigene Geräte immer; fremde nur bei gemeinsamer Konversation, in der der
    // Zielnutzer bereits selbst gehandelt hat (kein reines „DM anlegen"-Bypass).
    if (viewerUserId !== userId) {
      await this.#assertSharedConversation(viewerUserId, userId);
      if (!(await this.#hasInteracted(viewerUserId, userId))) {
        throw ApiError.forbidden(
          'Gerätezugriff erfordert eine Nachricht des Zielnutzers in einer gemeinsamen Konversation.',
        );
      }
    }

    const rows = await this.deps.db
      .select({
        id: devices.id,
        name: devices.name,
        platform: devices.platform,
        createdAt: devices.createdAt,
        lastSeenAt: devices.lastSeenAt,
        keyDeviceId: deviceKeys.deviceId,
      })
      .from(devices)
      .leftJoin(deviceKeys, eq(deviceKeys.deviceId, devices.id))
      .where(and(eq(devices.userId, userId), isNull(devices.revokedAt)))
      .orderBy(devices.createdAt);

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      platform: (row.platform as UserDevicesResponse['devices'][number]['platform']) ?? 'unknown',
      createdAt: row.createdAt.toISOString(),
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
      hasKeys: row.keyDeviceId !== null,
    }));
  }

  /**
   * Claim-Autorisierung pro (Requester-Gerät → Zielgerät):
   *  - eigene Geräte: immer;
   *  - fremd: aktive gemeinsame Konversation UND
   *      • erster Claim dieses Paars: erlaubt (Bootstrap braucht ihn, bevor das
   *        Ziel je geschrieben hat) — aber gegen das Stunden-Budget gezählt;
   *      • sonst nur mit Interaktionsnachweis (das Ziel hat in einer gemeinsamen
   *        Konversation bereits eine Nachricht gesendet).
   *  - Budget: max. 5 Claims/Stunde pro Paar (Redis, nicht durch neue DMs
   *    zurücksetzbar); darüber 429 mit `Retry-After`.
   */
  async #assertClaimAuthorized(input: {
    requesterUserId: string;
    requesterDeviceId: string;
    targetUserId: string;
    targetDeviceId: string;
  }): Promise<void> {
    if (input.requesterUserId === input.targetUserId) return;

    await this.#assertSharedConversation(input.requesterUserId, input.targetUserId);

    const budgetKey = `claim-budget:${input.requesterDeviceId}:${input.targetDeviceId}`;
    const firstKey = `claim-first:${input.requesterDeviceId}:${input.targetDeviceId}`;

    const used = Number((await this.deps.redis.get(budgetKey)) ?? 0);
    if (used >= CLAIM_BUDGET_PER_HOUR) {
      throw new ApiError(
        ErrorCodes.RATE_LIMITED,
        429,
        'Zu viele Prekey-Claims für dieses Gerät. Bitte später erneut versuchen.',
        { retryAfterSeconds: CLAIM_BUDGET_TTL_SECONDS },
        { 'retry-after': String(CLAIM_BUDGET_TTL_SECONDS) },
      );
    }

    const firstClaimUsed = (await this.deps.redis.exists(firstKey)) === 1;
    if (firstClaimUsed && !(await this.#hasInteracted(input.requesterUserId, input.targetUserId))) {
      throw ApiError.forbidden(
        'Prekey-Claim erfordert eine Nachricht des Zielnutzers in einer gemeinsamen Konversation.',
      );
    }

    // Erst nach erfolgreicher Prüfung zählen (erster Claim + Stundenbudget).
    await this.deps.redis
      .multi()
      .incr(budgetKey)
      .expire(budgetKey, CLAIM_BUDGET_TTL_SECONDS)
      .set(firstKey, '1', 'EX', CLAIM_FIRST_TTL_SECONDS)
      .exec();
  }

  /** Hat der Zielnutzer in einer Konversation des Requesters bereits geschrieben? */
  async #hasInteracted(requesterUserId: string, targetUserId: string): Promise<boolean> {
    const [hit] = await this.deps.db
      .select({ id: messages.id })
      .from(messages)
      .innerJoin(
        conversationMembers,
        eq(conversationMembers.conversationId, messages.conversationId),
      )
      .where(
        and(
          eq(messages.senderUserId, targetUserId),
          eq(conversationMembers.userId, requesterUserId),
          isNull(conversationMembers.leftAt),
        ),
      )
      .limit(1);
    return hit !== undefined;
  }

  /** Erlaubt Zugriff auf eigene Daten oder bei aktiver gemeinsamer Konversation. */
  async #assertSharedConversation(requesterUserId: string, targetUserId: string): Promise<void> {
    if (requesterUserId === targetUserId) return;

    const targetConversations = await this.deps.db
      .select({ conversationId: conversationMembers.conversationId })
      .from(conversationMembers)
      .where(and(eq(conversationMembers.userId, targetUserId), isNull(conversationMembers.leftAt)));
    const conversationIds = targetConversations.map((row) => row.conversationId);
    if (conversationIds.length === 0) {
      throw ApiError.forbidden('Keine gemeinsame Konversation mit diesem Nutzer.');
    }

    const [hit] = await this.deps.db
      .select({ conversationId: conversationMembers.conversationId })
      .from(conversationMembers)
      .where(
        and(
          eq(conversationMembers.userId, requesterUserId),
          isNull(conversationMembers.leftAt),
          inArray(conversationMembers.conversationId, conversationIds),
        ),
      )
      .limit(1);
    if (!hit) throw ApiError.forbidden('Keine gemeinsame Konversation mit diesem Nutzer.');
  }

  async countAvailableOneTimePrekeys(deviceId: string): Promise<number> {
    const [row] = await this.deps.db
      .select({ value: count() })
      .from(oneTimePrekeys)
      .where(and(eq(oneTimePrekeys.deviceId, deviceId), isNull(oneTimePrekeys.usedAt)));
    return Number(row?.value ?? 0);
  }

  /** Atomarer Verbrauch: nur ein gleichzeitiger Claim gewinnt pro Schlüssel. */
  private async consumeOneTimePrekey(
    deviceId: string,
  ): Promise<{ keyId: number; publicKey: Uint8Array } | null> {
    const result = await this.deps.db.execute(sql`
      UPDATE one_time_prekeys
      SET used_at = now()
      WHERE device_id = ${deviceId} AND used_at IS NULL
        AND key_id = (
          SELECT key_id FROM one_time_prekeys
          WHERE device_id = ${deviceId} AND used_at IS NULL
          ORDER BY key_id
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
      RETURNING key_id, public_key
    `);
    const rows = (result as unknown as { rows?: Array<{ key_id: number; public_key: Buffer }> })
      .rows;
    const row = rows?.[0];
    if (!row) return null;
    return { keyId: Number(row.key_id), publicKey: row.public_key };
  }
}

// ── Helfer ────────────────────────────────────────────────────────────────

function decodeKey(value: string, expectedLength: number): Uint8Array {
  const parsed = base64UrlSchema.safeParse(value);
  if (!parsed.success) {
    throw ApiError.validation('Schlüssel ist kein gültiges base64url.');
  }
  const bytes = Buffer.from(parsed.data.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (bytes.length !== expectedLength) {
    throw ApiError.validation(
      `Schlüssel muss ${expectedLength} Byte lang sein (ist ${bytes.length}).`,
    );
  }
  return new Uint8Array(bytes);
}

function toBase64(bytes: Uint8Array | Buffer): string {
  return Buffer.from(bytes).toString('base64url');
}

function fingerprint(publicKey: Uint8Array): string {
  const digest = createHash('sha256').update('NexusFingerprint-v1').update(publicKey).digest();
  return digest.subarray(0, 8).toString('hex');
}
