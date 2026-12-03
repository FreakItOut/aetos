import { ApiClient } from '@nexus/sdk';
import type { DevicePlatform } from '@nexus/protocol';
import { getOrCreateInstallId } from './install';
import { getServerUrl, SERVER_CHANGED_EVENT } from './server-url';

/** Tauri injiziert `__TAURI_INTERNALS__` in die WebView. */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * API-Basis-URL (pure, testbar):
 *  - Dev: relativer Pfad → Vite-Proxy übernimmt (`/api/v1`).
 *  - Tauri-Release (`tauri://localhost`): absolute URL nötig, aus
 *    `VITE_API_URL` (Build-Zeit), sonst lokaler Default.
 *  - Normales Web (Prod): relativ (gleiche Origin).
 */
export function resolveApiBaseUrl(input: {
  isTauri: boolean;
  isDev: boolean;
  envUrl?: string | undefined;
}): string {
  if (input.isDev) return '/api/v1';
  if (input.isTauri) {
    const configured = input.envUrl !== undefined && input.envUrl.trim() !== '' ? input.envUrl.trim() : undefined;
    return configured ?? 'http://localhost:8080/api/v1';
  }
  return '/api/v1';
}

/**
 * Detect the runtime platform so the API can group sessions per device.
 * Tauri injects `__TAURI_INTERNALS__` into the webview.
 */
function detectPlatform(): DevicePlatform {
  if (isTauriRuntime()) {
    const ua = navigator.userAgent.toLowerCase();
    if (ua.includes('windows')) return 'windows';
    if (ua.includes('mac os')) return 'macos';
    if (ua.includes('linux')) return 'linux';
    return 'unknown';
  }
  return 'web';
}

function guessDeviceName(): string {
  const ua = navigator.userAgent;
  const platform = detectPlatform();
  if (platform === 'web') {
    if (ua.includes('Firefox/')) return 'Firefox (Web)';
    if (ua.includes('Edg/')) return 'Edge (Web)';
    if (ua.includes('Chrome/')) return 'Chrome (Web)';
    if (ua.includes('Safari/')) return 'Safari (Web)';
    return 'Web-Browser';
  }
  if (platform === 'windows') return 'Windows-App';
  if (platform === 'macos') return 'macOS-App';
  if (platform === 'linux') return 'Linux-App';
  return 'Nexus-Client';
}

type ApiClientOptionsArg = ConstructorParameters<typeof ApiClient>[0];

/**
 * Optionen des gemeinsamen Clients. `deviceInstallId` unterscheidet gleiche
 * Gerätenamen/Plattformen (mehrere Browser-Instanzen) serverseitig.
 *
 * Die Basis-URL kommt aus der Laufzeit-Auswahl (`server-url.ts`): gespeicherte
 * Server-URL → Build-Default `VITE_API_URL` → same-origin `/api/v1`.
 */
export function apiClientOptions(): ApiClientOptionsArg & { deviceInstallId: string } {
  return {
    baseUrl: getServerUrl(),
    deviceName: guessDeviceName(),
    devicePlatform: detectPlatform(),
    deviceInstallId: getOrCreateInstallId(),
    onSessionExpired: () => {
      window.dispatchEvent(new Event('nexus:session-expired'));
    },
  };
}

/**
 * Erzeugt den gemeinsamen Client. Injizierbarer Konstruktor für Tests.
 */
export function createApiClient(
  ApiClientCtor: typeof ApiClient = ApiClient,
): ApiClient {
  return new ApiClientCtor(apiClientOptions());
}

/**
 * Ein gemeinsamer ApiClient pro Tab/App-Instanz.
 * Der Access-Token lebt nur im Speicher; Refresh läuft über das
 * HttpOnly-Cookie. Bei endgültigem Ablauf informieren wir die UI.
 *
 * `let`: Beim Serverwechsel wird der Client neu erzeugt (Live-Binding, alle
 * Importeure sehen die neue Instanz). Der In-Memory-Token gehört zum alten
 * Server, daher lädt die UI nach dem Wechsel bewusst neu.
 */
export let apiClient = createApiClient();

/** Erzeugt den gemeinsamen Client neu (z. B. nach Serverwechsel). */
export function reinitializeApiClient(): ApiClient {
  apiClient = createApiClient();
  return apiClient;
}

if (typeof window !== 'undefined') {
  window.addEventListener(SERVER_CHANGED_EVENT, () => {
    reinitializeApiClient();
  });
}

export const SESSION_EXPIRED_EVENT = 'nexus:session-expired';
