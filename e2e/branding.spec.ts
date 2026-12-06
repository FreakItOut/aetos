import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { closeUsers, createDm, ensureSidebar, openDm, registerUser, sendMessage } from './helpers';

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `horizontaler Overflow: ${label}`).toBeLessThanOrEqual(1);
}

function redHex(value: string): boolean {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
  if (match === null) return false;
  const r = Number.parseInt(match[1] as string, 16);
  const g = Number.parseInt(match[2] as string, 16);
  const b = Number.parseInt(match[3] as string, 16);
  return r > 100 && r > g && r > b;
}

test.describe('Branding Aetos', () => {
  test('Titel, Login-Marke, Manifest, Logo/Icons und Hell/Dunkel-Screenshots', async ({
    page,
    request,
  }, testInfo) => {
    test.setTimeout(240_000);

    const mobile = testInfo.project.name === 'mobile';
    if (!mobile) await page.setViewportSize({ width: 1_280, height: 800 });

    const dir = path.resolve('test-results', 'branding');
    mkdirSync(dir, { recursive: true });
    const suffix = mobile ? 'mobile' : 'desktop';

    await page.goto('/login');
    await expect(page).toHaveTitle(/Aetos/);

    const lockup = page.getByTestId('brand-lockup').first();
    await expect(lockup).toBeVisible();
    await expect(lockup).toContainText('Aetos');
    await expect(page.getByText('Melde dich bei Aetos an.', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible();
    // Der Wortzug wird per CSS in Großbuchstaben (AETOS) gerendert.
    const wordmark = lockup.locator('.nx-wordmark').first();
    await expect(wordmark).toHaveText('Aetos');
    expect(await wordmark.evaluate((element) => getComputedStyle(element).textTransform)).toBe(
      'uppercase',
    );

    const viewport = page.viewportSize();
    const box = await lockup.boundingBox();
    expect(box).not.toBeNull();
    if (box !== null && viewport !== null) {
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    }
    if (mobile) await expectNoHorizontalOverflow(page, 'Branding-Login dunkel');

    await page.screenshot({ path: path.join(dir, `${suffix}-login-dark.png`) });

    // Light-Theme über denselben localStorage-Schlüssel wie die App.
    await page.evaluate(() =>
      localStorage.setItem('nexus.appearance', JSON.stringify({ theme: 'light' })),
    );
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme-resolved', 'light');
    await expect(page.getByTestId('brand-lockup').first()).toContainText('Aetos');
    if (mobile) await expectNoHorizontalOverflow(page, 'Branding-Login hell');
    await page.screenshot({ path: path.join(dir, `${suffix}-login-light.png`) });

    // Manifest.
    const manifestResponse = await request.get('/manifest.webmanifest');
    expect(manifestResponse.status()).toBe(200);
    const manifest = (await manifestResponse.json()) as {
      name?: string;
      short_name?: string;
      theme_color?: string;
    };
    expect(manifest.name).toBe('Aetos');
    expect(manifest.short_name).toBe('Aetos');
    expect(manifest.theme_color, 'Manifest theme_color muss rot sein').toBeTruthy();
    expect(redHex(manifest.theme_color as string)).toBe(true);

    // Logo und Icon.
    for (const [asset, type] of [
      ['/logo.svg', /image\/svg\+xml/],
      ['/icon-192.png', /image\/png/],
    ] as const) {
      const response = await request.get(asset);
      expect(response.status(), asset).toBe(200);
      expect(response.headers()['content-type'] ?? '', asset).toMatch(type);
    }

    // Wortzug im ausgelieferten Voll-Logo.
    const logoResponse = await request.get('/logo-full.svg');
    expect(logoResponse.status(), '/logo-full.svg').toBe(200);
    const logo = await logoResponse.text();
    expect(logo).toContain('AETOS');
    expect(logo.toUpperCase()).not.toContain('FREAKITOUT');
  });

  test('Sidebar zeigt Logo/Brand und frisches Profil nutzt roten Akzent', async ({ browser }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');

    try {
      const html = alice.page.locator('html');
      await expect(html).toHaveAttribute('data-accent', 'red');
      expect(await alice.page.evaluate(() => localStorage.getItem('nexus.appearance'))).toBeNull();
      const accent = await alice.page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--nx-accent-solid').trim(),
      );
      expect(accent.toLowerCase()).toBe('#c8101f');

      await ensureSidebar(alice.page);
      const sidebar = alice.page.locator('aside[aria-label="Seitenleiste"]');
      const lockup = sidebar.getByTestId('brand-lockup').first();
      await expect(lockup).toBeVisible();
      await expect(lockup).toContainText('Aetos');
    } finally {
      await closeUsers(alice);
    }
  });

  test('Fenstertitel: „(1) Aetos“ bei ungelesener Nachricht, sonst „Aetos“', async ({
    browser,
  }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(bob, alice);
      await expect(alice.page).toHaveTitle('Aetos');

      const marker = `branding-badge-${randomBytes(4).toString('hex')}`;
      await sendMessage(bob.page, marker);
      await expect(alice.page).toHaveTitle('(1) Aetos', { timeout: 60_000 });

      // Nach dem Lesen wieder der reine Markenname.
      await openDm(alice.page, bob.displayName);
      await expect(alice.page.getByText(marker, { exact: true })).toBeVisible({ timeout: 45_000 });
      await expect(alice.page).toHaveTitle('Aetos', { timeout: 60_000 });
    } finally {
      await closeUsers(alice, bob);
    }
  });
});
