// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  maybeNotifyMessage,
  resetNotificationThrottle,
  showIncomingCallNotification,
} from '../src/notifications/notifications';
import {
  DEFAULT_PREFERENCES,
  readPreferences,
  resetPreferencesCache,
  updatePreferences,
} from '../src/lib/preferences';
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

const input = (overrides: Record<string, unknown> = {}): Parameters<typeof maybeNotifyMessage>[0] => ({
  conversationId: 'c1',
  conversationTitle: 'Alice',
  kind: 'text',
  fromSelf: false,
  isActiveConversation: false,
  visible: false,
  contentEnabled: false,
  now: 1_000,
  ...overrides,
});

beforeEach(() => {
  localStorage.clear();
  resetPreferencesCache();
  resetNotificationThrottle();
  MockNotification.instances = [];
  MockNotification.permission = 'granted';
  vi.stubGlobal('Notification', MockNotification);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  resetPreferencesCache();
  resetNotificationThrottle();
});

describe('Notification-PrÃ¤ferenzen', () => {
  it('nutzt die bisherigen Defaults', () => {
    expect(readPreferences()).toEqual(DEFAULT_PREFERENCES);
  });

  it('unterdrÃ¼ckt Benachrichtigungen fÃ¼r stummgeschaltete Chats', () => {
    updatePreferences({ mutedConversations: [{ conversationId: 'c1', until: null }] });
    expect(maybeNotifyMessage(input())).toBe(false);
    expect(MockNotification.instances).toHaveLength(0);
  });

  it('unterdrÃ¼ckt Benachrichtigungen in den Ruhezeiten', () => {
    updatePreferences({
      notifications: {
        ...DEFAULT_PREFERENCES.notifications,
        quietHoursEnabled: true,
        quietFrom: '00:00',
        quietTo: '23:59',
      },
    });
    expect(maybeNotifyMessage(input())).toBe(false);
    expect(MockNotification.instances).toHaveLength(0);
  });

  it('lÃ¤sst Benachrichtigungen auÃŸerhalb der Ruhezeiten zu', () => {
    const now = new Date();
    const from = `${String((now.getHours() + 2) % 24).padStart(2, '0')}:00`;
    const to = `${String((now.getHours() + 3) % 24).padStart(2, '0')}:00`;
    updatePreferences({
      notifications: {
        ...DEFAULT_PREFERENCES.notifications,
        quietHoursEnabled: true,
        quietFrom: from,
        quietTo: to,
      },
    });
    expect(maybeNotifyMessage(input())).toBe(true);
  });

  it('unterdrÃ¼ckt auch Call-Benachrichtigungen fÃ¼r stumme Chats/Ruhezeiten', () => {
    updatePreferences({ mutedConversations: [{ conversationId: 'c1', until: null }] });
    expect(showIncomingCallNotification('Team', {}, 'de', 'c1')).toBeNull();

    updatePreferences({
      mutedConversations: [],
      notifications: {
        ...DEFAULT_PREFERENCES.notifications,
        quietHoursEnabled: true,
        quietFrom: '00:00',
        quietTo: '23:59',
      },
    });
    expect(showIncomingCallNotification('Team', {}, 'de', 'c1')).toBeNull();
    expect(MockNotification.instances).toHaveLength(0);
  });

  it('speichert versioniert und liest dieselben Werte', () => {
    updatePreferences({
      chat: { ...readPreferences().chat, readReceipts: false, autoLoadImages: false },
      calls: { ...readPreferences().calls, micDeviceId: 'mic-1', ringtoneVolume: 42 },
    });
    const stored = JSON.parse(localStorage.getItem('nexus.preferences') ?? '{}') as {
      version?: number;
    };
    expect(stored.version).toBe(4);
    expect(readPreferences().chat.readReceipts).toBe(false);
    expect(readPreferences().calls.micDeviceId).toBe('mic-1');
    expect(readPreferences().calls.ringtoneVolume).toBe(42);
  });
});

