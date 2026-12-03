import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  closeUsers,
  collectDecryptionErrors,
  createGroup,
  expectNoDecryptionErrors,
  expectSameCallKeyFingerprints,
  expectSFrame,
  joinActiveCall,
  openConversation,
  registerUser,
  startCallAndAccept,
} from './helpers';

async function expectParticipantCount(page: Page, count: number): Promise<void> {
  await expect(page.getByTestId('participant')).toHaveCount(count, { timeout: 60_000 });
}

test.describe('Late-Join + SFrame-Rekey', () => {
  test.skip(({ isMobile }) => isMobile === true, 'Gruppen-Call mit Screen-Share ist Desktop-only.');

  test('Carol joint nach >10 s in einen laufenden Gruppen-Call, teilt den Bildschirm und geht', async ({
    browser,
  }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const carol = await registerUser(browser, 'carol');
    const decryptionErrors: string[] = [];
    collectDecryptionErrors(alice.page, 'alice', decryptionErrors);
    collectDecryptionErrors(bob.page, 'bob', decryptionErrors);
    collectDecryptionErrors(carol.page, 'carol', decryptionErrors);

    try {
      const groupTitle = `E2E Gruppe ${randomBytes(4).toString('hex')}`;
      await createGroup(alice, [alice, bob, carol], groupTitle);
      await openConversation(bob.page, groupTitle);
      await openConversation(carol.page, groupTitle);

      // Alice lädt ein, Bob nimmt an; Carol ist noch nicht dabei.
      await startCallAndAccept(alice, bob);

      await expect(alice.page.getByTestId('call-overlay')).toBeVisible({ timeout: 45_000 });
      await expect(bob.page.getByTestId('call-overlay')).toBeVisible({ timeout: 45_000 });
      await expectParticipantCount(alice.page, 2);
      await expectParticipantCount(bob.page, 2);
      await expectSFrame(alice.page);
      await expectSFrame(bob.page);

      // Join-Grace abwarten (>10 s), damit Carol sicher ein Late-Join ist.
      await alice.page.waitForTimeout(11_000);

      // Carol tritt dem bereits aktiven Call bei → SFrame-Rekey für alle drei.
      await joinActiveCall(carol);
      await expect(carol.page.getByTestId('call-overlay')).toBeVisible({ timeout: 45_000 });

      await expectParticipantCount(alice.page, 3);
      await expectParticipantCount(bob.page, 3);
      await expectParticipantCount(carol.page, 3);

      // Agreement nach dem Rekey: alle drei sehen denselben Call-Key.
      // Bis zu 10 s pollen (Sender-Key-Distribution + Retry/Settle).
      await expectSameCallKeyFingerprints(
        { alice: alice.page, bob: bob.page, carol: carol.page },
        10_000,
      );

      // Nach dem Agreement muss SFrame bei allen dreien aktiv sein.
      await expectSFrame(alice.page);
      await expectSFrame(bob.page);
      await expectSFrame(carol.page);

      // Audio-Pfad nach dem Rekey: Alice/Bob hören Carol, Carol hört beide.
      await expect(alice.page.locator('[data-nexus-call-audio] audio')).toHaveCount(2, {
        timeout: 60_000,
      });
      await expect(bob.page.locator('[data-nexus-call-audio] audio')).toHaveCount(2, {
        timeout: 60_000,
      });
      await expect(carol.page.locator('[data-nexus-call-audio] audio')).toHaveCount(2, {
        timeout: 60_000,
      });

      // Carols Screen-Share beweist den Rekey-Medienpfad (Video).
      await carol.page.getByTestId('call-share-text').click();
      await expect(carol.page.getByTestId('call-share-stop')).toBeVisible({ timeout: 45_000 });
      await expect(carol.page.getByTestId('call-screen-encrypted')).toHaveText('true', {
        timeout: 45_000,
      });

      for (const page of [alice.page, bob.page]) {
        const remoteScreen = page.getByTestId('remote-screen');
        await expect(remoteScreen).toBeVisible({ timeout: 60_000 });
        await expect
          .poll(() => remoteScreen.evaluate((element: HTMLVideoElement) => element.videoWidth), {
            timeout: 45_000,
          })
          .toBeGreaterThan(0);
      }

      // Kein Key-Change beim Late-Join → keine Decryption-Fehler erlaubt.
      expectNoDecryptionErrors(decryptionErrors, 'Decryption-Fehler im Late-Join-Call');

      // Carol verlässt die Gruppe: nur ihr Gerät trennt sich, Alice + Bob
      // bleiben verbunden; der Leave-Rekey muss für sie greifen.
      await carol.page.getByTestId('call-leave').click();
      await expect(carol.page.getByTestId('call-overlay')).toHaveCount(0, { timeout: 30_000 });
      await expectParticipantCount(alice.page, 2);
      await expectParticipantCount(bob.page, 2);
      await expectSFrame(alice.page);
      await expectSFrame(bob.page);
      await expect(alice.page.getByTestId('remote-screen')).toHaveCount(0, { timeout: 45_000 });

      // Bob verlässt ebenfalls nur lokal: Alice bleibt als letzte Teilnehmerin.
      await bob.page.getByTestId('call-leave').click();
      await expect(bob.page.getByTestId('call-overlay')).toHaveCount(0, { timeout: 30_000 });
      await expectParticipantCount(alice.page, 1);
      await expect(alice.page.getByTestId('call-overlay')).toBeVisible();

      // Letzte Teilnehmerin verlässt → jetzt wird der Call serverseitig beendet.
      await alice.page.getByTestId('call-leave').click();
      await expect(alice.page.getByTestId('call-overlay')).toHaveCount(0, { timeout: 30_000 });
    } finally {
      await closeUsers(alice, bob, carol);
    }
  });
});
