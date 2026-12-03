import { WebSocket } from 'ws';

/**
 * Test-Helfer für WebSocket-Verbindungen: puffert eintreffende Nachrichten,
 * damit `next(predicate)` auch dann funktioniert, wenn die erwartete Nachricht
 * vor dem Aufruf angekommen ist.
 *
 * Eingehende Nachrichten werden bewusst locker typisiert (`any`) — der Helfer
 * prüft sie generisch per Predicate.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

const DEFAULT_TIMEOUT_MS = 15_000;

export interface NextRetryOptions {
  timeoutMs?: number;
  /** Anzahl Versuche inkl. Erstversuch (Default: 2). */
  attempts?: number;
  label?: string;
  /** Wird vor jedem Retry aufgerufen (z. B. Event erneut auslösen). */
  onRetry?: (attempt: number) => void;
}

export class SocketProbe {
  readonly #socket: WebSocket;
  readonly #buffer: Array<Record<string, any>> = [];
  #waiters: Array<{
    predicate: (msg: Record<string, any>) => boolean;
    resolve: (msg: Record<string, any>) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on('message', (data) => {
      let parsed: Record<string, any>;
      try {
        parsed = JSON.parse(data.toString()) as Record<string, any>;
      } catch {
        return;
      }
      const waiterIndex = this.#waiters.findIndex((waiter) => waiter.predicate(parsed));
      if (waiterIndex >= 0) {
        const waiter = this.#waiters.splice(waiterIndex, 1)[0]!;
        clearTimeout(waiter.timer);
        waiter.resolve(parsed);
      } else {
        this.#buffer.push(parsed);
      }
    });
  }

  static async open(url: string): Promise<SocketProbe> {
    const socket = new WebSocket(url);
    const probe = new SocketProbe(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', (error) => reject(error));
    });
    return probe;
  }

  next(
    predicate: (msg: Record<string, any>) => boolean,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    label = 'WS-Nachricht',
  ): Promise<Record<string, any>> {
    const bufferedIndex = this.#buffer.findIndex(predicate);
    if (bufferedIndex >= 0) {
      return Promise.resolve(this.#buffer.splice(bufferedIndex, 1)[0]!);
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.#waiters = this.#waiters.filter((entry) => entry !== waiter);
          reject(new Error(`Timeout: erwartete ${label} kam nicht an`));
        }, timeoutMs),
      };
      this.#waiters.push(waiter);
    });
  }

  /**
   * Wartet mit begrenztem Retry. `onRetry` kann das erwartete Event erneut
   * auslösen, falls es vor dem Abonnieren eingetroffen ist (verlorener
   * Presence-Broadcast) — dadurch bleibt die Assertion unverändert.
   */
  async nextWithRetry(
    predicate: (msg: Record<string, any>) => boolean,
    options: NextRetryOptions = {},
  ): Promise<Record<string, any>> {
    const attempts = Math.max(1, options.attempts ?? 2);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const label = options.label ?? 'WS-Nachricht';
    let lastError: Error = new Error(`Timeout: erwartete ${label} kam nicht an`);

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await this.next(predicate, timeoutMs, label);
      } catch (error) {
        lastError =
          error instanceof Error ? error : new Error(`Timeout: erwartete ${label} kam nicht an`);
        if (attempt < attempts) options.onRetry?.(attempt);
      }
    }
    throw lastError;
  }

  send(message: Record<string, unknown>): void {
    this.#socket.send(JSON.stringify(message));
  }

  close(): void {
    this.#socket.close();
  }

  get raw(): WebSocket {
    return this.#socket;
  }
}

/** Öffnet eine Verbindung und liefert nur den Schließcode (für Fehlerfälle). */
export async function openSocketRaw(url: string): Promise<{ closed: Promise<number> }> {
  const socket = new WebSocket(url);
  const closed = new Promise<number>((resolve) => {
    socket.on('close', (code) => resolve(code));
    socket.on('error', () => resolve(-1));
  });
  return { closed };
}
