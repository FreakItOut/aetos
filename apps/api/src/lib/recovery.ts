import { randomInt } from 'node:crypto';

/**
 * Recovery-Codes: 10 Einmal-Codes im Format "XXXX-XXXX".
 * Alphabet ohne verwechselbare Zeichen (kein I, L, O, 0, 1); wird nur gehasht
 * (Argon2id) gespeichert. `L` ist bewusst ausgeschlossen, weil
 * `normalizeRecoveryCode` L→1 abbildet — sonst normalisieren erzeugte Codes
 * nicht auf sich selbst und wären nie verifizierbar.
 */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const GROUP_LENGTH = 4;
const GROUPS = 2;

export const RECOVERY_CODE_COUNT = 10;

export function generateRecoveryCode(): string {
  const chars: string[] = [];
  for (let i = 0; i < GROUP_LENGTH * GROUPS; i += 1) {
    chars.push(ALPHABET[randomInt(ALPHABET.length)]!);
  }
  const groups: string[] = [];
  for (let i = 0; i < GROUPS; i += 1) {
    groups.push(chars.slice(i * GROUP_LENGTH, (i + 1) * GROUP_LENGTH).join(''));
  }
  return groups.join('-');
}

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes = new Set<string>();
  while (codes.size < count) {
    codes.add(generateRecoveryCode());
  }
  return [...codes];
}

/** Normalisiert Nutzereingaben ("abcd efgh", "ABCD-EFGH") auf das Speicherformat. */
export function normalizeRecoveryCode(input: string): string {
  const cleaned = input
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/O/g, '0')
    .replace(/I/g, '1')
    .replace(/L/g, '1');
  if (cleaned.length !== GROUP_LENGTH * GROUPS) {
    return input.toUpperCase().replace(/[^A-Z0-9-]/g, '');
  }
  return `${cleaned.slice(0, GROUP_LENGTH)}-${cleaned.slice(GROUP_LENGTH)}`;
}

export function looksLikeRecoveryCode(input: string): boolean {
  const normalized = normalizeRecoveryCode(input);
  return /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(normalized);
}
