#!/usr/bin/env node
/**
 * Signiert Windows-Artefakte (EXE/MSI/NSIS) mit Authenticode.
 *
 *   node scripts/sign-windows.mjs <datei> [<datei> ...]
 *   node scripts/sign-windows.mjs --dir apps/manager/src-tauri/target/release
 *
 * Zertifikat per Env:
 *   WINDOWS_CERTIFICATE_PATH      PFX-Datei (bevorzugt)
 *   WINDOWS_CERTIFICATE_PASSWORD  PFX-Passwort (optional, nie loggen)
 *   WINDOWS_CERTIFICATE_SHA1      Thumbprint eines Zertifikats im Store
 *
 * Optional:
 *   WINDOWS_TIMESTAMP_URL         Default http://timestamp.digicert.com
 *   SIGNTOOL_PATH                 Pfad zu signtool.exe (sonst automatisch)
 *
 * Ohne Zertifikat: klare Meldung, Exit 0 („übersprungen“), damit Dev-Builds
 * nicht scheitern. Fehler beim Signieren: Exit 1.
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const DEFAULT_TIMESTAMP = 'http://timestamp.digicert.com';

function usage() {
  console.error(`Aufruf:
  node scripts/sign-windows.mjs <datei> [<datei> ...]
  node scripts/sign-windows.mjs --dir <verzeichnis> [--recursive]

Env: WINDOWS_CERTIFICATE_PATH + WINDOWS_CERTIFICATE_PASSWORD
     oder WINDOWS_CERTIFICATE_SHA1
     WINDOWS_TIMESTAMP_URL (Default ${DEFAULT_TIMESTAMP})
     SIGNTOOL_PATH`);
}

function parseArgs(argv) {
  const files = [];
  const args = { files, dir: null, recursive: false, skipIfSigned: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dir') args.dir = argv[++index] ?? null;
    else if (arg === '--recursive') args.recursive = true;
    else if (arg === '--skip-if-signed') args.skipIfSigned = true;
    else if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unbekannte Option: ${arg}`);
    } else {
      files.push(arg);
    }
  }
  return args;
}

function findSigntool(explicit) {
  if (explicit) {
    return existsSync(explicit) ? explicit : null;
  }
  const candidates = [];
  const where = spawnSync('where', ['signtool'], { encoding: 'utf8', windowsHide: true });
  if (where.status === 0) {
    candidates.push(...(where.stdout ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  }
  for (const root of [
    'C:\\Program Files (x86)\\Windows Kits\\10\\bin',
    'C:\\Program Files\\Windows Kits\\10\\bin',
  ]) {
    if (!existsSync(root)) continue;
    const versions = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();
    for (const version of versions) {
      const candidate = join(root, version, 'x64', 'signtool.exe');
      if (existsSync(candidate)) candidates.push(candidate);
    }
  }
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function collectFiles(args) {
  const files = new Set(args.files.map((file) => resolve(file)));
  if (args.dir) {
    const root = resolve(args.dir);
    if (!existsSync(root)) throw new Error(`Verzeichnis fehlt: ${root}`);
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (args.recursive) walk(path);
        } else if (/\.(exe|msi)$/i.test(entry.name)) {
          files.add(resolve(path));
        }
      }
    };
    walk(root);
  }
  return [...files];
}

function certificateConfig(env) {
  const pfx = env.WINDOWS_CERTIFICATE_PATH?.trim();
  const thumbprint = env.WINDOWS_CERTIFICATE_SHA1?.trim();
  if (pfx) {
    if (!existsSync(pfx)) {
      throw new Error(`WINDOWS_CERTIFICATE_PATH existiert nicht: ${pfx}`);
    }
    return {
      kind: 'pfx',
      args: ['/f', pfx, ...(env.WINDOWS_CERTIFICATE_PASSWORD ? ['/p', env.WINDOWS_CERTIFICATE_PASSWORD] : [])],
    };
  }
  if (thumbprint) {
    return { kind: 'store', args: ['/sha1', thumbprint.replace(/\s/g, '')] };
  }
  return null;
}

function isAlreadySigned(signtool, file) {
  const result = spawnSync(signtool, ['verify', '/pa', '/all', file], {
    windowsHide: true,
    encoding: 'utf8',
  });
  return result.status === 0;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const files = collectFiles(args);
  if (files.length === 0) {
    throw new Error('Keine Dateien angegeben (oder --dir ohne EXE/MSI).');
  }
  for (const file of files) {
    if (!existsSync(file) || !statSync(file).isFile()) {
      throw new Error(`Datei fehlt: ${file}`);
    }
  }

  const certificate = certificateConfig(process.env);
  if (!certificate) {
    console.log(
      '[sign-windows] Signierung übersprungen: kein Zertifikat gesetzt ' +
        '(WINDOWS_CERTIFICATE_PATH/WINDOWS_CERTIFICATE_SHA1). Dev-Build bleibt unsigniert.',
    );
    return;
  }

  const signtool = findSigntool(process.env.SIGNTOOL_PATH?.trim());
  if (!signtool) {
    throw new Error('signtool.exe nicht gefunden (SIGNTOOL_PATH setzen oder Windows SDK installieren).');
  }
  const timestamp = process.env.WINDOWS_TIMESTAMP_URL?.trim() || DEFAULT_TIMESTAMP;
  console.log(`[sign-windows] signtool: ${signtool}`);
  console.log(`[sign-windows] Zertifikat: ${certificate.kind === 'pfx' ? 'PFX' : 'Store-Thumbprint'}`);
  console.log(`[sign-windows] Timestamp: ${timestamp}`);

  let failed = 0;
  for (const file of files) {
    if (args.skipIfSigned && isAlreadySigned(signtool, file)) {
      console.log(`[sign-windows] übersprungen (bereits gültig signiert): ${file}`);
      continue;
    }
    const signArgs = [
      'sign',
      '/fd',
      'SHA256',
      '/tr',
      timestamp,
      '/td',
      'SHA256',
      ...certificate.args,
      '/d',
      'Nexus',
      '/v',
      file,
    ];
    console.log(`[sign-windows] signiere: ${file}`);
    const result = spawnSync(signtool, signArgs, { stdio: 'inherit', windowsHide: true });
    if (result.status !== 0) {
      console.error(`[sign-windows] FEHLER: Signieren fehlgeschlagen (${file}, Exit ${result.status}).`);
      failed += 1;
    } else {
      console.log(`[sign-windows] ok: ${file}`);
    }
  }
  if (failed > 0) {
    throw new Error(`${failed} Datei(en) konnten nicht signiert werden.`);
  }
  console.log(`[sign-windows] fertig: ${files.length} Datei(en).`);
}

try {
  main();
} catch (error) {
  console.error(`[sign-windows] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
