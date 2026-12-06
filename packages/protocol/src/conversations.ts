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

/**
 * Rolle eines Mitglieds. `owner` bleibt als Alt-Wert lesbar (Bestandsdaten
 * vor der Admin-Umstellung); neue Schreibvorgänge nutzen ausschließlich
 * `admin`/`member`. `owner` wird überall wie `admin` behandelt.
 */
export const conversationRoleSchema = z.enum(['owner', 'admin', 'member']);
export type ConversationRole = z.infer<typeof conversationRoleSchema>;

/** Rollen, die ein Admin setzen darf (kein `owner` mehr). */
export const assignableConversationRoleSchema = z.enum(['admin', 'member']);
export type AssignableConversationRole = z.infer<typeof assignableConversationRoleSchema>;

/** Admin-Rechte: `owner` (Alt) zählt wie `admin`. */
export function isConversationAdminRole(role: ConversationRole | null | undefined): boolean {
  return role === 'admin' || role === 'owner';
}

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

// ── Gruppenrollen ──────────────────────────────────────────────────────────

export const setMemberRoleRequestSchema = z.object({ role: assignableConversationRoleSchema });
export type SetMemberRoleRequest = z.infer<typeof setMemberRoleRequestSchema>;

// ── Einladungslinks ────────────────────────────────────────────────────────

/** TTL eines Einladungslinks (7 Tage). */
export const CONVERSATION_INVITE_TTL_DAYS = 7;
/** Höchstzahl gleichzeitig offener Einladungen pro Gruppenchat. */
export const CONVERSATION_INVITE_MAX_OPEN = 5;
/** Länge des Einladungscodes (ohne Verwechslungszeichen, siehe Server). */
export const CONVERSATION_INVITE_CODE_LENGTH = 10;

/**
 * Einladungscode: url-sicher, Groß-/Kleinschreibung wird serverseitig
 * normalisiert (Crockford-Base32 ohne O/0/I/1/L/U).
 */
export const conversationInviteCodeSchema = z
  .string()
  .trim()
  .min(6)
  .max(32)
  .regex(/^[a-zA-Z0-9_-]+$/, 'Einladungscode enthält ungültige Zeichen.');

export const conversationInviteSchema = z.object({
  /**
   * Klartext-Code. Nur in der Erstellungs-Antwort enthalten — Listen liefern
   * `null`, weil der Server nur den Hash speichert.
   */
  code: conversationInviteCodeSchema.nullable(),
  expiresAt: isoTimestampSchema,
  createdAt: isoTimestampSchema,
  /** Wie oft der Link genutzt wurde (für Admins sichtbar). */
  usedCount: z.number().int().min(0).default(0),
});
export type ConversationInvite = z.infer<typeof conversationInviteSchema>;

export const createdConversationInviteSchema = conversationInviteSchema.extend({
  code: conversationInviteCodeSchema,
});
export type CreatedConversationInvite = z.infer<typeof createdConversationInviteSchema>;

export const createConversationInviteResponseSchema = z.object({
  invite: createdConversationInviteSchema,
});
export type CreateConversationInviteResponse = z.infer<
  typeof createConversationInviteResponseSchema
>;

export const conversationInvitesResponseSchema = z.object({
  invites: z.array(conversationInviteSchema),
});
export type ConversationInvitesResponse = z.infer<typeof conversationInvitesResponseSchema>;

export const acceptConversationInviteResponseSchema = z.object({
  conversation: conversationSummarySchema,
  /** true, wenn der Nutzer neu hinzugekommen ist; false bei erneutem Beitritt. */
  joined: z.boolean(),
});
export type AcceptConversationInviteResponse = z.infer<
  typeof acceptConversationInviteResponseSchema
>;

/** Öffentliche Vorschau eines Einladungslinks (vor dem Beitritt). */
export const conversationInvitePreviewSchema = z.object({
  conversationId: uuidSchema,
  kind: conversationKindSchema,
  title: z.string().nullable(),
  memberCount: z.number().int().min(0),
  expiresAt: isoTimestampSchema,
  /** Schon Mitglied? Dann ist kein weiterer Beitritt nötig. */
  alreadyMember: z.boolean(),
});
export type ConversationInvitePreview = z.infer<typeof conversationInvitePreviewSchema>;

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
