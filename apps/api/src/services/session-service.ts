import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { ErrorCodes, type DevicePlatform, type SessionInfo } from '@nexus/protocol';
import type { AppConfig } from '../config';
import type { Db } from '../db/client';
import { devices, sessions, users, type DeviceRow, type SessionRow } from '../db/schema';
import { ApiError, isUniqueViolation } from '../lib/errors';
import { RedisKeys, TTL } from '../lib/channels';
import type { RequestMeta } from '../lib/request-meta';
import {
  generateOpaqueToken,
  hashToken,
  type SignedAccessToken,
  type TokenService,
} from '../lib/tokens';
import type { RedisClient } from '../redis';
import type { AuditEntry } from './audit-service';

export interface SessionCreation {
  session: SessionRow;
  refreshToken: string;
  accessToken: SignedAccessToken;
  device: DeviceRow | null;
  /**
   * `true`, wenn dieses Login ein **neues Gerät** angelegt hat, während bereits
   * andere aktive Sitzungen des Nutzers existierten. Grundlage für den
   * Sicherheits-Hinweis `device.new` (kein Blocking). Reine Token-Rotation
   * (`rotate`) setzt immer `false`.
   */
  newDeviceLogin: boolean;
}

interface RevokeOptions {
  reason: string;
  actorUserId?: string | null;
  ip?: string | null;
}

/** Toleranzfenster: zwei parallele Refreshes (z. B. mehrere Tabs) sind erlaubt. */
const ROTATION_GRACE_MS = 15_000;

export class SessionService {
  constructor(
    private readonly deps: {
      db: Db;
      redis: RedisClient;
      config: AppConfig;
      tokens: TokenService;
      audit: { record(entry: AuditEntry): Promise<void> };
      /** informiert alle WS-Gateways über sofortige Widerrufe */
      notifyRevoked: (sessionIds: string[]) => Promise<void>;
    },
  ) {}

  get accessTokenTtlSeconds(): number {
    return this.deps.tokens.ttlSeconds;
  }

  async create(userId: string, meta: RequestMeta): Promise<SessionCreation> {
    const resolved = await this.#resolveDevice(userId, meta);
    const device = resolved.device;
    // Erkennung VOR dem Insert der neuen Session: Nur wenn bereits andere
    // aktive Sitzungen existierten, gibt es Empfänger für `device.new`.
    const otherActiveSessions = resolved.created ? await this.#countActiveSessions(userId) : 0;
    const refreshToken = generateOpaqueToken(32);
    const now = new Date();
    const expiresAt = new Date(
      now.getTime() + this.deps.config.refreshTokenTtlDays * 24 * 60 * 60 * 1000,
    );

    const [session] = await this.deps.db
      .insert(sessions)
      .values({
        userId,
        deviceId: device?.id ?? null,
        tokenHash: hashToken(refreshToken),
        familyId: randomUUID(),
        userAgent: meta.userAgent,
        ip: meta.ip,
        expiresAt,
        lastUsedAt: now,
      })
      .returning();
    if (!session) throw ApiError.internal('Session konnte nicht angelegt werden.');

    const accessToken = await this.deps.tokens.signAccessToken({
      sub: userId,
      sid: session.id,
      did: device?.id ?? null,
    });
    return {
      session,
      refreshToken,
      accessToken,
      device,
      newDeviceLogin: resolved.created && otherActiveSessions > 0,
    };
  }

  /**
   * Rotation mit Reuse-Detection:
   *  - unbekannt/abgelaufen → 401
   *  - innerhalb des Toleranzfensters erneut benutzt → 401 "rotated" (kein Alarm)
   *  - danach erneut benutzt → Familie wird vollständig widerrufen (Token-Diebstahl)
   */
  async rotate(refreshToken: string, meta: RequestMeta): Promise<SessionCreation> {
    const tokenHash = hashToken(refreshToken);
    const [old] = await this.deps.db
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, tokenHash))
      .limit(1);
    if (!old) throw ApiError.unauthorized('Session unbekannt.');

    if (old.revokedAt) {
      const withinGrace =
        old.replacedById !== null && Date.now() - old.revokedAt.getTime() < ROTATION_GRACE_MS;
      if (withinGrace) {
        throw new ApiError(
          ErrorCodes.REFRESH_ROTATED,
          401,
          'Refresh-Token wurde bereits rotiert. Bitte Anfrage mit dem neuen Token wiederholen.',
        );
      }
      await this.revokeFamily(old.familyId, {
        reason: 'refresh_reuse',
        actorUserId: old.userId,
        ip: meta.ip,
      });
      await this.deps.audit.record({
        action: 'session.refresh_reuse',
        actorUserId: old.userId,
        target: old.id,
        ip: meta.ip,
      });
      throw new ApiError(
        ErrorCodes.REFRESH_REUSE,
        401,
        'Refresh-Token erneut verwendet — alle Sitzungen dieser Familie wurden beendet.',
      );
    }

    if (old.expiresAt.getTime() <= Date.now()) {
      await this.#markRevoked([old.id], 'expired');
      throw ApiError.unauthorized('Session abgelaufen.');
    }

    const [user] = await this.deps.db
      .select({ id: users.id, isDeleted: users.isDeleted, isDisabled: users.isDisabled })
      .from(users)
      .where(eq(users.id, old.userId))
      .limit(1);
    if (!user || user.isDeleted || user.isDisabled) {
      await this.#markRevoked([old.id], 'user_unavailable');
      throw ApiError.unauthorized('Konto nicht verfügbar.');
    }

    const now = new Date();
    const newRefreshToken = generateOpaqueToken(32);
    const expiresAt = new Date(
      now.getTime() + this.deps.config.refreshTokenTtlDays * 24 * 60 * 60 * 1000,
    );

    const rotated = await this.deps.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(sessions)
        .values({
          userId: old.userId,
          deviceId: old.deviceId,
          tokenHash: hashToken(newRefreshToken),
          familyId: old.familyId,
          parentId: old.id,
          userAgent: meta.userAgent,
          ip: meta.ip,
          expiresAt,
          lastUsedAt: now,
        })
        .returning();
      if (!created) throw ApiError.internal('Rotation fehlgeschlagen.');
      await tx
        .update(sessions)
        .set({ revokedAt: now, replacedById: created.id, lastUsedAt: now })
        .where(eq(sessions.id, old.id));
      if (old.deviceId) {
        await tx.update(devices).set({ lastSeenAt: now }).where(eq(devices.id, old.deviceId));
      }
      return created;
    });

    const accessToken = await this.deps.tokens.signAccessToken({
      sub: old.userId,
      sid: rotated.id,
      did: old.deviceId,
    });

    const device = old.deviceId ? await this.#deviceById(old.deviceId) : null;
    return {
      session: rotated,
      refreshToken: newRefreshToken,
      accessToken,
      device,
      newDeviceLogin: false,
    };
  }

  async revokeSession(sessionId: string, options: RevokeOptions): Promise<void> {
    const [row] = await this.deps.db
      .select({ id: sessions.id, userId: sessions.userId })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .limit(1);
    if (!row) throw ApiError.notFound('Session nicht gefunden.');
    await this.#markRevoked([row.id], options.reason);
    await this.deps.audit.record({
      action: 'session.revoked',
      actorUserId: options.actorUserId ?? row.userId,
      target: row.id,
      ip: options.ip ?? null,
      meta: { reason: options.reason },
    });
  }

  async revokeFamily(familyId: string, options: RevokeOptions): Promise<string[]> {
    const rows = await this.deps.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.familyId, familyId), isNull(sessions.revokedAt)));
    const ids = rows.map((row) => row.id);
    await this.#markRevoked(ids, options.reason);
    if (ids.length > 0) {
      await this.deps.audit.record({
        action: 'session.family_revoked',
        actorUserId: options.actorUserId ?? null,
        target: familyId,
        ip: options.ip ?? null,
        meta: { reason: options.reason, sessionCount: ids.length },
      });
    }
    return ids;
  }

  async revokeDeviceSessions(deviceId: string, options: RevokeOptions): Promise<string[]> {
    const rows = await this.deps.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.deviceId, deviceId), isNull(sessions.revokedAt)));
    const ids = rows.map((row) => row.id);
    await this.#markRevoked(ids, options.reason);
    return ids;
  }

  async revokeAllUserSessions(
    userId: string,
    options: RevokeOptions & { exceptSessionId?: string },
  ): Promise<string[]> {
    const rows = await this.deps.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
    const ids = rows.map((row) => row.id).filter((id) => id !== options.exceptSessionId);
    await this.#markRevoked(ids, options.reason);
    return ids;
  }

  /**
   * „Alle anderen Geräte abmelden“: widerruft alle aktiven Sessions des
   * Nutzers außer der aktuellen. Betroffene Geräte werden zusätzlich aus
   * laufenden Calls entfernt (Epoch-Rotation) — der Aufrufer liefert dafür
   * `removeDeviceFromCalls`, damit dieser Service nicht vom
   * ConversationService abhängt.
   */
  async revokeOtherSessions(
    userId: string,
    keepSessionId: string,
    options: RevokeOptions & {
      removeDeviceFromCalls?: (deviceId: string) => Promise<void>;
    },
  ): Promise<number> {
    const rows = await this.deps.db
      .select({ id: sessions.id, deviceId: sessions.deviceId })
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date()),
        ),
      );

    const affected = rows.filter((row) => row.id !== keepSessionId);
    const ids = affected.map((row) => row.id);
    await this.#markRevoked(ids, options.reason);

    const deviceIds = [
      ...new Set(
        affected
          .map((row) => row.deviceId)
          .filter((deviceId): deviceId is string => deviceId !== null),
      ),
    ];
    if (options.removeDeviceFromCalls) {
      for (const deviceId of deviceIds) {
        await options.removeDeviceFromCalls(deviceId);
      }
    }

    await this.deps.audit.record({
      action: 'session.revoked_others',
      actorUserId: options.actorUserId ?? userId,
      target: keepSessionId,
      ip: options.ip ?? null,
      meta: { count: ids.length, deviceCount: deviceIds.length },
    });

    return ids.length;
  }

  async list(userId: string, currentSessionId: string): Promise<SessionInfo[]> {
    const rows = await this.deps.db
      .select({
        id: sessions.id,
        deviceId: sessions.deviceId,
        userAgent: sessions.userAgent,
        createdAt: sessions.createdAt,
        lastUsedAt: sessions.lastUsedAt,
        expiresAt: sessions.expiresAt,
        deviceName: devices.name,
        platform: devices.platform,
      })
      .from(sessions)
      .leftJoin(devices, eq(sessions.deviceId, devices.id))
      .where(
        and(
          eq(sessions.userId, userId),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(sessions.createdAt));

    return rows.map((row) => ({
      id: row.id,
      deviceId: row.deviceId,
      deviceName: row.deviceName,
      platform: row.platform,
      userAgent: row.userAgent,
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      expiresAt: row.expiresAt.toISOString(),
      current: row.id === currentSessionId,
    }));
  }

  /** Prüft den Redis-Marker (schneller Pfad für jeden authentifizierten Request). */
  async isSessionRevoked(sessionId: string): Promise<boolean> {
    const result = await this.deps.redis.exists(RedisKeys.revokedSession(sessionId));
    return result === 1;
  }

  async #markRevoked(sessionIds: string[], reason: string): Promise<void> {
    const ids = sessionIds.filter((id) => id.length > 0);
    if (ids.length === 0) return;
    const now = new Date();
    await this.deps.db
      .update(sessions)
      .set({ revokedAt: now })
      .where(and(inArray(sessions.id, ids), isNull(sessions.revokedAt)));

    const ttl = this.deps.tokens.ttlSeconds + TTL.rateLimitAccessTokenGraceSeconds;
    const pipeline = this.deps.redis.pipeline();
    for (const id of ids) {
      pipeline.set(RedisKeys.revokedSession(id), reason, 'EX', ttl);
    }
    await pipeline.exec();
    await this.deps.notifyRevoked(ids);
  }

  async #resolveDevice(
    userId: string,
    meta: RequestMeta,
  ): Promise<{ device: DeviceRow | null; created: boolean }> {
    const name = meta.deviceName ?? defaultDeviceName(meta.devicePlatform);
    const now = new Date();
    const installId = meta.deviceInstallId;

    // Mit Install-ID: Gerät ist an die Installation gebunden (Name/Plattform
    // dürfen sich ändern). Ohne: Legacy-Fallback über Name+Plattform.
    const conditions = [eq(devices.userId, userId), isNull(devices.revokedAt)];
    if (installId) {
      conditions.push(eq(devices.installId, installId));
    } else {
      conditions.push(eq(devices.name, name), eq(devices.platform, meta.devicePlatform));
    }

    const [existing] = await this.deps.db
      .select()
      .from(devices)
      .where(and(...conditions))
      .limit(1);
    if (existing) {
      const [updated] = await this.deps.db
        .update(devices)
        .set(
          installId
            ? { lastSeenAt: now, name, platform: meta.devicePlatform }
            : { lastSeenAt: now },
        )
        .where(eq(devices.id, existing.id))
        .returning();
      return { device: updated ?? existing, created: false };
    }
    let created: DeviceRow | undefined;
    try {
      [created] = await this.deps.db
        .insert(devices)
        .values({
          userId,
          name,
          platform: meta.devicePlatform,
          installId: installId ?? null,
          lastSeenAt: now,
        })
        .returning();
    } catch (error) {
      // Race: zwei parallele Erstanmeldungen derselben Installation. Der
      // partielle Unique-Index lässt nur eine Zeile zu → Gewinner erneut lesen
      // und wie ein Upsert behandeln.
      if (!installId || !isUniqueViolation(error)) throw error;
      const [raced] = await this.deps.db
        .select()
        .from(devices)
        .where(
          and(
            eq(devices.userId, userId),
            eq(devices.installId, installId),
            isNull(devices.revokedAt),
          ),
        )
        .limit(1);
      if (!raced) throw error;
      const [updated] = await this.deps.db
        .update(devices)
        .set({ lastSeenAt: now, name, platform: meta.devicePlatform })
        .where(eq(devices.id, raced.id))
        .returning();
      return { device: updated ?? raced, created: false };
    }
    if (created) {
      await this.deps.audit.record({
        action: 'device.created',
        actorUserId: userId,
        target: created.id,
        ip: meta.ip,
        meta: {
          name,
          platform: meta.devicePlatform,
          ...(installId ? { installId } : {}),
        },
      });
    }
    return { device: created ?? null, created: created !== undefined };
  }

  /** Anzahl aktiver Sitzungen (vor dem Insert der neuen Session). */
  async #countActiveSessions(userId: string): Promise<number> {
    const rows = await this.deps.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date()),
        ),
      );
    return rows.length;
  }

  async #deviceById(deviceId: string): Promise<DeviceRow | null> {
    const [row] = await this.deps.db
      .select()
      .from(devices)
      .where(eq(devices.id, deviceId))
      .limit(1);
    return row ?? null;
  }
}

function defaultDeviceName(platform: DevicePlatform): string {
  switch (platform) {
    case 'web':
      return 'Web-Browser';
    case 'windows':
      return 'Windows-App';
    case 'macos':
      return 'macOS-App';
    case 'linux':
      return 'Linux-App';
    case 'ios':
      return 'iOS-App';
    case 'android':
      return 'Android-App';
    default:
      return 'Unbekanntes Gerät';
  }
}
