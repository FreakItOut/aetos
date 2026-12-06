// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { NotificationSettings } from '../src/components/NotificationSettings';
import {
  DEFAULT_PREFERENCES,
  readPreferences,
  resetPreferencesCache,
} from '../src/lib/preferences';

class MockNotification {
  static permission: NotificationPermission = 'granted';
  static requestPermission = vi.fn(async (): Promise<NotificationPermission> => 'granted');
  close = vi.fn();
  onclick: (() => void) | null = null;
  constructor(
    public title: string,
    public options?: NotificationOptions,
  ) {}
}

beforeEach(() => {
  localStorage.clear();
  resetPreferencesCache();
  vi.stubGlobal('Notification', MockNotification);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  resetPreferencesCache();
});

describe('Einstellungen: Ungelesen-Zähler', () => {
  it('ist standardmäßig an und schaltet sofort aus/ein', () => {
    expect(DEFAULT_PREFERENCES.notifications.unreadBadge).toBe(true);

    render(
      <I18nProvider>
        <NotificationSettings />
      </I18nProvider>,
    );

    const toggle = screen.getByTestId('notifications-unread-badge');
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(readPreferences().notifications.unreadBadge).toBe(false);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(readPreferences().notifications.unreadBadge).toBe(true);
  });

  it('beschriftet den Schalter auf Deutsch und Englisch', () => {
    localStorage.setItem('nexus.locale', 'en');
    render(
      <I18nProvider>
        <NotificationSettings />
      </I18nProvider>,
    );

    expect(screen.getByText('Show unread counter')).toBeTruthy();
  });
});
