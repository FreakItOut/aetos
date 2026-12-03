import { z } from 'zod';
import { base64UrlSchema, isoTimestampSchema, uuidSchema } from './common';

/**
 * Nachrichten und Envelopes (Phase 3).
 * Der Server speichert und verteilt **nur Ciphertext**. Jedes Empfänger-Gerät
 * erhält ein eigenes Envelope (Double Ratchet); Gruppen nutzen zusätzlich einen
 * gemeinsamen Gruppen-Ciphertext (Sender Keys) plus geräteweise Distributionen.
 *
 * `clientId` ist eine Zufalls-UUID des Clients und dient ausschließlich der
 * Idempotenz (doppelte Sends erzeugen keine Duplikate) — kein Inhalt.
 */

export const messageKindSchema = z.enum(['text', 'file', 'reaction', 'control', 'system']);
export type MessageKind = z.infer<typeof messageKindSchema>;

export const messageEnvelopeSchema = z.object({
  recipientDeviceId: uuidSchema,
  /** Ratchet-Header (65 Byte base64url) — bei Sender-Key-Nachrichten null. */
  header: base64UrlSchema.nullable(),
  ciphertext: base64UrlSchema,
  /**
   * X3DH-Initial-Message als opaker Blob (`serializeInitialMessage`,
   * base64url(JSON), siehe @nexus/crypto). Nur auf der ersten Nachricht einer
   * neuen Session gesetzt; `null`/abwesend, wenn keine Session aufgebaut wird.
   */
  prekeyMessage: base64UrlSchema.nullable().optional(),
});
export type MessageEnvelope = z.infer<typeof messageEnvelopeSchema>;

export const groupEnvelopeSchema = z.object({
  /** Sender-Key-Epoche, in der verschlüsselt wurde. */
  epoch: z.number().int().min(0),
  /**
   * Vollständige Sender-Key-Nachricht als base64url(JSON) — der Server
   * behandelt sie als undurchsichtigen Blob (Format siehe @nexus/crypto).
   */
  payload: base64UrlSchema,
});
export type GroupEnvelope = z.infer<typeof groupEnvelopeSchema>;

export const sendMessageRequestSchema = z
  .object({
    clientId: uuidSchema,
    kind: messageKindSchema,
    /** Geräteweise Envelopes (1:1, Multi-Device, Sender-Key-Distributionen). */
    envelopes: z.array(messageEnvelopeSchema).max(200).default([]),
    /** Gemeinsamer Ciphertext für Gruppen (Sender Keys). */
    groupEnvelope: groupEnvelopeSchema.nullable().optional(),
    replyToMessageId: uuidSchema.nullable().optional(),
    threadRootId: uuidSchema.nullable().optional(),
    /** Metadaten-Verknüpfung für Autorisierung der Download-URLs. */
    attachmentIds: z.array(uuidSchema).max(20).optional(),
  })
  .refine(
    (value) => value.envelopes.length > 0 || value.groupEnvelope !== undefined,
    'Mindestens ein Envelope (geräteweise oder Gruppe) ist erforderlich.',
  );
export type SendMessageRequest = z.infer<typeof sendMessageRequestSchema>;

export const messageSchema = z.object({
  id: uuidSchema,
  seq: z.number().int().min(1),
  conversationId: uuidSchema,
  senderUserId: uuidSchema,
  senderDeviceId: uuidSchema,
  kind: messageKindSchema,
  replyToMessageId: uuidSchema.nullable(),
  threadRootId: uuidSchema.nullable(),
  createdAt: isoTimestampSchema,
  editedAt: isoTimestampSchema.nullable(),
  attachmentIds: z.array(uuidSchema),
  /**
   * Genau eine Sicht für das anfragende Gerät:
   *  - geräteweise Nachricht: `header` + `ciphertext` (Double Ratchet)
   *  - Gruppen-Nachricht: `groupPayload` (opake Sender-Key-Nachricht)
   */
  envelope: z
    .object({
      header: base64UrlSchema.nullable(),
      ciphertext: base64UrlSchema.nullable(),
      groupPayload: base64UrlSchema.nullable(),
      epoch: z.number().int().min(0).nullable(),
      /**
       * X3DH-Initial-Message als opaker Blob (base64url(JSON)); der Server
       * liefert explizit `null`, wenn keine gesetzt ist.
       */
      prekeyMessage: base64UrlSchema.nullable(),
    })
    .nullable(),
});
export type ChatMessage = z.infer<typeof messageSchema>;

export const messagesResponseSchema = z.object({
  messages: z.array(messageSchema),
  hasMore: z.boolean(),
});
export type MessagesResponse = z.infer<typeof messagesResponseSchema>;

export const markReadRequestSchema = z.object({
  messageSeq: z.number().int().min(0),
});
export type MarkReadRequest = z.infer<typeof markReadRequestSchema>;
