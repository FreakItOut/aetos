import { x25519, ed25519 } from '@noble/curves/ed25519.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { argon2id, argon2idAsync } from '@noble/hashes/argon2.js';
import { concatBytes, utf8Encode } from './base64url';
import { CryptoError, fail } from './errors';
import type { Bytes } from './types';

/**
 * Dünne, zentral geprüfte Hülle um die @noble-Primitive.
 * Nichts hier ist selbst erfunden: X25519, Ed25519, XChaCha20-Poly1305,
 * HKDF-SHA256, HMAC-SHA256 und Argon2id stammen aus auditierten Bibliotheken.
 */

export const KEY_LENGTH = 32;
export const SIGNATURE_LENGTH = 64;
export const NONCE_LENGTH = 24;
export const HASH_LENGTH = 32;

export function randomBytes(length: number): Bytes {
  const out = new Uint8Array(length);
  // WebCrypto begrenzt getRandomValues auf 65 536 Byte pro Aufruf.
  const MAX_CHUNK = 65_536;
  for (let offset = 0; offset < length; offset += MAX_CHUNK) {
    globalThis.crypto.getRandomValues(
      out.subarray(offset, Math.min(offset + MAX_CHUNK, length)),
    );
  }
  return out;
}

export function sha256Hash(data: Bytes): Bytes {
  return sha256(data);
}

export function sha512Hash(data: Bytes): Bytes {
  return sha512(data);
}

export function hkdfSha256(
  inputKeyMaterial: Bytes,
  salt: Bytes,
  info: Bytes,
  length = 32,
): Bytes {
  return hkdf(sha256, inputKeyMaterial, salt, info, length);
}

export function hmacSha256(key: Bytes, data: Bytes): Bytes {
  return hmac(sha256, key, data);
}

// ── X25519 ────────────────────────────────────────────────────────────────

export interface X25519KeyPair {
  readonly publicKey: Bytes;
  readonly secretKey: Bytes;
}

export function generateX25519KeyPair(): X25519KeyPair {
  const secretKey = x25519.utils.randomSecretKey();
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
}

export function x25519PublicKeyFromSecret(secretKey: Bytes): Bytes {
  return x25519.getPublicKey(secretKey);
}

export function x25519SharedSecret(secretKey: Bytes, publicKey: Bytes): Bytes {
  try {
    const secret = x25519.getSharedSecret(secretKey, publicKey);
    if (secret.length !== KEY_LENGTH) fail('invalid_key', 'X25519 ergab keinen 32-Byte-Schlüssel.');
    return secret;
  } catch {
    fail('invalid_key', 'X25519-Schlüsselaustausch fehlgeschlagen.');
  }
}

// ── Ed25519 ───────────────────────────────────────────────────────────────

export interface Ed25519KeyPair {
  readonly publicKey: Bytes;
  readonly secretKey: Bytes;
}

export function generateEd25519KeyPair(): Ed25519KeyPair {
  const secretKey = ed25519.utils.randomSecretKey();
  return { secretKey, publicKey: ed25519.getPublicKey(secretKey) };
}

export function ed25519PublicKeyFromSecret(secretKey: Bytes): Bytes {
  return ed25519.getPublicKey(secretKey);
}

export function ed25519Sign(message: Bytes, secretKey: Bytes): Bytes {
  return ed25519.sign(message, secretKey);
}

export function ed25519Verify(message: Bytes, signature: Bytes, publicKey: Bytes): boolean {
  try {
    return ed25519.verify(signature, message, publicKey);
  } catch {
    return false;
  }
}

/** Kurzer Fingerprint (8 Bytes SHA-256, hex) für UI und Debugging. */
export function fingerprint(publicKey: Bytes): string {
  const digest = sha256Hash(concatBytes(utf8Encode('NexusFingerprint-v1'), publicKey));
  return Array.from(digest.slice(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// ── XChaCha20-Poly1305 ────────────────────────────────────────────────────

export function aeadEncrypt(
  key: Bytes,
  nonce: Bytes,
  plaintext: Bytes,
  associatedData: Bytes,
): Bytes {
  if (key.length !== KEY_LENGTH) fail('invalid_key', 'AEAD-Schlüssel muss 32 Byte haben.');
  if (nonce.length !== NONCE_LENGTH) fail('invalid_message', 'AEAD-Nonce muss 24 Byte haben.');
  return xchacha20poly1305(key, nonce, associatedData).encrypt(plaintext);
}

export function aeadDecrypt(
  key: Bytes,
  nonce: Bytes,
  ciphertext: Bytes,
  associatedData: Bytes,
): Bytes {
  if (key.length !== KEY_LENGTH) fail('invalid_key', 'AEAD-Schlüssel muss 32 Byte haben.');
  if (nonce.length !== NONCE_LENGTH) fail('invalid_message', 'AEAD-Nonce muss 24 Byte haben.');
  try {
    return xchacha20poly1305(key, nonce, associatedData).decrypt(ciphertext);
  } catch {
    return fail('authentication_failed', 'Entschlüsselung fehlgeschlagen (Manipulation?).');
  }
}

// ── Argon2id (Master-Key-Ableitung) ───────────────────────────────────────

export interface Argon2idParams {
  /** Zeitkosten (Iterationen) */
  t: number;
  /** Speicher in KiB */
  m: number;
  /** Parallelität */
  p: number;
}

export const DEFAULT_ARGON2ID: Argon2idParams = { t: 3, m: 65_536, p: 1 };

export function argon2idDerive(
  password: Bytes,
  salt: Bytes,
  params: Argon2idParams = DEFAULT_ARGON2ID,
  length = 32,
): Bytes {
  return argon2id(password, salt, {
    t: params.t,
    m: params.m,
    p: params.p,
    dkLen: length,
  });
}

/** Nicht blockierende Variante (Browser-UI bleibt während der Ableitung responsiv). */
export async function argon2idDeriveAsync(
  password: Bytes,
  salt: Bytes,
  params: Argon2idParams = DEFAULT_ARGON2ID,
  length = 32,
): Promise<Bytes> {
  return argon2idAsync(password, salt, {
    t: params.t,
    m: params.m,
    p: params.p,
    dkLen: length,
  });
}

/** Explizite Fehlerübersetzung für Aufrufer, die nur CryptoError fangen wollen. */
export function asCryptoError(error: unknown, fallbackCode: CryptoError['code'] = 'invalid_message'): CryptoError {
  if (error instanceof CryptoError) return error;
  return new CryptoError(fallbackCode, 'Kryptografischer Vorgang fehlgeschlagen.');
}
