// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
  status: 'ready' as 'locked' | 'unlocking' | 'ready',
  lock: vi.fn(),
}));

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({ status: h.status, lock: h.lock }),
}));

import {
  AUTO_LOCK_GRACE_MS,
  resetAutoLockForTests,
  setAutoLockCallActive,
  useAutoLock,
} from '../src/lib/autoLock';
import {
  DEFAULT_PREFERENCES,
  PREFERENCES_STORAGE_KEY,
  readPreferences,
  resetPreferencesCache,
  updatePreferences,
} from '../src/lib/preferences';
import { PrivacySettingsCard } from '../src/components/FunctionSettings';

const MINUTE = 60_000;

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

function setPrivacy(
  patch: Partial<typeof DEFAULT_PREFERENCES.privacy>,
): void {
  updatePreferences({
    privacy: { ...readPreferences().privacy, ...patch },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  resetPreferencesCache();
  resetAutoLockForTests();
  h.status = 'ready';
  h.lock.mockReset();
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'visible',
  });
});

afterEach(() => {
  resetAutoLockForTests();
  resetPreferencesCache();
  localStorage.clear();
});

describe('E2EE-Auto-Lock', () => {
  it('sperrt nach den standardmäßigen 15 Minuten Inaktivität', () => {
    expect(DEFAULT_PREFERENCES.privacy.autoLockMinutes).toBe(15);
    const { result } = renderHook(() => useAutoLock());

    act(() => {
      vi.advanceTimersByTime(15 * MINUTE - 1);
    });
    expect(h.lock).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(h.lock).toHaveBeenCalledTimes(1);
    expect(result.current.notice).toBe(true);
  });

  it('verlängert den Timer durch Aktivität', () => {
    renderHook(() => useAutoLock());

    act(() => {
      vi.advanceTimersByTime(14 * MINUTE);
    });
    act(() => {
      window.dispatchEvent(new Event('pointerdown'));
    });
    act(() => {
      vi.advanceTimersByTime(14 * MINUTE);
    });
    act(() => {
      window.dispatchEvent(new Event('keydown'));
    });
    act(() => {
      vi.advanceTimersByTime(14 * MINUTE + 59_000);
    });
    expect(h.lock).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(h.lock).toHaveBeenCalledTimes(1);
  });

  it('sperrt bei „Nie" nicht', () => {
    setPrivacy({ autoLockMinutes: 0 });
    renderHook(() => useAutoLock());

    act(() => {
      vi.advanceTimersByTime(24 * 60 * MINUTE);
    });
    expect(h.lock).not.toHaveBeenCalled();
  });

  it('sperrt während eines aktiven Anrufs nicht; der Timer läuft danach weiter', () => {
    renderHook(() => useAutoLock());

    act(() => {
      setAutoLockCallActive(true);
    });
    act(() => {
      vi.advanceTimersByTime(15 * MINUTE);
    });
    expect(h.lock).not.toHaveBeenCalled();

    act(() => {
      setAutoLockCallActive(false);
    });
    act(() => {
      vi.advanceTimersByTime(15 * MINUTE);
    });
    expect(h.lock).toHaveBeenCalledTimes(1);
  });

  it('sperrt beim Verbergen erst nach der Gnadenfrist', () => {
    setPrivacy({ autoLockMinutes: 0, lockOnHide: true });
    renderHook(() => useAutoLock());

    act(() => {
      setVisibility('hidden');
    });
    act(() => {
      vi.advanceTimersByTime(AUTO_LOCK_GRACE_MS - 1_000);
    });
    expect(h.lock).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(h.lock).toHaveBeenCalledTimes(1);
  });

  it('bricht die Gnadenfrist ab, wenn der Tab wieder sichtbar wird', () => {
    setPrivacy({ autoLockMinutes: 0, lockOnHide: true });
    renderHook(() => useAutoLock());

    act(() => {
      setVisibility('hidden');
    });
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    act(() => {
      setVisibility('visible');
    });
    act(() => {
      vi.advanceTimersByTime(5 * MINUTE);
    });
    expect(h.lock).not.toHaveBeenCalled();
  });

  it('startet nach dem Entsperren (und nach manuellem Sperren) neu', () => {
    const { rerender } = renderHook(() => useAutoLock());

    act(() => {
      vi.advanceTimersByTime(10 * MINUTE);
    });

    // Manueller Lock: Status wechselt auf `locked`, der Timer wird verworfen.
    h.status = 'locked';
    rerender();
    act(() => {
      vi.advanceTimersByTime(60 * MINUTE);
    });
    expect(h.lock).not.toHaveBeenCalled();

    // Entsperren: frische 15 Minuten ab jetzt.
    h.status = 'ready';
    rerender();
    act(() => {
      vi.advanceTimersByTime(15 * MINUTE - 1);
    });
    expect(h.lock).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(h.lock).toHaveBeenCalledTimes(1);
  });

  it('sperrt nicht, während der Unlock-Screen aktiv ist', () => {
    h.status = 'locked';
    renderHook(() => useAutoLock());

    act(() => {
      vi.advanceTimersByTime(120 * MINUTE);
    });
    expect(h.lock).not.toHaveBeenCalled();
  });

  it('persistiert Auswahl und Toggle versioniert (Default 15 min)', () => {
    expect(readPreferences().privacy).toEqual({
      autoLockMinutes: 15,
      lockOnHide: false,
    });

    setPrivacy({ autoLockMinutes: 30, lockOnHide: true });

    const stored = JSON.parse(localStorage.getItem(PREFERENCES_STORAGE_KEY) ?? '{}') as {
      version?: number;
      data?: { privacy?: { autoLockMinutes?: number; lockOnHide?: boolean } };
    };
    expect(stored.version).toBe(4);
    expect(stored.data?.privacy).toEqual({ autoLockMinutes: 30, lockOnHide: true });

    resetPreferencesCache();
    expect(readPreferences().privacy).toEqual({
      autoLockMinutes: 30,
      lockOnHide: true,
    });
  });

  it('migriert v2-Preferences ohne privacy-Feld auf die Defaults', () => {
    localStorage.setItem(
      PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        data: {
          notifications: { ...DEFAULT_PREFERENCES.notifications, unreadBadge: false },
          chat: { ...DEFAULT_PREFERENCES.chat, readReceipts: false },
          calls: { ...DEFAULT_PREFERENCES.calls },
          mutedConversations: [],
        },
      }),
    );
    resetPreferencesCache();

    expect(readPreferences().privacy).toEqual({
      autoLockMinutes: 15,
      lockOnHide: false,
    });
    expect(readPreferences().notifications.unreadBadge).toBe(false);
    expect(readPreferences().chat.readReceipts).toBe(false);
  });

  it('Einstellungen unter Datenschutz schreiben in die Preferences', () => {
    render(<PrivacySettingsCard />);

    fireEvent.change(screen.getByTestId('privacy-auto-lock'), {
      target: { value: '30' },
    });
    expect(readPreferences().privacy.autoLockMinutes).toBe(30);

    fireEvent.click(screen.getByTestId('privacy-lock-on-hide'));
    expect(readPreferences().privacy.lockOnHide).toBe(true);
  });
});
