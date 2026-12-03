import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { loadConfig } from '../config';
import { createDatabase } from './client';

/**
 * Migrationsordner je nach Laufzeit:
 *  - tsx (src/db/migrate.ts)  → apps/api/drizzle
 *  - Bundle (dist/migrate.js) → apps/api/drizzle (eine Ebene höher)
 *  - Container/Override       → MIGRATIONS_DIR=/app/drizzle
 */
function resolveMigrationsFolder(): string {
  const candidates = [
    process.env['MIGRATIONS_DIR'],
    fileURLToPath(new URL('../drizzle', import.meta.url)),
    fileURLToPath(new URL('../../drizzle', import.meta.url)),
  ].filter((candidate): candidate is string => Boolean(candidate && candidate.length > 0));
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!;
}

/**
 * Wendet alle generierten Migrationen aus ./drizzle an.
 * Aufruf: pnpm --filter @nexus/api db:migrate (Dev) / node dist/migrate.js (Container)
 */
async function main(): Promise<void> {
  const config = await loadConfig();
  const { db, pool } = createDatabase(config.databaseUrl, { max: 1 });
  const migrationsFolder = resolveMigrationsFolder();
  console.log(`[db:migrate] wende Migrationen aus ${migrationsFolder} an …`);
  await migrate(db, { migrationsFolder });
  console.log('[db:migrate] fertig.');
  await pool.end();
}

main().catch((error: unknown) => {
  console.error('[db:migrate] fehlgeschlagen:', error);
  process.exitCode = 1;
});
