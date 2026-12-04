// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  PREFERENCES_STORAGE_KEY,
  conversationMuteUntil,
  isConversationMuted,
  readPreferences,
  resetPreferencesCache,
  setConversationMuteFor,
} from '../src/lib/preferences';

beforeEach(() => {
  localStorage.clear();
  resetPreferencesCache();
});

describe('Stummschaltung mit Dauer', () => {
  it('ist bis zum Ablauf aktiv und danach automatisch aus', () => {
    setConversationMuteFor('c1', 60_000, 1_000);
    const prefs = readPreferences();
    expect(isConversationMuted('c1', prefs, 30_000)).toBe(true);
    expect(conversationMuteUntil('c1', prefs, 30_000)).toBe(61_000);
    expect(isConversationMuted('c1', prefs, 61_001)).toBe(false);
    expect(conversationMuteUntil('c1', prefs, 61_001)).toBeUndefined();
  });

  it('unterstützt unbegrenzt und das Ausschalten', () => {
    setConversationMuteFor('c1', null);
    expect(isConversationMuted('c1', readPreferences(), Date.now() + 1_000_000)).toBe(true);
    expect(conversationMuteUntil('c1', readPreferences())).toBeNull();

    setConversationMuteFor('c1', 'off');
    expect(isConversationMuted('c1', readPreferences())).toBe(false);
  });

  it('migriert v1-String-IDs zu unbegrenzter Stummschaltung', () => {
    localStorage.setItem(
      PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        data: {
          notifications: { sound: true, quietHoursEnabled: false, quietFrom: '22:00', quietTo: '07:00' },
          chat: {
            readReceipts: true,
            typingSend: true,
            typingShow: true,
            autoLoadImages: true,
            enterToSend: true,
          },
          calls: {
            micDeviceId: null,
            speakerDeviceId: null,
            startMuted: false,
            noiseSuppression: true,
            ringtoneMuted: false,
            ringtoneVolume: 100,
          },
          mutedConversations: ['c1', 'c2'],
        },
      }),
    );
    resetPreferencesCache();
    expect(readPreferences().mutedConversations).toEqual([
      { conversationId: 'c1', until: null },
      { conversationId: 'c2', until: null },
    ]);
  });
});
