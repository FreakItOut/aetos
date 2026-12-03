import type { PresenceStatus } from '@nexus/protocol';
import { RedisKeys } from '../lib/channels';
import type { RedisClient } from '../redis';

export interface PresenceData {
  status: PresenceStatus;
  lastSeenAt: string | null;
}

/** Präsenz liegt ausschließlich in Redis (ephemer); TTL = Heartbeat-Fenster. */
const ACTIVE_TTL_SECONDS = 90;
const OFFLINE_TTL_SECONDS = 3600;

const OFFLINE: PresenceData = { status: 'offline', lastSeenAt: null };

export class PresenceService {
  constructor(private readonly redis: RedisClient) {}

  static key(userId: string): string {
    return RedisKeys.presence(userId);
  }

  async set(
    userId: string,
    status: Exclude<PresenceStatus, 'offline'>,
    now = new Date(),
  ): Promise<PresenceData> {
    const data: PresenceData = { status, lastSeenAt: now.toISOString() };
    await this.redis
      .multi()
      .hset(PresenceService.key(userId), { status: data.status, lastSeenAt: data.lastSeenAt! })
      .expire(PresenceService.key(userId), ACTIVE_TTL_SECONDS)
      .exec();
    return data;
  }

  async markOffline(userId: string, now = new Date()): Promise<PresenceData> {
    const data: PresenceData = { status: 'offline', lastSeenAt: now.toISOString() };
    await this.redis
      .multi()
      .hset(PresenceService.key(userId), { status: data.status, lastSeenAt: data.lastSeenAt! })
      .expire(PresenceService.key(userId), OFFLINE_TTL_SECONDS)
      .exec();
    return data;
  }

  /** TTL erneuern (regelmäßiger Heartbeat aktiver Verbindungen). */
  async touch(userId: string): Promise<void> {
    await this.redis.expire(PresenceService.key(userId), ACTIVE_TTL_SECONDS);
  }

  async get(userId: string): Promise<PresenceData> {
    const raw = await this.redis.hgetall(PresenceService.key(userId));
    return parsePresence(raw);
  }

  async getMany(userIds: string[]): Promise<Map<string, PresenceData>> {
    const result = new Map<string, PresenceData>();
    if (userIds.length === 0) return result;
    const pipeline = this.redis.pipeline();
    for (const userId of userIds) {
      pipeline.hgetall(PresenceService.key(userId));
    }
    const responses = await pipeline.exec();
    userIds.forEach((userId, index) => {
      const entry = responses?.[index];
      const raw = entry && entry[0] === null ? (entry[1] as Record<string, string>) : {};
      result.set(userId, parsePresence(raw ?? {}));
    });
    return result;
  }

  async clear(userId: string): Promise<void> {
    await this.redis.del(PresenceService.key(userId));
  }
}

function parsePresence(raw: Record<string, string>): PresenceData {
  const status = raw['status'];
  if (status !== 'online' && status !== 'idle' && status !== 'dnd' && status !== 'offline') {
    return OFFLINE;
  }
  const lastSeenAt = raw['lastSeenAt'];
  return { status, lastSeenAt: typeof lastSeenAt === 'string' ? lastSeenAt : null };
}
