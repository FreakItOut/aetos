import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { closeUsers, openSettings, openSettingsSection, registerUser } from './helpers';

test.describe('Helles Theme / System-Theme', () => {
  test('Light setzen, Screenshot, Reload-Persistenz und System folgt emulateMedia', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');

    try {
      await openSettings(alice.page);
      await openSettingsSection(alice.page, 'appearance');

      await alice.page.getByTestId('appearance-theme-light').click();
      const html = alice.page.locator('html');
      await expect(html).toHaveAttribute('data-theme', 'light');
      await expect(html).toHaveAttribute('data-theme-resolved', 'light');
      await expect(html).toHaveClass(/(^|\s)light(\s|$)/);

      const dir = path.resolve('test-results', 'visual');
      mkdirSync(dir, { recursive: true });
      const suffix = testInfo.project.name === 'mobile' ? 'mobile' : 'desktop';
      await alice.page.screenshot({
        path: path.join(dir, `appearance-light-${suffix}.png`),
        fullPage: true,
      });

      // Kontrast-Sichtprüfung: helle Karte vs. dunkler Text (WCAG-Verhältnis).
      const colors = await alice.page.evaluate(() => {
        const card = document.querySelector('.nx-card');
        const heading = document.querySelector('h1');
        return {
          background: card === null ? '' : getComputedStyle(card).backgroundColor,
          heading: heading === null ? '' : getComputedStyle(heading).color,
        };
      });
      const parseRgb = (value: string): number[] => {
        const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(value);
        return match === null ? [] : match.slice(1, 4).map(Number);
      };
      const luminance = (rgb: number[]): number => {
        const [r = 0, g = 0, b = 0] = rgb.map((channel) => {
          const normalized = channel / 255;
          return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const [light, dark] = [
        luminance(parseRgb(colors.background)),
        luminance(parseRgb(colors.heading)),
      ];
      const ratio = (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05);
      expect(colors.background).not.toBe('');
      expect(colors.heading).not.toBe('');
      expect(
        ratio,
        `Kontrast Karte/Überschrift im Light-Theme: ${ratio.toFixed(2)}:1`,
      ).toBeGreaterThan(4.5);

      // Reload: Light bleibt aus localStorage erhalten.
      await alice.page.reload();
      await expect(alice.page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible({
        timeout: 45_000,
      });
      await expect(html).toHaveAttribute('data-theme', 'light');
      await expect(html).toHaveAttribute('data-theme-resolved', 'light');
      await openSettingsSection(alice.page, 'appearance');
      await expect(alice.page.getByTestId('appearance-theme-light')).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      // System-Theme folgt der emulierten OS-Präferenz (live).
      await alice.page.emulateMedia({ colorScheme: 'light' });
      await alice.page.getByTestId('appearance-theme-system').click();
      await expect(html).toHaveAttribute('data-theme', 'system');
      await expect(html).toHaveAttribute('data-theme-resolved', 'light');

      await alice.page.emulateMedia({ colorScheme: 'dark' });
      await expect(html).toHaveAttribute('data-theme-resolved', 'dark', { timeout: 10_000 });
      await expect(html).toHaveClass(/(^|\s)dark(\s|$)/);

      await alice.page.emulateMedia({ colorScheme: null });
    } finally {
      await closeUsers(alice);
    }
  });
});
