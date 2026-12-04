import { expect, test } from '@playwright/test';

interface ManifestIcon {
  src?: string;
  sizes?: string;
  type?: string;
}

interface WebManifest {
  name?: string;
  short_name?: string;
  icons?: ManifestIcon[];
  start_url?: string;
  display?: string;
}

test.describe('PWA-Manifest + Service Worker', () => {
  test('Manifest, Icons und sw.js werden ausgeliefert; SW-Registrierung ist dev-tolerant', async ({
    page,
    request,
  }) => {
    // ── Manifest: 200, valides JSON, Name + Icons. ────────────────────────
    const manifestResponse = await request.get('/manifest.webmanifest');
    expect(manifestResponse.status()).toBe(200);
    expect(manifestResponse.headers()['content-type'] ?? '').not.toContain('text/html');

    const manifest = (await manifestResponse.json()) as WebManifest;
    expect(manifest.name?.trim()).toBeTruthy();
    expect(manifest.short_name?.trim()).toBeTruthy();
    expect(manifest.display).toBe('standalone');
    expect(Array.isArray(manifest.icons)).toBe(true);
    expect(manifest.icons?.length ?? 0).toBeGreaterThan(0);

    for (const icon of manifest.icons ?? []) {
      expect(icon.src, 'Icon ohne src').toBeTruthy();
      expect(icon.sizes, `Icon ${icon.src} ohne sizes`).toBeTruthy();
      const iconResponse = await request.get(icon.src as string);
      expect(iconResponse.status(), `Icon ${icon.src}`).toBe(200);
      expect(iconResponse.headers()['content-type'] ?? '').toMatch(/^image\//);
    }

    // ── Service Worker: 200 und registrierbar. ────────────────────────────
    const swResponse = await request.get('/sw.js');
    expect(swResponse.status()).toBe(200);
    expect(swResponse.headers()['content-type'] ?? '').toMatch(/javascript/);
    const swBody = await swResponse.text();
    expect(swBody).toContain("addEventListener('install'");
    expect(swBody).toContain("addEventListener('fetch'");
    // Der SW darf API-, WS- und RTC-Pfade nie cachen.
    expect(swBody).toContain("startsWith('/api/')");
    expect(swBody).toContain("startsWith('/rtc/')");

    // ── Dokument verlinkt das Manifest. ───────────────────────────────────
    await page.goto('/login');
    await expect(page).toHaveTitle(/FreakItOut/);
    const manifestLink = page.locator('link[rel="manifest"]');
    await expect(manifestLink).toHaveAttribute('href', '/manifest.webmanifest');

    // Dev-Server registriert bewusst keinen SW (nur Production-Build).
    // Tolerant: vorhandene Registrierungen müssen aber auf /sw.js zeigen.
    const registrations = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return null;
      const entries = await navigator.serviceWorker.getRegistrations();
      return entries.map((entry) => ({
        scope: entry.scope,
        active: entry.active?.scriptURL ?? null,
        installing: entry.installing?.scriptURL ?? null,
        waiting: entry.waiting?.scriptURL ?? null,
      }));
    });

    if (registrations !== null) {
      for (const registration of registrations) {
        const scriptUrls = [
          registration.active,
          registration.installing,
          registration.waiting,
        ].filter((url): url is string => url !== null);
        expect(scriptUrls.length).toBeGreaterThan(0);
        for (const url of scriptUrls) expect(url).toContain('/sw.js');
        expect(registration.scope).toContain('/');
      }
    }
  });
});
