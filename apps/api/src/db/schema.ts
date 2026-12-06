import { sql } from 'drizzle-orm';
import {
  bigserial,
  bigint,
  boolean,
  customType,
  index,
  inet,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/** PostgreSQL-Typen, die Drizzle nicht mitbringt. */
export const citext = customType<{ data: string }>({
  dataType: () => 'citext',
});

export const bytea = customType<{ data: Uint8Array }>({
  dataType: () => 'bytea',
});

const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

// ────────────────────────────────────────────────────────────────────────
// Identität & Zugriff (Phase 1)
// ────────────────────────────────────────────────────────────────────────

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    handle: citext('handle').notNull(),
    displayName: text('display_name').notNull(),
    email: citext('email'),
    /** Argon2id; NULL bei passwortloser Registrierung (Passkey-only). */
    passwordHash: text('password_hash'),
    avatarKey: text('avatar_key'),
    /** AES-256-GCM-Blob (lib/secretbox), gebunden an die User-ID. */
    totpSecretEnc: bytea('totp_secret_enc'),
    totpEnabled: boolean('totp_enabled').notNull().default(false),
    /** Server-Rolle für die Admin-API; kein vollständiges Rollensystem. */
    isAdmin: boolean('is_admin').notNull().default(false),
    /** Deaktivierte Konten können sich nicht anmelden; Sessions werden widerrufen. */
    isDisabled: boolean('is_disabled').notNull().default(false),
    createdAt: tstz('created_at').notNull().defaultNow(),
    isDeleted: boolean('is_deleted').notNull().default(false),
  },
  (table) => [
    uniqueIndex('users_handle_key').on(table.handle),
    uniqueIndex('users_email_key').on(table.email),
  ],
);

/**
 * Kleine Key/Value-Ablage für serverweite Einstellungen (z. B.
 * `registrationOpen`). Bewusst schemafrei (jsonb), damit neue Schalter ohne
 * Migration ergänzt werden können.
 */
export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  updatedAt: tstz('updated_at').notNull().defaultNow(),
});

export const webauthnCredentials = pgTable(
  'webauthn_credentials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Credential-ID des Authenticators (raw bytes). */
    credentialId: bytea('credential_id').notNull(),
    publicKey: bytea('public_key').notNull(),
    signCount: bigint('sign_count', { mode: 'number' }).notNull().default(0),
    transports: text('transports').array(),
    aaguid: text('aaguid'),
    name: text('name'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    lastUsedAt: tstz('last_used_at'),
  },
  (table) => [uniqueIndex('webauthn_credentials_credential_id_key').on(table.credentialId)],
);

export const devices = pgTable(
  'devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    platform: text('platform').notNull(),
    /**
     * Stabile Installations-ID des Clients (Browser-Profil/App-Installation).
     * Geräte-Wiederverwendung nur bei gleicher Install-ID; NULL = Legacy-Client
     * (dann Name+Plattform-Fallback).
     */
    installId: text('install_id'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    lastSeenAt: tstz('last_seen_at'),
    revokedAt: tstz('revoked_at'),
  },
  (table) => [
    index('devices_user_idx').on(table.userId),
    // Partiell eindeutig: pro Nutzer+Installation höchstens ein AKTIVES Gerät.
    // Widerrufene Zeilen bleiben als Historie erhalten (und blockieren nicht).
    uniqueIndex('devices_user_install_unique')
      .on(table.userId, table.installId)
      .where(sql`${table.installId} IS NOT NULL AND ${table.revokedAt} IS NULL`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id').references(() => devices.id, { onDelete: 'set null' }),
    /** SHA-256 des opaken Refresh-Tokens. */
    tokenHash: bytea('token_hash').notNull(),
    /** Rotationsfamilie: Reuse-Detection invalidiert die ganze Familie. */
    familyId: uuid('family_id').notNull(),
    parentId: uuid('parent_id'),
    replacedById: uuid('replaced_by_id'),
    userAgent: text('user_agent'),
    ip: inet('ip'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    lastUsedAt: tstz('last_used_at'),
    expiresAt: tstz('expires_at').notNull(),
    revokedAt: tstz('revoked_at'),
  },
  (table) => [
    uniqueIndex('sessions_token_hash_key').on(table.tokenHash),
    index('sessions_user_idx').on(table.userId),
    index('sessions_family_idx').on(table.familyId),
  ],
);

/**
 * Kurzlebiger Ende-zu-Ende-verschlüsselter Key-Transfer zwischen zwei Geräten
 * desselben Nutzers. Der Server sieht nur den bereits verschlüsselten Blob.
 * Ein Eintrag ist genau einmal abholbar (`consumedAt`) und läuft nach 10
 * Minuten ab; beides wird ohne Cron beim Erstellen/Zugriff aufgeräumt.
 */
export const keyTransfers = pgTable(
  'key_transfers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Clientseitig verschlüsselter Backup-Blob — niemals loggen. */
    payload: text('payload').notNull(),
    expiresAt: tstz('expires_at').notNull(),
    consumedAt: tstz('consumed_at'),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('key_transfers_user_idx').on(table.userId),
    index('key_transfers_expires_idx').on(table.expiresAt),
  ],
);

export const totpRecoveryCodes = pgTable(
  'totp_recovery_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    usedAt: tstz('used_at'),
  },
  (table) => [index('totp_recovery_codes_user_idx').on(table.userId)],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    actorUserId: uuid('actor_user_id'),
    action: text('action').notNull(),
    target: text('target'),
    ip: text('ip'),
    meta: jsonb('meta').$type<Record<string, unknown>>(),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (table) => [index('audit_log_actor_idx').on(table.actorUserId, table.createdAt)],
);

// ────────────────────────────────────────────────────────────────────────
// E2EE-Schlüsselmaterial (Phase 2) — der Server sieht nur PUBLIC Keys
// ────────────────────────────────────────────────────────────────────────

export const deviceKeys = pgTable(
  'device_keys',
  {
    deviceId: uuid('device_id')
      .primaryKey()
      .references(() => devices.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Beliebt 31-Bit-Wert pro Gerät (Signal-Konvention). */
    registrationId: integer('registration_id').notNull(),
    /** X25519-Identity-Key (32 Byte) */
    identityDhPublicKey: bytea('identity_dh_public_key').notNull(),
    /** Ed25519-Identity-Key (32 Byte) */
    identitySigningPublicKey: bytea('identity_signing_public_key').notNull(),
    signedPrekeyId: integer('signed_prekey_id').notNull(),
    signedPrekeyPublic: bytea('signed_prekey_public').notNull(),
    /** Ed25519-Signatur (64 Byte) über den Signed-Prekey */
    signedPrekeySignature: bytea('signed_prekey_signature').notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (table) => [index('device_keys_user_idx').on(table.userId)],
);

export const oneTimePrekeys = pgTable(
  'one_time_prekeys',
  {
    deviceId: uuid('device_id')
      .notNull()
      .references(() => deviceKeys.deviceId, { onDelete: 'cascade' }),
    keyId: integer('key_id').notNull(),
    /** X25519-One-Time-Prekey (32 Byte) */
    publicKey: bytea('public_key').notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    /** Einmalig: Ein Claim markiert ihn atomar als verbraucht. */
    usedAt: tstz('used_at'),
  },
  (table) => [
    primaryKey({ columns: [table.deviceId, table.keyId] }),
    index('one_time_prekeys_available_idx')
      .on(table.deviceId)
      .where(sql`${table.usedAt} is null`),
  ],
);

// ────────────────────────────────────────────────────────────────────────
// Hinweis: Konversationen, Nachrichten-Envelopes und Anhänge folgen in
// Phase 3 — siehe docs/ARCHITECTURE.md §6.1.
// ────────────────────────────────────────────────────────────────────────

// ────────────────────────────────────────────────────────────────────────
// Konversationen, Nachrichten & Anhänge (Phase 3)
// ────────────────────────────────────────────────────────────────────────

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(), // 'dm' | 'group'
    title: text('title'),
    e2eeMode: text('e2ee_mode').notNull().default('ratchet'), // 'ratchet' | 'sender_key'
    /** Wird bei jeder Mitgliedschaftsänderung erhöht → neue Sender Keys. */
    keyEpoch: integer('key_epoch').notNull().default(0),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** sha256 der sortierten Mitglieds-IDs — erzwingt eindeutige DMs. */
    dmKey: text('dm_key'),
    lastMessageSeq: bigint('last_message_seq', { mode: 'number' }).notNull().default(0),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (table) => [uniqueIndex('conversations_dm_key_key').on(table.dmKey)],
);

export const conversationMembers = pgTable(
  'conversation_members',
  {
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'), // owner | admin | member
    joinedAt: tstz('joined_at').notNull().defaultNow(),
    leftAt: tstz('left_at'),
    lastReadSeq: bigint('last_read_seq', { mode: 'number' }).notNull().default(0),
    /** Pro Nutzer/Konversation: ausgeblendet aus der Standardliste (`GET /conversations`). */
    archivedAt: tstz('archived_at'),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.userId] }),
    index('conversation_members_user_idx').on(table.userId),
  ],
);

/** Favoriten pro Nutzer/Konversation (serverseitig nur IDs, kein Inhalt). */
export const conversationFavorites = pgTable(
  'conversation_favorites',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.conversationId] }),
    index('conversation_favorites_conversation_idx').on(table.conversationId),
  ],
);

/**
 * Einladungslinks für Gruppen. Der Code ist der einzige Zugangsschlüssel;
 * der Server speichert nur den SHA-256-Hash, nie den Klartext-Code.
 *
 * Lebenszyklus: `expiresAt` (TTL 7 Tage), `revokedAt` (manuell) und
 * `maxUses`/`usedCount`. Mehrfachnutzung bis Ablauf ist erlaubt (bewusste
 * Entscheidung: ein Link = „darf der Gruppe beitreten", nicht „genau eine
 * Person"); ein erschöpfter oder widerrufener Link wird abgelehnt.
 */
export const conversationInvites = pgTable(
  'conversation_invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** SHA-256 (hex) des normalisierten Codes — Klartext verlässt den Server nie. */
    codeHash: text('code_hash').notNull(),
    /** Menschenlesbares Präfix (nur für Anzeige/Audit, kein Geheimnis). */
    codeHint: text('code_hint').notNull(),
    maxUses: integer('max_uses'),
    usedCount: integer('used_count').notNull().default(0),
    expiresAt: tstz('expires_at').notNull(),
    revokedAt: tstz('revoked_at'),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('conversation_invites_code_hash_key').on(table.codeHash),
    index('conversation_invites_conversation_idx').on(
      table.conversationId,
      table.createdAt,
    ),
    index('conversation_invites_expires_idx').on(table.expiresAt),
  ],
);

export const messages = pgTable(
  'messages',
  {    id: uuid('id').primaryKey().defaultRandom(),
    /** Server-Kurser (monoton) — Grundlage für Sync-Cursor und Pagination. */
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    senderUserId: uuid('sender_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    senderDeviceId: uuid('sender_device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    /** Client-UUID für Idempotenz (kein Inhalt). */
    clientId: uuid('client_id').notNull(),
    kind: text('kind').notNull(), // text | file | reaction | control | system
    replyToMessageId: uuid('reply_to_message_id'),
    threadRootId: uuid('thread_root_id'),
    /** Gemeinsamer Gruppen-Payload (opake Sender-Key-Nachricht). */
    groupPayload: bytea('group_payload'),
    groupEpoch: integer('group_epoch'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    editedAt: tstz('edited_at'),
    deletedAt: tstz('deleted_at'),
  },
  (table) => [
    uniqueIndex('messages_seq_key').on(table.seq),
    uniqueIndex('messages_sender_client_key').on(table.senderDeviceId, table.clientId),
    index('messages_conversation_seq_idx').on(table.conversationId, table.seq),
  ],
);

/**
 * Angepinnte Nachrichten einer Konversation. Referenziert ausschließlich
 * Metadaten (Message-ID); der Inhalt bleibt E2EE und liegt nur als Ciphertext
 * in `message_envelopes`.
 */
export const conversationPins = pgTable(
  'conversation_pins',
  {
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    pinnedByUserId: uuid('pinned_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.messageId] }),
    index('conversation_pins_message_idx').on(table.messageId),
  ],
);

export const messageEnvelopes = pgTable(
  'message_envelopes',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    recipientDeviceId: uuid('recipient_device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    ciphertext: bytea('ciphertext').notNull(),
    /** Ratchet-Header (65 Byte base64url) oder NULL. */
    header: text('header'),
    /**
     * X3DH-Initial-Message als opaker Blob (dekodiertes base64url(JSON),
     * @nexus/crypto serializeInitialMessage); NULL, wenn keine Session aufgebaut wird.
     */
    prekeyMessage: bytea('prekey_message'),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.messageId, table.recipientDeviceId] }),
    index('message_envelopes_device_idx').on(table.recipientDeviceId),
  ],
);

export const attachments = pgTable(
  'attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    uploaderUserId: uuid('uploader_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    uploaderDeviceId: uuid('uploader_device_id').references(() => devices.id, {
      onDelete: 'set null',
    }),
    status: text('status').notNull().default('pending'), // pending | complete
    objectPrefix: text('object_prefix').notNull(),
    chunkSize: integer('chunk_size').notNull(),
    chunkCount: integer('chunk_count').notNull(),
    /** Gesamtgröße des Ciphertexts (Chunks inkl. AEAD-Tags). */
    totalBytes: bigint('total_bytes', { mode: 'number' }).notNull(),
    ciphertextSha256: bytea('ciphertext_sha256').notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
    completedAt: tstz('completed_at'),
  },
  (table) => [index('attachments_uploader_idx').on(table.uploaderUserId, table.createdAt)],
);

export const messageAttachments = pgTable(
  'message_attachments',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    attachmentId: uuid('attachment_id')
      .notNull()
      .references(() => attachments.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.messageId, table.attachmentId] }),
    index('message_attachments_attachment_idx').on(table.attachmentId),
  ],
);

// ────────────────────────────────────────────────────────────────────────
// Anrufe & Web-Push (Klingel-Signalisierung)
// ────────────────────────────────────────────────────────────────────────

export const calls = pgTable(
  'calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    initiatorUserId: uuid('initiator_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Gerät, das den Anruf gestartet hat (vom Push/WS-Echo ausgenommen). */
    initiatorDeviceId: uuid('initiator_device_id').references(() => devices.id, {
      onDelete: 'set null',
    }),
    state: text('state').notNull().default('ringing'), // ringing | active | ended | missed | declined
    startedAt: tstz('started_at').notNull().defaultNow(),
    answeredAt: tstz('answered_at'),
    endedAt: tstz('ended_at'),
    endedByUserId: uuid('ended_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    endReason: text('end_reason'),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('calls_conversation_state_idx').on(table.conversationId, table.state),
    index('calls_initiator_idx').on(table.initiatorUserId, table.startedAt),
    index('calls_started_idx').on(table.startedAt),
    // Pro Konversation höchstens ein offener Anruf — auch bei parallelen Invites.
    uniqueIndex('calls_one_open_per_conversation')
      .on(table.conversationId)
      .where(sql`${table.state} IN ('ringing', 'active')`),
  ],
);

export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id').references(() => devices.id, { onDelete: 'set null' }),
    /** Push-Endpoint des Browser-/OS-Push-Dienstes (eindeutig). */
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    userAgent: text('user_agent'),
    createdAt: tstz('created_at').notNull().defaultNow(),
    lastUsedAt: tstz('last_used_at'),
    failureCount: integer('failure_count').notNull().default(0),
  },
  (table) => [
    uniqueIndex('push_subscriptions_endpoint_key').on(table.endpoint),
    index('push_subscriptions_user_idx').on(table.userId),
  ],
);

export type UserRow = typeof users.$inferSelect;
export type AppSettingRow = typeof appSettings.$inferSelect;
export type DeviceRow = typeof devices.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type KeyTransferRow = typeof keyTransfers.$inferSelect;
export type WebauthnCredentialRow = typeof webauthnCredentials.$inferSelect;
export type DeviceKeyRow = typeof deviceKeys.$inferSelect;
export type ConversationRow = typeof conversations.$inferSelect;
export type ConversationMemberRow = typeof conversationMembers.$inferSelect;
export type ConversationInviteRow = typeof conversationInvites.$inferSelect;
export type ConversationPinRow = typeof conversationPins.$inferSelect;
export type ConversationFavoriteRow = typeof conversationFavorites.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type AttachmentRow = typeof attachments.$inferSelect;
export type CallRow = typeof calls.$inferSelect;
export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;
