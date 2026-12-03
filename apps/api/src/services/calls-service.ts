import { and, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import type { CallState, CallSummary } from '@nexus/protocol';
import type { Db } from '../db/client';
import { calls, conversationMembers, conversations, users, type CallRow } from '../db/schema';
import { ApiError, isUniqueViolation } from '../lib/errors';
import type { AuditEntry } from './audit-service';
import type { NotifyCallInput } from './push-service';
import type { GatewayEvent } from '../ws/pubsub';

/** Klingelt ein Anruf länger als das, gilt er als verpasst. */
export const CALL_RING_TIMEOUT_MS = 60_000;
const SWEEP_INTERVAL_MS = 15_000;

export interface CallRecord {
  id: string;
  conversationId: string;
  initiatorUserId: string;
  initiatorDeviceId: string | null;
  state: CallState;
  startedAt: Date;
  answeredAt: Date | null;
  endedAt: Date | null;
  endedByUserId: string | null;
  endReason: string | null;
  initiatorName: string;
  conversationTitle: string | null;
}

export interface CallStatePatch {
  state: CallState;
  answeredAt?: Date;
  endedAt?: Date;
  endedByUserId?: string;
  endReason?: string;
}

/**
 * Datenzugriff der Anruf-Signalisierung. Als Interface, damit Service-Tests
 * ohne echte Postgres-Verbindung laufen können.
 */
export interface CallsRepository {
  hasOpenCall(conversationId: string): Promise<boolean>;
  insert(input: {
    conversationId: string;
    initiatorUserId: string;
    initiatorDeviceId: string | null;
    state: CallState;
    startedAt: Date;
  }): Promise<CallRecord>;
  findById(callId: string): Promise<CallRecord | null>;
  /** Atomarer Zustandswechsel nur aus erlaubten Ausgangszuständen. */
  transition(
    callId: string,
    fromStates: CallState[],
    patch: CallStatePatch,
  ): Promise<CallRecord | null>;
  listForUser(userId: string, limit: number, before: Date | null): Promise<CallRecord[]>;
  /** Setzt abgelaufene `ringing`-Anrufe atomar auf `missed` und liefert sie. */
  markTimedOut(cutoff: Date, endedAt: Date): Promise<CallRecord[]>;
  activeMemberIds(conversationId: string): Promise<string[]>;
}

export interface CallsDeps {
  repo: CallsRepository;
  /** Bestehende Konversationsprüfung (wirft 403 bei fehlender Mitgliedschaft). */
  requireMembership: (userId: string, conversationId: string) => Promise<void>;
  eventBus: { publishGatewayEvent(event: GatewayEvent): Promise<void> };
  push?: { notifyCall(input: NotifyCallInput): Promise<void> };
  audit: { record(entry: AuditEntry): Promise<void> };
  now?: () => Date;
  log?: { warn: (obj: unknown, msg?: string) => void };
}

/**
 * Klingel-Signalisierung für Sprach-/Videoanrufe.
 *
 * Der Service besitzt die Zustandsmaschine (ringing → active/declined/ended,
 * ringing → missed nach 60 s) und verteilt WS-/Push-Ereignisse. Zeitüberschreitungen
 * werden lazy bei jedem Read/Action UND über einen leichten Sweep im selben
 * Prozess erkannt — kein zusätzlicher Cron-Dienst.
 */
export class CallsService {
  #sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: CallsDeps) {}

  async invite(
    actor: { userId: string; deviceId: string | null; ip?: string },
    conversationId: string,
  ): Promise<CallSummary> {
    await this.deps.requireMembership(actor.userId, conversationId);
    await this.sweepMissed();

    if (await this.deps.repo.hasOpenCall(conversationId)) {
      throw ApiError.conflict('In dieser Konversation klingelt oder läuft bereits ein Anruf.');
    }

    const now = this.now();
    const call = await this.deps.repo.insert({
      conversationId,
      initiatorUserId: actor.userId,
      initiatorDeviceId: actor.deviceId,
      state: 'ringing',
      startedAt: now,
    });
    const memberIds = await this.deps.repo.activeMemberIds(conversationId);

    await this.deps.eventBus.publishGatewayEvent({
      type: 'call',
      variant: 'invite',
      call: toCallDto(call),
      userIds: memberIds,
      excludeDeviceId: actor.deviceId,
    });

    // Web-Push läuft bewusst fire-and-forget: Der REST-/WS-Pfad darf nicht auf
    // einen langsamen Push-Dienst warten. Fehler werden nur geloggt.
    const push = this.deps.push;
    if (push) {
      const recipientUserIds = memberIds.filter((userId) => userId !== actor.userId);
      void push
        .notifyCall({
          callId: call.id,
          conversationId: call.conversationId,
          conversationTitle: call.conversationTitle,
          recipientUserIds,
          excludeDeviceId: actor.deviceId,
        })
        .catch(() => {
          this.deps.log?.warn({ callId: call.id }, 'Web-Push für Anruf fehlgeschlagen');
        });
    }

    await this.deps.audit.record({
      action: 'call.invited',
      actorUserId: actor.userId,
      target: call.id,
      ...(actor.ip ? { ip: actor.ip } : {}),
      meta: { conversationId },
    });

    return toCallDto(call);
  }

  async answer(userId: string, callId: string, ip?: string): Promise<CallSummary> {
    await this.sweepMissed();
    const existing = await this.requireCallForMember(userId, callId);

    const call = await this.deps.repo.transition(callId, ['ringing'], {
      state: 'active',
      answeredAt: this.now(),
    });
    if (!call) throw ApiError.conflict('Der Anruf klingelt nicht mehr.');

    await this.publishUpdate(call);
    await this.deps.audit.record({
      action: 'call.answered',
      actorUserId: userId,
      target: callId,
      ...(ip ? { ip } : {}),
      meta: { conversationId: existing.conversationId },
    });
    return toCallDto(call);
  }

  async decline(userId: string, callId: string, ip?: string): Promise<CallSummary> {
    await this.sweepMissed();
    const existing = await this.requireCallForMember(userId, callId);

    const call = await this.deps.repo.transition(callId, ['ringing'], {
      state: 'declined',
      endedAt: this.now(),
      endedByUserId: userId,
      endReason: 'declined',
    });
    if (!call) throw ApiError.conflict('Der Anruf kann nicht mehr abgelehnt werden.');

    await this.publishUpdate(call);
    await this.publishEnded(call, 'declined');
    await this.deps.audit.record({
      action: 'call.declined',
      actorUserId: userId,
      target: callId,
      ...(ip ? { ip } : {}),
      meta: { conversationId: existing.conversationId },
    });
    return toCallDto(call);
  }

  async end(userId: string, callId: string, reason?: string, ip?: string): Promise<CallSummary> {
    await this.sweepMissed();
    const existing = await this.requireCallForMember(userId, callId);

    const endReason = reason && reason.length > 0 ? reason : 'ended';
    const call = await this.deps.repo.transition(callId, ['ringing', 'active'], {
      state: 'ended',
      endedAt: this.now(),
      endedByUserId: userId,
      endReason,
    });
    if (!call) throw ApiError.conflict('Der Anruf ist bereits beendet.');

    await this.publishUpdate(call);
    await this.publishEnded(call, endReason);
    await this.deps.audit.record({
      action: 'call.ended',
      actorUserId: userId,
      target: callId,
      ...(ip ? { ip } : {}),
      meta: { conversationId: existing.conversationId, reason: endReason },
    });
    return toCallDto(call);
  }

  async history(
    userId: string,
    options: { limit: number; before?: string },
  ): Promise<CallSummary[]> {
    await this.sweepMissed();
    const before = options.before ? new Date(options.before) : null;
    const rows = await this.deps.repo.listForUser(userId, options.limit, before);
    return rows.map(toCallDto);
  }

  /** Markiert abgelaufene Klingel-Anrufe; liefert die Anzahl der Treffer. */
  async sweepMissed(): Promise<number> {
    const now = this.now();
    const cutoff = new Date(now.getTime() - CALL_RING_TIMEOUT_MS);
    const expired = await this.deps.repo.markTimedOut(cutoff, now);

    for (const call of expired) {
      await this.publishUpdate(call);
      await this.publishEnded(call, 'timeout');
      await this.deps.audit.record({
        action: 'call.missed',
        actorUserId: null,
        target: call.id,
        meta: { conversationId: call.conversationId, reason: 'timeout' },
      });
    }
    return expired.length;
  }

  startSweeper(intervalMs = SWEEP_INTERVAL_MS): void {
    if (this.#sweepTimer) return;
    this.#sweepTimer = setInterval(() => {
      void this.sweepMissed().catch((error: unknown) => {
        this.deps.log?.warn({ err: error }, 'Anruf-Timeout-Sweep fehlgeschlagen');
      });
    }, intervalMs);
    this.#sweepTimer.unref?.();
  }

  stopSweeper(): void {
    if (this.#sweepTimer) {
      clearInterval(this.#sweepTimer);
      this.#sweepTimer = null;
    }
  }

  // ── Intern ─────────────────────────────────────────────────────────────

  async #publishToConversation(call: CallRecord, variant: 'invite' | 'updated'): Promise<void> {
    const userIds = await this.deps.repo.activeMemberIds(call.conversationId);
    await this.deps.eventBus.publishGatewayEvent({
      type: 'call',
      variant,
      call: toCallDto(call),
      userIds,
      // Nur der Invite schließt das Initiator-Gerät aus (kein Eigen-Klingeln).
      // Updates müssen auch beim Anrufer ankommen, sonst bleibt seine UI im
      // Zustand „Klingelt …“ hängen; andere Geräte des Initiators syncen mit.
      excludeDeviceId: null,
    });
  }

  async publishUpdate(call: CallRecord): Promise<void> {
    await this.#publishToConversation(call, 'updated');
  }

  async publishEnded(call: CallRecord, reason: string): Promise<void> {
    const userIds = await this.deps.repo.activeMemberIds(call.conversationId);
    await this.deps.eventBus.publishGatewayEvent({
      type: 'call-ended',
      callId: call.id,
      reason,
      userIds,
      // Auch das Ende muss beim Initiator-Gerät ankommen (Decline/Missed/End).
      excludeDeviceId: null,
    });
  }

  async requireCallForMember(userId: string, callId: string): Promise<CallRecord> {
    const call = await this.deps.repo.findById(callId);
    if (!call) throw ApiError.notFound('Anruf nicht gefunden.');
    await this.deps.requireMembership(userId, call.conversationId);
    return call;
  }

  now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }
}

export function toCallDto(row: CallRecord): CallSummary {
  return {
    id: row.id,
    conversationId: row.conversationId,
    state: row.state,
    initiatorUserId: row.initiatorUserId,
    initiatorName: row.initiatorName,
    startedAt: row.startedAt.toISOString(),
    answeredAt: row.answeredAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    endReason: row.endReason,
  };
}

// ── Drizzle-Implementierung ───────────────────────────────────────────────

export class DrizzleCallsRepository implements CallsRepository {
  constructor(private readonly db: Db) {}

  async hasOpenCall(conversationId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: calls.id })
      .from(calls)
      .where(
        and(eq(calls.conversationId, conversationId), inArray(calls.state, ['ringing', 'active'])),
      )
      .limit(1);
    return row !== undefined;
  }

  async insert(input: {
    conversationId: string;
    initiatorUserId: string;
    initiatorDeviceId: string | null;
    state: CallState;
    startedAt: Date;
  }): Promise<CallRecord> {
    let created: { id: string } | undefined;
    try {
      [created] = await this.db
        .insert(calls)
        .values({
          conversationId: input.conversationId,
          initiatorUserId: input.initiatorUserId,
          initiatorDeviceId: input.initiatorDeviceId,
          state: input.state,
          startedAt: input.startedAt,
        })
        .returning({ id: calls.id });
    } catch (error) {
      // Partieller Unique-Index: paralleles Invite in derselben Konversation.
      if (isUniqueViolation(error)) {
        throw ApiError.conflict('In dieser Konversation klingelt oder läuft bereits ein Anruf.');
      }
      throw error;
    }
    if (!created) throw ApiError.internal('Anruf konnte nicht erstellt werden.');
    const record = await this.findById(created.id);
    if (!record) throw ApiError.internal('Anruf konnte nicht geladen werden.');
    return record;
  }

  async findById(callId: string): Promise<CallRecord | null> {
    const [row] = await this.db
      .select({
        call: calls,
        initiatorName: users.displayName,
        conversationTitle: conversations.title,
      })
      .from(calls)
      .innerJoin(users, eq(users.id, calls.initiatorUserId))
      .innerJoin(conversations, eq(conversations.id, calls.conversationId))
      .where(eq(calls.id, callId))
      .limit(1);
    return row ? mapRow(row.call, row.initiatorName, row.conversationTitle) : null;
  }

  async transition(
    callId: string,
    fromStates: CallState[],
    patch: CallStatePatch,
  ): Promise<CallRecord | null> {
    const values: Partial<typeof calls.$inferInsert> = { state: patch.state };
    if (patch.answeredAt !== undefined) values.answeredAt = patch.answeredAt;
    if (patch.endedAt !== undefined) values.endedAt = patch.endedAt;
    if (patch.endedByUserId !== undefined) values.endedByUserId = patch.endedByUserId;
    if (patch.endReason !== undefined) values.endReason = patch.endReason;

    const [updated] = await this.db
      .update(calls)
      .set(values)
      .where(and(eq(calls.id, callId), inArray(calls.state, fromStates)))
      .returning({ id: calls.id });
    if (!updated) return null;
    return this.findById(updated.id);
  }

  async listForUser(userId: string, limit: number, before: Date | null): Promise<CallRecord[]> {
    const rows = await this.db
      .select({
        call: calls,
        initiatorName: users.displayName,
        conversationTitle: conversations.title,
      })
      .from(calls)
      .innerJoin(
        conversationMembers,
        and(
          eq(conversationMembers.conversationId, calls.conversationId),
          eq(conversationMembers.userId, userId),
        ),
      )
      .innerJoin(users, eq(users.id, calls.initiatorUserId))
      .innerJoin(conversations, eq(conversations.id, calls.conversationId))
      .where(before ? lt(calls.startedAt, before) : undefined)
      .orderBy(desc(calls.startedAt), desc(calls.id))
      .limit(limit);
    return rows.map((row) => mapRow(row.call, row.initiatorName, row.conversationTitle));
  }

  async markTimedOut(cutoff: Date, endedAt: Date): Promise<CallRecord[]> {
    const updated = await this.db
      .update(calls)
      .set({ state: 'missed', endedAt, endReason: 'timeout' })
      .where(and(eq(calls.state, 'ringing'), lt(calls.startedAt, cutoff)))
      .returning({ id: calls.id });
    const records = await Promise.all(updated.map((row) => this.findById(row.id)));
    return records.filter((record): record is CallRecord => record !== null);
  }

  async activeMemberIds(conversationId: string): Promise<string[]> {
    const rows = await this.db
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
}

function mapRow(row: CallRow, initiatorName: string, conversationTitle: string | null): CallRecord {
  return {
    id: row.id,
    conversationId: row.conversationId,
    initiatorUserId: row.initiatorUserId,
    initiatorDeviceId: row.initiatorDeviceId,
    state: row.state as CallState,
    startedAt: row.startedAt,
    answeredAt: row.answeredAt,
    endedAt: row.endedAt,
    endedByUserId: row.endedByUserId,
    endReason: row.endReason,
    initiatorName,
    conversationTitle,
  };
}
