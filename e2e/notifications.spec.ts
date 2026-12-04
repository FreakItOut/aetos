import { expect, test, type Page } from '@playwright/test';
import { closeUsers, openSettings, openSettingsSection, registerUser, unlockE2EE } from './helpers';

/**
 * Zählt Aufrufe von `Notification.requestPermission()` und kann die
 * Berechtigung über `localStorage['e2e.notify.permission']` auf `default`
 * bzw. `denied` festhalten (Headless-Chromium meldet sonst `denied`).
 * So lässt sich beweisen, dass die App ohne Nutzerklick keinen Prompt auslöst.
 */
async function installNotificationProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const state = window as unknown as { __notificationRequestCount: number };
    state.__notificationRequestCount = 0;

    let forced: string | null = null;
    try {
      forced = localStorage.getItem('e2e.notify.permission');
    } catch {
      forced = null;
    }
    if (forced === 'default' || forced === 'denied') {
      Object.defineProperty(Notification, 'permission', {
        configurable: true,
        get: () => forced,
      });
    }

    Object.defineProperty(Notification, 'requestPermission', {
      configurable: true,
      writable: true,
      value: () => {
        state.__notificationRequestCount += 1;
        return Promise.resolve(Notification.permission);
      },
    });
  });
}

async function notificationRequestCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (window as unknown as { __notificationRequestCount?: number }).__notificationRequestCount ??
      -1,
  );
}

/**
 * Nach einem Reload ist E2EE meist gesperrt, kann aber kurzzeitig entsperrt
 * bleiben (Session-Grace). Nur entsperren, wenn der Passphrase-Screen erscheint.
 */
async function unlockIfNeeded(page: Page, passphrase: string): Promise<void> {
  const input = page.getByTestId('e2ee-passphrase');
  await expect(input.or(page.getByTestId('conversation-create'))).toBeVisible({
    timeout: 45_000,
  });
  if (await input.isVisible().catch(() => false)) await unlockE2EE(page, passphrase);
}

test.describe('Benachrichtigungs-Einstellungen', () => {
  test('Status sichtbar, kein Auto-Prompt ohne Berechtigung, Status folgt Grant', async ({
    browser,
  }) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');

    try {
      // Probe vor dem Reload installieren: sie läuft vor den App-Skripten.
      await installNotificationProbe(alice.page);
      await alice.page.evaluate(() => localStorage.setItem('e2e.notify.permission', 'default'));
      await alice.page.reload();
      await unlockIfNeeded(alice.page, alice.passphrase);
      await openSettings(alice.page);
      await openSettingsSection(alice.page, 'notifications');

      const status = alice.page.getByTestId('notifications-status');
      await expect(status).toBeVisible({ timeout: 30_000 });
      await expect(status).toHaveAttribute('data-permission', 'default');
      await expect(status).toContainText('Nicht aktiviert');

      // Kein Auto-Prompt beim Laden der Einstellungen.
      expect(await notificationRequestCount(alice.page)).toBe(0);

      // Die Berechtigung wird erst auf Klick angefragt.
      await alice.page.getByTestId('notifications-enable').click();
      await expect.poll(() => notificationRequestCount(alice.page), { timeout: 10_000 }).toBe(1);
      await expect(status).toHaveAttribute('data-permission', 'default');
      await expect(alice.page.getByTestId('notifications-enable')).toBeVisible();

      // Inhalt standardmäßig aus und ohne Grant deaktiviert (liegt in „Datenschutz“).
      await openSettingsSection(alice.page, 'privacy');
      const content = alice.page.getByTestId('notifications-content');
      await expect(content).toBeVisible();
      await expect(content).toBeDisabled();
      await expect(content).toHaveAttribute('aria-checked', 'false');

      // ── Grant simulieren: Status wechselt zu „Erlaubt“. ───────────────
      await alice.page.evaluate(() => localStorage.removeItem('e2e.notify.permission'));
      await alice.context.grantPermissions(['notifications']);
      // Reload bleibt auf /settings; die Seite ist nicht E2EE-gated.
      await alice.page.reload();
      await expect(alice.page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible({
        timeout: 45_000,
      });
      await openSettingsSection(alice.page, 'notifications');

      await expect(status).toHaveAttribute('data-permission', 'granted', { timeout: 30_000 });
      await expect(status).toContainText('Erlaubt');
      const enabled = alice.page.getByTestId('notifications-enabled');
      await expect(enabled).toBeVisible();
      await expect(enabled).toBeChecked();
      await openSettingsSection(alice.page, 'privacy');
      await expect(content).toBeEnabled();
      await expect(content).toHaveAttribute('aria-checked', 'false');
    } finally {
      await closeUsers(alice);
    }
  });
});
