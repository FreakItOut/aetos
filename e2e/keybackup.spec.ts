import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import {
  closeUsers,
  createDm,
  createGroup,
  goToChat,
  loginUser,
  openConversation,
  openDm,
  openSettings,
  openSettingsSection,
  registerUser,
  sendMessage,
  unlockE2EE,
} from './helpers';

const BACKUP_PASSPHRASE = 'backup-passphrase-123';

function collectPageErrors(page: Page, sink: string[]): void {
  page.on('pageerror', (error) => sink.push(error.message));
}

/** Wartet auf entschlüsselten Text und meldet sonst die Undecryptable-Karte. */
async function expectDecryptedText(page: Page, text: string, context: string): Promise<void> {
  try {
    await expect(page.getByText(text, { exact: true })).toBeVisible({ timeout: 15_000 });
  } catch (cause) {
    const card = page.getByText(/Nachricht kann nicht entschlüsselt werden/);
    const detail =
      (await card.count()) > 0
        ? (await card.first().innerText()).replace(/\s+/g, ' ').trim()
        : 'Nachricht nicht gefunden';
    throw new Error(`${context}: ${detail}`, { cause });
  }
}

test.describe('Key-Backup / Geräte-Umzug', () => {
  test('Gerät A → Backup → Gerät B → Verlauf lesbar, falsche Passphrase schlägt fehl', async ({
    browser,
  }) => {
    test.setTimeout(300_000);

    const suffix = randomBytes(4).toString('hex');
    const dmText = `vor dem Umzug ${suffix}`;
    const replyText = `antwort ${suffix}`;
    const groupText = `gruppe ${suffix}`;
    const afterMoveText = `nach dem Umzug ${suffix}`;
    const afterMoveReply = `antwort nach umzug ${suffix}`;
    const groupAfterMoveText = `gruppe nach umzug ${suffix}`;
    const groupTitle = `E2E Backup ${suffix}`;
    const deviceBPassphrase = `device-b-passphrase-${suffix}`;

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const pageErrors: string[] = [];
    collectPageErrors(alice.page, pageErrors);
    collectPageErrors(bob.page, pageErrors);

    let aliceB: Awaited<ReturnType<typeof loginUser>> | null = null;

    try {
      // ── Gerät A: DM + Gruppe mit Verlauf ─────────────────────────────────
      await createDm(alice, bob);
      await sendMessage(alice.page, dmText);

      await openDm(bob.page, alice.displayName);
      await expect(bob.page.getByText(dmText, { exact: true })).toBeVisible({ timeout: 45_000 });
      await sendMessage(bob.page, replyText);
      await expect(alice.page.getByText(replyText, { exact: true })).toBeVisible({
        timeout: 45_000,
      });

      await createGroup(alice, [alice, bob], groupTitle);
      await openConversation(bob.page, groupTitle);
      await sendMessage(alice.page, groupText);
      await expect(bob.page.getByText(groupText, { exact: true })).toBeVisible({
        timeout: 45_000,
      });

      // ── Backup auf Gerät A ───────────────────────────────────────────────
      await openSettings(alice.page);
      await openSettingsSection(alice.page, 'security');
      await expect(alice.page.getByText('Sicherung & Geräte-Umzug')).toBeVisible({
        timeout: 30_000,
      });
      await alice.page.getByTestId('e2ee-backup-passphrase').fill(BACKUP_PASSPHRASE);
      await alice.page.getByTestId('e2ee-backup-confirm').fill(BACKUP_PASSPHRASE);

      const downloadPromise = alice.page.waitForEvent('download', { timeout: 60_000 });
      await alice.page.getByTestId('e2ee-backup-create').click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toMatch(/^nexus-keybackup-.*\.json$/);

      const backupPath = await download.path();
      expect(backupPath).not.toBeNull();
      const backupJson = JSON.parse(readFileSync(backupPath as string, 'utf8')) as {
        format?: string;
        header?: { format?: string };
      };
      expect(backupJson.header?.format ?? backupJson.format).toBe('nexus-keybackup');

      // ── Gerät B: neuer Context, Login, neue E2EE-Identität ──────────────
      aliceB = await loginUser(browser, alice, deviceBPassphrase);
      collectPageErrors(aliceB.page, pageErrors);

      await goToChat(aliceB.page);
      await openDm(aliceB.page, bob.displayName);
      // Frisches Gerät: alter Klartext ist nicht lesbar (fehlt oder Platzhalter).
      await expect(aliceB.page.getByText(dmText, { exact: true })).toHaveCount(0);
      const undecryptable = aliceB.page.getByText(/Nachricht kann nicht entschlüsselt werden/);
      if ((await undecryptable.count()) > 0) {
        await expect(undecryptable.first()).toBeVisible();
      }

      // ── Negativ: falsche Backup-Passphrase ──────────────────────────────
      await openSettings(aliceB.page);
      await openSettingsSection(aliceB.page, 'security');
      // Optionaler Multi-Device-Beleg: Gerät A + B sind zwei Geräte.
      const devicesSection = aliceB.page
        .locator('section')
        .filter({ has: aliceB.page.getByRole('heading', { name: 'Geräte' }) })
        .last();
      await expect(devicesSection.locator('li')).toHaveCount(2, { timeout: 15_000 });
      await aliceB.page.getByTestId('e2ee-backup-file').setInputFiles(backupPath as string);
      await aliceB.page
        .getByTestId('e2ee-backup-import-passphrase')
        .fill(`wrong-${BACKUP_PASSPHRASE}`);
      await aliceB.page.getByTestId('e2ee-backup-import').click();

      await expect(
        aliceB.page
          .getByText(
            /Passphrase falsch|falsche Passphrase|ungültige Passphrase|Sicherung.*(fehl|ungültig)|Import.*(fehl|ungültig)|Entschlüsselung fehlgeschlagen/i,
          )
          .first(),
      ).toBeVisible({ timeout: 45_000 });
      const result = aliceB.page.getByTestId('e2ee-backup-result');
      if ((await result.count()) > 0) {
        await expect(result).not.toHaveText(/[1-9]\d*\s+Einträge übernommen/i);
      }

      // ── Korrekter Restore ───────────────────────────────────────────────
      await aliceB.page.getByTestId('e2ee-backup-file').setInputFiles(backupPath as string);
      await aliceB.page.getByTestId('e2ee-backup-import-passphrase').fill(BACKUP_PASSPHRASE);
      await aliceB.page.getByTestId('e2ee-backup-import').click();

      await expect(result).toBeVisible({ timeout: 60_000 });
      await expect
        .poll(async () => (await result.innerText()).replace(/\s+/g, ' '), { timeout: 60_000 })
        .toMatch(/[1-9]\d*\s+Einträge übernommen/i);

      // ── Reload + Verlauf prüfen ─────────────────────────────────────────
      await aliceB.page.getByTestId('e2ee-backup-reload').click();
      // Reload behält die Route (/settings); erst zurück zum Chat, dann ggf. entsperren.
      await expect(
        aliceB.page
          .getByTestId('e2ee-passphrase')
          .or(aliceB.page.getByTestId('conversation-create'))
          .or(aliceB.page.getByRole('heading', { name: 'Einstellungen' })),
      ).toBeVisible({ timeout: 45_000 });
      if (
        await aliceB.page
          .getByRole('heading', { name: 'Einstellungen' })
          .isVisible()
          .catch(() => false)
      ) {
        await aliceB.page.getByRole('link', { name: 'Zurück' }).click();
      }
      await expect(
        aliceB.page
          .getByTestId('e2ee-passphrase')
          .or(aliceB.page.getByTestId('conversation-create')),
      ).toBeVisible({ timeout: 45_000 });
      if (
        await aliceB.page
          .getByTestId('e2ee-passphrase')
          .isVisible()
          .catch(() => false)
      ) {
        await unlockE2EE(aliceB.page, deviceBPassphrase);
      }
      await goToChat(aliceB.page);

      await openDm(aliceB.page, bob.displayName);
      await expect(aliceB.page.getByText(dmText, { exact: true })).toBeVisible({
        timeout: 60_000,
      });
      await expect(aliceB.page.getByText(replyText, { exact: true })).toBeVisible({
        timeout: 60_000,
      });

      await openConversation(aliceB.page, groupTitle);
      await expect(aliceB.page.getByText(groupText, { exact: true })).toBeVisible({
        timeout: 60_000,
      });

      // ── Gerät B sendet neu: frische X3DH-/Prekey-Session ────────────────
      await openDm(aliceB.page, bob.displayName);
      await sendMessage(aliceB.page, afterMoveText);
      await openDm(bob.page, alice.displayName);
      await expectDecryptedText(
        bob.page,
        afterMoveText,
        'Bob liest neue Prekey-Nachricht von Gerät B',
      );

      // Antwort in die Gegenrichtung (Bob → Gerät B).
      await sendMessage(bob.page, afterMoveReply);
      await expectDecryptedText(
        aliceB.page,
        afterMoveReply,
        'Gerät B liest Antwort von Bob auf die neue Nachricht',
      );

      // Gruppen-Nachricht von Gerät B → Bob liest sie.
      await openConversation(aliceB.page, groupTitle);
      await sendMessage(aliceB.page, groupAfterMoveText);
      await openConversation(bob.page, groupTitle);
      await expectDecryptedText(
        bob.page,
        groupAfterMoveText,
        'Bob liest neue Gruppennachricht von Gerät B',
      );

      expect(pageErrors, `Unhandled page errors: ${pageErrors.join(' | ')}`).toEqual([]);
    } finally {
      await closeUsers(alice, bob, ...(aliceB === null ? [] : [aliceB]));
    }
  });
});
