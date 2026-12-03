import { assertLength, utf8Encode } from '../base64url';
import { CryptoError, fail } from '../errors';
import type { KeyValueStore } from './types';

/**
 * At-Rest-Verschlüsselung des Key-Stores (AES-256-GCM, WebCrypto).
 *
 *   blob = version(1) || iv(12) || ciphertext||tag
 *   AAD  = "NexusStore-v1|" || key
 *
 * Die AAD bindet jeden Wert an seinen Schlüsselnamen: Ein Blob kann nicht
 * unbemerkt von `session/a` nach `session/b` kopiert werden.
 */
const STORE_VERSION = 1;
const IV_LENGTH = 12;

export class EncryptedStore implements KeyValueStore {
  static async create(inner: KeyValueStore, masterKey: Uint8Array): Promise<EncryptedStore> {
    assertLength(masterKey, 32, 'Master-Key');
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'raw',
      toArrayBuffer(masterKey),
      { name: 'AES-GCM' },
      false,
      ['encrypt', 'decrypt'],
    );
    return new EncryptedStore(inner, cryptoKey);
  }

  readonly #inner: KeyValueStore;
  readonly #cryptoKey: CryptoKey;

  private constructor(inner: KeyValueStore, cryptoKey: CryptoKey) {
    this.#inner = inner;
    this.#cryptoKey = cryptoKey;
  }

  async get(key: string): Promise<Uint8Array | null> {
    const blob = await this.#inner.get(key);
    if (!blob) return null;
    if (blob.length < 1 + IV_LENGTH + 16) {
      fail('state_error', 'Verschlüsselter Eintrag ist beschädigt.');
    }
    if (blob[0] !== STORE_VERSION) {
      fail('unsupported_version', 'Unbekannte Store-Version.');
    }
    const iv = blob.slice(1, 1 + IV_LENGTH);
    const ciphertext = blob.slice(1 + IV_LENGTH);
    try {
      const plaintext = await globalThis.crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(iv),
          additionalData: toArrayBuffer(aad(key)),
        },
        this.#cryptoKey,
        toArrayBuffer(ciphertext),
      );
      return new Uint8Array(plaintext);
    } catch {
      throw new CryptoError(
        'authentication_failed',
        'Key-Store-Eintrag konnte nicht entschlüsselt werden (falscher Master-Key?).',
      );
    }
  }

  async set(key: string, value: Uint8Array): Promise<void> {
    const iv = new Uint8Array(IV_LENGTH);
    globalThis.crypto.getRandomValues(iv);
    const ciphertext = await globalThis.crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aad(key)),
      },
      this.#cryptoKey,
      toArrayBuffer(value),
    );
    const blob = new Uint8Array(1 + IV_LENGTH + ciphertext.byteLength);
    blob[0] = STORE_VERSION;
    blob.set(iv, 1);
    blob.set(new Uint8Array(ciphertext), 1 + IV_LENGTH);
    await this.#inner.set(key, blob);
  }

  async delete(key: string): Promise<void> {
    await this.#inner.delete(key);
  }

  async keys(prefix?: string): Promise<string[]> {
    return this.#inner.keys(prefix);
  }

  async clear(): Promise<void> {
    await this.#inner.clear();
  }
}

function aad(key: string): Uint8Array {
  return utf8Encode(`NexusStore-v1|${key}`);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}
