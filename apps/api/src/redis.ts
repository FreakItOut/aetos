import { Redis } from 'ioredis';

export type RedisClient = Redis;

export interface RedisHandles {
  /** Normale Kommandos (Strings, Hashes, Pipeline, Publish). */
  client: RedisClient;
  /** Exklusiv für SUBSCRIBE (eine Verbindung kann nicht subscriben und normal arbeiten). */
  subscriber: RedisClient;
  close(): Promise<void>;
}

/**
 * Zwei Verbindungen pro Prozess:
 *  - `client`      für Kommandos und Publishing
 *  - `subscriber`  exklusiv für Pub/Sub-Kanäle
 *
 * Reconnect läuft unbegrenzt mit Backoff (200 ms → 2 s). Einzelne Kommandos
 * dürfen höchstens einmal neu versuchen, damit Requests bei einem
 * Redis-Ausfall schnell und kontrolliert fehlschlagen statt zu hängen.
 */
export function createRedis(redisUrl: string): RedisHandles {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: true,
    lazyConnect: false,
    retryStrategy: (times: number) => Math.min(times * 200, 2_000),
  });
  const subscriber = client.duplicate();

  const onError = (label: string) => (error: unknown) => {
    const message =
      error instanceof Error && error.message.length > 0
        ? error.message
        : typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : String(error);
    console.error(`[redis:${label}] ${message}`);
  };
  client.on('error', onError('client'));
  subscriber.on('error', onError('subscriber'));

  return {
    client,
    subscriber,
    async close() {
      await Promise.allSettled([client.quit(), subscriber.quit()]);
    },
  };
}

/** Prüft die Erreichbarkeit mit klarer Fehlermeldung (für den Start-Gate). */
export async function pingRedis(client: RedisClient, timeoutMs = 5_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      client.ping(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Zeitüberschreitung nach ${timeoutMs} ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
