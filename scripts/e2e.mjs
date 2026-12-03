#!/usr/bin/env node
/**
 * Startet eine isolierte Nexus-Instanz und führt die Playwright-E2E-Tests aus.
 *
 *   corepack pnpm test:e2e
 *
 * Ablauf:
 *  1. Postgres/Redis (Docker) und LiveKit mit Host-LAN-IP sicherstellen.
 *  2. Datenbank `nexus_e2e` neu anlegen, Migrationen ausführen, Redis-DB 1 leeren.
 *  3. API (8081) und Web (5174) als Kindprozesse starten und auf Bereitschaft warten.
 *  4. `playwright test` ausführen, Exit-Code durchreichen.
 *  5. Prozessbäume zuverlässig beenden (Windows: `taskkill /PID … /T /F`).
 *
 * Die Dev-Server des Nutzers (8080/5173) werden nicht angefasst.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IS_WINDOWS = process.platform === 'win32';
const API_PORT = 8081;
const WEB_PORT = 5174;
const API_URL = `http://localhost:${API_PORT}`;
const WEB_URL = `http://localhost:${WEB_PORT}`;
const S3_URL = process.env['E2E_S3_URL'] ?? 'http://localhost:9000';
const POSTGRES_CONTAINER = process.env['E2E_POSTGRES_CONTAINER'] ?? 'nexus-postgres-1';
const REDIS_CONTAINER = process.env['E2E_REDIS_CONTAINER'] ?? 'nexus-redis-1';
const EXPLICIT_DATABASE_URL = process.env['E2E_DATABASE_URL'];
const E2E_DATABASE =
  process.env['E2E_DATABASE'] ??
  (EXPLICIT_DATABASE_URL
    ? new URL(EXPLICIT_DATABASE_URL).pathname.replace(/^\//, '')
    : 'nexus_e2e');
const E2E_DATABASE_URL =
  EXPLICIT_DATABASE_URL ?? `postgres://nexus:nexus-dev-password@localhost:5432/${E2E_DATABASE}`;
const E2E_REDIS_URL = process.env['E2E_REDIS_URL'] ?? 'redis://localhost:6379/1';

const logDir = path.join(tmpdir(), `nexus-e2e-${Date.now()}`);
mkdirSync(logDir, { recursive: true });

/** @type {Array<{ name: string; child: import('node:child_process').ChildProcess; log: { file: string; tail: () => string; close: () => void } }>} */
const servers = [];
let cleanedUp = false;

function runSync(label, command, options = {}) {
  console.log(`\n[e2e] ${label}`);
  const result = spawnSync(command, {
    cwd: ROOT,
    env: { ...process.env, ...options.env },
    shell: true,
    stdio: options.capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.error) {
    throw new Error(`${label}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = options.capture ? `\n${result.stdout ?? ''}\n${result.stderr ?? ''}` : '';
    throw new Error(`${label} fehlgeschlagen (Exit ${result.status ?? 'null'}).${detail}`);
  }
  return result;
}

function docker(args, options = {}) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    windowsHide: true,
    ...options,
  });
  if (result.error) throw new Error(`docker ${args.join(' ')}: ${result.error.message}`);
  return result;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen(port, '127.0.0.1');
  });
}

async function waitForHttp(url, label, child, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'keine Antwort';
  while (Date.now() < deadline) {
    if (child?.exitCode !== null && child?.exitCode !== undefined) {
      throw new Error(`${label}: Prozess vorzeitig beendet (Exit ${child.exitCode}).`);
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (cause) {
      lastError = cause instanceof Error ? cause.message : String(cause);
    }
    await sleep(500);
  }
  throw new Error(`${label} unter ${url} nicht erreichbar: ${lastError}`);
}

function attachLogs(name, child) {
  const file = path.join(logDir, `${name}.log`);
  const stream = createWriteStream(file, { flags: 'a' });
  let buffer = '';
  const onData = (chunk) => {
    stream.write(chunk);
    buffer += chunk.toString();
    if (buffer.length > 40_000) buffer = buffer.slice(-40_000);
  };
  child.stdout?.on('data', onData);
  child.stderr?.on('data', onData);
  return {
    file,
    tail: () => buffer.slice(-6_000),
    close: () => stream.end(),
  };
}

function startServer(name, command, env) {
  console.log(`[e2e] starte ${name}: ${command}`);
  const child = spawn(command, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const log = attachLogs(name, child);
  const entry = { name, child, log };
  servers.push(entry);
  child.on('error', (cause) => {
    console.error(`[e2e] ${name} konnte nicht gestartet werden: ${cause.message}`);
  });
  child.on('exit', (code, signal) => {
    if (!cleanedUp && code !== 0) {
      console.error(`[e2e] ${name} beendet (code=${code}, signal=${signal}).`);
    }
  });
  return entry;
}

function killTree(pid) {
  if (!pid) return;
  if (IS_WINDOWS) {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // bereits beendet
      }
    }
  }
}

function printServerLogs() {
  for (const { name, log } of servers) {
    console.error(`\n──── ${name}-Log (${log.file}) ────`);
    console.error(log.tail() || '(leer)');
  }
}

function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  for (const { child, log } of servers.reverse()) {
    killTree(child.pid);
    log.close();
  }
}

process.once('SIGINT', () => {
  console.error('\n[e2e] abgebrochen (SIGINT).');
  cleanup();
  process.exit(130);
});
process.once('SIGTERM', () => {
  console.error('\n[e2e] abgebrochen (SIGTERM).');
  cleanup();
  process.exit(143);
});
process.once('exit', cleanup);

async function main() {
  for (const [port, label] of [
    [API_PORT, 'API'],
    [WEB_PORT, 'Web'],
  ]) {
    if (!(await isPortFree(port))) {
      throw new Error(
        `Port ${port} ist bereits belegt (${label}). Bitte den alten E2E-/Dev-Prozess beenden.`,
      );
    }
  }

  // 1. Infrastruktur
  runSync('Infrastruktur (Postgres/Redis) starten', 'corepack pnpm infra:up');

  // Postgres kann direkt nach `up` noch booten.
  const dbDeadline = Date.now() + 60_000;
  for (;;) {
    const ready = docker([
      'exec',
      POSTGRES_CONTAINER,
      'pg_isready',
      '-U',
      'nexus',
      '-d',
      'postgres',
    ]);
    if (ready.status === 0) break;
    if (Date.now() > dbDeadline) {
      throw new Error('Postgres ist nicht bereit (pg_isready schlug fehl).');
    }
    await sleep(1_000);
  }

  runSync('LiveKit mit Host-LAN-IP starten', 'corepack pnpm infra:rtc');

  // S3-Storage für verschlüsselte Datei-Anhänge (SeaweedFS) inkl. Bucket-Anlage.
  // `infra:storage` wartet intern, bis das S3-Gateway antwortet, und legt den
  // privaten Bucket idempotent an.
  runSync('S3-Storage (SeaweedFS) starten + Bucket anlegen', 'corepack pnpm infra:storage');
  await waitForHttp(`${S3_URL}/healthz`, 'Storage');

  // 2. Datenbank + Redis frisch
  console.log(`\n[e2e] setze Datenbank ${E2E_DATABASE} neu auf`);
  const reset = docker([
    'exec',
    POSTGRES_CONTAINER,
    'psql',
    '-U',
    'nexus',
    '-d',
    'postgres',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    `drop database if exists ${E2E_DATABASE} with (force);`,
    '-c',
    `create database ${E2E_DATABASE};`,
  ]);
  if (reset.status !== 0) {
    throw new Error(`Datenbank-Reset fehlgeschlagen:\n${reset.stderr ?? ''}`);
  }

  const redisFlush = docker(['exec', REDIS_CONTAINER, 'redis-cli', '-n', '1', 'flushdb']);
  if (redisFlush.status !== 0) {
    throw new Error(`Redis-Flush fehlgeschlagen:\n${redisFlush.stderr ?? ''}`);
  }

  runSync('Migrationen ausführen', 'corepack pnpm --filter @nexus/api db:migrate', {
    env: { DATABASE_URL: E2E_DATABASE_URL },
  });

  // 3. API + Web starten
  const api = startServer(
    'api',
    'corepack pnpm --filter @nexus/api exec tsx --env-file-if-exists=.env src/index.ts',
    {
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      PORT: String(API_PORT),
      LOG_LEVEL: 'info',
      DATABASE_URL: E2E_DATABASE_URL,
      REDIS_URL: E2E_REDIS_URL,
      RATE_LIMIT_DISABLED: 'true',
      PUBLIC_API_URL: API_URL,
      WEB_ORIGINS: `http://localhost:${WEB_PORT},http://127.0.0.1:${WEB_PORT}`,
      SESSION_COOKIE_INSECURE: 'true',
      // S3 für Datei-Anhänge; Defaults entsprechen services/storage/s3.json.
      S3_ENDPOINT: S3_URL,
      S3_REGION: 'us-east-1',
      S3_BUCKET: 'nexus-files',
      S3_ACCESS_KEY: 'nexus',
      S3_SECRET_KEY: 'nexus-dev-minio-secret',
      S3_FORCE_PATH_STYLE: 'true',
    },
  );
  await waitForHttp(`${API_URL}/healthz`, 'API', api.child);

  const web = startServer('web', 'corepack pnpm --filter @nexus/web exec vite', {
    VITE_PORT: String(WEB_PORT),
    VITE_API_PROXY: API_URL,
  });
  await waitForHttp(`${WEB_URL}/`, 'Web', web.child);

  // 4. Playwright
  console.log('\n[e2e] Starte Playwright …\n');
  const playwright = spawn('corepack pnpm exec playwright test', {
    cwd: ROOT,
    env: {
      ...process.env,
      E2E_BASE_URL: WEB_URL,
      E2E_POSTGRES_CONTAINER: POSTGRES_CONTAINER,
      E2E_DATABASE,
    },
    shell: true,
    stdio: 'inherit',
    windowsHide: true,
  });

  /** @type {number} */
  const exitCode = await new Promise((resolve, reject) => {
    playwright.once('error', reject);
    playwright.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });

  if (exitCode !== 0) {
    printServerLogs();
  }
  return exitCode;
}

let code = 1;
try {
  code = await main();
} catch (cause) {
  console.error(`\n[e2e] FEHLER: ${cause instanceof Error ? cause.message : String(cause)}`);
  printServerLogs();
  code = 1;
} finally {
  cleanup();
  console.log(`[e2e] Server-Logs: ${logDir}`);
  // Kurz warten, damit taskkill die Ports freigibt.
  await sleep(500);
}

process.exit(code);
