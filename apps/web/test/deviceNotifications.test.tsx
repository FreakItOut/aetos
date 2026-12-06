// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { WsServerMessage } from '@nexus/protocol';
import { resetDeviceAlertSeen } from '../src/lib/deviceAlerts';
import {
  DEFAULT_PREFERENCES,
  readPreferences,
  resetPreferencesCache,
  updatePreferences,
} from '../src/lib/preferences';
import { useDeviceNotifications } from '../src/notifications/useDeviceNotifications';
import { DeviceNewNotice } from '../src/notifications/DeviceNewNotice';
import { DeviceNotificationBridge } from '../src/notifications/DeviceNotificationBridge';
import { NotificationSettings } from '../src/components/NotificationSettings';
import { __setServiceWorkerRegistration } from '../src/notifications/notifications';

const OWN_DEVICE = '11111111-1111-4111-8111-111111111111';
const OTHER_DEVICE = '22222222-2222-4222-8222-222222222222';

let eventHandler: ((message: WsServerMessage) => void) | null = null;
const subscribeEvents = (listener: (message: WsServerMessage) => void): (() => void) => {
  eventHandler = listener;
  return () => {
    eventHandler = null;
  };
};

function deviceEvent(overrides: { deviceId?: string; name?: string; platform?: string } = {}): WsServerMessage {
  return {
    type: 'device.new',
    deviceId: overrides.deviceId ?? OTHER_DEVICE,
    name: overrides.name ?? 'MacBook Pro',
    platform: overrides.platform ?? 'web',
    at: '2026-12-06T12:00:00.000Z',
  } as WsServerMessage;
}

function emit(message: WsServerMessage): void {
  act(() => {
    eventHandler?.(message);
  });
}

function LocationProbe(): ReactNode {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function InAppHarness(): ReactNode {
  const navigate = useNavigate();
  const { alert, dismiss } = useDeviceNotifications({
    subscribeEvents,
    currentDeviceId: OWN_DEVICE,
  });
  return (
    <>
      <LocationProbe />
      {alert !== null ? (
        <DeviceNewNotice
          device={alert}
          onOpenDevices={() => {
            dismiss();
            navigate('/settings?section=security');
          }}
          onDismiss={dismiss}
        />
      ) : null}
    </>
  );
}

class MockNotification {
  static permission: NotificationPermission = 'granted';
  static instances: MockNotification[] = [];
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(
    public title: string,
    public options?: NotificationOptions,
  ) {
    MockNotification.instances.push(this);
  }
}

function renderInApp(): void {
  render(
    <MemoryRouter initialEntries={['/']}>
      <InAppHarness />
    </MemoryRouter>,
  );
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

beforeEach(() => {
  localStorage.clear();
  resetPreferencesCache();
  resetDeviceAlertSeen();
  eventHandler = null;
  MockNotification.permission = 'granted';
  MockNotification.instances = [];
  vi.stubGlobal('Notification', MockNotification);
  setVisibility('visible');
});

afterEach(() => {
  __setServiceWorkerRegistration(null);
  vi.unstubAllGlobals();
  setVisibility('visible');
  resetDeviceAlertSeen();
  resetPreferencesCache();
  localStorage.clear();
  eventHandler = null;
});

describe('device.new: In-App-Hinweis', () => {
  it('zeigt Name und Plattform und navigiert über „Geräte prüfen"', () => {
    renderInApp();
    emit(deviceEvent());

    const notice = screen.getByTestId('device-new-notice');
    expect(notice.textContent).toContain('Neues Gerät angemeldet: MacBook Pro (web)');
    expect(MockNotification.instances).toHaveLength(0);

    fireEvent.click(screen.getByTestId('device-new-review'));
    expect(screen.getByTestId('location').textContent).toBe('/settings?section=security');
  });

  it('dedupliziert pro deviceId und Sitzung', () => {
    renderInApp();
    emit(deviceEvent());
    expect(screen.getByTestId('device-new-notice')).toBeTruthy();

    fireEvent.click(screen.getByTestId('device-new-dismiss'));
    expect(screen.queryByTestId('device-new-notice')).toBeNull();

    // Gleiches Gerät erneut (z. B. Reconnect/Doppel-Event): kein zweiter Hinweis.
    emit(deviceEvent());
    expect(screen.queryByTestId('device-new-notice')).toBeNull();

    // Anderes Gerät ist ein eigener Hinweis.
    emit(deviceEvent({ deviceId: '33333333-3333-4333-8333-333333333333', name: 'Pixel' }));
    expect(screen.getByTestId('device-new-notice').textContent).toContain('Pixel (web)');
  });

  it('ignoriert das eigene Gerät', () => {
    renderInApp();
    emit(deviceEvent({ deviceId: OWN_DEVICE, name: 'Dieses Gerät' }));
    expect(screen.queryByTestId('device-new-notice')).toBeNull();
    expect(MockNotification.instances).toHaveLength(0);
  });

  it('zeigt nichts, wenn „Bei neuen Geräten benachrichtigen" aus ist', () => {
    updatePreferences({
      notifications: { ...DEFAULT_PREFERENCES.notifications, newDevice: false },
    });
    renderInApp();
    emit(deviceEvent());
    expect(screen.queryByTestId('device-new-notice')).toBeNull();
    expect(MockNotification.instances).toHaveLength(0);
  });
});

describe('device.new: verborgener Tab', () => {
  it('erzeugt keine clientseitige Notification (Web Push übernimmt der Server)', () => {
    const showNotification = vi.fn(async () => undefined);
    __setServiceWorkerRegistration({
      showNotification,
    } as unknown as ServiceWorkerRegistration);

    setVisibility('hidden');
    renderInApp();
    emit(deviceEvent());

    expect(screen.queryByTestId('device-new-notice')).toBeNull();
    expect(MockNotification.instances).toHaveLength(0);
    expect(showNotification).not.toHaveBeenCalled();
  });
});

describe('Geräte-Notification: Service-Worker-Klick', () => {
  it('öffnet aus data.type=device die Geräteeinstellungen', () => {
    const listeners = new Set<(event: MessageEvent) => void>();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        addEventListener: (_type: string, listener: (event: MessageEvent) => void) => {
          listeners.add(listener);
        },
        removeEventListener: (_type: string, listener: (event: MessageEvent) => void) => {
          listeners.delete(listener);
        },
      },
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <DeviceNotificationBridge />
        <LocationProbe />
      </MemoryRouter>,
    );

    act(() => {
      for (const listener of listeners) {
        listener({
          data: { type: 'notification-click', data: { type: 'device' } },
        } as MessageEvent);
      }
    });

    expect(screen.getByTestId('location').textContent).toBe('/settings?section=security');
  });
});

describe('Einstellungen: Toggle', () => {
  it('ist standardmäßig an und persistiert das Abschalten', () => {
    expect(DEFAULT_PREFERENCES.notifications.newDevice).toBe(true);
    render(<NotificationSettings />);

    const toggle = screen.getByTestId('notifications-new-device');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(readPreferences().notifications.newDevice).toBe(false);
  });
});

describe('Hook-Vertrag', () => {
  it('liefert ohne Provider einen stabilen Initialzustand', () => {
    const { result } = renderHook(() =>
      useDeviceNotifications({
        subscribeEvents,
        currentDeviceId: OWN_DEVICE,
      }),
    );
    expect(result.current.alert).toBeNull();
  });
});
