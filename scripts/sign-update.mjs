#!/usr/bin/env node
/**
 * Signiert Nexus-Update-Feeds (Ed25519) oder erzeugt ein Keypair.
 *
 *   node scripts/sign-update.mjs --init [--out keys]
 *   node scripts/sign-update.mjs --feed latest.json --key keys/private.b64
 *   node scripts/sign-update.mjs --print-public --key keys/private.b64
 *
 * Signiert wird exakt `version + "\n" + url + "\n" + sha256` (base64-Signatur
 * im Feld `signature`). Der private Schlüssel gehört NIE ins Repository.
 */

import { createPrivateKey, createPublicKey, randomBytes, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_ED25519_PREFIX_LEN = 12;
const DEFAULT_OUT = join(homedir(), '.nexus', 'update-signing');

function usage() {
  console.error(`Aufruf:
  node scripts/sign-update.mjs --init [--out <dir>] [--force]
  node scripts/sign-update.mjs --feed <latest.json> --key <private.b64>
  node scripts/sign-update.mjs --print-public --key <private.b64>

Default-Ablage für --init: ${DEFAULT_OUT} (nicht im Repo)`);
}

function parseArgs(argv) {
  const args = {
    init: false,
    printPublic: false,
    force: false,
    out: null,
    feed: null,
    key: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--init') args.init = true;
    else if (arg === '--print-public') args.printPublic = true;
    else if (arg === '--force') args.force = true;
    else if (arg === '--out') args.out = argv[++index] ?? null;
    else if (arg === '--feed') args.feed = argv[++index] ?? null;
    else if (arg === '--key') args.key = argv[++index] ?? null;
    else if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    } else {
      throw new Error(`Unbekannte Option: ${arg}`);
    }
  }
  return args;
}

function privateKeyFromSeed(seed) {
  if (seed.length !== 32) {
    throw new Error('private.b64 muss einen 32-Byte-Ed25519-Seed (base64) enthalten.');
  }
  const der = Buffer.concat([PKCS8_ED25519_PREFIX, seed]);
  return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

function publicBase64(privateKey) {
  const der = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  return der.subarray(SPKI_ED25519_PREFIX_LEN).toString('base64');
}

function payload(manifest) {
  for (const field of ['version', 'url', 'sha256']) {
    if (typeof manifest[field] !== 'string' || manifest[field].length === 0) {
      throw new Error(`latest.json: Feld "${field}" fehlt oder ist leer.`);
    }
  }
  return `${manifest.version}\n${manifest.url}\n${manifest.sha256}`;
}

function icaclsHarden(target, isDirectory, user) {
  const grant = `${user}:${isDirectory ? '(OI)(CI)F' : 'F'}`;
  const result = spawnSync(
    'icacls',
    [target, '/inheritance:r', '/grant:r', grant, '/Q'],
    { windowsHide: true },
  );
  return result.status === 0;
}

function hardenPermissions(target) {
  if (process.platform !== 'win32') return;
  const whoami = spawnSync('whoami', { encoding: 'utf8', windowsHide: true });
  const user = (whoami.stdout ?? '').trim() || process.env.USERNAME;
  if (!user) return;
  let ok = icaclsHarden(target, true, user);
  // Kein `/T` mit (OI)(CI): das hinterlässt Dateien mit leerer DACL.
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    const path = join(target, entry.name);
    ok = icaclsHarden(path, entry.isDirectory(), user) && ok;
  }
  if (!ok) {
    console.warn('[sign-update] Warnung: ACL konnte nicht vollständig gesetzt werden.');
  }
}

function initKeys(outDir, force) {
  const target = resolve(outDir ?? DEFAULT_OUT);
  const privatePath = join(target, 'private.b64');
  if (existsSync(privatePath) && !force) {
    throw new Error(`Privater Schlüssel existiert bereits: ${privatePath} (--force zum Überschreiben).`);
  }
  const seed = randomBytes(32);
  const privateKey = privateKeyFromSeed(seed);
  mkdirSync(target, { recursive: true });
  const publicPath = join(target, 'public.b64');
  writeFileSync(privatePath, `${seed.toString('base64')}\n`, { mode: 0o600 });
  const publicKey = publicBase64(privateKey);
  writeFileSync(publicPath, `${publicKey}\n`, { mode: 0o644 });
  hardenPermissions(target);
  console.log(`[sign-update] Privater Schlüssel: ${privatePath}`);
  console.log(`[sign-update] Public Key:        ${publicPath}`);
  console.log(`[sign-update] NEXUS_UPDATE_PUBLIC_KEY=${publicKey}`);
  console.log('[sign-update] private.b64 NICHT einchecken/teilen.');
}

function signFeed(feedPath, keyPath) {
  if (!existsSync(feedPath)) throw new Error(`Feed fehlt: ${feedPath}`);
  if (!existsSync(keyPath)) throw new Error(`Key fehlt: ${keyPath}`);
  const seed = Buffer.from(readFileSync(keyPath, 'utf8').trim(), 'base64');
  const privateKey = privateKeyFromSeed(seed);
  const manifest = JSON.parse(readFileSync(feedPath, 'utf8').replace(/^\uFEFF/, ''));
  const message = Buffer.from(payload(manifest), 'utf8');
  const signature = sign(null, message, privateKey).toString('base64');
  manifest.signature = signature;
  mkdirSync(dirname(feedPath), { recursive: true });
  writeFileSync(feedPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`[sign-update] Signiert: ${resolve(feedPath)}`);
  console.log(`[sign-update] Public Key: ${publicBase64(privateKey)}`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.init) {
    initKeys(args.out, args.force);
    return;
  }
  if (!args.key) throw new Error('--key <private.b64> fehlt.');
  if (args.printPublic) {
    const seed = Buffer.from(readFileSync(args.key, 'utf8').trim(), 'base64');
    console.log(publicBase64(privateKeyFromSeed(seed)));
    return;
  }
  if (!args.feed) throw new Error('--feed <latest.json> fehlt.');
  signFeed(args.feed, args.key);
}

try {
  main();
} catch (error) {
  console.error(`[sign-update] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
