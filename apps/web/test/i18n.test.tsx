// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  I18nProvider,
  LANGUAGE_STORAGE_KEY,
  translate,
  useI18n,
} from '../src/i18n/I18nProvider';
import { de } from '../src/i18n/messages.de';
import { en } from '../src/i18n/messages.en';

vi.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({
    signIn: vi.fn(),
    completeMfa: vi.fn(),
    signInWithPasskey: vi.fn(),
  }),
}));

import { LoginPage } from '../src/pages/Login';

function renderLogin(): void {
  render(
    <MemoryRouter>
      <I18nProvider>
        <LoginPage />
      </I18nProvider>
    </MemoryRouter>,
  );
}

/** Kleiner Harness: genau die Labels, die in Login/Settings sichtbar sind. */
function SwitchHarness(): ReactNode {
  const { language, setLanguage, t } = useI18n();
  return (
    <div>
      <p data-testid="login-label">{t('login.submit')}</p>
      <p data-testid="settings-label">{t('settings.title')}</p>
      <p data-testid="language">{language}</p>
      <button type="button" onClick={() => setLanguage(language === 'de' ? 'en' : 'de')}>
        switch
      </button>
    </div>
  );
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.lang = '';
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('i18n: Schlüsselmengen', () => {
  it('DE und EN haben exakt dieselben Schlüssel', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
  });

  it('keine leeren Übersetzungen', () => {
    for (const [key, value] of Object.entries(de)) {
      expect(value, `de:${key}`).not.toBe('');
    }
    for (const [key, value] of Object.entries(en)) {
      expect(value, `en:${key}`).not.toBe('');
    }
  });

  it('interpoliert Platzhalter und Plural', () => {
    expect(translate('de', 'register.passwordHint', { min: 10 })).toContain('10');
    expect(translate('en', 'chat.members', { count: 1 })).toBe('1 member');
    expect(translate('en', 'chat.members', { count: 3 })).toBe('3 members');
    expect(translate('de', 'chat.members', { count: 1 })).toBe('1 Mitglied');
  });

  it('fällt bei fehlendem EN-Schlüssel auf Deutsch zurück', () => {
    const table = en as Record<string, string>;
    const saved = table['time.today'];
    delete table['time.today'];
    try {
      expect(translate('en', 'time.today')).toBe(de['time.today']);
    } finally {
      table['time.today'] = saved ?? de['time.today'];
    }
  });
});

describe('i18n: Umschalten und Persistenz', () => {
  it('Standard ist Deutsch und setzt <html lang="de">', () => {
    renderLogin();
    expect(screen.getByRole('button', { name: 'Anmelden' })).toBeTruthy();
    expect(document.documentElement.lang).toBe('de');
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();
  });

  it('gespeichertes Englisch wird beim Start verwendet', () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    renderLogin();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(document.documentElement.lang).toBe('en');
  });

  it('Umschalten wirkt sofort, persistiert und aktualisiert <html lang>', () => {
    render(
      <I18nProvider>
        <SwitchHarness />
      </I18nProvider>,
    );

    expect(screen.getByTestId('login-label').textContent).toBe('Anmelden');
    expect(screen.getByTestId('settings-label').textContent).toBe('Einstellungen');

    fireEvent.click(screen.getByRole('button', { name: 'switch' }));

    expect(screen.getByTestId('login-label').textContent).toBe('Sign in');
    expect(screen.getByTestId('settings-label').textContent).toBe('Settings');
    expect(screen.getByTestId('language').textContent).toBe('en');
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('en');
    expect(document.documentElement.lang).toBe('en');

    fireEvent.click(screen.getByRole('button', { name: 'switch' }));
    expect(screen.getByTestId('login-label').textContent).toBe('Anmelden');
    expect(document.documentElement.lang).toBe('de');
  });
});
