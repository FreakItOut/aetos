import { describe, expect, it } from 'vitest';
import {
  KEY_TRANSFER_TTL_SECONDS,
  createKeyTransferRequestSchema,
  createKeyTransferResponseSchema,
  keyTransferPayloadSchema,
  revokeOtherSessionsResponseSchema,
} from '../src/index';

/**
 * Node 22 stellt die Web-Crypto-API global bereit. Das Protocol-Test-tsconfig
 * hat bewusst keine Node-/DOM-Typen, daher hier die minimale lokale Signatur.
 */
declare const crypto: { randomUUID(): string };

describe('Key-Transfer-Protokoll', () => {
  it('übernimmt den Payload unverändert (kein Trim)', () => {
    const payload = '  verschlüsselter-blob\n\t ';
    const parsed = createKeyTransferRequestSchema.parse({ payload });
    expect(parsed.payload).toBe(payload);
  });

  it('lehnt leere und zu große Payloads ab', () => {
    expect(createKeyTransferRequestSchema.safeParse({ payload: '' }).success).toBe(false);
    expect(
      createKeyTransferRequestSchema.safeParse({ payload: 'a'.repeat(2 * 1024 * 1024) }).success,
    ).toBe(true);
    expect(
      createKeyTransferRequestSchema.safeParse({ payload: 'a'.repeat(2 * 1024 * 1024 + 1) })
        .success,
    ).toBe(false);
  });

  it('validiert Antwort-DTOs', () => {
    const id = crypto.randomUUID();
    expect(
      createKeyTransferResponseSchema.safeParse({
        id,
        expiresAt: new Date(Date.now() + KEY_TRANSFER_TTL_SECONDS * 1000).toISOString(),
      }).success,
    ).toBe(true);
    expect(
      keyTransferPayloadSchema.safeParse({
        payload: 'blob',
        expiresAt: new Date().toISOString(),
      }).success,
    ).toBe(true);
    expect(
      keyTransferPayloadSchema.safeParse({ payload: 'blob', expiresAt: 'kein-datum' }).success,
    ).toBe(false);
  });
});

describe('revokeOtherSessionsResponseSchema', () => {
  it('akzeptiert nicht-negative Zahlen und lehnt negative ab', () => {
    expect(revokeOtherSessionsResponseSchema.safeParse({ revoked: 0 }).success).toBe(true);
    expect(revokeOtherSessionsResponseSchema.safeParse({ revoked: 3 }).success).toBe(true);
    expect(revokeOtherSessionsResponseSchema.safeParse({ revoked: -1 }).success).toBe(false);
  });
});
