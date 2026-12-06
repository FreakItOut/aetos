/**
 * Abarbeitung der Outbox: sequenziell (globale Reihenfolge = pro Konversation
 * Reihenfolge), mit Backoff und Dedupe über `clientId`.
 *
 * Die Requests sind bereits verschlüsselt; hier wird nur noch gesendet.
 */

import type { ChatMessage, SendMessageRequest } from '@nexus/protocol';
import {
  OUTBOX_MAX_ATTEMPTS,
  classifySendError,
  deleteOutboxEntry,
  describeSendFailure,
  isOutboxContentEntry,
  isOutboxEntryExhausted,
  listOutboxEntries,
  outboxEntryRetryAt,
  putOutboxEntry,
  sortOutboxEntries,
  type OutboxEntry,
} from './outbox';

export type OutboxOutcome = 'sent' | 'retry' | 'exhausted' | 'terminal';

export interface OutboxEvent {
  clientId: string;
  conversationId: string;
  outcome: OutboxOutcome;
  error?: string | undefined;
  serverMessage?: ChatMessage | undefined;
}

export interface OutboxTransport {
  sendMessage(conversationId: string, request: SendMessageRequest): Promise<ChatMessage>;
}

export interface OutboxAttemptOptions {
  transport: OutboxTransport;
  /** Aktuelle Zeit in ms (Standard: Date.now) — für Backoff-Tests injizierbar. */
  now?: number;
  /** Ergebnis zusätzlich an Abonnenten melden (Standard: true). */
  notify?: boolean;
}

// ── Ergebnis-Abos (UI aktualisiert Nachrichtenstatus) ─────────────────────

const listeners = new Set<(event: OutboxEvent) => void>();

export function subscribeOutboxEvents(listener: (event: OutboxEvent) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publish(event: OutboxEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // UI-Fehler dürfen den Versand nicht stoppen.
    }
  }
}

// ── Dedupe: ein `clientId` wird nie gleichzeitig gesendet ──────────────────

const claimedClientIds = new Set<string>();

/** Reserviert einen `clientId` für einen Sendeversuch. false = läuft bereits. */
export function claimOutboxClient(clientId: string): boolean {
  if (claimedClientIds.has(clientId)) return false;
  claimedClientIds.add(clientId);
  return true;
}

export function releaseOutboxClient(clientId: string): void {
  claimedClientIds.delete(clientId);
}

// ── Einfügen ──────────────────────────────────────────────────────────────

/** Persistiert einen neuen Eintrag (nur Ciphertext). */
export async function enqueueOutboxEntry(entry: OutboxEntry): Promise<void> {
  await putOutboxEntry(entry);
}

// ── Ein Versuch ───────────────────────────────────────────────────────────

export interface OutboxAttemptResult {
  outcome: OutboxOutcome;
  error?: string | undefined;
  /** Ursprünglicher Fehler (nicht veröffentlicht) für Spezialfälle wie Stale-Epoch. */
  cause?: unknown;
  serverMessage?: ChatMessage | undefined;
}

/**
 * Ein Sendeversuch für einen Eintrag. Der Aufrufer hält die Claim-Reservierung
 * (`claimOutboxClient`) und löst sie wieder. Persistiert Erfolg/Fehlschlag und
 * veröffentlicht das Ergebnis.
 */
export async function attemptOutboxEntry(
  entry: OutboxEntry,
  options: OutboxAttemptOptions,
): Promise<OutboxAttemptResult> {
  const now = options.now ?? Date.now();
  let result: OutboxAttemptResult;
  try {
    let serverMessage: ChatMessage | null = null;
    // **requests sequenziell** in Sendereihenfolge (Key-Distribution zuerst!).
    for (const request of entry.payload.requests) {
      serverMessage = await options.transport.sendMessage(entry.conversationId, request);
    }
    await deleteOutboxEntry(entry.clientId).catch(() => undefined);
    result = { outcome: 'sent', serverMessage: serverMessage ?? undefined };
  } catch (error) {
    const failure = describeSendFailure(error);
    if (classifySendError(error) === 'terminal') {
      // Endgültig (4xx): Eintrag verwerfen, UI zeigt „Nicht gesendet" + Retry.
      await deleteOutboxEntry(entry.clientId).catch(() => undefined);
      result = { outcome: 'terminal', error: failure.message, cause: error };
    } else {
      // Netz/5xx: Eintrag behalten, Versuch zählen.
      const attempts = entry.attempts + 1;
      const exhausted = attempts >= OUTBOX_MAX_ATTEMPTS;
      if (exhausted && !isOutboxContentEntry(entry)) {
        // Reaktionen/Edits/Deletes haben keine Timeline-Nachricht und damit
        // keinen manuellen Retry — nach der Versuchsgrenze nicht ewig behalten.
        await deleteOutboxEntry(entry.clientId).catch(() => undefined);
      } else {
        await putOutboxEntry({
          ...entry,
          attempts,
          lastError: failure.message,
          lastAttemptAt: new Date(now).toISOString(),
        }).catch(() => undefined);
      }
      result = {
        outcome: exhausted ? 'exhausted' : 'retry',
        error: failure.message,
        cause: error,
      };
    }
  }
  if (options.notify !== false) publish(withoutCause(result, entry));
  return result;
}

function withoutCause(result: OutboxAttemptResult, entry: OutboxEntry): OutboxEvent {
  const event: OutboxEvent = {
    clientId: entry.clientId,
    conversationId: entry.conversationId,
    outcome: result.outcome,
  };
  if (result.error !== undefined) event.error = result.error;
  if (result.serverMessage !== undefined) event.serverMessage = result.serverMessage;
  return event;
}

// ── Serielle Abarbeitung ──────────────────────────────────────────────────

export interface FlushOutboxOptions extends OutboxAttemptOptions {
  /** Manuell („Jetzt senden"): ignoriert Backoff UND die Versuchsgrenze. */
  force?: boolean;
  /**
   * Verbindung wieder da (`online`, `socket open`, Token-Refresh, Entsperren):
   * Backoff wird übergangen, die Versuchsgrenze bleibt (max. 10).
   */
  ignoreBackoff?: boolean;
  /**
   * Nur Einträge senden, deren Konversation zur aktuellen Sitzung gehört.
   * Verhindert, dass nach einem Nutzerwechsel fremde Einträge rausgehen.
   * Übersprungene Einträge behalten ihren Zustand (kein Versuch gezählt).
   */
  canSend?: ((entry: OutboxEntry) => boolean) | undefined;
}

let running: Promise<OutboxEvent[]> | null = null;

export function isOutboxFlushRunning(): boolean {
  return running !== null;
}

/**
 * Arbeitet alle fälligen Einträge in globaler Reihenfolge ab. Ein bereits
 * laufender Durchlauf wird nicht parallel gestartet (sonst gingen Nachrichten
 * doppelt raus); die Funktion liefert dann dessen Promise zurück. Aufrufer,
 * die einen Force-Lauf brauchen („Jetzt senden"), warten auf den laufenden
 * Durchlauf und starten danach einen eigenen (siehe useConversation).
 */
export function flushOutbox(options: FlushOutboxOptions): Promise<OutboxEvent[]> {
  if (running !== null) return running;
  const task = runFlush(options).finally(() => {
    running = null;
  });
  running = task;
  return task;
}

async function runFlush(options: FlushOutboxOptions): Promise<OutboxEvent[]> {
  const now = options.now ?? Date.now();
  const force = options.force === true;
  const ignoreBackoff = force || options.ignoreBackoff === true;
  const events: OutboxEvent[] = [];

  let entries: OutboxEntry[];
  try {
    entries = sortOutboxEntries(await listOutboxEntries());
  } catch {
    return events; // Persistenz nicht verfügbar → still bleiben.
  }

  /** Konversationen, deren Reihenfolge durch eine wartende Nachricht blockiert ist. */
  const blocked = new Set<string>();

  for (const entry of entries) {
    if (blocked.has(entry.conversationId)) continue;
    // Fremde Konversation (anderer Account auf demselben Browser): nicht senden.
    if (options.canSend !== undefined && !options.canSend(entry)) continue;
    if (!force) {
      // Erschöpft blockiert nicht mehr (manueller Retry über die Nachricht).
      if (isOutboxEntryExhausted(entry)) continue;
      if (!ignoreBackoff && outboxEntryRetryAt(entry) > now) {
        // Ältere Nachricht wartet auf Backoff → spätere nicht vorziehen.
        blocked.add(entry.conversationId);
        continue;
      }
    }
    // Wieder da: fälligen Zeitstempel zurücksetzen, damit die nächste
    // automatische Runde nicht erneut auf den alten Backoff wartet. Ein
    // manueller Lauf startet mit frischem Versuchsbudget (Nutzerentscheidung).
    const ready: OutboxEntry = force
      ? { ...entry, attempts: 0, lastAttemptAt: null }
      : ignoreBackoff
        ? { ...entry, lastAttemptAt: null }
        : entry;
    if (!claimOutboxClient(entry.clientId)) {
      blocked.add(entry.conversationId);
      continue;
    }
    try {
      const result = await attemptOutboxEntry(ready, options);
      events.push({
        clientId: entry.clientId,
        conversationId: entry.conversationId,
        outcome: result.outcome,
        ...(result.error === undefined ? {} : { error: result.error }),
        ...(result.serverMessage === undefined ? {} : { serverMessage: result.serverMessage }),
      });
      if (result.outcome === 'retry' || result.outcome === 'exhausted') {
        blocked.add(entry.conversationId);
      }
    } finally {
      releaseOutboxClient(entry.clientId);
    }
  }
  return events;
}

/** Nur für Tests: laufende Reservierungen/Durchläufe verwerfen. */
export function resetOutboxRuntimeForTests(): void {
  claimedClientIds.clear();
  running = null;
  listeners.clear();
}

/** Nur für Tests: auf einen laufenden Durchlauf warten (Isolation/Dedupe). */
export async function awaitOutboxIdleForTests(): Promise<void> {
  const pending = running;
  if (pending !== null) await pending.catch(() => undefined);
}
