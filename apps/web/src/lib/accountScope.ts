/**
 * Aktueller Konto-/Server-Scope für lokale, kontogebundene Onboarding- und
 * Backup-Metadaten.
 *
 * Wird vom `AuthProvider` nach erfolgreicher Authentifizierung aus dem
 * `me()`-Profil gesetzt und beim Logout bzw. Sitzungsablauf geleert. Dadurch
 * erbt ein zweiter Nutzer auf demselben Browser nicht den Onboarding- oder
 * Backup-Zustand des vorherigen Kontos. Es werden keine Daten übertragen.
 */

export interface AccountScope {
  /** Normalisierte Server-URL (same-origin `/api/v1` oder gespeicherter Server). */
  server: string;
  /** Stabile Konto-ID aus dem Profil (`profile.user.id`). */
  userId: string;
  handle?: string | undefined;
}

let currentScope: AccountScope | null = null;

export function setAccountScope(scope: AccountScope | null): void {
  if (scope === null) {
    currentScope = null;
    return;
  }
  const server = scope.server.trim();
  const userId = scope.userId.trim();
  if (server === '' || userId === '') {
    currentScope = null;
    return;
  }
  currentScope = {
    server,
    userId,
    ...(scope.handle !== undefined ? { handle: scope.handle } : {}),
  };
}

export function clearAccountScope(): void {
  currentScope = null;
}

export function getAccountScope(): AccountScope | null {
  return currentScope;
}

/** Eindeutiger Schlüssel aus Server-Scope + Konto-ID; `null` ohne Anmeldung. */
export function accountScopeId(scope: AccountScope | null = currentScope): string | null {
  if (scope === null) return null;
  const server = scope.server.trim();
  const userId = scope.userId.trim();
  if (server === '' || userId === '') return null;
  return `${encodeURIComponent(server)}|${encodeURIComponent(userId)}`;
}
