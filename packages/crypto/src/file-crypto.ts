import { assertLength } from './base64url';
import { CryptoError, fail } from './errors';
import { randomBytes } from './primitives';
import type { Bytes } from './types';

/**
 * Dateiverschlüsselung: AES-256-GCM, 4-MiB-Chunks (WebCrypto, hardware-
 * beschleunigt). Der File-Key wird ausschließlich im E2EE-Nachrichtenkanal
 * übertragen — der Server sieht nur Ciphertext-Chunks.
 *
 *   nonce (12 B) = randomPrefix(4 B) || chunkIndex(8 B, big-endian)
 *   AAD          = "NexusFile-v1|" || attachmentId || "|" || index || "|" || totalChunks
 *
 * Die AAD bindet Reihenfolge, Vollständigkeit und Datei-Kontext: Ein
 * vertauschter oder fremder Chunk schlägt bei der Authentifizierung fehl.
 */

export const FILE_VERSION = 1;
export const FILE_CHUNK_SIZE = 4 * 1024 * 1024;
export const FILE_KEY_LENGTH = 32;
export const NONCE_PREFIX_LENGTH = 4;

export interface FileKey {
  readonly key: Bytes; // 32 B
  readonly noncePrefix: Bytes; // 4 B
  readonly version: number;
}

export function generateFileKey(): FileKey {
  return {
    key: randomBytes(FILE_KEY_LENGTH),
    noncePrefix: randomBytes(NONCE_PREFIX_LENGTH),
    version: FILE_VERSION,
  };
}

export function encodeFileKey(fileKey: FileKey): string {
  return `nexus-file-key:${fileKey.version}:${toBase64(fileKey.key)}:${toBase64(fileKey.noncePrefix)}`;
}

export function decodeFileKey(encoded: string): FileKey {
  const parts = encoded.split(':');
  if (parts.length !== 4 || parts[0] !== 'nexus-file-key') {
    fail('invalid_message', 'Ungültiger Dateischlüssel.');
  }
  const version = Number.parseInt(parts[1]!, 10);
  if (version !== FILE_VERSION) {
    fail('unsupported_version', 'Unbekannte Dateischlüssel-Version.');
  }
  const key = fromBase64(parts[2]!);
  const noncePrefix = fromBase64(parts[3]!);
  assertLength(key, FILE_KEY_LENGTH, 'File-Key');
  assertLength(noncePrefix, NONCE_PREFIX_LENGTH, 'Nonce-Prefix');
  return { key, noncePrefix, version };
}

/**
 * Zustandsbehafteter Chiffreur: importiert den AES-Key einmal und kann
 * dann viele Chunks ver- und entschlüsseln (wichtig für große Dateien).
 */
export class FileCipher {
  static async create(key: Bytes): Promise<FileCipher> {
    assertLength(key, FILE_KEY_LENGTH, 'File-Key');
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'raw',
      toArrayBuffer(key),
      { name: 'AES-GCM' },
      false,
      ['encrypt', 'decrypt'],
    );
    return new FileCipher(cryptoKey);
  }

  readonly #cryptoKey: CryptoKey;

  private constructor(cryptoKey: CryptoKey) {
    this.#cryptoKey = cryptoKey;
  }

  async encryptChunk(
    fileKey: FileKey,
    attachmentId: string,
    chunkIndex: number,
    totalChunks: number,
    plaintext: Uint8Array,
  ): Promise<Uint8Array> {
    validateChunkArgs(fileKey, chunkIndex, totalChunks);
    const nonce = buildNonce(fileKey.noncePrefix, chunkIndex);
    const additionalData = buildAdditionalData(attachmentId, chunkIndex, totalChunks);
    const ciphertext = await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(additionalData) },
      this.#cryptoKey,
      toArrayBuffer(plaintext),
    );
    return new Uint8Array(ciphertext);
  }

  async decryptChunk(
    fileKey: FileKey,
    attachmentId: string,
    chunkIndex: number,
    totalChunks: number,
    ciphertext: Uint8Array,
  ): Promise<Uint8Array> {
    validateChunkArgs(fileKey, chunkIndex, totalChunks);
    const nonce = buildNonce(fileKey.noncePrefix, chunkIndex);
    const additionalData = buildAdditionalData(attachmentId, chunkIndex, totalChunks);
    try {
      const plaintext = await globalThis.crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(nonce),
          additionalData: toArrayBuffer(additionalData),
        },
        this.#cryptoKey,
        toArrayBuffer(ciphertext),
      );
      return new Uint8Array(plaintext);
    } catch {
      throw new CryptoError(
        'authentication_failed',
        'Datei-Chunk konnte nicht entschlüsselt werden (falscher Schlüssel oder Manipulation).',
      );
    }
  }
}

/** Bequemer High-Level-Weg für kleine Dateien/Tests (chunked, sequenziell). */
export async function encryptFileBytes(
  plaintext: Uint8Array,
  options: { attachmentId: string; chunkSize?: number; fileKey?: FileKey },
): Promise<{ chunks: Uint8Array[]; fileKey: FileKey; chunkCount: number }> {
  const chunkSize = options.chunkSize ?? FILE_CHUNK_SIZE;
  const fileKey = options.fileKey ?? generateFileKey();
  const cipher = await FileCipher.create(fileKey.key);
  const chunkCount = Math.max(1, Math.ceil(plaintext.length / chunkSize));
  const chunks: Uint8Array[] = [];
  for (let index = 0; index < chunkCount; index += 1) {
    const start = index * chunkSize;
    const chunk = plaintext.subarray(start, Math.min(start + chunkSize, plaintext.length));
    chunks.push(
      await cipher.encryptChunk(fileKey, options.attachmentId, index, chunkCount, chunk),
    );
  }
  return { chunks, fileKey, chunkCount };
}

export async function decryptFileBytes(
  chunks: Uint8Array[],
  fileKey: FileKey,
  attachmentId: string,
): Promise<Uint8Array> {
  const cipher = await FileCipher.create(fileKey.key);
  const parts: Uint8Array[] = [];
  for (let index = 0; index < chunks.length; index += 1) {
    parts.push(
      await cipher.decryptChunk(fileKey, attachmentId, index, chunks.length, chunks[index]!),
    );
  }
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function validateChunkArgs(fileKey: FileKey, chunkIndex: number, totalChunks: number): void {
  assertLength(fileKey.key, FILE_KEY_LENGTH, 'File-Key');
  assertLength(fileKey.noncePrefix, NONCE_PREFIX_LENGTH, 'Nonce-Prefix');
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
    fail('invalid_message', 'Ungültiger Chunk-Index.');
  }
  if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 1_000_000) {
    fail('invalid_message', 'Ungültige Chunk-Anzahl.');
  }
}

function buildNonce(noncePrefix: Bytes, chunkIndex: number): Uint8Array {
  const nonce = new Uint8Array(12);
  nonce.set(noncePrefix, 0);
  const view = new DataView(nonce.buffer);
  view.setBigUint64(4, BigInt(chunkIndex), false);
  return nonce;
}

function buildAdditionalData(
  attachmentId: string,
  chunkIndex: number,
  totalChunks: number,
): Uint8Array {
  if (attachmentId.length === 0 || attachmentId.length > 128) {
    fail('invalid_message', 'Ungültige Attachment-ID.');
  }
  return new TextEncoder().encode(
    `NexusFile-v1|${attachmentId}|${chunkIndex}|${totalChunks}`,
  );
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}
