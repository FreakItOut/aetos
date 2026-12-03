import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { closeUsers, createDm, openDm, registerUser, sendMessage, unlockE2EE } from './helpers';

test.describe('Persistenz + E2EE-Unlock nach Reload', () => {
  test('Bob und Alice reloaden, entsperren und behalten den Verlauf ohne Duplikate', async ({
    browser,
  }) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(alice, bob);

      const first = `e2e-persist-${randomBytes(6).toString('hex')}`;
      await sendMessage(alice.page, first);

      await openDm(bob.page, alice.displayName);
      await expect(bob.page.getByText(first, { exact: true })).toBeVisible({ timeout: 45_000 });

      // Bob reloadet: E2EE ist gesperrt, der Unlock-Screen erscheint.
      await bob.page.reload();
      await unlockE2EE(bob.page, bob.passphrase);
      await openDm(bob.page, alice.displayName);
      await expect(bob.page.getByText(first, { exact: true })).toHaveCount(1, {
        timeout: 45_000,
      });

      // Bob antwortet, dann reloadet Alice.
      const reply = `e2e-persist-reply-${randomBytes(6).toString('hex')}`;
      await sendMessage(bob.page, reply);
      await expect(alice.page.getByText(reply, { exact: true })).toBeVisible({ timeout: 45_000 });

      await alice.page.reload();
      await unlockE2EE(alice.page, alice.passphrase);
      await openDm(alice.page, bob.displayName);
      await expect(alice.page.getByText(first, { exact: true })).toHaveCount(1, {
        timeout: 45_000,
      });
      await expect(alice.page.getByText(reply, { exact: true })).toHaveCount(1, {
        timeout: 45_000,
      });
    } finally {
      await closeUsers(alice, bob);
    }
  });
});
