import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  closeUsers,
  goToChat,
  openSettings,
  openSettingsSection,
  registerUser,
  unlockE2EE,
  type TestUser,
} from './helpers';

const AUTO_LOCK_MINUTES = 5;
const AUTO_LOCK_MS = AUTO_LOCK_MINUTES * 60_000;

/** Uhr installieren, damit der Inaktivitäts-Timer ohne echtes Warten läuft. */
async function installClock(page: Page): Promise<void> {
  await page.clock.install({ time: new Date('2026-12-06T12:00:00.000Z') });
}

/** Inaktivität als Nutzeraktivität markieren (Listener liegt auf `window`). */
async function emitActivity(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' }));
  });
}

/** Auto-Lock auf 5 Minuten stellen (Einstellungen → Datenschutz). */
async function setAutoLockMinutes(user: TestUser): Promise<void> {
  await openSettings(user.page);
  await openSettingsSection(user.page, 'privacy');
  const select = user.page.getByTestId('privacy-auto-lock');
  await expect(select).toHaveValue('15');
  await select.selectOption(String(AUTO_LOCK_MINUTES));
  await expect(select).toHaveValue(String(AUTO_LOCK_MINUTES));
  await goToChat(user.page);
}

test.describe('E2EE-Auto-Lock', () => {
  test('Inaktivität sperrt, Aktivität setzt zurück, Entsperren stellt den Chat wieder her', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(300_000);

    const mobile = testInfo.project.name === 'mobile';
    const suffix = mobile ? 'mobile' : 'desktop';
    const dir = path.resolve('test-results', 'auto-lock');
    mkdirSync(dir, { recursive: true });

    const alice = await registerUser(browser, 'alice');

    try {
      await setAutoLockMinutes(alice);
      await installClock(alice.page);
      await alice.page.reload();
      await unlockE2EE(alice.page, alice.passphrase);

      // Chat ist entsperrt und bereit.
      await expect(alice.page.getByTestId('conversation-create')).toBeAttached({
        timeout: 120_000,
      });
      await expect(alice.page.getByTestId('e2ee-passphrase')).toHaveCount(0);

      // Aktivität nach 3 Minuten setzt den 5-Minuten-Timer zurück.
      await alice.page.clock.fastForward(3 * 60_000);
      await emitActivity(alice.page);
      await alice.page.clock.fastForward(4 * 60_000);
      await expect(alice.page.getByTestId('e2ee-passphrase')).toHaveCount(0);
      await expect(alice.page.getByTestId('conversation-create')).toBeAttached();

      // Weitere 2 Minuten ohne Aktivität → gesperrt.
      await alice.page.clock.fastForward(2 * 60_000);
      await expect(alice.page.getByTestId('e2ee-passphrase')).toBeVisible({
        timeout: 30_000,
      });
      await expect(alice.page.getByTestId('auto-lock-toast')).toBeVisible({
        timeout: 15_000,
      });
      await expect(alice.page.getByTestId('auto-lock-toast')).toContainText('Automatisch gesperrt');

      // Screenshot dunkel (Unlock-Screen nach Auto-Lock).
      await alice.page.waitForTimeout(250);
      await alice.page.screenshot({
        path: path.join(dir, `${suffix}-unlock-dark.png`),
      });

      // Entsperren → Chat wieder da.
      await unlockE2EE(alice.page, alice.passphrase);
      await expect(alice.page.getByTestId('e2ee-passphrase')).toHaveCount(0);
      await expect(alice.page.getByTestId('conversation-create')).toBeAttached();

      // Screenshot hell: Theme setzen, Reload sperrt E2EE erneut.
      await alice.page.evaluate(() =>
        localStorage.setItem('nexus.appearance', JSON.stringify({ theme: 'light' })),
      );
      await alice.page.reload();
      await expect(alice.page.locator('html')).toHaveAttribute('data-theme-resolved', 'light');
      await expect(alice.page.getByTestId('e2ee-passphrase')).toBeVisible({
        timeout: 60_000,
      });
      await alice.page.waitForTimeout(250);
      await alice.page.screenshot({
        path: path.join(dir, `${suffix}-unlock-light.png`),
      });

      await unlockE2EE(alice.page, alice.passphrase);
      await expect(alice.page.getByTestId('conversation-create')).toBeAttached();
    } finally {
      await closeUsers(alice);
    }
  });

  test('Aktiver Anruf verhindert die Sperre, danach sperrt der Timer', async ({ browser }) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');

    try {
      await setAutoLockMinutes(alice);
      await installClock(alice.page);
      await alice.page.reload();
      await unlockE2EE(alice.page, alice.passphrase);
      await expect(alice.page.getByTestId('conversation-create')).toBeAttached({
        timeout: 120_000,
      });

      // Dokumentierter Test-Hook der Chat-Shell (kein echter Medien-Call nötig).
      await alice.page.evaluate(async () => {
        const modulePath = '/src/lib/autoLock.ts';
        const module = (await import(modulePath)) as unknown as {
          setAutoLockCallActive: (active: boolean) => void;
        };
        module.setAutoLockCallActive(true);
      });

      // Weit über das Inaktivitätsfenster hinaus: keine Sperre.
      await alice.page.clock.fastForward(AUTO_LOCK_MS * 2);
      await expect(alice.page.getByTestId('e2ee-passphrase')).toHaveCount(0);
      await expect(alice.page.getByTestId('conversation-create')).toBeAttached();

      // Anruf beendet → der nächste Ablauf sperrt.
      await alice.page.evaluate(async () => {
        const modulePath = '/src/lib/autoLock.ts';
        const module = (await import(modulePath)) as unknown as {
          setAutoLockCallActive: (active: boolean) => void;
        };
        module.setAutoLockCallActive(false);
      });
      await alice.page.clock.fastForward(AUTO_LOCK_MS + 1_000);
      await expect(alice.page.getByTestId('e2ee-passphrase')).toBeVisible({
        timeout: 30_000,
      });
      await expect(alice.page.getByTestId('auto-lock-toast')).toBeVisible({
        timeout: 15_000,
      });
    } finally {
      await closeUsers(alice);
    }
  });
});
