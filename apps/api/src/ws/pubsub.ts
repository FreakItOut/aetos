import type {
  CallSummary,
  ChatMessage,
  ConversationSummary,
  DevicePlatform,
} from '@nexus/protocol';
import { RedisChannels } from '../lib/channels';
import type { RedisClient } from '../redis';
import type { PresenceData } from '../services/presence-service';

export interface PresenceEvent extends PresenceData {
  userId: string;
}

export interface SessionRevokedEvent {
  sessionIds: string[];
}

/** Zustellung eines Nachrichten-Envelopes an ein bestimmtes Gerät. */
export interface MessageDeliveryPayload {
  deviceId: string;
  conversationId: string;
  message: ChatMessage;
}

/**
 * Ereignisse, die an WebSocket-Verbindungen zugestellt werden.
 * Hinweis: Alle Ereignisse enthalten **keine Nachrichteninhalte** — nur
 * Ciphertext-Envelopes bzw. Metadaten (Typing, Lesestand).
 */
export type GatewayEvent =
  | { type: 'message-delivery'; payloads: MessageDeliveryPayload[] }
  | { type: 'typing'; conversationId: string; userId: string; state: 'start' | 'stop' }
  | { type: 'read'; conversationId: string; userId: string; messageSeq: number }
  | {
      type: 'conversation';
      variant: 'new' | 'updated';
      conversation: ConversationSummary;
      userIds: string[];
    }
  | {
      type: 'conversation.pins';
      conversationId: string;
      messageId: string;
      pinned: boolean;
      userIds: string[];
    }
  | {
      type: 'call';
      variant: 'invite' | 'updated';
      call: CallSummary;
      /** Alle aktiven Mitglieder; die Zustellung filtert lokal nach Gerät. */
      userIds: string[];
      /** Initiator-Gerät bekommt kein Echo (andere Geräte des Nutzers schon). */
      excludeDeviceId: string | null;
    }
  | {
      type: 'call-ended';
      callId: string;
      reason: string;
      userIds: string[];
      excludeDeviceId: string | null;
    }
  | {
      /**
       * Sicherheits-Hinweis: Ein weiteres Gerät hat sich angemeldet.
       * Das neue Gerät selbst (`excludeDeviceId`) erhält kein Echo.
       */
      type: 'device';
      variant: 'new';
      deviceId: string;
      name: string;
      platform: DevicePlatform;
      at: string;
      userIds: string[];
      excludeDeviceId: string | null;
    };

interface EventBusHandlers {
  onPresence: (event: PresenceEvent) => void;
  onSessionRevoked: (event: SessionRevokedEvent) => void;
  onGatewayEvent: (event: GatewayEvent) => void;
}

interface Logger {
  error: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
}

/**
 * Verteilt Präsenz- und Revoke-Ereignisse über Redis Pub/Sub an alle
 * Gateway-Instanzen. Jeder Node liest dieselben Kanäle und filtert lokal.
 */
export class EventBus {
  #started = false;

  constructor(
    private readonly publisher: RedisClient,
    private readonly subscriber: RedisClient,
    private readonly log: Logger,
  ) {}

  async start(handlers: EventBusHandlers): Promise<void> {
    if (this.#started) return;
    await this.subscriber.subscribe(
      RedisChannels.presence,
      RedisChannels.sessionRevoked,
      RedisChannels.gateway,
    );
    this.subscriber.on('message', (channel: string, payload: string) => {
      try {
        if (channel === RedisChannels.presence) {
          const event = JSON.parse(payload) as PresenceEvent;
          if (typeof event.userId === 'string') handlers.onPresence(event);
        } else if (channel === RedisChannels.sessionRevoked) {
          const event = JSON.parse(payload) as SessionRevokedEvent;
          if (Array.isArray(event.sessionIds)) handlers.onSessionRevoked(event);
        } else if (channel === RedisChannels.gateway) {
          const event = JSON.parse(payload) as GatewayEvent;
          if (typeof event.type === 'string') handlers.onGatewayEvent(event);
        }
      } catch (error) {
        this.log.warn({ err: error, channel }, 'Pub/Sub-Nachricht konnte nicht gelesen werden');
      }
    });
    this.#started = true;
  }

  async publishPresence(event: PresenceEvent): Promise<void> {
    try {
      await this.publisher.publish(RedisChannels.presence, JSON.stringify(event));
    } catch (error) {
      this.log.error({ err: error }, 'Presence-Event konnte nicht publiziert werden');
    }
  }

  async publishSessionRevoked(sessionIds: string[]): Promise<void> {
    if (sessionIds.length === 0) return;
    try {
      await this.publisher.publish(
        RedisChannels.sessionRevoked,
        JSON.stringify({ sessionIds } satisfies SessionRevokedEvent),
      );
    } catch (error) {
      this.log.error({ err: error }, 'Revoke-Event konnte nicht publiziert werden');
    }
  }

  async publishGatewayEvent(event: GatewayEvent): Promise<void> {
    try {
      await this.publisher.publish(RedisChannels.gateway, JSON.stringify(event));
    } catch (error) {
      this.log.error(
        { err: error, type: event.type },
        'Gateway-Event konnte nicht publiziert werden',
      );
    }
  }

  async stop(): Promise<void> {
    if (!this.#started) return;
    this.subscriber.removeAllListeners('message');
    await this.subscriber.unsubscribe(
      RedisChannels.presence,
      RedisChannels.sessionRevoked,
      RedisChannels.gateway,
    );
    this.#started = false;
  }
}
