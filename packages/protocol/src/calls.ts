import { z } from 'zod';
import { isoTimestampSchema, uuidSchema } from './common';

/**
 * Eingehende Anrufe (Klingel-Signalisierung).
 *
 * Ein Anruf gehört zu einer Konversation und wird von einem Initiator-Gerät
 * gestartet. Der Server verteilt `call.invite`/`call.updated`/`call.ended` über
 * den WebSocket-Gateway und optional Web-Push; der eigentliche Medienstrom
 * läuft weiterhin über den RTC-Endpoint (`POST /rtc/token`).
 */

export const callStateSchema = z.enum(['ringing', 'active', 'ended', 'missed', 'declined']);
export type CallState = z.infer<typeof callStateSchema>;

export const callSchema = z.object({
  id: uuidSchema,
  conversationId: uuidSchema,
  state: callStateSchema,
  initiatorUserId: uuidSchema,
  initiatorName: z.string(),
  startedAt: isoTimestampSchema,
  answeredAt: isoTimestampSchema.nullable(),
  endedAt: isoTimestampSchema.nullable(),
  endReason: z.string().nullable(),
});
export type CallSummary = z.infer<typeof callSchema>;

export const callResponseSchema = z.object({ call: callSchema });
export type CallResponse = z.infer<typeof callResponseSchema>;

export const callsResponseSchema = z.object({ calls: z.array(callSchema) });
export type CallsResponse = z.infer<typeof callsResponseSchema>;

export const callsHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** Nur Anrufe, die vor diesem Zeitstempel begonnen haben (Pagination). */
  before: isoTimestampSchema.optional(),
});
export type CallsHistoryQuery = z.infer<typeof callsHistoryQuerySchema>;

export const endCallRequestSchema = z.object({
  reason: z.string().trim().min(1).max(120).optional(),
});
export type EndCallRequest = z.infer<typeof endCallRequestSchema>;
