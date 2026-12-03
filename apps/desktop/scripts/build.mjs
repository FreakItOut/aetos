#!/usr/bin/env node
/**
 * Desktop-Release-Build mit erzwungener API-Basis-URL.
 *
 * Im gebündelten Tauri-Build läuft die Web-App unter `tauri://localhost` —
 * relative `/api`-Pfade brechen dort. Deshalb wird `VITE_API_URL` (absolut) an
 * den Web-Build (`beforeBuildCommand`) durchgereicht.
 *
 *   corepack pnpm desktop:build
 *     → lokaler Default http://localhost:8080/api/v1 (mit deutlicher Warnung)
 *
 *   $env:VITE_API_URL="https://nexus.example.com/api/v1"; corepack pnpm desktop:build
 *     → Release-URL
 *
 *   $env:TAURI_RELEASE="1"; $env:VITE_API_URL="https://…/api/v1"; corepack pnpm desktop:build
 *     → strikter Release-Modus (ohne echte URL → Fail-fast)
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
let apiUrl;

if (!configured) {
  if (strictRelease) {
    fail(
      'VITE_API_URL fehlt. Im Release (TAURI_RELEASE=1/NODE_ENV=production) ist eine absolute ' +
        'API-Basis Pflicht, z. B. VITE_API_URL="https://nexus.example.com/api/v1".',
    );
  }
  apiUrl = DEFAULT_API_URL;
  console.warn(
    `\n[desktop:build] WARNUNG: VITE_API_URL nicht gesetzt — baue mit lokalem Default\n` +
      `    ${DEFAULT_API_URL}\n` +
      `    Für einen echten Release: VITE_API_URL="https://<host>/api/v1" setzen.\n`,
  );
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
  apiUrl = configured;
}

process.env.VITE_API_URL = apiUrl;
console.log(`[desktop:build] VITE_API_URL=${apiUrl}`);
console.log(
  `[desktop:build] Hinweis: Die API muss unter derselben erreichbaren Server-URL laufen ` +
    `(PUBLIC_API_URL dient Clients für WS-Ableitung).`,
);

const result = spawnSync('tauri', ['build', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: process.env,
  shell: true,
});
if (result.error) fail(`tauri build konnte nicht gestartet werden: ${result.error.message}`);
process.exit(result.status ?? 1);
