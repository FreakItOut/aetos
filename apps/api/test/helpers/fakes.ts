import type { Pool } from 'pg';
import type { Db } from '../../src/db/client';
import type { RedisClient } from '../../src/redis';

/**
 * Minimale In-Memory-Fakes für Unit-Tests: keine echte Postgres-/
 * Redis-Verbindung nötig, aber die im Startpfad und in der
 * Validierungsschicht genutzten Methoden sind vorhanden.
 */

type FakeRedis = RedisClient & { __store: Map<string, string> };

export function createFakeRedis(): FakeRedis {
  const store = new Map<string, string>();

  const pipeline = () => {
    const ops: Array<() => void> = [];
    const builder = {
      set(key: string, value: string) {
        ops.push(() => store.set(key, value));
        return builder;
      },
      del(key: string) {
        ops.push(() => store.delete(key));
        return builder;
      },
      hset(key: string, values: Record<string, string>) {
        ops.push(() => {
          for (const [field, value] of Object.entries(values)) {
            store.set(`${key}#${field}`, value);
          }
        });
        return builder;
      },
      expire(key: string) {
        ops.push(() => store.delete(`__expire:${key}`));
        return builder;
      },
      async exec() {
        for (const op of ops) op();
        return [];
      },
    };
    return builder;
  };

  const fake = {
    __store: store,
    on: () => fake,
    duplicate: () => fake,
    subscribe: async () => 1,
    unsubscribe: async () => 1,
    removeAllListeners: () => fake,
    quit: async () => 'OK',
    disconnect: () => undefined,
    ping: async () => 'PONG',
    publish: async () => 0,
    async set(key: string, value: string) {
      store.set(key, value);
      return 'OK';
    },
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async getdel(key: string) {
      const value = store.get(key) ?? null;
      store.delete(key);
      return value;
    },
    async del(key: string) {
      return store.delete(key) ? 1 : 0;
    },
    async exists(key: string) {
      return store.has(key) ? 1 : 0;
    },
    async expire() {
      return 1;
    },
    async hset(key: string, values: Record<string, string>) {
      for (const [field, value] of Object.entries(values)) store.set(`${key}#${field}`, value);
      return 1;
    },
    async hgetall(key: string) {
      const result: Record<string, string> = {};
      for (const [entryKey, value] of store.entries()) {
        if (entryKey.startsWith(`${key}#`)) result[entryKey.slice(key.length + 1)] = value;
      }
      return result;
    },
    pipeline,
    multi: pipeline,
  };

  return fake as unknown as FakeRedis;
}

export function createFakeDb(): Db {
  return {} as unknown as Db;
}

export function createFakePool(query?: () => Promise<unknown>): Pool {
  return {
    query: query ?? (async () => ({ rows: [{ ok: 1 }] })),
    end: async () => undefined,
  } as unknown as Pool;
}
