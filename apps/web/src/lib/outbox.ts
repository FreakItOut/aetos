/**
 * Persistente Offline-Outbox (E2EE-sicher).
 *
 * **Speicherformat:** Es werden ausschließlich *bereits verschlüsselte*
 * `SendMessageRequest`s (Envelopes/GroupEnvelope, base64url-Ciphertext)
 * gespeichert. Der Klartext (`OutgoingPayload`, z. B. der Nachrichtentext)
 * verlässt diesen Speicher nie — er lebt nur im React-State bzw. in
 * `pendingRef` der aktuellen Sitzung und ist nach einem Reload bewusst weg.
 *
 * Ein Eintrag ist die kleinste sendbare Einheit: `clientId` + Konversation +
 * 1–2 fertige Requests (bei Gruppen zuerst Key-Distribution, dann Inhalt).
 * Der Server dedupliziert über `clientId`, ein erneutes Senden erzeugt also
 * keine Doppel-Nachricht.
 */

import type { MessageKind, SendMessageRequest } from '@nexus/protocol';

export const OUTBOX_DB_NAME = 'nexus-outbox';
export const OUTBOX_DB_VERSION = 1;
export const OUTBOX_STORE = 'entries';

/** Nach so vielen fehlgeschlagenen Versuchen gilt ein Eintrag als „fehlgeschlagen". */
export const OUTBOX_MAX_ATTEMPTS = 10;

/**
 * Backoff-Stufen für automatische Wiederholungen (ms). Nach der letzten Stufe
 * bleibt es bei 5 Minuten, bis `OUTBOX_MAX_ATTEMPTS` erreicht ist.
 */
export const OUTBOX_BACKOFF_MS: readonly number[] = [5_000, 15_000, 60_000, 300_000];

/** Bereits verschlüsselter Inhalt eines Outbox-Eintrags. */
export interface OutboxPayload {
  /** Nur zur Status-/Anzeigezuordnung, enthält keinen Inhalt. */
  kind: MessageKind;
  /** Fertig verschlüsselte Requests in Sendereihenfolge. */
  requests: SendMessageRequest[];
}

export interface OutboxEntry {
  clientId: string;
  conversationId: string;
  /** Ciphertext/Envelopes — niemals Klartext. */
  payload: OutboxPayload;
  createdAt: string;
  attempts: number;
  lastError: string | null;
  /**
   * Zeitpunkt des letzten Sendeversuchs (ISO). Nötig, damit der Backoff auch
   * einen Reload überlebt; `null` = noch kein Versuch.
   */
  lastAttemptAt: string | null;
}

export type SendFailureKind = 'transient' | 'terminal';

export interface SendFailure {
  message: string;
  status: number | null;
  code: string | null;
}

// ── Fehlerklassifikation ───────────────────────────────────────────────────

function readField(error: unknown, field: 'status' | 'code' | 'message'): unknown {
  if (typeof error !== 'object' || error === null) return undefined;
  return (error as Record<string, unknown>)[field];
}

/**
 * Netzwerkfehler, 5xx, 408/429/401 → wiederholen.
 * Alle übrigen 4xx (403, 404, 400 …) → endgültig, wie bisher „Nicht gesendet".
 *
 * 401 wird wiederholt, weil der API-Client einen abgelaufenen Access-Token
 * selbst per Refresh ersetzt; erst wenn das fehlschlägt, ist die Session tot.
 */
export function classifySendError(error: unknown): SendFailureKind {
  const raw = readField(error, 'status');
  const status = typeof raw === 'number' ? raw : null;
  if (status === null) return 'transient'; // z. B. TypeError aus fetch
  if (status === 0 || status === 401 || status === 408 || status === 425 || status === 429) {
    return 'transient';
  }
  if (status >= 500) return 'transient';
  if (status >= 400) return 'terminal';
  return 'transient';
}

export function describeSendFailure(error: unknown): SendFailure {
  const messageField = readField(error, 'message');
  const codeField = readField(error, 'code');
  const statusField = readField(error, 'status');
  return {
    message:
      typeof messageField === 'string' && messageField !== ''
        ? messageField
        : 'Senden fehlgeschlagen.',
    status: typeof statusField === 'number' ? statusField : null,
    code: typeof codeField === 'string' ? codeField : null,
  };
}

// ── Backoff ────────────────────────────────────────────────────────────────

/** Wartezeit nach dem n-ten Fehlversuch (1-basiert), gedeckelt auf 5 Minuten. */
export function backoffDelayMs(attempts: number): number {
  const last = OUTBOX_BACKOFF_MS[OUTBOX_BACKOFF_MS.length - 1] ?? 300_000;
  const index = Math.min(Math.max(attempts, 1), OUTBOX_BACKOFF_MS.length) - 1;
  return OUTBOX_BACKOFF_MS[index] ?? last;
}

/** Frühester Zeitpunkt (ms) für den nächsten automatischen Versuch. */
export function outboxEntryRetryAt(entry: OutboxEntry): number {
  if (entry.lastAttemptAt === null) return 0;
  const started = Date.parse(entry.lastAttemptAt);
  if (!Number.isFinite(started)) return 0;
  return started + backoffDelayMs(entry.attempts);
}

export function isOutboxEntryExhausted(entry: OutboxEntry): boolean {
  return entry.attempts >= OUTBOX_MAX_ATTEMPTS;
}

/** Inhalt (Chat-Nachricht in der Timeline) — nur diese zählen für Anzeige/Reihenfolge. */
export function isOutboxContentEntry(entry: OutboxEntry): boolean {
  return entry.payload.kind === 'text' || entry.payload.kind === 'file';
}

export function compareOutboxEntries(a: OutboxEntry, b: OutboxEntry): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.clientId === b.clientId) return 0;
  return a.clientId < b.clientId ? -1 : 1;
}

export function sortOutboxEntries(list: readonly OutboxEntry[]): OutboxEntry[] {
  return [...list].sort(compareOutboxEntries);
}

/**
 * Gibt es in derselben Konversation einen älteren, noch nicht erschöpften
 * Eintrag? Dann darf `entry` nicht sofort gesendet werden (Reihenfolge!).
 */
export function hasEarlierPendingEntry(entry: OutboxEntry, list: readonly OutboxEntry[]): boolean {
  if (!isOutboxContentEntry(entry)) return false;
  return list.some(
    (item) =>
      item.clientId !== entry.clientId &&
      item.conversationId === entry.conversationId &&
      isOutboxContentEntry(item) &&
      !isOutboxEntryExhausted(item) &&
      compareOutboxEntries(item, entry) < 0,
  );
}

/**
 * Streng monotone Zeitstempel für Outbox-Einträge (und die zugehörige
 * optimistische Nachricht), damit die Sendereihenfolge auch bei mehreren
 * Nachrichten innerhalb derselben Millisekunde erhalten bleibt.
 */
let lastStamp = 0;
export function nextOutboxTimestamp(): string {
  const now = Date.now();
  lastStamp = Math.max(now, lastStamp + 1);
  return new Date(lastStamp).toISOString();
}

/** Nur für Tests: monotone Zeitstempel zurücksetzen. */
export function resetOutboxTimestampForTests(): void {
  lastStamp = 0;
}

// ── Persistenz (IndexedDB, mit In-Memory-Fallback) ─────────────────────────

function cloneEntry(entry: OutboxEntry): OutboxEntry {
  return JSON.parse(JSON.stringify(entry)) as OutboxEntry;
}

let memoryStore = new Map<string, OutboxEntry>();
let databasePromise: Promise<IDBDatabase | null> | null = null;

function getDatabase(): Promise<IDBDatabase | null> {
  if (databasePromise !== null) return databasePromise;
  if (typeof indexedDB === 'undefined') {
    databasePromise = Promise.resolve(null);
    return databasePromise;
  }
  databasePromise = new Promise<IDBDatabase | null>((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(OUTBOX_DB_NAME, OUTBOX_DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        const store = db.createObjectStore(OUTBOX_STORE, { keyPath: 'clientId' });
        store.createIndex('conversationId', 'conversationId', { unique: false });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return databasePromise;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Outbox-Request fehlgeschlagen.'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Outbox-Transaktion fehlgeschlagen.'));
    tx.onabort = () => reject(tx.error ?? new Error('Outbox-Transaktion abgebrochen.'));
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Defensive Prüfung: korrupte/fremde Datensätze werden ignoriert. */
function isOutboxEntry(value: unknown): value is OutboxEntry {
  if (!isRecord(value)) return false;
  if (typeof value['clientId'] !== 'string' || value['clientId'] === '') return false;
  if (typeof value['conversationId'] !== 'string' || value['conversationId'] === '') return false;
  if (typeof value['createdAt'] !== 'string') return false;
  if (typeof value['attempts'] !== 'number' || !Number.isFinite(value['attempts'])) return false;
  const lastError = value['lastError'];
  if (lastError !== null && typeof lastError !== 'string') return false;
  const lastAttemptAt = value['lastAttemptAt'];
  if (lastAttemptAt !== undefined && lastAttemptAt !== null && typeof lastAttemptAt !== 'string') {
    return false;
  }
  if (typeof value['kind'] === 'string' && Array.isArray(value['requests'])) return true; // Altform
  const payload = value['payload'];
  if (!isRecord(payload)) return false;
  if (typeof payload['kind'] !== 'string') return false;
  const requests = payload['requests'];
  if (!Array.isArray(requests) || requests.length === 0) return false;
  return requests.every((request) => isRecord(request) && typeof request['clientId'] === 'string');
}

function normalizeEntry(value: OutboxEntry): OutboxEntry {
  return {
    clientId: value.clientId,
    conversationId: value.conversationId,
    payload: value.payload,
    createdAt: value.createdAt,
    attempts: value.attempts,
    lastError: value.lastError ?? null,
    lastAttemptAt: value.lastAttemptAt ?? null,
  };
}

export async function putOutboxEntry(entry: OutboxEntry): Promise<void> {
  const stored = cloneEntry(entry);
  const db = await getDatabase();
  if (db === null) {
    memoryStore.set(entry.clientId, stored);
    return;
  }
  const tx = db.transaction(OUTBOX_STORE, 'readwrite');
  tx.objectStore(OUTBOX_STORE).put(stored);
  await transactionDone(tx);
}

export async function deleteOutboxEntry(clientId: string): Promise<void> {
  const db = await getDatabase();
  if (db === null) {
    memoryStore.delete(clientId);
    return;
  }
  const tx = db.transaction(OUTBOX_STORE, 'readwrite');
  tx.objectStore(OUTBOX_STORE).delete(clientId);
  await transactionDone(tx);
}

export async function getOutboxEntry(clientId: string): Promise<OutboxEntry | null> {
  const db = await getDatabase();
  if (db === null) {
    const found = memoryStore.get(clientId);
    return found === undefined ? null : cloneEntry(found);
  }
  const tx = db.transaction(OUTBOX_STORE, 'readonly');
  const raw = await requestToPromise(tx.objectStore(OUTBOX_STORE).get(clientId));
  await transactionDone(tx);
  if (!isOutboxEntry(raw)) return null;
  return normalizeEntry(raw);
}

export async function listOutboxEntries(conversationId?: string): Promise<OutboxEntry[]> {
  const db = await getDatabase();
  let all: unknown[];
  if (db === null) {
    all = [...memoryStore.values()];
  } else {
    const tx = db.transaction(OUTBOX_STORE, 'readonly');
    all = await requestToPromise<IDBValidKey[]>(
      tx.objectStore(OUTBOX_STORE).getAll() as unknown as IDBRequest<IDBValidKey[]>,
    );
    await transactionDone(tx);
  }
  const entries = all
    .filter(isOutboxEntry)
    .map(normalizeEntry)
    .filter((entry) => conversationId === undefined || entry.conversationId === conversationId);
  return sortOutboxEntries(entries);
}

/** Nur für Tests/Datenwerkzeuge: alles entfernen. */
export async function clearOutbox(): Promise<void> {
  memoryStore = new Map();
  const db = await getDatabase();
  if (db === null) return;
  const tx = db.transaction(OUTBOX_STORE, 'readwrite');
  tx.objectStore(OUTBOX_STORE).clear();
  await transactionDone(tx);
}

/** Nur für Tests: Backend-Cache (z. B. nach neuem fake-indexeddb) verwerfen. */
export function resetOutboxStorageForTests(): void {
  const pending = databasePromise;
  databasePromise = null;
  memoryStore = new Map();
  lastStamp = 0;
  if (pending !== null) {
    void pending.then((db) => {
      try {
        db?.close();
      } catch {
        // egal
      }
    });
  }
}
