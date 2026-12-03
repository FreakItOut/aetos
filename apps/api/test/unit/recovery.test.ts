import { describe, expect, it } from 'vitest';
import {
  generateRecoveryCodes,
  looksLikeRecoveryCode,
  normalizeRecoveryCode,
} from '../../src/lib/recovery';
import { hashSecret, verifySecret } from '../../src/lib/passwords';

describe('Recovery-Codes', () => {
  it('erzeugt 10 eindeutige Codes im Format XXXX-XXXX', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    }
  });

  it('normalisiert Eingaben tolerant', () => {
    expect(normalizeRecoveryCode('abcd efgh')).toBe('ABCD-EFGH');
    expect(normalizeRecoveryCode('ABCD-EFGH')).toBe('ABCD-EFGH');
    expect(normalizeRecoveryCode('  abcd_efgh  ')).toBe('ABCD-EFGH');
  });

  it('erkennt das Recovery-Format (vs. 6-stelliger TOTP-Code)', () => {
    expect(looksLikeRecoveryCode('ABCD-EFGH')).toBe(true);
    expect(looksLikeRecoveryCode('abcd efgh')).toBe(true);
    expect(looksLikeRecoveryCode('123456')).toBe(false);
  });

  // Regression: Das Alphabet enthielt früher "L", während `normalizeRecoveryCode`
  // L→1 abbildet. Dadurch normalisierten L-Codes nicht auf sich selbst und waren
  // nie verifizierbar (sporadisches `mfa_invalid` beim Recovery-Login).
  it('erzeugt keine Zeichen, die die Normalisierung verändert (I/L/O/0/1)', () => {
    for (let run = 0; run < 200; run += 1) {
      for (const code of generateRecoveryCodes()) {
        expect(normalizeRecoveryCode(code)).toBe(code);
      }
    }
  });

  it('jeder erzeugte Code verifiziert gegen seinen Hash (ohne Mutation durch Normalisierung)', async () => {
    // Genau der echte Login-Pfad: Hash beim Enable, Verify mit normalisiertem Code.
    for (let run = 0; run < 3; run += 1) {
      const codes = generateRecoveryCodes();
      const hashes: string[] = [];
      for (const code of codes) hashes.push(await hashSecret(code));
      for (let index = 0; index < codes.length; index += 1) {
        const code = codes[index]!;
        expect(await verifySecret(hashes[index]!, normalizeRecoveryCode(code))).toBe(true);
      }
    }
  });
});
