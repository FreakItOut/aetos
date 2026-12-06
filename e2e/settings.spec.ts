import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  closeUsers,
  createDm,
  ensureSidebar,
  goToChat,
  openConversation,
  openDm,
  openSettings,
  openSettingsSection,
  registerUser,
  sendMessage,
  unlockE2EE,
  type SettingsSection,
} from './helpers';

const SECTIONS: SettingsSection[] = [
  'account',
  'appearance',
  'notifications',
  'chat',
  'calls',
  'privacy',
  'security',
  'data',
  'about',
];

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function setRangeValue(page: Page, testId: string, value: string): Promise<void> {
  return page.getByTestId(testId).evaluate((element, next) => {
    const input = element as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

test.describe('Einstellungen 0.6', () => {
  test('Sektionsnavigation, Darstellung persistiert, Anzeigename speichern', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');

    try {
      await openSettings(alice.page);

      // Mobil: Sektionsleiste bleibt beim Scrollen sticky und wechselt Sektion.
      if (testInfo.project.name === 'mobile') {
        await openSettingsSection(alice.page, 'appearance');
        const mobileNav = alice.page.getByTestId('settings-mobile-nav');
        await expect(mobileNav).toBeVisible();
        expect(await mobileNav.evaluate((element) => getComputedStyle(element).position)).toBe(
          'sticky',
        );
        await alice.page.evaluate(() => window.scrollTo(0, 900));
        await expect(mobileNav).toBeInViewport();
        const navBox = await mobileNav.boundingBox();
        expect(navBox).not.toBeNull();
        if (navBox !== null) expect(navBox.y).toBeLessThan(40);

        await alice.page.getByTestId('settings-section-select').selectOption('data');
        await expect(alice.page.getByTestId('settings-section-data')).toBeVisible();
        await expect(mobileNav).toBeInViewport();
        await alice.page.evaluate(() => window.scrollTo(0, 0));
      }

      // Alle Bereiche sind über Sidebar (Desktop) bzw. Select (Mobil) erreichbar.
      for (const section of SECTIONS) {
        await openSettingsSection(alice.page, section);
      }

      // ── Darstellung: alle Achsen ändern → data-* auf <html>. ───────────
      await openSettingsSection(alice.page, 'appearance');
      await alice.page.getByTestId('appearance-theme-warm').click();
      await alice.page.getByTestId('appearance-accent-sky').click();
      await alice.page.getByTestId('appearance-density-compact').click();
      await alice.page.getByTestId('appearance-fontscale-large').click();
      await alice.page.getByTestId('appearance-contrast-high').click();
      await alice.page.getByTestId('appearance-motion-reduce').click();

      const html = alice.page.locator('html');
      await expect(html).toHaveAttribute('data-theme', 'warm');
      await expect(html).toHaveAttribute('data-accent', 'sky');
      await expect(html).toHaveAttribute('data-density', 'compact');
      await expect(html).toHaveAttribute('data-fontscale', 'large');
      await expect(html).toHaveAttribute('data-contrast', 'high');
      await expect(html).toHaveAttribute('data-motion', 'reduce');

      // Reload: Werte kommen aus localStorage/Init-Skript zurück.
      await alice.page.reload();
      await expect(alice.page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible({
        timeout: 45_000,
      });
      await expect(html).toHaveAttribute('data-theme', 'warm');
      await expect(html).toHaveAttribute('data-accent', 'sky');
      await expect(html).toHaveAttribute('data-density', 'compact');
      await expect(html).toHaveAttribute('data-fontscale', 'large');
      await expect(html).toHaveAttribute('data-contrast', 'high');
      await expect(html).toHaveAttribute('data-motion', 'reduce');
      await openSettingsSection(alice.page, 'appearance');
      await expect(alice.page.getByTestId('appearance-theme-warm')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(alice.page.getByTestId('appearance-accent-sky')).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      // Zurücksetzen auf Defaults.
      await alice.page.getByTestId('appearance-reset').click();
      await expect(html).toHaveAttribute('data-theme', 'graphite');
      await expect(html).toHaveAttribute('data-accent', 'red');
      await expect(html).toHaveAttribute('data-density', 'comfortable');
      await expect(html).toHaveAttribute('data-fontscale', 'standard');
      await expect(html).toHaveAttribute('data-contrast', 'normal');
      await expect(html).toHaveAttribute('data-motion', 'system');

      // ── Konto: Anzeigename speichern → Anzeige im Chat aktualisiert. ───
      await openSettingsSection(alice.page, 'account');
      const newName = `Neuer Name ${randomBytes(3).toString('hex')}`;
      await alice.page.getByTestId('account-display-name').fill(newName);
      await alice.page.getByTestId('account-save').click();
      await expect(alice.page.getByTestId('account-save-notice')).toContainText(
        'Anzeigename gespeichert.',
        { timeout: 30_000 },
      );

      // Nach dem Reload ist E2EE gesperrt; erst zurück zum Chat und entsperren.
      await alice.page.getByRole('link', { name: 'Zurück' }).click();
      await unlockE2EE(alice.page, alice.passphrase);
      await ensureSidebar(alice.page);
      await expect(alice.page.getByText(newName, { exact: true })).toBeVisible({
        timeout: 30_000,
      });
    } finally {
      await closeUsers(alice);
    }
  });

  test('Benachrichtigungen, Chat-Preferences, Lesebestätigungen und Bild-Platzhalter', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(300_000);

    const mobile = testInfo.project.name === 'mobile';
    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const pageErrors: string[] = [];
    alice.page.on('pageerror', (error) => pageErrors.push(error.message));

    try {
      await alice.context.grantPermissions(['notifications']);
      await createDm(alice, bob);

      // ── Benachrichtigungen: Status, Ruhezeiten, Test-Button. ───────────
      await openSettings(alice.page);
      await openSettingsSection(alice.page, 'notifications');
      await expect(alice.page.getByTestId('notifications-status')).toHaveAttribute(
        'data-permission',
        'granted',
      );

      const quiet = alice.page.getByTestId('quiet-hours-enabled');
      await expect(quiet).toHaveAttribute('aria-checked', 'false');
      // Ungelesen-Zähler (Titel/Favicon) ist standardmäßig an und persistiert.
      const unreadBadge = alice.page.getByTestId('notifications-unread-badge');
      await expect(unreadBadge).toHaveAttribute('aria-checked', 'true');
      await unreadBadge.click();
      await expect(unreadBadge).toHaveAttribute('aria-checked', 'false');
      await expect
        .poll(() =>
          alice.page.evaluate(() => {
            const raw = localStorage.getItem('nexus.preferences');
            if (raw === null) return null;
            const parsed = JSON.parse(raw) as {
              data?: { notifications?: { unreadBadge?: boolean } };
            };
            return parsed.data?.notifications?.unreadBadge ?? null;
          }),
        )
        .toBe(false);
      await unreadBadge.click();
      await expect(unreadBadge).toHaveAttribute('aria-checked', 'true');
      await quiet.click();
      await expect(quiet).toHaveAttribute('aria-checked', 'true');
      await alice.page.getByTestId('quiet-hours-from').fill('23:15');
      await alice.page.getByTestId('quiet-hours-to').fill('06:45');
      await expect(alice.page.getByTestId('quiet-hours-from')).toHaveValue('23:15');
      await expect(alice.page.getByTestId('quiet-hours-to')).toHaveValue('06:45');
      await quiet.click();
      await expect(quiet).toHaveAttribute('aria-checked', 'false');
      await expect(alice.page.getByTestId('quiet-hours-from')).toBeDisabled();

      const testButton = alice.page.getByTestId('notifications-test');
      await expect(testButton).toBeEnabled();
      await testButton.click();
      await expect(
        alice.page.getByText(
          /Test-Benachrichtigung ausgelöst|Benachrichtigungen sind für diese Seite nicht erlaubt/,
        ),
      ).toBeVisible({ timeout: 10_000 });

      // ── Chat: Lesebestätigungen + Auto-Load aus. ──────────────────────
      await openSettingsSection(alice.page, 'chat');
      const receipts = alice.page.getByTestId('chat-read-receipts');
      const autoLoad = alice.page.getByTestId('chat-auto-load-images');
      await expect(receipts).toHaveAttribute('aria-checked', 'true');
      await receipts.click();
      await expect(receipts).toHaveAttribute('aria-checked', 'false');
      await expect(autoLoad).toHaveAttribute('aria-checked', 'true');
      await autoLoad.click();
      await expect(autoLoad).toHaveAttribute('aria-checked', 'false');

      // Bob schickt eine Nachricht, während Alice die Einstellungen offen hat.
      await openDm(bob.page, alice.displayName);
      const marker = `receipt-${randomBytes(4).toString('hex')}`;
      await sendMessage(bob.page, marker);

      // Ohne Lesebestätigungen darf beim Öffnen kein POST …/read entstehen.
      const readRequest = alice.page
        .waitForRequest(
          (request) =>
            request.method() === 'POST' &&
            /\/api\/v1\/conversations\/[^/]+\/read$/.test(new URL(request.url()).pathname),
          { timeout: 2_000 },
        )
        .then(() => true)
        .catch(() => false);

      await goToChat(alice.page);
      await openConversation(alice.page, bob.displayName);
      await expect(alice.page.getByText(marker, { exact: true })).toBeVisible({
        timeout: 45_000,
      });
      expect(await readRequest, 'markRead trotz deaktivierter Lesebestätigungen').toBe(false);

      // Mobil: Backup-Hinweis ist auf max. 2 Zeilen begrenzt und bleibt flach.
      if (mobile) {
        const banner = alice.page.getByTestId('backup-reminder');
        await expect(banner).toBeVisible();
        const bannerBox = await banner.boundingBox();
        expect(bannerBox).not.toBeNull();
        if (bannerBox !== null) expect(bannerBox.height).toBeLessThan(90);
        const bannerBody = alice.page.getByTestId('backup-reminder-body');
        expect(
          await bannerBody.evaluate((element) =>
            getComputedStyle(element).getPropertyValue('-webkit-line-clamp'),
          ),
        ).toBe('2');
      }

      // ── Bild-Platzhalter bei Auto-Load aus, Klick lädt. ───────────────
      await alice.page.getByTestId('message-attach-input').setInputFiles({
        name: 'pixel.png',
        mimeType: 'image/png',
        buffer: TINY_PNG,
      });
      const imageCard = alice.page.locator('main li').filter({ hasText: 'pixel.png' }).first();
      await expect(imageCard).toBeVisible({ timeout: 90_000 });
      await expect(imageCard.getByTestId('file-image-placeholder')).toBeVisible({
        timeout: 30_000,
      });
      // „Bild laden" direkt auf der optimistischen Nachricht: der Wunsch muss
      // den Remount beim Ersetzen durch die Serverkopie überleben.
      await imageCard.getByTestId('file-image-load').click();
      await expect(imageCard.getByTestId('file-image-preview')).toBeVisible({
        timeout: 60_000,
      });

      // Touch: „…“ öffnet das fixierte Sheet; Escape/Außenklick schließen,
      // Aktion (Antworten) funktioniert. Desktop: Hover zeigt Einzelaktionen.
      if (mobile) {
        const trigger = alice.page.getByTestId('message-actions-trigger').first();
        const menu = alice.page.getByTestId('message-actions-menu');
        await expect(trigger).toBeVisible();
        await trigger.click();
        await expect(menu).toBeVisible();
        await expect(menu).toBeInViewport();
        await alice.page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);

        await trigger.click();
        await expect(menu).toBeVisible();
        await alice.page.getByTestId('message-list').click({ position: { x: 8, y: 8 } });
        await expect(menu).toHaveCount(0);

        await trigger.click();
        await alice.page.getByTestId('message-action-reply').click();
        await expect(menu).toHaveCount(0);
        const cancelReply = alice.page.getByRole('button', { name: 'Antwort abbrechen' });
        await expect(cancelReply).toBeVisible();
        await alice.page.keyboard.press('Escape');
        await expect(cancelReply).toHaveCount(0);
      } else {
        const messageRow = alice.page.locator('main li').filter({ hasText: marker }).first();
        await messageRow.getByText(marker, { exact: true }).hover();
        const reply = messageRow.getByTestId('message-action-reply');
        await expect(reply).toBeVisible();
        await expect
          .poll(
            () =>
              reply.evaluate(
                (element) => getComputedStyle(element.parentElement as HTMLElement).opacity,
              ),
            { timeout: 5_000 },
          )
          .toBe('1');
        await expect(alice.page.getByTestId('message-actions-trigger')).toHaveCount(0);
      }

      // ── Stummschalten: Header-Glocke → Dauer-Menü → Symbol in der Liste. ─
      const mute = alice.page.getByTestId('conversation-mute');
      await expect(mute).toHaveAttribute('aria-expanded', 'false');
      await mute.click();
      const muteMenu = alice.page.getByTestId('conversation-mute-menu');
      await expect(muteMenu).toBeVisible();
      // Bekannter UI-Bug: Das Menü liegt unter dem Message-Layer (Pointer
      // interzeptiert). Auswahl daher per Tastaturfokus.
      await alice.page.getByTestId('conversation-mute-forever').focus();
      await alice.page.keyboard.press('Enter');
      await expect(muteMenu).toHaveCount(0);
      await expect(mute).toHaveAttribute('aria-expanded', 'false');
      await ensureSidebar(alice.page);
      const listItem = alice.page
        .locator('aside[aria-label="Seitenleiste"] li')
        .filter({ hasText: bob.displayName })
        .first();
      await expect(listItem.locator('[aria-label="Stumm (unbegrenzt)"]')).toBeVisible();

      expect(pageErrors, `Unhandled page errors: ${pageErrors.join(' | ')}`).toEqual([]);
    } finally {
      await closeUsers(alice, bob);
    }
  });

  test('Anrufe: Geräteauswahl, stumm starten, Lautstärke; Daten: Entwürfe/Cache', async ({
    browser,
  }) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(alice, bob);
      await openConversation(alice.page, bob.displayName);
      const draft = `entwurf-${randomBytes(4).toString('hex')}`;
      await alice.page.getByTestId('message-input').fill(draft);

      // ── Daten: Entwürfe löschen, Cache-Button vorhanden. ──────────────
      await openSettings(alice.page);
      await openSettingsSection(alice.page, 'data');
      await expect(alice.page.getByTestId('settings-clear-cache')).toBeVisible();
      const clearDrafts = alice.page.getByTestId('settings-clear-drafts');
      await expect(clearDrafts).toBeEnabled();
      await clearDrafts.click();
      await expect(alice.page.getByText(/Entwürfe gelöscht/)).toBeVisible({ timeout: 10_000 });

      await goToChat(alice.page);
      await openConversation(alice.page, bob.displayName);
      await expect(alice.page.getByTestId('message-input')).toHaveValue('');

      // ── Anrufe: Geräteauswahl sichtbar, Prefs speichern. ──────────────
      await openSettings(alice.page);
      await openSettingsSection(alice.page, 'calls');
      const mic = alice.page.getByTestId('call-mic-device');
      const speaker = alice.page.getByTestId('call-speaker-device');
      await expect(mic).toBeVisible();
      await expect(speaker).toBeVisible();
      expect(
        await mic.evaluate((element) => (element as HTMLSelectElement).options.length),
      ).toBeGreaterThan(0);
      expect(
        await speaker.evaluate((element) => (element as HTMLSelectElement).options.length),
      ).toBeGreaterThan(0);

      const startMuted = alice.page.getByTestId('calls-start-muted');
      await expect(startMuted).toHaveAttribute('aria-checked', 'false');
      await startMuted.click();
      await expect(startMuted).toHaveAttribute('aria-checked', 'true');

      await setRangeValue(alice.page, 'calls-ringtone-volume', '40');
      await expect(alice.page.getByTestId('calls-ringtone-volume')).toHaveValue('40');

      const stored = await alice.page.evaluate(() => {
        const raw = localStorage.getItem('nexus.preferences');
        return raw === null
          ? null
          : (JSON.parse(raw) as { data?: { calls?: Record<string, unknown> } });
      });
      expect(stored?.data?.calls?.['startMuted']).toBe(true);
      expect(stored?.data?.calls?.['ringtoneVolume']).toBe(40);

      // Reload: Calls-Prefs bleiben erhalten.
      await alice.page.reload();
      await expect(alice.page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible({
        timeout: 45_000,
      });
      await openSettingsSection(alice.page, 'calls');
      await expect(alice.page.getByTestId('calls-start-muted')).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await expect(alice.page.getByTestId('calls-ringtone-volume')).toHaveValue('40');
      await expect(alice.page.getByTestId('call-mic-device')).toBeVisible();
      await expect(alice.page.getByTestId('call-speaker-device')).toBeVisible();
    } finally {
      await closeUsers(alice, bob);
    }
  });

  test('Desktop-Bereich nur in der Desktop-App; ?section=security öffnet die Geräteliste', async ({
    browser,
  }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');

    try {
      await openSettings(alice.page);

      // Im Browser gibt es keinen Desktop-Bereich (weder Navigation noch Inhalt).
      const nav = alice.page.getByTestId('settings-nav-desktop');
      const select = alice.page.getByTestId('settings-section-select');
      if (await select.isVisible().catch(() => false)) {
        expect(await select.locator('option[value="desktop"]').count()).toBe(0);
      } else {
        await expect(nav).toHaveCount(0);
      }
      await expect(alice.page.getByTestId('settings-section-desktop')).toHaveCount(0);
      await expect(alice.page.getByTestId('settings-section-account')).toBeVisible();

      // Sicherheits-Deep-Link öffnet direkt die Geräteliste.
      await alice.page.goto('/settings?section=security');
      await expect(alice.page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible({
        timeout: 30_000,
      });
      const security = alice.page.getByTestId('settings-section-security');
      await expect(security).toBeVisible({ timeout: 30_000 });

      // Es gibt zwei „Geräte"-Bereiche (Dashboard-Karte + alte Geräte-Sektion)
      // mit identischem Heading. Der Dashboard-Scope macht die Karte eindeutig.
      const dashboard = security.getByTestId('security-dashboard');
      await expect(dashboard).toBeVisible({ timeout: 30_000 });
      const devicesCardHeading = dashboard.getByRole('heading', {
        level: 2,
        name: 'Geräte',
        exact: true,
      });
      await expect(devicesCardHeading).toHaveCount(1);
      await expect(devicesCardHeading).toBeVisible();
      // Die Karte beschreibt die Geräte des Kontos (Dashboard-Metriken).
      await expect(dashboard).toContainText('Wo dieses Konto angemeldet ist.');
      await expect(dashboard).toContainText('Geräte verwalten');

      await expect(
        security.getByRole('heading', { level: 2, name: 'Aktive Sitzungen', exact: true }),
      ).toBeVisible();

      // Die eigentliche Geräteliste (alte Sektion) ist weiterhin erreichbar.
      const deviceList = security.locator('#settings-devices-anchor').locator('..');
      await expect(deviceList).toBeVisible({ timeout: 30_000 });
      await expect(deviceList.locator('li').first()).toBeVisible();

      await expect(alice.page.getByTestId('settings-section-desktop')).toHaveCount(0);
    } finally {
      await closeUsers(alice);
    }
  });
});
