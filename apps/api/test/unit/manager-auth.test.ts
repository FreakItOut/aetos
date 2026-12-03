import { describe, expect, it } from 'vitest';
import { isManagerTokenValid } from '../../src/plugins/manager-auth';
import { registrationOpenFromValue } from '../../src/services/settings-service';
import { storageBytesFromSum } from '../../src/services/admin-service';
import { hashPassword, verifyPassword } from '../../src/lib/passwords';

const TOKEN = Buffer.alloc(32, 42).toString('base64');
const ALIAS = Buffer.alloc(32, 43).toString('base64');

describe('Manager-Token-Guard', () => {
  it('akzeptiert nur exakt passende Tokens', () => {
    expect(isManagerTokenValid(TOKEN, TOKEN)).toBe(true);
    expect(isManagerTokenValid(TOKEN, `${TOKEN}x`)).toBe(false);
    expect(isManagerTokenValid(TOKEN, ALIAS)).toBe(false);
  });

  it('akzeptiert beide konfigurierten Tokens gleichberechtigt', () => {
    expect(isManagerTokenValid([TOKEN, ALIAS], TOKEN)).toBe(true);
    expect(isManagerTokenValid([TOKEN, ALIAS], ALIAS)).toBe(true);
    expect(isManagerTokenValid([TOKEN, ALIAS], Buffer.alloc(32, 44).toString('base64'))).toBe(
      false,
    );
  });

  it('lehnt fehlende Werte ab (kein Token konfiguriert/gesendet)', () => {
    expect(isManagerTokenValid(null, TOKEN)).toBe(false);
    expect(isManagerTokenValid([], TOKEN)).toBe(false);
    expect(isManagerTokenValid(TOKEN, null)).toBe(false);
    expect(isManagerTokenValid(null, null)).toBe(false);
    expect(isManagerTokenValid('', '')).toBe(false);
  });

  it('vergleicht längenunabhängig (Hash + timingSafeEqual)', () => {
    expect(isManagerTokenValid(TOKEN, '')).toBe(false);
    expect(isManagerTokenValid(TOKEN, 'kurz')).toBe(false);
    expect(isManagerTokenValid(TOKEN, `${TOKEN}${TOKEN}`)).toBe(false);
  });
});

describe('Settings fail-closed', () => {
  it('nur explizites true öffnet die Registrierung', () => {
    expect(registrationOpenFromValue(true)).toBe(true);
    expect(registrationOpenFromValue(false)).toBe(false);
    expect(registrationOpenFromValue(undefined)).toBe(false);
    expect(registrationOpenFromValue(null)).toBe(false);
    expect(registrationOpenFromValue('true')).toBe(false);
    expect(registrationOpenFromValue({ open: true })).toBe(false);
  });
});

describe('Passwort-Reset-Hash', () => {
  it('erzeugt einen Argon2id-Hash, der das neue Passwort verifiziert', async () => {
    const password = 'neues-sicheres-reset-passwort';
    const hash = await hashPassword(password);
    expect(hash.startsWith('$argon2id$')).toBe(true);
    await expect(verifyPassword(hash, password)).resolves.toBe(true);
    await expect(verifyPassword(hash, 'altes-passwort-123')).resolves.toBe(false);
  });
});

describe('storageBytes-Summierung', () => {
  it('wandelt bigint-Strings sicher und cappt oberhalb von MAX_SAFE_INTEGER', () => {
    expect(storageBytesFromSum(null)).toBeNull();
    expect(storageBytesFromSum(undefined)).toBeNull();
    expect(storageBytesFromSum('0')).toBe(0);
    expect(storageBytesFromSum('12345')).toBe(12345);
    expect(storageBytesFromSum('9007199254740993')).toBe(Number.MAX_SAFE_INTEGER);
    expect(storageBytesFromSum('-1')).toBeNull();
  });
});
