import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  claimPrekeysRequestSchema,
  claimPrekeysResponseSchema,
  deviceKeyUploadSchema,
  keyUploadResponseSchema,
} from '@nexus/protocol';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import { ApiError } from '../lib/errors';
import type { AppServices } from '../services/container';

/**
 * E2EE-Schlüsselverteilung:
 *   PUT  /api/v1/keys/device   → eigenes Schlüsselbund hochladen
 *   POST /api/v1/keys/claim    → Prekey-Bundles für Zielgeräte anfordern
 */
export function keysRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    app.put(
      '/device',
      {
        preHandler: authenticate,
        schema: {
          body: deviceKeyUploadSchema,
          response: { 200: keyUploadResponseSchema },
        },
        config: { rateLimit: { max: 30, timeWindow: '5 minutes', groupId: 'keys-upload' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        if (!auth.deviceId) {
          throw ApiError.validation(
            'Diese Sitzung ist keinem Gerät zugeordnet (Geräte-Header setzen).',
          );
        }
        return services.keyService.uploadDeviceKeys({
          userId: auth.userId,
          deviceId: auth.deviceId,
          upload: request.body,
        });
      },
    );

    app.post(
      '/claim',
      {
        preHandler: authenticate,
        schema: {
          body: claimPrekeysRequestSchema,
          response: { 200: claimPrekeysResponseSchema },
        },
        config: { rateLimit: { max: 120, timeWindow: '1 minute', groupId: 'keys-claim' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const bundles = await services.keyService.claimPrekeys({
          requesterUserId: auth.userId,
          requesterDeviceId: auth.deviceId ?? auth.userId,
          userId: request.body.userId,
          deviceIds: request.body.deviceIds,
        });
        return { bundles };
      },
    );
  };
}
