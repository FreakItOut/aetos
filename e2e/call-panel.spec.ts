import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { closeUsers, createDm, openDm, registerUser, startCallAndAccept } from './helpers';

async function waitForActiveCall(page: Page): Promise<void> {
  const overlay = page.getByTestId('call-overlay');
  await expect(overlay).toBeVisible({ timeout: 45_000 });
  await expect(overlay.getByText(/Verbunden · /)).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId('participant')).toHaveCount(2, { timeout: 45_000 });
}

test.describe('Call-Panel (nicht-modal)', () => {
  test('Chat bleibt während eines Calls bedienbar, Escape beendet ihn nicht, mobil einklappbar', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(alice, bob);
      await openDm(bob.page, alice.displayName);

      await startCallAndAccept(alice, bob);
      await waitForActiveCall(alice.page);
      await waitForActiveCall(bob.page);

      const page = alice.page;
      const overlay = page.getByTestId('call-overlay');
      const composer = page.getByTestId('message-input');
      const viewport = page.viewportSize();

      // Kein Dialog/Vollbild-Backdrop: Call ist ein angedocktes Panel.
      await expect(page.locator('[aria-modal="true"]')).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(overlay).not.toHaveAttribute('aria-modal', /.*/);
      expect(await overlay.evaluate((element) => getComputedStyle(element).position)).not.toBe(
        'fixed',
      );
      const box = await overlay.boundingBox();
      expect(box).not.toBeNull();
      if (box !== null && viewport !== null) {
        // Panel bedeckt nie die komplette Fläche (Desktop: rechte Spalte, mobil: unten).
        expect(box.width < viewport.width || box.height < viewport.height).toBe(true);
      }

      // Composer ist sichtbar, editierbar und sendet während des Calls.
      await expect(composer).toBeVisible();
      await expect(composer).toBeEditable();
      const marker = `call-chat-${randomBytes(4).toString('hex')}`;
      await composer.fill(marker);
      await expect(composer).toHaveValue(marker);
      await page.getByTestId('message-send').click();
      await expect(page.getByText(marker, { exact: true })).toBeVisible({ timeout: 30_000 });

      // Escape beendet den Call bewusst nicht.
      await page.keyboard.press('Escape');
      await expect(overlay).toBeVisible();
      await expect(overlay.getByText(/Verbunden · /)).toBeVisible();
      await expect(page.getByTestId('participant')).toHaveCount(2);

      if (testInfo.project.name === 'mobile') {
        // Mobil: Panel auf die Call-Leiste einklappen und wieder öffnen.
        const collapse = page.getByTestId('call-collapse');
        await expect(collapse).toBeVisible();
        await collapse.click();
        await expect(overlay).toHaveAttribute('data-collapsed', 'true');
        await expect(page.getByTestId('call-expand')).toBeVisible();
        // Chat/Composer bleiben trotz eingeklapptem Panel erreichbar.
        await expect(composer).toBeVisible();
        await expect(composer).toBeEditable();

        await page.getByTestId('call-expand').click();
        await expect(page.getByTestId('call-expand')).toHaveCount(0);
        await expect(overlay).not.toHaveAttribute('data-collapsed', 'true');
        await expect(overlay.getByText(/Verbunden · /)).toBeVisible();
      } else {
        // Desktop: Einklappen ist mobil-only.
        await expect(page.getByTestId('call-collapse')).toBeHidden();
      }

      // Aufräumen: In einer 1:1-DM beendet „Verlassen“ den Call für beide;
      // das Ende kommt über `call.ended` beim verbleibenden Gerät an.
      await alice.page.getByTestId('call-leave').click();
      await expect(alice.page.getByTestId('call-overlay')).toHaveCount(0, { timeout: 30_000 });
      await expect(bob.page.getByTestId('call-overlay')).toHaveCount(0, { timeout: 30_000 });
    } finally {
      await closeUsers(alice, bob);
    }
  });
});
