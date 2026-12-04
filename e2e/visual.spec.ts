import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  closeUsers,
  createDm,
  goToChat,
  newProjectContext,
  openConversation,
  openDm,
  openSettings,
  openSettingsSection,
  registerUser,
  sendMessage,
  startCallAndAccept,
} from './helpers';

test.describe('Visueller Smoke', () => {
  test('Screenshots Login/Chat/Einstellungen/Call-Panel', async ({ browser }, testInfo) => {
    test.setTimeout(300_000);

    const mobile = testInfo.project.name === 'mobile';
    const dir = path.resolve('test-results', 'visual');
    mkdirSync(dir, { recursive: true });

    // Login in einem frischen, unauthentifizierten Context.
    if (!mobile) {
      const context = await newProjectContext(browser);
      const page = await context.newPage();
      await page.setViewportSize({ width: 1_280, height: 800 });
      await page.goto('/login');
      await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible();
      await page.screenshot({ path: path.join(dir, 'desktop-login.png'), fullPage: true });
      await context.close();
    }

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      if (!mobile) await alice.page.setViewportSize({ width: 1_280, height: 800 });
      await createDm(alice, bob);
      await sendMessage(alice.page, 'Visueller Smoke: Nachricht für den Screenshot.');
      await alice.page.screenshot({
        path: path.join(dir, mobile ? 'mobile-chat.png' : 'desktop-chat.png'),
        fullPage: true,
      });
      if (mobile) {
        const overflow = await alice.page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, 'horizontaler Overflow im mobilen Chat').toBeLessThanOrEqual(1);
      }

      await openSettings(alice.page);
      await openSettingsSection(alice.page, 'appearance');
      if (mobile) {
        await expect(alice.page.getByTestId('settings-mobile-nav')).toBeVisible();
      }
      await alice.page.screenshot({
        path: path.join(dir, mobile ? 'mobile-settings.png' : 'desktop-settings.png'),
        fullPage: true,
      });
      if (mobile) {
        const overflow = await alice.page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, 'horizontaler Overflow in den mobilen Einstellungen').toBeLessThanOrEqual(
          1,
        );
      }

      if (!mobile) {
        await goToChat(alice.page);
        await openConversation(alice.page, bob.displayName);
        await openDm(bob.page, alice.displayName);
        await startCallAndAccept(alice, bob);
        const overlay = alice.page.getByTestId('call-overlay');
        await expect(overlay.getByText(/Verbunden · /)).toBeVisible({ timeout: 45_000 });
        await expect(alice.page.getByTestId('participant')).toHaveCount(2, { timeout: 45_000 });
        await alice.page.screenshot({
          path: path.join(dir, 'desktop-call-panel.png'),
          fullPage: true,
        });
        await alice.page.getByTestId('call-leave').click();
        await expect(overlay).toHaveCount(0, { timeout: 30_000 });
      }
    } finally {
      await closeUsers(alice, bob);
    }
  });
});
