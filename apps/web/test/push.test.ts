// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PushError,
  decodeApplicationServerKey,
  detectPushStatus,
  disableWebPush,
  enableWebPush,
  isPushSupported,
  type PushApi,
} from '../src/notifications/push';

class MockNotification {
  static permission: NotificationPermission = 'default';
  static requestPermission = vi.fn(async (): Promise<NotificationPermission> => 'granted');
}

interface MockSubscription {
  endpoint: string;
  toJSON: () => { endpoint: string; keys: { p256dh: string; auth: string } };
  unsubscribe: ReturnType<typeof vi.fn>;
}

function subscription(endpoint = 'https://push.example/sub/1'): MockSubscription {
  return {
    endpoint,
    toJSON: () => ({ endpoint, keys: { p256dh: 'p256dh-key', auth: 'auth-key' } }),
    unsubscribe: vi.fn(async () => true),
  };
}

let registration: {
  pushManager: {
    getSubscription: ReturnType<typeof vi.fn>;
    subscribe: ReturnType<typeof vi.fn>;
  };
};
let serviceWorker: {
  getRegistration: ReturnType<typeof vi.fn>;
  register: ReturnType<typeof vi.fn>;
  ready: Promise<unknown>;
};

function api(): PushApi {
  return {
    pushPublicKey: vi.fn(async () => btoa('vapid-public-key')),
    subscribePush: vi.fn(async () => undefined),
    unsubscribePush: vi.fn(async () => undefined),
  };
}

beforeEach(() => {
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  MockNotification.permission = 'default';
  MockNotification.requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
  vi.stubGlobal('Notification', MockNotification);
  vi.stubGlobal('PushManager', class PushManager {});

  registration = {
    pushManager: {
      getSubscription: vi.fn(async () => null),
      subscribe: vi.fn(async () => subscription()),
    },
  };
  serviceWorker = {
    getRegistration: vi.fn(async () => registration),
    register: vi.fn(async () => registration),
    ready: Promise.resolve(registration),
  };
  Object.defineProperty(navigator, 'serviceWorker', {
    value: serviceWorker,
    configurable: true,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Web Push: Basis', () => {
  it('dekodiert URL-safe Base64 für applicationServerKey', () => {
    const encoded = btoa('abc');
    expect(Array.from(decodeApplicationServerKey(encoded))).toEqual([97, 98, 99]);
    expect(Array.from(decodeApplicationServerKey(encoded.replace(/=+$/, '')))).toEqual([97, 98, 99]);
  });

  it('meldet Unterstützung nur mit Notification + ServiceWorker + PushManager', () => {
    expect(isPushSupported()).toBe(true);
    MockNotification.permission = 'default';
    expect(typeof Notification.requestPermission).toBe('function');
  });

  it('detectPushStatus: prompt ohne Abonnement, denied bei Berechtigungs-Entzug', async () => {
    await expect(detectPushStatus()).resolves.toBe('prompt');
    MockNotification.permission = 'denied';
    await expect(detectPushStatus()).resolves.toBe('denied');
  });

  it('detectPushStatus: active mit bestehendem Abonnement', async () => {
    registration.pushManager.getSubscription.mockResolvedValue(subscription());
    await expect(detectPushStatus()).resolves.toBe('active');
  });
});

describe('Web Push: aktivieren/deaktivieren', () => {
  it('fragt Berechtigung, abonniert mit VAPID-Key und POSTet das Abonnement', async () => {
    const client = api();
    const result = await enableWebPush(client);

    expect(MockNotification.requestPermission).toHaveBeenCalledTimes(1);
    expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(1);
    const options = registration.pushManager.subscribe.mock.calls[0]?.[0] as {
      userVisibleOnly: boolean;
      applicationServerKey: Uint8Array;
    };
    expect(options.userVisibleOnly).toBe(true);
    expect(Array.from(options.applicationServerKey)).toEqual(
      Array.from(decodeApplicationServerKey(btoa('vapid-public-key'))),
    );
    expect(client.subscribePush).toHaveBeenCalledWith({
      endpoint: 'https://push.example/sub/1',
      keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
      userAgent: navigator.userAgent,
    });
    expect(result).toBeTruthy();
  });

  it('nutzt ein bestehendes Abonnement ohne erneutes subscribe', async () => {
    const existing = subscription('https://push.example/sub/existing');
    registration.pushManager.getSubscription.mockResolvedValue(existing);
    const client = api();

    await enableWebPush(client);

    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
    expect(client.subscribePush).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'https://push.example/sub/existing' }),
    );
  });

  it('verweigert ohne Berechtigung mit klarer Meldung', async () => {
    MockNotification.requestPermission.mockResolvedValue('denied');
    const client = api();

    await expect(enableWebPush(client)).rejects.toMatchObject({
      code: 'denied',
    });
    expect(client.subscribePush).not.toHaveBeenCalled();
  });

  it('deaktiviert: DELETE am Server und unsubscribe im Browser', async () => {
    const existing = subscription();
    registration.pushManager.getSubscription.mockResolvedValue(existing);
    const client = api();

    await disableWebPush(client);

    expect(client.unsubscribePush).toHaveBeenCalledWith(existing.endpoint);
    expect(existing.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('PushError trägt einen Code', () => {
    const error = new PushError('denied', 'keine Berechtigung');
    expect(error.code).toBe('denied');
    expect(error.message).toBe('keine Berechtigung');
  });
});
