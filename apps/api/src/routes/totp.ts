import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  okResponseSchema,
  totpDisableRequestSchema,
  totpEnableRequestSchema,
  totpEnableResponseSchema,
  totpSetupResponseSchema,
} from '@nexus/protocol';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import { ApiError } from '../lib/errors';
import type { AppServices } from '../services/container';

/** TOTP-Verwaltung (alphabetische Codes in Authenticator-Apps). */
export function totpRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    app.post(
      '/setup',
      {
        preHandler: authenticate,
        schema: { response: { 200: totpSetupResponseSchema } },
        config: { rateLimit: { max: 10, timeWindow: '10 minutes', groupId: 'totp-setup' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const user = await services.userService.getById(auth.userId);
        return services.totp.setup(user);
      },
    );

    app.post(
      '/enable',
      {
        preHandler: authenticate,
        schema: {
          body: totpEnableRequestSchema,
          response: { 200: totpEnableResponseSchema },
        },
        config: { rateLimit: { max: 10, timeWindow: '10 minutes', groupId: 'totp-enable' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const user = await services.userService.getById(auth.userId);
        const recoveryCodes = await services.totp.enable(user, request.body.code);
        return { enabled: true as const, recoveryCodes };
      },
    );

    app.post(
      '/disable',
      {
        preHandler: authenticate,
        schema: {
          body: totpDisableRequestSchema,
          response: { 200: okResponseSchema },
        },
        config: { rateLimit: { max: 10, timeWindow: '10 minutes', groupId: 'totp-disable' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const user = await services.userService.getById(auth.userId);
        if (!user.totpEnabled) {
          throw new ApiError(
            'mfa_not_enabled',
            409,
            'TOTP ist nicht aktiviert.',
          );
        }
        await services.totp.disable(user, request.body.code);
        return { ok: true as const };
      },
    );
  };
}
