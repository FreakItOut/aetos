import { expect, test } from '@playwright/test';
import { closeUsers, createDm, ensureSidebar, registerUser } from './helpers';

test.describe('Konversations-Organisation', () => {
  test('Favorit + Filter, Archivieren, Archiv-Filter und Wiederherstellen', async ({ browser }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const carol = await registerUser(browser, 'carol');

    try {
      await createDm(alice, bob);
      await createDm(alice, carol);
      await ensureSidebar(alice.page);

      const items = alice.page.locator('aside[aria-label="Seitenleiste"] li');
      await expect(items).toHaveCount(2, { timeout: 30_000 });

      const bobItem = items.filter({ hasText: bob.displayName }).first();
      const carolItem = items.filter({ hasText: carol.displayName }).first();

      // ── Favorit toggeln und Filter. ───────────────────────────────────
      const favorite = bobItem.getByTestId('conversation-favorite');
      await expect(favorite).toHaveAttribute('aria-pressed', 'false');
      await favorite.click();
      await expect(favorite).toHaveAttribute('aria-pressed', 'true');

      await alice.page.getByTestId('conversation-filter-favorites').click();
      await expect(items).toHaveCount(1, { timeout: 15_000 });
      await expect(items.first()).toContainText(bob.displayName);
      await expect(items.filter({ hasText: carol.displayName })).toHaveCount(0);

      await alice.page.getByTestId('conversation-filter-all').click();
      await expect(items).toHaveCount(2, { timeout: 15_000 });

      // ── Archivieren → aus „Alle“ verschwunden. ────────────────────────
      await carolItem.getByTestId('conversation-archive').click();
      await expect(items).toHaveCount(1, { timeout: 15_000 });
      await expect(items.filter({ hasText: carol.displayName })).toHaveCount(0);
      await expect(items.first()).toContainText(bob.displayName);

      await alice.page.getByTestId('conversation-filter-archived').click();
      await expect(items).toHaveCount(1, { timeout: 15_000 });
      await expect(items.first()).toContainText(carol.displayName);
      await expect(items.filter({ hasText: bob.displayName })).toHaveCount(0);

      // ── Wiederherstellen aus dem Archiv-Filter. ───────────────────────
      await items.first().getByTestId('conversation-archive').click();
      await expect(items).toHaveCount(0, { timeout: 15_000 });
      await expect(alice.page.getByText('Keine Chats in diesem Filter.')).toBeVisible();

      await alice.page.getByTestId('conversation-filter-all').click();
      await expect(items).toHaveCount(2, { timeout: 15_000 });
      await expect(items.filter({ hasText: carol.displayName })).toHaveCount(1);
    } finally {
      await closeUsers(alice, bob, carol);
    }
  });
});
