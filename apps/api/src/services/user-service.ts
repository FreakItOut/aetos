import { and, count, eq, ilike, ne, or } from 'drizzle-orm';
import {
  type MyProfile,
  type PublicUser,
  type UsersResponse,
} from '@nexus/protocol';
import type { Db } from '../db/client';
import { users, webauthnCredentials, type UserRow } from '../db/schema';
import { ApiError } from '../lib/errors';
import type { PresenceService } from './presence-service';

export class UserService {
  constructor(
    private readonly deps: {
      db: Db;
      presence: PresenceService;
    },
  ) {}

  static toPublicUser(row: UserRow): PublicUser {
    return {
      id: row.id,
      handle: row.handle,
      displayName: row.displayName,
      avatarUrl: row.avatarKey ? `/api/v1/avatars/${row.avatarKey}` : null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  /**
   * Nutzerverzeichnis mit Präsenz-Schnappschuss.
   * Hinweis: Phase 3 ersetzt das durch den Kontakt-/Mitgliedsgraphen —
   * bis dahin ist das Verzeichnis bewusst auf 100 Einträge begrenzt.
   */
  async listUsers(
    viewerId: string,
    query: string | undefined,
  ): Promise<UsersResponse['users']> {
    const filters = [eq(users.isDeleted, false), ne(users.id, viewerId)];
    if (query && query.trim().length > 0) {
      const pattern = `%${escapeLike(query.trim())}%`;
      const search = or(
        ilike(users.handle, pattern),
        ilike(users.displayName, pattern),
      );
      if (search) filters.push(search);
    }

    const rows = await this.deps.db
      .select()
      .from(users)
      .where(and(...filters))
      .orderBy(users.handle)
      .limit(100);

    const presenceMap = await this.deps.presence.getMany(rows.map((row) => row.id));

    return rows.map((row) => {
      const presence = presenceMap.get(row.id) ?? { status: 'offline' as const, lastSeenAt: null };
      return {
        id: row.id,
        handle: row.handle,
        displayName: row.displayName,
        presence: {
          status: presence.status,
          lastSeenAt: presence.lastSeenAt,
        },
      };
    });
  }

  async getById(userId: string): Promise<UserRow> {
    const [row] = await this.deps.db
      .select()
      .from(users)
      .where(and(eq(users.id, userId), eq(users.isDeleted, false)))
      .limit(1);
    if (!row) throw ApiError.notFound('Nutzer nicht gefunden.');
    return row;
  }

  async profile(userId: string): Promise<MyProfile> {
    const user = await this.getById(userId);
    const [passkeyCountRow] = await this.deps.db
      .select({ value: count() })
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.userId, userId));
    return {
      user: UserService.toPublicUser(user),
      email: user.email ?? null,
      totpEnabled: user.totpEnabled,
      passkeyCount: Number(passkeyCountRow?.value ?? 0),
    };
  }

  /** Display-Name ändern (Avatar folgt mit dem Storage-Schritt in Phase 3). */
  async updateProfile(
    userId: string,
    input: { displayName?: string | undefined },
  ): Promise<PublicUser> {
    if (input.displayName !== undefined) {
      const [updated] = await this.deps.db
        .update(users)
        .set({ displayName: input.displayName })
        .where(eq(users.id, userId))
        .returning();
      if (!updated) throw ApiError.notFound('Nutzer nicht gefunden.');
      return UserService.toPublicUser(updated);
    }
    const user = await this.getById(userId);
    return UserService.toPublicUser(user);
  }
}

/** ILIKE-Wildcards entschärfen, damit Nutzereingaben nicht als Muster wirken. */
function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (match) => `\\${match}`);
}
