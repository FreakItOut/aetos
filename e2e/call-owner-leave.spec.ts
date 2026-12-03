import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  closeUsers,
  collectDecryptionErrors,
  createGroup,
  expectNoDecryptionErrors,
  expectSameCallKeyFingerprints,
  expectSFrame,
  fetchUserIds,
  joinActiveCall,
  openConversation,
  registerUser,
  startCallAndAccept,
  type TestUser,
} from './helpers';

async function expectParticipantCount(page: Page, count: number, label: string): Promise<void> {
  await expect(page.getByTestId('participant'), label).toHaveCount(count, { timeout: 60_000 });
}

function ownerByLowestUserId(participants: TestUser[], ids: Record<string, string>): TestUser {
  for (const participant of participants) {
    if (ids[participant.handle] === undefined) {
      throw new Error(`User-ID für ${participant.handle} nicht in der DB gefunden.`);
    }
  }
  return [...participants].sort((a, b) => {
    const left = ids[a.handle] as string;
    const right = ids[b.handle] as string;
    if (left === right) return 0;
    return left < right ? -1 : 1;
  })[0] as TestUser;
}

test.describe('Owner-Leave + SFrame-Rotation', () => {
  test.skip(({ isMobile }) => isMobile === true, 'Gruppen-Call mit Screen-Share ist Desktop-only.');

  test('Owner verlässt den Call → Rotation, Late-Join und Medien bleiben intakt', async ({
    browser,
  }) => {
    test.setTimeout(240_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const carol = await registerUser(browser, 'carol');
    const dave = await registerUser(browser, 'dave');

    const decryptionErrors: string[] = [];
    for (const user of [alice, bob, carol, dave]) {
      collectDecryptionErrors(user.page, user.handle, decryptionErrors);
    }

    try {
      const groupTitle = `E2E Owner ${randomBytes(4).toString('hex')}`;
      await createGroup(alice, [alice, bob, carol, dave], groupTitle);
      await openConversation(bob.page, groupTitle);
      await openConversation(carol.page, groupTitle);
      await openConversation(dave.page, groupTitle);

      // Alice lädt ein, Bob nimmt an. Carol tritt danach dem aktiven Call bei;
      // Dave joint später als echter Late-Join.
      await startCallAndAccept(alice, bob);
      await expect(alice.page.getByTestId('call-overlay')).toContainText('Verbunden', {
        timeout: 45_000,
      });
      await expect(bob.page.getByTestId('call-overlay')).toContainText('Verbunden', {
        timeout: 45_000,
      });
      // Klingel-Karte von Carol schließt mit dem ersten answer.
      await expect(carol.page.getByTestId('incoming-call')).toHaveCount(0, { timeout: 45_000 });
      await joinActiveCall(carol);
      for (const user of [alice, bob, carol]) {
        await expect(user.page.getByTestId('call-overlay')).toBeVisible({ timeout: 45_000 });
        await expect(user.page.getByTestId('call-overlay')).toContainText('Verbunden', {
          timeout: 45_000,
        });
      }

      const callUsers = [alice, bob, carol];
      for (const user of callUsers) {
        await expectParticipantCount(user.page, 3, user.handle);
        await expectSFrame(user.page);
      }
      const keyBefore = await expectSameCallKeyFingerprints(
        Object.fromEntries(callUsers.map((user) => [user.handle, user.page])),
        10_000,
      );

      // Owner = niedrigste User-ID unter den aktuellen Call-Teilnehmern.
      const ids = fetchUserIds(callUsers.map((user) => user.handle));
      const owner = ownerByLowestUserId(callUsers, ids);
      const remaining = callUsers.filter((user) => user !== owner);

      // Owner verlässt die Gruppe: nur sein Gerät trennt sich, die
      // Verbliebenen bleiben im Call und müssen den Key rotieren.
      decryptionErrors.length = 0;
      await owner.page.getByTestId('call-leave').click();
      await expect(owner.page.getByTestId('call-overlay')).toHaveCount(0, { timeout: 30_000 });

      for (const user of remaining) {
        await expectParticipantCount(user.page, 2, user.handle);
      }
      const keyAfter = await expectSameCallKeyFingerprints(
        Object.fromEntries(remaining.map((user) => [user.handle, user.page])),
        30_000,
        { notEqualTo: keyBefore },
      );
      expect(keyAfter).not.toBe(keyBefore);
      for (const user of remaining) {
        await expectSFrame(user.page);
      }

      // Key-Ring: In-Flight-Frames des alten Rotationsindex werden weiter
      // entschlüsselt. Daher ist die Assertion strikt: 0 Decryption-Fehler.
      await remaining[0]?.page.waitForTimeout(1_000);
      expectNoDecryptionErrors(
        decryptionErrors,
        `Decryption-Fehler nach Owner-Leave (FP ${keyBefore} → ${keyAfter})`,
      );

      // Dave joint spät in den bereits rotierten Call.
      await joinActiveCall(dave);
      await expect(dave.page.getByTestId('call-overlay')).toBeVisible({ timeout: 45_000 });
      await expect(dave.page.getByTestId('call-overlay')).toContainText('Verbunden', {
        timeout: 45_000,
      });

      const afterJoinUsers = [...remaining, dave];
      for (const user of afterJoinUsers) {
        await expectParticipantCount(user.page, 3, user.handle);
      }
      await expectSameCallKeyFingerprints(
        Object.fromEntries(afterJoinUsers.map((user) => [user.handle, user.page])),
        10_000,
      );
      for (const user of afterJoinUsers) {
        await expectSFrame(user.page);
      }

      // Ein Verbliebener teilt den Bildschirm; die anderen zwei sehen das Video.
      const sharer = remaining[0] as TestUser;
      const viewers = [remaining[1] as TestUser, dave];
      await sharer.page.getByTestId('call-share-text').click();
      await expect(sharer.page.getByTestId('call-share-stop')).toBeVisible({ timeout: 45_000 });

      for (const viewer of viewers) {
        const remoteScreen = viewer.page.getByTestId('remote-screen');
        await expect(remoteScreen).toBeVisible({ timeout: 60_000 });
        await expect
          .poll(() => remoteScreen.evaluate((element: HTMLVideoElement) => element.videoWidth), {
            timeout: 45_000,
          })
          .toBeGreaterThan(0);
      }
    } finally {
      await closeUsers(alice, bob, carol, dave);
    }
  });
});
