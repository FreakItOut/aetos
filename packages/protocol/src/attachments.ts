import { z } from 'zod';
import { base64UrlSchema, isoTimestampSchema, uuidSchema } from './common';

/**
 * Verschlüsselte Dateianhänge.
 *
 * Ablauf: `POST /attachments/init` → presigned PUT-URLs (MinIO/S3) →
 * Chunk-Upload (nur Ciphertext) → `POST /attachments/:id/complete` →
 * Attachment-Referenz im E2EE-Nachrichtenpayload (inkl. File-Key).
 *
 * Der Server kennt nur Chunk-Anzahl, Chunk-Größe und den Ciphertext-Hash.
 */

export const attachmentStatusSchema = z.enum(['pending', 'complete']);
export const attachmentSchema = z.object({
  id: uuidSchema,
  status: attachmentStatusSchema,
  chunkSize: z.number().int().min(1),
  chunkCount: z.number().int().min(1),
  totalBytes: z.number().int().min(0),
  ciphertextSha256: base64UrlSchema,
  createdAt: isoTimestampSchema,
  completedAt: isoTimestampSchema.nullable(),
});
export type Attachment = z.infer<typeof attachmentSchema>;

export const initAttachmentRequestSchema = z.object({
  /**
   * Client-generierte UUID: Der Client bindet sie in die Chunk-AAD ein
   * (siehe @nexus/crypto/file-crypto) und braucht sie daher vor dem Upload.
   */
  attachmentId: uuidSchema,
  chunkSize: z.number().int().min(1024).max(8 * 1024 * 1024),
  chunkCount: z.number().int().min(1).max(2_048),
  /** Gesamtgröße des Ciphertexts (Chunks inkl. Tags). */
  totalBytes: z.number().int().min(1),
  /** SHA-256 über den gesamten Ciphertext (unpadded base64url, 32 Byte). */
  ciphertextSha256: base64UrlSchema,
});
export type InitAttachmentRequest = z.infer<typeof initAttachmentRequestSchema>;

export const presignedUploadSchema = z.object({
  index: z.number().int().min(0),
  url: z.string(),
  expiresAt: isoTimestampSchema,
});

export const initAttachmentResponseSchema = z.object({
  attachment: attachmentSchema,
  uploads: z.array(presignedUploadSchema),
});
export type InitAttachmentResponse = z.infer<typeof initAttachmentResponseSchema>;

export const attachmentUrlsResponseSchema = z.object({
  attachment: attachmentSchema,
  downloads: z.array(
    z.object({
      index: z.number().int().min(0),
      url: z.string(),
      expiresAt: isoTimestampSchema,
    }),
  ),
});
export type AttachmentUrlsResponse = z.infer<typeof attachmentUrlsResponseSchema>;
