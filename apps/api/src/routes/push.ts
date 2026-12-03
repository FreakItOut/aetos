import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  pushPublicKeyResponseSchema,
  pushSubscribeRequestSchema,
  pushSubscribeResponseSchema,
  pushUnsubscribeRequestSchema,
} from '@nexus/protocol';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import type { AppServices } from '../services/container';

/**
 * Web-Push-Registrierung für Anruf-Benachrichtigungen.
 * Ohne `web-push`/VAPID antworten alle Routen mit 503 (klare Meldung).
 */
export function pushRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    app.get(
      '/public-key',
      {
        preHandler: authenticate,
        schema: { response: { 200: pushPublicKeyResponseSchema } },
      },
      async () => {
        return { publicKey: services.push.requirePublicKey() };
      },
    );

    app.post(
      '/subscribe',
      {
        preHandler: authenticate,
        schema: {
          body: pushSubscribeRequestSchema,
          response: { 201: pushSubscribeResponseSchema },
        },
        config: { rateLimit: { max: 30, timeWindow: '10 minutes', groupId: 'push-subscribe' } },
      },
      async (request, reply) => {
        const auth = requireAuth(request);
        services.push.requireConfigured();
        await services.push.subscribe({
          userId: auth.userId,
          deviceId: auth.deviceId,
          endpoint: request.body.endpoint,
          p256dh: request.body.keys.p256dh,
          auth: request.body.keys.auth,
          ...(request.body.userAgent ? { userAgent: request.body.userAgent } : {}),
        });
        await services.audit.record({
          action: 'push.subscribed',
          actorUserId: auth.userId,
          ip: request.ip,
          meta: { deviceId: auth.deviceId },
        });
        return reply.status(201).send({ ok: true as const });
      },
    );

    app.delete(
      '/subscribe',
      {
        preHandler: authenticate,
        schema: {
          body: pushUnsubscribeRequestSchema,
          response: { 200: pushSubscribeResponseSchema },
        },
        config: { rateLimit: { max: 60, timeWindow: '10 minutes', groupId: 'push-unsubscribe' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        services.push.requireConfigured();
        await services.push.unsubscribe(auth.userId, request.body.endpoint);
        await services.audit.record({
          action: 'push.unsubscribed',
          actorUserId: auth.userId,
          ip: request.ip,
        });
        return { ok: true as const };
      },
    );
  };
}
