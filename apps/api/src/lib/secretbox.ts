import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM für Server-Geheimnisse "at rest" (TOTP-Secrets).
 * Format: [1 Byte Version][12 Byte IV][16 Byte Tag][Ciphertext]
 *   additionalData bindet den Kontext (z. B. userId), damit ein Blob nicht
 *   zwischen Zeilen hin- und hergeschoben werden kann.
 */
const VERSION = 1;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export function encryptSecret(plaintext: string, key: Buffer, additionalData?: string): Buffer {
  if (key.length !== 32) throw new Error('encryptSecret: Schlüssel muss 32 Byte lang sein.');
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LENGTH });
  if (additionalData !== undefined) {
    cipher.setAAD(Buffer.from(additionalData, 'utf8'));
  }
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([VERSION]), iv, tag, ciphertext]);
}

export function decryptSecret(blob: Buffer, key: Buffer, additionalData?: string): string {
  if (key.length !== 32) throw new Error('decryptSecret: Schlüssel muss 32 Byte lang sein.');
  if (blob.length < 1 + IV_LENGTH + TAG_LENGTH) {
    throw new Error('decryptSecret: Blob ist unvollständig.');
  }
  const version = blob[0];
  if (version !== VERSION) {
    throw new Error(`decryptSecret: unbekannte Version ${String(version)}.`);
  }
  const iv = blob.subarray(1, 1 + IV_LENGTH);
  const tag = blob.subarray(1 + IV_LENGTH, 1 + IV_LENGTH + TAG_LENGTH);
  const ciphertext = blob.subarray(1 + IV_LENGTH + TAG_LENGTH);
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LENGTH });
  decipher.setAuthTag(tag);
  if (additionalData !== undefined) {
    decipher.setAAD(Buffer.from(additionalData, 'utf8'));
  }
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
