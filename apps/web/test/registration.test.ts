import { describe, expect, it } from 'vitest';
import {
  MIN_REGISTRATION_PASSWORD_LENGTH,
  validateRegistrationPassword,
} from '../src/lib/registration';

describe('Registrierung: Passwort verpflichtend', () => {
  it('ohne Passwort blockiert', () => {
    expect(validateRegistrationPassword('')).toMatch(/mindestens 10 Zeichen/);
  });

  it('zu kurzes Passwort blockiert', () => {
    expect(validateRegistrationPassword('a'.repeat(MIN_REGISTRATION_PASSWORD_LENGTH - 1))).not.toBeNull();
  });

  it('gültiges Passwort (min. 10) ist ok', () => {
    expect(validateRegistrationPassword('a'.repeat(MIN_REGISTRATION_PASSWORD_LENGTH))).toBeNull();
    expect(validateRegistrationPassword('correct horse battery')).toBeNull();
  });
});
