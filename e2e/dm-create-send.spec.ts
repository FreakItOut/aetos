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

/**
 * Regression: Nach „Neue Konversation" (DM) muss sofortiges Tippen/Senden in
 * der neuen DM landen — ohne die Konversation vorher explizit zu öffnen.
 */
test.describe('DM anlegen und sofort senden', () => {
  test('erste und zweite DM direkt nach dem Anlegen beschicken', async ({ browser }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const carol = await registerUser(browser, 'carol');

    try {
      const marker = `dm-create-${randomBytes(4).toString('hex')}`;

      // Erste DM: zuvor ist keine Konversation ausgewählt.
      await createDm(alice, bob);
      const toBob = `${marker}-bob`;
      await sendMessage(alice.page, toBob);

      // Zweite DM bei bereits geöffneter Bob-DM. Bewusst OHNE Warten auf das
      // Dialog-Schließen: Der Composer muss während des Wechsels gesperrt sein
      // und darf erst für die neue Konversation Eingaben annehmen.
      await ensureSidebar(alice.page);
      await alice.page.getByTestId('conversation-create').click();
      await alice.page.getByTestId('conversation-dm').click();
      await alice.page.getByTestId('conversation-handles').fill(carol.handle);
      await alice.page.getByTestId('conversation-submit').click();
      const toCarol = `${marker}-carol`;
      await sendMessage(alice.page, toCarol);

      // Nachricht liegt in der Carol-DM …
      await expect(alice.page.getByText(toCarol, { exact: true })).toBeVisible({
        timeout: 45_000,
      });
      // … und ist serverbestätigt, bevor umgeschaltet wird. Das hält den Test
      // deterministisch: kein noch laufendes Sende-Ergebnis beim Threadwechsel.
      await expect(
        alice.page.locator('main li').filter({ hasText: toCarol }).first(),
      ).toContainText('gesendet', { timeout: 45_000 });

      const main = alice.page.locator('main');
      // … und nicht versehentlich in der zuvor offenen Bob-DM.
      await openConversation(alice.page, bob.displayName);
      // Umschaltung ist erst abgeschlossen, wenn der Header die Bob-DM zeigt —
      // sonst würde die Abwesenheitsprüfung noch den Carol-Thread sehen.
      await expect(
        main
          .locator('header')
          .getByRole('heading', { level: 2, name: bob.displayName, exact: true }),
      ).toBeVisible({ timeout: 45_000 });
      await expect(main.getByText(toBob, { exact: true })).toBeVisible({
        timeout: 45_000,
      });
      await expect(main.getByText(toCarol, { exact: true })).toHaveCount(0, {
        timeout: 45_000,
      });

      await openConversation(alice.page, carol.displayName);
      await expect(
        main
          .locator('header')
          .getByRole('heading', { level: 2, name: carol.displayName, exact: true }),
      ).toBeVisible({ timeout: 45_000 });
      await expect(main.getByText(toCarol, { exact: true })).toBeVisible({
        timeout: 45_000,
      });
    } finally {
      await closeUsers(alice, bob, carol);
    }
  });

  /**
   * Harter Pfad (WS-/Thread-Race, Client ≤1.1.1): Carol-Send abschicken und
   * SOFORT zu Bob wechseln — ohne auf „gesendet" oder die Serverantwort zu
   * warten. Die eingehende Sync-Kopie darf niemals im Bob-Thread landen;
   * zurück in Carol ist die Nachricht genau einmal sichtbar.
   */
  test('Wechsel direkt nach dem Absenden: Carol erscheint nicht in Bob', async ({ browser }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const carol = await registerUser(browser, 'carol');

    try {
      const marker = `dm-race-${randomBytes(4).toString('hex')}`;
      await createDm(alice, bob);
      const toBob = `${marker}-bob`;
      await sendMessage(alice.page, toBob);

      await ensureSidebar(alice.page);
      await alice.page.getByTestId('conversation-create').click();
      await alice.page.getByTestId('conversation-dm').click();
      await alice.page.getByTestId('conversation-handles').fill(carol.handle);
      await alice.page.getByTestId('conversation-submit').click();

      const toCarol = `${marker}-carol`;
      await alice.page.getByTestId('message-input').fill(toCarol);
      await alice.page.getByTestId('message-send').click();

      // Ohne jedes Warten auf „gesendet"/Serverbestaetigung sofort wechseln.
      const main = alice.page.locator('main');
      await openConversation(alice.page, bob.displayName);
      await expect(
        main
          .locator('header')
          .getByRole('heading', { level: 2, name: bob.displayName, exact: true }),
      ).toBeVisible({ timeout: 45_000 });

      // Bobs eigene Nachricht ist da, Carols darf hier nie auftauchen.
      await expect(main.getByText(toBob, { exact: true })).toBeVisible({ timeout: 45_000 });
      await expect(main.getByText(toCarol, { exact: true })).toHaveCount(0, {
        timeout: 45_000,
      });

      // Zurück in die Carol-DM: genau eine Kopie, kein Duplikat.
      await openConversation(alice.page, carol.displayName);
      await expect(
        main
          .locator('header')
          .getByRole('heading', { level: 2, name: carol.displayName, exact: true }),
      ).toBeVisible({ timeout: 45_000 });
      await expect(main.getByText(toCarol, { exact: true })).toHaveCount(1, {
        timeout: 45_000,
      });

      // Und Bob bleibt weiterhin sauber.
      await openConversation(alice.page, bob.displayName);
      await expect(main.getByText(toCarol, { exact: true })).toHaveCount(0, {
        timeout: 45_000,
      });
    } finally {
      await closeUsers(alice, bob, carol);
    }
  });
});
