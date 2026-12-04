import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  closeUsers,
  createDm,
  openDm,
  pinMessage,
  registerUser,
  sendMessage,
  unpinMessage,
} from './helpers';

test.describe('Pins', () => {
  test('Pin → Zähler/Pin-Liste, Sprung, Unpin und WS-Sync in zweitem Kontext', async ({
    browser,
  }) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(alice, bob);
      await openDm(bob.page, alice.displayName);
      const marker = `pin-${randomBytes(4).toString('hex')}`;
      await sendMessage(bob.page, marker);

      const pinsButton = alice.page.getByTestId('conversation-pins');
      await expect(pinsButton).toHaveAttribute('aria-label', 'Pins (0)');

      await pinMessage(alice.page, marker);
      await expect(pinsButton).toHaveAttribute('aria-label', 'Pins (1)');
      // WS-Update: Bobs offene DM sieht den Pin ohne Reload.
      await expect(bob.page.getByTestId('conversation-pins')).toHaveAttribute(
        'aria-label',
        'Pins (1)',
        { timeout: 30_000 },
      );

      await pinsButton.click();
      const panel = alice.page.getByTestId('pins-panel');
      await expect(panel).toBeVisible();
      await expect(panel.getByTestId('pin-item')).toHaveCount(1);
      await expect(panel).toContainText(marker);

      // Klick auf den Pin springt zur Nachricht und schließt die Liste.
      await panel.getByTestId('pin-item').click();
      await expect(panel).toHaveCount(0);
      await expect(alice.page.locator('[data-highlighted="true"]')).toContainText(marker);

      await unpinMessage(alice.page, marker);
      await expect(pinsButton).toHaveAttribute('aria-label', 'Pins (0)', { timeout: 30_000 });
      await expect(bob.page.getByTestId('conversation-pins')).toHaveAttribute(
        'aria-label',
        'Pins (0)',
        { timeout: 30_000 },
      );

      await pinsButton.click();
      await expect(alice.page.getByTestId('pins-panel')).toBeVisible();
      await expect(alice.page.getByTestId('pin-item')).toHaveCount(0);
      await expect(alice.page.getByTestId('pins-panel')).toContainText(
        'Noch keine angepinnten Nachrichten.',
      );
    } finally {
      await closeUsers(alice, bob);
    }
  });
});
