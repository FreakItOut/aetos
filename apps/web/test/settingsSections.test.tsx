// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { DRAFT_KEY_PREFIX } from '../src/chat/drafts';

vi.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ profile: null, reloadProfile: vi.fn() }),
}));

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({
    status: 'ready',
    fingerprint: 'fp',
    lock: vi.fn(),
    resetLocalData: vi.fn(),
  }),
}));

vi.mock('../src/lib/client', () => ({
  apiClient: {
    sessions: vi.fn().mockResolvedValue([]),
    devices: vi.fn().mockResolvedValue([]),
    passkeys: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../src/components/NotificationSettings', () => ({
  NotificationSettings: () => null,
}));
vi.mock('../src/components/ServerSettings', () => ({ ServerSettings: () => null }));
vi.mock('../src/notifications/PushSettings', () => ({ PushSettings: () => null }));
vi.mock('../src/e2ee/KeyBackupActions', () => ({ KeyBackupActions: () => null }));
vi.mock('../src/e2ee/ResetE2EEAction', () => ({ ResetE2EEAction: () => null }));

import { SettingsPage } from '../src/pages/Settings';

function renderSettings(path = '/settings'): void {
  render(
    <MemoryRouter initialEntries={[path]}>
      <I18nProvider>
        <SettingsPage />
      </I18nProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('Einstellungen: Sektions-Navigation', () => {
  it('zeigt alle Sektionen in der Desktop-Navigation', () => {
    renderSettings();
    for (const id of [
      'account',
      'appearance',
      'notifications',
      'chat',
      'calls',
      'privacy',
      'security',
      'data',
      'about',
    ]) {
      expect(screen.getByTestId(`settings-nav-${id}`)).toBeTruthy();
    }
  });

  it('startet bei Konto und wechselt per Klick die sichtbare Sektion', () => {
    renderSettings();
    const account = screen.getByTestId('settings-section-account');
    const appearance = screen.getByTestId('settings-section-appearance');
    expect(account.hasAttribute('hidden')).toBe(false);
    expect(appearance.hasAttribute('hidden')).toBe(true);

    const nav = screen.getByTestId('settings-nav-appearance');
    nav.focus();
    expect(document.activeElement).toBe(nav);
    fireEvent.click(nav);

    expect(appearance.hasAttribute('hidden')).toBe(false);
    expect(account.hasAttribute('hidden')).toBe(true);
    expect(nav.getAttribute('aria-current')).toBe('page');
  });

  it('öffnet ?section=security direkt (Geräte-Hinweis)', () => {
    renderSettings('/settings?section=security');
    expect(screen.getByTestId('settings-section-security').hasAttribute('hidden')).toBe(false);
    expect(screen.getByTestId('settings-section-account').hasAttribute('hidden')).toBe(true);
  });

  it('wechselt mobil über die Auswahl', () => {
    renderSettings();
    const mobileNav = screen.getByTestId('settings-mobile-nav');
    expect(mobileNav.className).toContain('sticky');
    expect(mobileNav.className).toContain('top-0');
    expect(mobileNav.className).toContain('backdrop-blur');
    expect(mobileNav.getAttribute('style')).toContain('safe-area-inset-top');

    fireEvent.change(screen.getByTestId('settings-section-select'), {
      target: { value: 'data' },
    });
    expect(screen.getByTestId('settings-section-data').hasAttribute('hidden')).toBe(false);
    expect(screen.getByTestId('settings-section-account').hasAttribute('hidden')).toBe(true);
  });

  it('Darstellung wirkt auch aus den Einstellungen sofort', () => {
    renderSettings();
    fireEvent.click(screen.getByTestId('settings-nav-appearance'));
    fireEvent.click(screen.getByTestId('appearance-theme-warm'));
    expect(document.documentElement.dataset.theme).toBe('warm');
  });

  it('löscht lokale Entwürfe in der Daten-Sektion', () => {
    localStorage.setItem(`${DRAFT_KEY_PREFIX}c1`, 'Hallo');
    localStorage.setItem(`${DRAFT_KEY_PREFIX}c2`, 'Welt');
    renderSettings();
    fireEvent.click(screen.getByTestId('settings-nav-data'));
    fireEvent.click(screen.getByTestId('settings-clear-drafts'));

    expect(localStorage.getItem(`${DRAFT_KEY_PREFIX}c1`)).toBeNull();
    expect(localStorage.getItem(`${DRAFT_KEY_PREFIX}c2`)).toBeNull();
    expect(screen.getByTestId('settings-section-data').textContent).toContain(
      'Entwürfe gelöscht',
    );
  });
});
