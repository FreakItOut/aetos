// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decideMessageNotification,
  maybeNotifyMessage,
  resetNotificationThrottle,
  showIncomingCallNotification,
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
