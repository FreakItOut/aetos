#!/usr/bin/env node
/**
 * Setzt die Produktversion fuer alle Aetos-Komponenten und legt (falls noetig)
 * einen CHANGELOG-Abschnitt an.
 *
 *   node scripts/bump-version.mjs 1.5.0            # schreiben
 *   node scripts/bump-version.mjs 1.5.0 --dry-run  # nur anzeigen
 *
 * Betroffene Dateien:
 *   - apps/{web,desktop,manager}/package.json  (Top-Level "version")
 *   - apps/{desktop,manager}/src-tauri/tauri.conf.json
 *   - apps/{desktop,manager}/src-tauri/Cargo.toml  ([package] version)
 *   - apps/{desktop,manager}/src-tauri/Cargo.lock  (Workspace-Paket)
 *   - CHANGELOG.md  (neuer Abschnitt oben, falls noch nicht vorhanden)
 *
 * Danach: Branch + PR (main ist geschuetzt), nach dem Merge Tag `v<version>`
 * pushen – der Release-Workflow baut, veroeffentlicht und erzeugt latest.json.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function fail(message) {
  console.error(`Fehler: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const version = args.find((arg) => !arg.startsWith('--'));
if (!version) {
  fail('Aufruf: node scripts/bump-version.mjs <x.y.z> [--dry-run]');
}
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  fail(`Ungueltige Version "${version}" (erwartet x.y.z, z. B. 1.5.0).`);
}

const current = JSON.parse(readFileSync(join(root, 'apps/manager/package.json'), 'utf8')).version;
if (current === version) {
  fail(`Version ist bereits ${version}.`);
}

const changes = [];

function patch(relPath, oldText, newText, expected) {
  const abs = join(root, relPath);
  const before = readFileSync(abs, 'utf8');
  const count = before.split(oldText).length - 1;
  if (count !== expected) {
    fail(`${relPath}: ${count} Treffer fuer ${JSON.stringify(oldText)} (erwartet ${expected}).`);
  }
  const after = before.split(oldText).join(newText);
  changes.push({ relPath, before, after });
}

function patchJson(relPath, expectedFields = 1) {
  const abs = join(root, relPath);
  const text = readFileSync(abs, 'utf8');
  const pattern = /("version"\s*:\s*")[^"]+(")/;
  const matches = text.match(new RegExp(pattern, 'g')) ?? [];
  if (matches.length < expectedFields) {
    fail(`${relPath}: kein "version"-Feld gefunden.`);
  }
  // Nur das erste Vorkommen (Top-Level bzw. tauri.conf) ersetzen.
  patch(relPath, matches[0], matches[0].replace(/(:\s*")[^"]+(")/, `$1${version}$2`), 1);
}

function patchTomlPackageVersion(relPath) {
  const abs = join(root, relPath);
  const text = readFileSync(abs, 'utf8');
  const marker = text.indexOf('[package]');
  if (marker < 0) {
    fail(`${relPath}: [package]-Abschnitt fehlt.`);
  }
  const rest = text.slice(marker + '[package]'.length);
  const nextSection = rest.search(/\r?\n\[/);
  const section = nextSection < 0 ? rest : rest.slice(0, nextSection);
  const match = section.match(/^version\s*=\s*"[^"]+"/m);
  if (!match) {
    fail(`${relPath}: version in [package] nicht gefunden.`);
  }
  const updated = match[0].replace(/"[^"]+"/, `"${version}"`);
  patch(relPath, match[0], updated, 1);
}

function patchLock(relPath, crateName) {
  const abs = join(root, relPath);
  const text = readFileSync(abs, 'utf8');
  const pattern = new RegExp(`(name = "${crateName}"\\r?\\nversion = ")[^"]+(")`);
  const match = text.match(pattern);
  if (!match) {
    fail(`${relPath}: Paket ${crateName} nicht gefunden.`);
  }
  patch(relPath, match[0], match[0].replace(/(version = ")[^"]+(")/, `$1${version}$2`), 1);
}

patchJson('apps/web/package.json');
patchJson('apps/desktop/package.json');
patchJson('apps/manager/package.json');
patchJson('apps/desktop/src-tauri/tauri.conf.json');
patchJson('apps/manager/src-tauri/tauri.conf.json');
patchTomlPackageVersion('apps/desktop/src-tauri/Cargo.toml');
patchTomlPackageVersion('apps/manager/src-tauri/Cargo.toml');
patchLock('apps/desktop/src-tauri/Cargo.lock', 'nexus-desktop');
patchLock('apps/manager/src-tauri/Cargo.lock', 'nexus-manager');

// CHANGELOG: Eintrag oben anfuegen, falls die Version noch fehlt.
const changelogPath = join(root, 'CHANGELOG.md');
if (!existsSync(changelogPath)) {
  fail('CHANGELOG.md fehlt.');
}
const changelog = readFileSync(changelogPath, 'utf8');
if (!changelog.includes(`## [${version}]`)) {
  const today = new Date().toISOString().slice(0, 10);
  const eol = changelog.includes('\r\n') ? '\r\n' : '\n';
  const entry = [
    `## [${version}] \u2013 ${today}`,
    '',
    '### Ge\u00e4ndert',
    '',
    '- ',
    '',
    '',
  ].join(eol);
  changes.push({ relPath: 'CHANGELOG.md', before: changelog, after: entry + changelog });
} else {
  console.log(`CHANGELOG.md: Abschnitt [${version}] existiert bereits – unveraendert.`);
}

if (dryRun) {
  console.log(`Trockenlauf: ${current} -> ${version}`);
  for (const c of changes) {
    console.log(`  wuerde aendern: ${c.relPath}`);
  }
  process.exit(0);
}

for (const c of changes) {
  writeFileSync(join(root, c.relPath), c.after, 'utf8');
  console.log(`  aktualisiert: ${c.relPath}`);
}

console.log(`\nVersion ${current} -> ${version} gesetzt.`);
console.log('Naechste Schritte:');
console.log('  1. CHANGELOG.md-Bereich ausfuellen und pruefen.');
console.log('  2. Branch anlegen, committen, PR oeffnen (main ist geschuetzt).');
console.log('  3. Nach dem Merge: git tag -a v' + version + ' -m "Aetos ' + version + '" && git push origin v' + version);
