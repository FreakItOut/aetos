import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  closeUsers,
  collectDecryptionErrors,
  createDm,
  expectNoDecryptionErrors,
  expectSameCallKeyFingerprints,
  expectSFrame,
  openDm,
  registerUser,
  sendMessage,
  startCallAndAccept,
} from './helpers';

async function waitForActiveCall(page: Page): Promise<void> {
  await expect(page.getByTestId('call-overlay')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId('call-overlay').getByText(/Verbunden · /)).toBeVisible({
    timeout: 45_000,
  });
  // Teilnehmerliste enthält lokalen + entfernten Teilnehmer.
  await expect(page.getByTestId('participant')).toHaveCount(2, { timeout: 45_000 });
}

/** Sichtbare Chat-Nachrichten (control-Messages sind im UI gefiltert). */
async function visibleMessageCount(page: Page): Promise<number> {
  return page.locator('main ol > li').count();
}

test.describe('Sprachcall + Screen-Share', () => {
  // Fake-Display-Capture ist auf Desktop-Chrome ausgelegt. Das mobile Projekt
  // prüft das nicht-modale, einklappbare Panel in `call-panel.spec.ts`.
  test.skip(({ isMobile }) => isMobile === true, 'Screen-Share-Call ist Desktop-only.');

  test('Call-Signaling/ICE, Teilnehmer, Mute, Screen-Share und Verlassen', async ({ browser }) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const decryptionErrors: string[] = [];
    collectDecryptionErrors(alice.page, 'alice', decryptionErrors);
    collectDecryptionErrors(bob.page, 'bob', decryptionErrors);

    try {
      await createDm(alice, bob);
      await openDm(bob.page, alice.displayName);

      // Eine sichtbare Chat-Nachricht als Referenz: die Call-Key-Aushandlung
      // läuft als `control`-Message und darf die sichtbare Liste nicht verändern.
      const marker = `e2e-call-${randomBytes(4).toString('hex')}`;
      await sendMessage(alice.page, marker);
      const messagesBeforeCall = await visibleMessageCount(alice.page);
      expect(messagesBeforeCall).toBe(1);

      // Beide treten demselben LiveKit-Raum bei: Alice lädt ein, Bob nimmt an.
      await startCallAndAccept(alice, bob);

      await waitForActiveCall(alice.page);
      await waitForActiveCall(bob.page);

      // SFrame-Media-E2EE ist auf beiden Seiten ausgehandelt.
      await expectSFrame(alice.page);
      await expectSFrame(bob.page);

      // Agreement-Diagnostik: beide sehen denselben Call-Key-Fingerprint.
      // Poll, weil die Aushandlung nach der Distribution kurz nachziehen kann.
      await expectSameCallKeyFingerprints({ alice: alice.page, bob: bob.page }, 5_000);

      // Key-Aushandlung (control-Nachricht) erzeugt keinen sichtbaren Chat-Eintrag.
      await alice.page.waitForTimeout(2_000);
      expect(await visibleMessageCount(alice.page)).toBe(messagesBeforeCall);

      // Dauer läuft weiter.
      const badge = alice.page.getByTestId('call-overlay').getByText(/Verbunden · /);
      const before = await badge.textContent();
      await alice.page.waitForTimeout(2_200);
      const after = await badge.textContent();
      expect(after).not.toBe(before);

      // Remote-Audio ist als verstecktes Media-Element vorhanden und spielt.
      const remoteAudio = alice.page.locator('[data-nexus-call-audio] audio');
      await expect(remoteAudio).toHaveCount(1, { timeout: 45_000 });
      await expect
        .poll(
          () =>
            remoteAudio.first().evaluate((element: HTMLAudioElement) => {
              return `${element.srcObject !== null}|${element.paused}|${element.readyState}`;
            }),
          { timeout: 45_000 },
        )
        .toMatch(/^true\|false\|[2-4]$/);

      // Mute toggelt den Button-Zustand.
      const mute = alice.page.getByTestId('call-mute');
      await expect(mute).toContainText('Mikrofon an');
      await mute.click();
      await expect(mute).toContainText('Stumm');

      // Screen-Share (Fake-Display-Capture): Bob sieht das Remote-Video.
      await alice.page.getByTestId('call-share-text').click();
      await expect(alice.page.getByTestId('call-share-stop')).toBeVisible({ timeout: 45_000 });
      // Der lokale Screen-Track ist SFrame-verschlüsselt.
      await expect(alice.page.getByTestId('call-screen-encrypted')).toHaveText('true', {
        timeout: 45_000,
      });

      const remoteScreen = bob.page.getByTestId('remote-screen');
      await expect(remoteScreen).toBeVisible({ timeout: 60_000 });
      await expect
        .poll(() => remoteScreen.evaluate((element: HTMLVideoElement) => element.videoWidth), {
          timeout: 45_000,
        })
        .toBeGreaterThan(0);

      // Teilen beenden: Remote-Video verschwindet.
      await alice.page.getByTestId('call-share-stop').click();
      await expect(remoteScreen).toHaveCount(0, { timeout: 45_000 });

      // Im nicht-rotierenden Call darf es keine Decryption-Fehler geben.
      expectNoDecryptionErrors(decryptionErrors, 'Decryption-Fehler im 2-Nutzer-Call');

      // Alice verlässt: Bobs Teilnehmerzahl sinkt.
      await alice.page.getByTestId('call-leave').click();
      await expect(alice.page.getByTestId('call-overlay')).toHaveCount(0, { timeout: 30_000 });
      await expect(bob.page.getByTestId('participant')).toHaveCount(1, { timeout: 45_000 });

      // Auch nach dem Verlassen bleibt die sichtbare Nachrichtenzahl konstant.
      await alice.page.waitForTimeout(1_500);
      expect(await visibleMessageCount(alice.page)).toBe(messagesBeforeCall);

      // Bob verlässt ebenfalls.
      await bob.page.getByTestId('call-leave').click();
      await expect(bob.page.getByTestId('call-overlay')).toHaveCount(0, { timeout: 30_000 });
      await bob.page.waitForTimeout(1_500);
      expect(await visibleMessageCount(bob.page)).toBe(messagesBeforeCall);
    } finally {
      await closeUsers(alice, bob);
    }
  });
});
