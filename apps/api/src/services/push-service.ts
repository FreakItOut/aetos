import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { ErrorCodes } from '@nexus/protocol';
import type { Db } from '../db/client';
import { appSettings, pushSubscriptions } from '../db/schema';
import { ApiError } from '../lib/errors';

/** Beide Keys in einem Eintrag: atomar, auch bei parallelen API-Instanzen. */
const VAPID_SETTING = 'push.vapid';

/** Minimaler Ausschnitt des `web-push`-Moduls (optional, dynamisch geladen). */
export interface WebPushLike {
  generateVAPIDKeys(): { publicKey: string; privateKey: string };
  setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
  sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options?: { TTL?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high' },
  ): Promise<unknown>;
}

export interface PushSubscriptionRecord {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushStore {
  getSetting(key: string): Promise<unknown>;
  /** Setzt nur, wenn der Schlüssel fehlt (race-sicher beim Key-Erzeugen). */
  setSettingIfAbsent(key: string, value: unknown): Promise<void>;
  setSetting(key: string, value: unknown): Promise<void>;
  upsertSubscription(input: {
    userId: string;
    deviceId: string | null;
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent: string | null;
  }): Promise<void>;
  deleteSubscription(userId: string, endpoint: string): Promise<boolean>;
  deleteById(id: string): Promise<void>;
  markUsed(id: string): Promise<void>;
  incrementFailure(id: string): Promise<void>;
  listForUsers(
    userIds: string[],
    excludeDeviceId: string | null,
  ): Promise<PushSubscriptionRecord[]>;
}

export interface NotifyCallInput {
  callId: string;
  conversationId: string;
  conversationTitle: string | null;
  recipientUserIds: string[];
  excludeDeviceId: string | null;
}

export interface NotifyNewDeviceInput {
  userId: string;
  /** Das neue Gerät selbst erhält keinen Push. */
  deviceId: string;
  deviceName: string;
  platform: string;
}

export interface PushDeps {
  store: PushStore;
  keyConfig: {
    vapidPublicKey: string | undefined;
    vapidPrivateKey: string | undefined;
    subject: string;
  };
  log?: { warn: (obj: unknown, msg?: string) => void };
  /** Testbar: liefert das `web-push`-Modul oder null, wenn nicht verfügbar. */
  webPushLoader?: () => Promise<WebPushLike | null>;
}

/**
 * Web Push für Anruf-Benachrichtigungen.
 *
 * Fehlt `web-push` oder eine gültige VAPID-Konfiguration, bleibt der Service
 * deaktiviert; die Push-Endpunkte antworten dann mit 503, der Rest der API
 * funktioniert unverändert. VAPID-Keys werden niemals geloggt.
 */
export class PushService {
  #webpush: WebPushLike | null = null;
  #publicKey: string | null = null;

  constructor(private readonly deps: PushDeps) {}

  get isConfigured(): boolean {
    return this.#webpush !== null && this.#publicKey !== null;
  }

  get publicKey(): string | null {
    return this.#publicKey;
  }

  /**
   * Lädt `web-push`, ermittelt die VAPID-Keys (Env → app_settings → neu
   * erzeugen) und registriert sie. Fehler deaktivieren Push nur, sie brechen
   * den Serverstart nicht ab.
   */
  async initialize(): Promise<void> {
    const loader = this.deps.webPushLoader ?? loadWebPushModule;
    let webpush: WebPushLike | null;
    try {
      webpush = await loader();
    } catch {
      webpush = null;
    }
    if (!webpush) {
      this.deps.log?.warn(
        {},
        'web-push nicht verfügbar — Push-Benachrichtigungen sind deaktiviert.',
      );
      return;
    }

    try {
      const resolved = await this.resolveKeys(webpush);
      if (!resolved) {
        this.deps.log?.warn(
          {},
          'VAPID-Konfiguration unvollständig — Push-Benachrichtigungen sind deaktiviert.',
        );
        return;
      }
      webpush.setVapidDetails(this.deps.keyConfig.subject, resolved.publicKey, resolved.privateKey);
      this.#webpush = webpush;
      this.#publicKey = resolved.publicKey;
    } catch {
      // Bewusst ohne Fehlerobjekt/Keys: VAPID-Material darf nie im Log landen.
      this.deps.log?.warn({}, 'VAPID-Initialisierung fehlgeschlagen — Push deaktiviert.');
    }
  }

  async subscribe(input: {
    userId: string;
    deviceId: string | null;
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent?: string;
  }): Promise<void> {
    this.requireConfigured();
    await this.deps.store.upsertSubscription({
      userId: input.userId,
      deviceId: input.deviceId,
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
      userAgent: input.userAgent ?? null,
    });
  }

  async unsubscribe(userId: string, endpoint: string): Promise<boolean> {
    this.requireConfigured();
    return this.deps.store.deleteSubscription(userId, endpoint);
  }

  /** Sendet eine Anruf-Benachrichtigung; fehlende Konfiguration = No-op. */
  async notifyCall(input: NotifyCallInput): Promise<void> {
    const webpush = this.#webpush;
    if (!webpush || input.recipientUserIds.length === 0) return;

    const subscriptions = await this.deps.store.listForUsers(
      input.recipientUserIds,
      input.excludeDeviceId,
    );
    if (subscriptions.length === 0) return;

    const payload = JSON.stringify({
      title: 'Eingehender Anruf',
      body: input.conversationTitle?.trim() || 'Neuer Anruf',
      tag: `call-${input.callId}`,
      data: {
        type: 'call',
        callId: input.callId,
        conversationId: input.conversationId,
      },
    });

    for (const subscription of subscriptions) {
      try {
        await webpush.sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          },
          payload,
          { TTL: 60, urgency: 'high' },
        );
        await this.deps.store.markUsed(subscription.id);
      } catch (error) {
        const statusCode = (error as { statusCode?: unknown }).statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await this.deps.store.deleteById(subscription.id);
          continue;
        }
        await this.deps.store.incrementFailure(subscription.id);
        // Kein Endpoint/Key im Log — nur der Statuscode.
        this.deps.log?.warn(
          { statusCode: typeof statusCode === 'number' ? statusCode : undefined },
          'Web-Push-Zustellung fehlgeschlagen',
        );
      }
    }
  }

  /**
   * Sicherheits-Hinweis: Ein neues Gerät hat sich angemeldet. Sendet an alle
   * Push-Abonnements des Nutzers außer dem neuen Gerät. Fehlende Konfiguration
   * ist ein No-op; Fehler werden pro Abonnement geschluckt (blockieren nie den
   * Login).
   */
  async notifyNewDevice(input: NotifyNewDeviceInput): Promise<void> {
    const webpush = this.#webpush;
    if (!webpush) return;

    const subscriptions = await this.deps.store.listForUsers([input.userId], input.deviceId);
    if (subscriptions.length === 0) return;

    const body = input.platform ? `${input.deviceName} (${input.platform})` : input.deviceName;
    const payload = JSON.stringify({
      title: 'Neues Gerät angemeldet',
      body,
      tag: `device-${input.deviceId}`,
      data: { type: 'device' },
    });

    for (const subscription of subscriptions) {
      try {
        await webpush.sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          },
          payload,
          { TTL: 3600, urgency: 'normal' },
        );
        await this.deps.store.markUsed(subscription.id);
      } catch (error) {
        const statusCode = (error as { statusCode?: unknown }).statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await this.deps.store.deleteById(subscription.id);
          continue;
        }
        await this.deps.store.incrementFailure(subscription.id);
        this.deps.log?.warn(
          { statusCode: typeof statusCode === 'number' ? statusCode : undefined },
          'Web-Push-Zustellung (Neues Gerät) fehlgeschlagen',
        );
      }
    }
  }

  // ── Intern ─────────────────────────────────────────────────────────────
  requireConfigured(): void {
    if (!this.isConfigured) {
      throw new ApiError(
        ErrorCodes.SERVICE_UNAVAILABLE,
        503,
        'Web Push ist auf diesem Server nicht konfiguriert.',
      );
    }
  }

  /** Liefert den VAPID-Public-Key oder wirft 503. */
  requirePublicKey(): string {
    this.requireConfigured();
    if (!this.#publicKey) {
      throw new ApiError(
        ErrorCodes.SERVICE_UNAVAILABLE,
        503,
        'Web Push ist auf diesem Server nicht konfiguriert.',
      );
    }
    return this.#publicKey;
  }

  async resolveKeys(
    webpush: WebPushLike,
  ): Promise<{ publicKey: string; privateKey: string } | null> {
    const envPublic = this.deps.keyConfig.vapidPublicKey;
    const envPrivate = this.deps.keyConfig.vapidPrivateKey;
    if (envPublic && envPrivate) return { publicKey: envPublic, privateKey: envPrivate };

    const stored = toVapidPair(await this.deps.store.getSetting(VAPID_SETTING));
    if (stored) return stored;

    const generated = webpush.generateVAPIDKeys();
    // Erste Instanz gewinnt; eine parallel gestartete liest deren Keys danach.
    await this.deps.store.setSettingIfAbsent(VAPID_SETTING, generated);
    return toVapidPair(await this.deps.store.getSetting(VAPID_SETTING)) ?? generated;
  }
}

function toVapidPair(value: unknown): { publicKey: string; privateKey: string } | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as { publicKey?: unknown; privateKey?: unknown };
  if (typeof record.publicKey !== 'string' || typeof record.privateKey !== 'string') return null;
  return { publicKey: record.publicKey, privateKey: record.privateKey };
}

async function loadWebPushModule(): Promise<WebPushLike | null> {
  try {
    const moduleId = 'web-push';
    const loaded = (await import(moduleId)) as unknown as {
      default?: WebPushLike;
    } & Partial<WebPushLike>;
    const candidate = loaded.default ?? loaded;
    if (
      typeof candidate.generateVAPIDKeys !== 'function' ||
      typeof candidate.setVapidDetails !== 'function' ||
      typeof candidate.sendNotification !== 'function'
    ) {
      return null;
    }
    return candidate as WebPushLike;
  } catch {
    return null;
  }
}

// ── Drizzle-Implementierung ───────────────────────────────────────────────

export class DrizzlePushStore implements PushStore {
  constructor(private readonly db: Db) {}

  async getSetting(key: string): Promise<unknown> {
    const [row] = await this.db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, key))
      .limit(1);
    return row?.value ?? null;
  }

  async setSettingIfAbsent(key: string, value: unknown): Promise<void> {
    await this.db
      .insert(appSettings)
      .values({ key, value, updatedAt: new Date() })
      .onConflictDoNothing({ target: appSettings.key });
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    const now = new Date();
    await this.db
      .insert(appSettings)
      .values({ key, value, updatedAt: now })
      .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: now } });
  }

  async upsertSubscription(input: {
    userId: string;
    deviceId: string | null;
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent: string | null;
  }): Promise<void> {
    const now = new Date();
    await this.db
      .insert(pushSubscriptions)
      .values({
        userId: input.userId,
        deviceId: input.deviceId,
        endpoint: input.endpoint,
        p256dh: input.p256dh,
        auth: input.auth,
        userAgent: input.userAgent,
        lastUsedAt: now,
      })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: {
          userId: input.userId,
          deviceId: input.deviceId,
          p256dh: input.p256dh,
          auth: input.auth,
          userAgent: input.userAgent,
          lastUsedAt: now,
          failureCount: 0,
        },
      });
  }

  async deleteSubscription(userId: string, endpoint: string): Promise<boolean> {
    const deleted = await this.db
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
      .returning({ id: pushSubscriptions.id });
    return deleted.length > 0;
  }

  async deleteById(id: string): Promise<void> {
    await this.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, id));
  }

  async markUsed(id: string): Promise<void> {
    await this.db
      .update(pushSubscriptions)
      .set({ lastUsedAt: new Date(), failureCount: 0 })
      .where(eq(pushSubscriptions.id, id));
  }

  async incrementFailure(id: string): Promise<void> {
    await this.db
      .update(pushSubscriptions)
      .set({ failureCount: sql`${pushSubscriptions.failureCount} + 1` })
      .where(eq(pushSubscriptions.id, id));
  }

  async listForUsers(
    userIds: string[],
    excludeDeviceId: string | null,
  ): Promise<PushSubscriptionRecord[]> {
    if (userIds.length === 0) return [];
    const deviceFilter = excludeDeviceId
      ? or(isNull(pushSubscriptions.deviceId), ne(pushSubscriptions.deviceId, excludeDeviceId))
      : undefined;
    const rows = await this.db
      .select({
        id: pushSubscriptions.id,
        endpoint: pushSubscriptions.endpoint,
        p256dh: pushSubscriptions.p256dh,
        auth: pushSubscriptions.auth,
      })
      .from(pushSubscriptions)
      .where(and(inArray(pushSubscriptions.userId, userIds), deviceFilter));
    return rows;
  }
}
