import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  closeUsers,
  createDm,
  goToChat,
  newProjectContext,
  openConversation,
  openDm,
  openSettings,
  openSettingsSection,
  pinMessage,
  registerUser,
  sendMessage,
  startCallAndAccept,
} from './helpers';

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `horizontaler Overflow: ${label}`).toBeLessThanOrEqual(1);
}

test.describe('Visueller Smoke', () => {
  test('Screenshots hell/dunkel für Chat, Einstellungen und Pin-Liste', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(300_000);

    const mobile = testInfo.project.name === 'mobile';
    const dir = path.resolve('test-results', 'visual');
    mkdirSync(dir, { recursive: true });
    const shot = async (page: Page, name: string, fullPage = false): Promise<void> => {
      // Farbübergänge der Themes (150 ms) abwarten, damit keine Zwischenzustände
      // mit ausgegrauten Controls im Screenshot landen.
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage });
    };

    // Login in einem frischen, unauthentifizierten Context (Desktop).
    if (!mobile) {
      const context = await newProjectContext(browser);
      const page = await context.newPage();
      await page.setViewportSize({ width: 1_280, height: 800 });
      await page.goto('/login');
      await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible();
      await shot(page, 'desktop-login', true);
      await context.close();
    }

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      if (!mobile) await alice.page.setViewportSize({ width: 1_280, height: 800 });
      await createDm(alice, bob);
      const marker = 'Visueller Smoke: Nachricht für den Screenshot.';
      await sendMessage(alice.page, marker);
      await pinMessage(alice.page, marker);

      // ── Dunkel: Chat + Pin-Liste + Einstellungen. ─────────────────────
      await shot(alice.page, mobile ? 'mobile-chat-dark' : 'desktop-chat-dark');
      if (mobile) await expectNoHorizontalOverflow(alice.page, 'mobiler Chat dunkel');

      await alice.page.getByTestId('conversation-pins').click();
      await expect(alice.page.getByTestId('pins-panel')).toBeVisible();
      await shot(alice.page, mobile ? 'mobile-pins-dark' : 'desktop-pins-dark');
      await alice.page.getByTestId('conversation-pins').click();
      await expect(alice.page.getByTestId('pins-panel')).toHaveCount(0);

      await openSettings(alice.page);
      await openSettingsSection(alice.page, 'appearance');
      if (mobile) await expect(alice.page.getByTestId('settings-mobile-nav')).toBeVisible();
      await shot(alice.page, mobile ? 'mobile-settings-dark' : 'desktop-settings-dark', true);
      if (mobile) await expectNoHorizontalOverflow(alice.page, 'mobile Einstellungen dunkel');

      // ── Hell: gleiche Ansichten mit Light-Theme. ──────────────────────
      await alice.page.getByTestId('appearance-theme-light').click();
      await expect(alice.page.locator('html')).toHaveAttribute('data-theme-resolved', 'light');
      await shot(alice.page, mobile ? 'mobile-settings-light' : 'desktop-settings-light', true);
      if (mobile) await expectNoHorizontalOverflow(alice.page, 'mobile Einstellungen hell');

      await goToChat(alice.page);
      await openConversation(alice.page, bob.displayName);
      await shot(alice.page, mobile ? 'mobile-chat-light' : 'desktop-chat-light');
      if (mobile) await expectNoHorizontalOverflow(alice.page, 'mobiler Chat hell');

      await alice.page.getByTestId('conversation-pins').click();
      await expect(alice.page.getByTestId('pins-panel')).toBeVisible();
      await shot(alice.page, mobile ? 'mobile-pins-light' : 'desktop-pins-light');
      if (mobile) await expectNoHorizontalOverflow(alice.page, 'mobile Pin-Liste hell');
      await alice.page.getByTestId('conversation-pins').click();

      // ── Desktop-Call-Panel wieder im dunklen Standard-Theme. ─────────
      if (!mobile) {
        await openSettings(alice.page);
        await openSettingsSection(alice.page, 'appearance');
        await alice.page.getByTestId('appearance-theme-graphite').click();
        await goToChat(alice.page);
        await openConversation(alice.page, bob.displayName);
        await openDm(bob.page, alice.displayName);
        await startCallAndAccept(alice, bob);
        const overlay = alice.page.getByTestId('call-overlay');
        await expect(overlay.getByText(/Verbunden · /)).toBeVisible({ timeout: 45_000 });
        await expect(alice.page.getByTestId('participant')).toHaveCount(2, { timeout: 45_000 });
        await shot(alice.page, 'desktop-call-panel');
        await alice.page.getByTestId('call-leave').click();
        await expect(overlay).toHaveCount(0, { timeout: 30_000 });
      }
    } finally {
      await closeUsers(alice, bob);
    }
  });
});
