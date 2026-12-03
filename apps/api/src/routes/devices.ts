import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { devicesResponseSchema, deviceSchema, okResponseSchema, uuidSchema } from '@nexus/protocol';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import { devices } from '../db/schema';
import { toDeviceDto } from '../lib/dto';
import { ApiError } from '../lib/errors';
import type { AppServices } from '../services/container';

export function devicesRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    app.get(
      '/',
      {
        preHandler: authenticate,
        schema: { response: { 200: devicesResponseSchema } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const rows = await services.db
          .select()
          .from(devices)
          .where(eq(devices.userId, auth.userId))
          .orderBy(devices.createdAt);
        return { devices: rows.map((row) => toDeviceDto(row, auth.deviceId)) };
      },
    );

    app.patch(
      '/:deviceId',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ deviceId: uuidSchema }),
          body: z.object({ name: z.string().trim().min(1).max(64) }),
          response: { 200: deviceSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        const [updated] = await services.db
          .update(devices)
          .set({ name: request.body.name })
          .where(and(eq(devices.id, request.params.deviceId), eq(devices.userId, auth.userId)))
          .returning();
        if (!updated) throw ApiError.notFound('Gerät nicht gefunden.');
        await services.audit.record({
          action: 'device.renamed',
          actorUserId: auth.userId,
          target: updated.id,
          ip: request.ip,
        });
        return toDeviceDto(updated, auth.deviceId);
      },
    );

    app.post(
      '/:deviceId/revoke',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ deviceId: uuidSchema }),
          response: { 200: okResponseSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        const [device] = await services.db
          .select()
          .from(devices)
          .where(and(eq(devices.id, request.params.deviceId), eq(devices.userId, auth.userId)))
          .limit(1);
        if (!device) throw ApiError.notFound('Gerät nicht gefunden.');

        const now = new Date();
        await services.db.update(devices).set({ revokedAt: now }).where(eq(devices.id, device.id));
        // Alle aktiven Sitzungen dieses Geräts sofort beenden.
        await services.sessions.revokeDeviceSessions(device.id, {
          reason: 'device_revoked',
          actorUserId: auth.userId,
          ip: request.ip,
        });
        await services.audit.record({
          action: 'device.revoked',
          actorUserId: auth.userId,
          target: device.id,
          ip: request.ip,
          meta: { name: device.name, platform: device.platform },
        });
        // Laufende Calls: dieses Gerät aus allen aktiven Konversationen werfen.
        await services.conversations.removeDeviceFromCalls(auth.userId, device.id);
        return { ok: true as const };
      },
    );
  };
}
