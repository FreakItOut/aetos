#!/usr/bin/env node
/**
 * Performance-Budget der Web-App (harte Schwellen, keine Warnungen).
 *
 * Geprüft wird nach dem Web-Build:
 *
 *   1. **Einstieg** — Summe der JS-Dateien, die `index.html` beim ersten Laden
 *      referenziert (Entry-Script + `modulepreload` + Runtime). Budget 700 kB.
 *   2. **Einzelchunk** — jede emittierte JS-Datei (inkl. lazy LiveKit).
 *      Budget 900 kB, weil der SFrame-/LiveKit-Chunk bewusst groß ist.
 *   3. **Web-Testdauer** — optional über `--web-test-seconds`; Budget 120 s.
 *
 * Jede Überschreitung beendet den Prozess mit Exit-Code 1 und einer Meldung,
 * die Chunk, Ist-Wert und Budget nennt. Zusätzlich wird immer eine Tabelle
 * (Chunk, kB, gzip-kB) ausgegeben.
 *
 * Aufruf:
 *   node .github/scripts/bundle-budget.mjs
 *   node .github/scripts/bundle-budget.mjs --dist apps/web/dist \
 *        --web-test-seconds 87
 *
 * Größen werden dezimal gerechnet (1 kB = 1000 B), also strenger als KiB.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

/** Budget für den initialen JS-Payload (Bytes). */
const MAX_ENTRY_BYTES = 700 * 1000;
/** Budget für eine einzelne JS-Datei (Bytes). */
const MAX_CHUNK_BYTES = 900 * 1000;
/** Budget für die Web-Unit-Suite (Sekunden). */
const MAX_WEB_TEST_SECONDS = 120;

/** @param {string[]} argv */
function parseArgs(argv) {
  const options = {
    dist: 'apps/web/dist',
    webTestSeconds: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dist') {
      options.dist = argv[index + 1] ?? options.dist;
      index += 1;
    } else if (arg === '--web-test-seconds') {
      const raw = argv[index + 1];
      options.webTestSeconds = raw === undefined ? null : Number(raw);
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Aufruf: node .github/scripts/bundle-budget.mjs [--dist <dir>] [--web-test-seconds <n>]',
      );
      process.exit(0);
    } else {
      console.error(`Unbekanntes Argument: ${arg}`);
      process.exit(2);
    }
  }
  if (
    options.webTestSeconds !== null &&
    (!Number.isFinite(options.webTestSeconds) || options.webTestSeconds < 0)
  ) {
    console.error(
      `--web-test-seconds erwartet eine Zahl ≥ 0, war: ${String(options.webTestSeconds)}`,
    );
    process.exit(2);
  }
  return options;
}

/** @param {number} bytes */
function toKb(bytes) {
  return Math.round((bytes / 1000) * 10) / 10;
}

/** @param {string} file */
function gzipBytes(file) {
  try {
    return gzipSync(readFileSync(file)).length;
  } catch {
    return null;
  }
}

/** @param {number} kb @param {number} width */
function padStart(value, width) {
  return String(value).padStart(width);
}

/** @param {string} value @param {number} width */
function padEnd(value, width) {
  return String(value).padEnd(width);
}

/** @param {string} dir */
function listJsFiles(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.js') || name.endsWith('.mjs'))
    .map((name) => join(dir, name))
    .filter((file) => statSync(file).isFile());
}

/**
 * Liest die beim ersten Paint geladenen JS-Dateien aus `index.html`.
 *
 * @param {string} dist
 * @returns {{ files: string[], missing: string[] }}
 */
function readEntryFiles(dist) {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const references = new Set();

  for (const match of html.matchAll(/<script\b[^>]*\bsrc="([^"]+\.(?:m?js))"[^>]*>/g)) {
    references.add(match[1]);
  }
  for (const match of html.matchAll(
    /<link\b[^>]*\brel="modulepreload"[^>]*\bhref="([^"]+\.(?:m?js))"[^>]*>/g,
  )) {
    references.add(match[1]);
  }

  const files = [];
  const missing = [];
  for (const reference of references) {
    const relativePath = reference.replace(/^\/+/, '');
    const absolute = join(dist, relativePath);
    try {
      if (statSync(absolute).isFile()) {
        files.push(absolute);
      } else {
        missing.push(reference);
      }
    } catch {
      missing.push(reference);
    }
  }
  return { files, missing };
}

function fail(lines) {
  for (const line of lines) console.error(line);
  process.exit(1);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const dist = resolve(options.dist);

  try {
    statSync(join(dist, 'index.html'));
  } catch {
    fail([
      `::error::Budget-Prüfung: ${dist}/index.html fehlt.`,
      'Bitte zuerst `pnpm --filter @nexus/web build` ausführen.',
    ]);
  }

  const jsFiles = listJsFiles(join(dist, 'assets')).sort((a, b) => {
    return statSync(b).size - statSync(a).size;
  });

  if (jsFiles.length === 0) {
    fail([`::error::Budget-Prüfung: keine JS-Chunks in ${dist}/assets gefunden.`]);
  }

  const rows = jsFiles.map((file) => {
    const bytes = statSync(file).size;
    const gz = gzipBytes(file);
    return {
      file,
      name: relative(dist, file),
      bytes,
      gzip: gz,
    };
  });

  const { files: entryFiles, missing } = readEntryFiles(dist);
  if (missing.length > 0) {
    fail([
      '::error::Budget-Prüfung: index.html referenziert fehlende Dateien:',
      ...missing.map((item) => `  - ${item}`),
    ]);
  }
  const entryBytes = entryFiles.reduce((sum, file) => sum + statSync(file).size, 0);
  const entryGzip = entryFiles.reduce((sum, file) => {
    const gz = gzipBytes(file);
    return sum + (gz ?? 0);
  }, 0);

  // ── Tabellarische Ausgabe ────────────────────────────────────────────────
  const nameWidth = Math.max(24, ...rows.map((row) => row.name.length));
  console.log('');
  console.log('Web-Bundle (nach Build)');
  console.log(`  ${padEnd('Chunk', nameWidth)}  ${padStart('kB', 9)}  ${padStart('gzip kB', 9)}`);
  console.log(`  ${'-'.repeat(nameWidth)}  ${'-'.repeat(9)}  ${'-'.repeat(9)}`);
  for (const row of rows) {
    const gz = row.gzip === null ? '—' : toKb(row.gzip).toFixed(1);
    const marker = row.bytes > MAX_CHUNK_BYTES ? '  ✗ über Budget' : '';
    console.log(
      `  ${padEnd(row.name, nameWidth)}  ${padStart(toKb(row.bytes).toFixed(1), 9)}  ${padStart(gz, 9)}${marker}`,
    );
  }
  console.log(`  ${'-'.repeat(nameWidth)}  ${'-'.repeat(9)}  ${'-'.repeat(9)}`);
  console.log(
    `  ${padEnd('Einstieg (index + preload)', nameWidth)}  ${padStart(toKb(entryBytes).toFixed(1), 9)}  ${padStart(toKb(entryGzip).toFixed(1), 9)}`,
  );
  console.log('');

  const violations = [];
  if (entryBytes > MAX_ENTRY_BYTES) {
    violations.push(
      `Einstieg ${toKb(entryBytes).toFixed(1)} kB > Budget ${toKb(MAX_ENTRY_BYTES).toFixed(1)} kB ` +
        `(index.html + modulepreload; ${entryFiles.length} Dateien)`,
    );
  }
  for (const row of rows) {
    if (row.bytes > MAX_CHUNK_BYTES) {
      violations.push(
        `${row.name}: ${toKb(row.bytes).toFixed(1)} kB > Budget ${toKb(MAX_CHUNK_BYTES).toFixed(1)} kB`,
      );
    }
  }

  if (options.webTestSeconds !== null) {
    console.log(
      `Web-Testdauer: ${options.webTestSeconds.toFixed(1)} s ` +
        `(Budget ${MAX_WEB_TEST_SECONDS} s)`,
    );
    if (options.webTestSeconds > MAX_WEB_TEST_SECONDS) {
      violations.push(
        `Web-Testdauer ${options.webTestSeconds.toFixed(1)} s > Budget ${MAX_WEB_TEST_SECONDS} s`,
      );
    }
    console.log('');
  } else {
    console.log('Web-Testdauer: nicht übergeben (--web-test-seconds fehlt) — nur Bundle geprüft.');
    console.log('');
  }

  if (violations.length > 0) {
    fail([
      '::error::Performance-Budget verletzt — der Job schlägt bewusst fehl (keine weiche Warnung):',
      ...violations.map((line) => `  - ${line}`),
      '',
      'Vorgehen: Chunk splitten/lazy laden, Abhängigkeit ersetzen — oder das Budget',
      'in .github/scripts/bundle-budget.mjs begründet anheben (ADR 0006).',
    ]);
  }

  console.log('Performance-Budget eingehalten.');
}

main();
