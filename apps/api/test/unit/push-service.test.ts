import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  PushService,
  type PushStore,
  type PushSubscriptionRecord,
  type WebPushLike,
} from '../../src/services/push-service';

interface StoredSubscription extends PushSubscriptionRecord {
  userId: string;
  deviceId: string | null;
  userAgent: string | null;
  failureCount: number;
  lastUsedAt: Date | null;
}

class MemoryPushStore implements PushStore {
  readonly settings = new Map<string, unknown>();
  readonly subscriptions = new Map<string, StoredSubscription>();
  readonly deletions: string[] = [];
  readonly failures: string[] = [];

  async getSetting(key: string): Promise<unknown> {
    return this.settings.get(key) ?? null;
  }

  async setSettingIfAbsent(key: string, value: unknown): Promise<void> {
    if (!this.settings.has(key)) this.settings.set(key, value);
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    this.settings.set(key, value);
  }

  async upsertSubscription(input: {
    userId: string;
    deviceId: string | null;
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent: string | null;
  }): Promise<void> {
    const existing = [...this.subscriptions.values()].find(
      (subscription) => subscription.endpoint === input.endpoint,
    );
    const record: StoredSubscription = {
      id: existing?.id ?? randomUUID(),
      userId: input.userId,
      deviceId: input.deviceId,
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
      userAgent: input.userAgent,
      failureCount: 0,
      lastUsedAt: new Date(),
    };
    this.subscriptions.set(record.id, record);
  }

  async deleteSubscription(userId: string, endpoint: string): Promise<boolean> {
    const match = [...this.subscriptions.values()].find(
      (subscription) => subscription.userId === userId && subscription.endpoint === endpoint,
    );
    if (!match) return false;
    this.subscriptions.delete(match.id);
    return true;
  }

  async deleteById(id: string): Promise<void> {
    this.deletions.push(id);
    this.subscriptions.delete(id);
  }

  async markUsed(id: string): Promise<void> {
    const existing = this.subscriptions.get(id);
    if (existing) existing.lastUsedAt = new Date();
  }

  async incrementFailure(id: string): Promise<void> {
    this.failures.push(id);
    const existing = this.subscriptions.get(id);
    if (existing) existing.failureCount += 1;
  }

  async listForUsers(
    userIds: string[],
    excludeDeviceId: string | null,
  ): Promise<PushSubscriptionRecord[]> {
    return [...this.subscriptions.values()]
      .filter((subscription) => userIds.includes(subscription.userId))
      .filter(
        (subscription) =>
          !excludeDeviceId ||
          subscription.deviceId === null ||
          subscription.deviceId !== excludeDeviceId,
      )
      .map((subscription) => ({
        id: subscription.id,
        endpoint: subscription.endpoint,
        p256dh: subscription.p256dh,
        auth: subscription.auth,
      }));
  }
}

interface SentNotification {
  endpoint: string;
  payload: string;
  options: unknown;
}

class FakeWebPush implements WebPushLike {
  readonly sent: SentNotification[] = [];
  readonly errors = new Map<string, { statusCode: number }>();
  generated = 0;
  vapid: { subject: string; publicKey: string; privateKey: string } | null = null;

  generateVAPIDKeys(): { publicKey: string; privateKey: string } {
    this.generated += 1;
    return { publicKey: 'generated-public-key', privateKey: 'generated-private-key' };
  }

  setVapidDetails(subject: string, publicKey: string, privateKey: string): void {
    this.vapid = { subject, publicKey, privateKey };
  }

  async sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options?: { TTL?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high' },
  ): Promise<unknown> {
    const failure = this.errors.get(subscription.endpoint);
    if (failure) throw failure;
    this.sent.push({ endpoint: subscription.endpoint, payload, options });
    return undefined;
  }
}

function createService(options: {
  store?: MemoryPushStore;
  webpush?: FakeWebPush | null;
  publicKey?: string;
  privateKey?: string;
  logs?: string[];
}): { service: PushService; store: MemoryPushStore; webpush: FakeWebPush | null } {
  const store = options.store ?? new MemoryPushStore();
  const webpush = options.webpush === undefined ? new FakeWebPush() : options.webpush;
  const service = new PushService({
    store,
    keyConfig: {
      vapidPublicKey: options.publicKey,
      vapidPrivateKey: options.privateKey,
      subject: 'mailto:test@example.invalid',
    },
    log: {
      warn: (obj) => {
        options.logs?.push(JSON.stringify(obj));
      },
    },
    webPushLoader: async () => webpush,
  });
  return { service, store, webpush };
}

describe('PushService', () => {
  it('generiert fehlende VAPID-Keys einmalig und persistiert sie (ohne Log der Keys)', async () => {
    const logs: string[] = [];
    const { service, store, webpush } = createService({ logs });

    await service.initialize();

    expect(service.isConfigured).toBe(true);
    expect(service.publicKey).toBe('generated-public-key');
    expect(webpush?.generated).toBe(1);
    expect(store.settings.get('push.vapid')).toEqual({
      publicKey: 'generated-public-key',
      privateKey: 'generated-private-key',
    });
    expect(logs.join(' ')).not.toContain('generated-private-key');

    // Zweiter Start nutzt die gespeicherten Keys und generiert nicht erneut.
    const second = new PushService({
      store,
      keyConfig: {
        vapidPublicKey: undefined,
        vapidPrivateKey: undefined,
        subject: 'mailto:test@example.invalid',
      },
      webPushLoader: async () => new FakeWebPush(),
    });
    await second.initialize();
    expect(second.publicKey).toBe('generated-public-key');
  });

  it('bevorzugt Keys aus der Umgebung', async () => {
    const { service, store, webpush } = createService({
      publicKey: 'env-public',
      privateKey: 'env-private',
    });

    await service.initialize();

    expect(service.publicKey).toBe('env-public');
    expect(webpush?.vapid).toMatchObject({ publicKey: 'env-public', privateKey: 'env-private' });
    expect(store.settings.size).toBe(0);
  });

  it('überspringt den Versand, solange keine Keys initialisiert sind', async () => {
    const { service, webpush } = createService({});
    await service.notifyCall({
      callId: randomUUID(),
      conversationId: randomUUID(),
      conversationTitle: 'Chat',
      recipientUserIds: [randomUUID()],
      excludeDeviceId: null,
    });
    expect(webpush?.sent).toHaveLength(0);
  });

  it('ist ohne web-push sauber deaktiviert und überspringt den Versand', async () => {
    const { service } = createService({ webpush: null });

    await service.initialize();

    expect(service.isConfigured).toBe(false);
    expect(service.publicKey).toBeNull();
    await expect(
      service.notifyCall({
        callId: randomUUID(),
        conversationId: randomUUID(),
        conversationTitle: 'Chat',
        recipientUserIds: [randomUUID()],
        excludeDeviceId: null,
      }),
    ).resolves.toBeUndefined();
    expect(() => service.requirePublicKey()).toThrowError(/nicht konfiguriert/);
  });

  it('registriert und entfernt Abonnements pro Nutzer', async () => {
    const { service, store } = createService({ publicKey: 'pub', privateKey: 'priv' });
    await service.initialize();
    const userId = randomUUID();

    await service.subscribe({
      userId,
      deviceId: randomUUID(),
      endpoint: 'https://push.example/sub',
      p256dh: 'p256dh-key',
      auth: 'auth-secret',
      userAgent: 'Testbrowser',
    });
    expect(store.subscriptions.size).toBe(1);

    expect(await service.unsubscribe(randomUUID(), 'https://push.example/sub')).toBe(false);
    expect(await service.unsubscribe(userId, 'https://push.example/sub')).toBe(true);
    expect(store.subscriptions.size).toBe(0);
  });

  it('sendet Anruf-Push mit Titel/Body/Tag und löscht abgelaufene Subscriptions', async () => {
    const { service, store, webpush } = createService({
      publicKey: 'pub',
      privateKey: 'priv',
    });
    await service.initialize();

    const bob = randomUUID();
    const initiatorDevice = randomUUID();
    await service.subscribe({
      userId: bob,
      deviceId: randomUUID(),
      endpoint: 'https://push.example/ok',
      p256dh: 'p1',
      auth: 'a1',
    });
    await service.subscribe({
      userId: bob,
      deviceId: initiatorDevice,
      endpoint: 'https://push.example/gone',
      p256dh: 'p2',
      auth: 'a2',
    });
    await service.subscribe({
      userId: randomUUID(),
      deviceId: null,
      endpoint: 'https://push.example/failing',
      p256dh: 'p3',
      auth: 'a3',
    });
    webpush!.errors.set('https://push.example/gone', { statusCode: 410 });
    webpush!.errors.set('https://push.example/failing', { statusCode: 500 });

    const callId = randomUUID();
    const conversationId = randomUUID();
    await service.notifyCall({
      callId,
      conversationId,
      conversationTitle: 'Team-Chat',
      recipientUserIds: [bob],
      excludeDeviceId: null,
    });

    expect(webpush!.sent).toHaveLength(1);
    const payload = JSON.parse(webpush!.sent[0]!.payload);
    expect(payload).toMatchObject({
      title: 'Eingehender Anruf',
      body: 'Team-Chat',
      tag: `call-${callId}`,
      data: { type: 'call', callId, conversationId },
    });

    // 410 → Subscription löschen; 500 beim anderen Nutzer war nicht Empfänger.
    expect(store.deletions).toHaveLength(1);
    expect(store.failures).toHaveLength(0);
  });

  it('zählt sonstige Zustellfehler als failureCount und loggt keine Keys', async () => {
    const logs: string[] = [];
    const { service, webpush, store } = createService({
      publicKey: 'pub',
      privateKey: 'priv',
      logs,
    });
    await service.initialize();
    const bob = randomUUID();
    await service.subscribe({
      userId: bob,
      deviceId: null,
      endpoint: 'https://push.example/failing',
      p256dh: 'secret-p256dh',
      auth: 'secret-auth',
    });
    webpush!.errors.set('https://push.example/failing', { statusCode: 500 });

    await service.notifyCall({
      callId: randomUUID(),
      conversationId: randomUUID(),
      conversationTitle: null,
      recipientUserIds: [bob],
      excludeDeviceId: null,
    });

    expect(store.failures).toHaveLength(1);
    expect(store.subscriptions.size).toBe(1);
    expect(logs.join(' ')).not.toContain('secret-p256dh');
    expect(logs.join(' ')).not.toContain('secret-auth');
  });

  it('meldet ein neues Gerät per Push an die übrigen Abonnements', async () => {
    const { service, webpush } = createService({ publicKey: 'pub', privateKey: 'priv' });
    await service.initialize();

    const userId = randomUUID();
    const newDevice = randomUUID();
    const otherDevice = randomUUID();
    await service.subscribe({
      userId,
      deviceId: otherDevice,
      endpoint: 'https://push.example/other',
      p256dh: 'p1',
      auth: 'a1',
    });
    await service.subscribe({
      userId,
      deviceId: newDevice,
      endpoint: 'https://push.example/new',
      p256dh: 'p2',
      auth: 'a2',
    });

    await service.notifyNewDevice({
      userId,
      deviceId: newDevice,
      deviceName: 'Firefox auf Laptop',
      platform: 'web',
    });

    // Nur das andere Gerät wird benachrichtigt — kein Echo an das neue.
    expect(webpush!.sent).toHaveLength(1);
    expect(webpush!.sent[0]!.endpoint).toBe('https://push.example/other');
    expect(JSON.parse(webpush!.sent[0]!.payload)).toMatchObject({
      title: 'Neues Gerät angemeldet',
      body: 'Firefox auf Laptop (web)',
      tag: `device-${newDevice}`,
      data: { type: 'device' },
    });
  });

  it('wirft bei Push-Fehlern für neue Geräte nicht (Login bleibt möglich)', async () => {
    const { service, webpush } = createService({ publicKey: 'pub', privateKey: 'priv' });
    await service.initialize();
    const userId = randomUUID();
    const newDevice = randomUUID();
    await service.subscribe({
      userId,
      deviceId: randomUUID(),
      endpoint: 'https://push.example/failing',
      p256dh: 'p1',
      auth: 'a1',
    });
    webpush!.errors.set('https://push.example/failing', { statusCode: 500 });

    await expect(
      service.notifyNewDevice({
        userId,
        deviceId: newDevice,
        deviceName: 'Tablet',
        platform: 'web',
      }),
    ).resolves.toBeUndefined();
  });
});
