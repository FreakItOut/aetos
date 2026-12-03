import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Eigenständige, RFC-konforme TOTP-Implementierung (RFC 6238 / RFC 4226).
 * Bewusst ohne Drittbibliothek: wenige, komplett getestete Zeilen — geprüft
 * gegen die offiziellen Testvektoren aus RFC 6238.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(data: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(input: string): Buffer {
  const normalized = input.toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of normalized) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) {
      throw new Error(`Ungültiges Base32-Zeichen: ${char}`);
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(byteLength = 20): string {
  return base32Encode(randomBytes(byteLength));
}

export interface TotpOptions {
  digits?: number;
  step?: number;
  /** Epoch-Millisekunden (Default: jetzt). */
  time?: number;
}

function hotp(secret: Buffer, counter: bigint, digits: number): string {
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(counter);
  const digest = createHmac('sha1', secret).update(counterBuffer).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  const code = binary % 10 ** digits;
  return code.toString().padStart(digits, '0');
}

export function totpCode(secretBase32: string, options: TotpOptions = {}): string {
  const digits = options.digits ?? 6;
  const step = options.step ?? 30;
  const timeMs = options.time ?? Date.now();
  const counter = BigInt(Math.floor(timeMs / 1000 / step));
  return hotp(base32Decode(secretBase32), counter, digits);
}

/**
 * Prüft einen TOTP-Code mit Zeitfenster (Default ±1 Schritt = ±30 s Toleranz).
 * `window` = 0 erlaubt nur den aktuellen Schritt (für Tests deterministisch).
 */
export function verifyTotp(
  secretBase32: string,
  code: string,
  options: TotpOptions & { window?: number } = {},
): boolean {
  const digits = options.digits ?? 6;
  const step = options.step ?? 30;
  const window = options.window ?? 1;
  const timeMs = options.time ?? Date.now();
  const trimmed = code.replace(/\s+/g, '');
  if (!/^\d+$/.test(trimmed) || trimmed.length !== digits) return false;
  const secret = base32Decode(secretBase32);
  const baseCounter = BigInt(Math.floor(timeMs / 1000 / step));
  for (let offset = -window; offset <= window; offset += 1) {
    const counter = baseCounter + BigInt(offset);
    if (counter < 0n) continue;
    const candidate = Buffer.from(hotp(secret, counter, digits), 'utf8');
    const expected = Buffer.from(trimmed, 'utf8');
    if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) {
      return true;
    }
  }
  return false;
}

export function otpauthUrl(opts: {
  secret: string;
  account: string;
  issuer: string;
  digits?: number;
  step?: number;
}): string {
  const params = new URLSearchParams({
    secret: opts.secret,
    issuer: opts.issuer,
    algorithm: 'SHA1',
    digits: String(opts.digits ?? 6),
    period: String(opts.step ?? 30),
  });
  const label = encodeURIComponent(`${opts.issuer}:${opts.account}`);
  return `otpauth://totp/${label}?${params.toString()}`;
}
