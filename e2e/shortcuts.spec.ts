import { expect, test } from '@playwright/test';
import { closeUsers, createDm, ensureSidebar, registerUser } from './helpers';

test.describe('Shortcut-Hilfe', () => {
  test('? öffnet die Hilfe, Escape schließt sie', async ({ browser }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(alice, bob);
      await alice.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

      await alice.page.keyboard.press('?');
      const dialog = alice.page.getByTestId('shortcuts-dialog');
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      await expect(dialog).toContainText('Tastaturkürzel');

      await alice.page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0, { timeout: 10_000 });

      // Auch der Sidebar-Button öffnet die Hilfe.
      await alice.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await ensureSidebar(alice.page);
      const opener = alice.page.getByTestId('shortcuts-open');
      await expect(opener).toBeVisible({ timeout: 15_000 });
      await opener.click();
      await expect(dialog).toBeVisible();
      await alice.page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    } finally {
      await closeUsers(alice, bob);
    }
  });
});
