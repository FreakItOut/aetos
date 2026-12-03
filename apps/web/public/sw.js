/*!
 * Nexus Service Worker — App-Shell network-first.
 *
 * Bewusst NIE cachen:
 *  - /api/** (Ciphertext, Auth, Uploads)
 *  - /ws (WebSocket läuft nicht über fetch, aber defensiv)
 *  - /rtc/** (geheime Call-Tokens)
 *  - Audio/Video/Range-Requests (Media-Streams)
 *
 * Registrierung nur im Production-Build (siehe src/lib/pwa.ts).
 */

const CACHE_VERSION = 'nexus-shell-v1';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/offline.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

function isBypassed(url) {
  return (
    url.pathname === '/ws' ||
    url.pathname.startsWith('/ws/') ||
    url.pathname === '/rtc' ||
    url.pathname.startsWith('/rtc/') ||
    url.pathname === '/api' ||
    url.pathname.startsWith('/api/')
  );
}

function isMediaRequest(request, url) {
  if (request.headers.has('range')) return true;
  if (request.destination === 'audio' || request.destination === 'video') return true;
  return /\.(mp4|webm|ogg|ogv|mp3|m4a|wav|mov|m3u8|mpd|ts)$/i.test(url.pathname);
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (isBypassed(url) || isMediaRequest(request, url)) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }
  event.respondWith(networkFirstAsset(request));
});

async function networkFirstNavigation(request) {
  const cache = await caches.open(CACHE_VERSION);
  try {
    const response = await fetch(request);
    if (response.ok) {
      // Aktuelle Shell unter der angefragten URL und als index.html ablegen.
      void cache.put(request, response.clone());
      void cache.put('/index.html', response.clone());
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    const shell = await cache.match('/index.html');
    if (shell) return shell;
    const offline = await cache.match('/offline.html');
    return offline ?? Response.error();
  }
}

async function networkFirstAsset(request) {
  const cache = await caches.open(CACHE_VERSION);
  try {
    const response = await fetch(request);
    if (response.ok) void cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    return Response.error();
  }
}
