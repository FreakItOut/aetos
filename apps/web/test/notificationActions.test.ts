// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NOTIFICATION_MUTE_MS,
  applyNotificationMute,
  callNotificationActions,
  focusComposer,
  messageNotificationActions,
  parseNotificationActionMessage,
} from '../src/notifications/notificationActions';
import {
  conversationMuteUntil,
  resetPreferencesCache,
  usePreferences,
} from '../src/lib/preferences';
import { renderHook } from '@testing-library/react';
import { currentPreferences } from '../src/lib/preferences';

beforeEach(() => {
  localStorage.clear();
  resetPreferencesCache();
});

afterEach(() => {
  localStorage.clear();
  resetPreferencesCache();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Benachrichtigungs-Aktionen: Payloads', () => {
  it('Nachrichten bieten Öffnen und 1 Std. stumm (DE und EN)', () => {
    expect(messageNotificationActions('de')).toEqual([
      { action: 'open', title: 'Öffnen' },
      { action: 'mute', title: '1 Std. stumm' },
    ]);
    expect(messageNotificationActions('en')).toEqual([
      { action: 'open', title: 'Open' },
      { action: 'mute', title: 'Mute 1 hr' },
    ]);
  });

  it('Anrufe bieten Annehmen und Ablehnen (DE und EN)', () => {
    expect(callNotificationActions('de').map((entry) => entry.action)).toEqual([
      'accept',
      'decline',
    ]);
    expect(callNotificationActions('en')).toEqual([
      { action: 'accept', title: 'Accept' },
      { action: 'decline', title: 'Decline' },
    ]);
  });
});

describe('Benachrichtigungs-Aktionen: SW-Nachricht auswerten', () => {
  it('liest einen reinen Klick', () => {
    const message = parseNotificationActionMessage({
      type: 'notification-click',
      data: { type: 'message', conversationId: 'c1' },
    });
    expect(message).toMatchObject({
      kind: 'click',
      action: '',
      conversationId: 'c1',
      callId: null,
      dataType: 'message',
    });
  });

  it('liest Aktionen (mute/accept/decline) samt IDs', () => {
    const mute = parseNotificationActionMessage({
      type: 'notification-action',
      action: 'mute',
      data: { type: 'message', conversationId: 'c1' },
    });
    expect(mute).toMatchObject({ kind: 'action', action: 'mute', conversationId: 'c1' });

    const accept = parseNotificationActionMessage({
      type: 'notification-action',
      action: 'accept',
      data: { type: 'call', callId: 'call-1', conversationId: 'c1' },
    });
    expect(accept).toMatchObject({
      kind: 'action',
      action: 'accept',
      callId: 'call-1',
      dataType: 'call',
    });

    const decline = parseNotificationActionMessage({
      type: 'notification-action',
      action: 'decline',
      data: { type: 'call', callId: 'call-1' },
    });
    expect(decline?.action).toBe('decline');
  });

  it('ignoriert unbekannte Typen/Aktionen und kaputte Daten', () => {
    expect(parseNotificationActionMessage(null)).toBeNull();
    expect(parseNotificationActionMessage({ type: 'something-else' })).toBeNull();
    expect(
      parseNotificationActionMessage({ type: 'notification-action', action: 'drop-tables' })
        ?.action,
    ).toBe('');
    expect(parseNotificationActionMessage('nope')).toBeNull();
  });
});

describe('Benachrichtigungs-Aktionen: Stummschalten', () => {
  it('schaltet den Chat für 1 Stunde stumm', () => {
    const now = 1_700_000_000_000;
    const message = parseNotificationActionMessage({
      type: 'notification-action',
      action: 'mute',
      data: { type: 'message', conversationId: 'c9' },
    });
    expect(message).not.toBeNull();
    expect(applyNotificationMute(message!, now)).toBe(true);

    const until = conversationMuteUntil('c9', currentPreferences(), now + 1000);
    expect(until).toBe(now + NOTIFICATION_MUTE_MS);
  });

  it('ignoriert andere Aktionen und fehlende Konversation', () => {
    const accept = parseNotificationActionMessage({
      type: 'notification-action',
      action: 'accept',
      data: { type: 'call', conversationId: 'c1' },
    });
    expect(applyNotificationMute(accept!)).toBe(false);

    const withoutConversation = parseNotificationActionMessage({
      type: 'notification-action',
      action: 'mute',
      data: { type: 'message' },
    });
    expect(applyNotificationMute(withoutConversation!)).toBe(false);
  });

  it('setzt die Badge-Einstellung unabhängig (Default an)', () => {
    const { result } = renderHook(() => usePreferences());
    expect(result.current.notifications.unreadBadge).toBe(true);
  });
});

describe('Benachrichtigungs-Aktionen: Composer-Fokus', () => {
  it('fokussiert das Nachrichtenfeld, sobald es existiert', () => {
    vi.useFakeTimers();
    const textarea = document.createElement('textarea');
    textarea.setAttribute('data-testid', 'message-input');
    document.body.appendChild(textarea);
    const focus = vi.spyOn(textarea, 'focus');

    focusComposer();
    expect(focus).toHaveBeenCalled();

    textarea.remove();
    vi.useRealTimers();
  });

  it('wartet kurz auf ein noch nicht gerendertes Feld', () => {
    vi.useFakeTimers();
    focusComposer(2);

    const textarea = document.createElement('textarea');
    textarea.setAttribute('data-testid', 'message-input');
    document.body.appendChild(textarea);
    const focus = vi.spyOn(textarea, 'focus');

    // Fokus-Retry läuft über setTimeout(60): mit Fake-Timern deterministisch
    // vorspulen statt auf die echte Uhr zu warten.
    vi.advanceTimersByTime(70);
    expect(focus).toHaveBeenCalled();
    textarea.remove();
    vi.useRealTimers();
  });
});
