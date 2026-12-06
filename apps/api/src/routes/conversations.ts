import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  acceptConversationInviteResponseSchema,
  addMemberRequestSchema,
  archiveConversationResponseSchema,
  conversationDevicesResponseSchema,
  conversationInviteCodeSchema,
  conversationInvitePreviewSchema,
  conversationInvitesResponseSchema,
  conversationPinsResponseSchema,
  conversationSummarySchema,
  conversationsResponseSchema,
  createConversationInviteResponseSchema,
  createConversationRequestSchema,
  favoriteConversationResponseSchema,
  listConversationsQuerySchema,
  markReadRequestSchema,
  messageSchema,
  messagesResponseSchema,
  okResponseSchema,
  pinMessageResponseSchema,
  sendMessageRequestSchema,
  setMemberRoleRequestSchema,
  updateConversationRequestSchema,
  uuidSchema,
} from '@nexus/protocol';
import { z } from 'zod';
import { createAuthenticate, requireAuth } from '../plugins/auth';
import { ApiError } from '../lib/errors';
import type { AppServices } from '../services/container';

/**
 * Räume, Nachrichten und Live-Zustellung.
 *
 * Senden läuft über REST (Idempotenz via `clientId`, klare Fehlerbehandlung);
 * Empfangen läuft über WebSocket-Push (`msg.new`) plus Cursor-Sync
 * (`GET /messages?after=<seq>`), sodass kein Server-seitiger Gerätezustand nötig ist.
 */
export function conversationsRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    const authenticate = createAuthenticate({
      tokens: services.tokens,
      sessions: services.sessions,
    });

    const requireDevice = (deviceId: string | null): string => {
      if (!deviceId) {
        throw ApiError.validation('Diese Sitzung ist keinem Gerät zugeordnet.');
      }
      return deviceId;
    };

    app.post(
      '/',
      {
        preHandler: authenticate,
        schema: {
          body: createConversationRequestSchema,
          response: { 201: conversationSummarySchema },
        },
        config: { rateLimit: { max: 30, timeWindow: '10 minutes', groupId: 'conv-create' } },
      },
      async (request, reply) => {
        const auth = requireAuth(request);
        const conversation = await services.conversations.create(auth.userId, request.body);
        await services.eventBus.publishGatewayEvent({
          type: 'conversation',
          variant: 'new',
          conversation,
          userIds: conversation.members.map((member) => member.userId),
        });
        return reply.status(201).send(conversation);
      },
    );

    app.get(
      '/',
      {
        preHandler: authenticate,
        schema: {
          querystring: listConversationsQuerySchema,
          response: { 200: conversationsResponseSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        return {
          conversations: await services.conversations.listForUser(auth.userId, {
            includeArchived: request.query.includeArchived,
          }),
        };
      },
    );

    app.get(
      '/:conversationId',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          response: { 200: conversationSummarySchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        return services.conversations.getSummary(auth.userId, request.params.conversationId);
      },
    );

    // ── Gruppenrollen ────────────────────────────────────────────────────

    app.put(
      '/:conversationId/members/:userId/role',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema, userId: uuidSchema }),
          body: setMemberRoleRequestSchema,
          response: { 200: conversationSummarySchema },
        },
        config: { rateLimit: { max: 60, timeWindow: '10 minutes', groupId: 'conv-roles' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const conversation = await services.conversations.setMemberRole(
          auth.userId,
          request.params.conversationId,
          request.params.userId,
          request.body.role,
        );
        await publishConversationUpdate(services, conversation);
        return conversation;
      },
    );

    // ── Einladungslinks ──────────────────────────────────────────────────

    app.post(
      '/:conversationId/invites',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          response: { 201: createConversationInviteResponseSchema },
        },
        config: { rateLimit: { max: 20, timeWindow: '10 minutes', groupId: 'conv-invites' } },
      },
      async (request, reply) => {
        const auth = requireAuth(request);
        const invite = await services.conversations.createInvite(
          auth.userId,
          request.params.conversationId,
        );
        return reply.status(201).send({ invite });
      },
    );

    app.get(
      '/:conversationId/invites',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          response: { 200: conversationInvitesResponseSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        return {
          invites: await services.conversations.listInvites(
            auth.userId,
            request.params.conversationId,
          ),
        };
      },
    );

    app.delete(
      '/:conversationId/invites/:code',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema, code: conversationInviteCodeSchema }),
          response: { 200: okResponseSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        await services.conversations.revokeInvite(
          auth.userId,
          request.params.conversationId,
          request.params.code,
        );
        return { ok: true as const };
      },
    );

    /**
     * Beitritt per Link. Authentifiziert, aber bewusst NICHT mit
     * Mitgliedsprüfung (der Nutzer ist ja noch kein Mitglied).
     */
    app.get(
      '/invites/:code',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ code: conversationInviteCodeSchema }),
          response: { 200: conversationInvitePreviewSchema },
        },
        config: { rateLimit: { max: 60, timeWindow: '10 minutes', groupId: 'invite-preview' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        return services.conversations.previewInvite(auth.userId, request.params.code);
      },
    );

    app.post(
      '/invites/:code/accept',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ code: conversationInviteCodeSchema }),
          response: { 200: acceptConversationInviteResponseSchema },
        },
        config: { rateLimit: { max: 20, timeWindow: '10 minutes', groupId: 'invite-accept' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const result = await services.conversations.acceptInvite(
          auth.userId,
          request.params.code,
        );
        await services.eventBus.publishGatewayEvent({
          type: 'conversation',
          variant: result.joined ? 'new' : 'updated',
          conversation: result.conversation,
          userIds: result.conversation.members.map((member) => member.userId),
        });
        return result;
      },
    );

    app.patch(
      '/:conversationId',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          body: updateConversationRequestSchema,
          response: { 200: conversationSummarySchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        const conversation = await services.conversations.updateTitle(
          auth.userId,
          request.params.conversationId,
          request.body.title,
        );
        await publishConversationUpdate(services, conversation);
        return conversation;
      },
    );

    app.post(
      '/:conversationId/members',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          body: addMemberRequestSchema,
          response: { 200: conversationSummarySchema },
        },
        config: { rateLimit: { max: 60, timeWindow: '10 minutes', groupId: 'conv-members' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const before = await services.conversations.getSummary(
          auth.userId,
          request.params.conversationId,
        );
        const conversation = await services.conversations.addMember(
          auth.userId,
          request.params.conversationId,
          request.body.handle,
        );
        // Alle bisherigen und neuen Mitglieder informieren (inkl. Joinender).
        const userIds = [
          ...new Set([
            ...before.members.map((m) => m.userId),
            ...conversation.members.map((m) => m.userId),
          ]),
        ];
        await services.eventBus.publishGatewayEvent({
          type: 'conversation',
          variant: 'updated',
          conversation,
          userIds,
        });
        return conversation;
      },
    );

    app.delete(
      '/:conversationId/members/:userId',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema, userId: uuidSchema }),
          response: { 200: conversationSummarySchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        const before = await services.conversations.getSummary(
          auth.userId,
          request.params.conversationId,
        );
        const conversation = await services.conversations.removeMember(
          auth.userId,
          request.params.conversationId,
          request.params.userId,
        );
        await services.eventBus.publishGatewayEvent({
          type: 'conversation',
          variant: 'updated',
          conversation,
          userIds: before.members.map((member) => member.userId),
        });
        return conversation;
      },
    );

    app.get(
      '/:conversationId/devices',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          response: { 200: conversationDevicesResponseSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        return {
          devices: await services.conversations.listTargetDevices(
            auth.userId,
            request.params.conversationId,
          ),
        };
      },
    );

    app.get(
      '/:conversationId/messages',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          querystring: z.object({
            after: z.coerce.number().int().min(0).optional(),
            before: z.coerce.number().int().min(0).optional(),
            limit: z.coerce.number().int().min(1).max(100).default(50),
          }),
          response: { 200: messagesResponseSchema },
        },
        config: { rateLimit: { max: 240, timeWindow: '1 minute', groupId: 'messages-read' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        const deviceId = requireDevice(auth.deviceId);
        return services.messages.list({
          userId: auth.userId,
          deviceId,
          conversationId: request.params.conversationId,
          after: request.query.after,
          before: request.query.before,
          limit: request.query.limit,
        });
      },
    );

    app.post(
      '/:conversationId/messages',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          body: sendMessageRequestSchema,
          response: { 201: messageSchema },
        },
        config: { rateLimit: { max: 120, timeWindow: '1 minute', groupId: 'messages-send' } },
      },
      async (request, reply) => {
        const auth = requireAuth(request);
        const deviceId = requireDevice(auth.deviceId);
        const { message, deliveries } = await services.messages.send({
          userId: auth.userId,
          deviceId,
          conversationId: request.params.conversationId,
          request: request.body,
        });
        if (deliveries.length > 0) {
          await services.eventBus.publishGatewayEvent({
            type: 'message-delivery',
            payloads: deliveries,
          });
        }
        return reply.status(201).send(message);
      },
    );

    app.post(
      '/:conversationId/read',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          body: markReadRequestSchema,
          response: { 200: okResponseSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        await services.conversations.markRead(
          auth.userId,
          request.params.conversationId,
          request.body.messageSeq,
        );
        await services.eventBus.publishGatewayEvent({
          type: 'read',
          conversationId: request.params.conversationId,
          userId: auth.userId,
          messageSeq: request.body.messageSeq,
        });
        return { ok: true as const };
      },
    );

    // ── Pins ────────────────────────────────────────────────────────────

    app.get(
      '/:conversationId/pins',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          response: { 200: conversationPinsResponseSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        return {
          pins: await services.conversations.listPins(auth.userId, request.params.conversationId),
        };
      },
    );

    app.put(
      '/:conversationId/pins/:messageId',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema, messageId: uuidSchema }),
          response: { 200: pinMessageResponseSchema },
        },
        config: { rateLimit: { max: 120, timeWindow: '1 minute', groupId: 'pins' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        await services.conversations.addPin(
          auth.userId,
          request.params.conversationId,
          request.params.messageId,
        );
        await publishPinsUpdate(
          services,
          request.params.conversationId,
          request.params.messageId,
          true,
        );
        return { pinned: true as const };
      },
    );

    app.delete(
      '/:conversationId/pins/:messageId',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema, messageId: uuidSchema }),
          response: { 200: pinMessageResponseSchema },
        },
        config: { rateLimit: { max: 120, timeWindow: '1 minute', groupId: 'pins' } },
      },
      async (request) => {
        const auth = requireAuth(request);
        await services.conversations.removePin(
          auth.userId,
          request.params.conversationId,
          request.params.messageId,
        );
        await publishPinsUpdate(
          services,
          request.params.conversationId,
          request.params.messageId,
          false,
        );
        return { pinned: false as const };
      },
    );

    // ── Favoriten ───────────────────────────────────────────────────────

    app.put(
      '/:conversationId/favorite',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          response: { 200: favoriteConversationResponseSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        await services.conversations.setFavorite(auth.userId, request.params.conversationId, true);
        return { favorite: true as const };
      },
    );

    app.delete(
      '/:conversationId/favorite',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          response: { 200: favoriteConversationResponseSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        await services.conversations.setFavorite(auth.userId, request.params.conversationId, false);
        return { favorite: false as const };
      },
    );

    // ── Archiv ──────────────────────────────────────────────────────────

    app.put(
      '/:conversationId/archive',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          response: { 200: archiveConversationResponseSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        await services.conversations.setArchived(auth.userId, request.params.conversationId, true);
        return { archived: true as const };
      },
    );

    app.delete(
      '/:conversationId/archive',
      {
        preHandler: authenticate,
        schema: {
          params: z.object({ conversationId: uuidSchema }),
          response: { 200: archiveConversationResponseSchema },
        },
      },
      async (request) => {
        const auth = requireAuth(request);
        await services.conversations.setArchived(auth.userId, request.params.conversationId, false);
        return { archived: false as const };
      },
    );
  };
}

async function publishPinsUpdate(
  services: AppServices,
  conversationId: string,
  messageId: string,
  pinned: boolean,
): Promise<void> {
  const userIds = await services.conversations.activeMemberIds(conversationId);
  await services.eventBus.publishGatewayEvent({
    type: 'conversation.pins',
    conversationId,
    messageId,
    pinned,
    userIds,
  });
}

async function publishConversationUpdate(
  services: AppServices,
  conversation: { id: string; members: Array<{ userId: string }> },
): Promise<void> {
  await services.eventBus.publishGatewayEvent({
    type: 'conversation',
    variant: 'updated',
    conversation: conversation as never,
    userIds: conversation.members.map((member) => member.userId),
  });
}
