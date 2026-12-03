import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  assertNoPlaintextEnvelope,
  closeUsers,
  createDm,
  openDm,
  registerUser,
  sendMessage,
} from './helpers';

test.describe('Chat + E2EE', () => {
  test('zwei Nutzer: Registrierung, E2EE-Setup, DM und entschlüsselte Nachricht', async ({
    browser,
  }) => {
    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');

    try {
      await createDm(alice, bob);

      const token = `e2e-msg-${randomBytes(6).toString('hex')}`;
      await sendMessage(alice.page, token);

      // Bob sieht die DM über den WS-Push und entschlüsselt den Text lokal.
      await openDm(bob.page, alice.displayName);
      await expect(bob.page.getByText(token, { exact: true })).toBeVisible({ timeout: 45_000 });

      // Kein Klartext im serverseitigen Envelope, aber ein Envelope existiert.
      assertNoPlaintextEnvelope(token);

      // Antwort in die Gegenrichtung bestätigt den bidirektionalen Ratchet.
      const reply = `e2e-reply-${randomBytes(6).toString('hex')}`;
      await sendMessage(bob.page, reply);
      await expect(alice.page.getByText(reply, { exact: true })).toBeVisible({ timeout: 45_000 });
    } finally {
      await closeUsers(alice, bob);
    }
  });
});
