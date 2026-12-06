// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import swSource from '../public/sw.js?raw';

interface PushHelpers {
  normalizePushPayload(payload: unknown): {
    title: string;
    options: {
      body: string;
      tag: string;
      data: Record<string, unknown>;
      actions?: Array<{ action: string; title: string }>;
      renotify: boolean;
    };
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
    action?: string,
  ): Promise<string>;
}

function loadServiceWorker(language = 'de-DE'): {
  self: {
    __nexusPush: PushHelpers;
    addEventListener: ReturnType<typeof vi.fn>;
    registration: { showNotification: ReturnType<typeof vi.fn> };
    clients: {
      matchAll: ReturnType<typeof vi.fn>;
      openWindow: ReturnType<typeof vi.fn>;
    };
    navigator: { language: string };
  };
} {
  const self = {
    location: { origin: 'https://nexus.example' },
    navigator: { language },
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
  it('baut aus dem Push-Payload Titel/Body/tag/data (Fallback Aetos)', () => {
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

    expect(helpers.normalizePushPayload(null).title).toBe('Aetos');
    expect(helpers.normalizePushPayload('Hallo').options.body).toBe('Hallo');
  });

  it('Anruf-Payload trägt accept/decline, Nachricht open/mute', () => {
    const { self } = loadServiceWorker();
    const helpers = self.__nexusPush;

    const call = helpers.normalizePushPayload({
      title: 'Eingehender Anruf',
      tag: 'call-9',
      data: { type: 'call', callId: 'call-9', conversationId: 'c1' },
    });
    expect(call.options.actions).toEqual([
      { action: 'accept', title: 'Annehmen' },
      { action: 'decline', title: 'Ablehnen' },
    ]);
    expect(call.options.renotify).toBe(true);

    const message = helpers.normalizePushPayload({
      title: 'Neue Nachricht in Alice',
      tag: 'nexus-msg-c1',
      data: { type: 'message', conversationId: 'c1' },
    });
    expect(message.options.actions).toEqual([
      { action: 'open', title: 'Öffnen' },
      { action: 'mute', title: '1 Std. stumm' },
    ]);
    expect(message.options.renotify).toBe(false);
  });

  it('Geräte-Payload bietet nur „Öffnen" an (kein Stumm)', () => {
    const german = loadServiceWorker('de-DE').self.__nexusPush.normalizePushPayload({
      title: 'Neues Gerät angemeldet',
      tag: 'device-1',
      data: { type: 'device', deviceId: 'dev-1' },
    });
    expect(german.options.actions).toEqual([{ action: 'open', title: 'Öffnen' }]);
    expect(german.options.renotify).toBe(false);

    const english = loadServiceWorker('en-US').self.__nexusPush.normalizePushPayload({
      title: 'New device signed in',
      tag: 'device-1',
      data: { type: 'device', deviceId: 'dev-1' },
    });
    expect(english.options.actions).toEqual([{ action: 'open', title: 'Open' }]);
  });

  it('Aktions-Beschriftungen folgen der Browsersprache', () => {
    const english = loadServiceWorker('en-US').self.__nexusPush.normalizePushPayload({
      tag: 'call-1',
      data: { type: 'call' },
    });
    expect(english.options.actions).toEqual([
      { action: 'accept', title: 'Accept' },
      { action: 'decline', title: 'Decline' },
    ]);

    const germanMessage = loadServiceWorker('de-DE').self.__nexusPush.normalizePushPayload({
      tag: 'nexus-msg-c1',
      data: { type: 'message' },
    });
    expect(germanMessage.options.actions).toEqual([
      { action: 'open', title: 'Öffnen' },
      { action: 'mute', title: '1 Std. stumm' },
    ]);
  });

  it('push-Event ruft showNotification mit dem normalisierten Payload', async () => {
    const { self } = loadServiceWorker();
    const handler = self.addEventListener.mock.calls.find(([type]) => type === 'push')?.[1] as
      ((event: unknown) => void) | undefined;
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
        actions: [
          { action: 'accept', title: 'Annehmen' },
          { action: 'decline', title: 'Ablehnen' },
        ],
      }),
    );
    expect(waitUntil).toHaveBeenCalled();
  });

  it('fällt ohne Action-Support auf showNotification ohne actions zurück', async () => {
    const { self } = loadServiceWorker();
    const showNotification = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('actions unsupported'))
      .mockResolvedValueOnce(undefined);

    await self.__nexusPush.presentPushNotification(
      { showNotification },
      { title: 'Neue Nachricht', tag: 'nexus-msg-c1' },
    );

    expect(showNotification).toHaveBeenCalledTimes(2);
    const secondOptions = showNotification.mock.calls[1]?.[1] as { actions?: unknown };
    expect(secondOptions.actions).toBeUndefined();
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
      action: '',
      data: { type: 'call', callId: 'call-9', conversationId: 'c1' },
    });
  });

  it('Aktion accept/decline wird als notification-action an den Client gesendet', async () => {
    const { self } = loadServiceWorker();
    const client = { focus: vi.fn(async () => undefined), postMessage: vi.fn() };
    self.clients.matchAll.mockResolvedValue([client]);

    const accepted = await self.__nexusPush.handleNotificationClick(
      { data: { type: 'call', callId: 'call-9', conversationId: 'c1' } },
      self.clients as never,
      'accept',
    );
    expect(accepted).toBe('action:accept');
    expect(client.postMessage).toHaveBeenLastCalledWith({
      type: 'notification-action',
      action: 'accept',
      data: { type: 'call', callId: 'call-9', conversationId: 'c1' },
    });

    const declined = await self.__nexusPush.handleNotificationClick(
      { data: { type: 'call', callId: 'call-9', conversationId: 'c1' } },
      self.clients as never,
      'decline',
    );
    expect(declined).toBe('action:decline');
    expect(client.postMessage).toHaveBeenLastCalledWith({
      type: 'notification-action',
      action: 'decline',
      data: { type: 'call', callId: 'call-9', conversationId: 'c1' },
    });
  });

  it('Aktion mute wird als notification-action an den Client gesendet', async () => {
    const { self } = loadServiceWorker();
    const client = { focus: vi.fn(async () => undefined), postMessage: vi.fn() };
    self.clients.matchAll.mockResolvedValue([client]);

    const result = await self.__nexusPush.handleNotificationClick(
      { data: { type: 'message', conversationId: 'c1' } },
      self.clients as never,
      'mute',
    );

    expect(result).toBe('action:mute');
    expect(client.postMessage).toHaveBeenCalledWith({
      type: 'notification-action',
      action: 'mute',
      data: { type: 'message', conversationId: 'c1' },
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
      action: '',
      data: { conversationId: 'c1' },
    });
  });
});
