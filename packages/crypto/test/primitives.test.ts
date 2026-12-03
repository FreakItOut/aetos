import { describe, expect, it } from 'vitest';
import {
  aeadDecrypt,
  aeadEncrypt,
  argon2idDerive,
  bytesEqual,
  generateEd25519KeyPair,
  generateX25519KeyPair,
  hkdfSha256,
  hmacSha256,
  randomBytes,
  sha256Hash,
  sha512Hash,
  utf8Encode,
  x25519SharedSecret,
  ed25519Sign,
  ed25519Verify,
} from '../src';
import { expectCryptoError } from './helpers';

const MSG = utf8Encode('Hallo Nexus');

describe('Hash-Funktionen', () => {
  it('SHA-256/SHA-512 liefern stabile, korrekte Längen', () => {
    expect(sha256Hash(new Uint8Array()).length).toBe(32);
    expect(sha512Hash(new Uint8Array()).length).toBe(64);
    expect(Array.from(sha256Hash(utf8Encode('abc')).slice(0, 4))).toEqual([
      0xba, 0x78, 0x16, 0xbf,
    ]);
  });

  it('HKDF ist deterministisch und domänengetrennt', () => {
    const ikm = randomBytes(32);
    const salt = randomBytes(32);
    const a = hkdfSha256(ikm, salt, utf8Encode('A'), 32);
    const b = hkdfSha256(ikm, salt, utf8Encode('A'), 32);
    const c = hkdfSha256(ikm, salt, utf8Encode('B'), 32);
    expect(bytesEqual(a, b)).toBe(true);
    expect(bytesEqual(a, c)).toBe(false);
  });

  it('HMAC-SHA256 unterscheidet Schlüssel und Daten', () => {
    const key = randomBytes(32);
    const a = hmacSha256(key, utf8Encode('x'));
    expect(a.length).toBe(32);
    expect(bytesEqual(a, hmacSha256(key, utf8Encode('y')))).toBe(false);
    expect(bytesEqual(a, hmacSha256(randomBytes(32), utf8Encode('x')))).toBe(false);
  });
});

describe('Ed25519', () => {
  it('signiert und verifiziert', () => {
    const { publicKey, secretKey } = generateEd25519KeyPair();
    const signature = ed25519Sign(MSG, secretKey);
    expect(signature.length).toBe(64);
    expect(ed25519Verify(MSG, signature, publicKey)).toBe(true);
    expect(ed25519Verify(utf8Encode('manipuliert'), signature, publicKey)).toBe(false);
  });

  it('lehnt manipulierte Signaturen und falsche Keys ab', () => {
    const { publicKey, secretKey } = generateEd25519KeyPair();
    const signature = ed25519Sign(MSG, secretKey);
    signature[0] = signature[0]! ^ 0xff;
    expect(ed25519Verify(MSG, signature, publicKey)).toBe(false);

    const other = generateEd25519KeyPair();
    expect(ed25519Verify(MSG, ed25519Sign(MSG, secretKey), other.publicKey)).toBe(false);
  });
});

describe('X25519', () => {
  it('beide Seiten berechnen dasselbe Shared Secret', () => {
    const alice = generateX25519KeyPair();
    const bob = generateX25519KeyPair();
    const a = x25519SharedSecret(alice.secretKey, bob.publicKey);
    const b = x25519SharedSecret(bob.secretKey, alice.publicKey);
    expect(bytesEqual(a, b)).toBe(true);
    expect(a.length).toBe(32);
  });

  it('weist Low-Order-Public-Keys zurück', () => {
    const alice = generateX25519KeyPair();
    expectCryptoError(() => x25519SharedSecret(alice.secretKey, new Uint8Array(32)), 'invalid_key');
  });

  it('weist falsche Schlüssellängen zurück', () => {
    const alice = generateX25519KeyPair();
    expectCryptoError(() => x25519SharedSecret(alice.secretKey, new Uint8Array(31)), 'invalid_key');
  });
});

describe('AEAD (XChaCha20-Poly1305)', () => {
  const key = randomBytes(32);
  const nonce = randomBytes(24);
  const aad = utf8Encode('kontext');

  it('ver- und entschlüsselt verlustfrei', () => {
    const ciphertext = aeadEncrypt(key, nonce, MSG, aad);
    expect(ciphertext.length).toBe(MSG.length + 16);
    expect(aeadDecrypt(key, nonce, ciphertext, aad)).toEqual(MSG);
  });

  it('erkennt manipulierte Ciphertexte und falsche AAD', () => {
    const ciphertext = aeadEncrypt(key, nonce, MSG, aad);
    const tampered = new Uint8Array(ciphertext);
    tampered[0] = tampered[0]! ^ 0x01;
    expectCryptoError(() => aeadDecrypt(key, nonce, tampered, aad), 'authentication_failed');
    expectCryptoError(
      () => aeadDecrypt(key, nonce, ciphertext, utf8Encode('anderer-kontext')),
      'authentication_failed',
    );
  });

  it('akzeptiert nur 32-Byte-Keys und 24-Byte-Nonces', () => {
    expectCryptoError(() => aeadEncrypt(randomBytes(16), nonce, MSG, aad), 'invalid_key');
    expectCryptoError(() => aeadEncrypt(key, randomBytes(12), MSG, aad), 'invalid_message');
  });
});

describe('Argon2id', () => {
  it('ist deterministisch (gleiche Parameter/Salt)', () => {
    const params = { t: 1, m: 1024, p: 1 };
    const salt = randomBytes(16);
    const a = argon2idDerive(utf8Encode('passphrase-123'), salt, params, 32);
    const b = argon2idDerive(utf8Encode('passphrase-123'), salt, params, 32);
    expect(bytesEqual(a, b)).toBe(true);
    expect(a.length).toBe(32);
  });

  it('liefert bei anderem Salt/Passwort andere Keys', () => {
    const params = { t: 1, m: 1024, p: 1 };
    const salt = randomBytes(16);
    const a = argon2idDerive(utf8Encode('passphrase-123'), salt, params);
    const b = argon2idDerive(utf8Encode('passphrase-124'), salt, params);
    const c = argon2idDerive(utf8Encode('passphrase-123'), randomBytes(16), params);
    expect(bytesEqual(a, b)).toBe(false);
    expect(bytesEqual(a, c)).toBe(false);
  });
});
