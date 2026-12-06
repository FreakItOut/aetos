import { z } from 'zod';
import { callSchema } from './calls';
import { devicePlatformSchema, isoTimestampSchema, uuidSchema } from './common';
import { conversationSummarySchema } from './conversations';
import { messageSchema } from './messages';

/** Präsenzstatus. `offline` kann von Clients nicht gesetzt werden. */
export const presenceStatusSchema = z.enum(['online', 'idle', 'dnd', 'offline']);
export type PresenceStatus = z.infer<typeof presenceStatusSchema>;

export const settablePresenceStatusSchema = z.enum(['online', 'idle', 'dnd']);

export const WS_PROTOCOL_VERSION = 1;

/** ── Client → Server ─────────────────────────────────────────────── */
export const wsClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('presence.set'),
    status: settablePresenceStatusSchema,
  }),
  z.object({
    type: z.literal('presence.subscribe'),
    userIds: z.array(uuidSchema).max(1000),
  }),
  z.object({
    type: z.literal('ping'),
    t: z.number().optional(),
  }),
  /** Abonniert Push-Benachrichtigungen für Konversationen (Mitgliedschaft wird geprüft). */
  z.object({
    type: z.literal('conversations.subscribe'),
    conversationIds: z.array(uuidSchema).max(500),
  }),
  /** Ephemerer Tipp-Indikator (wird nicht persistiert). */
  z.object({
    type: z.literal('typing'),
    conversationId: uuidSchema,
    state: z.enum(['start', 'stop']),
  }),
]);
export type WsClientMessage = z.infer<typeof wsClientMessageSchema>;

/** ── Server → Client ─────────────────────────────────────────────── */
export const presenceEntrySchema = z.object({
  userId: uuidSchema,
  status: presenceStatusSchema,
  lastSeenAt: isoTimestampSchema.nullable(),
});
export type PresenceEntry = z.infer<typeof presenceEntrySchema>;

export const wsServerMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    protocol: z.number().int(),
    serverTime: isoTimestampSchema,
    userId: uuidSchema,
    deviceId: uuidSchema.nullable(),
    sessionId: uuidSchema,
  }),
  z.object({
    type: z.literal('pong'),
    t: z.number().optional(),
    serverTime: isoTimestampSchema,
  }),
  z.object({
    type: z.literal('presence.snapshot'),
    entries: z.array(presenceEntrySchema),
  }),
  z.object({
    type: z.literal('presence.updated'),
    entry: presenceEntrySchema,
  }),
  /** Neue Nachricht — enthält genau das Envelope für dieses Gerät. */
  z.object({
    type: z.literal('msg.new'),
    conversationId: uuidSchema,
    message: messageSchema,
  }),
  /** Jemand tippt (ephemer, kein Inhalt). */
  z.object({
    type: z.literal('typing'),
    conversationId: uuidSchema,
    userId: uuidSchema,
    state: z.enum(['start', 'stop']),
  }),
  /** Lesestand eines Mitglieds. */
  z.object({
    type: z.literal('read.updated'),
    conversationId: uuidSchema,
    userId: uuidSchema,
    messageSeq: z.number().int().min(0),
  }),
  /** Neue Konversation (z. B. zu einer Gruppe hinzugefügt). */
  z.object({
    type: z.literal('conversation.new'),
    conversation: conversationSummarySchema,
  }),
  /** Änderung an einer Konversation (Titel, Mitglieder, neue Epoche). */
  z.object({
    type: z.literal('conversation.updated'),
    conversation: conversationSummarySchema,
  }),
  /** Pin-Status einer Nachricht geändert (nur IDs, kein Inhalt). */
  z.object({
    type: z.literal('conversation.pins.updated'),
    conversationId: uuidSchema,
    messageId: uuidSchema,
    pinned: z.boolean(),
  }),
  /** Bestätigung von `conversations.subscribe` (nur zugestellte IDs). */
  z.object({
    type: z.literal('conversations.subscribed'),
    conversationIds: z.array(uuidSchema),
  }),
  /**
   * Ein weiteres Gerät hat sich mit diesem Konto angemeldet (Sicherheits-
   * Hinweis). Wird an die anderen aktiven Geräte/Sitzungen des Nutzers
   * gesendet — nie an das neue Gerät selbst. Nur Information, keine Blockade.
   */
  z.object({
    type: z.literal('device.new'),
    deviceId: uuidSchema,
    name: z.string(),
    platform: devicePlatformSchema,
    at: isoTimestampSchema,
  }),
  /** Eingehender Anruf (alle Mitglieder-Geräte außer dem Initiator-Gerät). */
  z.object({
    type: z.literal('call.invite'),
    call: callSchema,
  }),
  /** Zustandswechsel eines Anrufs (angenommen, abgelehnt, beendet, verpasst). */
  z.object({
    type: z.literal('call.updated'),
    call: callSchema,
  }),
  /** Anruf ist beendet — reduziert, damit Clients nur den Grund brauchen. */
  z.object({
    type: z.literal('call.ended'),
    callId: uuidSchema,
    reason: z.string(),
  }),
  z.object({
    type: z.literal('error'),
    code: z.string(),
    message: z.string(),
  }),
]);
export type WsServerMessage = z.infer<typeof wsServerMessageSchema>;

/** Schließcodes des Gateways (4000–4999 = Anwendung). */
export const WsCloseCodes = {
  UNAUTHORIZED: 4401,
  FORBIDDEN: 4403,
  RATE_LIMITED: 4408,
  SERVER_ERROR: 4500,
} as const;
