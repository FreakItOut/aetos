import { describe, expect, it } from 'vitest';
import {
  decodeFileKey,
  decryptFileBytes,
  encodeFileKey,
  encryptFileBytes,
  FILE_CHUNK_SIZE,
  FileCipher,
  generateFileKey,
  randomBytes,
  utf8Encode,
} from '../src';
import { expectRejectsWithCode } from './helpers';

describe('Dateiverschlüsselung (AES-256-GCM, chunked)', () => {
  it('ver- und entschlüsselt eine Datei mit mehreren Chunks', async () => {
    const plaintext = randomBytes(5_000);
    const { chunks, fileKey, chunkCount } = await encryptFileBytes(plaintext, {
      attachmentId: 'attachment-1',
      chunkSize: 1_024,
    });
    expect(chunkCount).toBe(5);
    expect(chunks).toHaveLength(5);
    // Alle Chunks außer dem letzten tragen einen 16-Byte-GCM-Tag und volle Länge.
    for (const chunk of chunks.slice(0, -1)) expect(chunk.length).toBe(1_024 + 16);
    expect(chunks.at(-1)!.length).toBe((5_000 - 4 * 1_024) + 16);

    const decrypted = await decryptFileBytes(chunks, fileKey, 'attachment-1');
    expect(Array.from(decrypted)).toEqual(Array.from(plaintext));
  });

  it('verarbeitet eine leere Datei (ein leerer Chunk)', async () => {
    const { chunks, fileKey } = await encryptFileBytes(new Uint8Array(), {
      attachmentId: 'empty',
    });
    expect(chunks).toHaveLength(1);
    const decrypted = await decryptFileBytes(chunks, fileKey, 'empty');
    expect(decrypted.length).toBe(0);
  });

  it('unterstützt die Standard-Chunkgröße (4 MiB)', async () => {
    expect(FILE_CHUNK_SIZE).toBe(4 * 1024 * 1024);
    const plaintext = randomBytes(FILE_CHUNK_SIZE + 123);
    const { chunks, fileKey } = await encryptFileBytes(plaintext, {
      attachmentId: 'big',
    });
    expect(chunks).toHaveLength(2);
    const decrypted = await decryptFileBytes(chunks, fileKey, 'big');
    expect(decrypted.length).toBe(plaintext.length);
  });

  it('erkennt vertauschte Chunks (AAD bindet die Reihenfolge)', async () => {
    const { chunks, fileKey } = await encryptFileBytes(randomBytes(2_048), {
      attachmentId: 'order',
      chunkSize: 1_024,
    });
    const swapped = [chunks[1]!, chunks[0]!];
    await expectRejectsWithCode(
      decryptFileBytes(swapped, fileKey, 'order'),
      'authentication_failed',
    );
  });

  it('erkennt einen fremden Datei-Kontext (attachmentId)', async () => {
    const { chunks, fileKey } = await encryptFileBytes(utf8Encode('streng geheim'), {
      attachmentId: 'datei-a',
    });
    await expectRejectsWithCode(
      decryptFileBytes(chunks, fileKey, 'datei-b'),
      'authentication_failed',
    );
  });

  it('erkennt einen falschen File-Key', async () => {
    const { chunks } = await encryptFileBytes(utf8Encode('hallo'), {
      attachmentId: 'x',
    });
    const wrongKey = generateFileKey();
    await expectRejectsWithCode(
      decryptFileBytes(chunks, wrongKey, 'x'),
      'authentication_failed',
    );
  });

  it('erkennt manipulierte Chunks', async () => {
    const { chunks, fileKey } = await encryptFileBytes(utf8Encode('unversehrt'), {
      attachmentId: 'tamper',
    });
    const tampered = [new Uint8Array(chunks[0]!)];
    tampered[0]![3] = tampered[0]![3]! ^ 0xff;
    await expectRejectsWithCode(
      decryptFileBytes(tampered, fileKey, 'tamper'),
      'authentication_failed',
    );
  });

  it('kodiert den File-Key kompakt und verlustfrei', () => {
    const fileKey = generateFileKey();
    const encoded = encodeFileKey(fileKey);
    const decoded = decodeFileKey(encoded);
    expect(Array.from(decoded.key)).toEqual(Array.from(fileKey.key));
    expect(Array.from(decoded.noncePrefix)).toEqual(Array.from(fileKey.noncePrefix));
    expect(() => decodeFileKey('kaputt')).toThrow();
  });

  it('weist ungültige Chunk-Indizes zurück', async () => {
    const fileKey = generateFileKey();
    const cipher = await FileCipher.create(fileKey.key);
    await expectRejectsWithCode(
      cipher.encryptChunk(fileKey, 'x', 2, 2, utf8Encode('zu weit')),
      'invalid_message',
    );
    await expectRejectsWithCode(
      cipher.encryptChunk(fileKey, 'x', -1, 2, utf8Encode('negativ')),
      'invalid_message',
    );
  });
});
