import { expect, test } from '@playwright/test';
import { closeUsers, createDm, ensureSidebar, openDm, registerUser, sendMessage } from './helpers';

test.describe('Suchfilter', () => {
  test('von:/hat:datei in lokaler und globaler Suche', async ({ browser }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(alice, bob);
      await openDm(bob.page, alice.displayName);

      await sendMessage(bob.page, 'Nachricht von Bob für die Suche');
      // Erst wenn Alice Bobs Nachricht entschlüsselt hat, antwortet sie: sonst
      // starten beide Seiten gleichzeitig eine neue X3DH-Session (App-Race,
      // siehe Bericht) und die Folge-Nachrichten sind nicht entschlüsselbar.
      await expect(
        alice.page.getByText('Nachricht von Bob für die Suche', { exact: true }),
      ).toBeVisible({ timeout: 45_000 });
      await sendMessage(alice.page, 'Antwort von Alice für die Suche');
      await expect(
        bob.page.getByText('Antwort von Alice für die Suche', { exact: true }),
      ).toBeVisible({ timeout: 45_000 });
      await bob.page.getByTestId('message-attach-input').setInputFiles({
        name: 'filter-datei.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Inhalt der Suchfilter-Datei', 'utf8'),
      });
      await expect(
        alice.page.locator('main li').filter({ hasText: 'filter-datei.txt' }),
      ).toBeVisible({ timeout: 90_000 });

      // ── Lokale Nachrichtensuche. ──────────────────────────────────────
      await alice.page.getByTestId('message-search-toggle').click();
      const input = alice.page.getByTestId('message-search-input');
      const counter = alice.page.getByTestId('message-search-count');

      await input.fill(`von:${bob.handle}`);
      await expect(counter).toHaveText('1 von 2', { timeout: 15_000 });

      await input.fill('hat:datei');
      await expect(counter).toHaveText('1 von 1', { timeout: 15_000 });

      await input.fill(`von:${bob.handle} hat:datei`);
      await expect(counter).toHaveText('1 von 1', { timeout: 15_000 });

      await input.fill(`von:${alice.handle}`);
      await expect(counter).toHaveText('1 von 1', { timeout: 15_000 });
      await alice.page.getByTestId('message-search-close').click();

      // ── Globale Suche. ────────────────────────────────────────────────
      await ensureSidebar(alice.page);
      await alice.page.getByTestId('global-search-open').click();
      const dialog = alice.page.getByTestId('global-search-dialog');
      await expect(dialog).toBeVisible();
      const globalInput = alice.page.getByTestId('global-search-input');

      await globalInput.fill('hat:datei');
      await alice.page.getByTestId('global-search-submit').click();
      await expect(alice.page.getByTestId('global-search-hit')).toHaveCount(1, {
        timeout: 45_000,
      });
      await expect(alice.page.getByTestId('global-search-group')).toHaveCount(1);

      await globalInput.fill(`von:${bob.handle}`);
      await alice.page.getByTestId('global-search-submit').click();
      await expect(alice.page.getByTestId('global-search-hit')).toHaveCount(2, {
        timeout: 45_000,
      });
    } finally {
      await closeUsers(alice, bob);
    }
  });
});
