/** Redis-Schlüssel und Pub/Sub-Kanäle an einer Stelle (Namespace: "nexus"). */
export const RedisKeys = {
  presence: (userId: string) => `presence:${userId}`,
  /** Cache-Marker für sofort wirksame Session-Widerrufe (TTL ≈ Access-Token-Restlaufzeit). */
  revokedSession: (sessionId: string) => `revoked:session:${sessionId}`,
  revokedUser: (userId: string) => `revoked:user:${userId}`,
  wsTicket: (ticket: string) => `ws:ticket:${ticket}`,
  mfaTicket: (token: string) => `mfa:ticket:${token}`,
  webauthnRegistrationChallenge: (userId: string) => `wch:reg:${userId}`,
  webauthnLoginChallenge: (challengeId: string) => `wch:login:${challengeId}`,
} as const;

export const RedisChannels = {
  /** Payload: PresenceEvent */
  presence: 'nexus:presence',
  /** Payload: SessionRevokedEvent */
  sessionRevoked: 'nexus:session-revoked',
  /** Payload: GatewayEvent (Nachrichten-Zustellung, Typing, Lesestand, Konversationen) */
  gateway: 'nexus:gateway',
} as const;

export const TTL = {
  wsTicketSeconds: 60,
  mfaTicketSeconds: 300,
  webauthnChallengeSeconds: 300,
  rateLimitAccessTokenGraceSeconds: 120,
  typingSeconds: 6,
} as const;
