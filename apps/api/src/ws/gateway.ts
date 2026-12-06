import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import {
  WS_PROTOCOL_VERSION,
  WsCloseCodes,
  wsClientMessageSchema,
  type WsServerMessage,
} from '@nexus/protocol';
import { RedisKeys } from '../lib/channels';
import type { AppServices } from '../services/container';
import {
  ConnectionRegistry,
  consumeBudget,
  createWsConnection,
  type WsConnection,
} from './registry';
import type { GatewayEvent, PresenceEvent } from './pubsub';

const HEARTBEAT_INTERVAL_MS = 30_000;

interface WsTicketPayload {
  userId: string;
  deviceId: string | null;
  sessionId: string;
}

/**
 * Echtzeit-Gateway unter GET /ws.
 *
 * Ablauf: kurzlebiges Ticket (POST /api/v1/ws/ticket) → Handshake →
 * `hello` → Subscriptions/Präsenz. Mehrere Instanzen teilen Zustand
 * über Redis Pub/Sub (Präsenz) und schließen Sitzungen sofort bei Revoke.
 */
export async function registerWsGateway(
  app: FastifyInstance,
  services: AppServices,
): Promise<void> {
  const registry = new ConnectionRegistry();

  await services.eventBus.start({
    onPresence: (event) => deliverPresence(event),
    onSessionRevoked: (event) => closeRevokedSessions(event.sessionIds),
    onGatewayEvent: (event) => deliverGatewayEvent(event),
  });

  const heartbeat = setInterval(() => {
    for (const connection of registry.all()) {
      if (!connection.alive) {
        closeQuietly(connection, 'heartbeat_timeout');
        continue;
      }
      connection.alive = false;
      try {
        connection.socket.ping();
      } catch {
        // Verbindung ist bereits tot; das close-Event räumt auf.
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  app.addHook('onClose', async () => {
    clearInterval(heartbeat);
    for (const connection of registry.all()) closeQuietly(connection, 'server_shutdown');
    await services.eventBus.stop();
  });

  app.get('/ws', { websocket: true }, (socket, request) => {
    void handleConnection(socket, request);
  });

  // ── Verbindungsaufbau ────────────────────────────────────────────────

  async function handleConnection(socket: WebSocket, request: FastifyRequest): Promise<void> {
    try {
      const ticket = readTicket(request);
      if (!ticket) {
        socket.close(WsCloseCodes.UNAUTHORIZED, 'ticket fehlt');
        return;
      }
      const raw = await services.redis.getdel(RedisKeys.wsTicket(ticket));
      if (!raw) {
        socket.close(WsCloseCodes.UNAUTHORIZED, 'ticket ungültig oder bereits verbraucht');
        return;
      }
      const payload = parseTicket(raw);
      if (!payload) {
        socket.close(WsCloseCodes.UNAUTHORIZED, 'ticket beschädigt');
        return;
      }
      if (await services.sessions.isSessionRevoked(payload.sessionId)) {
        socket.close(WsCloseCodes.FORBIDDEN, 'Sitzung beendet');
        return;
      }

      const connection = createWsConnection({
        socket,
        userId: payload.userId,
        deviceId: payload.deviceId,
        sessionId: payload.sessionId,
      });
      const isFirstConnection = registry.countForUser(payload.userId) === 0;
      registry.add(connection);
      request.log.debug({ userId: payload.userId, deviceId: payload.deviceId }, 'WS verbunden');

      // Listener ZUERST registrieren: Der Client darf unmittelbar nach `hello`
      // senden (z. B. `conversations.subscribe`) — ohne Listener wären diese
      // Frames verloren, weil `ws` eingehende Nachrichten nicht puffert.
      socket.on('pong', () => {
        connection.alive = true;
        void services.presence.touch(connection.userId);
      });
      socket.on('message', (data) => {
        void onMessage(connection, data);
      });
      socket.on('close', () => {
        void onClose(connection);
      });
      socket.on('error', () => {
        closeQuietly(connection, 'socket_error');
      });

      send(connection, {
        type: 'hello',
        protocol: WS_PROTOCOL_VERSION,
        serverTime: new Date().toISOString(),
        userId: payload.userId,
        deviceId: payload.deviceId,
        sessionId: payload.sessionId,
      });

      if (isFirstConnection) {
        const data = await services.presence.set(payload.userId, 'online');
        await services.eventBus.publishPresence({ userId: payload.userId, ...data });
      }
    } catch (error) {
      request.log.error({ err: error }, 'WS-Handshake fehlgeschlagen');
      try {
        socket.close(WsCloseCodes.SERVER_ERROR, 'interner Fehler');
      } catch {
        // bereits geschlossen
      }
    }
  }

  // ── Nachrichten ───────────────────────────────────────────────────────

  async function onMessage(connection: WsConnection, data: unknown): Promise<void> {
    if (connection.closed) return;
    if (!consumeBudget(connection)) {
      connection.socket.close(WsCloseCodes.RATE_LIMITED, 'zu viele Nachrichten');
      return;
    }

    let raw: unknown;
    try {
      raw = JSON.parse(typeof data === 'string' ? data : String(data));
    } catch {
      send(connection, {
        type: 'error',
        code: 'validation_failed',
        message: 'Nachricht ist kein gültiges JSON.',
      });
      return;
    }
    const parsed = wsClientMessageSchema.safeParse(raw);
    if (!parsed.success) {
      app.log.debug(
        { type: (raw as { type?: unknown } | null)?.type ?? 'unbekannt' },
        'WS-Nachricht ungültig',
      );
      send(connection, {
        type: 'error',
        code: 'validation_failed',
        message: 'Unbekannter oder ungültiger Nachrichtentyp.',
      });
      return;
    }

    const message = parsed.data;
    switch (message.type) {
      case 'ping': {
        connection.alive = true;
        send(connection, {
          type: 'pong',
          t: message.t,
          serverTime: new Date().toISOString(),
        });
        await services.presence.touch(connection.userId);
        break;
      }
      case 'presence.set': {
        const entry = await services.presence.set(connection.userId, message.status);
        await services.eventBus.publishPresence({
          userId: connection.userId,
          ...entry,
        });
        break;
      }
      case 'presence.subscribe': {
        connection.subscriptions.clear();
        for (const userId of message.userIds) connection.subscriptions.add(userId);
        const snapshot = await services.presence.getMany(message.userIds);
        send(connection, {
          type: 'presence.snapshot',
          entries: [...snapshot.entries()].map(([userId, data]) => ({
            userId,
            status: data.status,
            lastSeenAt: data.lastSeenAt,
          })),
        });
        break;
      }
      case 'conversations.subscribe': {
        // Vollständige Liste: ersetzt die bisherigen Abonnements.
        const allowed: string[] = [];
        for (const conversationId of message.conversationIds) {
          try {
            await services.conversations.requireMembership(connection.userId, conversationId);
            allowed.push(conversationId);
          } catch (error) {
            // Keine Mitgliedschaft → wird ignoriert (kein Push-Leak).
            app.log.debug(
              { conversationId, err: error instanceof Error ? error.message : String(error) },
              'conversations.subscribe abgelehnt',
            );
          }
        }
        connection.conversationSubscriptions.clear();
        for (const conversationId of allowed) {
          connection.conversationSubscriptions.add(conversationId);
        }
        app.log.debug(
          { requested: message.conversationIds.length, subscriptions: allowed.length },
          'conversations.subscribe verarbeitet',
        );
        send(connection, { type: 'conversations.subscribed', conversationIds: allowed });
        break;
      }
      case 'typing': {
        if (!connection.conversationSubscriptions.has(message.conversationId)) break;
        await services.eventBus.publishGatewayEvent({
          type: 'typing',
          conversationId: message.conversationId,
          userId: connection.userId,
          state: message.state,
        });
        break;
      }
    }
  }

  async function onClose(connection: WsConnection): Promise<void> {
    if (connection.closed) return;
    connection.closed = true;
    registry.remove(connection);
    if (registry.countForUser(connection.userId) === 0) {
      const data = await services.presence.markOffline(connection.userId);
      await services.eventBus.publishPresence({ userId: connection.userId, ...data });
    }
  }

  // ── Pub/Sub-Verteilung ────────────────────────────────────────────────

  function deliverPresence(event: PresenceEvent): void {
    for (const connection of registry.all()) {
      if (!connection.subscriptions.has(event.userId)) continue;
      send(connection, {
        type: 'presence.updated',
        entry: {
          userId: event.userId,
          status: event.status,
          lastSeenAt: event.lastSeenAt,
        },
      });
    }
  }

  /**
   * Verteilung der Gateway-Ereignisse an lokale Verbindungen.
   * Nachrichten werden nur an Verbindungen des adressierten Geräts gesendet
   * (das Envelope ist gerätespezifisch); Typing/Lesestand erhalten alle
   * Verbindungen, die die Konversation abonniert haben.
   */
  function deliverGatewayEvent(event: GatewayEvent): void {
    switch (event.type) {
      case 'message-delivery': {
        app.log.debug(
          { payloads: event.payloads.length, totalConnections: registry.size },
          'message-delivery eingehend',
        );
        for (const payload of event.payloads) {
          const targets = registry.connectionsForDevice(payload.deviceId);
          app.log.debug(
            { deviceId: payload.deviceId, targets: targets.length },
            'message-delivery pro Gerät',
          );
          for (const connection of targets) {
            send(connection, {
              type: 'msg.new',
              conversationId: payload.conversationId,
              message: payload.message,
            });
          }
        }
        return;
      }
      case 'typing': {
        app.log.debug(
          {
            conversationId: event.conversationId,
            userId: event.userId,
            state: event.state,
            totalConnections: registry.size,
          },
          'typing eingehend',
        );
        for (const connection of registry.all()) {
          if (connection.userId === event.userId) continue;
          if (!connection.conversationSubscriptions.has(event.conversationId)) continue;
          send(connection, {
            type: 'typing',
            conversationId: event.conversationId,
            userId: event.userId,
            state: event.state,
          });
        }
        return;
      }
      case 'read': {
        for (const connection of registry.all()) {
          if (connection.userId === event.userId) continue;
          if (!connection.conversationSubscriptions.has(event.conversationId)) continue;
          send(connection, {
            type: 'read.updated',
            conversationId: event.conversationId,
            userId: event.userId,
            messageSeq: event.messageSeq,
          });
        }
        return;
      }
      case 'conversation': {
        for (const connection of registry.all()) {
          if (!event.userIds.includes(connection.userId)) continue;
          if (event.variant === 'new') {
            send(connection, { type: 'conversation.new', conversation: event.conversation });
          } else {
            send(connection, {
              type: 'conversation.updated',
              conversation: event.conversation,
            });
          }
        }
        return;
      }
      case 'conversation.pins': {
        for (const connection of registry.all()) {
          if (!event.userIds.includes(connection.userId)) continue;
          send(connection, {
            type: 'conversation.pins.updated',
            conversationId: event.conversationId,
            messageId: event.messageId,
            pinned: event.pinned,
          });
        }
        return;
      }
      case 'call': {
        for (const connection of registry.all()) {
          if (!event.userIds.includes(connection.userId)) continue;
          if (event.excludeDeviceId && connection.deviceId === event.excludeDeviceId) continue;
          send(connection, {
            type: event.variant === 'invite' ? 'call.invite' : 'call.updated',
            call: event.call,
          });
        }
        return;
      }
      case 'call-ended': {
        for (const connection of registry.all()) {
          if (!event.userIds.includes(connection.userId)) continue;
          if (event.excludeDeviceId && connection.deviceId === event.excludeDeviceId) continue;
          send(connection, {
            type: 'call.ended',
            callId: event.callId,
            reason: event.reason,
          });
        }
        return;
      }
      case 'device': {
        for (const connection of registry.all()) {
          if (!event.userIds.includes(connection.userId)) continue;
          if (event.excludeDeviceId && connection.deviceId === event.excludeDeviceId) continue;
          send(connection, {
            type: 'device.new',
            deviceId: event.deviceId,
            name: event.name,
            platform: event.platform,
            at: event.at,
          });
        }
        return;
      }
    }
  }

  function closeRevokedSessions(sessionIds: string[]): void {
    for (const sessionId of sessionIds) {
      for (const connection of registry.connectionsForSession(sessionId)) {
        send(connection, {
          type: 'error',
          code: 'session_revoked',
          message: 'Sitzung wurde beendet.',
        });
        try {
          connection.socket.close(WsCloseCodes.FORBIDDEN, 'Sitzung beendet');
        } catch {
          // bereits geschlossen
        }
      }
    }
  }
}

// ── Helfer ────────────────────────────────────────────────────────────────

function readTicket(request: FastifyRequest): string | null {
  try {
    const url = new URL(request.url, 'http://placeholder');
    const ticket = url.searchParams.get('ticket');
    return ticket && ticket.length > 0 ? ticket : null;
  } catch {
    return null;
  }
}

function parseTicket(raw: string): WsTicketPayload | null {
  try {
    const parsed = JSON.parse(raw) as Partial<WsTicketPayload>;
    if (typeof parsed.userId !== 'string' || typeof parsed.sessionId !== 'string') return null;
    return {
      userId: parsed.userId,
      deviceId: typeof parsed.deviceId === 'string' ? parsed.deviceId : null,
      sessionId: parsed.sessionId,
    };
  } catch {
    return null;
  }
}

function send(connection: WsConnection, message: WsServerMessage): void {
  if (connection.closed || connection.socket.readyState !== connection.socket.OPEN) return;
  try {
    connection.socket.send(JSON.stringify(message));
  } catch {
    closeQuietly(connection, 'send_failed');
  }
}

function closeQuietly(connection: WsConnection, reason: string): void {
  try {
    connection.socket.close(WsCloseCodes.SERVER_ERROR, reason);
  } catch {
    // bereits geschlossen
  }
}
