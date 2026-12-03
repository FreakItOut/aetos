import {
  WS_PROTOCOL_VERSION,
  wsClientMessageSchema,
  wsServerMessageSchema,
  type PresenceStatus,
  type WsClientMessage,
  type WsServerMessage,
} from '@nexus/protocol';
import type { ApiClient } from './api';

export type SocketStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface ChatSocketOptions {
  api: ApiClient;
  wsUrl?: string;
  /** Nutzer-IDs, deren Präsenz wir live erhalten möchten. */
  subscriptions?: string[];
  /** Letzter gewünschter eigener Status (wird nach Reconnect erneut gesetzt). */
  presence?: Exclude<PresenceStatus, 'offline'>;
  heartbeatMs?: number;
  maxBackoffMs?: number;
  onMessage?: (message: WsServerMessage) => void;
  onStatus?: (status: SocketStatus) => void;
}

/**
 * Reconnect-fähiger WebSocket-Client.
 * Ablauf: kurzlebiges Ticket über REST holen → verbinden → `hello` abwarten →
 * Subscriptions/Präsenz setzen. Bei Abbruch: exponentielles Backoff mit Jitter.
 */
export class ChatSocket {
  readonly #api: ApiClient;
  readonly #wsUrlOverride: string | undefined;
  readonly #heartbeatMs: number;
  readonly #maxBackoffMs: number;
  #onMessage: ((message: WsServerMessage) => void) | null;
  #onStatus: ((status: SocketStatus) => void) | null;

  #socket: WebSocket | null = null;
  #status: SocketStatus = 'idle';
  #attempt = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  #closedByUser = false;
  #subscriptions = new Set<string>();
  /** Abonnierte Konversationen (für Push-Events); nach Reconnect erneut senden. */
  #conversationIds = new Set<string>();
  #presence: Exclude<PresenceStatus, 'offline'> = 'online';

  constructor(options: ChatSocketOptions) {
    this.#api = options.api;
    this.#wsUrlOverride = options.wsUrl;
    this.#heartbeatMs = options.heartbeatMs ?? 25_000;
    this.#maxBackoffMs = options.maxBackoffMs ?? 15_000;
    this.#onMessage = options.onMessage ?? null;
    this.#onStatus = options.onStatus ?? null;
    for (const id of options.subscriptions ?? []) this.#subscriptions.add(id);
    if (options.presence) this.#presence = options.presence;
  }

  get status(): SocketStatus {
    return this.#status;
  }

  onMessage(handler: (message: WsServerMessage) => void): void {
    this.#onMessage = handler;
  }

  onStatus(handler: (status: SocketStatus) => void): void {
    this.#onStatus = handler;
  }

  connect(): void {
    this.#closedByUser = false;
    if (this.#status === 'connecting' || this.#status === 'open') return;
    void this.#open();
  }

  close(): void {
    this.#closedByUser = true;
    this.#clearTimers();
    const socket = this.#socket;
    this.#socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) {
        socket.close(1000, 'client closed');
      }
    }
    this.#setStatus('closed');
  }

  setPresence(status: Exclude<PresenceStatus, 'offline'>): void {
    this.#presence = status;
    this.#send({ type: 'presence.set', status });
  }

  /** Ersetzt die abonnierten Nutzer-IDs (Präsenz-Updates). */
  subscribe(userIds: string[]): void {
    this.#subscriptions = new Set(userIds);
    this.#sendSubscribe();
  }

  #sendSubscribe(): void {
    this.#send({ type: 'presence.subscribe', userIds: [...this.#subscriptions] });
  }

  /**
   * Abonniert Push-Events für Konversationen (`msg.new`, `typing`,
   * `read.updated`, `conversation.*`). Die Liste wird nach jedem Reconnect
   * automatisch erneut gesendet; `subscribeConversations([])` leert das Abo.
   */
  subscribeConversations(conversationIds: string[]): void {
    this.#conversationIds = new Set(conversationIds);
    this.#sendConversationSubscribe();
  }

  /** Ephemerer Tipp-Indikator (Throttling macht die UI selbst). */
  setTyping(conversationId: string, state: 'start' | 'stop'): void {
    this.#send({ type: 'typing', conversationId, state });
  }

  #sendConversationSubscribe(): void {
    this.#send({
      type: 'conversations.subscribe',
      conversationIds: [...this.#conversationIds],
    });
  }

  async #open(): Promise<void> {
    this.#setStatus(this.#attempt === 0 ? 'connecting' : 'reconnecting');
    try {
      const ticket = await this.#api.wsTicket();
      if (this.#closedByUser) return;
      const base = this.#wsUrlOverride ?? ticket.wsUrl;
      const url = `${base}${base.includes('?') ? '&' : '?'}ticket=${encodeURIComponent(ticket.ticket)}`;

      const socket = new WebSocket(url);
      this.#socket = socket;

      socket.onopen = () => {
        this.#attempt = 0;
        this.#setStatus('open');
        this.#sendSubscribe();
        this.#sendConversationSubscribe();
        this.#send({ type: 'presence.set', status: this.#presence });
        this.#heartbeatTimer = setInterval(() => {
          this.#send({ type: 'ping', t: Date.now() });
        }, this.#heartbeatMs);
      };

      socket.onmessage = (event) => {
        let raw: unknown;
        try {
          raw = JSON.parse(typeof event.data === 'string' ? event.data : '');
        } catch {
          return;
        }
        const parsed = wsServerMessageSchema.safeParse(raw);
        if (!parsed.success) return;
        if (parsed.data.type === 'hello' && parsed.data.protocol !== WS_PROTOCOL_VERSION) {
          console.warn(
            `[nexus] Server spricht WS-Protokoll ${parsed.data.protocol}, Client ${WS_PROTOCOL_VERSION}.`,
          );
        }
        this.#onMessage?.(parsed.data);
      };

      socket.onclose = () => {
        this.#clearHeartbeat();
        this.#socket = null;
        if (!this.#closedByUser) this.#scheduleReconnect();
      };

      socket.onerror = () => {
        // onclose folgt; dort wird der Reconnect geplant.
      };
    } catch (error) {
      if (this.#closedByUser) return;
      console.warn('[nexus] WS-Verbindung fehlgeschlagen:', error);
      this.#scheduleReconnect();
    }
  }

  #scheduleReconnect(): void {
    if (this.#closedByUser || this.#reconnectTimer) return;
    this.#setStatus('reconnecting');
    const backoff = Math.min(this.#maxBackoffMs, 500 * 2 ** this.#attempt);
    const delay = backoff + Math.random() * 250;
    this.#attempt += 1;
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      void this.#open();
    }, delay);
  }

  #send(message: WsClientMessage): boolean {
    const socket = this.#socket;
    if (!socket || socket.readyState !== socket.OPEN) return false;
    const parsed = wsClientMessageSchema.safeParse(message);
    if (!parsed.success) {
      console.warn('[nexus] ungültige WS-Nachricht verworfen:', message);
      return false;
    }
    socket.send(JSON.stringify(parsed.data));
    return true;
  }

  #setStatus(status: SocketStatus): void {
    if (this.#status === status) return;
    this.#status = status;
    this.#onStatus?.(status);
  }

  #clearHeartbeat(): void {
    if (this.#heartbeatTimer) {
      clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = null;
    }
  }

  #clearTimers(): void {
    this.#clearHeartbeat();
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
  }
}
