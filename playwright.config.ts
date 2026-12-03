import { defineConfig, devices } from '@playwright/test';

/**
 * E2E-Konfiguration für Nexus.
 *
 * Zwei Projekte mit gemeinsamer baseURL:
 *  - `chromium`: Desktop-Chrome (Layout ab `lg`, Call-Panel als rechte Spalte).
 *  - `mobile`: Pixel 7 (412×915, Touch, Mobile-Layout, Sidebar als Drawer,
 *    Call-Panel als einklappbares Bottom-Panel).
 *
 * Jeder Test öffnet selbst die benötigten Browser-Kontexte (zwei Nutzer = zwei
 * Kontexte im selben Browser) und übernimmt dabei die Viewport-/Touch-Optionen
 * des jeweiligen Projekts (siehe `e2e/helpers.ts`). Die isolierte API (8081) und
 * das Web (5174) startet `scripts/e2e.mjs`; Playwright startet keine Server.
 *
 * `PLAYWRIGHT_CHANNEL=msedge` kann als Ausweichlösung genutzt werden, wenn der
 * Chromium-Download nicht verfügbar ist. Standard ist das mitinstallierte
 * Chrome-for-Testing (Channel `chromium`, neuer Headless-Modus), weil nur dieser
 * `getDisplayMedia` für den Screen-Share-Test zuverlässig unterstützt.
 */
const channel = process.env['PLAYWRIGHT_CHANNEL'] ?? 'chromium';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 240_000,
  expect: { timeout: 20_000 },
  forbidOnly: Boolean(process.env['CI']),
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  outputDir: 'test-results',
  use: {
    baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:5174',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 20_000,
    navigationTimeout: 45_000,
    launchOptions: {
      channel,
      args: [
        // Mikrofon/Kamera ohne echten Picker (Fake-Geräte).
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        // Screen-Share ohne nativen Picker: erste Quelle = gesamter Bildschirm.
        '--auto-select-desktop-capture-source=Entire screen',
        '--enable-usermedia-screen-capturing',
        // Remote-Audio darf ohne Nutzergeste starten.
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'mobile',
      use: { ...devices['Pixel 7'] },
    },
  ],
});
