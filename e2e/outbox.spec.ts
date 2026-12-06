import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  closeUsers,
  createDm,
  goToChat,
  openDm,
  openSettings,
  openSettingsSection,
  registerUser,
  sendMessage,
  unlockE2EE,
  type TestUser,
} from './helpers';

/**
 * Offline-Outbox (Client 1.1.x).
 *
 * `blockMessageSend` lässt Verschlüsselung und Geräteabfrage durch und blockiert
 * nur den POST auf `/messages`. Das ist derselbe Zustand wie ein
 * Verbindungsabbruch direkt vor dem Senden und trifft den Outbox-Pfad exakt.
 */
async function blockMessageSend(user: TestUser): Promise<() => Promise<void>> {
  let blocked = true;
  const pattern = '**/api/v1/conversations/*/messages';
  await user.context.route(pattern, async (route) => {
    if (blocked && route.request().method() === 'POST') {
      await route.abort('internetdisconnected');
      return;
    }
    await route.continue();
  });
  return async () => {
    blocked = false;
    await user.context.unroute(pattern);
  };
}

async function setLightTheme(page: Page): Promise<void> {
  await page.evaluate(() =>
    localStorage.setItem('nexus.appearance', JSON.stringify({ theme: 'light' })),
  );
}

test.describe('Offline-Outbox', () => {
  test('Senden ohne Verbindung wartet als „Wartet auf Verbindung“ statt Fehler', async ({
    browser,
  }) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(bob, alice);
      await sendMessage(bob.page, `outbox-baseline-${randomBytes(3).toString('hex')}`);
      await openDm(alice.page, bob.displayName);
      // Lazy-Bundle (Markdown) vor dem Blockieren laden.
      await alice.page.waitForTimeout(1_000);

      const marker = `outbox-${randomBytes(4).toString('hex')}`;
      const unblock = await blockMessageSend(alice);
      try {
        await alice.page.getByTestId('message-input').fill(marker);
        await alice.page.getByTestId('message-send').click();

        // Nachricht steht lokal als „wartet“ mit Hinweis und Zähler.
        await expect(alice.page.getByText(marker, { exact: true })).toBeVisible({
          timeout: 45_000,
        });
        await expect(alice.page.getByTestId('message-queued').first()).toBeVisible({
          timeout: 60_000,
        });
        const banner = alice.page.getByTestId('outbox-banner');
        await expect(banner).toBeVisible({ timeout: 60_000 });
        await expect(banner).toContainText(/wartet auf Verbindung/);
        await expect(banner.getByTestId('outbox-send-now')).toBeVisible();

        // Kein Fehler-Alert, kein „Nicht gesendet“.
        await expect(alice.page.getByText(/Senden fehlgeschlagen/)).toHaveCount(0);
        await expect(alice.page.getByText('Nicht gesendet', { exact: true })).toHaveCount(0);

        // Beim Empfänger kommt nichts an.
        await expect(bob.page.getByText(marker, { exact: true })).toHaveCount(0);
      } finally {
        await unblock();
      }
    } finally {
      await closeUsers(alice, bob);
    }
  });

  test('Reconnect/„Jetzt senden“ stellt die wartende Nachricht genau einmal zu', async ({
    browser,
  }) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(bob, alice);
      await sendMessage(bob.page, `outbox-baseline-${randomBytes(3).toString('hex')}`);
      await openDm(alice.page, bob.displayName);
      await alice.page.waitForTimeout(1_000);

      const marker = `outbox-${randomBytes(4).toString('hex')}`;
      const unblock = await blockMessageSend(alice);
      await alice.page.getByTestId('message-input').fill(marker);
      await alice.page.getByTestId('message-send').click();
      await expect(alice.page.getByTestId('outbox-banner')).toBeVisible({ timeout: 60_000 });

      await unblock();
      await alice.page.getByTestId('outbox-send-now').click();

      await expect(alice.page.getByTestId('outbox-banner')).toHaveCount(0, { timeout: 120_000 });
      await expect(alice.page.getByTestId('message-queued')).toHaveCount(0, { timeout: 60_000 });

      // Genau eine Zustellung im zweiten Kontext.
      await expect(bob.page.getByText(marker, { exact: true })).toBeVisible({ timeout: 90_000 });
      await expect(bob.page.getByText(marker, { exact: true })).toHaveCount(1);
      await expect(alice.page.getByText(marker, { exact: true })).toHaveCount(1);

      // Reload erzeugt kein Duplikat.
      await alice.page.reload();
      await unlockE2EE(alice.page, alice.passphrase);
      await openDm(alice.page, bob.displayName);
      await expect(alice.page.getByText(marker, { exact: true })).toHaveCount(1, {
        timeout: 60_000,
      });
      // Auch nach erneutem Verbinden bleibt es bei einer Kopie.
      await alice.page.evaluate(() => window.dispatchEvent(new Event('online')));
      await alice.page.waitForTimeout(3_000);
      await expect(bob.page.getByText(marker, { exact: true })).toHaveCount(1);
    } finally {
      await closeUsers(alice, bob);
    }
  });

  test('echtes Offline-Senden landet in der Outbox', async ({ browser }) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(bob, alice);
      await sendMessage(bob.page, `outbox-baseline-${randomBytes(3).toString('hex')}`);
      await openDm(alice.page, bob.displayName);
      await alice.page.waitForTimeout(1_000);

      const marker = `offline-${randomBytes(4).toString('hex')}`;
      await alice.context.setOffline(true);
      await alice.page.getByTestId('message-input').fill(marker);
      await alice.page.getByTestId('message-send').click();

      await expect(alice.page.getByText(marker, { exact: true })).toBeVisible({ timeout: 45_000 });
      await expect(alice.page.getByTestId('outbox-banner')).toBeVisible({ timeout: 60_000 });
      await expect(alice.page.getByText(/Senden fehlgeschlagen/)).toHaveCount(0);

      await alice.context.setOffline(false);
      await expect(alice.page.getByTestId('outbox-banner')).toHaveCount(0, { timeout: 120_000 });
      await expect(bob.page.getByText(marker, { exact: true })).toBeVisible({ timeout: 90_000 });
      await expect(bob.page.getByText(marker, { exact: true })).toHaveCount(1);
      await expect(alice.page.getByText(marker, { exact: true })).toHaveCount(1);

      // Kein Duplikat nach einem weiteren Verbindungs-Event.
      await alice.page.evaluate(() => window.dispatchEvent(new Event('online')));
      await alice.page.waitForTimeout(3_000);
      await expect(bob.page.getByText(marker, { exact: true })).toHaveCount(1);
    } finally {
      await closeUsers(alice, bob);
    }
  });

  test('Hell/Dunkel-Screenshots: Chat mit Outbox-Hinweis und Ungelesen-Badge', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(300_000);

    const mobile = testInfo.project.name === 'mobile';
    const suffix = mobile ? 'mobile' : 'desktop';
    const dir = path.resolve('test-results', 'outbox');
    mkdirSync(dir, { recursive: true });

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const carol = await registerUser(browser, 'carol');

    try {
      if (!mobile) await alice.page.setViewportSize({ width: 1_280, height: 800 });

      // Bob-DM: eine Nachricht in die Outbox legen.
      await createDm(bob, alice);
      await sendMessage(bob.page, `outbox-shot-${randomBytes(3).toString('hex')}`);
      await openDm(alice.page, bob.displayName);
      await alice.page.waitForTimeout(1_000);

      await blockMessageSend(alice);
      await alice.page
        .getByTestId('message-input')
        .fill('Outbox-Screenshot: wartet auf Verbindung.');
      await alice.page.getByTestId('message-send').click();
      await expect(alice.page.getByTestId('outbox-banner')).toBeVisible({ timeout: 60_000 });

      // Carol schreibt in eine andere DM → Badge in der Liste und im Titel,
      // während der Outbox-Hinweis sichtbar ist.
      await createDm(carol, alice);
      await sendMessage(carol.page, `badge-shot-${randomBytes(3).toString('hex')}`);
      await expect(alice.page).toHaveTitle(/^\(\d+\) Aetos$/, { timeout: 60_000 });

      const shot = async (name: string): Promise<void> => {
        await alice.page.waitForTimeout(250);
        await alice.page.screenshot({ path: path.join(dir, `${suffix}-chat-outbox-${name}.png`) });
      };

      await shot('dark');

      // Hell: Outbox und Ungelesen-Zähler überleben den Reload (IndexedDB/Server).
      await setLightTheme(alice.page);
      await alice.page.reload();
      await unlockE2EE(alice.page, alice.passphrase);
      await openDm(alice.page, bob.displayName);
      await expect(alice.page.locator('html')).toHaveAttribute('data-theme-resolved', 'light');
      await expect(alice.page.getByTestId('outbox-banner')).toBeVisible({ timeout: 60_000 });

      // Der Klartext wartender Nachrichten ist nach einem Reload bewusst weg
      // (nur Ciphertext liegt in der Outbox). Für das helle Bild erneut eine
      // Nachricht in die Outbox legen, damit Bubble + Hinweis zusammen sichtbar sind.
      await blockMessageSend(alice);
      await alice.page.getByTestId('message-input').fill('Outbox hell: wartet auf Verbindung.');
      await alice.page.getByTestId('message-send').click();
      await expect(alice.page.getByTestId('message-queued').first()).toBeVisible({
        timeout: 60_000,
      });
      await expect(alice.page).toHaveTitle(/^\(\d+\) Aetos$/, { timeout: 60_000 });
      await shot('light');
    } finally {
      await closeUsers(alice, bob, carol);
    }
  });

  test('Lazy-Markdown offline: Klartext-Fallback statt Chat-Crash', async ({ browser }) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const pageErrors: string[] = [];
    alice.page.on('pageerror', (error) => pageErrors.push(error.message));

    try {
      await createDm(bob, alice);
      const marker = `markdown-${randomBytes(4).toString('hex')}`;
      await sendMessage(bob.page, `**${marker}**`);

      // Lazy-Chunk blockieren, bevor die Nachricht zum ersten Mal gerendert wird.
      const chunk = '**/src/chat/MessageMarkdown.tsx*';
      await alice.context.route(chunk, (route) => route.abort('internetdisconnected'));

      await openDm(alice.page, bob.displayName);
      // Chat bleibt bedienbar; der Text erscheint als Klartext-Fallback.
      const fallback = alice.page.getByTestId('message-markdown-fallback');
      await expect(fallback.first()).toBeVisible({ timeout: 45_000 });
      await expect(fallback.first()).toContainText(marker);
      await expect(alice.page.getByTestId('message-input')).toBeEnabled();

      // Kein React-Crash durch den fehlgeschlagenen dynamischen Import.
      expect(
        pageErrors.filter((text) => /MessageMarkdown|dynamically imported/i.test(text)),
      ).toEqual([]);

      // Senden funktioniert weiterhin.
      await sendMessage(alice.page, `nach-fallback-${randomBytes(3).toString('hex')}`);
    } finally {
      await closeUsers(alice, bob);
    }
  });

  test('Ungelesen-Badge: Titel folgt Ungelesen-Status und dem Schalter', async ({ browser }) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(bob, alice);
      // Frischer Account, keine offene Konversation.
      await expect(alice.page).toHaveTitle('Aetos');

      const first = `badge-${randomBytes(4).toString('hex')}`;
      await sendMessage(bob.page, first);
      await expect(alice.page).toHaveTitle('(1) Aetos', { timeout: 60_000 });

      // Lesen entfernt den Zähler wieder.
      await openDm(alice.page, bob.displayName);
      await expect(alice.page.getByText(first, { exact: true })).toBeVisible({ timeout: 45_000 });
      await expect(alice.page).toHaveTitle('Aetos', { timeout: 60_000 });

      // Schalter aus: eine neue ungelesene Nachricht ändert den Titel nicht.
      await openSettings(alice.page);
      await openSettingsSection(alice.page, 'notifications');
      const badge = alice.page.getByTestId('notifications-unread-badge');
      await expect(badge).toHaveAttribute('aria-checked', 'true');
      await badge.click();
      await expect(badge).toHaveAttribute('aria-checked', 'false');

      const off = `badge-off-${randomBytes(4).toString('hex')}`;
      await sendMessage(bob.page, off);
      await expect(bob.page.getByText(off, { exact: true })).toBeVisible({ timeout: 45_000 });
      await goToChat(alice.page);
      await expect(alice.page).toHaveTitle('Aetos', { timeout: 60_000 });

      // Schalter wieder an: die weiterhin ungelesene Nachricht zählt sofort.
      await openSettings(alice.page);
      await openSettingsSection(alice.page, 'notifications');
      await badge.click();
      await expect(badge).toHaveAttribute('aria-checked', 'true');
      await goToChat(alice.page);
      await expect(alice.page).toHaveTitle(/^\(\d+\) Aetos$/, { timeout: 60_000 });

      await openDm(alice.page, bob.displayName);
      await expect(alice.page.getByText(off, { exact: true })).toBeVisible({ timeout: 45_000 });
      await expect(alice.page).toHaveTitle('Aetos', { timeout: 60_000 });
    } finally {
      await closeUsers(alice, bob);
    }
  });
});
