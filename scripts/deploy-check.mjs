#!/usr/bin/env node
/**
 * Nexus — Produktions-Env prüfen (vor dem Rollout).
 *
 *   node scripts/deploy-check.mjs [--env-file .env.production]
 *
 * Prüft Domains, Secrets, Dev-Defaults, URLs und Ports. Exit 1 mit klarer
 * Fehlerliste, wenn die Datei nicht produktionsreif ist.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const HELP = `Nexus deploy-check — prüft .env.production vor dem Produktions-Rollout

Aufruf:
  node scripts/deploy-check.mjs [--env-file <pfad>] [--help]

Optionen:
  --env-file <pfad>   Env-Datei (Default: .env.production im Repo-Root)
  --help, -h          Diese Hilfe

Geprüft werden:
  • NEXUS_DOMAIN/ACME_EMAIL gesetzt, keine localhost-/Vorlagen-Domain
  • POSTGRES_PASSWORD/REDIS_PASSWORD gesetzt, ≠ Dev-Default, ≥ 16 Zeichen,
    nur URL-sichere Zeichen (A-Z a-z 0-9 . _ ~ -)
  • JWT_PRIVATE_KEY_JWK/JWT_PUBLIC_KEY_JWK vorhanden und gültiges JSON
  • SECRETS_ENCRYPTION_KEY = base64 über exakt 32 Byte
  • LIVEKIT_API_KEY/SECRET gesetzt, ≠ Dev-Default
  • S3_ACCESS_KEY/S3_SECRET_KEY gesetzt, ≠ Dev-Default
  • PUBLIC_API_URL = https-Origin ohne Pfad / LIVEKIT_URL = wss-Origin ohne Pfad
  • VITE_API_URL (falls gesetzt) = https://app.<domain>/api/v1
  • __Host-Refresh-Cookie: SESSION_COOKIE_DOMAIN unzulässig
  • optionale Ports (CADDY_HTTP_PORT/CADDY_HTTPS_PORT/API_PORT) plausibel

Beispiel:
  node scripts/deploy-check.mjs --env-file .env.production
`;

const DEV_DEFAULTS = new Set([
  'nexus-dev-password',
  'nexus-dev-minio-secret',
  'devkey',
  'devsecret-nexus-livekit-change-me-32bytes',
]);

function parseArgs(argv) {
  const args = { envFile: '.env.production', help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') continue; // pnpm reicht "--" als Trenner durch
    if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--env-file') {
      const value = argv[index + 1];
      if (!value) throw new Error('--env-file braucht einen Pfad.');
      args.envFile = value;
      index += 1;
    } else if (arg.startsWith('--env-file=')) {
      args.envFile = arg.slice('--env-file='.length);
    } else {
      throw new Error(`Unbekannte Option: ${arg}`);
    }
  }
  return args;
}

function parseEnv(text) {
  const values = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values.set(key, value);
  }
  return values;
}

function isPlaceholder(value) {
  return value.startsWith('CHANGE_ME') || value.includes('CHANGE_ME');
}

function isLocalHost(hostname) {
  const host = hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local')
  );
}

function checkDomain(errors, value) {
  if (!value) {
    errors.push('NEXUS_DOMAIN fehlt.');
    return null;
  }
  if (isPlaceholder(value) || value === 'example.com' || value.endsWith('.example.com')) {
    errors.push(`NEXUS_DOMAIN ist noch eine Vorlage: "${value}".`);
  }
  if (isLocalHost(value)) errors.push(`NEXUS_DOMAIN darf nicht lokal sein: "${value}".`);
  if (!/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value)) {
    errors.push(`NEXUS_DOMAIN ist keine gültige Domain: "${value}".`);
  }
  return value;
}

function checkUrl(errors, label, value, { protocol, expectedHost, expectedPath }) {
  if (!value) {
    errors.push(`${label} fehlt (oder konnte nicht abgeleitet werden).`);
    return;
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    errors.push(`${label} ist keine gültige URL: "${value}".`);
    return;
  }
  if (url.protocol !== protocol) {
    errors.push(`${label} muss mit ${protocol}// beginnen (ist "${value}").`);
  }
  if (isLocalHost(url.hostname)) errors.push(`${label} darf nicht localhost sein: "${value}".`);
  if (expectedHost && url.hostname !== expectedHost) {
    errors.push(`${label} muss auf ${expectedHost} zeigen (ist "${url.hostname}").`);
  }
  if (expectedPath === 'origin') {
    if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
      errors.push(
        `${label} muss eine reine Origin ohne Pfad/Query sein (ist "${value}"). ` +
          'Beispiel: https://app.<domain> — die API leitet daraus wss://…/ws ab.',
      );
    }
  } else if (expectedPath) {
    const pathname = url.pathname.replace(/\/+$/, '');
    if (pathname !== expectedPath) {
      errors.push(
        `${label} muss auf ${expectedPath} enden (ist "${url.pathname}"). ` +
          `Beispiel: https://app.<domain>${expectedPath}`,
      );
    }
    if (url.search !== '' || url.hash !== '') {
      errors.push(`${label} darf keine Query/Fragment enthalten.`);
    }
  }
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[deploy-check] ${error.message}\n`);
    console.error(HELP);
    process.exit(2);
  }
  if (args.help) {
    console.log(HELP);
    return;
  }

  const envPath = resolve(process.cwd(), args.envFile);
  if (!existsSync(envPath)) {
    console.error(`[deploy-check] Env-Datei fehlt: ${envPath}`);
    console.error('  Vorlage: cp .env.production.example .env.production');
    process.exit(1);
  }

  const env = parseEnv(readFileSync(envPath, 'utf8'));
  const errors = [];
  const get = (key) => env.get(key)?.trim() ?? '';

  if (get('NODE_ENV') && get('NODE_ENV') !== 'production') {
    errors.push(`NODE_ENV muss "production" sein (ist "${get('NODE_ENV')}").`);
  }

  const domain = checkDomain(errors, get('NEXUS_DOMAIN'));
  const acmeEmail = get('ACME_EMAIL');
  if (!acmeEmail) errors.push("ACME_EMAIL fehlt (Let's-Encrypt-Kontakt).");
  else if (isPlaceholder(acmeEmail) || acmeEmail.endsWith('@example.com')) {
    errors.push('ACME_EMAIL ist noch eine Vorlage.');
  } else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(acmeEmail)) {
    errors.push(`ACME_EMAIL ist keine gültige Adresse: "${acmeEmail}".`);
  }

  // `__Host-`-Cookies dürfen kein Domain-Attribut tragen (Compose setzt den
  // Namen; ein Override in der Env-Datei wird hier geprüft).
  const cookieName = get('SESSION_COOKIE_NAME') || '__Host-nexus_refresh';
  const cookieDomain = get('SESSION_COOKIE_DOMAIN');
  if (cookieName.startsWith('__Host-') && cookieDomain) {
    errors.push(
      'SESSION_COOKIE_DOMAIN ist mit __Host--Cookies unzulässig (kein Domain-Attribut erlaubt).',
    );
  }

  const dbPassword = get('POSTGRES_PASSWORD');
  if (!dbPassword) errors.push('POSTGRES_PASSWORD fehlt.');
  else {
    if (DB_DEV_PASSWORD.has(dbPassword)) {
      errors.push('POSTGRES_PASSWORD ist der Dev-Default.');
    }
    if (dbPassword.length < 16) errors.push('POSTGRES_PASSWORD muss ≥ 16 Zeichen haben.');
    if (isPlaceholder(dbPassword)) errors.push('POSTGRES_PASSWORD ist noch ein Platzhalter.');
    // Wird in DATABASE_URL eingesetzt → keine URL-Sonderzeichen.
    if (!/^[A-Za-z0-9._~-]+$/.test(dbPassword)) {
      errors.push(
        'POSTGRES_PASSWORD darf nur URL-sichere Zeichen enthalten (A-Z a-z 0-9 . _ ~ -).',
      );
    }
  }

  const redisPassword = get('REDIS_PASSWORD');
  if (!redisPassword) errors.push('REDIS_PASSWORD fehlt.');
  else {
    if (isPlaceholder(redisPassword) || DEV_DEFAULTS.has(redisPassword)) {
      errors.push('REDIS_PASSWORD ist der Dev-Default/Platzhalter.');
    }
    if (redisPassword.length < 16) errors.push('REDIS_PASSWORD muss ≥ 16 Zeichen haben.');
    if (!/^[A-Za-z0-9._~-]+$/.test(redisPassword)) {
      errors.push('REDIS_PASSWORD darf nur URL-sichere Zeichen enthalten (A-Z a-z 0-9 . _ ~ -).');
    }
  }

  for (const key of ['JWT_PRIVATE_KEY_JWK', 'JWT_PUBLIC_KEY_JWK']) {
    const raw = get(key);
    if (!raw) {
      errors.push(`${key} fehlt (erzeugen: corepack pnpm keys:generate).`);
      continue;
    }
    if (isPlaceholder(raw)) {
      errors.push(`${key} ist noch ein Platzhalter.`);
      continue;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || typeof parsed.kty !== 'string') {
        errors.push(`${key} ist kein JWK (kty fehlt).`);
      }
    } catch {
      errors.push(`${key} ist kein gültiges JSON (einzeilig eintragen!).`);
    }
  }

  const secretsKey = get('SECRETS_ENCRYPTION_KEY');
  if (!secretsKey) errors.push('SECRETS_ENCRYPTION_KEY fehlt (openssl rand -base64 32).');
  else if (!/^[A-Za-z0-9+/]+={0,2}$/.test(secretsKey)) {
    errors.push('SECRETS_ENCRYPTION_KEY ist kein base64.');
  } else if (Buffer.from(secretsKey, 'base64').length !== 32) {
    errors.push('SECRETS_ENCRYPTION_KEY muss exakt 32 Byte (base64) sein.');
  }

  const livekitKey = get('LIVEKIT_API_KEY');
  const livekitSecret = get('LIVEKIT_API_SECRET');
  if (!livekitKey) errors.push('LIVEKIT_API_KEY fehlt.');
  else if (isPlaceholder(livekitKey) || livekitKey === 'devkey') {
    errors.push('LIVEKIT_API_KEY ist der Dev-Default/Platzhalter.');
  }
  if (!livekitSecret) errors.push('LIVEKIT_API_SECRET fehlt.');
  else {
    if (DEV_DEFAULTS.has(livekitSecret) || isPlaceholder(livekitSecret)) {
      errors.push('LIVEKIT_API_SECRET ist der Dev-Default/Platzhalter.');
    }
    // LiveKit verlangt mindestens 32 Zeichen (sonst "secret is too short").
    if (livekitSecret.length < 32) {
      errors.push('LIVEKIT_API_SECRET muss ≥ 32 Zeichen haben (LiveKit-Anforderung).');
    }
  }

  const s3Key = get('S3_ACCESS_KEY');
  const s3Secret = get('S3_SECRET_KEY');
  if (!s3Key) errors.push('S3_ACCESS_KEY fehlt.');
  else if (s3Key === 'nexus' || isPlaceholder(s3Key)) {
    errors.push('S3_ACCESS_KEY ist der Dev-Default/Platzhalter.');
  }
  if (!s3Secret) errors.push('S3_SECRET_KEY fehlt.');
  else if (s3Secret === 'nexus-dev-minio-secret' || isPlaceholder(s3Secret)) {
    errors.push('S3_SECRET_KEY ist der Dev-Default/Platzhalter.');
  }

  const publicApiUrl = get('PUBLIC_API_URL') || (domain ? `https://app.${domain}` : '');
  checkUrl(errors, 'PUBLIC_API_URL', publicApiUrl, {
    protocol: 'https:',
    expectedHost: domain ? `app.${domain}` : undefined,
    expectedPath: 'origin',
  });
  const livekitUrl = get('LIVEKIT_URL') || (domain ? `wss://rtc.${domain}` : '');
  checkUrl(errors, 'LIVEKIT_URL', livekitUrl, {
    protocol: 'wss:',
    expectedHost: domain ? `rtc.${domain}` : undefined,
    expectedPath: 'origin',
  });
  const viteApiUrl = get('VITE_API_URL');
  if (viteApiUrl) {
    checkUrl(errors, 'VITE_API_URL', viteApiUrl, {
      protocol: 'https:',
      expectedHost: domain ? `app.${domain}` : undefined,
      expectedPath: '/api/v1',
    });
  }

  for (const key of ['CADDY_HTTP_PORT', 'CADDY_HTTPS_PORT', 'API_PORT']) {
    const raw = get(key);
    if (!raw) continue;
    const port = Number(raw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errors.push(`${key} ist kein plausibler Port: "${raw}".`);
    }
  }

  if (errors.length > 0) {
    console.error(`[deploy-check] ${errors.length} Problem(e) in ${args.envFile}:`);
    for (const error of errors) console.error(`  ✗ ${error}`);
    console.error('\nHinweis: .env.production.example beschreibt alle Variablen.');
    process.exit(1);
  }

  console.log(`[deploy-check] OK — ${args.envFile} ist produktionsreif.`);
  console.log(`  App:    https://app.${domain}`);
  console.log(`  RTC:    wss://rtc.${domain}`);
  console.log(`  TURN:   turn.${domain}:3478/udp`);
}

const DB_DEV_PASSWORD = new Set(['nexus-dev-password']);

main();
