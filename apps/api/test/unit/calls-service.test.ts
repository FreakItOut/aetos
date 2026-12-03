import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { wsServerMessageSchema } from '@nexus/protocol';
import {
  CALL_RING_TIMEOUT_MS,
  CallsService,
  type CallRecord,
  type CallsRepository,
  type CallStatePatch,
} from '../../src/services/calls-service';
import { ApiError } from '../../src/lib/errors';
import type { NotifyCallInput } from '../../src/services/push-service';
import type { GatewayEvent } from '../../src/ws/pubsub';

/** In-Memory-Repository: prüft die Zustandsmaschine ohne Postgres. */
class MemoryCallsRepository implements CallsRepository {
  readonly records = new Map<string, CallRecord>();
  readonly members = new Map<string, string[]>();
  readonly memberships = new Map<string, Set<string>>();
  readonly titles = new Map<string, string | null>();

  addMembership(userId: string, conversationId: string): void {
    const set = this.memberships.get(userId) ?? new Set<string>();
    set.add(conversationId);
    this.memberships.set(userId, set);
  }

  async hasOpenCall(conversationId: string): Promise<boolean> {
    return [...this.records.values()].some(
      (call) =>
        call.conversationId === conversationId &&
        (call.state === 'ringing' || call.state === 'active'),
    );
  }

  async insert(input: {
    conversationId: string;
    initiatorUserId: string;
    initiatorDeviceId: string | null;
    state: CallRecord['state'];
    startedAt: Date;
  }): Promise<CallRecord> {
    const record: CallRecord = {
      id: randomUUID(),
      conversationId: input.conversationId,
      initiatorUserId: input.initiatorUserId,
      initiatorDeviceId: input.initiatorDeviceId,
      state: input.state,
      startedAt: input.startedAt,
      answeredAt: null,
      endedAt: null,
      endedByUserId: null,
      endReason: null,
      initiatorName: input.initiatorUserId,
      conversationTitle: this.titles.get(input.conversationId) ?? null,
    };
    this.records.set(record.id, record);
    return record;
  }

  async findById(callId: string): Promise<CallRecord | null> {
    return this.records.get(callId) ?? null;
  }

  async transition(
    callId: string,
    fromStates: CallRecord['state'][],
    patch: CallStatePatch,
  ): Promise<CallRecord | null> {
    const current = this.records.get(callId);
    if (!current || !fromStates.includes(current.state)) return null;
    const updated: CallRecord = {
      ...current,
      state: patch.state,
      ...(patch.answeredAt !== undefined ? { answeredAt: patch.answeredAt } : {}),
      ...(patch.endedAt !== undefined ? { endedAt: patch.endedAt } : {}),
      ...(patch.endedByUserId !== undefined ? { endedByUserId: patch.endedByUserId } : {}),
      ...(patch.endReason !== undefined ? { endReason: patch.endReason } : {}),
    };
    this.records.set(callId, updated);
    return updated;
  }

  async listForUser(userId: string, limit: number, before: Date | null): Promise<CallRecord[]> {
    const conversationIds = this.memberships.get(userId) ?? new Set<string>();
    return [...this.records.values()]
      .filter((call) => conversationIds.has(call.conversationId))
      .filter((call) => !before || call.startedAt < before)
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(0, limit);
  }

  async markTimedOut(cutoff: Date, endedAt: Date): Promise<CallRecord[]> {
    const expired: CallRecord[] = [];
    for (const [id, call] of this.records) {
      if (call.state !== 'ringing' || call.startedAt >= cutoff) continue;
      const updated: CallRecord = {
        ...call,
        state: 'missed',
        endedAt,
        endReason: 'timeout',
      };
      this.records.set(id, updated);
      expired.push(updated);
    }
    return expired;
  }

  async activeMemberIds(conversationId: string): Promise<string[]> {
    return this.members.get(conversationId) ?? [];
  }
}

interface Fixture {
  service: CallsService;
  repo: MemoryCallsRepository;
  events: GatewayEvent[];
  pushes: NotifyCallInput[];
  audits: string[];
  setNow(value: Date): void;
  addNow(ms: number): void;
}

function createFixture(): Fixture {
  const repo = new MemoryCallsRepository();
  let now = new Date('2026-01-01T00:00:00.000Z');
  const events: GatewayEvent[] = [];
  const pushes: NotifyCallInput[] = [];
  const audits: string[] = [];

  const service = new CallsService({
    repo,
    requireMembership: async (userId, conversationId) => {
      if (!(repo.memberships.get(userId)?.has(conversationId) ?? false)) {
        throw ApiError.forbidden('Kein Mitglied dieser Konversation.');
      }
    },
    eventBus: {
      publishGatewayEvent: async (event) => {
        events.push(event);
      },
    },
    push: {
      notifyCall: async (input) => {
        pushes.push(input);
      },
    },
    audit: {
      record: async (entry) => {
        audits.push(entry.action);
      },
    },
    now: () => now,
  });

  return {
    service,
    repo,
    events,
    pushes,
    audits,
    setNow: (value) => {
      now = value;
    },
    addNow: (ms) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

function setupConversation(fixture: Fixture): {
  alice: string;
  bob: string;
  conversationId: string;
  deviceId: string;
} {
  const alice = randomUUID();
  const bob = randomUUID();
  const conversationId = randomUUID();
  const deviceId = randomUUID();
  fixture.repo.members.set(conversationId, [alice, bob]);
  fixture.repo.titles.set(conversationId, 'Team-Chat');
  fixture.repo.addMembership(alice, conversationId);
  fixture.repo.addMembership(bob, conversationId);
  return { alice, bob, conversationId, deviceId };
}

describe('CallsService', () => {
  it('lädt ein Mitglied ein und publiziert call.invite ohne Initiator-Gerät', async () => {
    const f = createFixture();
    const { alice, bob, conversationId, deviceId } = setupConversation(f);

    const call = await f.service.invite(
      { userId: alice, deviceId, ip: '127.0.0.1' },
      conversationId,
    );

    expect(call).toMatchObject({
      conversationId,
      state: 'ringing',
      initiatorUserId: alice,
      answeredAt: null,
      endedAt: null,
    });
    expect(f.events).toHaveLength(1);
    const event = f.events[0] as Extract<GatewayEvent, { type: 'call' }>;
    expect(event).toMatchObject({
      type: 'call',
      variant: 'invite',
      excludeDeviceId: deviceId,
      userIds: [alice, bob],
    });
    expect(wsServerMessageSchema.safeParse({ type: 'call.invite', call: event.call }).success).toBe(
      true,
    );
    // Push nur an andere Mitglieder, nie an den Initiator selbst.
    expect(f.pushes).toHaveLength(1);
    expect(f.pushes[0]).toMatchObject({
      callId: call.id,
      conversationTitle: 'Team-Chat',
      recipientUserIds: [bob],
      excludeDeviceId: deviceId,
    });
    expect(f.audits).toContain('call.invited');
  });

  it('verhindert Doppel-Invites in derselben Konversation (409)', async () => {
    const f = createFixture();
    const { alice, conversationId, deviceId } = setupConversation(f);

    await f.service.invite({ userId: alice, deviceId }, conversationId);
    await expect(
      f.service.invite({ userId: alice, deviceId }, conversationId),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(f.events).toHaveLength(1);
  });

  it('weist Nicht-Mitglieder beim Invite mit 403 ab', async () => {
    const f = createFixture();
    const { conversationId, deviceId } = setupConversation(f);
    const stranger = randomUUID();

    await expect(
      f.service.invite({ userId: stranger, deviceId }, conversationId),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(f.events).toHaveLength(0);
  });

  it('nimmt einen klingelnden Anruf an (active + answeredAt)', async () => {
    const f = createFixture();
    const { alice, bob, conversationId, deviceId } = setupConversation(f);
    const invited = await f.service.invite({ userId: alice, deviceId }, conversationId);
    f.addNow(1_000);

    const answered = await f.service.answer(bob, invited.id);

    expect(answered.state).toBe('active');
    expect(answered.answeredAt).not.toBeNull();
    const update = f.events[1] as Extract<GatewayEvent, { type: 'call' }>;
    // Kein Geräteausschluss: Das Initiator-Gerät muss active sehen.
    expect(update).toMatchObject({
      type: 'call',
      variant: 'updated',
      excludeDeviceId: null,
      call: { id: invited.id, state: 'active' },
    });
    expect(f.audits).toContain('call.answered');
  });

  it('lehnt nur klingelnde Anrufe ab und sendet call.ended', async () => {
    const f = createFixture();
    const { alice, bob, conversationId, deviceId } = setupConversation(f);
    const invited = await f.service.invite({ userId: alice, deviceId }, conversationId);

    const declined = await f.service.decline(bob, invited.id);
    expect(declined.state).toBe('declined');
    expect(declined.endReason).toBe('declined');
    expect(f.events.map((event) => event.type)).toEqual(['call', 'call', 'call-ended']);
    expect(f.events[1]).toMatchObject({
      type: 'call',
      variant: 'updated',
      excludeDeviceId: null,
      call: { id: invited.id, state: 'declined' },
    });
    expect(f.events[2]).toMatchObject({
      type: 'call-ended',
      callId: invited.id,
      reason: 'declined',
      excludeDeviceId: null,
    });

    await expect(f.service.decline(bob, invited.id)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('beendet einen aktiven Anruf mit Grund und verhindert doppeltes End', async () => {
    const f = createFixture();
    const { alice, bob, conversationId, deviceId } = setupConversation(f);
    const invited = await f.service.invite({ userId: alice, deviceId }, conversationId);
    await f.service.answer(bob, invited.id);

    const ended = await f.service.end(alice, invited.id, 'hangup');
    expect(ended.state).toBe('ended');
    expect(ended.endReason).toBe('hangup');
    expect(f.repo.records.get(invited.id)?.endedByUserId).toBe(alice);

    // Initiator-Gerät erhält updated(ended) und call.ended.
    const updates = f.events.filter(
      (event): event is Extract<GatewayEvent, { type: 'call' }> => event.type === 'call',
    );
    expect(updates.at(-1)).toMatchObject({
      variant: 'updated',
      excludeDeviceId: null,
      call: { id: invited.id, state: 'ended' },
    });
    expect(f.events.at(-1)).toMatchObject({
      type: 'call-ended',
      callId: invited.id,
      reason: 'hangup',
      excludeDeviceId: null,
    });

    await expect(f.service.end(alice, invited.id, 'nochmal')).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('liefert 404 für unbekannte Anrufe', async () => {
    const f = createFixture();
    const user = randomUUID();
    await expect(f.service.answer(user, randomUUID())).rejects.toMatchObject({ statusCode: 404 });
  });

  it('markiert ringing nach 60 s als missed — lazy beim Read, ohne doppeltes End', async () => {
    const f = createFixture();
    const { alice, bob, conversationId, deviceId } = setupConversation(f);
    const invited = await f.service.invite({ userId: alice, deviceId }, conversationId);

    f.addNow(CALL_RING_TIMEOUT_MS + 1_000);
    const history = await f.service.history(bob, { limit: 50 });

    expect(history[0]).toMatchObject({ id: invited.id, state: 'missed', endReason: 'timeout' });
    expect(
      f.events.some(
        (event) =>
          event.type === 'call-ended' &&
          event.callId === invited.id &&
          event.reason === 'timeout' &&
          event.excludeDeviceId === null,
      ),
    ).toBe(true);

    expect(await f.service.sweepMissed()).toBe(0);
    await expect(f.service.end(alice, invited.id)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('liefert die Historie neueste zuerst und respektiert before/limit', async () => {
    const f = createFixture();
    const { alice, conversationId, deviceId } = setupConversation(f);

    const first = await f.service.invite({ userId: alice, deviceId }, conversationId);
    await f.service.end(alice, first.id, 'done');
    f.addNow(5_000);
    const second = await f.service.invite({ userId: alice, deviceId }, conversationId);

    const all = await f.service.history(alice, { limit: 50 });
    expect(all.map((call) => call.id)).toEqual([second.id, first.id]);

    const beforeSecond = new Date(Date.parse(second.startedAt)).toISOString();
    const older = await f.service.history(alice, { limit: 1, before: beforeSecond });
    expect(older.map((call) => call.id)).toEqual([first.id]);
  });
});
