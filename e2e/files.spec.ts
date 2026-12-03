import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { closeUsers, createDm, openDm, registerUser } from './helpers';

const FILE_SIZE = 64 * 1024;

/** 64-KB-Binärdatei mit eindeutigem Klartext-Marker am Anfang. */
function buildBinaryFile(): { bytes: Buffer; marker: Buffer; name: string } {
  const marker = Buffer.from(`NEXUS-E2E-PLAINTEXT-${randomBytes(8).toString('hex')}`, 'utf8');
  const bytes = Buffer.alloc(FILE_SIZE);
  for (let index = 0; index < FILE_SIZE; index += 1) {
    bytes[index] = (index * 31 + 7) & 0xff;
  }
  marker.copy(bytes, 0);
  return { bytes, marker, name: `e2e-${randomBytes(4).toString('hex')}.bin` };
}

test.describe('Verschlüsselte Dateianhänge', () => {
  test('64-KB-Datei: Upload, Anzeige, exakter Download und Ciphertext-Gegenprobe', async ({
    browser,
  }) => {
    test.setTimeout(300_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(alice, bob);

      const file = buildBinaryFile();
      await alice.page.getByTestId('message-attach-input').setInputFiles({
        name: file.name,
        mimeType: 'application/octet-stream',
        buffer: file.bytes,
      });

      // Upload + E2EE-Nachricht: Anhang-Karte mit Name und Größe.
      const aliceCard = alice.page.locator('main li').filter({ hasText: file.name }).first();
      await expect(aliceCard).toBeVisible({ timeout: 90_000 });
      await expect(aliceCard).toContainText('64 KB');

      await openDm(bob.page, alice.displayName);
      const bobCard = bob.page.locator('main li').filter({ hasText: file.name }).first();
      await expect(bobCard).toBeVisible({ timeout: 60_000 });
      await expect(bobCard).toContainText('64 KB');

      // Download bei Bob und gleichzeitig die presigned URLs mitschneiden.
      const downloadPromise = bob.page.waitForEvent('download', { timeout: 60_000 });
      const urlsPromise = bob.page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' &&
          /\/api\/v1\/attachments\/[^/]+\/urls$/.test(new URL(response.url()).pathname),
        { timeout: 60_000 },
      );

      await bobCard.getByRole('button', { name: 'Download', exact: true }).click();

      const download = await downloadPromise;
      const urlsResponse = await urlsPromise;
      expect(download.suggestedFilename()).toBe(file.name);

      const downloadedPath = await download.path();
      expect(downloadedPath).not.toBeNull();
      const downloaded = readFileSync(downloadedPath as string);
      expect(downloaded.length).toBe(file.bytes.length);
      expect(downloaded.equals(file.bytes)).toBe(true);

      // Server-Gegenprobe: die presigned GET-Objekte sind Ciphertext.
      const payload = (await urlsResponse.json()) as {
        downloads: Array<{ index: number; url: string }>;
      };
      expect(payload.downloads.length).toBeGreaterThan(0);
      const chunks: Buffer[] = [];
      for (const entry of [...payload.downloads].sort((a, b) => a.index - b.index)) {
        const response = await fetch(entry.url);
        expect(response.ok).toBe(true);
        chunks.push(Buffer.from(await response.arrayBuffer()));
      }
      const storedBytes = Buffer.concat(chunks);

      // Kein Klartext-Marker im gespeicherten Objekt, und es ist nicht die Datei selbst.
      expect(storedBytes.indexOf(file.marker)).toBe(-1);
      expect(storedBytes.equals(file.bytes)).toBe(false);
      // AEAD-Overhead (Nonce/Tag/Header) macht den Ciphertext größer als den Klartext.
      expect(storedBytes.length).toBeGreaterThan(file.bytes.length);
    } finally {
      await closeUsers(alice, bob);
    }
  });
});
