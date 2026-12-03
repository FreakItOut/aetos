#!/usr/bin/env node
/**
 * Vollständige Verifikation: lint → typecheck → test → test:integration →
 * build → test:e2e.
 *
 *   corepack pnpm verify:all
 *
 * Für die Integrationstests werden – falls nicht gesetzt – die dokumentierten
 * Default-URLs verwendet. E2E setzt seine eigene, isolierte Instanz auf.
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const env = {
  ...process.env,
  NEXUS_TEST_DATABASE_URL:
    process.env['NEXUS_TEST_DATABASE_URL'] ??
    'postgres://nexus:nexus-dev-password@localhost:5432/nexus_test',
  NEXUS_TEST_REDIS_URL: process.env['NEXUS_TEST_REDIS_URL'] ?? 'redis://localhost:6379',
};

const steps = [
  ['Lint', 'corepack pnpm lint'],
  ['Typecheck', 'corepack pnpm typecheck'],
  ['Unit-Tests', 'corepack pnpm test'],
  ['Integrationstests', 'corepack pnpm test:integration'],
  ['Build', 'corepack pnpm build'],
  ['E2E-Tests', 'corepack pnpm test:e2e'],
];

for (const [label, command] of steps) {
  console.log(`\n════ ${label} ════`);
  console.log(`[verify] ${command}`);
  const result = spawnSync(command, {
    cwd: ROOT,
    env,
    shell: true,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) {
    console.error(`[verify] ${label}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`\n[verify] ${label} fehlgeschlagen (Exit ${result.status ?? 'null'}).`);
    process.exit(result.status ?? 1);
  }
}

console.log('\n[verify] Alle Schritte grün.');
