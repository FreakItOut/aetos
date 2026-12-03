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

const sidebarItems = 'aside[aria-label="Seitenleiste"] li';

test.describe('Suche', () => {
  test('Konversationsfilter, Leerzustand, Reset und Nachrichtensuche', async ({ browser }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const carol = await registerUser(browser, 'carol');

    try {
      // Zwei DMs als Filterkandidaten.
      await createDm(alice, bob);
      await createDm(alice, carol);

      // Auf Mobile ist die Liste nur im geöffneten Drawer bedienbar.
      await ensureSidebar(alice.page);
      const items = alice.page.locator(sidebarItems);
      const filter = alice.page.getByTestId('conversation-search');
      await expect(items).toHaveCount(2, { timeout: 45_000 });
      await expect(filter).toBeVisible();

      // ── Filter: nur Bobs DM bleibt übrig. ─────────────────────────────
      await filter.fill(bob.displayName);
      await expect(items).toHaveCount(1, { timeout: 10_000 });
      await expect(items.first()).toContainText(bob.displayName);
      await expect(items.filter({ hasText: carol.displayName })).toHaveCount(0);

      // Reset über das ✕ im Suchfeld.
      await alice.page.getByTestId('conversation-search-clear').click();
      await expect(items).toHaveCount(2, { timeout: 10_000 });

      // ── Leerzustand + Reset-Button. ───────────────────────────────────
      await filter.fill(`kein-treffer-${randomBytes(4).toString('hex')}`);
      await expect(alice.page.getByText('Keine Treffer')).toBeVisible({ timeout: 10_000 });
      await expect(items).toHaveCount(0);
      await alice.page.getByText('Filter zurücksetzen', { exact: true }).click();
      await expect(items).toHaveCount(2, { timeout: 10_000 });

      // ── Nachrichtensuche im Verlauf. ──────────────────────────────────
      await openConversation(alice.page, bob.displayName);
      const marker = `suchwort-${randomBytes(4).toString('hex')}`;
      await sendMessage(alice.page, `erste Nachricht ${marker}`);
      await sendMessage(alice.page, `zweite Nachricht ${marker}`);

      await alice.page.getByTestId('message-search-toggle').click();
      const searchBar = alice.page.getByTestId('message-search');
      const counter = alice.page.getByTestId('message-search-count');
      await expect(searchBar).toBeVisible();
      await expect(counter).toBeVisible();
      await expect(counter).toHaveText('0 Treffer');

      await alice.page.getByTestId('message-search-input').fill(marker);
      await expect(counter).toHaveText('1 von 2', { timeout: 10_000 });
      await expect(alice.page.getByTestId('message-search-hit')).toHaveCount(2, {
        timeout: 10_000,
      });

      // Escape schließt die Suche (Fokus liegt im Suchfeld).
      await alice.page.keyboard.press('Escape');
      await expect(searchBar).toHaveCount(0, { timeout: 10_000 });
    } finally {
      await closeUsers(alice, bob, carol);
    }
  });
});
