import { concatBytes, utf8Encode } from './base64url';
import { assertLength, bytesEqual } from './base64url';
import { sha512Hash } from './primitives';
import { fail } from './errors';
import type { Bytes } from './types';

/**
 * Safety Numbers im Signal-Stil: 60 Ziffern in 12 Gruppen à 5.
 *
 *   digest = SHA-512("NexusSafetyNumber-v1" || min(IK_A, IK_B) || max(IK_A, IK_B))
 *   Ziffern = digest[0..30] jeweils % 10
 *
 * Eigenschaften: deterministisch, symmetrisch (A/B-Reihenfolge egal) und
 * bindet beide Ed25519-Identity-Keys. Die Sortierung verhindert, dass
 * unterschiedliche Reihenfolgen unterschiedliche Nummern ergeben.
 */
const SAFETY_PREFIX = utf8Encode('NexusSafetyNumber-v1');

export function computeSafetyNumber(
  identitySigningPublicKeyA: Bytes,
  identitySigningPublicKeyB: Bytes,
): string {
  assertLength(identitySigningPublicKeyA, 32, 'Identity-Key A');
  assertLength(identitySigningPublicKeyB, 32, 'Identity-Key B');

  const [first, second] =
    compareBytes(identitySigningPublicKeyA, identitySigningPublicKeyB) <= 0
      ? [identitySigningPublicKeyA, identitySigningPublicKeyB]
      : [identitySigningPublicKeyB, identitySigningPublicKeyA];

  const digest = sha512Hash(concatBytes(SAFETY_PREFIX, first, second));
  const digits = Array.from(digest.slice(0, 60), (byte) => String(byte % 10));

  const groups: string[] = [];
  for (let i = 0; i < 12; i += 1) {
    groups.push(digits.slice(i * 5, i * 5 + 5).join(''));
  }
  return groups.join(' ');
}

/** Kompakter QR-Inhalt: beide Keys + Nummer (die App prüft beides). */
export function safetyNumberPayload(
  identitySigningPublicKeyA: Bytes,
  identitySigningPublicKeyB: Bytes,
): string {
  const [first, second] =
    compareBytes(identitySigningPublicKeyA, identitySigningPublicKeyB) <= 0
      ? [identitySigningPublicKeyA, identitySigningPublicKeyB]
      : [identitySigningPublicKeyB, identitySigningPublicKeyA];
  const number = computeSafetyNumber(first, second).replace(/ /g, '');
  return `nexus-safety:1:${toHex(first)}:${toHex(second)}:${number}`;
}

export function isSameSafetyNumber(
  left: string,
  right: string,
): boolean {
  return left.replace(/\s+/g, '') === right.replace(/\s+/g, '');
}

function compareBytes(a: Bytes, b: Bytes): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    if (a[i]! !== b[i]!) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

function toHex(bytes: Bytes): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Selbsttest-freundlich: Nummer ist deterministisch. */
export function assertMatchingSafetyNumber(
  a: Bytes,
  b: Bytes,
  expected: string,
): void {
  const actual = computeSafetyNumber(a, b);
  if (!bytesEqual(utf8Encode(actual), utf8Encode(expected))) {
    fail('invalid_message', 'Safety Number stimmt nicht überein.');
  }
}
