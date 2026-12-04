import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNull,
  like,
  lt,
  lte,
  max,
  or,
  sum,
  type SQL,
} from 'drizzle-orm';
import {
  ErrorCodes,
  type AdminAuditEntry,
  type AdminAuditQuery,
  type AdminAuditResponse,
  type AdminCreateUserRequest,
  type AdminStats,
  type AdminUpdateUserRequest,
  type AdminUser,
} from '@nexus/protocol';
import type { Db } from '../db/client';
import {
  attachments,
  auditLog,
  conversations,
  devices,
  messages,
  sessions,
  users,
  webauthnCredentials,
  type UserRow,
} from '../db/schema';
import { ApiError, isUniqueViolation } from '../lib/errors';
import { checkPasswordPolicy, hashPassword } from '../lib/passwords';
import type { AuditService } from './audit-service';
import type { ConversationService } from './conversation-service';
import type { SessionService } from './session-service';
import type { SettingsService } from './settings-service';
import type { AppConfig } from '../config';

/**
 * Händler-/Admin-Operationen. Bewusst ohne Admin-Session: Jeder Aufruf ist
 * bereits durch `requireManager` (MANAGER_TOKEN) autorisiert.
 */
export class AdminService {
  constructor(
    private readonly deps: {
      db: Db;
      config: AppConfig;
      audit: AuditService;
      sessions: SessionService;
      conversations: ConversationService;
      settings: SettingsService;
    },
  ) {}

  static toAdminUser(row: UserRow, lastSeenAt: string | null): AdminUser {
    return {
      id: row.id,
      handle: row.handle,
      displayName: row.displayName,
      isAdmin: row.isAdmin,
      isDisabled: row.isDisabled,
      createdAt: row.createdAt.toISOString(),
      lastSeenAt,
    };
  }

  async stats(): Promise<AdminStats> {
    const now = new Date();
    const [userRow] = await this.deps.db
      .select({ value: count() })
      .from(users)
      .where(eq(users.isDeleted, false));
    const [disabledRow] = await this.deps.db
      .select({ value: count() })
      .from(users)
      .where(and(eq(users.isDeleted, false), eq(users.isDisabled, true)));
    const [conversationRow] = await this.deps.db.select({ value: count() }).from(conversations);
    const [messageRow] = await this.deps.db.select({ value: count() }).from(messages);
    const [sessionRow] = await this.deps.db
      .select({ value: count() })
      .from(sessions)
      .where(and(isNull(sessions.revokedAt), gt(sessions.expiresAt, now)));
    const [storageRow] = await this.deps.db
      .select({ value: sum(attachments.totalBytes) })
      .from(attachments)
      .where(eq(attachments.status, 'complete'));

    return {
      users: Number(userRow?.value ?? 0),
      disabledUsers: Number(disabledRow?.value ?? 0),
      conversations: Number(conversationRow?.value ?? 0),
      messages: Number(messageRow?.value ?? 0),
      activeSessions: Number(sessionRow?.value ?? 0),
      storageBytes: storageBytesFromSum(storageRow?.value),
    };
  }

  async listUsers(input: {
    query?: string | undefined;
    limit: number;
    cursor?: string | undefined;
  }): Promise<{ users: AdminUser[]; nextCursor: string | null }> {
    const filters = [eq(users.isDeleted, false)];
    if (input.query && input.query.trim().length > 0) {
      const pattern = `%${escapeLike(input.query.trim())}%`;
      const search = or(ilike(users.handle, pattern), ilike(users.displayName, pattern));
      if (search) filters.push(search);
    }
    if (input.cursor) {
      filters.push(gt(users.handle, input.cursor));
    }

    const rows = await this.deps.db
      .select()
      .from(users)
      .where(and(...filters))
      .orderBy(asc(users.handle))
      .limit(input.limit + 1);

    const hasMore = rows.length > input.limit;
    const page = rows.slice(0, input.limit);
    const lastSeen = await this.#lastSeen(page.map((row) => row.id));
    return {
      users: page.map((row) => AdminService.toAdminUser(row, lastSeen.get(row.id) ?? null)),
      nextCursor: hasMore ? (page.at(-1)?.handle ?? null) : null,
    };
  }

  /**
   * Admin-Audit-Log lesen (neueste zuerst). Authentifizierung erfolgt bereits
   * über `requireManager`; `meta` wird unverändert durchgereicht.
   */
  async listAudit(query: AdminAuditQuery): Promise<AdminAuditResponse> {
    const filters: SQL[] = [];

    if (query.before !== undefined) {
      filters.push(lt(auditLog.id, query.before));
    }
    if (query.action !== undefined && query.action.length > 0) {
      if (query.action.endsWith('*')) {
        const prefix = query.action.slice(0, -1);
        filters.push(like(auditLog.action, `${escapeLike(prefix)}%`));
      } else {
        filters.push(eq(auditLog.action, query.action));
      }
    }
    if (query.actorUserId !== undefined) {
      filters.push(eq(auditLog.actorUserId, query.actorUserId));
    }
    if (query.target !== undefined && query.target.length > 0) {
      filters.push(ilike(auditLog.target, `%${escapeLike(query.target)}%`));
    }
    if (query.from !== undefined) {
      filters.push(gte(auditLog.createdAt, new Date(query.from)));
    }
    if (query.to !== undefined) {
      filters.push(lte(auditLog.createdAt, new Date(query.to)));
    }

    const rows = await this.deps.db
      .select({
        id: auditLog.id,
        action: auditLog.action,
        actorUserId: auditLog.actorUserId,
        actorHandle: users.handle,
        target: auditLog.target,
        ip: auditLog.ip,
        meta: auditLog.meta,
        createdAt: auditLog.createdAt,
      })
      .from(auditLog)
      .leftJoin(users, eq(auditLog.actorUserId, users.id))
      .where(filters.length > 0 ? and(...filters) : undefined)
      .orderBy(desc(auditLog.id))
      .limit(query.limit + 1);

    const hasMore = rows.length > query.limit;
    const page = rows.slice(0, query.limit);
    return {
      entries: page.map((row): AdminAuditEntry => ({
        id: row.id,
        action: row.action,
        actorUserId: row.actorUserId,
        actorHandle: row.actorHandle,
        target: row.target,
        ip: row.ip,
        meta: row.meta ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
      nextBefore: hasMore ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async createUser(input: AdminCreateUserRequest, ip: string): Promise<AdminUser> {
    const displayName = input.displayName ?? input.handle;
    const policy = checkPasswordPolicy(input.password, { handle: input.handle, displayName });
    if (!policy.ok) {
      throw new ApiError(
        ErrorCodes.WEAK_PASSWORD,
        400,
        policy.reason ?? 'Passwort erfüllt die Richtlinien nicht.',
      );
    }

    const passwordHash = await hashPassword(input.password, {
      memoryKib: this.deps.config.argon2.memoryKib,
      timeCost: this.deps.config.argon2.timeCost,
      parallelism: this.deps.config.argon2.parallelism,
    });

    let created: UserRow | undefined;
    try {
      [created] = await this.deps.db
        .insert(users)
        .values({
          handle: input.handle,
          displayName,
          passwordHash,
          isAdmin: input.isAdmin ?? false,
        })
        .returning();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw ApiError.conflict('Handle ist bereits vergeben.');
      }
      throw error;
    }
    if (!created) throw ApiError.internal('Nutzer konnte nicht angelegt werden.');

    await this.deps.audit.record({
      action: 'admin.user.create',
      actorUserId: null,
      target: created.id,
      ip,
      meta: { handle: created.handle, isAdmin: created.isAdmin },
    });
    return AdminService.toAdminUser(created, null);
  }

  async updateUser(userId: string, input: AdminUpdateUserRequest, ip: string): Promise<AdminUser> {
    const patch: { displayName?: string; isAdmin?: boolean; isDisabled?: boolean } = {};
    if (input.displayName !== undefined) patch.displayName = input.displayName;
    if (input.isAdmin !== undefined) patch.isAdmin = input.isAdmin;
    if (input.isDisabled !== undefined) patch.isDisabled = input.isDisabled;

    const [updated] = await this.deps.db
      .update(users)
      .set(patch)
      .where(eq(users.id, userId))
      .returning();
    if (!updated) throw ApiError.notFound('Nutzer nicht gefunden.');

    if (input.isDisabled === true) {
      await this.#disableUser(updated.id, ip);
    }

    await this.deps.audit.record({
      action: 'admin.user.update',
      actorUserId: null,
      target: updated.id,
      ip,
      meta: { fields: Object.keys(patch) },
    });

    const lastSeen = await this.#lastSeen([updated.id]);
    return AdminService.toAdminUser(updated, lastSeen.get(updated.id) ?? null);
  }

  async setPassword(
    userId: string,
    password: string,
    ip: string,
    revokePasskeys = false,
  ): Promise<{ revokedSessions: number; revokedPasskeys: number }> {
    const [user] = await this.deps.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) throw ApiError.notFound('Nutzer nicht gefunden.');

    const policy = checkPasswordPolicy(password, {
      handle: user.handle,
      displayName: user.displayName,
    });
    if (!policy.ok) {
      throw new ApiError(
        ErrorCodes.WEAK_PASSWORD,
        400,
        policy.reason ?? 'Passwort erfüllt die Richtlinien nicht.',
      );
    }

    const passwordHash = await hashPassword(password, {
      memoryKib: this.deps.config.argon2.memoryKib,
      timeCost: this.deps.config.argon2.timeCost,
      parallelism: this.deps.config.argon2.parallelism,
    });
    await this.deps.db.update(users).set({ passwordHash }).where(eq(users.id, userId));

    // Passwort-Reset beendet immer alle aktiven Sitzungen/Geräte und wirft sie
    // aus laufenden Calls (Key-Epoch-Rotation). Ein alter Refresh-Token ist
    // danach sofort ungültig.
    const revokedSessions = await this.#revokeUserSessionsAndDevices(
      userId,
      ip,
      'admin_password_reset',
    );

    let revokedPasskeys = 0;
    if (revokePasskeys) {
      const deleted = await this.deps.db
        .delete(webauthnCredentials)
        .where(eq(webauthnCredentials.userId, userId))
        .returning({ id: webauthnCredentials.id });
      revokedPasskeys = deleted.length;
      await this.deps.audit.record({
        action: 'admin.user.passkeys.revoke',
        actorUserId: null,
        target: userId,
        ip,
        meta: { revoked: revokedPasskeys },
      });
    }

    await this.deps.audit.record({
      action: 'admin.user.password',
      actorUserId: null,
      target: userId,
      ip,
      meta: { revokedSessions, revokedPasskeys },
    });
    return { revokedSessions, revokedPasskeys };
  }

  async revokeSessions(userId: string, ip: string): Promise<number> {
    const [user] = await this.deps.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.isDeleted, false)))
      .limit(1);
    if (!user) throw ApiError.notFound('Nutzer nicht gefunden.');

    const revoked = await this.deps.sessions.revokeAllUserSessions(userId, {
      reason: 'admin_revoked',
      actorUserId: null,
      ip,
    });
    await this.deps.audit.record({
      action: 'admin.user.sessions.revoke',
      actorUserId: null,
      target: userId,
      ip,
      meta: { revoked: revoked.length },
    });
    return revoked.length;
  }

  async getSettings(): Promise<{ registrationOpen: boolean }> {
    return { registrationOpen: await this.deps.settings.getRegistrationOpen() };
  }

  async updateSettings(
    input: { registrationOpen: boolean },
    ip: string,
  ): Promise<{ registrationOpen: boolean }> {
    const registrationOpen = await this.deps.settings.setRegistrationOpen(input.registrationOpen);
    await this.deps.audit.record({
      action: 'admin.settings.update',
      actorUserId: null,
      target: 'registrationOpen',
      ip,
      meta: { registrationOpen },
    });
    return { registrationOpen };
  }

  /** Deaktivieren: aktive Geräte/Sessions widerrufen, aus Calls werfen. */
  async #disableUser(userId: string, ip: string): Promise<void> {
    await this.#revokeUserSessionsAndDevices(userId, ip, 'admin_disabled');
  }

  /**
   * Gemeinsamer Revoke-Pfad für Deaktivierung und Passwort-Reset: Geräte
   * widerrufen, alle Sessions beenden (Redis-Marker/WS-Notify) und jedes
   * aktive Gerät aus laufenden Calls werfen (Epoch-Rotation).
   */
  async #revokeUserSessionsAndDevices(userId: string, ip: string, reason: string): Promise<number> {
    const activeDevices = await this.deps.db
      .select({ id: devices.id })
      .from(devices)
      .where(and(eq(devices.userId, userId), isNull(devices.revokedAt)));

    if (activeDevices.length > 0) {
      await this.deps.db
        .update(devices)
        .set({ revokedAt: new Date() })
        .where(and(eq(devices.userId, userId), isNull(devices.revokedAt)));
    }

    const revoked = await this.deps.sessions.revokeAllUserSessions(userId, {
      reason,
      actorUserId: null,
      ip,
    });

    for (const device of activeDevices) {
      await this.deps.conversations.removeDeviceFromCalls(userId, device.id);
    }
    return revoked.length;
  }

  async #lastSeen(userIds: string[]): Promise<Map<string, string | null>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.deps.db
      .select({
        userId: sessions.userId,
        lastSeenAt: max(sessions.lastUsedAt),
      })
      .from(sessions)
      .where(inArray(sessions.userId, userIds))
      .groupBy(sessions.userId);
    return new Map(
      rows.map((row) => [
        row.userId,
        row.lastSeenAt ? new Date(row.lastSeenAt).toISOString() : null,
      ]),
    );
  }
}

/** ILIKE-Wildcards entschärfen, damit Admin-Suchen keine Muster injizieren. */
function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/**
 * PostgreSQL `sum(bigint)` kommt als String. Nur exakt darstellbare Werte
 * zurückgeben; alles oberhalb von `Number.MAX_SAFE_INTEGER` wird gecappt.
 */
export function storageBytesFromSum(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Number.isSafeInteger(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
}
