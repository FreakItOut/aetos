import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  closeUsers,
  createDm,
  ensureSidebar,
  openConversation,
  registerUser,
  sendMessage,
} from './helpers';

test.describe('Chatübergreifende Suche', () => {
  test('Lupe + Shortcut, Treffer, Klick öffnet Chat, Abbrechen', async ({ browser }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const carol = await registerUser(browser, 'carol');

    try {
      const marker = `globalsuche-${randomBytes(4).toString('hex')}`;
      await createDm(alice, bob);
      await createDm(alice, carol);

      // Erst nach explizitem Öffnen senden: direkt nach dem Create-Dialog kann
      // der Composer auf Desktop noch hinter dem schließenden Dialog liegen.
      await openConversation(alice.page, bob.displayName);
      await sendMessage(alice.page, `Nachricht an Bob ${marker}`);
      await openConversation(alice.page, carol.displayName);
      await sendMessage(alice.page, `Nachricht an Carol ${marker}`);

      // ── Öffnen über die Lupe in der Sidebar. ──────────────────────────
      await ensureSidebar(alice.page);
      await alice.page.getByTestId('global-search-open').click();
      const dialog = alice.page.getByTestId('global-search-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('heading', { name: 'Alle Chats durchsuchen' })).toBeVisible();

      await alice.page.getByTestId('global-search-input').fill(marker);
      await alice.page.getByTestId('global-search-submit').click();

      const hits = alice.page.getByTestId('global-search-hit');
      await expect(hits).toHaveCount(2, { timeout: 45_000 });
      await expect(alice.page.getByTestId('global-search-group')).toHaveCount(2);
      await expect(alice.page.getByTestId('global-search-results')).toContainText(marker);

      // ── Treffer öffnet die Konversation und hebt die Nachricht hervor. ─
      await hits.first().click();
      await expect(dialog).toHaveCount(0);
      await expect(alice.page.getByTestId('message-input')).toBeVisible({ timeout: 45_000 });
      const highlighted = alice.page.locator('[data-highlighted="true"]');
      await expect(highlighted).toHaveCount(1, { timeout: 45_000 });
      await expect(highlighted).toContainText(marker);

      // ── Shortcut Ctrl+Shift+F öffnet den Dialog erneut. ───────────────
      await alice.page.keyboard.press('Control+Shift+F');
      await expect(dialog).toBeVisible();

      // Abbrechen per Escape schließt ohne Treffer-Navigation.
      await alice.page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(alice.page.getByTestId('message-input')).toBeVisible();

      // Schließen-Button (Abbrechen) funktioniert ebenfalls.
      await ensureSidebar(alice.page);
      await alice.page.getByTestId('global-search-open').click();
      await expect(dialog).toBeVisible();
      await alice.page.getByTestId('global-search-close').click();
      await expect(dialog).toHaveCount(0);
    } finally {
      await closeUsers(alice, bob, carol);
    }
  });
});
