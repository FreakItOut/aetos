import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from '../../src/lib/secretbox';

const KEY = randomBytes(32);
const OTHER_KEY = randomBytes(32);

describe('AES-256-GCM Secretbox', () => {
  it('ver- und entschlüsselt verlustfrei', () => {
    const blob = encryptSecret('JBSWY3DPEHPK3PXP', KEY, 'user-1');
    expect(decryptSecret(blob, KEY, 'user-1')).toBe('JBSWY3DPEHPK3PXP');
  });

  it('bindet das Zusatzdatum (AAD) an den Kontext', () => {
    const blob = encryptSecret('geheim', KEY, 'user-1');
    expect(() => decryptSecret(blob, KEY, 'user-2')).toThrow();
  });

  it('schlägt bei falschem Schlüssel fehl', () => {
    const blob = encryptSecret('geheim', KEY);
    expect(() => decryptSecret(blob, OTHER_KEY)).toThrow();
  });

  it('erkennt Manipulation am Ciphertext', () => {
    const blob = encryptSecret('geheim', KEY);
    const tampered = Buffer.from(blob);
    const lastIndex = tampered.length - 1;
    tampered[lastIndex] = (tampered[lastIndex]! ^ 0xff) & 0xff;
    expect(() => decryptSecret(tampered, KEY)).toThrow();
  });

  it('nutzt bei gleichem Klartext unterschiedliche IVs', () => {
    const a = encryptSecret('gleich', KEY);
    const b = encryptSecret('gleich', KEY);
    expect(a.equals(b)).toBe(false);
  });

  it('lehnt falsche Schlüssellängen und kurze Blobs ab', () => {
    expect(() => encryptSecret('x', randomBytes(16))).toThrow();
    expect(() => decryptSecret(Buffer.from([1, 2, 3]), KEY)).toThrow();
  });
});
