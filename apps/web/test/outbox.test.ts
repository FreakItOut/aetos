// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, MessageKind, SendMessageRequest } from '@nexus/protocol';
import {
  OUTBOX_BACKOFF_MS,
  OUTBOX_DB_NAME,
  OUTBOX_MAX_ATTEMPTS,
  backoffDelayMs,
  classifySendError,
  clearOutbox,
  deleteOutboxEntry,
  getOutboxEntry,
  hasEarlierPendingEntry,
  listOutboxEntries,
  nextOutboxTimestamp,
  outboxEntryRetryAt,
  putOutboxEntry,
  resetOutboxStorageForTests,
  sortOutboxEntries,
  type OutboxEntry,
} from '../src/lib/outbox';
import {
  attemptOutboxEntry,
  claimOutboxClient,
  enqueueOutboxEntry,
  flushOutbox,
  releaseOutboxClient,
  resetOutboxRuntimeForTests,
  subscribeOutboxEvents,
} from '../src/lib/outboxQueue';

// ── Fixtures ───────────────────────────────────────────────────────────────

/** Ein „verschlüsselter" Request: nur Ciphertext-Felder, kein Klartext. */
function request(clientId: string, ciphertext = 'q2lwaGVydGV4dA'): SendMessageRequest {
  return {
    clientId: clientId as SendMessageRequest['clientId'],
    kind: 'text',
    envelopes: [
      {
        recipientDeviceId: '11111111-1111-4111-8111-111111111111',
        header: 'aGVhZGVy',
        ciphertext,
      },
    ],
  };
}

function entry(
  clientId: string,
  conversationId = 'conv-1',
  createdAt = '2026-12-06T10:00:00.000Z',
  overrides: Partial<OutboxEntry> = {},
): OutboxEntry {
  return {
    clientId,
    conversationId,
    payload: { kind: 'text', requests: [request(clientId)] },
    createdAt,
    attempts: 0,
    lastError: null,
    lastAttemptAt: null,
    ...overrides,
  };
}

function serverMessage(id: string): ChatMessage {
  return {
    id,
    seq: 7,
    conversationId: 'conv-1',
    senderUserId: '22222222-2222-4222-8222-222222222222',
    senderDeviceId: '33333333-3333-4333-8333-333333333333',
    kind: 'text',
    replyToMessageId: null,
    threadRootId: null,
    createdAt: '2026-12-06T10:00:01.000Z',
    editedAt: null,
    attachmentIds: [],
    envelope: null,
  };
}

/** Liest den rohen IndexedDB-Inhalt (nicht über die Outbox-Helfer). */
async function readRawStore(): Promise<unknown[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(OUTBOX_DB_NAME);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const tx = db.transaction('entries', 'readonly');
  const store = tx.objectStore('entries');
  const all = await new Promise<unknown[]>((resolve, reject) => {
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result as unknown[]);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return all;
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  resetOutboxStorageForTests();
  resetOutboxRuntimeForTests();
});

afterEach(() => {
  resetOutboxStorageForTests();
  resetOutboxRuntimeForTests();
  vi.useRealTimers();
});

// ── Persistenz ─────────────────────────────────────────────────────────────

describe('Outbox-Persistenz', () => {
  it('speichert ausschließlich Ciphertext/Envelopes, niemals Klartext', async () => {
    await putOutboxEntry(entry('c1'));

    const raw = await readRawStore();
    expect(raw).toHaveLength(1);
    const serialized = JSON.stringify(raw);
    // Der Ciphertext ist da …
    expect(serialized).toContain('q2lwaGVydGV4dA');
    // … der Klartext (Payload-Body/„Hallo") nicht.
    expect(serialized).not.toContain('Hallo');
    expect(Object.keys(raw[0] as Record<string, unknown>).sort()).toEqual([
      'attempts',
      'clientId',
      'conversationId',
      'createdAt',
      'lastAttemptAt',
      'lastError',
      'payload',
    ]);
  });

  it('überlebt einen Neustart (neues Lese-Backend, gleiche IndexedDB)', async () => {
    await enqueueOutboxEntry(entry('c1'));
    resetOutboxStorageForTests(); // „Reload": In-Memory-Cache weg, DB bleibt

    const entries = await listOutboxEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.clientId).toBe('c1');
    expect(entries[0]?.payload.requests[0]?.envelopes[0]?.ciphertext).toBe('q2lwaGVydGV4dA');
  });

  it('ignoriert korrupte Datensätze statt zu werfen', async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const open = indexedDB.open(OUTBOX_DB_NAME, 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('entries', { keyPath: 'clientId' });
      };
      open.onsuccess = () => resolve(open.result);
    });
    await new Promise<void>((resolve) => {
      const tx = db.transaction('entries', 'readwrite');
      tx.objectStore('entries').put({ clientId: 'kaputt', conversationId: 7 });
      tx.oncomplete = () => resolve();
    });
    db.close();

    expect(await listOutboxEntries()).toEqual([]);
  });

  it('sortiert nach createdAt (Reihenfolge bleibt stabil)', () => {
    const ordered = sortOutboxEntries([
      entry('b', 'conv-1', '2026-12-06T10:00:02.000Z'),
      entry('a', 'conv-1', '2026-12-06T10:00:01.000Z'),
      entry('c', 'conv-1', '2026-12-06T10:00:03.000Z'),
    ]);
    expect(ordered.map((item) => item.clientId)).toEqual(['a', 'b', 'c']);
  });

  it('erkennt eine ältere offene Nachricht (kein Überholen)', () => {
    const older = entry('a', 'conv-1', '2026-12-06T10:00:01.000Z');
    const newer = entry('b', 'conv-1', '2026-12-06T10:00:02.000Z');
    const other = entry('c', 'conv-2', '2026-12-06T09:00:00.000Z');
    const list = [older, newer, other];

    expect(hasEarlierPendingEntry(newer, list)).toBe(true);
    expect(hasEarlierPendingEntry(older, list)).toBe(false);
    expect(hasEarlierPendingEntry(newer, [other])).toBe(false);

    // Erschöpfte Einträge blockieren nicht mehr (manueller Retry möglich).
    const exhausted: OutboxEntry = { ...older, attempts: OUTBOX_MAX_ATTEMPTS };
    expect(hasEarlierPendingEntry(newer, [exhausted, newer])).toBe(false);

    // Reaktionen/Edits sind keine Timeline-Nachrichten → nie blockierend.
    const reaction: OutboxEntry = {
      ...older,
      payload: { kind: 'control' satisfies MessageKind, requests: [request('r1')] },
    };
    expect(hasEarlierPendingEntry(reaction, [reaction, newer])).toBe(false);
  });

  it('monotone Zeitstempel für Sende-Reihenfolge', () => {
    const first = nextOutboxTimestamp();
    const second = nextOutboxTimestamp();
    expect(Date.parse(second)).toBeGreaterThan(Date.parse(first));
  });
});

// ── Fehlerklassifikation & Backoff ─────────────────────────────────────────

describe('Fehlerklassifikation', () => {
  it('Netz/5xx/429/401 sind transient', () => {
    expect(classifySendError(new TypeError('Failed to fetch'))).toBe('transient');
    expect(classifySendError({ status: 0 })).toBe('transient');
    expect(classifySendError({ status: 500 })).toBe('transient');
    expect(classifySendError({ status: 503 })).toBe('transient');
    expect(classifySendError({ status: 429 })).toBe('transient');
    expect(classifySendError({ status: 401 })).toBe('transient');
    expect(classifySendError({ status: 408 })).toBe('transient');
  });

  it('403/404/400 sind endgültig', () => {
    expect(classifySendError({ status: 403, code: 'forbidden' })).toBe('terminal');
    expect(classifySendError({ status: 404, code: 'not_found' })).toBe('terminal');
    expect(classifySendError({ status: 400, code: 'validation' })).toBe('terminal');
    expect(classifySendError({ status: 422 })).toBe('terminal');
  });
});

describe('Backoff', () => {
  it('folgt 5s/15s/60s/5min und bleibt bei 5min', () => {
    expect(OUTBOX_BACKOFF_MS).toEqual([5_000, 15_000, 60_000, 300_000]);
    expect(backoffDelayMs(1)).toBe(5_000);
    expect(backoffDelayMs(2)).toBe(15_000);
    expect(backoffDelayMs(3)).toBe(60_000);
    expect(backoffDelayMs(4)).toBe(300_000);
    expect(backoffDelayMs(9)).toBe(300_000);
  });

  it('berechnet den Retry-Zeitpunkt aus lastAttemptAt + Backoff', () => {
    const base = Date.parse('2026-12-06T10:00:00.000Z');
    expect(outboxEntryRetryAt(entry('c1'))).toBe(0); // noch kein Versuch
    expect(
      outboxEntryRetryAt(
        entry('c1', 'conv-1', undefined, {
          attempts: 2,
          lastAttemptAt: new Date(base).toISOString(),
        }),
      ),
    ).toBe(base + 15_000);
  });
});

// ── Sendeversuche ──────────────────────────────────────────────────────────

describe('Sendeversuch', () => {
  it('Erfolg entfernt den Eintrag', async () => {
    const sent = entry('c1');
    await enqueueOutboxEntry(sent);
    const transport = { sendMessage: vi.fn(async () => serverMessage('m1')) };

    const result = await attemptOutboxEntry(sent, { transport });

    expect(result.outcome).toBe('sent');
    expect(transport.sendMessage).toHaveBeenCalledWith('conv-1', sent.payload.requests[0]);
    expect(await getOutboxEntry('c1')).toBeNull();
    expect(await listOutboxEntries()).toEqual([]);
  });

  it('Netzfehler behält den Eintrag und zählt den Versuch', async () => {
    const pending = entry('c1');
    await enqueueOutboxEntry(pending);
    const networkError = Object.assign(new Error('Server nicht erreichbar.'), {
      status: 0,
      code: 'network_error',
    });
    const transport = {
      sendMessage: vi.fn(async () => {
        throw networkError;
      }),
    };

    const result = await attemptOutboxEntry(pending, {
      transport,
      now: Date.parse('2026-12-06T10:00:05.000Z'),
    });

    expect(result.outcome).toBe('retry');
    // Der ursprüngliche Fehler bleibt für Sonderfälle (Stale-Epoch) erhalten,
    // wird aber NICHT an die UI veröffentlicht (kein Klartext/Stack im Event).
    expect(result.cause).toBe(networkError);
    const stored = await getOutboxEntry('c1');
    expect(stored).not.toBeNull();
    expect(stored?.attempts).toBe(1);
    expect(stored?.lastError).toContain('nicht erreichbar');
    expect(stored?.lastAttemptAt).toBe('2026-12-06T10:00:05.000Z');
  });

  it('5xx behält den Eintrag', async () => {
    const pending = entry('c1');
    await enqueueOutboxEntry(pending);
    const result = await attemptOutboxEntry(pending, {
      transport: {
        sendMessage: async () => {
          throw Object.assign(new Error('Interner Fehler'), { status: 500 });
        },
      },
    });
    expect(result.outcome).toBe('retry');
    expect(await getOutboxEntry('c1')).not.toBeNull();
  });

  it('4xx ist endgültig: Eintrag wird entfernt, Fehler gemeldet', async () => {
    const pending = entry('c1');
    await enqueueOutboxEntry(pending);
    const result = await attemptOutboxEntry(pending, {
      transport: {
        sendMessage: async () => {
          throw Object.assign(new Error('Kein Zugriff'), { status: 403 });
        },
      },
    });
    expect(result.outcome).toBe('terminal');
    expect(result.error).toContain('Kein Zugriff');
    expect(await listOutboxEntries()).toEqual([]);
  });

  it('max. 10 Versuche, danach „exhausted"', async () => {
    const transport = {
      sendMessage: async () => {
        throw Object.assign(new Error('offline'), { status: 0 });
      },
    };
    let current = entry('c1');
    for (let attempt = 1; attempt <= OUTBOX_MAX_ATTEMPTS; attempt += 1) {
      const result = await attemptOutboxEntry(current, { transport });
      const stored = await getOutboxEntry('c1');
      expect(stored).not.toBeNull();
      current = stored!;
      if (attempt < OUTBOX_MAX_ATTEMPTS) {
        expect(result.outcome).toBe('retry');
      } else {
        expect(result.outcome).toBe('exhausted');
      }
    }
    expect(current.attempts).toBe(OUTBOX_MAX_ATTEMPTS);
  });

  it('Control-Einträge (ohne Timeline-Nachricht) werden nach der Grenze verworfen', async () => {
    const control: OutboxEntry = {
      ...entry('k1'),
      payload: { kind: 'control', requests: [request('k1')] },
      attempts: OUTBOX_MAX_ATTEMPTS - 1,
    };
    await enqueueOutboxEntry(control);

    const result = await attemptOutboxEntry(control, {
      transport: {
        sendMessage: async () => {
          throw Object.assign(new Error('offline'), { status: 0 });
        },
      },
    });

    expect(result.outcome).toBe('exhausted');
    // Kein manueller Retry möglich → kein toter Eintrag bleibt liegen.
    expect(await listOutboxEntries()).toEqual([]);
  });

  it('Dedupe: ein clientId ist nie gleichzeitig in Bearbeitung', () => {
    expect(claimOutboxClient('c1')).toBe(true);
    expect(claimOutboxClient('c1')).toBe(false);
    releaseOutboxClient('c1');
    expect(claimOutboxClient('c1')).toBe(true);
    releaseOutboxClient('c1');
  });
});

// ── Abarbeitung / Reihenfolge ──────────────────────────────────────────────

describe('Outbox-Abarbeitung', () => {
  it('sendet sequenziell in Reihenfolge (FIFO pro Konversation)', async () => {
    await enqueueOutboxEntry(entry('c1', 'conv-1', '2026-12-06T10:00:01.000Z'));
    await enqueueOutboxEntry(entry('c2', 'conv-1', '2026-12-06T10:00:02.000Z'));
    await enqueueOutboxEntry(entry('c3', 'conv-1', '2026-12-06T10:00:03.000Z'));

    const order: string[] = [];
    const transport = {
      sendMessage: vi.fn(async (_conv: string, req: SendMessageRequest) => {
        order.push(req.clientId);
        return serverMessage(`m-${req.clientId}`);
      }),
    };

    await flushOutbox({ transport });

    expect(order).toEqual(['c1', 'c2', 'c3']);
    expect(await listOutboxEntries()).toEqual([]);
  });

  it('Fehler blockiert spätere Nachrichten derselben Konversation (keine Lücke)', async () => {
    await enqueueOutboxEntry(entry('c1', 'conv-1', '2026-12-06T10:00:01.000Z'));
    await enqueueOutboxEntry(entry('c2', 'conv-1', '2026-12-06T10:00:02.000Z'));

    const sent: string[] = [];
    const transport = {
      sendMessage: vi.fn(async (_conv: string, req: SendMessageRequest) => {
        if (req.clientId === 'c1') {
          throw Object.assign(new Error('offline'), { status: 0 });
        }
        sent.push(req.clientId);
        return serverMessage('m2');
      }),
    };

    await flushOutbox({ transport });

    expect(sent).toEqual([]); // c2 wurde NICHT vor c1 gesendet
    expect(await getOutboxEntry('c1')).not.toBeNull();
    expect(await getOutboxEntry('c2')).not.toBeNull();
  });

  it('anderer Konversation läuft trotzdem', async () => {
    await enqueueOutboxEntry(entry('c1', 'conv-1', '2026-12-06T10:00:01.000Z'));
    await enqueueOutboxEntry(entry('c2', 'conv-2', '2026-12-06T10:00:02.000Z'));

    const sent: string[] = [];
    const transport = {
      sendMessage: vi.fn(async (_conv: string, req: SendMessageRequest) => {
        if (req.clientId === 'c1') throw Object.assign(new Error('offline'), { status: 0 });
        sent.push(req.clientId);
        return serverMessage('m2');
      }),
    };

    await flushOutbox({ transport });
    expect(sent).toEqual(['c2']);
  });

  it('respektiert den Backoff (kein Versuch vor Ablauf)', async () => {
    const base = Date.parse('2026-12-06T10:00:00.000Z');
    await enqueueOutboxEntry(
      entry('c1', 'conv-1', '2026-12-06T10:00:00.000Z', {
        attempts: 1,
        lastAttemptAt: new Date(base).toISOString(),
      }),
    );
    const transport = { sendMessage: vi.fn(async () => serverMessage('m1')) };

    // 4s nach dem letzten Versuch: Backoff (5s) noch nicht abgelaufen.
    await flushOutbox({ transport, now: base + 4_000 });
    expect(transport.sendMessage).not.toHaveBeenCalled();

    // 5s: fällig.
    await flushOutbox({ transport, now: base + 5_000 });
    expect(transport.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('„Jetzt senden" (force) ignoriert Backoff und startet mit frischem Versuchsbudget', async () => {
    await enqueueOutboxEntry(
      entry('c1', 'conv-1', '2026-12-06T10:00:00.000Z', {
        attempts: OUTBOX_MAX_ATTEMPTS,
        lastAttemptAt: new Date().toISOString(),
      }),
    );
    const transport = { sendMessage: vi.fn(async () => serverMessage('m1')) };

    await flushOutbox({ transport, force: true });

    expect(transport.sendMessage).toHaveBeenCalledTimes(1);
    expect(await listOutboxEntries()).toEqual([]);
  });

  it('reconnect (ignoreBackoff) übergeht den Backoff, behält aber die Grenze', async () => {
    const base = Date.parse('2026-12-06T10:00:00.000Z');
    await enqueueOutboxEntry(
      entry('c1', 'conv-1', '2026-12-06T10:00:00.000Z', {
        attempts: OUTBOX_MAX_ATTEMPTS,
        lastAttemptAt: new Date(base).toISOString(),
      }),
    );
    const transport = { sendMessage: vi.fn(async () => serverMessage('m1')) };

    // Erschöpft bleibt erschöpft (max. 10 Versuche), auch beim Reconnect.
    await flushOutbox({ transport, now: base, ignoreBackoff: true });
    expect(transport.sendMessage).not.toHaveBeenCalled();
  });

  it('reconnect sendet trotz laufendem Backoff sofort', async () => {
    const base = Date.parse('2026-12-06T10:00:00.000Z');
    await enqueueOutboxEntry(
      entry('c1', 'conv-1', '2026-12-06T10:00:00.000Z', {
        attempts: 1,
        lastAttemptAt: new Date(base).toISOString(),
      }),
    );
    const transport = { sendMessage: vi.fn(async () => serverMessage('m1')) };

    await flushOutbox({ transport, now: base + 1_000, ignoreBackoff: true });

    expect(transport.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('schaft keinen zweiten Eintrag bei doppeltem Einfügen (clientId-Schlüssel)', async () => {
    await enqueueOutboxEntry(entry('c1'));
    await enqueueOutboxEntry(entry('c1'));
    expect(await listOutboxEntries()).toHaveLength(1);
  });

  it('meldet Ergebnisse an Abonnenten (sent/retry/terminal)', async () => {
    const events: string[] = [];
    const unsubscribe = subscribeOutboxEvents((event) =>
      events.push(`${event.outcome}:${event.clientId}`),
    );
    await enqueueOutboxEntry(entry('ok', 'conv-1', '2026-12-06T10:00:01.000Z'));
    await enqueueOutboxEntry(entry('bad', 'conv-1', '2026-12-06T10:00:02.000Z'));

    await flushOutbox({
      transport: {
        sendMessage: async (_conv, req) => {
          if (req.clientId === 'bad') throw Object.assign(new Error('verboten'), { status: 403 });
          return serverMessage('m1');
        },
      },
    });
    unsubscribe();

    expect(events).toEqual(['sent:ok', 'terminal:bad']);
  });

  it('axios-freier Reload: unerledigte Einträge werden beim nächsten Lauf gesendet', async () => {
    await enqueueOutboxEntry(entry('c1'));
    resetOutboxStorageForTests(); // „Reload"

    const transport = { sendMessage: vi.fn(async () => serverMessage('m1')) };
    await flushOutbox({ transport });

    expect(transport.sendMessage).toHaveBeenCalledTimes(1);
    expect(await listOutboxEntries()).toEqual([]);
  });
});

// ── Aufräumen ──────────────────────────────────────────────────────────────

describe('Aufräumen', () => {
  it('clearOutbox leert alles', async () => {
    await enqueueOutboxEntry(entry('c1'));
    await enqueueOutboxEntry(entry('c2'));
    await clearOutbox();
    expect(await listOutboxEntries()).toEqual([]);
  });

  it('deleteOutboxEntry entfernt gezielt', async () => {
    await enqueueOutboxEntry(entry('c1'));
    await enqueueOutboxEntry(entry('c2'));
    await deleteOutboxEntry('c1');
    expect((await listOutboxEntries()).map((item) => item.clientId)).toEqual(['c2']);
  });
});
