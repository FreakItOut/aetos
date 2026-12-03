/** Passwortregeln der Registrierung (spiegelt `passwordSchema` der API: min. 10). */
export const MIN_REGISTRATION_PASSWORD_LENGTH = 10;

/**
 * Passwort ist bei der Registrierung verpflichtend — ein passwortloses Konto
 * ohne Passkey wäre nach dem Logout ausgesperrt. Passkeys bleiben Zusatz.
 */
export function validateRegistrationPassword(password: string): string | null {
  if (password.length < MIN_REGISTRATION_PASSWORD_LENGTH) {
    return `Passwort muss mindestens ${MIN_REGISTRATION_PASSWORD_LENGTH} Zeichen haben.`;
  }
  return null;
}
