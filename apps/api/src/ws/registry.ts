import type { WebSocket } from 'ws';

export interface WsConnection {
  readonly id: string;
  readonly socket: WebSocket;
  readonly userId: string;
  readonly deviceId: string | null;
  readonly sessionId: string;
  /** Nutzer-IDs, deren Präsenz dieser Client live sehen möchte. */
  readonly subscriptions: Set<string>;
  /** Konversationen, für die Live-Push (msg.new, typing, read) zugestellt wird. */
  readonly conversationSubscriptions: Set<string>;
  alive: boolean;
  closed: boolean;
  /** simplem Token-Bucket für eingehende Nachrichten */
  messageBudget: number;
  budgetRefilledAt: number;
}

const MESSAGE_BUDGET = 60;
const BUDGET_REFILL_MS = 10_000;

export function createWsConnection(input: {
  socket: WebSocket;
  userId: string;
  deviceId: string | null;
  sessionId: string;
}): WsConnection {
  return {
    id: input.sessionId + ':' + Math.random().toString(36).slice(2),
    socket: input.socket,
    userId: input.userId,
    deviceId: input.deviceId,
    sessionId: input.sessionId,
    subscriptions: new Set<string>(),
    conversationSubscriptions: new Set<string>(),
    alive: true,
    closed: false,
    messageBudget: MESSAGE_BUDGET,
    budgetRefilledAt: Date.now(),
  };
}

/** Verbraucht ein Nachrichten-Budget; false = Limit überschritten. */
export function consumeBudget(connection: WsConnection, now = Date.now()): boolean {
  if (now - connection.budgetRefilledAt >= BUDGET_REFILL_MS) {
    connection.messageBudget = MESSAGE_BUDGET;
    connection.budgetRefilledAt = now;
  }
  if (connection.messageBudget <= 0) return false;
  connection.messageBudget -= 1;
  return true;
}

export class ConnectionRegistry {
  readonly #byUser = new Map<string, Set<WsConnection>>();
  readonly #bySession = new Map<string, Set<WsConnection>>();
  readonly #byDevice = new Map<string, Set<WsConnection>>();

  add(connection: WsConnection): void {
    addTo(this.#byUser, connection.userId, connection);
    addTo(this.#bySession, connection.sessionId, connection);
    if (connection.deviceId) addTo(this.#byDevice, connection.deviceId, connection);
  }

  remove(connection: WsConnection): void {
    removeFrom(this.#byUser, connection.userId, connection);
    removeFrom(this.#bySession, connection.sessionId, connection);
    if (connection.deviceId) removeFrom(this.#byDevice, connection.deviceId, connection);
  }

  /** true, wenn dies die letzte Verbindung des Nutzers war. */
  isLastConnectionForUser(connection: WsConnection): boolean {
    const forUser = this.#byUser.get(connection.userId);
    return !forUser || forUser.size === 0;
  }

  countForUser(userId: string): number {
    return this.#byUser.get(userId)?.size ?? 0;
  }

  connectionsForUser(userId: string): WsConnection[] {
    return [...(this.#byUser.get(userId) ?? [])];
  }

  connectionsForSession(sessionId: string): WsConnection[] {
    return [...(this.#bySession.get(sessionId) ?? [])];
  }

  /** Verbindungen eines bestimmten Geräts (Ziel für msg.new). */
  connectionsForDevice(deviceId: string): WsConnection[] {
    return [...(this.#byDevice.get(deviceId) ?? [])];
  }

  all(): WsConnection[] {
    const result: WsConnection[] = [];
    for (const set of this.#byUser.values()) {
      for (const connection of set) result.push(connection);
    }
    return result;
  }

  get size(): number {
    return this.all().length;
  }
}

function addTo(
  map: Map<string, Set<WsConnection>>,
  key: string,
  connection: WsConnection,
): void {
  const set = map.get(key) ?? new Set<WsConnection>();
  set.add(connection);
  map.set(key, set);
}

function removeFrom(
  map: Map<string, Set<WsConnection>>,
  key: string,
  connection: WsConnection,
): void {
  const set = map.get(key);
  if (!set) return;
  set.delete(connection);
  if (set.size === 0) map.delete(key);
}
