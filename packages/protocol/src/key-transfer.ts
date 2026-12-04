import { z } from 'zod';
import { isoTimestampSchema, uuidSchema } from './common';

/**
 * Kurzlebiger Key-Transfer zwischen zwei Geräten desselben Nutzers.
 *
 * Der Server transportiert ausschließlich einen **clientseitig bereits
 * verschlüsselten** Key-Backup-Blob (`apps/web/src/lib/e2ee.ts`,
 * `createKeyBackup`). Das Backup-Passwort bzw. das Transfer-Geheimnis (QR-Code)
 * verlässt das sendende Gerät nie und ist weder Teil dieses Schemas noch des
 * gespeicherten Payloads.
 *
 * Der Blob ist base64url/JSON (ASCII), daher entspricht die Zeichenlänge der
 * Byte-Länge. 2 MiB reichen für große Schlüsselbunde inkl. Prekeys.
 */
export const KEY_TRANSFER_MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;

/** Ablaufzeit eines Transfers. */
export const KEY_TRANSFER_TTL_SECONDS = 10 * 60;

/** Höchstzahl gleichzeitig offener Transfers pro Nutzer. */
export const KEY_TRANSFER_MAX_OPEN = 3;

export const createKeyTransferRequestSchema = z.object({
  /** Opaker, bereits E2EE-verschlüsselter Backup-Blob; wird nie geloggt. */
  payload: z.string().min(1).max(KEY_TRANSFER_MAX_PAYLOAD_BYTES),
});
export type CreateKeyTransferRequest = z.infer<typeof createKeyTransferRequestSchema>;

export const createKeyTransferResponseSchema = z.object({
  id: uuidSchema,
  expiresAt: isoTimestampSchema,
});
export type CreateKeyTransferResponse = z.infer<typeof createKeyTransferResponseSchema>;

export const keyTransferPayloadSchema = z.object({
  payload: z.string(),
  expiresAt: isoTimestampSchema,
});
export type KeyTransferPayload = z.infer<typeof keyTransferPayloadSchema>;
