/**
 * Web-Push-Registrierung (Browser) für Anruf-Benachrichtigungen.
 *
 * Kein Auto-Prompt: Berechtigung und `pushManager.subscribe` laufen
 * ausschließlich über den Button in den Einstellungen. Nur HTTPS (oder
 * `localhost`) — in der Tauri-App wird die Karte gar nicht gerendert.
 */

export type PushStatus = 'unsupported' | 'insecure' | 'denied' | 'prompt' | 'active' | 'error';

export const PUSH_STATUS_LABEL: Record<PushStatus, string> = {
  unsupported: 'Nicht unterstützt',
  insecure: 'Nur über HTTPS',
  denied: 'Berechtigung fehlt',
  prompt: 'Nicht aktiviert',
  active: 'Aktiv',
  error: 'Fehler',
};

export type PushErrorCode = 'unsupported' | 'insecure' | 'denied' | 'subscribe_failed' | 'api_failed';

export class PushError extends Error {
  readonly code: PushErrorCode;

  constructor(code: PushErrorCode, message: string) {
    super(message);
    this.name = 'PushError';
    this.code = code;
  }
}

export interface PushApi {
  pushPublicKey(): Promise<string>;
  subscribePush(subscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    userAgent?: string | undefined;
  }): Promise<void>;
  unsubscribePush(endpoint: string): Promise<void>;
}

/** Browser-APIs vorhanden und sicherer Kontext? */
export function isPushSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (window.isSecureContext === false) return false;
  return (
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    typeof Notification.requestPermission === 'function'
  );
}

export function isPushInsecure(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext === false;
}

/** VAPID-Key (URL-safe Base64) → Bytes für `applicationServerKey`. */
export function decodeApplicationServerKey(base64: string): Uint8Array<ArrayBuffer> {
  const normalized = base64.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padding = '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(`${normalized}${padding}`);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function currentRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    return (await navigator.serviceWorker.getRegistration()) ?? null;
  } catch {
    return null;
  }
}

async function ensureRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await currentRegistration();
  if (existing !== null) return existing;
  await navigator.serviceWorker.register('/sw.js');
  return navigator.serviceWorker.ready;
}

export async function getPushSubscription(): Promise<PushSubscription | null> {
  const registration = await currentRegistration();
  if (registration === null || registration.pushManager === undefined) return null;
  try {
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/** Aktueller Status für die Einstellungen (ohne Berechtigungs-Prompt). */
export async function detectPushStatus(): Promise<PushStatus> {
  if (isPushInsecure()) return 'insecure';
  if (!isPushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const subscription = await getPushSubscription();
  if (subscription !== null) return 'active';
  return 'prompt';
}

export async function enableWebPush(
  api: PushApi,
  options: { requestPermission?: () => Promise<NotificationPermission> } = {},
): Promise<PushSubscription> {
  if (isPushInsecure()) {
    throw new PushError('insecure', 'Benachrichtigungen benötigen eine HTTPS-Verbindung.');
  }
  if (!isPushSupported()) {
    throw new PushError(
      'unsupported',
      'Dieser Browser unterstützt keine Web-Push-Benachrichtigungen.',
    );
  }

  let permission = Notification.permission;
  if (permission !== 'granted') {
    const request = options.requestPermission ?? (() => Notification.requestPermission());
    permission = await request();
  }
  if (permission !== 'granted') {
    throw new PushError(
      'denied',
      'Die Benachrichtigungs-Berechtigung fehlt. Erlaube sie in den Website-Einstellungen.',
    );
  }

  const registration = await ensureRegistration();
  const manager = registration.pushManager;
  if (manager === undefined) {
    throw new PushError('unsupported', 'Der Browser stellt keinen Push-Dienst bereit.');
  }

  try {
    let subscription = await manager.getSubscription();
    if (subscription === null) {
      const publicKey = await api.pushPublicKey();
      subscription = await manager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeApplicationServerKey(publicKey),
      });
    }

    const json = subscription.toJSON();
    const endpoint = json.endpoint ?? subscription.endpoint;
    const p256dh = json.keys?.p256dh ?? '';
    const auth = json.keys?.auth ?? '';
    if (endpoint === undefined || endpoint === '' || p256dh === '' || auth === '') {
      throw new PushError('subscribe_failed', 'Push-Abonnement ist unvollständig.');
    }

    try {
      await api.subscribePush({
        endpoint,
        keys: { p256dh, auth },
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
      });
    } catch (cause) {
      throw new PushError(
        'api_failed',
        cause instanceof Error && cause.message.trim() !== ''
          ? cause.message
          : 'Abonnement konnte nicht am Server gespeichert werden.',
      );
    }
    return subscription;
  } catch (cause) {
    if (cause instanceof PushError) throw cause;
    throw new PushError(
      'subscribe_failed',
      cause instanceof Error && cause.message.trim() !== ''
        ? cause.message
        : 'Push-Abonnement konnte nicht angelegt werden.',
    );
  }
}

export async function disableWebPush(api: PushApi): Promise<void> {
  const subscription = await getPushSubscription();
  if (subscription === null) return;

  const endpoint = subscription.endpoint;
  let apiError: unknown = null;
  try {
    await api.unsubscribePush(endpoint);
  } catch (cause) {
    apiError = cause;
  }
  try {
    await subscription.unsubscribe();
  } catch {
    // Lokal ist der Dienst ohnehin nicht mehr nutzbar.
  }
  if (apiError !== null) {
    throw new PushError(
      'api_failed',
      apiError instanceof Error && apiError.message.trim() !== ''
        ? apiError.message
        : 'Abonnement konnte am Server nicht entfernt werden.',
    );
  }
}
