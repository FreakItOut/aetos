import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../src/api';
import { ChatSocket } from '../src/ws';

/** Minimaler WebSocket-Fake: zeichnet `send` auf, erlaubt onopen/onclose. */
class FakeWebSocket {
  static instances: FakeWebSocket[] = [];

  static get last(): FakeWebSocket {
    const instance = this.instances.at(-1);
    if (!instance) throw new Error('keine FakeWebSocket-Instanz');
    return instance;
  }

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readyState = 0;
  readonly url: string;
  readonly sent: string[] = [];

  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = this.CLOSED;
    this.onclose?.();
  }

  // ── Teststeuerung ────────────────────────────────────────────────────
  connect(): void {
    this.readyState = this.OPEN;
    this.onopen?.();
  }

  dropFromServer(): void {
    this.readyState = this.CLOSED;
    this.onclose?.();
  }

  jsonMessages(): Array<Record<string, unknown>> {
    return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
  }
}

function fakeApi(): ApiClient {
  return {
    wsTicket: async () => ({
      ticket: 'ticket-1',
      wsUrl: 'ws://test/ws',
      expiresAt: new Date().toISOString(),
    }),
  } as unknown as ApiClient;
}

const CONV_A = '11111111-1111-4111-8111-111111111111';
const CONV_B = '22222222-2222-4222-8222-222222222222';

async function openSocket(options: { maxBackoffMs?: number } = {}): Promise<ChatSocket> {
  const socket = new ChatSocket({ api: fakeApi(), maxBackoffMs: options.maxBackoffMs ?? 5 });
  socket.connect();
  await vi.advanceTimersByTimeAsync(0);
  FakeWebSocket.last.connect();
  return socket;
}

describe('ChatSocket Sende-Methoden', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('subscribeConversations sendet { type: "conversations.subscribe", conversationIds }', async () => {
    const socket = await openSocket();
    const ws = FakeWebSocket.last;
    ws.sent.length = 0; // initiale onopen-Nachrichten verwerfen

    socket.subscribeConversations([CONV_A, CONV_B]);

    expect(ws.jsonMessages().at(-1)).toEqual({
      type: 'conversations.subscribe',
      conversationIds: [CONV_A, CONV_B],
    });
  });

  it('subscribeConversations wird nach einem Reconnect automatisch erneut gesendet', async () => {
    const socket = await openSocket();
    const first = FakeWebSocket.last;
    socket.subscribeConversations([CONV_A, CONV_B]);

    // Verbindung vom Server getrennt → Reconnect mit Backoff
    first.dropFromServer();
    await vi.advanceTimersByTimeAsync(1_000);

    const second = FakeWebSocket.last;
    expect(second).not.toBe(first);
    second.sent.length = 0;
    second.connect(); // onopen

    expect(second.jsonMessages().find((m) => m['type'] === 'conversations.subscribe')).toEqual({
      type: 'conversations.subscribe',
      conversationIds: [CONV_A, CONV_B],
    });
  });

  it('setTyping sendet { type: "typing", conversationId, state }', async () => {
    const socket = await openSocket();
    const ws = FakeWebSocket.last;
    ws.sent.length = 0;

    socket.setTyping(CONV_A, 'start');
    socket.setTyping(CONV_A, 'stop');

    expect(ws.jsonMessages()).toEqual([
      { type: 'typing', conversationId: CONV_A, state: 'start' },
      { type: 'typing', conversationId: CONV_A, state: 'stop' },
    ]);
  });

  it('subscribeConversations([]) leert das Abo (auch nach Reconnect leere Liste)', async () => {
    const socket = await openSocket();
    const first = FakeWebSocket.last;

    socket.subscribeConversations([CONV_A]);
    socket.subscribeConversations([]);

    // sofortige leere Liste
    expect(first.jsonMessages().at(-1)).toEqual({
      type: 'conversations.subscribe',
      conversationIds: [],
    });

    // Reconnect → erneut leere Liste (Abo wirklich geleert)
    first.dropFromServer();
    await vi.advanceTimersByTimeAsync(1_000);
    const second = FakeWebSocket.last;
    second.sent.length = 0;
    second.connect();

    expect(second.jsonMessages().find((m) => m['type'] === 'conversations.subscribe')).toEqual({
      type: 'conversations.subscribe',
      conversationIds: [],
    });
  });

  it('ignoriert Senden vor dem Open (kein Fehler), sendet aber die gemerkte Liste beim Open', async () => {
    const socket = new ChatSocket({ api: fakeApi(), maxBackoffMs: 5 });
    socket.connect();
    await vi.advanceTimersByTimeAsync(0);

    // noch nicht geöffnet → subscribe wird gemerkt, aber nicht gesendet
    socket.subscribeConversations([CONV_A]);
    const ws = FakeWebSocket.last;
    expect(ws.sent).toHaveLength(0);

    ws.connect();
    const subscribe = ws.jsonMessages().find((m) => m['type'] === 'conversations.subscribe');
    expect(subscribe).toEqual({
      type: 'conversations.subscribe',
      conversationIds: [CONV_A],
    });
  });
});
