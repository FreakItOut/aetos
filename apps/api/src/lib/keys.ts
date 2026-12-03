import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

/**
 * Schlüsselverwaltung für Server-Geheimnisse:
 *  - solltest du größere Secrets speichern, generiere den Schlüssel mit
 *    `pnpm --filter @nexus/api keys:generate` und setze SECRETS_ENCRYPTION_KEY.
 */

export function generateEncryptionKey(): Buffer {
  return randomBytes(32);
}

export function loadKeyFromFile(path: string): Buffer {
  const raw = readFileSync(path, 'utf8').trim();
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error(`Schlüssel in ${path} muss 32 Byte (base64) lang sein.`);
  }
  return key;
}
