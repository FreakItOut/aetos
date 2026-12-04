/*!
 * FreakItOut Service Worker — App-Shell network-first.
 *
 * Bewusst NIE cachen:
 *  - /api/** (Ciphertext, Auth, Uploads)
 *  - /ws (WebSocket läuft nicht über fetch, aber defensiv)
 *  - /rtc/** (geheime Call-Tokens)
 *  - Audio/Video/Range-Requests (Media-Streams)
 *
 * Registrierung nur im Production-Build (siehe src/lib/pwa.ts).
 */

const CACHE_VERSION = 'freakitout-shell-v2';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/offline.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/logo.svg',
  '/logo-full.svg',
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

// ── Web Push (Anrufe) ─────────────────────────────────────────────────────
// Reine Helfer sind unten über `self.__nexusPush` exportiert und werden in
// `apps/web/test/sw.test.ts` direkt gegen diese Datei getestet.

function normalizePushPayload(payload) {
  let record = {};
  if (payload && typeof payload === 'object') {
    record = payload;
  } else if (typeof payload === 'string' && payload.trim() !== '') {
    try {
      record = JSON.parse(payload);
    } catch {
      record = { body: payload };
    }
  }
  if (!record || typeof record !== 'object') record = {};

  const title =
    typeof record.title === 'string' && record.title.trim() !== ''
      ? record.title
      : 'FreakItOut';
  const body = typeof record.body === 'string' ? record.body : '';
  const tag = typeof record.tag === 'string' && record.tag.trim() !== '' ? record.tag : 'nexus';
  const data = record.data && typeof record.data === 'object' ? record.data : {};

  return {
    title,
    options: {
      body,
      tag,
      data,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      renotify: tag.indexOf('call-') === 0,
    },
  };
}

async function presentPushNotification(registration, payload) {
  const normalized = normalizePushPayload(payload);
  await registration.showNotification(normalized.title, normalized.options);
  return normalized;
}

async function handleNotificationClick(notification, clients) {
  const data = notification && notification.data ? notification.data : {};
  const message = { type: 'notification-click', data };
  let windows = [];
  try {
    windows = await clients.matchAll({ type: 'window', includeUncontrolled: true });
  } catch {
    windows = [];
  }

  const existing = windows.find((client) => typeof client.focus === 'function') || windows[0];
  if (existing) {
    try {
      await existing.focus();
    } catch {
      // Fokus ist optional; postMessage funktioniert trotzdem.
    }
    existing.postMessage(message);
    return 'focused';
  }

  const opened = await clients.openWindow('/');
  if (opened) {
    try {
      opened.postMessage(message);
    } catch {
      // Der frisch geöffnete Client hört evtl. noch nicht zu.
    }
    return 'opened';
  }
  return 'none';
}

self.__nexusPush = {
  normalizePushPayload,
  presentPushNotification,
  handleNotificationClick,
};

self.addEventListener('push', (event) => {
  let payload = null;
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = event.data.text();
    }
  }
  event.waitUntil(presentPushNotification(self.registration, payload));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(handleNotificationClick(event.notification, self.clients));
});
