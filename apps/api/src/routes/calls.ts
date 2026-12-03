import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  callResponseSchema,
  callsHistoryQuerySchema,
  callsResponseSchema,
  endCallRequestSchema,
  uuidSchema,
} from '@nexus/protocol';
import { z } from 'zod';
import { ApiError } from '../lib/errors';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import type { AppServices } from '../services/container';

/**
 * Klingel-Signalisierung: Invite/Answer/Decline/End plus Anrufhistorie.
 * Alle Routen sind authentifiziert; Mitgliedschaft prüft der Service.
 */
export function callsRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    app.post(
      '/conversations/:conversationId/calls/invite',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          response: { 201: callResponseSchema },
        },
        config: { rateLimit: { max: 30, timeWindow: '10 minutes', groupId: 'call-invite' } },
      },
      async (request, reply) => {
        const auth = requireAuth(request);
        if (!auth.deviceId) {
          throw ApiError.validation(
            'Diese Sitzung ist keinem Gerät zugeordnet (Anrufe benötigen ein Gerät).',
          );
        }
        const call = await services.calls.invite(
          { userId: auth.userId, deviceId: auth.deviceId, ip: request.ip },
          request.params.conversationId,
        );
        return reply.status(201).send({ call });
      },
    );

    app.post(
      '/calls/:callId/answer',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ callId: uuidSchema }),
          response: { 200: callResponseSchema },
        },
        config: { rateLimit: { max: 120, timeWindow: '1 minute', groupId: 'call-action' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const call = await services.calls.answer(auth.userId, request.params.callId, request.ip);
        return { call };
      },
    );

    app.post(
      '/calls/:callId/decline',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ callId: uuidSchema }),
          response: { 200: callResponseSchema },
        },
        config: { rateLimit: { max: 120, timeWindow: '1 minute', groupId: 'call-action' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const call = await services.calls.decline(auth.userId, request.params.callId, request.ip);
        return { call };
      },
    );

    app.post(
      '/calls/:callId/end',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ callId: uuidSchema }),
          body: endCallRequestSchema,
          response: { 200: callResponseSchema },
        },
        config: { rateLimit: { max: 120, timeWindow: '1 minute', groupId: 'call-action' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const call = await services.calls.end(
          auth.userId,
          request.params.callId,
          request.body.reason,
          request.ip,
        );
        return { call };
      },
    );

    app.get(
      '/calls',
      {
        preHandler: authenticate,
        schema: {
          querystring: callsHistoryQuerySchema,
          response: { 200: callsResponseSchema },
        },
        config: { rateLimit: { max: 240, timeWindow: '1 minute', groupId: 'calls-read' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const query = request.query;
        const calls = await services.calls.history(auth.userId, {
          limit: query.limit,
          ...(query.before ? { before: query.before } : {}),
        });
        return { calls };
      },
    );
  };
}
