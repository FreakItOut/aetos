// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decideMessageNotification,
  maybeNotifyMessage,
  resetNotificationThrottle,
  showIncomingCallNotification,
  __setServiceWorkerRegistration,
  type MessageNotificationInput,
} from '../src/notifications/notifications';

class MockNotification {
  static permission: NotificationPermission = 'granted';
  static instances: MockNotification[] = [];
  static requestPermission = vi.fn(async (): Promise<NotificationPermission> => 'granted');

  onclick: (() => void) | null = null;
  close = vi.fn();

  constructor(
    public title: string,
    public options?: NotificationOptions,
  ) {
    MockNotification.instances.push(this);
  }
}

function input(overrides: Partial<MessageNotificationInput> = {}): MessageNotificationInput {
  return {
    conversationId: 'c1',
    conversationTitle: 'Alice',
    kind: 'text',
    fromSelf: false,
    isActiveConversation: false,
    visible: false,
    contentEnabled: false,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  resetNotificationThrottle();
  MockNotification.instances = [];
  MockNotification.permission = 'granted';
  MockNotification.requestPermission.mockClear();
  vi.stubGlobal('Notification', MockNotification);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  resetNotificationThrottle();
  __setServiceWorkerRegistration(null);
});

describe('Notification-Unterdrückung', () => {
  it('unterdrückt eigene Nachrichten', () => {
    expect(decideMessageNotification(input({ fromSelf: true }))).toEqual({
      notify: false,
      reason: 'own',
    });
  });

  it('unterdrückt Reaktionen/Control', () => {
    expect(decideMessageNotification(input({ kind: 'reaction' }))).toEqual({
      notify: false,
      reason: 'non-content',
    });
    expect(decideMessageNotification(input({ kind: 'control' }))).toEqual({
      notify: false,
      reason: 'non-content',
    });
  });

  it('unterdrückt bei sichtbarem Tab', () => {
    expect(decideMessageNotification(input({ visible: true }))).toEqual({
      notify: false,
      reason: 'visible',
    });
  });

  it('unterdrückt in der aktiven Konversation', () => {
    expect(decideMessageNotification(input({ isActiveConversation: true }))).toEqual({
      notify: false,
      reason: 'active',
    });
  });

  it('zeigt standardmäßig nur „Neue Nachricht in <Titel>" ohne Inhalt', () => {
    const decision = decideMessageNotification(input({ contentEnabled: false, preview: 'Geheim' }));
    expect(decision).toMatchObject({
      notify: true,
      title: 'Neue Nachricht in Alice',
      body: '',
    });
  });

  it('zeigt Inhalt nur bei aktivierter Option', () => {
    const decision = decideMessageNotification(
      input({ contentEnabled: true, preview: 'Hallo Welt' }),
    );
    expect(decision).toMatchObject({ notify: true, body: 'Hallo Welt' });
  });

  it('throttelt pro Konversation auf 1 Notification pro 5 s', () => {
    expect(maybeNotifyMessage(input({ now: 1_000 }))).toBe(true);
    expect(maybeNotifyMessage(input({ now: 2_000 }))).toBe(false);
    expect(MockNotification.instances).toHaveLength(1);

    expect(maybeNotifyMessage(input({ now: 7_000 }))).toBe(true);
    expect(MockNotification.instances).toHaveLength(2);
  });

  it('erzeugt für eigene Nachrichten keine Notification', () => {
    expect(maybeNotifyMessage(input({ fromSelf: true }))).toBe(false);
    expect(MockNotification.instances).toHaveLength(0);
  });

  it('meldet eingehende Anrufe mit Titel', () => {
    const notification = showIncomingCallNotification('Team');
    expect(notification).not.toBeNull();
    expect(MockNotification.instances[0]?.title).toBe('Eingehender Anruf von Team');
  });
});

describe('Notification-Aktionen (Payloads)', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
    });
  });

  it('Nachrichten-Benachrichtigung trägt open/mute, wenn Actions unterstützt werden', () => {
    const showNotification = vi.fn(async () => undefined);
    __setServiceWorkerRegistration({
      showNotification,
    } as unknown as ServiceWorkerRegistration);
    Object.defineProperty(MockNotification, 'maxActions', { value: 2, configurable: true });

    expect(maybeNotifyMessage(input({ now: 5_000 }))).toBe(true);

    expect(showNotification).toHaveBeenCalledWith(
      'Neue Nachricht in Alice',
      expect.objectContaining({
        tag: 'nexus-msg-c1',
        data: { type: 'message', conversationId: 'c1' },
        actions: [
          { action: 'open', title: 'Öffnen' },
          { action: 'mute', title: '1 Std. stumm' },
        ],
      }),
    );
    // Kein doppeltes `new Notification` neben dem SW.
    expect(MockNotification.instances).toHaveLength(0);

    __setServiceWorkerRegistration(null);
    Object.defineProperty(MockNotification, 'maxActions', { value: undefined, configurable: true });
  });

  it('Anruf-Benachrichtigung trägt accept/decline samt callId', () => {
    const showNotification = vi.fn(async () => undefined);
    __setServiceWorkerRegistration({
      showNotification,
    } as unknown as ServiceWorkerRegistration);
    Object.defineProperty(MockNotification, 'maxActions', { value: 2, configurable: true });

    showIncomingCallNotification('Team', {}, 'de', 'c1', 'call-7');

    expect(showNotification).toHaveBeenCalledWith(
      'Eingehender Anruf von Team',
      expect.objectContaining({
        tag: 'nexus-call',
        data: { type: 'call', conversationId: 'c1', callId: 'call-7' },
        actions: [
          { action: 'accept', title: 'Annehmen' },
          { action: 'decline', title: 'Ablehnen' },
        ],
      }),
    );

    __setServiceWorkerRegistration(null);
    Object.defineProperty(MockNotification, 'maxActions', { value: undefined, configurable: true });
  });

  it('fällt ohne Action-Support auf eine normale Notification zurück', () => {
    __setServiceWorkerRegistration(null);
    const showNotification = vi.fn(async () => undefined);
    __setServiceWorkerRegistration({
      showNotification,
    } as unknown as ServiceWorkerRegistration);

    expect(maybeNotifyMessage(input({ now: 6_000 }))).toBe(true);
    expect(showNotification).not.toHaveBeenCalled();
    expect(MockNotification.instances).toHaveLength(1);
    __setServiceWorkerRegistration(null);
  });
});
