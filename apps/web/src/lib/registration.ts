import type { TranslationKey, TranslationParams } from '../i18n/messages.de';

/** Passwortregeln der Registrierung (spiegelt `passwordSchema` der API: min. 10). */
export const MIN_REGISTRATION_PASSWORD_LENGTH = 10;

type Translate = (key: TranslationKey, params?: TranslationParams) => string;

/**
 * Passwort ist bei der Registrierung verpflichtend — ein passwortloses Konto
 * ohne Passkey wäre nach dem Logout ausgesperrt. Passkeys bleiben Zusatz.
 *
 * Ohne `t` bleibt die Meldung deutsch (bestehende Tests/Aufrufer).
 */
export function validateRegistrationPassword(
  password: string,
  t?: Translate,
): string | null {
  if (password.length < MIN_REGISTRATION_PASSWORD_LENGTH) {
    return t !== undefined
      ? t('register.passwordTooShort', { min: MIN_REGISTRATION_PASSWORD_LENGTH })
      : `Passwort muss mindestens ${MIN_REGISTRATION_PASSWORD_LENGTH} Zeichen haben.`;
  }
  return null;
}
