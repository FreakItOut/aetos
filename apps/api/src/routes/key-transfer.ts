import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  KEY_TRANSFER_MAX_PAYLOAD_BYTES,
  createKeyTransferRequestSchema,
  createKeyTransferResponseSchema,
  keyTransferPayloadSchema,
  okResponseSchema,
  uuidSchema,
} from '@nexus/protocol';
import { z } from 'zod';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import type { AppServices } from '../services/container';

/**
 * Kurzlebiger Key-Transfer zwischen zwei Geräten desselben Nutzers.
 *
 *   POST   /api/v1/me/key-transfer       → verschlüsselten Backup-Blob ablegen
 *   GET    /api/v1/me/key-transfer/:id   → einmalig abholen (danach verbraucht)
 *   DELETE /api/v1/me/key-transfer/:id   → Eintrag löschen (auch verbraucht)
 *
 * Der Payload ist für den Server opak und wird weder geloggt noch auditiert.
 */
export function keyTransferRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    app.post(
      '/me/key-transfer',
      {
        preHandler: authenticate,
        // Erlaubt den 2-MiB-String plus JSON-Rahmen; größere Bodies → 413.
        bodyLimit: KEY_TRANSFER_MAX_PAYLOAD_BYTES + 64 * 1024,
        schema: {
          body: createKeyTransferRequestSchema,
          response: { 201: createKeyTransferResponseSchema },
        },
        config: {
          rateLimit: { max: 20, timeWindow: '10 minutes', groupId: 'key-transfer-create' },
        },
      },
      async (request, reply) => {
        const auth = requireAuth(request);
        const transfer = await services.keyTransfers.create({
          userId: auth.userId,
          payload: request.body.payload,
          ip: request.ip,
        });
        return reply.status(201).send(transfer);
      },
    );

    app.get(
      '/me/key-transfer/:id',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ id: uuidSchema }),
          response: { 200: keyTransferPayloadSchema },
        },
        config: {
          rateLimit: { max: 120, timeWindow: '10 minutes', groupId: 'key-transfer-consume' },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        return services.keyTransfers.consume({
          userId: auth.userId,
          id: request.params.id,
          ip: request.ip,
        });
      },
    );

    app.delete(
      '/me/key-transfer/:id',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ id: uuidSchema }),
          response: { 200: okResponseSchema },
        },
        config: {
          rateLimit: { max: 120, timeWindow: '10 minutes', groupId: 'key-transfer-delete' },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        await services.keyTransfers.delete({ userId: auth.userId, id: request.params.id });
        return { ok: true as const };
      },
    );
  };
}
