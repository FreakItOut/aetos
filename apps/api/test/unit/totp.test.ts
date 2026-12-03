import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  otpauthUrl,
  totpCode,
  verifyTotp,
} from '../../src/lib/totp';

/**
 * Prüft die Implementierung gegen die offiziellen Testvektoren aus
 * RFC 6238 (Appendix B) — SHA-1, Secret "12345678901234567890", 8 Stellen.
 */
const RFC_SECRET_ASCII = '12345678901234567890';
const RFC_SECRET_BASE32 = base32Encode(Buffer.from(RFC_SECRET_ASCII, 'ascii'));

const RFC_VECTORS: ReadonlyArray<[seconds: number, expected8: string]> = [
  [59, '94287082'],
  [1_111_111_109, '07081804'],
  [1_111_111_111, '14050471'],
  [1_234_567_890, '89005924'],
  [2_000_000_000, '69279037'],
  [20_000_000_000, '65353130'],
];

describe('Base32 (RFC 4648)', () => {
  it('kodiert das RFC-Secret korrekt', () => {
    expect(RFC_SECRET_BASE32).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });

  it('ist verlustfrei (Roundtrip)', () => {
    const bytes = Buffer.from([0, 1, 2, 250, 255, 128, 64, 32, 16, 8]);
    expect(base32Decode(base32Encode(bytes)).equals(bytes)).toBe(true);
  });

  it('akzeptiert Padding und Leerzeichen', () => {
    expect(base32Decode('GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ====').length).toBe(20);
  });

  it('lehnt ungültige Zeichen ab', () => {
    expect(() => base32Decode('NOT-BASE32!!')).toThrow();
  });
});

describe('TOTP (RFC 6238)', () => {
  it.each(RFC_VECTORS)('Code bei T=%i s ist %s', (seconds, expected) => {
    expect(totpCode(RFC_SECRET_BASE32, { digits: 8, time: seconds * 1000 })).toBe(expected);
  });

  it('liefert die letzten 6 Ziffern im Standardformat', () => {
    // 94287082 → 287082
    expect(totpCode(RFC_SECRET_BASE32, { time: 59_000 })).toBe('287082');
  });

  it('verifyTotp akzeptiert nur gültige Codes und beachtet das Fenster', () => {
    const time = 1_111_111_111_000;
    expect(verifyTotp(RFC_SECRET_BASE32, '14050471', { digits: 8, time })).toBe(true);
    expect(verifyTotp(RFC_SECRET_BASE32, '14050472', { digits: 8, time })).toBe(false);
    // Ein Zeitschritt daneben: nur mit Fenster gültig.
    expect(
      verifyTotp(RFC_SECRET_BASE32, '07081804', { digits: 8, time, window: 0 }),
    ).toBe(false);
    expect(
      verifyTotp(RFC_SECRET_BASE32, '07081804', { digits: 8, time, window: 1 }),
    ).toBe(true);
  });

  it('lehnt falsche Längen und Nicht-Ziffern ab', () => {
    expect(verifyTotp(RFC_SECRET_BASE32, '1405', { time: Date.now() })).toBe(false);
    expect(verifyTotp(RFC_SECRET_BASE32, 'ABCDEF', { time: Date.now() })).toBe(false);
  });

  it('generiert Secrets mit ausreichender Länge im Base32-Alphabet', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]+$/);
    expect(base32Decode(secret).length).toBe(20);
  });

  it('baut eine gültige otpauth-URL', () => {
    const url = otpauthUrl({ secret: 'ABC234', account: 'alice', issuer: 'Nexus' });
    expect(url).toContain('otpauth://totp/Nexus%3Aalice?');
    expect(url).toContain('secret=ABC234');
    expect(url).toContain('algorithm=SHA1');
    expect(url).toContain('period=30');
  });
});
