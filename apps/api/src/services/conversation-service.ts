import { createHash } from 'node:crypto';
import { and, count, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  type ConversationDevice,
  type ConversationMember,
  type ConversationPin,
  type ConversationSummary,
  type CreateConversationRequest,
  type MessageKind,
} from '@nexus/protocol';
import type { Db } from '../db/client';
import {
  conversationFavorites,
  conversationMembers,
  conversationPins,
  conversations,
  deviceKeys,
  devices,
  messages,
  users,
} from '../db/schema';
import { ApiError } from '../lib/errors';
import type { AuditService } from './audit-service';
import type { LivekitService } from './livekit-service';

export interface ConversationMembership {
  conversationId: string;
  kind: 'dm' | 'group';
  role: 'owner' | 'admin' | 'member';
  keyEpoch: number;
  e2eeMode: 'ratchet' | 'sender_key';
}

/**
 * Räume und Mitgliedschaft.
 *
 * E2EE-relevant: `keyEpoch` wird bei **jeder** Mitgliedschaftsänderung erhöht.
 * Sender erzeugen dann neue Sender Keys (und verteilen sie), Empfänger lehnen
 * Nachrichten alter Epochen ab. Damit kann ein neu hinzugefügtes Mitglied
 * keine alten Nachrichten lesen.
 */
export class ConversationService {
  constructor(
    private readonly deps: {
      db: Db;
      audit: AuditService;
      livekit: LivekitService;
    },
  ) {}

  async create(userId: string, input: CreateConversationRequest): Promise<ConversationSummary> {
    const memberIds = await this.resolveHandles(input.memberHandles, userId);

    if (input.kind === 'dm') {
      if (memberIds.length !== 1) {
        throw ApiError.validation('Eine Direktnachricht hat genau einen Gesprächspartner.');
      }
      const dmKey = dmKeyFor(userId, memberIds[0]!);
      const [existing] = await this.deps.db
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.dmKey, dmKey))
        .limit(1);
      if (existing) return this.getSummary(userId, existing.id);

      const created = await this.#insertConversation({
        kind: 'dm',
        title: null,
        e2eeMode: 'ratchet',
        dmKey,
        createdBy: userId,
        memberIds: [userId, ...memberIds],
        ownerId: userId,
      });
      return created;
    }

    const created = await this.#insertConversation({
      kind: 'group',
      title: input.title ?? null,
      e2eeMode: 'sender_key',
      dmKey: null,
      createdBy: userId,
      memberIds: [userId, ...memberIds],
      ownerId: userId,
    });
    return created;
  }

  async listForUser(
    userId: string,
    options: { includeArchived?: boolean } = {},
  ): Promise<ConversationSummary[]> {
    const rows = await this.deps.db
      .select({ conversationId: conversationMembers.conversationId })
      .from(conversationMembers)
      .where(
        and(
          eq(conversationMembers.userId, userId),
          isNull(conversationMembers.leftAt),
          options.includeArchived ? undefined : isNull(conversationMembers.archivedAt),
        ),
      );

    const summaries = await Promise.all(
      rows.map((row) => this.#summary(row.conversationId, userId)),
    );
    return summaries.sort((a, b) => {
      const left = a.lastMessage?.seq ?? 0;
      const right = b.lastMessage?.seq ?? 0;
      return right - left;
    });
  }

  async getSummary(userId: string, conversationId: string): Promise<ConversationSummary> {
    await this.requireMembership(userId, conversationId);
    return this.#summary(conversationId, userId);
  }

  async requireMembership(userId: string, conversationId: string): Promise<ConversationMembership> {
    const [row] = await this.deps.db
      .select({
        kind: conversations.kind,
        e2eeMode: conversations.e2eeMode,
        keyEpoch: conversations.keyEpoch,
        role: conversationMembers.role,
      })
      .from(conversationMembers)
      .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, userId),
          isNull(conversationMembers.leftAt),
        ),
      )
      .limit(1);
    if (!row) throw ApiError.forbidden('Kein Mitglied dieser Konversation.');
    return {
      conversationId,
      kind: row.kind as 'dm' | 'group',
      role: row.role as 'owner' | 'admin' | 'member',
      keyEpoch: row.keyEpoch,
      e2eeMode: row.e2eeMode as 'ratchet' | 'sender_key',
    };
  }

  async addMember(
    actorUserId: string,
    conversationId: string,
    handle: string,
  ): Promise<ConversationSummary> {
    const membership = await this.requireMembership(actorUserId, conversationId);
    if (membership.kind !== 'group') {
      throw ApiError.validation('Mitglieder können nur zu Gruppen hinzugefügt werden.');
    }
    if (membership.role === 'member') {
      throw ApiError.forbidden('Nur Owner/Admins dürfen Mitglieder hinzufügen.');
    }
    const [targetUserId] = await this.resolveHandles([handle], actorUserId);
    if (!targetUserId) throw ApiError.notFound('Nutzer nicht gefunden.');

    const [existing] = await this.deps.db
      .select({ leftAt: conversationMembers.leftAt, joinedAt: conversationMembers.joinedAt })
      .from(conversationMembers)
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, targetUserId),
        ),
      )
      .limit(1);
    if (existing && existing.leftAt === null) {
      throw ApiError.conflict('Nutzer ist bereits Mitglied.');
    }

    const [lastMessage] = await this.deps.db
      .select({ seq: messages.seq })
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(desc(messages.seq))
      .limit(1);

    await this.deps.db.transaction(async (tx) => {
      if (existing) {
        await tx
          .update(conversationMembers)
          .set({
            leftAt: null,
            joinedAt: new Date(),
            // Wiederbeitritt hebt ein evtl. gesetztes Archiv auf.
            archivedAt: null,
            // Neues Mitglied startet auf dem aktuellen Stand (alte Inhalte sind
            // kryptografisch nicht lesbar — neue Epoche).
            lastReadSeq: Number(lastMessage?.seq ?? 0),
          })
          .where(
            and(
              eq(conversationMembers.conversationId, conversationId),
              eq(conversationMembers.userId, targetUserId),
            ),
          );
      } else {
        await tx.insert(conversationMembers).values({
          conversationId,
          userId: targetUserId,
          role: 'member',
          lastReadSeq: Number(lastMessage?.seq ?? 0),
        });
      }
      await tx
        .update(conversations)
        .set({ keyEpoch: sql`${conversations.keyEpoch} + 1` })
        .where(eq(conversations.id, conversationId));
    });

    await this.deps.audit.record({
      action: 'conversation.member_added',
      actorUserId,
      target: conversationId,
      meta: { addedUserId: targetUserId },
    });
    return this.#summary(conversationId, actorUserId);
  }

  async removeMember(
    actorUserId: string,
    conversationId: string,
    targetUserId: string,
  ): Promise<ConversationSummary> {
    const membership = await this.requireMembership(actorUserId, conversationId);
    if (membership.kind !== 'group') {
      throw ApiError.validation('Mitglieder können nur aus Gruppen entfernt werden.');
    }
    if (membership.role === 'member' && actorUserId !== targetUserId) {
      throw ApiError.forbidden('Nur Owner/Admins dürfen Mitglieder entfernen.');
    }

    const [target] = await this.deps.db
      .select({ role: conversationMembers.role, leftAt: conversationMembers.leftAt })
      .from(conversationMembers)
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, targetUserId),
        ),
      )
      .limit(1);
    if (!target || target.leftAt !== null) {
      throw ApiError.notFound('Mitglied nicht gefunden.');
    }
    if (target.role === 'owner' && actorUserId !== targetUserId) {
      throw ApiError.forbidden('Der Owner kann nicht entfernt werden.');
    }

    await this.deps.db.transaction(async (tx) => {
      await tx
        .update(conversationMembers)
        .set({ leftAt: new Date() })
        .where(
          and(
            eq(conversationMembers.conversationId, conversationId),
            eq(conversationMembers.userId, targetUserId),
          ),
        );
      await tx
        .update(conversations)
        .set({ keyEpoch: sql`${conversations.keyEpoch} + 1` })
        .where(eq(conversations.id, conversationId));
    });

    // Laufenden Sprach-/Video-Call verlassen: alle Geräte des Entfernten
    // sofort aus dem Raum werfen (best effort, Mitgliedschaft ist bereits weg).
    await this.#removeUserFromCall(actorUserId, conversationId, targetUserId);

    await this.deps.audit.record({
      action: 'conversation.member_removed',
      actorUserId,
      target: conversationId,
      meta: { removedUserId: targetUserId },
    });
    return this.#summary(conversationId, actorUserId);
  }

  /** Aktive (nicht verlassene) Konversationen eines Nutzers. */
  async activeConversationIdsForUser(userId: string): Promise<string[]> {
    const rows = await this.deps.db
      .select({ conversationId: conversationMembers.conversationId })
      .from(conversationMembers)
      .where(and(eq(conversationMembers.userId, userId), isNull(conversationMembers.leftAt)));
    return rows.map((row) => row.conversationId);
  }

  /**
   * Entfernt ein Gerät aus allen laufenden Calls des Nutzers
   * (z. B. nach `POST /devices/:id/revoke`). Fehler werden toleriert.
   */
  async removeDeviceFromCalls(userId: string, deviceId: string): Promise<void> {
    const conversationIds = await this.activeConversationIdsForUser(userId);
    const identity = `${userId}:${deviceId}`;
    let removed = 0;

    for (const conversationId of conversationIds) {
      // Geräte-/Session-Widerruf rotiert Chat- und Call-Keys (neue Epoche),
      // unabhängig davon, ob der SFU gerade erreichbar ist.
      await this.deps.db
        .update(conversations)
        .set({ keyEpoch: sql`${conversations.keyEpoch} + 1` })
        .where(eq(conversations.id, conversationId));

      try {
        await this.deps.livekit.removeParticipant(conversationId, identity);
        removed += 1;
      } catch (error) {
        // Widerruf bleibt bestehen, auch wenn der SFU gerade nicht erreichbar ist.
        console.warn(
          `[rtc] removeParticipant(${conversationId}, ${identity}) fehlgeschlagen: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    if (conversationIds.length > 0) {
      await this.deps.audit.record({
        action: 'rtc.participant_removed',
        actorUserId: userId,
        target: identity,
        meta: {
          conversationCount: removed,
          rotatedConversations: conversationIds.length,
          reason: 'device_revoked',
        },
      });
    }
  }

  /** Entfernt alle aktiven Geräte eines Nutzers aus dem Call dieser Konversation. */
  async #removeUserFromCall(
    actorUserId: string,
    conversationId: string,
    userId: string,
  ): Promise<void> {
    const rows = await this.deps.db
      .select({ id: devices.id })
      .from(devices)
      .where(and(eq(devices.userId, userId), isNull(devices.revokedAt)));
    if (rows.length === 0) return;

    let removed = 0;
    for (const row of rows) {
      const identity = `${userId}:${row.id}`;
      try {
        await this.deps.livekit.removeParticipant(conversationId, identity);
        removed += 1;
      } catch (error) {
        console.warn(
          `[rtc] removeParticipant(${conversationId}, ${identity}) fehlgeschlagen: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    if (removed > 0) {
      await this.deps.audit.record({
        action: 'rtc.participant_removed',
        actorUserId,
        target: userId,
        meta: { conversationId, deviceCount: removed, reason: 'member_removed' },
      });
    }
  }

  async updateTitle(
    actorUserId: string,
    conversationId: string,
    title: string,
  ): Promise<ConversationSummary> {
    const membership = await this.requireMembership(actorUserId, conversationId);
    if (membership.kind !== 'group') {
      throw ApiError.validation('Nur Gruppen haben einen Titel.');
    }
    await this.deps.db
      .update(conversations)
      .set({ title })
      .where(eq(conversations.id, conversationId));
    return this.#summary(conversationId, actorUserId);
  }

  /**
   * Aktive Geräte aller Mitglieder — die Empfängermenge für geräteweise
   * Envelopes (inklusive eigener Zweitgeräte für die Sync-Kopie).
   */
  async listTargetDevices(userId: string, conversationId: string): Promise<ConversationDevice[]> {
    await this.requireMembership(userId, conversationId);
    const rows = await this.deps.db
      .select({
        deviceId: devices.id,
        userId: devices.userId,
        name: devices.name,
        platform: devices.platform,
        handle: users.handle,
        keyDeviceId: deviceKeys.deviceId,
      })
      .from(conversationMembers)
      .innerJoin(devices, eq(devices.userId, conversationMembers.userId))
      .innerJoin(users, eq(users.id, devices.userId))
      .leftJoin(deviceKeys, eq(deviceKeys.deviceId, devices.id))
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          isNull(conversationMembers.leftAt),
          isNull(devices.revokedAt),
        ),
      );

    return rows.map((row) => ({
      deviceId: row.deviceId,
      userId: row.userId,
      handle: row.handle,
      name: row.name,
      platform: row.platform,
      hasKeys: row.keyDeviceId !== null,
      own: row.userId === userId,
    }));
  }

  async markRead(userId: string, conversationId: string, messageSeq: number): Promise<void> {
    await this.requireMembership(userId, conversationId);
    await this.deps.db
      .update(conversationMembers)
      .set({ lastReadSeq: messageSeq })
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, userId),
          sql`${conversationMembers.lastReadSeq} < ${messageSeq}`,
        ),
      );
  }

  // ── Chat-Organisation: Pins, Favoriten, Archiv ─────────────────────────

  async listPins(userId: string, conversationId: string): Promise<ConversationPin[]> {
    await this.requireMembership(userId, conversationId);
    const rows = await this.deps.db
      .select({
        messageId: conversationPins.messageId,
        pinnedByUserId: conversationPins.pinnedByUserId,
        createdAt: conversationPins.createdAt,
      })
      .from(conversationPins)
      .where(eq(conversationPins.conversationId, conversationId))
      .orderBy(desc(conversationPins.createdAt));

    return rows.map((row) => ({
      messageId: row.messageId,
      pinnedByUserId: row.pinnedByUserId,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  /** Idempotent: ein bereits gepinnter Eintrag bleibt unverändert. */
  async addPin(
    userId: string,
    conversationId: string,
    messageId: string,
  ): Promise<{ inserted: boolean }> {
    await this.requireMembership(userId, conversationId);
    await this.#requireMessageInConversation(conversationId, messageId);

    const inserted = await this.deps.db
      .insert(conversationPins)
      .values({ conversationId, messageId, pinnedByUserId: userId })
      .onConflictDoNothing({
        target: [conversationPins.conversationId, conversationPins.messageId],
      })
      .returning({ messageId: conversationPins.messageId });

    if (inserted.length > 0) {
      await this.deps.audit.record({
        action: 'conversation.pin.added',
        actorUserId: userId,
        target: conversationId,
        meta: { messageId },
      });
    }
    return { inserted: inserted.length > 0 };
  }

  /** Idempotent: `removed` sagt, ob tatsächlich ein Eintrag gelöscht wurde. */
  async removePin(
    userId: string,
    conversationId: string,
    messageId: string,
  ): Promise<{ removed: boolean }> {
    await this.requireMembership(userId, conversationId);
    await this.#requireMessageInConversation(conversationId, messageId);

    const removed = await this.deps.db
      .delete(conversationPins)
      .where(
        and(
          eq(conversationPins.conversationId, conversationId),
          eq(conversationPins.messageId, messageId),
        ),
      )
      .returning({ messageId: conversationPins.messageId });

    if (removed.length > 0) {
      await this.deps.audit.record({
        action: 'conversation.pin.removed',
        actorUserId: userId,
        target: conversationId,
        meta: { messageId },
      });
    }
    return { removed: removed.length > 0 };
  }

  async setFavorite(userId: string, conversationId: string, favorite: boolean): Promise<void> {
    await this.requireMembership(userId, conversationId);
    if (favorite) {
      await this.deps.db
        .insert(conversationFavorites)
        .values({ userId, conversationId })
        .onConflictDoNothing({
          target: [conversationFavorites.userId, conversationFavorites.conversationId],
        });
    } else {
      await this.deps.db
        .delete(conversationFavorites)
        .where(
          and(
            eq(conversationFavorites.userId, userId),
            eq(conversationFavorites.conversationId, conversationId),
          ),
        );
    }
  }

  async setArchived(userId: string, conversationId: string, archived: boolean): Promise<void> {
    await this.requireMembership(userId, conversationId);
    await this.deps.db
      .update(conversationMembers)
      .set({ archivedAt: archived ? new Date() : null })
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, userId),
        ),
      );
  }

  async #requireMessageInConversation(conversationId: string, messageId: string): Promise<void> {
    const [row] = await this.deps.db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.conversationId, conversationId)))
      .limit(1);
    if (!row) throw ApiError.notFound('Nachricht nicht gefunden.');
  }

  /** Aktive Mitglieds-IDs (für Benachrichtigungen bei Änderungen). */
  async activeMemberIds(conversationId: string): Promise<string[]> {
    const rows = await this.deps.db
      .select({ userId: conversationMembers.userId })
      .from(conversationMembers)
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          isNull(conversationMembers.leftAt),
        ),
      );
    return rows.map((row) => row.userId);
  }

  /**
   * Gültige Empfänger-Geräte (Menge) für die Envelope-Validierung.
   * Nur Geräte mit hochgeladenen Schlüsseln — Geräte ohne Keys können nicht
   * entschlüsseln und bekommen daher keine Envelopes.
   */
  async targetDeviceIdSet(conversationId: string): Promise<Set<string>> {
    const rows = await this.deps.db
      .select({ deviceId: devices.id })
      .from(conversationMembers)
      .innerJoin(devices, eq(devices.userId, conversationMembers.userId))
      .innerJoin(deviceKeys, eq(deviceKeys.deviceId, devices.id))
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          isNull(conversationMembers.leftAt),
          isNull(devices.revokedAt),
        ),
      );
    return new Set(rows.map((row) => row.deviceId));
  }

  async resolveHandles(handles: string[], selfUserId: string): Promise<string[]> {
    const normalized = [...new Set(handles.map((handle) => handle.trim().toLowerCase()))];
    const rows = await this.deps.db
      .select({ id: users.id, handle: users.handle })
      .from(users)
      .where(and(inArray(users.handle, normalized), eq(users.isDeleted, false)));

    const found = new Map(rows.map((row) => [row.handle.toLowerCase(), row.id]));
    const missing = normalized.filter((handle) => !found.has(handle));
    if (missing.length > 0) {
      throw ApiError.notFound(`Unbekannte Handle(s): ${missing.join(', ')}`);
    }
    return rows.map((row) => row.id).filter((id) => id !== selfUserId);
  }

  // ── Intern ─────────────────────────────────────────────────────────────

  async #insertConversation(input: {
    kind: 'dm' | 'group';
    title: string | null;
    e2eeMode: 'ratchet' | 'sender_key';
    dmKey: string | null;
    createdBy: string;
    memberIds: string[];
    ownerId: string;
  }): Promise<ConversationSummary> {
    const conversationId = await this.deps.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(conversations)
        .values({
          kind: input.kind,
          title: input.title,
          e2eeMode: input.e2eeMode,
          dmKey: input.dmKey,
          createdBy: input.createdBy,
        })
        .returning({ id: conversations.id });
      if (!created) throw ApiError.internal('Konversation konnte nicht erstellt werden.');

      await tx.insert(conversationMembers).values(
        input.memberIds.map((userId) => ({
          conversationId: created.id,
          userId,
          role: userId === input.ownerId ? 'owner' : 'member',
        })),
      );
      return created.id;
    });

    await this.deps.audit.record({
      action: 'conversation.created',
      actorUserId: input.createdBy,
      target: conversationId,
      meta: { kind: input.kind, memberCount: input.memberIds.length },
    });
    return this.#summary(conversationId, input.createdBy);
  }

  async #summary(conversationId: string, viewerUserId: string): Promise<ConversationSummary> {
    const [conversation] = await this.deps.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .limit(1);
    if (!conversation) throw ApiError.notFound('Konversation nicht gefunden.');

    const memberRows = await this.deps.db
      .select({
        userId: conversationMembers.userId,
        role: conversationMembers.role,
        joinedAt: conversationMembers.joinedAt,
        lastReadSeq: conversationMembers.lastReadSeq,
        archivedAt: conversationMembers.archivedAt,
        handle: users.handle,
        displayName: users.displayName,
      })
      .from(conversationMembers)
      .innerJoin(users, eq(users.id, conversationMembers.userId))
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          isNull(conversationMembers.leftAt),
        ),
      );

    const me = memberRows.find((row) => row.userId === viewerUserId);
    if (!me) throw ApiError.forbidden('Kein Mitglied dieser Konversation.');

    const [lastMessage] = await this.deps.db
      .select({
        seq: messages.seq,
        senderUserId: messages.senderUserId,
        kind: messages.kind,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(and(eq(messages.conversationId, conversationId), isNull(messages.deletedAt)))
      .orderBy(desc(messages.seq))
      .limit(1);

    const [unreadRow] = await this.deps.db
      .select({ value: count() })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conversationId),
          gt(messages.seq, me.lastReadSeq),
          ne(messages.senderUserId, viewerUserId),
          isNull(messages.deletedAt),
        ),
      );

    const [favoriteRow] = await this.deps.db
      .select({ userId: conversationFavorites.userId })
      .from(conversationFavorites)
      .where(
        and(
          eq(conversationFavorites.userId, viewerUserId),
          eq(conversationFavorites.conversationId, conversationId),
        ),
      )
      .limit(1);

    const members: ConversationMember[] = memberRows.map((row) => ({
      userId: row.userId,
      handle: row.handle,
      displayName: row.displayName,
      role: row.role as ConversationMember['role'],
      joinedAt: row.joinedAt.toISOString(),
    }));

    return {
      id: conversation.id,
      kind: conversation.kind as 'dm' | 'group',
      title: conversation.title,
      e2eeMode: conversation.e2eeMode as 'ratchet' | 'sender_key',
      keyEpoch: conversation.keyEpoch,
      createdAt: conversation.createdAt.toISOString(),
      members,
      lastMessage: lastMessage
        ? {
            seq: Number(lastMessage.seq),
            senderUserId: lastMessage.senderUserId,
            kind: lastMessage.kind as MessageKind,
            createdAt: lastMessage.createdAt.toISOString(),
          }
        : null,
      lastReadSeq: Number(me.lastReadSeq),
      unreadCount: Number(unreadRow?.value ?? 0),
      favorite: favoriteRow !== undefined,
      archived: me.archivedAt !== null,
    };
  }
}

/** Eindeutige DM-Kennung: sha256 der sortierten Mitglieds-IDs. */
export function dmKeyFor(a: string, b: string): string {
  const sorted = [a, b].sort().join(':');
  return createHash('sha256').update(sorted).digest('hex');
}
