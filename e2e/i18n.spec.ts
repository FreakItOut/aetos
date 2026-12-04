import { expect, test } from '@playwright/test';
import {
  closeUsers,
  newProjectContext,
  openSettings,
  openSettingsSection,
  registerUser,
} from './helpers';

test.describe('i18n', () => {
  test('Deutsch → English → Reload persistiert → zurück auf Deutsch', async ({ browser }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');

    try {
      await expect(alice.page.locator('html')).toHaveAttribute('lang', 'de');
      await openSettings(alice.page);
      await expect(alice.page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible();
      await openSettingsSection(alice.page, 'appearance');

      await alice.page.getByTestId('language-en').click();
      await expect(alice.page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(alice.page.getByRole('heading', { name: 'Settings' })).toBeVisible();
      await expect(alice.page.getByRole('heading', { name: 'Language' })).toBeVisible();
      await expect(alice.page.getByTestId('language-en')).toHaveAttribute('aria-pressed', 'true');
      expect(await alice.page.evaluate(() => localStorage.getItem('nexus.locale'))).toBe('en');

      // Reload auf /settings: Sprache bleibt Englisch.
      await alice.page.reload();
      await expect(alice.page.getByRole('heading', { name: 'Settings' })).toBeVisible({
        timeout: 45_000,
      });
      await expect(alice.page.locator('html')).toHaveAttribute('lang', 'en');
      await openSettingsSection(alice.page, 'appearance');

      // Zurück auf Deutsch (persistiert ebenfalls).
      await alice.page.getByTestId('language-de').click();
      await expect(alice.page.locator('html')).toHaveAttribute('lang', 'de');
      await expect(alice.page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible();
      await alice.page.reload();
      await expect(alice.page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible({
        timeout: 45_000,
      });
      await expect(alice.page.locator('html')).toHaveAttribute('lang', 'de');
      expect(await alice.page.evaluate(() => localStorage.getItem('nexus.locale'))).toBe('de');
    } finally {
      await closeUsers(alice);
    }
  });

  test('Login-Titel folgt der gespeicherten Sprache', async ({ browser }) => {
    const context = await newProjectContext(browser);
    const page = await context.newPage();

    try {
      await page.addInitScript(() => {
        try {
          localStorage.setItem('nexus.locale', 'en');
        } catch {
          // about:blank o. Ä. — die nächste Navigation setzt es erneut.
        }
      });
      await page.goto('/login');
      await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
      await expect(page.getByText('Sign in to FreakItOut.', { exact: true })).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    } finally {
      await context.close().catch(() => undefined);
    }
  });
});
