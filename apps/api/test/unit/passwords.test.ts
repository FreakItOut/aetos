import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ARGON2,
  checkPasswordPolicy,
  hashPassword,
  hashSecret,
  verifyPassword,
  verifySecret,
} from '../../src/lib/passwords';

const FAST_ARGON = { memoryKib: 8192, timeCost: 1, parallelism: 1 };

describe('Passwort-Hashing (Argon2id)', () => {
  it('verifiziert korrekte Passwörter und lehnt falsche ab', async () => {
    const hash = await hashPassword('korrekt-pferd-batterie', FAST_ARGON);
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'korrekt-pferd-batterie')).toBe(true);
    expect(await verifyPassword(hash, 'falsch')).toBe(false);
  });

  it('erzeugt für dasselbe Passwort unterschiedliche Hashes (Salt)', async () => {
    const [a, b] = await Promise.all([
      hashPassword('gleiches-passwort-123', FAST_ARGON),
      hashPassword('gleiches-passwort-123', FAST_ARGON),
    ]);
    expect(a).not.toBe(b);
  });

  it('bricht bei beschädigtem Hash nicht ab', async () => {
    expect(await verifyPassword('kein-argon2-hash', 'egal')).toBe(false);
  });

  it('nutzt sichere Produktionsparameter als Default', () => {
    expect(DEFAULT_ARGON2.memoryKib).toBeGreaterThanOrEqual(65536);
    expect(DEFAULT_ARGON2.timeCost).toBeGreaterThanOrEqual(3);
  });

  it('hasht Secrets (Recovery-Codes) separat und verifizierbar', async () => {
    const hash = await hashSecret('ABCD-EFGH');
    expect(await verifySecret(hash, 'ABCD-EFGH')).toBe(true);
    expect(await verifySecret(hash, 'ABCD-EFGI')).toBe(false);
  });
});

describe('Passwort-Policy', () => {
  it('akzeptiert lange Passphrasen', () => {
    expect(checkPasswordPolicy('vier-wörter-sind-besser-als-eins').ok).toBe(true);
  });

  it('lehnt zu kurze Passwörter ab', () => {
    const result = checkPasswordPolicy('kurz1234');
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('10 Zeichen');
  });

  it('lehnt verbreitete Passwörter ab (auch mit Leerzeichen)', () => {
    expect(checkPasswordPolicy('passwort123').ok).toBe(false);
    expect(checkPasswordPolicy('pass wort 123').ok).toBe(false);
    expect(checkPasswordPolicy('1234567890').ok).toBe(false);
  });

  it('lehnt Passwörter mit Handle-/Namensbestandteil ab', () => {
    const result = checkPasswordPolicy('alice-ist-super-2026', { handle: 'alice' });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('Handle');
  });

  it('ignoriert zu kurze Kontextwerte', () => {
    expect(checkPasswordPolicy('verlangespasswort', { handle: 'ab' }).ok).toBe(true);
  });
});
