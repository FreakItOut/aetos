import { randomInt } from 'node:crypto';
import {
  CONVERSATION_INVITE_CODE_LENGTH,
  isConversationAdminRole,
  type AssignableConversationRole,
  type ConversationRole,
} from '@nexus/protocol';

/**
 * Reine Regeln der Gruppenverwaltung.
 *
 * Bewusst ohne DB-Zugriff: Die Entscheidungen („darf entfernen", „letzter
 * Admin?") sind damit unabhängig von Postgres testbar; der Service liefert
 * nur die Zählwerte (z. B. `otherAdminCount`).
 */

/**
 * Zeichenvorrat für Einladungscodes: Crockford-Base32 ohne die
 * verwechselbaren Zeichen `I`, `L`, `O`, `U`. Großbuchstaben sind die
 * Normalform; Eingaben werden case-insensitiv akzeptiert.
 */
export const INVITE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Darf `actor` ein anderes Mitglied entfernen? (Selbst-Verlassen ist immer ok) */
export function canRemoveMember(input: {
  actorUserId: string;
  actorRole: ConversationRole;
  targetUserId: string;
}): boolean {
  if (input.actorUserId === input.targetUserId) return true;
  return isConversationAdminRole(input.actorRole);
}

/**
 * Darf die Rolle geändert werden? Nur Admins; `owner` ist kein setzbarer Zielwert.
 */
export function canChangeRole(input: {
  actorRole: ConversationRole;
  nextRole: AssignableConversationRole;
}): boolean {
  return isConversationAdminRole(input.actorRole) && (input.nextRole === 'admin' || input.nextRole === 'member');
}

/**
 * Würde die Änderung die Gruppe ohne Admin zurücklassen?
 *
 * `otherAdminCount` zählt aktive Admins **ohne** das Zielmitglied.
 * - Herabstufen eines Admins auf `member` ist verboten, wenn danach keiner mehr übrig ist.
 * - Entfernen eines Admins ebenso.
 */
export function wouldLeaveGroupWithoutAdmin(input: {
  targetRole: ConversationRole;
  nextRole: AssignableConversationRole | 'removed';
  otherAdminCount: number;
}): boolean {
  if (!isConversationAdminRole(input.targetRole)) return false;
  if (input.nextRole === 'admin') return false;
  return input.otherAdminCount <= 0;
}

/** Zufälliger Code aus dem Crockford-Alphabet (kryptografisch sicher). */
export function generateInviteCode(length: number = CONVERSATION_INVITE_CODE_LENGTH): string {
  let code = '';
  for (let index = 0; index < length; index += 1) {
    // `randomInt` liefert bereits uniforme Werte im Bereich [0, length) —
    // kein Modulo-Bias durch Reste von 256.
    code += INVITE_ALPHABET.charAt(randomInt(INVITE_ALPHABET.length));
  }
  return code;
}

/** Normalisiert einen eingegebenen Code (Großbuchstaben, ohne Trennzeichen). */
export function normalizeInviteCode(code: string): string {
  return code.trim().toUpperCase().replace(/[\s-]/g, '');
}

/** Prüft einen Code gegen das Alphabet (nach Normalisierung). */
export function isValidInviteCodeFormat(code: string): boolean {
  const normalized = normalizeInviteCode(code);
  if (normalized.length < 6 || normalized.length > 32) return false;
  return [...normalized].every((char) => INVITE_ALPHABET.includes(char));
}
