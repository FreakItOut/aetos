/**
 * Laufzeit-Server-URL des Clients.
 *
 * Ein Client kann gegen einen beliebigen selbst gehosteten Nexus-Server laufen.
 * Die Auswahl liegt in `localStorage` und überlebt Reloads; sie gilt für Web und
 * Desktop gleichermaßen.
 *
 * Regeln:
 *  - `https://host` und `https://host/api/v1` sind beide erlaubt; intern wird
 *    immer auf `…/api/v1` normalisiert.
 *  - `http` ist nur für Loopback-Hosts erlaubt (lokale Entwicklung).
 *  - Ohne gespeicherte URL gilt der Build-Default `VITE_API_URL`, sonst
 *    same-origin `/api/v1` (Web-App wird vom Server selbst ausgeliefert).
 */

export const SERVER_URL_STORAGE_KEY = 'nexus.server.url';
export const SERVER_CHANGED_EVENT = 'nexus:server-changed';

const API_SUFFIX = '/api/v1';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function isLocalHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname.toLowerCase());
}

/**
 * Normalisiert eine Server-Eingabe auf `https?://host[:port][/pfad]/api/v1`.
 * Gibt `null` zurück, wenn die Eingabe keine gültige http(s)-URL ist.
 */
export function normalizeServerUrl(input: string): string | null {
  const raw = input.trim();
  if (raw === '') return null;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.hostname === '') return null;
  if (parsed.protocol === 'http:' && !isLocalHost(parsed.hostname)) return null;
  // Keine eingebetteten Credentials in der Server-URL.
  if (parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.search !== '' || parsed.hash !== '') return null;

  const path = parsed.pathname.replace(/\/+$/, '');
  let basePath: string;
  if (path === '' || path === '/') {
    basePath = API_SUFFIX;
  } else if (path === API_SUFFIX) {
    basePath = API_SUFFIX;
  } else {
    basePath = `${path}${API_SUFFIX}`;
  }

  return `${parsed.origin}${basePath}`;
}

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Gespeicherte, normalisierte Server-URL oder `null`. */
export function getStoredServerUrl(): string | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(SERVER_URL_STORAGE_KEY);
    if (raw === null) return null;
    return normalizeServerUrl(raw);
  } catch {
    return null;
  }
}

/** Build-Default aus `VITE_API_URL` (absolute URL oder relativer Pfad). */
export function getBuildDefaultServerUrl(): string | null {
  const envUrl = import.meta.env.VITE_API_URL;
  if (typeof envUrl !== 'string' || envUrl.trim() === '') return null;
  const raw = envUrl.trim();
  if (raw.startsWith('/')) {
    const trimmed = raw.replace(/\/+$/, '');
    return trimmed === '' ? '/' : trimmed;
  }
  return normalizeServerUrl(raw);
}

export type ServerUrlSource = 'stored' | 'build' | 'same-origin';

export function getServerUrlSource(): ServerUrlSource {
  if (getStoredServerUrl() !== null) return 'stored';
  if (getBuildDefaultServerUrl() !== null) return 'build';
  return 'same-origin';
}

/**
 * Läuft der Code in einer Tauri-WebView? Bewusst lokal gehalten (wie
 * `isDesktopClient()` in `lib/desktopSettings.ts`), damit `server-url.ts` nicht
 * von `lib/client.ts` importiert und kein Zirkularimport entsteht.
 */
function isDesktopRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
}

/**
 * Muss der Nutzer beim Start zuerst einen Server auswählen?
 *
 * Desktop-Release ohne eingebackene Server-URL (`VITE_API_URL`) und ohne
 * gespeicherte Auswahl → Erststart-Einrichtung über die Sperrseite. Die
 * Web-App wird vom Server selbst ausgeliefert und bleibt same-origin — sie
 * braucht keine Einrichtung, Dev ebenso wenig.
 */
export function isServerSetupRequired(): boolean {
  if (!isDesktopRuntime()) return false;
  if (import.meta.env.DEV) return false;
  if (getStoredServerUrl() !== null) return false;
  if (getBuildDefaultServerUrl() !== null) return false;
  return true;
}

/**
 * Ist bereits eine Server-Adresse konfiguriert?
 *
 * Für den Onboarding-Stepper auf den Auth-Seiten: Schritt 1 gilt nur dann als
 * erledigt, wenn der Client tatsächlich ein Ziel hat — gespeicherte Auswahl,
 * Build-Default oder die Web-App same-origin. Ein Desktop-Client ohne beides
 * (Sperrseite aktiv) bleibt bei Schritt 1 offen.
 */
export function isServerConfigured(): boolean {
  if (import.meta.env.DEV) return true;
  if (getStoredServerUrl() !== null) return true;
  if (getBuildDefaultServerUrl() !== null) return true;
  return !isDesktopRuntime();
}

/**
 * Effektive API-Basis-URL: gespeichert → Build-Default → same-origin.
 * Kann ein relativer Pfad (`/api/v1`) sein.
 */
export function getServerUrl(): string {
  return getStoredServerUrl() ?? getBuildDefaultServerUrl() ?? API_SUFFIX;
}

function dispatchServerChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(SERVER_CHANGED_EVENT));
}

/**
 * Speichert eine Server-URL (normalisiert) und informiert die App.
 * Ungültige Eingaben werden ignoriert, damit nie eine kaputte Basis persistiert.
 */
export function setServerUrl(url: string): void {
  const normalized = normalizeServerUrl(url);
  if (normalized === null) return;
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(SERVER_URL_STORAGE_KEY, normalized);
  } catch {
    return;
  }
  dispatchServerChanged();
}

/** Entfernt die gespeicherte Auswahl (zurück zum Build-Default). */
export function clearServerUrl(): void {
  const storage = getStorage();
  if (storage) {
    try {
      storage.removeItem(SERVER_URL_STORAGE_KEY);
    } catch {
      // Speicher nicht verfügbar → nichts zu löschen.
    }
  }
  dispatchServerChanged();
}

/**
 * Health-Endpoint zum Testen. Die API liefert `/healthz` an der Server-Wurzel,
 * nicht unter `/api/v1`; ein etwaiger Pfad-Präfix vor `/api/v1` bleibt erhalten.
 */
export function healthCheckUrl(serverUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(
      serverUrl,
      typeof window !== 'undefined' ? window.location.origin : 'http://localhost',
    );
  } catch {
    return '/healthz';
  }
  const path = parsed.pathname.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
  return `${parsed.origin}${path}/healthz`;
}

/** Absolute Anzeige-URL auch für den relativen same-origin-Fall. */
export function displayServerUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (typeof window === 'undefined') return url;
  try {
    return new URL(url, window.location.origin).toString();
  } catch {
    return url;
  }
}
