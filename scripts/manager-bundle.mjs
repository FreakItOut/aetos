#!/usr/bin/env node
/**
 * Baut das Nexus-Server-Bundle für das Server Control Center.
 *
 *   corepack pnpm manager:bundle
 *
 * Ziel: apps/manager/server/ — wird als Tauri-Resource gebündelt und beim
 * "prepareServer" nach %ProgramData%\Nexus kopiert. Enthält nur die für den
 * Docker-Build/Compose-Betrieb nötigen Quellen (kein API-dist, node_modules).
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'apps', 'manager', 'server');

function ensureWebDist() {
  const index = join(root, 'apps', 'web', 'dist', 'index.html');
  if (existsSync(index)) return;
  console.log('[manager-bundle] Web-UI fehlt — baue @nexus/web …');
  const result = spawnSync('corepack', ['pnpm', '--filter', '@nexus/web', 'build'], {
    cwd: root,
    stdio: 'inherit',
    shell: true,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Web-Build fehlgeschlagen (Exit ${result.status ?? 'null'}).`);
  }
}

function ensureApiDist() {
  const index = join(root, 'apps', 'api', 'dist', 'index.js');
  const migrate = join(root, 'apps', 'api', 'dist', 'migrate.js');
  if (existsSync(index) && existsSync(migrate)) return;
  console.log('[manager-bundle] API-dist fehlt — baue @nexus/api …');
  const result = spawnSync('corepack', ['pnpm', '--filter', '@nexus/api', 'build'], {
    cwd: root,
    stdio: 'inherit',
    shell: true,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`API-Build fehlgeschlagen (Exit ${result.status ?? 'null'}).`);
  }
}

function buildApiRuntime() {
  const target = join(root, 'apps', 'manager', 'server', 'api-runtime');
  ensureApiDist();
  rmSync(target, { recursive: true, force: true });
  console.log('[manager-bundle] API-Runtime (pnpm deploy --prod) …');
  const result = spawnSync(
    'corepack',
    [
      'pnpm',
      '--filter',
      '@nexus/api',
      'deploy',
      '--prod',
      '--config.node-linker=hoisted',
      `"${target}"`,
    ],
    { cwd: root, stdio: 'inherit', shell: true, windowsHide: true },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`pnpm deploy fehlgeschlagen (Exit ${result.status ?? 'null'}).`);
  }
  // Nur Laufzeitdateien behalten; keine Secrets/Tests/Quellen im Bundle.
  for (const entry of [
    '.env',
    '.env.example',
    '.turbo',
    'src',
    'test',
    'tests',
    'Dockerfile',
    'drizzle.config.ts',
    'tsup.config.ts',
    'tsconfig.json',
    'vitest.config.ts',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
  ]) {
    rmSync(join(target, entry), { recursive: true, force: true });
  }
  const dist = join(target, 'dist');
  if (existsSync(dist)) {
    for (const entry of readdirSync(dist)) {
      if (entry.endsWith('.map')) rmSync(join(dist, entry), { force: true });
    }
  }
  for (const required of ['dist/index.js', 'dist/migrate.js', 'drizzle', 'package.json']) {
    if (!existsSync(join(target, required))) {
      throw new Error(`api-runtime unvollständig: ${required} fehlt.`);
    }
  }
  for (const dependency of ['fastify', 'pg', 'ioredis', 'jose', 'drizzle-orm']) {
    if (!existsSync(join(target, 'node_modules', dependency))) {
      throw new Error(`api-runtime: Laufzeit-Dependency ${dependency} fehlt.`);
    }
  }
  const check = spawnSync(process.execPath, ['--check', join(dist, 'index.js')], {
    stdio: 'inherit',
    windowsHide: true,
  });
  if (check.status !== 0) throw new Error('api-runtime/dist/index.js ist syntaktisch ungültig.');
  const size = directorySize(target);
  console.log(`[manager-bundle] api-runtime: ${(size / 1024 / 1024).toFixed(1)} MB`);
}

function directorySize(path) {
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const current = join(path, entry.name);
    total += entry.isDirectory() ? directorySize(current) : statSync(current).size;
  }
  return total;
}

const IGNORED = new Set(['node_modules', 'dist', 'target', '.turbo', 'test', 'tests', '.git']);

const ENTRIES = [
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'tsconfig.base.json',
  '.dockerignore',
  'infra/docker-compose.prod.yml',
  'infra/manager/Caddyfile.template',
  'infra/manager/docker-compose.manager.yml',
  'infra/manager/native-manifest.json',
  'infra/init-db',
  'services/livekit/livekit.prod.yaml',
  'docs/DEPLOYMENT.md',
  'apps/api/Dockerfile',
  'apps/api/package.json',
  'apps/api/tsconfig.json',
  'apps/api/tsup.config.ts',
  'apps/api/src',
  'apps/api/drizzle',
  'packages/protocol',
  'packages/crypto',
  'packages/sdk',
];

/** Workspace-Importer für `pnpm install --frozen-lockfile` (nur package.json). */
const IMPORTER_STUBS = [
  'apps/web/package.json',
  'apps/desktop/package.json',
  'apps/manager/package.json',
  'packages/media/package.json',
];

function assertExists(path) {
  if (!existsSync(path)) {
    throw new Error(`Fehlt für das Bundle: ${relative(root, path)}`);
  }
}

function copyEntry(entry) {
  const source = join(root, entry);
  assertExists(source);
  const destination = join(target, entry);
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination, {
    recursive: statSync(source).isDirectory(),
    filter: (current) => {
      const name = current.split(/[\\/]/).pop();
      return !IGNORED.has(name) && !name.endsWith('.tsbuildinfo');
    },
  });
}

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
ensureWebDist();

for (const entry of ENTRIES) copyEntry(entry);

// Zusätzliche Manager-Doku (liegt außerhalb von docs/, wird ins Bundle kopiert).
for (const doc of ['DEPLOYMENT-TAILSCALE.md', 'RELEASE.md']) {
  const source = join(root, 'apps', 'manager', 'docs', doc);
  assertExists(source);
  const destination = join(target, 'docs', doc);
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination);
}

// Web-UI: Inhalt von apps/web/dist → server/apps/web (index.html + assets).
const webDist = join(root, 'apps', 'web', 'dist');
assertExists(webDist);
cpSync(webDist, join(target, 'apps', 'web'), {
  recursive: true,
  filter: (current) => !current.split(/[\\/]/).includes('node_modules'),
});

for (const entry of IMPORTER_STUBS) {
  const source = join(root, entry);
  if (!existsSync(source)) continue;
  const destination = join(target, entry);
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination);
}

// Native-Lite: API-dist + Produktions-node_modules für den Windows-Betrieb.
buildApiRuntime();
if (!existsSync(join(target, 'infra', 'manager', 'native-manifest.json'))) {
  throw new Error('Bundle enthält kein native-manifest.json.');
}

// Sicherheitscheck: keine Secrets/Node-Module im Bundle.
for (const forbidden of ['.env', '.env.production', 'node_modules']) {
  if (existsSync(join(target, forbidden))) {
    throw new Error(`Bundle enthält unerlaubte Datei/Ordner: ${forbidden}`);
  }
}

// Release-Blocker: Web-UI muss enthalten sein.
const webIndex = join(target, 'apps', 'web', 'index.html');
const webAssets = join(target, 'apps', 'web', 'assets');
if (!existsSync(webIndex)) {
  throw new Error('Bundle enthält keine Web-UI (apps/web/index.html fehlt).');
}
if (!existsSync(webAssets) || readdirSync(webAssets).length === 0) {
  throw new Error('Bundle enthält keine Web-Assets (apps/web/assets/**).');
}
if (!existsSync(join(target, 'docs', 'DEPLOYMENT.md'))) {
  throw new Error('Bundle enthält keine Doku (docs/DEPLOYMENT.md fehlt).');
}

const workspace = readFileSync(join(target, 'pnpm-workspace.yaml'), 'utf8');
if (!workspace.includes('apps/*')) {
  throw new Error('pnpm-workspace.yaml im Bundle unerwartet.');
}

// Bundle-Version für Update-Vergleiche.
const managerPackage = JSON.parse(readFileSync(join(root, 'apps', 'manager', 'package.json'), 'utf8'));
const versionInfo = {
  version: managerPackage.version ?? '0.1.0',
  builtAt: new Date().toISOString(),
};
writeFileSync(join(target, 'version.json'), JSON.stringify(versionInfo, null, 2) + '\n');
if (!existsSync(join(target, 'version.json'))) {
  throw new Error('Bundle enthält keine version.json.');
}

console.log(`[manager-bundle] Server-Bundle bereit: ${relative(root, target)} (v${versionInfo.version})`);
console.log(`[manager-bundle] Enthält Compose, Caddy-Template, LiveKit-Config, API/Packages, Web-UI.`);
