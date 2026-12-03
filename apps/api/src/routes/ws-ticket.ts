import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { wsTicketResponseSchema } from '@nexus/protocol';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import { RedisKeys, TTL } from '../lib/channels';
import { generateOpaqueToken } from '../lib/tokens';
import type { AppServices } from '../services/container';

export function wsTicketRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    /**
     * Einmaliges, 60 s gültiges Ticket für den WebSocket-Handshake.
     * So landet kein dauerhaftes Zugangstoken in URL-Logs.
     */
    app.post(
      '/ticket',
      {
        preHandler: authenticate,
        schema: { response: { 200: wsTicketResponseSchema } },
        config: { rateLimit: { max: 30, timeWindow: '1 minute', groupId: 'ws-ticket' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const ticket = generateOpaqueToken(32);
        await services.redis.set(
          RedisKeys.wsTicket(ticket),
          JSON.stringify({
            userId: auth.userId,
            deviceId: auth.deviceId,
            sessionId: auth.sessionId,
          }),
          'EX',
          TTL.wsTicketSeconds,
        );
        await services.audit.record({
          action: 'ws.ticket_issued',
          actorUserId: auth.userId,
          ip: request.ip,
        });
        const wsUrl = `${services.config.publicApiUrl.replace(/^http/, 'ws')}/ws`;
        return {
          ticket,
          expiresAt: new Date(Date.now() + TTL.wsTicketSeconds * 1000).toISOString(),
          wsUrl,
        };
      },
    );
  };
}
