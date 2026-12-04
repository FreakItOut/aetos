import { expect, test } from '@playwright/test';
import { closeUsers, createDm, openDm, registerUser } from './helpers';

test.describe('Sprachnachrichten', () => {
  test.skip(({ isMobile }) => isMobile === true, 'Fake-Mikrofon-Aufnahme ist Desktop/Chromium.');

  test('Aufnahme starten/stoppen, Audio-Player erscheint und ist abspielbar', async ({
    browser,
  }) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(alice, bob);
      // HINWEIS: Im Dev-Modus (React StrictMode) bleibt `unmountedRef` im
      // Composer nach dem simulierten Unmount `true`; `startVoiceRecording`
      // bricht dann nach getUserMedia ab. Der Test dokumentiert den Fehler.
      await alice.page.getByTestId('voice-record').click();
      await expect(alice.page.getByTestId('voice-recorder')).toBeVisible({ timeout: 15_000 });
      await expect
        .poll(() => alice.page.getByTestId('voice-timer').innerText(), { timeout: 10_000 })
        .not.toBe('0:00');

      await alice.page.getByTestId('voice-stop').click();
      await expect(alice.page.getByTestId('voice-recorder')).toHaveCount(0, { timeout: 15_000 });

      const audio = alice.page.getByTestId('file-audio-player');
      await expect(audio).toBeVisible({ timeout: 90_000 });

      const initial = await audio.evaluate((element: HTMLAudioElement) => ({
        paused: element.paused,
        autoplay: element.autoplay,
      }));
      expect(initial.paused, 'Audio darf nicht automatisch starten').toBe(true);
      expect(initial.autoplay).toBe(false);

      await audio.evaluate(async (element: HTMLAudioElement) => {
        await element.play();
      });
      await expect
        .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).paused))
        .toBe(false);
      await expect
        .poll(() => audio.evaluate((element) => (element as HTMLAudioElement).currentTime), {
          timeout: 15_000,
        })
        .toBeGreaterThan(0);

      // Empfängerseite lädt die entschlüsselte Sprachnachricht ebenfalls.
      await openDm(bob.page, alice.displayName);
      await expect(bob.page.getByTestId('file-audio-player')).toBeVisible({ timeout: 90_000 });
    } finally {
      await closeUsers(alice, bob);
    }
  });
});
