import { z } from 'zod';
import { deviceSchema, uuidSchema } from './common';
import { passkeySummarySchema, sessionInfoSchema } from './auth';

/** Antwort von GET /api/v1/users (Verzeichnis mit Präsenz-Schnappschuss). */
export const usersResponseSchema = z.object({
  users: z.array(
    z.object({
      id: uuidSchema,
      handle: z.string(),
      displayName: z.string(),
      presence: z.object({
        status: z.enum(['online', 'idle', 'dnd', 'offline']),
        lastSeenAt: z.string().datetime({ offset: true }).nullable(),
      }),
    }),
  ),
});
export type UsersResponse = z.infer<typeof usersResponseSchema>;

export const wsTicketResponseSchema = z.object({
  ticket: z.string(),
  expiresAt: z.string().datetime({ offset: true }),
  wsUrl: z.string(),
});
export type WsTicketResponse = z.infer<typeof wsTicketResponseSchema>;

export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  name: z.string(),
  version: z.string(),
  uptimeSeconds: z.number(),
  checks: z.record(
    z.string(),
    z.object({ ok: z.boolean(), latencyMs: z.number().nullable() }),
  ),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

// ── Listen-/Envelope-Antworten ───────────────────────────────────────────

export const okResponseSchema = z.object({ ok: z.literal(true) });
export type OkResponse = z.infer<typeof okResponseSchema>;

export const sessionsResponseSchema = z.object({ sessions: z.array(sessionInfoSchema) });
export type SessionsResponse = z.infer<typeof sessionsResponseSchema>;

export const devicesResponseSchema = z.object({ devices: z.array(deviceSchema) });
export type DevicesResponse = z.infer<typeof devicesResponseSchema>;

export const passkeysResponseSchema = z.object({ passkeys: z.array(passkeySummarySchema) });
export type PasskeysResponse = z.infer<typeof passkeysResponseSchema>;

export const passkeyResponseSchema = z.object({ passkey: passkeySummarySchema });

/** WebAuthn-Options sind bewusst `unknown`: die App reicht sie unverändert an den Browser weiter. */
export const webauthnOptionsResponseSchema = z.object({
  challengeId: z.string().optional(),
  options: z.unknown(),
});
