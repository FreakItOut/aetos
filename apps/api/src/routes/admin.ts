import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  adminAuditQuerySchema,
  adminAuditResponseSchema,
  adminCreateUserRequestSchema,
  adminResetPasswordRequestSchema,
  adminResetPasswordResponseSchema,
  adminRevokeSessionsResponseSchema,
  adminSettingsSchema,
  adminStatsSchema,
  adminUpdateSettingsRequestSchema,
  adminUpdateUserRequestSchema,
  adminUserResponseSchema,
  adminUsersQuerySchema,
  adminUsersResponseSchema,
  uuidSchema,
} from '@nexus/protocol';
import { z } from 'zod';
import { createRequireManager } from '../plugins/manager-auth';
import type { AppServices } from '../services/container';

/** Admin-Routen sind ausschließlich mit `Authorization: Bearer <MANAGER_TOKEN>` erreichbar. */
export function adminRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    app.addHook('preHandler', createRequireManager(services.config));

    const rateLimit = {
      config: { rateLimit: { max: 120, timeWindow: '1 minute', groupId: 'admin' } },
    };

    app.get(
      '/stats',
      {
        ...rateLimit,
        schema: { response: { 200: adminStatsSchema } },
      },
      async () => services.admin.stats(),
    );

    app.get(
      '/audit',
      {
        ...rateLimit,
        schema: {
          querystring: adminAuditQuerySchema,
          response: { 200: adminAuditResponseSchema },
        },
      },
      async (request) => services.admin.listAudit(request.query),
    );

    app.get(
      '/users',
      {
        ...rateLimit,
        schema: {
          querystring: adminUsersQuerySchema,
          response: { 200: adminUsersResponseSchema },
        },
      },
      async (request) => services.admin.listUsers(request.query),
    );

    app.post(
      '/users',
      {
        ...rateLimit,
        schema: {
          body: adminCreateUserRequestSchema,
          response: { 200: adminUserResponseSchema },
        },
      },
      async (request) => {
        const user = await services.admin.createUser(request.body, request.ip);
        return { user };
      },
    );

    app.patch(
      '/users/:id',
      {
        ...rateLimit,
        schema: {
          params: z.object({ id: uuidSchema }),
          body: adminUpdateUserRequestSchema,
          response: { 200: adminUserResponseSchema },
        },
      },
      async (request) => ({
        user: await services.admin.updateUser(request.params.id, request.body, request.ip),
      }),
    );

    app.post(
      '/users/:id/password',
      {
        ...rateLimit,
        schema: {
          params: z.object({ id: uuidSchema }),
          body: adminResetPasswordRequestSchema,
          response: { 200: adminResetPasswordResponseSchema },
        },
      },
      async (request) => {
        const result = await services.admin.setPassword(
          request.params.id,
          request.body.password,
          request.ip,
          request.body.revokePasskeys,
        );
        return { ok: true as const, ...result };
      },
    );

    app.post(
      '/users/:id/revoke-sessions',
      {
        ...rateLimit,
        schema: {
          params: z.object({ id: uuidSchema }),
          response: { 200: adminRevokeSessionsResponseSchema },
        },
      },
      async (request) => ({
        revoked: await services.admin.revokeSessions(request.params.id, request.ip),
      }),
    );

    app.get(
      '/settings',
      {
        ...rateLimit,
        schema: { response: { 200: adminSettingsSchema } },
      },
      async () => services.admin.getSettings(),
    );

    app.patch(
      '/settings',
      {
        ...rateLimit,
        schema: {
          body: adminUpdateSettingsRequestSchema,
          response: { 200: adminSettingsSchema },
        },
      },
      async (request) => services.admin.updateSettings(request.body, request.ip),
    );
  };
}
