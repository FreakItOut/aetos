import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./deploy-check.mjs', import.meta.url));

const BASE_ENV = {
  NEXUS_DOMAIN: 'nexus-prod.test',
  ACME_EMAIL: 'admin@nexus-prod.test',
  POSTGRES_PASSWORD: 'verifyurlsafedbpassword1234',
  REDIS_PASSWORD: 'verifyurlsaferedispassword12',
  JWT_PRIVATE_KEY_JWK: '{"kty":"OKP","crv":"Ed25519","x":"AAAA","d":"BBBB"}',
  JWT_PUBLIC_KEY_JWK: '{"kty":"OKP","crv":"Ed25519","x":"AAAA"}',
  SECRETS_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  LIVEKIT_API_KEY: 'prodverifykey',
  LIVEKIT_API_SECRET: 'verify-livekit-secret-0123456789abcdef',
  S3_ACCESS_KEY: 'prodverifyaccess',
  S3_SECRET_KEY: 'prodverifysecretvalue123456',
};

function envText(overrides = {}) {
  const values = { ...BASE_ENV, ...overrides };
  return (
    Object.entries(values)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n') + '\n'
  );
}

function run(overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-deploy-check-'));
  const envFile = join(directory, '.env.production');
  writeFileSync(envFile, envText(overrides), 'utf8');
  try {
    return spawnSync(process.execPath, [SCRIPT, '--env-file', envFile], {
      encoding: 'utf8',
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Startet den Checker im Temp-CWD (Default: .env.production dort). */
function runInTempCwd(overrides = {}, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-deploy-check-cwd-'));
  const fileName = options.fileName ?? '.env.production';
  const args = options.args ?? [];
  writeFileSync(join(directory, fileName), envText(overrides), 'utf8');
  try {
    return spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: directory,
      encoding: 'utf8',
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('ohne --env-file wird .env.production im aktuellen Verzeichnis genutzt', () => {
  const result = runInTempCwd();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /produktionsreif/);
});

test('explizites --env-file <pfad> funktioniert (relativ zum CWD, inkl. "--"-Trenner)', () => {
  const result = runInTempCwd(
    {},
    { fileName: 'custom.env', args: ['--', '--env-file', 'custom.env'] },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /produktionsreif/);
});

test('gültige Produktions-Env → Exit 0', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /produktionsreif/);
});

test('PUBLIC_API_URL mit Pfad (/api/v1) → Exit 1', () => {
  const result = run({ PUBLIC_API_URL: 'https://app.nexus-prod.test/api/v1' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /PUBLIC_API_URL/);
  assert.match(result.stderr, /Origin ohne Pfad/);
});

test('LIVEKIT_URL mit Pfad → Exit 1', () => {
  const result = run({ LIVEKIT_URL: 'wss://rtc.nexus-prod.test/rtc' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /LIVEKIT_URL/);
  assert.match(result.stderr, /Origin ohne Pfad/);
});

test('VITE_API_URL ohne /api/v1 → Exit 1', () => {
  const result = run({ VITE_API_URL: 'https://app.nexus-prod.test' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /VITE_API_URL/);
  assert.match(result.stderr, /\/api\/v1/);
});

test('VITE_API_URL mit /api/v1 (auch mit Trailing Slash) → Exit 0', () => {
  const result = run({ VITE_API_URL: 'https://app.nexus-prod.test/api/v1/' });
  assert.equal(result.status, 0, result.stderr);
});

test('POSTGRES_PASSWORD mit URL-Sonderzeichen → Exit 1', () => {
  const result = run({ POSTGRES_PASSWORD: 'p@ss:wort-mit-sonderzeichen' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /POSTGRES_PASSWORD/);
  assert.match(result.stderr, /URL-sichere/);
});

test('REDIS_PASSWORD fehlt → Exit 1', () => {
  const result = run({ REDIS_PASSWORD: undefined });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /REDIS_PASSWORD fehlt/);
});
