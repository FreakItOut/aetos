// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import swSource from '../public/sw.js?raw';

interface PushHelpers {
  normalizePushPayload(payload: unknown): {
    title: string;
    options: { body: string; tag: string; data: Record<string, unknown> };
  };
  presentPushNotification(
    registration: { showNotification: (title: string, options: unknown) => Promise<void> },
    payload: unknown,
  ): Promise<{ title: string; options: { body: string; tag: string } }>;
  handleNotificationClick(
    notification: { data?: unknown },
    clients: {
      matchAll: () => Promise<unknown[]>;
      openWindow: (url: string) => Promise<unknown>;
    },
  ): Promise<string>;
}

function loadServiceWorker(): {
  self: {
    __nexusPush: PushHelpers;
    addEventListener: ReturnType<typeof vi.fn>;
    registration: { showNotification: ReturnType<typeof vi.fn> };
    clients: {
      matchAll: ReturnType<typeof vi.fn>;
      openWindow: ReturnType<typeof vi.fn>;
    };
  };
} {
  const self = {
    location: { origin: 'https://nexus.example' },
    addEventListener: vi.fn(),
    registration: { showNotification: vi.fn(async () => undefined) },
    clients: {
      matchAll: vi.fn(async () => []),
      openWindow: vi.fn(async () => ({ postMessage: vi.fn() })),
    },
  };
  // Service Worker ist ein klassisches Skript; hier isoliert ausführen.
  new Function('self', swSource)(self);
  return { self: self as never };
}

describe('Service Worker: Web Push', () => {
  it('baut aus dem Push-Payload Titel/Body/tag/data (Fallback FreakItOut)', () => {
    const { self } = loadServiceWorker();
    const helpers = self.__nexusPush;

    const normalized = helpers.normalizePushPayload({
      title: 'Eingehender Anruf',
      body: 'Team',
      tag: 'call-123',
      data: { type: 'call', callId: 'call-123', conversationId: 'c1' },
    });
    expect(normalized.title).toBe('Eingehender Anruf');
    expect(normalized.options.body).toBe('Team');
    expect(normalized.options.tag).toBe('call-123');
    expect(normalized.options.data).toEqual({
      type: 'call',
      callId: 'call-123',
      conversationId: 'c1',
    });

    expect(helpers.normalizePushPayload(null).title).toBe('FreakItOut');
    expect(helpers.normalizePushPayload('Hallo').options.body).toBe('Hallo');
  });

  it('push-Event ruft showNotification mit dem normalisierten Payload', async () => {
    const { self } = loadServiceWorker();
    const handler = self.addEventListener.mock.calls.find(([type]) => type === 'push')?.[1] as
      | ((event: unknown) => void)
      | undefined;
    expect(handler).toBeTypeOf('function');

    const waitUntil = vi.fn();
    handler?.({
      data: {
        json: () => ({
          title: 'Eingehender Anruf',
          body: 'Team',
          tag: 'call-9',
          data: { type: 'call', callId: 'call-9', conversationId: 'c1' },
        }),
      },
      waitUntil,
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(self.registration.showNotification).toHaveBeenCalledWith(
      'Eingehender Anruf',
      expect.objectContaining({
        body: 'Team',
        tag: 'call-9',
        data: { type: 'call', callId: 'call-9', conversationId: 'c1' },
      }),
    );
    expect(waitUntil).toHaveBeenCalled();
  });

  it('notificationclick fokussiert einen bestehenden Client und postet die Daten', async () => {
    const { self } = loadServiceWorker();
    const client = { focus: vi.fn(async () => undefined), postMessage: vi.fn() };
    self.clients.matchAll.mockResolvedValue([client]);

    const result = await self.__nexusPush.handleNotificationClick(
      { data: { type: 'call', callId: 'call-9', conversationId: 'c1' } },
      self.clients as never,
    );

    expect(result).toBe('focused');
    expect(client.focus).toHaveBeenCalled();
    expect(client.postMessage).toHaveBeenCalledWith({
      type: 'notification-click',
      data: { type: 'call', callId: 'call-9', conversationId: 'c1' },
    });
  });

  it('notificationclick ohne Client öffnet / und sendet die Nachricht', async () => {
    const { self } = loadServiceWorker();
    const opened = { postMessage: vi.fn() };
    self.clients.matchAll.mockResolvedValue([]);
    self.clients.openWindow.mockResolvedValue(opened);

    const result = await self.__nexusPush.handleNotificationClick(
      { data: { conversationId: 'c1' } },
      self.clients as never,
    );

    expect(result).toBe('opened');
    expect(self.clients.openWindow).toHaveBeenCalledWith('/');
    expect(opened.postMessage).toHaveBeenCalledWith({
      type: 'notification-click',
      data: { conversationId: 'c1' },
    });
  });
});
