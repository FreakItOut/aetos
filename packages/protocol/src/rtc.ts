import { z } from 'zod';
import { isoTimestampSchema, uuidSchema } from './common';

/**
 * Sprachchat/Screen-Sharing (Phase 4, LiveKit SFU).
 *
 * Ein autorisierter Client fordert für eine Konversation, in der er Mitglied
 * ist, ein kurzlebiges LiveKit-JWT an. Der Room-Name ist die Konversations-ID;
 * der Server kennt das Secret und signiert ausschließlich die Grants.
 */

export const rtcTokenRequestSchema = z.object({
  conversationId: uuidSchema,
});
export type RtcTokenRequest = z.infer<typeof rtcTokenRequestSchema>;

export const rtcTokenResponseSchema = z.object({
  /** Signiertes LiveKit-JWT (kurzlebig). */
  token: z.string().min(1),
  /** WebSocket-URL des SFU, z. B. ws://localhost:7880. */
  url: z.string().min(1),
  /** Room-Name (entspricht der Konversations-ID). */
  roomName: z.string().min(1),
  expiresAt: isoTimestampSchema,
});
export type RtcTokenResponse = z.infer<typeof rtcTokenResponseSchema>;
