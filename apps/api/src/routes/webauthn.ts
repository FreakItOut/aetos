import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  handleSchema,
  okResponseSchema,
  passkeyResponseSchema,
  passkeysResponseSchema,
  sessionBundleSchema,
  uuidSchema,
  webauthnOptionsResponseSchema,
} from '@nexus/protocol';
import { z } from 'zod';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import { setRefreshCookie } from '../lib/cookies';
import { toSessionBundle } from '../lib/dto';
import { requestMeta } from '../lib/request-meta';
import type { AppServices } from '../services/container';

/** Passkey-Registrierung, -Anmeldung und -Verwaltung (WebAuthn). */
export function webauthnRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    app.post(
      '/register/options',
      {
        preHandler: authenticate,
        schema: { response: { 200: webauthnOptionsResponseSchema } },
        config: { rateLimit: { max: 20, timeWindow: '10 minutes', groupId: 'webauthn-reg' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const user = await services.userService.getById(auth.userId);
        const options = await services.webauthn.startRegistration(user);
        return { options };
      },
    );

    app.post(
      '/register/verify',
      {
        preHandler: authenticate,
        schema: {
          body: z.object({
            response: z.unknown(),
            name: z.string().trim().min(1).max(64).optional(),
          }),
          response: { 200: passkeyResponseSchema },
        },
        config: { rateLimit: { max: 20, timeWindow: '10 minutes', groupId: 'webauthn-reg' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const user = await services.userService.getById(auth.userId);
        const passkey = await services.webauthn.finishRegistration(
          user,
          request.body.response,
          request.body.name,
        );
        return { passkey };
      },
    );

    app.post(
      '/login/options',
      {
        schema: {
          body: z.object({ handle: handleSchema.optional() }),
          response: { 200: webauthnOptionsResponseSchema },
        },
        config: { rateLimit: { max: 20, timeWindow: '5 minutes', groupId: 'webauthn-login' } },
      },
      async (request) => {
        const { challengeId, options } = await services.webauthn.startLogin(
          request.body.handle ?? null,
        );
        return { challengeId, options };
      },
    );

    app.post(
      '/login/verify',
      {
        schema: {
          body: z.object({ challengeId: uuidSchema, response: z.unknown() }),
          response: { 200: sessionBundleSchema },
        },
        config: { rateLimit: { max: 20, timeWindow: '5 minutes', groupId: 'webauthn-login' } },
      },
      async (request, reply) => {
        const { creation, user } = await services.webauthn.finishLogin(
          request.body.challengeId,
          request.body.response,
          requestMeta(request),
        );
        setRefreshCookie(reply, services.config, creation.refreshToken);
        return reply.send(toSessionBundle(creation, user));
      },
    );

    app.get(
      '/credentials',
      {
        preHandler: authenticate,
        schema: { response: { 200: passkeysResponseSchema } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const passkeys = await services.webauthn.list(auth.userId);
        return { passkeys };
      },
    );

    app.delete(
      '/credentials/:passkeyId',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ passkeyId: uuidSchema }),
          response: { 200: okResponseSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        await services.webauthn.remove(auth.userId, request.params.passkeyId);
        return { ok: true as const };
      },
    );
  };
}
