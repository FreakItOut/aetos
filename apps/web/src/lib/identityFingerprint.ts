/**
 * Kurzer Geräte-/Identity-Fingerprint aus einem öffentlichen Signing-Key.
 *
 * Verwendet exakt die SDK-Berechnung (`fingerprint()` aus `@nexus/crypto`),
 * damit die Safety-Number-Bestätigung an denselben Wert gebunden ist, den das
 * Dashboard als „Fingerprint" zeigt — und nicht an ein transportabhängiges
 * base64url-Format.
 */

import { base64UrlToBytes, fingerprint } from '@nexus/crypto';

/**
 * Hex-Fingerprint (16 Zeichen) eines base64url-kodierten Signing-Keys.
 * `null` bei leerem/ungültigem Schlüssel — dann wird nicht bestätigt.
 */
export function deviceFingerprintFromKey(base64UrlKey: string | null): string | null {
  if (base64UrlKey === null || base64UrlKey.trim() === '') return null;
  try {
    const bytes = base64UrlToBytes(base64UrlKey.trim());
    if (bytes.length < 16) return null;
    return fingerprint(bytes);
  } catch {
    return null;
  }
}
