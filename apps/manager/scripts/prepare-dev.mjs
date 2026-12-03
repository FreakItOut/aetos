#!/usr/bin/env node
/**
 * Tauri `beforeDevCommand`-Vorbereitung:
 *  - baut die Web-UI nur, wenn `apps/web/dist/index.html` fehlt,
 *  - erzeugt danach das Manager-Server-Bundle.
 * Danach startet Tauri den Vite-Dev-Server.
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function run(label, command) {
  console.log(`[manager:dev] ${label}: ${command}`);
  const result = spawnSync(command, {
    cwd: root,
    shell: true,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!existsSync(join(root, 'apps', 'web', 'dist', 'index.html'))) {
  run('Web-UI bauen (dist fehlt)', 'corepack pnpm --filter @nexus/web build');
} else {
  console.log('[manager:dev] Web-UI dist vorhanden — kein Rebuild.');
}
run('Server-Bundle', 'corepack pnpm manager:bundle');
