import { z } from 'zod';
import { isoTimestampSchema, uuidSchema } from './common';
import { handleSchema } from './auth';
import { messageKindSchema } from './messages';

/**
 * Konversationen: Direktnachrichten (1:1, geräteweise Double Ratchet) und
 * Gruppen (Sender Keys, `e2eeMode: 'sender_key'`).
 *
 * `keyEpoch` wird bei jeder Mitgliedschaftsänderung erhöht; Sender erzeugen
 * dann neue Sender Keys und verteilen sie an die aktuelle Gerätemenge.
 */

export const conversationKindSchema = z.enum(['dm', 'group']);
export type ConversationKind = z.infer<typeof conversationKindSchema>;

export const conversationRoleSchema = z.enum(['owner', 'admin', 'member']);
export type ConversationRole = z.infer<typeof conversationRoleSchema>;

export const e2eeModeSchema = z.enum(['ratchet', 'sender_key']);
export type E2eeMode = z.infer<typeof e2eeModeSchema>;

export const createConversationRequestSchema = z.object({
  kind: conversationKindSchema,
  title: z.string().trim().min(1).max(80).optional(),
  /** Handles der Mitglieder (bei DM genau eines, ohne sich selbst). */
  memberHandles: z.array(handleSchema).min(1).max(50),
});
export type CreateConversationRequest = z.infer<typeof createConversationRequestSchema>;

export const conversationMemberSchema = z.object({
  userId: uuidSchema,
  handle: z.string(),
  displayName: z.string(),
  role: conversationRoleSchema,
  joinedAt: isoTimestampSchema,
});
export type ConversationMember = z.infer<typeof conversationMemberSchema>;

export const conversationSummarySchema = z.object({
  id: uuidSchema,
  kind: conversationKindSchema,
  title: z.string().nullable(),
  e2eeMode: e2eeModeSchema,
  keyEpoch: z.number().int().min(0),
  createdAt: isoTimestampSchema,
  members: z.array(conversationMemberSchema),
  lastMessage: z
    .object({
      seq: z.number().int().min(1),
      senderUserId: uuidSchema.nullable(),
      kind: messageKindSchema,
      createdAt: isoTimestampSchema,
    })
    .nullable(),
  lastReadSeq: z.number().int().min(0),
  unreadCount: z.number().int().min(0),
  /**
   * Für den anfragenden Nutzer — nicht für andere Mitglieder sichtbar.
   * Default `false` hält ältere Clients/Server-Antworten kompatibel.
   */
  favorite: z.boolean().default(false),
  /** Für den anfragenden Nutzer — nicht für andere Mitglieder sichtbar. */
  archived: z.boolean().default(false),
});
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;

export const conversationsResponseSchema = z.object({
  conversations: z.array(conversationSummarySchema),
});
export type ConversationsResponse = z.infer<typeof conversationsResponseSchema>;

/** `GET /conversations?includeArchived=true` — Standard blendet Archiv aus. */
export const listConversationsQuerySchema = z.object({
  includeArchived: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((value) => value === true || value === 'true' || value === '1'),
});
export type ListConversationsQuery = z.infer<typeof listConversationsQuerySchema>;

/**
 * Chat-Organisation: angepinnte Nachrichten, Favoriten und Archiv.
 * Alle Daten sind reine Metadaten (IDs) — Nachrichteninhalte bleiben E2EE.
 */
export const conversationPinSchema = z.object({
  messageId: uuidSchema,
  pinnedByUserId: uuidSchema,
  createdAt: isoTimestampSchema,
});
export type ConversationPin = z.infer<typeof conversationPinSchema>;

export const conversationPinsResponseSchema = z.object({
  pins: z.array(conversationPinSchema),
});
export type ConversationPinsResponse = z.infer<typeof conversationPinsResponseSchema>;

export const pinMessageResponseSchema = z.object({ pinned: z.boolean() });
export type PinMessageResponse = z.infer<typeof pinMessageResponseSchema>;

export const favoriteConversationResponseSchema = z.object({ favorite: z.boolean() });
export type FavoriteConversationResponse = z.infer<typeof favoriteConversationResponseSchema>;

export const archiveConversationResponseSchema = z.object({ archived: z.boolean() });
export type ArchiveConversationResponse = z.infer<typeof archiveConversationResponseSchema>;

export const addMemberRequestSchema = z.object({ handle: handleSchema });
export const updateConversationRequestSchema = z.object({
  title: z.string().trim().min(1).max(80),
});

/** Zielgeräte einer Konversation (für die Verschlüsselungsplanung). */
export const conversationDeviceSchema = z.object({
  deviceId: uuidSchema,
  userId: uuidSchema,
  handle: z.string(),
  name: z.string(),
  platform: z.string(),
  hasKeys: z.boolean(),
  /** true, wenn das Gerät dem anfragenden Nutzer selbst gehört (Sync-Kopie). */
  own: z.boolean(),
});
export type ConversationDevice = z.infer<typeof conversationDeviceSchema>;

export const conversationDevicesResponseSchema = z.object({
  devices: z.array(conversationDeviceSchema),
});
export type ConversationDevicesResponse = z.infer<typeof conversationDevicesResponseSchema>;
