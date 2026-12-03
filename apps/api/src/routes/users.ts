import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { userDevicesResponseSchema, usersResponseSchema, uuidSchema } from '@nexus/protocol';
import { z } from 'zod';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import type { AppServices } from '../services/container';

export function usersRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    app.get(
      '/users',
      {
        preHandler: authenticate,
        schema: {
          querystring: z.object({ query: z.string().max(64).optional() }),
          response: { 200: usersResponseSchema },
        },
        config: { rateLimit: { max: 60, timeWindow: '1 minute', groupId: 'users' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const users = await services.userService.listUsers(auth.userId, request.query.query);
        return { users };
      },
    );

    /**
     * Geräte eines Nutzers (für Multi-Device-Verschlüsselung).
     * `hasKeys` signalisiert, ob das Gerät schon E2EE-Schlüssel hochgeladen hat.
     */
    app.get(
      '/users/:userId/devices',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ userId: uuidSchema }),
          response: { 200: userDevicesResponseSchema },
        },
        config: { rateLimit: { max: 120, timeWindow: '1 minute', groupId: 'user-devices' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const devices = await services.keyService.listUserDevices(
          auth.userId,
          request.params.userId,
        );
        return { devices };
      },
    );
  };
}
