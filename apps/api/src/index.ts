import { buildApp } from './app';
import { loadConfig } from './config';
import { createDatabase } from './db/client';
import { assertSchemaReady } from './db/schema-check';
import { createRedis, pingRedis } from './redis';

/**
 * Einstiegspunkt des API-Servers (REST + WebSocket-Gateway).
 * Start:  pnpm --filter @nexus/api dev
 *
 * Start-Gate: Redis und Postgres müssen erreichbar sein. Fehlt eine
 * Abhängigkeit, beendet sich der Prozess mit einer verständlichen Meldung
 * (statt mit einem unbehandelten Stacktrace).
 */
const config = await loadConfig();
const database = createDatabase(config.databaseUrl);
const redis = createRedis(config.redisUrl);

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}: Zeitüberschreitung nach ${ms} ms`)), ms);
    }),
  ]);
}

/** Zugangsdaten nicht ins Log schreiben. */
function safeUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return '<unparsbare URL>';
  }
}

async function ensureInfrastructure(): Promise<void> {
  const checks: Array<{ label: string; url: string; run: () => Promise<unknown> }> = [
    { label: 'Redis', url: safeUrl(config.redisUrl), run: () => pingRedis(redis.client) },
    {
      label: 'Postgres',
      url: safeUrl(config.databaseUrl),
      run: () => withTimeout(database.pool.query('select 1'), 5_000, 'Postgres'),
    },
  ];
  for (const check of checks) {
    try {
      await check.run();
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new Error(
        `${check.label} ist unter ${check.url} nicht erreichbar (${detail}).\n` +
          '    Infrastruktur starten:  pnpm infra:up\n' +
          '    Danach Migrationen:      pnpm db:migrate',
      );
    }
  }
}

try {
  await ensureInfrastructure();
  // Fail fast bei unvollständig migrierter DB (statt 500er im Betrieb).
  await assertSchemaReady(database.db);
  console.log('[nexus-api] Schema-Check ok: alle Kerntabellen vorhanden.');
} catch (error) {
  console.error(`\n[nexus-api] Start abgebrochen.\n    ${(error as Error).message}\n`);
  await Promise.allSettled([database.pool.end(), redis.close()]);
  process.exit(1);
}

const { app } = await buildApp({
  config,
  db: database.db,
  pool: database.pool,
  redis: redis.client,
  subscriber: redis.subscriber,
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'fahre herunter …');
  try {
    await app.close();
  } catch (error) {
    app.log.error({ err: error }, 'Fehler beim Schließen des HTTP-Servers');
  }
  await Promise.allSettled([database.pool.end(), redis.close()]);
}

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  console.error('[nexus-api] Unbehandelte Promise-Ablehnung:', reason);
});
process.on('uncaughtException', (error) => {
  console.error('[nexus-api] Unerwarteter Fehler:', error);
  void shutdown('uncaughtException').finally(() => {
    process.exitCode = 1;
  });
});

try {
  await app.listen({ host: config.host, port: config.port });
  app.log.info(
    { env: config.env, port: config.port },
    `Nexus-API bereit — REST unter ${config.publicApiUrl}/api/v1, WS unter ${config.publicApiUrl.replace(/^http/, 'ws')}/ws`,
  );
} catch (error) {
  app.log.error({ err: error }, 'Server konnte nicht starten');
  process.exitCode = 1;
}
