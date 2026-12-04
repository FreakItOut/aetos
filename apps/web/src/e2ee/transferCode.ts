/**
 * Format des Geräte-Umzug-Codes:
 *
 *   nexus-transfer:<transfer-id>:<32-Zeichen-Geheimnis>
 *
 * Das Geheimnis ist die Backup-Passphrase der verschlüsselten Sicherung. Es
 * wird ausschließlich lokal erzeugt und nur im QR-Code / Klartext angezeigt —
 * niemals an den Server gesendet.
 */

export const TRANSFER_CODE_PREFIX = 'nexus-transfer:';
export const TRANSFER_SECRET_LENGTH = 32;
export const TRANSFER_CODE_FORMAT_HINT =
  'Format: nexus-transfer:<id>:<geheimnis> (32 Zeichen).';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SECRET_PATTERN = /^[A-Za-z0-9_-]{32}$/;

export interface TransferCode {
  id: string;
  secret: string;
}

/** 16 Zufallsbytes → 32 Hex-Zeichen (128 Bit), ohne Serverkontakt. */
export function generateTransferSecret(
  fillRandom: (bytes: Uint8Array<ArrayBuffer>) => void = fillWithCrypto,
): string {
  const bytes = new Uint8Array(16);
  fillRandom(bytes);
  let secret = '';
  for (const byte of bytes) secret += byte.toString(16).padStart(2, '0');
  return secret;
}

function fillWithCrypto(bytes: Uint8Array<ArrayBuffer>): void {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi === undefined || typeof cryptoApi.getRandomValues !== 'function') {
    throw new Error('Sicherer Zufall ist in diesem Browser nicht verfügbar.');
  }
  cryptoApi.getRandomValues(bytes);
}

export function buildTransferCode(id: string, secret: string): string {
  return `${TRANSFER_CODE_PREFIX}${id}:${secret}`;
}

/**
 * Parst einen eingefügten/gescannten Code. Umgebende Leerzeichen (z. B. beim
 * Kopieren) sind erlaubt; alles andere muss exakt dem Format entsprechen.
 */
export function parseTransferCode(input: string): TransferCode | null {
  const trimmed = input.trim();
  if (!trimmed.toLowerCase().startsWith(TRANSFER_CODE_PREFIX)) return null;

  const rest = trimmed.slice(TRANSFER_CODE_PREFIX.length);
  const separator = rest.indexOf(':');
  if (separator <= 0) return null;

  const id = rest.slice(0, separator);
  const secret = rest.slice(separator + 1);
  if (!UUID_PATTERN.test(id) || !SECRET_PATTERN.test(secret)) return null;

  return { id, secret };
}
