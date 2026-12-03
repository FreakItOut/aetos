import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { eq } from 'drizzle-orm';
import { rtcTokenRequestSchema, rtcTokenResponseSchema } from '@nexus/protocol';
import { users } from '../db/schema';
import { ApiError } from '../lib/errors';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import type { AppServices } from '../services/container';

/**
 * Sprachchat/Screen-Sharing: kurzlebige LiveKit-JWTs für Konversationsmitglieder.
 *
 * Nur Mitglieder der Konversation erhalten ein Token; die Identity bindet das
 * konkrete Gerät (`userId:deviceId`), der Room ist die Konversations-ID.
 */
export function rtcRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    app.post(
      '/token',
      {
        preHandler: authenticate,
        schema: {
          body: rtcTokenRequestSchema,
          response: { 200: rtcTokenResponseSchema },
        },
        config: { rateLimit: { max: 60, timeWindow: '10 minutes', groupId: 'rtc-token' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        if (!auth.deviceId) {
          throw ApiError.validation(
            'Diese Sitzung ist keinem Gerät zugeordnet (RTC benötigt ein Gerät).',
          );
        }

        await services.conversations.requireMembership(auth.userId, request.body.conversationId);

        const [user] = await services.db
          .select({ handle: users.handle })
          .from(users)
          .where(eq(users.id, auth.userId))
          .limit(1);

        const roomName = request.body.conversationId;
        const identity = `${auth.userId}:${auth.deviceId}`;
        const { token, expiresAt } = await services.livekit.createRoomToken({
          roomName,
          identity,
          name: user?.handle ?? identity,
          canPublish: true,
          canSubscribe: true,
          ttlSeconds: services.config.livekit.tokenTtlSeconds,
        });

        await services.audit.record({
          action: 'rtc.token_issued',
          actorUserId: auth.userId,
          target: roomName,
          ip: request.ip,
          meta: { deviceId: auth.deviceId, expiresAt },
        });

        return {
          token,
          url: services.config.livekit.url,
          roomName,
          expiresAt,
        };
      },
    );
  };
}
