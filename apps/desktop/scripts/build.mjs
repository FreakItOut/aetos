#!/usr/bin/env node
/**
 * Desktop-Build des Clients.
 *
 * **Release-Builds sind serverneutral:** Es wird keine API-Basis eingebacken
 * (`VITE_API_URL` bleibt leer). Der Client fragt die Server-Adresse beim ersten
 * Start ab (Sperrseite `ServerSetupGate`) und speichert sie nur lokal. Dadurch
 * enthalten die veröffentlichten Artefakte keine Infrastruktur-Angaben des
 * Erstellers. Im gebündelten Tauri-Build läuft die Web-App unter
 * `tauri://localhost`; relative `/api`-Pfade funktionieren dort erst, wenn eine
 * Server-URL gesetzt ist — genau das erzwingt die Sperrseite.
 *
 *   corepack pnpm desktop:build
 *     → lokaler Build gegen http://localhost:8080/api/v1 (nur außerhalb des
 *       Release-Modus, mit deutlicher Warnung)
 *
 *   $env:VITE_API_URL="https://…/api/v1"; corepack pnpm desktop:build
 *     → feste Server-URL einbacken (z. B. für eine eigene, private Auslieferung)
 *
 *   $env:TAURI_RELEASE="1"; corepack pnpm desktop:build
 *     → Release-Build ohne eingebackene URL (Erststart-Eingabe)
 *
 * Zusätzliche Argumente werden an `tauri build` durchgereicht
 * (z. B. `-- --debug --no-bundle`).
 */

import { spawnSync } from 'node:child_process';

const DEFAULT_API_URL = 'http://localhost:8080/api/v1';
const strictRelease = process.env.TAURI_RELEASE === '1' || process.env.NODE_ENV === 'production';

function fail(message) {
  console.error(`\n[desktop:build] ${message}\n`);
  process.exit(1);
}

function isLocalHost(hostname) {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]' ||
    hostname.endsWith('.localhost')
  );
}

const configured = process.env.VITE_API_URL?.trim();

if (!configured) {
  if (strictRelease) {
    // Bewusst KEINE URL setzen: der Client fragt sie beim ersten Start ab.
    delete process.env.VITE_API_URL;
    console.log(
      '[desktop:build] Serverneutraler Release-Build: keine API-Basis eingebacken.\n' +
        '    Der Client fragt die Server-Adresse beim ersten Start ab.',
    );
  } else {
    process.env.VITE_API_URL = DEFAULT_API_URL;
    console.warn(
      `\n[desktop:build] WARNUNG: VITE_API_URL nicht gesetzt — baue mit lokalem Default\n` +
        `    ${DEFAULT_API_URL}\n` +
        `    Ein Release-Build (TAURI_RELEASE=1) ist serverneutral; für eine feste\n` +
        `    Auslieferung VITE_API_URL="https://<host>/api/v1" setzen.\n`,
    );
  }
} else {
  let parsed;
  try {
    parsed = new URL(configured);
  } catch {
    fail(`VITE_API_URL ist keine gültige absolute URL: "${configured}".`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    fail(`VITE_API_URL muss http(s):// verwenden (ist "${parsed.protocol}").`);
  }
  // Die Web-App ruft `${VITE_API_URL}/auth/...` relativ auf → Basis muss auf
  // /api/v1 enden (Trailing Slash wird toleriert), auch im lokalen Modus.
  const apiPath = parsed.pathname.replace(/\/+$/, '');
  if (apiPath !== '/api/v1') {
    fail(
      `VITE_API_URL muss auf /api/v1 enden (ist "${configured}"). ` +
        'Beispiel: VITE_API_URL="https://<host>/api/v1" (lokal: http://localhost:8080/api/v1).',
    );
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    fail('VITE_API_URL darf keine Query/Fragment enthalten.');
  }
  if (strictRelease) {
    if (parsed.protocol !== 'https:') {
      fail('Im Release muss VITE_API_URL https:// verwenden.');
    }
    if (isLocalHost(parsed.hostname)) {
      fail('Im Release darf VITE_API_URL nicht auf localhost zeigen.');
    }
  }
  process.env.VITE_API_URL = configured;
  console.log('[desktop:build] Feste Server-URL eingebacken (aus VITE_API_URL).');
}

console.log(
  '[desktop:build] Hinweis: Die API muss unter derselben erreichbaren Server-URL laufen ' +
    '(PUBLIC_API_URL dient Clients für WS-Ableitung).',
);

const result = spawnSync('tauri', ['build', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: process.env,
  shell: true,
});
if (result.error) fail(`tauri build konnte nicht gestartet werden: ${result.error.message}`);
process.exit(result.status ?? 1);
