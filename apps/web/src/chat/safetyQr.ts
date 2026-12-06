/**
 * Safety-Number-QR (Format `nexus-safety/1`).
 *
 * Der QR enthält bewusst **nur** die bereits sichtbare Safety Number und den
 * Fingerprint des erzeugenden Geräts — kein Schlüsselmaterial, kein Geheimnis.
 * Beim Scannen wird beides gegen die lokal angezeigte Nummer geprüft:
 *
 *  - gleiche Nummer + gleicher Peer-Fingerprint  → `match`
 *  - andere Nummer                               → `number-mismatch`
 *  - gleiche Nummer, aber fremder Fingerprint    → `fingerprint-mismatch`
 *  - unlesbarer/kein Code                        → `invalid`
 *
 * `match` ist die einzige Grundlage für eine lokale Bestätigung.
 */

export const SAFETY_QR_PREFIX = 'nexus-safety/1:';
export const SAFETY_NUMBER_DIGITS = 60;
/** Gruppen à 5 Ziffern wie in der Anzeige (`12345 67890 …`). */
export const SAFETY_NUMBER_GROUP = 5;

const DIGITS_PATTERN = /^\d{60}$/;
/** Fingerprint: hex (SDK-Format, 16 Zeichen) — defensiv auch länger erlaubt. */
const FINGERPRINT_PATTERN = /^[0-9a-f]{8,64}$/i;

export interface SafetyQrPayload {
  version: 1;
  /** Kurz-Fingerprint des Geräts, das diesen QR erzeugt hat. */
  generatorFingerprint: string;
  /** 60 Ziffern ohne Leerzeichen. */
  number: string;
}

export interface SafetyQrLocal {
  /** Fingerprint des Gegenübers, wie ihn dieses Gerät kennt (null = unbekannt). */
  peerFingerprint: string | null;
  /** Lokal angezeigte Safety Number (beliebig formatiert, null = keine). */
  number: string | null;
}

export type SafetyQrVerdict = 'match' | 'number-mismatch' | 'fingerprint-mismatch' | 'invalid';

/** Entfernt Leerraum/Punkte/Bindestriche aus einer angezeigten Nummer. */
export function normalizeSafetyNumber(value: string): string {
  return value.replace(/[\s.\-]/g, '');
}

/** Formatiert 60 Ziffern in 12 Gruppen à 5; andere Längen bleiben unverändert. */
export function formatSafetyNumber(value: string): string {
  const digits = normalizeSafetyNumber(value);
  if (digits.length !== SAFETY_NUMBER_DIGITS) return digits;
  const groups: string[] = [];
  for (let index = 0; index < digits.length; index += SAFETY_NUMBER_GROUP) {
    groups.push(digits.slice(index, index + SAFETY_NUMBER_GROUP));
  }
  return groups.join(' ');
}

export function isSafetyNumber(value: string): boolean {
  return DIGITS_PATTERN.test(normalizeSafetyNumber(value));
}

/** Baut den QR-Text; wirft bei ungültiger Nummer (Programmierfehler). */
export function buildSafetyQr(payload: {
  generatorFingerprint: string;
  number: string;
}): string {
  const fingerprint = payload.generatorFingerprint.trim().toLowerCase();
  if (!FINGERPRINT_PATTERN.test(fingerprint)) {
    throw new Error('Safety-QR braucht einen gültigen Fingerprint.');
  }
  const digits = normalizeSafetyNumber(payload.number);
  if (!DIGITS_PATTERN.test(digits)) {
    throw new Error('Safety-QR braucht eine 60-stellige Safety Number.');
  }
  return `${SAFETY_QR_PREFIX}${fingerprint}:${digits}`;
}

/** Parst gescannten/eingefügten Text; `null` bei fremdem Format. */
export function parseSafetyQr(raw: string): SafetyQrPayload | null {
  const trimmed = raw.trim();
  if (!trimmed.toLowerCase().startsWith(SAFETY_QR_PREFIX)) return null;
  const rest = trimmed.slice(SAFETY_QR_PREFIX.length);
  const separator = rest.indexOf(':');
  if (separator <= 0) return null;
  const fingerprint = rest.slice(0, separator).trim().toLowerCase();
  const number = normalizeSafetyNumber(rest.slice(separator + 1));
  if (!FINGERPRINT_PATTERN.test(fingerprint)) return null;
  if (!DIGITS_PATTERN.test(number)) return null;
  return { version: 1, generatorFingerprint: fingerprint, number };
}

/**
 * Vergleicht einen geparsten QR mit der lokalen Sicht auf das Gegenüber.
 * Reihenfolge: Format → Nummer → Fingerprint (die Nummer ist der Kern).
 */
export function compareSafetyQr(
  payload: SafetyQrPayload | null,
  local: SafetyQrLocal,
): SafetyQrVerdict {
  if (payload === null) return 'invalid';
  const localNumber = local.number === null ? '' : normalizeSafetyNumber(local.number);
  if (!DIGITS_PATTERN.test(localNumber)) return 'invalid';
  if (localNumber !== payload.number) return 'number-mismatch';
  if (
    local.peerFingerprint !== null &&
    local.peerFingerprint.trim().toLowerCase() !== payload.generatorFingerprint
  ) {
    return 'fingerprint-mismatch';
  }
  return 'match';
}

/**
 * Vergleicht beliebigen Eingabetext: vollständiger QR-Code **oder** nur die
 * 60-stellige Nummer (Fallback ohne Kamera). Bei reiner Zahl entfällt die
 * Fingerprint-Prüfung — die Nummer allein ist der Vergleichswert.
 */
export function compareSafetyText(raw: string, local: SafetyQrLocal): SafetyQrVerdict {
  const parsed = parseSafetyQr(raw);
  if (parsed !== null) return compareSafetyQr(parsed, local);

  const digits = normalizeSafetyNumber(raw);
  if (!DIGITS_PATTERN.test(digits)) return 'invalid';
  const localNumber = local.number === null ? '' : normalizeSafetyNumber(local.number);
  if (!DIGITS_PATTERN.test(localNumber)) return 'invalid';
  return localNumber === digits ? 'match' : 'number-mismatch';
}
