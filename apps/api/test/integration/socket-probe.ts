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
    timeoutMs = 5_000,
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
