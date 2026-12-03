// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  isTauri: false,
  pushPublicKey: vi.fn(),
  subscribePush: vi.fn(),
  unsubscribePush: vi.fn(),
}));

vi.mock('../src/lib/client', () => ({
  isTauriRuntime: () => mocks.isTauri,
  apiClient: {
    pushPublicKey: mocks.pushPublicKey,
    subscribePush: mocks.subscribePush,
    unsubscribePush: mocks.unsubscribePush,
  },
}));

import { PushSettings } from '../src/notifications/PushSettings';

class MockNotification {
  static permission: NotificationPermission = 'default';
  static requestPermission = vi.fn(async (): Promise<NotificationPermission> => 'granted');
}

function subscription(endpoint = 'https://push.example/sub/ui'): {
  endpoint: string;
  toJSON: () => { endpoint: string; keys: { p256dh: string; auth: string } };
  unsubscribe: ReturnType<typeof vi.fn>;
} {
  return {
    endpoint,
    toJSON: () => ({ endpoint, keys: { p256dh: 'p256dh-ui', auth: 'auth-ui' } }),
    unsubscribe: vi.fn(async () => true),
  };
}

let registration: {
  pushManager: { getSubscription: ReturnType<typeof vi.fn>; subscribe: ReturnType<typeof vi.fn> };
};

beforeEach(() => {
  mocks.isTauri = false;
  mocks.pushPublicKey.mockReset().mockResolvedValue(btoa('vapid'));
  mocks.subscribePush.mockReset().mockResolvedValue(undefined);
  mocks.unsubscribePush.mockReset().mockResolvedValue(undefined);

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
  Object.defineProperty(navigator, 'serviceWorker', {
    value: {
      getRegistration: vi.fn(async () => registration),
      register: vi.fn(async () => registration),
      ready: Promise.resolve(registration),
    },
    configurable: true,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PushSettings', () => {
  it('zeigt den Status und aktiviert Push per Klick (Mock PushManager + POST)', async () => {
    render(<PushSettings />);
    await waitFor(() =>
      expect(screen.getByTestId('push-status').getAttribute('data-status')).toBe('prompt'),
    );

    fireEvent.click(screen.getByTestId('push-enable'));

    await waitFor(() =>
      expect(screen.getByTestId('push-status').getAttribute('data-status')).toBe('active'),
    );
    expect(registration.pushManager.subscribe).toHaveBeenCalledTimes(1);
    expect(mocks.pushPublicKey).toHaveBeenCalledTimes(1);
    expect(mocks.subscribePush).toHaveBeenCalledWith({
      endpoint: 'https://push.example/sub/ui',
      keys: { p256dh: 'p256dh-ui', auth: 'auth-ui' },
      userAgent: navigator.userAgent,
    });
    expect(screen.getByTestId('push-disable')).toBeTruthy();
  });

  it('zeigt „Berechtigung fehlt" bei blockierten Benachrichtigungen', async () => {
    MockNotification.permission = 'denied';
    render(<PushSettings />);
    await waitFor(() =>
      expect(screen.getByTestId('push-status').getAttribute('data-status')).toBe('denied'),
    );
    expect(screen.getByText('Berechtigung fehlt')).toBeTruthy();
    expect(screen.queryByTestId('push-enable')).toBeNull();
  });

  it('ist in der Tauri-App ausgeblendet', () => {
    mocks.isTauri = true;
    const { container } = render(<PushSettings />);
    expect(container.innerHTML).toBe('');
  });

  it('deaktiviert ein aktives Abonnement über den Button', async () => {
    const existing = subscription();
    registration.pushManager.getSubscription.mockResolvedValue(existing);
    render(<PushSettings />);

    await waitFor(() =>
      expect(screen.getByTestId('push-status').getAttribute('data-status')).toBe('active'),
    );
    fireEvent.click(screen.getByTestId('push-disable'));

    await waitFor(() => expect(mocks.unsubscribePush).toHaveBeenCalledWith(existing.endpoint));
    await waitFor(() =>
      expect(screen.getByTestId('push-status').getAttribute('data-status')).toBe('prompt'),
    );
  });
});
