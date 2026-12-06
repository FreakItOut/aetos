/**
 * Reine Helfer für Einladungslinks: URL-Bau, Ablauf-Text, Code-Prüfung.
 *
 * Getrennt von den Komponenten, damit `/join/:code` (Route), Dialog und Tests
 * dieselbe Formatierung nutzen.
 */
import type { Language } from '../i18n/I18nProvider';
import { translate } from '../i18n/I18nProvider';

export const JOIN_PATH_PREFIX = '/join/';

/**
 * Absolute Beitritts-URL für einen Code.
 *
 * Bewusst relativ zur aktuellen Origin: im Web ist das die echte Domain, in
 * der Tauri-App eine `tauri://`-URL — dort ist der Link zum Teilen ungeeignet,
 * aber ein Copy/QR bleibt funktional, und ein Server-Wechsel ändert die Basis
 * ohne Code-Änderung.
 */
export function inviteLinkFor(
  code: string,
  origin: string | undefined = typeof window !== 'undefined' ? window.location.origin : undefined,
): string {
  const path = `${JOIN_PATH_PREFIX}${encodeURIComponent(code)}`;
  return origin === undefined || origin === 'null' ? path : `${origin}${path}`;
}

/** Code aus einer beliebigen URL/Pfad-Eingabe (auch volle Links). */
export function inviteCodeFromInput(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed === '') return null;
  const match = /\/join\/([A-Za-z0-9_-]{6,32})/.exec(trimmed);
  if (match?.[1] !== undefined) return match[1];
  if (/^[A-Za-z0-9_-]{6,32}$/.test(trimmed)) return trimmed;
  return null;
}

/**
 * „Läuft ab in 6 Tagen" / „Läuft ab am 13.12.2026, 10:00" — abhängig davon,
 * wie weit der Ablauf entfernt ist. Abgelaufene Links werden klar benannt.
 */
export function formatInviteExpiry(
  expiresAt: string,
  now: Date = new Date(),
  language: Language = 'de',
): string {
  const target = Date.parse(expiresAt);
  if (!Number.isFinite(target)) return '';
  const remainingMs = target - now.getTime();
  if (remainingMs <= 0) return translate(language, 'invite.expired');
  const days = Math.floor(remainingMs / (24 * 60 * 60 * 1000));
  if (days >= 1) return translate(language, 'invite.inDays', { count: days });
  const hours = Math.max(1, Math.floor(remainingMs / (60 * 60 * 1000)));
  return translate(language, 'invite.inHours', { count: hours });
}
