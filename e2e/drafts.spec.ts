import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { closeUsers, createDm, openConversation, registerUser } from './helpers';

test.describe('Entwürfe', () => {
  test('Entwurf überlebt Konversationswechsel und verschwindet nach dem Senden', async ({
    browser,
  }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const carol = await registerUser(browser, 'carol');

    try {
      await createDm(alice, bob);
      await createDm(alice, carol);

      const input = alice.page.getByTestId('message-input');
      const draft = `entwurf-${randomBytes(4).toString('hex')}`;

      // DM mit Bob öffnen und Text eingeben, ohne zu senden.
      await openConversation(alice.page, bob.displayName);
      await input.fill(draft);
      await expect(input).toHaveValue(draft);

      // Zu Carol wechseln: dort ist der Composer leer (Entwurf ist pro Konversation).
      await openConversation(alice.page, carol.displayName);
      await expect(input).toHaveValue('');

      // Zurück zu Bob: Entwurf ist wiederhergestellt.
      await openConversation(alice.page, bob.displayName);
      await expect(input).toHaveValue(draft);

      // Senden leert den Composer und entfernt den Entwurf.
      await alice.page.getByTestId('message-send').click();
      await expect(alice.page.getByText(draft, { exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(input).toHaveValue('');

      // Auch nach erneutem Wechsel ist kein Entwurf mehr gespeichert.
      await openConversation(alice.page, carol.displayName);
      await openConversation(alice.page, bob.displayName);
      await expect(input).toHaveValue('');
    } finally {
      await closeUsers(alice, bob, carol);
    }
  });
});
