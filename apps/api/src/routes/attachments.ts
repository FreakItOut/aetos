import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  attachmentSchema,
  attachmentUrlsResponseSchema,
  initAttachmentRequestSchema,
  initAttachmentResponseSchema,
  uuidSchema,
} from '@nexus/protocol';
import { z } from 'zod';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import type { AppServices } from '../services/container';

/**
 * Verschlüsselte Dateianhänge: presigned Upload-URLs, Abschlussprüfung und
 * presigned Download-URLs (autorisiert über die Konversationsmitgliedschaft).
 */
export function attachmentsRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    app.post(
      '/init',
      {
        preHandler: authenticate,
        schema: {
          body: initAttachmentRequestSchema,
          response: { 201: initAttachmentResponseSchema },
        },
        config: { rateLimit: { max: 60, timeWindow: '1 hour', groupId: 'attachments-init' } },
      },
      async (request, reply) => {
        const auth = requireAuth(request);
        const response = await services.attachments.initUpload({
          userId: auth.userId,
          deviceId: auth.deviceId,
          request: request.body,
        });
        return reply.status(201).send(response);
      },
    );

    app.post(
      '/:attachmentId/complete',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ attachmentId: uuidSchema }),
          response: { 200: attachmentSchema },
        },
        config: { rateLimit: { max: 120, timeWindow: '1 hour', groupId: 'attachments-complete' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        return services.attachments.completeUpload(auth.userId, request.params.attachmentId);
      },
    );

    app.get(
      '/:attachmentId/urls',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ attachmentId: uuidSchema }),
          response: { 200: attachmentUrlsResponseSchema },
        },
        config: { rateLimit: { max: 240, timeWindow: '1 hour', groupId: 'attachments-urls' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        return services.attachments.downloadUrls(auth.userId, request.params.attachmentId);
      },
    );
  };
}
