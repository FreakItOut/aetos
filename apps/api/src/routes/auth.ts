import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  loginRequestSchema,
  loginResponseSchema,
  okResponseSchema,
  registerRequestSchema,
  revokeOtherSessionsResponseSchema,
  sessionBundleSchema,
  sessionsResponseSchema,
  totpVerifyRequestSchema,
  uuidSchema,
} from '@nexus/protocol';
import { z } from 'zod';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from '../lib/cookies';
import { toSessionBundle } from '../lib/dto';
import { ApiError } from '../lib/errors';
import { requestMeta } from '../lib/request-meta';
import type { AppServices } from '../services/container';

const logoutBodySchema = z.object({ allDevices: z.boolean().optional() });

export function authRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    app.post(
      '/register',
      {
        schema: {
          body: registerRequestSchema,
          response: { 201: sessionBundleSchema },
        },
        config: { rateLimit: { max: 5, timeWindow: '1 hour', groupId: 'register' } },
      },
      async (request, reply) => {
        const { creation, user } = await services.authService.register(
          request.body,
          requestMeta(request),
        );
        setRefreshCookie(reply, services.config, creation.refreshToken);
        return reply.status(201).send(toSessionBundle(creation, user));
      },
    );

    app.post(
      '/login',
      {
        schema: {
          body: loginRequestSchema,
          response: { 200: loginResponseSchema },
        },
        config: { rateLimit: { max: 10, timeWindow: '5 minutes', groupId: 'login' } },
      },
      async (request, reply) => {
        const outcome = await services.authService.login(request.body, requestMeta(request));
        if (outcome.status === 'mfa_required') {
          return reply.send({
            status: 'mfa_required' as const,
            mfaToken: outcome.mfaToken,
            methods: ['totp', 'recovery_code'] as const,
            expiresAt: outcome.expiresAt,
          });
        }
        setRefreshCookie(reply, services.config, outcome.creation.refreshToken);
        return reply.send(toSessionBundle(outcome.creation, outcome.user));
      },
    );

    app.post(
      '/refresh',
      {
        schema: { response: { 200: sessionBundleSchema } },
        config: { rateLimit: { max: 60, timeWindow: '5 minutes', groupId: 'refresh' } },
      },
      async (request, reply) => {
        const token = readRefreshCookie(request, services.config);
        if (!token) {
          clearRefreshCookie(reply, services.config);
          throw ApiError.unauthorized('Kein Refresh-Token vorhanden.');
        }
        const creation = await services.sessions.rotate(token, requestMeta(request));
        const user = await services.userService.getById(creation.session.userId);
        setRefreshCookie(reply, services.config, creation.refreshToken);
        return reply.send(toSessionBundle(creation, user));
      },
    );

    app.post(
      '/logout',
      {
        preHandler: authenticate,
        schema: { body: logoutBodySchema.optional(), response: { 200: okResponseSchema } },
      },
      async (request, reply) => {
        const auth = requireAuth(request);
        const allDevices = request.body?.allDevices === true;
        if (allDevices) {
          await services.sessions.revokeAllUserSessions(auth.userId, {
            reason: 'logout_all',
            actorUserId: auth.userId,
            ip: request.ip,
          });
        } else {
          await services.sessions.revokeSession(auth.sessionId, {
            reason: 'logout',
            actorUserId: auth.userId,
            ip: request.ip,
          });
        }
        clearRefreshCookie(reply, services.config);
        return reply.send({ ok: true as const });
      },
    );

    /**
     * „Alle anderen Geräte abmelden“: beendet alle aktiven Sessions außer der
     * aktuellen und wirft die betroffenen Geräte aus laufenden Calls.
     */
    app.post(
      '/sessions/revoke-others',
      {
        preHandler: authenticate,
        schema: { response: { 200: revokeOtherSessionsResponseSchema } },
        config: {
          rateLimit: { max: 10, timeWindow: '10 minutes', groupId: 'sessions-revoke-others' },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        const revoked = await services.sessions.revokeOtherSessions(auth.userId, auth.sessionId, {
          reason: 'revoke_others',
          actorUserId: auth.userId,
          ip: request.ip,
          removeDeviceFromCalls: (deviceId) =>
            services.conversations.removeDeviceFromCalls(auth.userId, deviceId),
        });
        return { revoked };
      },
    );

    app.get(
      '/sessions',
      {
        preHandler: authenticate,
        schema: { response: { 200: sessionsResponseSchema } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const sessions = await services.sessions.list(auth.userId, auth.sessionId);
        return { sessions };
      },
    );

    app.delete(
      '/sessions/:sessionId',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ sessionId: uuidSchema }),
          response: { 200: okResponseSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        const [session] = (await services.sessions.list(auth.userId, auth.sessionId)).filter(
          (entry) => entry.id === request.params.sessionId,
        );
        if (!session) throw ApiError.notFound('Session nicht gefunden.');
        await services.sessions.revokeSession(request.params.sessionId, {
          reason: 'user_revoked',
          actorUserId: auth.userId,
          ip: request.ip,
        });
        // Session-Widerruf: Gerät aus laufenden Calls werfen und Chat-/Call-Keys
        // rotieren (neue Epoche), damit alte Call-Keys nicht weiter gelten.
        if (session.deviceId) {
          await services.conversations.removeDeviceFromCalls(auth.userId, session.deviceId);
        }
        return { ok: true as const };
      },
    );

    /**
     * Zweiter Faktor nach Passwort-Login. Bewusst ohne Bearer-Token:
     * autorisiert wird über das einmalige, kurzlebige MFA-Ticket.
     */
    app.post(
      '/totp/verify',
      {
        schema: {
          body: totpVerifyRequestSchema,
          response: { 200: sessionBundleSchema },
        },
        config: { rateLimit: { max: 10, timeWindow: '5 minutes', groupId: 'mfa' } },
      },
      async (request, reply) => {
        const { creation, user } = await services.authService.verifyMfa(
          request.body,
          requestMeta(request),
        );
        setRefreshCookie(reply, services.config, creation.refreshToken);
        return reply.send(toSessionBundle(creation, user));
      },
    );
  };
}
