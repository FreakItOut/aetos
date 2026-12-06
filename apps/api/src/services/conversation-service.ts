import { createHash } from 'node:crypto';
import { and, count, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  CONVERSATION_INVITE_MAX_OPEN,
  CONVERSATION_INVITE_TTL_DAYS,
  isConversationAdminRole,
  type AssignableConversationRole,
  type ConversationDevice,
  type ConversationInvite,
  type ConversationInvitePreview,
  type ConversationMember,
  type ConversationPin,
  type ConversationSummary,
  type CreateConversationRequest,
  type CreatedConversationInvite,
  type MessageKind,
} from '@nexus/protocol';
import type { Db } from '../db/client';
import {
  conversationFavorites,
  conversationInvites,
  conversationMembers,
  conversationPins,
  conversations,
  deviceKeys,
  devices,
  messages,
  users,
} from '../db/schema';
import { ApiError } from '../lib/errors';
import {
  canChangeRole,
  canRemoveMember,
  generateInviteCode,
  normalizeInviteCode,
  wouldLeaveGroupWithoutAdmin,
} from '../lib/group-roles';
import type { AuditService } from './audit-service';
import type { LivekitService } from './livekit-service';

const INVITE_TTL_MS = CONVERSATION_INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;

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
    if (!isConversationAdminRole(membership.role)) {
      throw ApiError.forbidden('Nur Admins dürfen Mitglieder hinzufügen.');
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
    if (
      !canRemoveMember({
        actorUserId,
        actorRole: membership.role,
        targetUserId,
      })
    ) {
      throw ApiError.forbidden('Nur Admins dürfen Mitglieder entfernen.');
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
    const targetRole = target.role as ConversationMember['role'];
    if (
      wouldLeaveGroupWithoutAdmin({
        targetRole,
        nextRole: 'removed',
        otherAdminCount: await this.#otherAdminCount(conversationId, targetUserId),
      })
    ) {
      throw ApiError.conflict(
        actorUserId === targetUserId
          ? 'Du bist der letzte Admin. Befördere zuerst ein anderes Mitglied, bevor du die Gruppe verlässt.'
          : 'Der letzte Admin kann nicht entfernt werden. Befördere zuerst ein anderes Mitglied.',
      );
    }

    // Wer sich selbst entfernt, ist nach der Änderung kein Mitglied mehr und
    // bekäme keine Zusammenfassung mehr: dann den Stand von VOR der Änderung
    // liefern (ohne den Verlassenden). Beim Entfernen anderer ist der
    // Nachher-Stand die richtige Antwort (neue Epoche, neue Mitgliederzahl).
    const selfLeave = actorUserId === targetUserId;
    const summaryBefore = selfLeave
      ? await this.#summary(conversationId, actorUserId, { excludeMemberUserId: targetUserId })
      : null;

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
    return summaryBefore ?? (await this.#summary(conversationId, actorUserId));
  }

  /**
   * Befördert/herabgestuft ein Mitglied. Nur Admins dürfen das; der letzte
   * Admin kann nicht herabgestuft werden (sonst bliebe die Gruppe führungslos).
   */
  async setMemberRole(
    actorUserId: string,
    conversationId: string,
    targetUserId: string,
    role: AssignableConversationRole,
  ): Promise<ConversationSummary> {
    const membership = await this.requireMembership(actorUserId, conversationId);
    if (membership.kind !== 'group') {
      throw ApiError.validation('Rollen gibt es nur in Gruppen.');
    }
    if (!canChangeRole({ actorRole: membership.role, nextRole: role })) {
      throw ApiError.forbidden('Nur Admins dürfen Rollen ändern.');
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

    const previousRole = target.role as ConversationMember['role'];
    if (previousRole === role) {
      return this.#summary(conversationId, actorUserId);
    }
    if (
      wouldLeaveGroupWithoutAdmin({
        targetRole: previousRole,
        nextRole: role,
        otherAdminCount: await this.#otherAdminCount(conversationId, targetUserId),
      })
    ) {
      throw ApiError.conflict(
        'Der letzte Admin kann nicht herabgestuft werden. Befördere zuerst ein anderes Mitglied.',
      );
    }

    await this.deps.db
      .update(conversationMembers)
      .set({ role })
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, targetUserId),
        ),
      );

    await this.deps.audit.record({
      action: 'conversation.member_role_changed',
      actorUserId,
      target: conversationId,
      meta: { targetUserId, from: previousRole, to: role },
    });
    return this.#summary(conversationId, actorUserId);
  }

  // ── Einladungslinks ────────────────────────────────────────────────────

  /**
   * Erzeugt einen Einladungscode (TTL 7 Tage). Es existieren höchstens
   * `CONVERSATION_INVITE_MAX_OPEN` offene Links pro Gruppe; der älteste
   * offene wird bei Überschreitung widerrufen (klar dokumentiert, kein
   * stilles Löschen von Historie — der Code bleibt als Zeile mit
   * `revokedAt` erhalten).
   */
  async createInvite(
    actorUserId: string,
    conversationId: string,
    options: { now?: Date } = {},
  ): Promise<CreatedConversationInvite> {
    const now = options.now ?? new Date();
    const membership = await this.requireMembership(actorUserId, conversationId);
    if (membership.kind !== 'group') {
      throw ApiError.validation('Einladungslinks gibt es nur für Gruppen.');
    }
    if (!isConversationAdminRole(membership.role)) {
      throw ApiError.forbidden('Nur Admins dürfen Einladungslinks erstellen.');
    }

    const open = await this.deps.db
      .select({ id: conversationInvites.id })
      .from(conversationInvites)
      .where(
        and(
          eq(conversationInvites.conversationId, conversationId),
          isNull(conversationInvites.revokedAt),
          gt(conversationInvites.expiresAt, now),
        ),
      )
      .orderBy(conversationInvites.createdAt);

    // Zu viele offene Links: die ältesten widerrufen (idempotent, auditierbar).
    const excess = open.length - (CONVERSATION_INVITE_MAX_OPEN - 1);
    if (excess > 0) {
      const toRevoke = open.slice(0, excess).map((row) => row.id);
      await this.deps.db
        .update(conversationInvites)
        .set({ revokedAt: now })
        .where(inArray(conversationInvites.id, toRevoke));
    }

    const code = generateInviteCode();
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
    const [row] = await this.deps.db
      .insert(conversationInvites)
      .values({
        conversationId,
        createdByUserId: actorUserId,
        codeHash: hashInviteCode(code),
        codeHint: code.slice(0, 3),
        expiresAt,
        createdAt: now,
      })
      .returning();
    if (!row) throw ApiError.internal('Einladung konnte nicht erstellt werden.');

    await this.deps.audit.record({
      action: 'conversation.invite_created',
      actorUserId,
      target: conversationId,
      meta: { inviteId: row.id, expiresAt: expiresAt.toISOString() },
    });

    return toCreatedInviteDto(row, code);
  }

  /** Offene (nicht abgelaufene, nicht widerrufene) Einladungen — Admin only. */
  async listInvites(
    actorUserId: string,
    conversationId: string,
    options: { now?: Date } = {},
  ): Promise<ConversationInvite[]> {
    const now = options.now ?? new Date();
    const membership = await this.requireMembership(actorUserId, conversationId);
    if (!isConversationAdminRole(membership.role)) {
      throw ApiError.forbidden('Nur Admins sehen Einladungslinks.');
    }
    const rows = await this.deps.db
      .select()
      .from(conversationInvites)
      .where(
        and(
          eq(conversationInvites.conversationId, conversationId),
          isNull(conversationInvites.revokedAt),
          gt(conversationInvites.expiresAt, now),
        ),
      )
      .orderBy(desc(conversationInvites.createdAt));
    // Der Klartext-Code existiert nur im Erstellungs-Response; Listen zeigen
    // den Code bewusst nicht erneut (nur Ablauf/Hinweis).
    return rows.map((row) => toInviteDto(row));
  }

  async revokeInvite(
    actorUserId: string,
    conversationId: string,
    code: string,
  ): Promise<void> {
    const membership = await this.requireMembership(actorUserId, conversationId);
    if (!isConversationAdminRole(membership.role)) {
      throw ApiError.forbidden('Nur Admins dürfen Einladungslinks widerrufen.');
    }
    const revoked = await this.deps.db
      .update(conversationInvites)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(conversationInvites.conversationId, conversationId),
          eq(conversationInvites.codeHash, hashInviteCode(code)),
          isNull(conversationInvites.revokedAt),
        ),
      )
      .returning({ id: conversationInvites.id });
    if (revoked.length === 0) throw ApiError.notFound('Einladung nicht gefunden.');
    await this.deps.audit.record({
      action: 'conversation.invite_revoked',
      actorUserId,
      target: conversationId,
      meta: { inviteId: revoked[0]?.id ?? null },
    });
  }

  /** Vorschau für den Beitritts-Dialog (authentifiziert, aber noch kein Mitglied nötig). */
  async previewInvite(
    userId: string,
    code: string,
    options: { now?: Date } = {},
  ): Promise<ConversationInvitePreview> {
    const now = options.now ?? new Date();
    const invite = await this.#requireValidInvite(code, now);
    const [conversation] = await this.deps.db
      .select({
        id: conversations.id,
        kind: conversations.kind,
        title: conversations.title,
      })
      .from(conversations)
      .where(eq(conversations.id, invite.conversationId))
      .limit(1);
    if (!conversation) throw ApiError.notFound('Einladung nicht gefunden.');

    const [memberCountRow] = await this.deps.db
      .select({ value: count() })
      .from(conversationMembers)
      .where(
        and(
          eq(conversationMembers.conversationId, invite.conversationId),
          isNull(conversationMembers.leftAt),
        ),
      );
    const [mine] = await this.deps.db
      .select({ leftAt: conversationMembers.leftAt })
      .from(conversationMembers)
      .where(
        and(
          eq(conversationMembers.conversationId, invite.conversationId),
          eq(conversationMembers.userId, userId),
        ),
      )
      .limit(1);

    return {
      conversationId: conversation.id,
      kind: conversation.kind as 'dm' | 'group',
      title: conversation.title,
      memberCount: Number(memberCountRow?.value ?? 0),
      expiresAt: invite.expiresAt.toISOString(),
      alreadyMember: mine !== undefined && mine.leftAt === null,
    };
  }

  /**
   * Löst einen Einladungscode ein. Mehrfachnutzung bis Ablauf ist erlaubt
   * (bewusste Entscheidung: der Link ist eine Beitrittsberechtigung, kein
   * Einmal-Token). Der Zähler wird erhöht, damit Admins Missbrauch sehen.
   */
  async acceptInvite(
    userId: string,
    code: string,
    options: { now?: Date } = {},
  ): Promise<{ conversation: ConversationSummary; joined: boolean }> {
    const now = options.now ?? new Date();
    const invite = await this.#requireValidInvite(code, now);

    const [conversation] = await this.deps.db
      .select({ kind: conversations.kind })
      .from(conversations)
      .where(eq(conversations.id, invite.conversationId))
      .limit(1);
    if (!conversation) throw ApiError.notFound('Einladung nicht gefunden.');
    if (conversation.kind !== 'group') {
      throw ApiError.validation('Einladungslinks gibt es nur für Gruppen.');
    }

    const [existing] = await this.deps.db
      .select({ leftAt: conversationMembers.leftAt })
      .from(conversationMembers)
      .where(
        and(
          eq(conversationMembers.conversationId, invite.conversationId),
          eq(conversationMembers.userId, userId),
        ),
      )
      .limit(1);
    if (existing !== undefined && existing.leftAt === null) {
      return { conversation: await this.#summary(invite.conversationId, userId), joined: false };
    }

    const [lastMessage] = await this.deps.db
      .select({ seq: messages.seq })
      .from(messages)
      .where(eq(messages.conversationId, invite.conversationId))
      .orderBy(desc(messages.seq))
      .limit(1);

    await this.deps.db.transaction(async (tx) => {
      if (existing) {
        await tx
          .update(conversationMembers)
          .set({
            leftAt: null,
            joinedAt: now,
            archivedAt: null,
            lastReadSeq: Number(lastMessage?.seq ?? 0),
            // Wiederbeitritt startet immer als Mitglied, nie als Admin.
            role: 'member',
          })
          .where(
            and(
              eq(conversationMembers.conversationId, invite.conversationId),
              eq(conversationMembers.userId, userId),
            ),
          );
      } else {
        await tx.insert(conversationMembers).values({
          conversationId: invite.conversationId,
          userId,
          role: 'member',
          lastReadSeq: Number(lastMessage?.seq ?? 0),
        });
      }
      await tx
        .update(conversations)
        .set({ keyEpoch: sql`${conversations.keyEpoch} + 1` })
        .where(eq(conversations.id, invite.conversationId));
      await tx
        .update(conversationInvites)
        .set({ usedCount: sql`${conversationInvites.usedCount} + 1` })
        .where(eq(conversationInvites.id, invite.id));
    });

    await this.deps.audit.record({
      action: 'conversation.invite_accepted',
      actorUserId: userId,
      target: invite.conversationId,
      meta: { inviteId: invite.id },
    });
    return {
      conversation: await this.#summary(invite.conversationId, userId),
      joined: true,
    };
  }

  async #requireValidInvite(
    code: string,
    now: Date,
  ): Promise<{ id: string; conversationId: string; expiresAt: Date; maxUses: number | null; usedCount: number }> {
    const [invite] = await this.deps.db
      .select({
        id: conversationInvites.id,
        conversationId: conversationInvites.conversationId,
        expiresAt: conversationInvites.expiresAt,
        maxUses: conversationInvites.maxUses,
        usedCount: conversationInvites.usedCount,
        revokedAt: conversationInvites.revokedAt,
      })
      .from(conversationInvites)
      .where(eq(conversationInvites.codeHash, hashInviteCode(code)))
      .limit(1);
    if (!invite || invite.revokedAt !== null) {
      throw ApiError.notFound('Einladung ist ungültig oder abgelaufen.');
    }
    if (invite.expiresAt.getTime() <= now.getTime()) {
      throw ApiError.notFound('Einladung ist abgelaufen.');
    }
    if (invite.maxUses !== null && invite.usedCount >= invite.maxUses) {
      throw ApiError.conflict('Diese Einladung wurde bereits vollständig verbraucht.');
    }
    return {
      id: invite.id,
      conversationId: invite.conversationId,
      expiresAt: invite.expiresAt,
      maxUses: invite.maxUses,
      usedCount: invite.usedCount,
    };
  }

  /**
   * Zählt aktive Admins der Gruppe **ohne** `excludingUserId`. Grundlage der
   * „letzter Admin"-Regel; `owner` (Alt-Wert) zählt mit.
   */
  async #otherAdminCount(conversationId: string, excludingUserId: string): Promise<number> {
    const [row] = await this.deps.db
      .select({ value: count() })
      .from(conversationMembers)
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          isNull(conversationMembers.leftAt),
          ne(conversationMembers.userId, excludingUserId),
          inArray(conversationMembers.role, ['admin', 'owner']),
        ),
      );
    return Number(row?.value ?? 0);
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
          role: userId === input.ownerId ? 'admin' : 'member',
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

  async #summary(
    conversationId: string,
    viewerUserId: string,
    options: { excludeMemberUserId?: string | null } = {},
  ): Promise<ConversationSummary> {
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

    const members: ConversationMember[] = memberRows
      // Ein gerade Entfernter ist in der DB bereits `leftAt IS NOT NULL`; bei
      // der Antwort für den Verlassenden filtern wir ihn zusätzlich aus der
      // Mitgliederliste, damit der letzte Stand konsistent ist.
      .filter(
        (row) =>
          options.excludeMemberUserId === undefined ||
          options.excludeMemberUserId === null ||
          row.userId !== options.excludeMemberUserId,
      )
      .map((row) => ({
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

/** SHA-256 (hex) des normalisierten Codes — nur dieser Wert wird gespeichert. */
export function hashInviteCode(code: string): string {
  return createHash('sha256').update(normalizeInviteCode(code)).digest('hex');
}

function toInviteDto(
  row: {
    expiresAt: Date;
    createdAt: Date;
    usedCount: number;
  },
): ConversationInvite {
  return {
    code: null,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    usedCount: row.usedCount,
  };
}

function toCreatedInviteDto(
  row: {
    expiresAt: Date;
    createdAt: Date;
    usedCount: number;
  },
  plainCode: string,
): CreatedConversationInvite {
  return {
    code: plainCode,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    usedCount: row.usedCount,
  };
}
