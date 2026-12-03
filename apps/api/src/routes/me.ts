import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { myProfileSchema, publicUserSchema } from '@nexus/protocol';
import { z } from 'zod';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import type { AppServices } from '../services/container';

export function meRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    app.get(
      '/me',
      {
        preHandler: authenticate,
        schema: { response: { 200: myProfileSchema } },
      },
      async (request) => {
        const auth = requireAuth(request);
        return services.userService.profile(auth.userId);
      },
    );

    app.patch(
      '/me',
      {
        preHandler: authenticate,
        schema: {
          body: z.object({ displayName: z.string().trim().min(1).max(64).optional() }),
          response: { 200: publicUserSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        return services.userService.updateProfile(auth.userId, request.body);
      },
    );
  };
}
