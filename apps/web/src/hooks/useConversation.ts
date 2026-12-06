import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChatMessage,
  ConversationDevice,
  ConversationSummary,
  MessageKind,
  SendMessageRequest,
} from '@nexus/protocol';
import type { DecryptedEvent, NexusE2EE, OutgoingPayload } from '@nexus/sdk';
import { apiClient } from '../lib/client';
import { enqueueDecrypt } from '../lib/decryptQueue';
import { useE2EE } from '../e2ee/E2EEProvider';
import { useChat } from './useChat';
import { readStoredLanguage, translate } from '../i18n/I18nProvider';
import { currentPreferences, usePreferences } from '../lib/preferences';
import { mentionSeqNumbers } from '../chat/mentions';
import { recordMentionSeqs } from '../chat/mentionStore';
import { recordRevision } from '../lib/editHistory';
import { baselineSeqFor, setUnreadMarker } from '../lib/unreadMarkers';
import {
  addTyping,
  activeTypingKeys,
  pruneTyping,
  removeTyping,
  shouldSendTypingStart,
  TYPING_STOP_DELAY_MS,
  EMPTY_TYPING,
  type TypingState,
} from '../chat/typing';
import {
  INITIAL_CATCH_UP_TRACKER,
  fetchCatchUp,
  fetchOlderPage,
  nextCatchUp,
  sortAndDedupeMessages,
} from '../chat/cursor';
import { retryPendingControls } from '../chat/controlRetry';
import { resolveConversationForSend, shouldResendFreshAfter400 } from '../chat/sendErrors';
import {
  attemptOutboxEntry,
  claimOutboxClient,
  enqueueOutboxEntry,
  flushOutbox,
  releaseOutboxClient,
  subscribeOutboxEvents,
  type OutboxEvent,
  type OutboxTransport,
} from '../lib/outboxQueue';
import {
  OUTBOX_BACKOFF_MS,
  classifySendError,
  hasEarlierPendingEntry,
  isOutboxContentEntry,
  isOutboxEntryExhausted,
  listOutboxEntries,
  nextOutboxTimestamp,
  outboxEntryRetryAt,
  type OutboxEntry,
} from '../lib/outbox';
import {
  aggregateReactions,
  applyDecryptedEvent,
  highestSeq,
  insertMessageSorted,
  isKnownMessage,
  makeOptimisticFile,
  mergeOlderMessages,
  makeOptimisticText,
  oldestSeq,
  setMessageStatus,
  syntheticEventFromPayload,
  type ChatMessageView,
  type ReactionSummary,
} from '../chat/messageModel';

export type SendFileStage = 'reading' | 'encrypting' | 'uploading' | 'sending' | 'done';

/**
 * Auslöser eines Outbox-Laufs:
 *  - `auto`: Backoff + Versuchsgrenze beachten (Timer)
 *  - `reconnect`: Verbindung/Entsperren wieder da → Backoff übergehen
 *  - `manual`: „Jetzt senden" → Backoff und Versuchsgrenze übergehen
 */
export type OutboxFlushMode = 'auto' | 'reconnect' | 'manual';

export interface UseConversationResult {
  conversation: ConversationSummary | null;
  /** State gehört vollständig zu `conversation.id` (kein Wechsel-Fenster). */
  ready: boolean;
  messages: ChatMessageView[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  loadingOlder: boolean;
  /** Ältere Seite laden (`before=<älteste seq>`). */
  loadOlder(): Promise<void>;
  /** Sortiert nach seq, ohne Reaktionen/Control. */
  visibleMessages: ChatMessageView[];
  reactionsFor(messageId: string): ReactionSummary[];
  sending: boolean;
  sendError: string | null;
  clearSendError(): void;
  sendText(body: string, replyToMessageId?: string | null): Promise<void>;
  sendFile(
    file: File,
    caption?: string | null,
    onProgress?: (stage: SendFileStage, progress: number) => void,
  ): Promise<void>;
  sendReaction(targetMessageId: string, emoji: string, action: 'add' | 'remove'): Promise<void>;
  sendEdit(targetMessageId: string, body: string): Promise<void>;
  sendDelete(targetMessageId: string): Promise<void>;
  /** Fehlgeschlagene eigene Nachricht erneut senden. */
  retryMessage(clientId: string): Promise<void>;
  /** Anzahl Nachrichten dieser Konversation, die auf Verbindung warten. */
  outboxPending: number;
  /** Davon endgültig fehlgeschlagen (max. 10 Versuche) — manueller Retry. */
  outboxFailed: number;
  /** „Jetzt senden": Outbox sofort abarbeiten (ignoriert Backoff). */
  sendOutboxNow(): Promise<void>;
  outboxFlushing: boolean;
  /** userIds, die gerade tippen (ohne eigenen Nutzer). */
  typingUsers: string[];
  /** Composer-onChange. */
  notifyTyping(): void;
  /** Typing stoppen (Senden/Blur). */
  stopTyping(): void;
  /** Lesestand: userId → höchste gelesene seq. */
  readByUser: Record<string, number>;
  myUserId: string | null;
  /** Hinweis, wenn der Catch-up die Obergrenze erreicht hat. */
  catchUpNotice: string | null;
}

const INITIAL_LIMIT = 50;

export const CATCH_UP_TRUNCATED_NOTICE = 'Weitere Nachrichten werden beim Öffnen geladen';
export const UPLOAD_FAILED_MESSAGE =
  'Anhang-Upload fehlgeschlagen. Ist der Datei-Speicher (S3/SeaweedFS) konfiguriert?';

function viewVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

export function useConversation(conversationId: string | null): UseConversationResult {
  const chat = useChat();
  const preferences = usePreferences();
  const { e2ee } = useE2EE();
  const myUserId = chat.myUserId;
  const myUserIdRef = useRef<string | null>(null);
  myUserIdRef.current = myUserId;

  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const messagesRef = useRef<ChatMessageView[]>([]);
  messagesRef.current = messages;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [catchUpNotice, setCatchUpNotice] = useState<string | null>(null);
  /**
   * Konversation, zu der der aktuelle Hook-State gehört. Wechselt die ID, ist
   * `ready` bis zum synchronen Reset im Loader-Effekt false — alte Messages
   * werden nie unter der neuen ID gerendert oder versendet.
   */
  const [stateConversationId, setStateConversationId] = useState<string | null>(null);
  const stateConversationIdRef = useRef<string | null>(null);
  stateConversationIdRef.current = stateConversationId;

  const [typing, setTyping] = useState<TypingState>(EMPTY_TYPING);

  const conversation = useMemo(
    () => chat.conversations.find((item) => item.id === conversationId) ?? null,
    [chat.conversations, conversationId],
  );
  const conversationRef = useRef<ConversationSummary | null>(null);
  conversationRef.current = conversation;

  /** Liegt der Hook-State bereits vollständig bei `conversationId`? */
  const conversationAvailable = conversation !== null;
  const ready =
    conversationId === null
      ? true
      : stateConversationId === conversationId && conversationAvailable;
  const readyRef = useRef(false);
  readyRef.current = ready;

  // Serialisierte Entschlüsselung (Ratchet-State ist zustandsbehaftet!) —
  // global geteilt mit Notification-Previews (siehe lib/decryptQueue).

  // Pending Sends für Retry (clientId → Payload + Original-Requests).
  const pendingRef = useRef<
    Map<string, { payload: OutgoingPayload; requests: SendMessageRequest[] | null }>
  >(new Map());
  // Control-Nachrichten (call_key), die vor der Sender-Key-Distribution kamen.
  const pendingControlsRef = useRef<Map<string, ChatMessage>>(new Map());

  // ── Offline-Outbox ────────────────────────────────────────────────────
  // Der Transport liest `apiClient` zur Laufzeit (Serverwechsel-sicher).
  const outboxTransportRef = useRef<OutboxTransport>({
    sendMessage: (convId, request) => apiClient.sendMessage(convId, request),
  });
  /** Anzahl wartender Outbox-Nachrichten pro Konversation (für den Hinweis). */
  const [outboxCounts, setOutboxCounts] = useState<Record<string, number>>({});
  /** Davon endgültig fehlgeschlagen (max. Versuche erreicht). */
  const [outboxFailedCounts, setOutboxFailedCounts] = useState<Record<string, number>>({});
  const [outboxFlushing, setOutboxFlushing] = useState(false);
  const outboxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Verhindert parallele Läufe innerhalb des Hooks (zusätzlich zur Queue). */
  const outboxFlushRef = useRef<Promise<void> | null>(null);
  const conversationIdRef = useRef<string | null>(null);
  conversationIdRef.current = conversationId;
  /** Nur Konversationen dieses Accounts dürfen Outbox-Einträge senden. */
  const conversationsRef = useRef<ConversationSummary[]>([]);
  conversationsRef.current = chat.conversations;
  /** E2EE-Instanz für Guards (gesperrt → Outbox nicht abarbeiten). */
  const e2eeRef = useRef<NexusE2EE | null>(null);
  e2eeRef.current = e2ee;
  /**
   * Ein unmounteter Hook startet keine neuen Läufe (Timer-Race beim Verlassen).
   *
   * WICHTIG: Der Effekt setzt `true` bei **jedem** Mount — nicht nur beim
   * ersten. React-StrictMode (Dev) mountet → cleanup → mount; ohne das erneute
   * `true` bliebe die Outbox nach dem Remount für immer tot (weder `online`,
   * `socket open`, Mount noch „Jetzt senden" würden senden).
   */
  const outboxAliveRef = useRef(true);
  useEffect(() => {
    outboxAliveRef.current = true;
    return () => {
      outboxAliveRef.current = false;
    };
  }, []);

  /** Zähler aus der Persistenz neu berechnen; optional Status der Liste ziehen. */
  const refreshOutboxCounts = useCallback(async (): Promise<void> => {
    let entries: OutboxEntry[];
    try {
      entries = await listOutboxEntries();
    } catch {
      return;
    }
    const counts: Record<string, number> = {};
    const failedCounts: Record<string, number> = {};
    for (const entry of entries) {
      // Nur sichtbare Inhalte zählen; Reaktionen/Edits haben keine Nachricht
      // in der Timeline und dürfen den Hinweis nicht dauerhaft zeigen.
      if (!isOutboxContentEntry(entry)) continue;
      const bucket = isOutboxEntryExhausted(entry) ? failedCounts : counts;
      bucket[entry.conversationId] = (bucket[entry.conversationId] ?? 0) + 1;
    }
    setOutboxCounts(counts);
    setOutboxFailedCounts(failedCounts);
  }, []);

  /** Nächster automatischer Versuch nach dem Backoff des ältesten Eintrags. */
  const scheduleOutboxRetryRef = useRef<() => void>(() => undefined);
  const outboxTimerDueRef = useRef<number | null>(null);
  const scheduleOutboxRetry = useCallback((): void => {
    void listOutboxEntries()
      .then((entries) => {
        const waiting = entries.filter((entry) => !isOutboxEntryExhausted(entry));
        if (waiting.length === 0) return;
        const dueAt = Math.min(...waiting.map(outboxEntryRetryAt));
        // Ein früherer Termin (z. B. neue Nachricht ohne Backoff) ersetzt den
        // bereits geplanten — sonst wartet sie bis zu 5 Minuten unnötig.
        if (outboxTimerRef.current !== null) {
          if (outboxTimerDueRef.current !== null && outboxTimerDueRef.current <= dueAt) return;
          clearTimeout(outboxTimerRef.current);
          outboxTimerRef.current = null;
        }
        if (outboxTimerRef.current !== null) return;
        const delay = Math.max(0, dueAt - Date.now());
        const cap = OUTBOX_BACKOFF_MS[OUTBOX_BACKOFF_MS.length - 1] ?? 300_000;
        outboxTimerDueRef.current = dueAt;
        outboxTimerRef.current = setTimeout(() => {
          outboxTimerRef.current = null;
          outboxTimerDueRef.current = null;
          void flushOutboxNowRef.current('auto');
        }, Math.min(delay, cap));
      })
      .catch(() => undefined);
    // Unverschlüsselte Wartende haben keinen IndexedDB-Eintrag: trotzdem einen
    // Backoff-Termin planen, damit sie nicht nur auf `online`/`open` warten.
    if (awaitingEncryptionRef.current.size > 0 && outboxTimerRef.current === null) {
      const delay = OUTBOX_BACKOFF_MS[0] ?? 5_000;
      outboxTimerDueRef.current = Date.now() + delay;
      outboxTimerRef.current = setTimeout(() => {
        outboxTimerRef.current = null;
        outboxTimerDueRef.current = null;
        void flushOutboxNowRef.current('auto');
      }, delay);
    }
  }, []);
  scheduleOutboxRetryRef.current = scheduleOutboxRetry;

  /**
   * Nachrichten, die **noch nicht verschlüsselt** werden konnten (offline vor
   * der Geräteabfrage). Sie liegen NUR im Speicher dieses Tabs — niemals in
   * IndexedDB — und werden beim nächsten Outbox-Lauf verschlüsselt und
   * anschließend als reiner Ciphertext in die persistente Outbox übernommen.
   *
   * Bewusste Entscheidung: ein Klartext-Objekt im RAM ist unvermeidbar (der
   * Composer-Text ist ohnehin im State); unverschlüsselte Inhalte auf Platte
   * zu schreiben wäre der eigentliche E2EE-Verstoß.
   */
  const awaitingEncryptionRef = useRef<
    Map<
      string,
      {
        conversationId: string;
        payload: OutgoingPayload;
        createdAt: string;
        optimistic: ((clientId: string) => ChatMessageView | null) | null;
      }
    >
  >(new Map());
  const [awaitingCounts, setAwaitingCounts] = useState<Record<string, number>>({});

  /** Zuletzt erfolgreich geladene Zielgeräte (Offline-Fallback zum Verschlüsseln). */
  const deviceCacheRef = useRef<Map<string, { devices: ConversationDevice[]; at: number }>>(
    new Map(),
  );

  /**
   * Zählt neu entstandene Sende-Arbeit (neue Outbox-Einträge, verschlüsselte
   * Wartende). Ein Trigger WÄHREND eines Laufs löst nur dann einen weiteren
   * Lauf aus, wenn diese Zahl gestiegen ist — sonst würden mehrere parallele
   * Trigger (Mount, `online`, `socket open`) denselben Fehlversuch doppelt
   * zählen.
   */
  const outboxDirtyRef = useRef(0);
  const markOutboxWork = useCallback((): void => {
    outboxDirtyRef.current += 1;
  }, []);

  const syncAwaitingCounts = useCallback((): void => {
    const counts: Record<string, number> = {};
    for (const item of awaitingEncryptionRef.current.values()) {
      counts[item.conversationId] = (counts[item.conversationId] ?? 0) + 1;
    }
    setAwaitingCounts(counts);
  }, []);

  /** Zielgeräte holen; bei Netzfehler aus dem Cache (nur Ciphertext-Pfad). */
  const loadDevicesForSend = useCallback(
    async (targetConversationId: string): Promise<ConversationDevice[]> => {
      try {
        const devices = await apiClient.conversationDevices(targetConversationId);
        deviceCacheRef.current.set(targetConversationId, { devices, at: Date.now() });
        return devices;
      } catch (cause) {
        if (classifySendError(cause) !== 'transient') throw cause; // echtes 4xx
        const cached = deviceCacheRef.current.get(targetConversationId);
        if (cached === undefined) throw cause;
        return cached.devices;
      }
    },
    [],
  );

  /**
   * Wartende Klartext-Sends jetzt verschlüsseln und in die Outbox legen.
   * Liefert die Anzahl erfolgreich verschlüsselter Einträge.
   */
  const encryptAwaiting = useCallback(
    async (knownConversations: Set<string>): Promise<number> => {
      const e2eeInstance = e2eeRef.current;
      if (e2eeInstance === null) return 0;
      let encrypted = 0;
      for (const [placeholderId, item] of [...awaitingEncryptionRef.current.entries()]) {
        if (!knownConversations.has(item.conversationId)) continue;
        const conv =
          conversationsRef.current.find((entry) => entry.id === item.conversationId) ??
          (conversationRef.current?.id === item.conversationId
            ? conversationRef.current
            : null);
        if (conv === null) continue;
        try {
          const devices = await loadDevicesForSend(item.conversationId);
          const result = await e2eeInstance.encryptForConversation({
            conversation: conv,
            devices,
            payload: item.payload,
          });
          // Verschlüsselt: nur Ciphertext in die persistente Outbox.
          const entry: OutboxEntry = {
            clientId: result.local.clientId,
            conversationId: item.conversationId,
            payload: { kind: result.local.kind, requests: result.requests },
            createdAt: item.createdAt,
            attempts: 0,
            lastError: null,
            lastAttemptAt: null,
          };
          await enqueueOutboxEntry(entry).catch(() => undefined);
          awaitingEncryptionRef.current.delete(placeholderId);
          markOutboxWork();
          if (conversationIdRef.current === item.conversationId) {
            // Optimistische Nachricht auf die echte `clientId` umziehen.
            const optimisticView = item.optimistic?.(result.local.clientId) ?? null;
            setMessages((current) => {
              const withoutPlaceholder = current.filter(
                (message) => !(message.local === true && message.clientId === placeholderId),
              );
              if (optimisticView === null) return withoutPlaceholder;
              return insertMessageSorted(withoutPlaceholder, {
                ...optimisticView,
                status: 'queued',
              });
            });
          }
          encrypted += 1;
        } catch (cause) {
          if (classifySendError(cause) === 'terminal') {
            // Endgültig (z. B. kein Zielgerät mit Keys): sichtbar fehlgeschlagen.
            awaitingEncryptionRef.current.delete(placeholderId);
            if (conversationIdRef.current === item.conversationId) {
              setMessages((current) =>
                setMessageStatus(
                  current,
                  placeholderId,
                  'failed',
                  cause instanceof Error ? cause.message : 'Verschlüsseln fehlgeschlagen.',
                ),
              );
            }
          }
          // transient (weiter offline) → im Speicher lassen, später erneut.
        }
      }
      syncAwaitingCounts();
      return encrypted;
    },
    [loadDevicesForSend, markOutboxWork, syncAwaitingCounts],
  );

  const flushOutboxNowRef = useRef<(mode: OutboxFlushMode) => Promise<void>>(
    async () => undefined,
  );
  /**
   * Läuft gerade ein Outbox-Durchlauf? Ein Trigger, der WÄHREND eines Laufs
   * kommt (`online`, `socket open`, Entsperren, „Jetzt senden"), muss danach
   * noch einmal laufen — sonst bleibt eine in der Zwischenzeit verschlüsselte
   * Nachricht liegen, bis der nächste Backoff feuert.
   */
  const pendingFlushModeRef = useRef<OutboxFlushMode | null>(null);
  const pendingFlushDirtyRef = useRef<number | null>(null);
  const flushOutboxNow = useCallback(
    async (mode: OutboxFlushMode): Promise<void> => {
      // E2EE gesperrt oder Hook bereits verlassen: Outbox bleibt liegen.
      if (e2eeRef.current === null || !outboxAliveRef.current) return;
      if (outboxFlushRef.current !== null) {
        // Laufenden Durchlauf NICHT verwerfen, aber auch nicht blind wiederholen:
        // nur wenn während des Laufs neue Arbeit entstanden ist, folgt ein
        // Nachhol-Lauf (sonst würde derselbe Fehlversuch doppelt gezählt).
        if (pendingFlushModeRef.current === null) {
          pendingFlushModeRef.current = mode;
          pendingFlushDirtyRef.current = outboxDirtyRef.current;
        } else if (mode === 'manual') {
          pendingFlushModeRef.current = 'manual';
        }
        await outboxFlushRef.current;
        return;
      }
      const knownConversations = new Set(conversationsRef.current.map((item) => item.id));
      const task = (async () => {
        setOutboxFlushing(true);
        try {
          // Offline gesendete Klartext-Nachrichten zuerst verschlüsseln: danach
          // liegen sie als Ciphertext in der Outbox und laufen normal mit.
          await encryptAwaiting(knownConversations);
          await flushOutbox({
            transport: outboxTransportRef.current,
            ...(mode === 'manual' ? { force: true } : {}),
            ...(mode === 'manual' || mode === 'reconnect' ? { ignoreBackoff: true } : {}),
            // Nur Konversationen, die dieser Account gerade sieht: nach einem
            // Logout/Accountwechsel bleiben fremde Einträge unangetastet.
            canSend: (entry) => knownConversations.has(entry.conversationId),
          });
        } finally {
          setOutboxFlushing(false);
          await refreshOutboxCounts();
          scheduleOutboxRetryRef.current();
        }
      })();
      outboxFlushRef.current = task;
      try {
        await task;
      } finally {
        outboxFlushRef.current = null;
      }
      // Nachhol-Lauf nur bei neuer Arbeit während des Laufs (z. B. eine offline
      // verfasste Nachricht wurde gerade verschlüsselt).
      const followUp = pendingFlushModeRef.current;
      const dirtyAtTrigger = pendingFlushDirtyRef.current;
      pendingFlushModeRef.current = null;
      pendingFlushDirtyRef.current = null;
      const hasNewWork =
        followUp !== null &&
        (followUp === 'manual' ||
          (dirtyAtTrigger !== null && outboxDirtyRef.current > dirtyAtTrigger));
      if (hasNewWork) {
        await flushOutboxNowRef.current(followUp);
      }
    },
    [encryptAwaiting, refreshOutboxCounts],
  );
  flushOutboxNowRef.current = flushOutboxNow;

  const applyOutboxEvent = useCallback(
    (event: OutboxEvent): void => {
      void refreshOutboxCounts();
      if (event.conversationId !== conversationIdRef.current) return;
      if (event.outcome === 'sent') {
        const pending = pendingRef.current.get(event.clientId);
        const serverMessage = event.serverMessage ?? null;
        if (serverMessage !== null && pending !== undefined) {
          const synthetic = syntheticEventFromPayload(
            serverMessage,
            pending.payload,
            event.clientId,
          );
          if (synthetic !== null) setMessages((current) => applyDecryptedEvent(current, synthetic));
        } else {
          setMessages((current) => setMessageStatus(current, event.clientId, 'sent'));
        }
        pendingRef.current.delete(event.clientId);
        return;
      }
      if (event.outcome === 'terminal') {
        setMessages((current) =>
          setMessageStatus(current, event.clientId, 'failed', event.error),
        );
        return;
      }
      if (event.outcome === 'exhausted') {
        setMessages((current) =>
          setMessageStatus(current, event.clientId, 'failed', event.error),
        );
        return;
      }
      // retry: Nachricht wartet weiter (Uhr). Backoff erneut planen.
      setMessages((current) => setMessageStatus(current, event.clientId, 'queued'));
      scheduleOutboxRetryRef.current();
    },
    [refreshOutboxCounts],
  );

  // Ergebnisse aus der Queue (auch aus früheren Sitzungen/Läufen) übernehmen.
  useEffect(
    () => subscribeOutboxEvents((event) => applyOutboxEvent(event)),
    [applyOutboxEvent],
  );

  // Beim Mounten (Reload/Rückkehr) und nach dem Entsperren sofort abarbeiten.
  useEffect(() => {
    if (e2ee === null) return; // gesperrt: Outbox bleibt liegen
    void refreshOutboxCounts();
    void flushOutboxNow('reconnect');
  }, [e2ee, refreshOutboxCounts, flushOutboxNow]);

  // `online`-Event → nachsenden.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = (): void => void flushOutboxNow('reconnect');
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [flushOutboxNow]);

  // `socket open` → nachsenden (inkl. Token-Refresh-Treffer im Chat-Client).
  useEffect(() => {
    if (chat.socketStatus !== 'open') return;
    void flushOutboxNow('reconnect');
  }, [chat.socketStatus, flushOutboxNow]);

  // Konversationsliste geladen/gewechselt (z. B. nach Reload) → nachsenden.
  // Ohne diesen Trigger bliebe eine Outbox aus einer früheren Sitzung liegen,
  // wenn der Socket bereits offen war, bevor die Liste da ist.
  const conversationCount = chat.conversations.length;
  useEffect(() => {
    if (e2ee === null || conversationCount === 0) return;
    void flushOutboxNow('reconnect');
  }, [conversationCount, e2ee, flushOutboxNow]);

  // Token-Refresh erfolgreich (`nexus:auth-refreshed`) → Outbox abarbeiten.
  useEffect(() => {
    const onRefreshed = (): void => void flushOutboxNow('reconnect');
    window.addEventListener('nexus:auth-refreshed', onRefreshed);
    return () => window.removeEventListener('nexus:auth-refreshed', onRefreshed);
  }, [flushOutboxNow]);

  useEffect(
    () => () => {
      if (outboxTimerRef.current !== null) {
        clearTimeout(outboxTimerRef.current);
        outboxTimerRef.current = null;
      }
      outboxTimerDueRef.current = null;
    },
    [],
  );

  const loadGenRef = useRef(0);
  /** Für welche Konversation gilt der aktuelle `messages`-State? */
  const loadedConversationRef = useRef<string | null>(null);
  const bufferedMessagesRef = useRef<Map<string, ChatMessage[]>>(new Map());

  const bufferMessage = useCallback((message: ChatMessage): void => {
    const current = bufferedMessagesRef.current.get(message.conversationId) ?? [];
    if (current.some((item) => item.id === message.id)) return;
    const next = [...current, message].slice(-200);
    bufferedMessagesRef.current.set(message.conversationId, next);
  }, []);

  const retryControls = useCallback(
    async (instance: NexusE2EE, conv: ConversationSummary): Promise<DecryptedEvent[]> => {
      const result = await retryPendingControls({
        pending: pendingControlsRef.current,
        decrypt: (message) => instance.decryptMessage({ message, conversation: conv }),
      });
      return result.events;
    },
    [],
  );

  // ── Eingehende Events ──────────────────────────────────────────────────

  const ingest = useCallback(
    async (message: ChatMessage): Promise<void> => {
      const activeId = conversationIdRef.current;
      // Events dürfen niemals in den State einer anderen Konversation laufen.
      // Während des Wechsels/Initial-Loads werden sie pro Zielkonversation gepuffert.
      if (
        activeId === null ||
        message.conversationId !== activeId ||
        stateConversationIdRef.current !== activeId ||
        loadedConversationRef.current !== activeId
      ) {
        bufferMessage(message);
        return;
      }
      const e2eeInstance = e2ee;
      const conv = conversationRef.current;
      if (!e2eeInstance || !conv || conv.id !== message.conversationId) {
        bufferMessage(message);
        return;
      }
      // Dedupe VOR dem Entschlüsseln (Doppelzustellung Initial-Load + msg.new).
      if (isKnownMessage(messagesRef.current, message.id)) return;
      await enqueueDecrypt(async () => {
        const event = await e2eeInstance.decryptMessage({ message, conversation: conv });
        // Während des asynchronen Entschlüsselns kann gewechselt worden sein.
        if (
          conversationIdRef.current !== message.conversationId ||
          stateConversationIdRef.current !== message.conversationId ||
          loadedConversationRef.current !== message.conversationId
        ) {
          bufferMessage(message);
          return;
        }
        // Control (z. B. call_key) vor Sender-Key-Distribution: merken, nicht
        // als endgültig fehlgeschlagen anzeigen; Retry nach key_distribution.
        if (event.type === 'undecryptable' && message.kind === 'control') {
          pendingControlsRef.current.set(message.id, message);
          return;
        }
        // Eigene Sync-Kopie nicht entschlüsselbar → nicht als Karte zeigen;
        // optimistisch/HTTP-Ersetzung deckt die eigene Nachricht ab.
        if (event.type === 'undecryptable' && event.message.senderUserId === myUserIdRef.current)
          return;
        if (isKnownMessage(messagesRef.current, message.id)) return;
        setMessages((current) => applyDecryptedEvent(current, event));

        if (event.type === 'key_distribution') {
          // Distribution ist jetzt gespeichert → gemerkte Control-Nachrichten
          // in Reihenfolge erneut versuchen (im selben serialisierten Block).
          const retried = await retryControls(e2eeInstance, conv);
          if (
            retried.length > 0 &&
            conversationIdRef.current === message.conversationId &&
            stateConversationIdRef.current === message.conversationId &&
            loadedConversationRef.current === message.conversationId
          ) {
            setMessages((current) => retried.reduce(applyDecryptedEvent, current));
          }
        }
      });
    },
    [bufferMessage, e2ee, enqueueDecrypt, retryControls],
  );

  const drainBufferedMessages = useCallback(
    async (targetConversationId: string): Promise<void> => {
      const buffered = bufferedMessagesRef.current.get(targetConversationId) ?? [];
      bufferedMessagesRef.current.delete(targetConversationId);
      for (const message of buffered) {
        if (conversationIdRef.current !== targetConversationId) {
          bufferMessage(message);
          continue;
        }
        if (isKnownMessage(messagesRef.current, message.id)) continue;
        await ingest(message);
      }
    },
    [bufferMessage, ingest],
  );

  // ── Initial-Load ───────────────────────────────────────────────────────
  // Generations-Guard gegen StrictMode-Doppel-Effekte + unmount:
  // eine veraltete Lauf-Nummer wird nicht weiterverarbeitet.

  useEffect(() => {
    const gen = ++loadGenRef.current;
    const isCurrent = (): boolean => gen === loadGenRef.current;
    setMessages([]);
    loadedConversationRef.current = null;
    setError(null);
    setHasMore(false);
    setCatchUpNotice(null);
    setTyping(EMPTY_TYPING);
    pendingRef.current = new Map();
    pendingControlsRef.current = new Map();
    // Erst wenn die Konversation wirklich vorliegt, gilt der State als
    // initialisiert. So gibt es keinen Frame mit alten Messages unter neuer ID.
    const nextStateConversationId =
      conversationId !== null && conversationAvailable ? conversationId : null;
    setStateConversationId(nextStateConversationId);
    // Synchron für Event-Guards, noch vor dem nächsten Render.
    stateConversationIdRef.current = nextStateConversationId;
    if (conversationId === null || e2ee === null) {
      setLoading(false);
      return;
    }
    if (!conversationAvailable) {
      // Konversationsliste ist noch nicht nachgezogen; Effekt läuft erneut,
      // sobald `conversationAvailable` true wird.
      setLoading(true);
      return;
    }
    setLoading(true);
    void (async () => {
      try {
        const page = await apiClient.listMessages({ conversationId, limit: INITIAL_LIMIT });
        if (!isCurrent()) return;
        const ordered = sortAndDedupeMessages(page.messages);
        let conversationForDecrypt = conversationRef.current;
        if (conversationForDecrypt === null) {
          conversationForDecrypt = await apiClient
            .getConversation(conversationId)
            .catch(() => null);
          if (!isCurrent()) return;
          if (conversationForDecrypt !== null) conversationRef.current = conversationForDecrypt;
        }
        const conversationForLoop = conversationForDecrypt;
        // EIN serialisierter Block (Sender-Keys/Ratchet-Reihenfolge!).
        await enqueueDecrypt(async () => {
          let collected: ChatMessageView[] = [];
          if (conversationForLoop !== null && isCurrent()) {
            for (const message of ordered) {
              const event = await e2ee.decryptMessage({
                message,
                conversation: conversationForLoop,
              });
              if (event.type === 'undecryptable' && message.kind === 'control') {
                pendingControlsRef.current.set(message.id, message);
                continue;
              }
              collected = applyDecryptedEvent(collected, event);
            }
            // History: gemerkte call_key nach etwaiger Distribution nachziehen.
            const retried = await retryControls(e2ee, conversationForLoop);
            for (const event of retried) collected = applyDecryptedEvent(collected, event);
          }
          if (!isCurrent()) return;
          // mergen statt ersetzen: eingehende/optimistische Nachrichten behalten.
          setMessages((current) => mergeOlderMessages(collected, current));
          loadedConversationRef.current = conversationId;
          setHasMore(page.hasMore);
        });
        if (!isCurrent()) return;
        await drainBufferedMessages(conversationId);
      } catch (cause) {
        if (!isCurrent()) return;
        setError(
          cause instanceof Error
            ? cause.message
            : translate(readStoredLanguage(), 'chat.error.loadMessages'),
        );
      } finally {
        if (isCurrent()) setLoading(false);
      }
    })();
    return () => {
      // invalidiert diesen Lauf (cleanup bei StrictMode-Remount/Unmount)
      loadGenRef.current += 1;
    };
  }, [conversationId, conversationAvailable, drainBufferedMessages, e2ee, enqueueDecrypt, retryControls]);

  // ── msg.new + typing ───────────────────────────────────────────────────

  const subscribeEvents = chat.subscribeEvents;
  useEffect(() => {
    return subscribeEvents((event) => {
      const activeId = conversationIdRef.current;
      if (activeId === null) return;
      if (event.type === 'msg.new') {
        // Auch Events für die alte Konversation werden gepuffert, nie in den
        // aktiven State der neuen Konversation übernommen.
        if (event.conversationId === activeId) void ingest(event.message);
        else bufferMessage(event.message);
        return;
      }
      if (event.type === 'typing' && event.conversationId === activeId) {
        if (
          stateConversationIdRef.current !== activeId ||
          loadedConversationRef.current !== activeId
        ) {
          return;
        }
        const key = event.userId;
        if (myUserId !== null && key === myUserId) return;
        setTyping((current) =>
          event.state === 'start'
            ? addTyping(current, key, Date.now())
            : removeTyping(current, key),
        );
      }
      // read.updated wird in useChat global nach conversationId geführt.
    });
  }, [bufferMessage, subscribeEvents, ingest, myUserId]);

  // Typing-Pruning (6 s).
  useEffect(() => {
    const timer = setInterval(() => setTyping((current) => pruneTyping(current, Date.now())), 1000);
    return () => clearInterval(timer);
  }, []);

  // ── Catch-up nach (Wieder-)Verbinden (PROTOCOL §11: `after=<seq>`) ──────
  // Verpasste Nachrichten aus der Trennungszeit nachladen und wie gewohnt
  // einsortieren/deduplizieren.

  const socketStatus = chat.socketStatus;
  const catchUpTrackerRef = useRef(INITIAL_CATCH_UP_TRACKER);
  useEffect(() => {
    // Nicht offen → Zustand zurücksetzen, damit der nächste `open` nachlädt.
    if (socketStatus !== 'open') {
      catchUpTrackerRef.current = INITIAL_CATCH_UP_TRACKER;
      return;
    }
    // Erst nach Initial-Load / bekannter seq nachladen.
    if (loading) return;
    if (conversationId === null || e2ee === null) return;
    // Cursor gehört zum aktuellen State — nie über Konversationsgrenzen nutzen.
    if (loadedConversationRef.current !== conversationId) return;
    const conv = conversationRef.current;
    if (conv === null) return;
    const after = highestSeq(messagesRef.current);
    if (after === null) return; // Initial-Load übernimmt die Erstbefüllung.

    const step = nextCatchUp(catchUpTrackerRef.current, true, false);
    catchUpTrackerRef.current = step.tracker;
    if (!step.shouldCatchUp) return;

    let cancelled = false;
    void (async () => {
      try {
        // Seitenweise bis `hasMore === false` (oder Obergrenze erreicht).
        const result = await fetchCatchUp(
          (input) => apiClient.listMessages(input),
          conversationId,
          after,
        );
        const ordered = sortAndDedupeMessages(result.messages).filter(
          (message) => !isKnownMessage(messagesRef.current, message.id),
        );
        const events: DecryptedEvent[] = [];
        for (const message of ordered) {
          const event = await enqueueDecrypt(() =>
            e2ee.decryptMessage({ message, conversation: conv }),
          );
          if (event.type === 'undecryptable' && message.kind === 'control') {
            pendingControlsRef.current.set(message.id, message);
            continue;
          }
          events.push(event);
        }
        // Nach dem Nachladen: gemerkte call_key ggf. erneut versuchen.
        const retried = await enqueueDecrypt(() => retryControls(e2ee, conv));
        if (cancelled) return;
        const all = [...events, ...retried];
        if (all.length > 0) setMessages((current) => all.reduce(applyDecryptedEvent, current));
        if (result.truncated) {
          setCatchUpNotice(translate(readStoredLanguage(), 'chat.catchUp.truncated'));
        }
      } catch (cause) {
        // Catch-up ist best-effort; keine harte Fehlermeldung.
        console.warn('[nexus] Catch-up nach Reconnect fehlgeschlagen:', cause);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [socketStatus, loading, conversationId, e2ee, enqueueDecrypt, retryControls]);

  // Gesperrt (e2ee === null): keine Klartexte im State behalten.
  useEffect(() => {
    if (e2ee !== null) return;
    setMessages([]);
    loadedConversationRef.current = null;
    setTyping(EMPTY_TYPING);
    setError(null);
    setSendError(null);
    setCatchUpNotice(null);
    pendingRef.current = new Map();
    pendingControlsRef.current = new Map();
    // Unverschlüsselte Wartende sind Klartext — beim Sperren nicht behalten.
    awaitingEncryptionRef.current = new Map();
    setAwaitingCounts({});
  }, [e2ee]);

  // ── Lesestand ──────────────────────────────────────────────────────────

  const markConversationRead = chat.markConversationRead;
  const markRead = useCallback((): void => {
    if (conversationId === null) return;
    // Lesebestätigungen sind abschaltbar: dann bleibt der eigene Lesestand
    // lokal, andere Lesestände werden weiterhin angezeigt.
    if (!currentPreferences().chat.readReceipts) return;
    // Während eines Konversationswechsels gehören `messages` noch zur alten ID.
    if (!readyRef.current) return;
    if (!viewVisible()) return;
    const seq = highestSeq(messagesRef.current);
    if (seq === null) return;
    void markConversationRead(conversationId, seq);
  }, [conversationId, markConversationRead]);

  useEffect(() => {
    markRead();
  }, [messages, markRead]);

  /**
   * Dauerhafter „ab hier neu"-Marker: einmal pro Öffnen (Chat-Wechsel) auf
   * die höchste zu diesem Zeitpunkt sichtbare Sequenz setzen. Während der
   * Sitzung eintreffende Nachrichten verschieben ihn nicht — genau das macht
   * „neu seit" aussagekräftig. Beim Verlassen bleibt er bestehen.
   */
  const markerSetForRef = useRef<string | null>(null);
  useEffect(() => {
    if (conversationId === null || !readyRef.current || loading) return;
    if (markerSetForRef.current === conversationId) return;
    const baseline = baselineSeqFor(messagesRef.current);
    if (baseline === null) return;
    markerSetForRef.current = conversationId;
    setUnreadMarker(conversationId, baseline);
  }, [conversationId, loading, messages]);

  useEffect(() => {
    // Chat-Wechsel zurücksetzen, damit der nächste Chat seinen Marker setzt.
    markerSetForRef.current = null;
  }, [conversationId]);

  useEffect(() => {
    const onVisibility = (): void => markRead();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onVisibility);
    };
  }, [markRead]);

  const readByUser = useMemo(
    () => (conversationId !== null ? (chat.readState[conversationId] ?? {}) : {}),
    [chat.readState, conversationId],
  );

  // ── Älter laden ────────────────────────────────────────────────────────

  const loadOlder = useCallback(async (): Promise<void> => {
    if (conversationId === null || e2ee === null || loadingOlder || !hasMore) return;
    if (!readyRef.current) return;
    const targetConversationId = conversationId;
    const isStillCurrent = (): boolean =>
      conversationIdRef.current === targetConversationId &&
      stateConversationIdRef.current === targetConversationId &&
      loadedConversationRef.current === targetConversationId;
    const conv = conversationRef.current;
    if (conv === null) return;
    setLoadingOlder(true);
    try {
      const page = await fetchOlderPage(
        (input) => apiClient.listMessages(input),
        conversationId,
        oldestSeq(messagesRef.current),
        INITIAL_LIMIT,
      );
      const ordered = sortAndDedupeMessages(page.messages).filter(
        (message) => !isKnownMessage(messagesRef.current, message.id),
      );
      // sequenziell entschlüsseln (Sender-Keys-Reihenfolge) und auf die
      // GESAMTE Liste anwenden (Reaktionen/Edits/Deletes aus älteren Seiten).
      let working = [...messagesRef.current];
      for (const message of ordered) {
        const event = await enqueueDecrypt(() =>
          e2ee.decryptMessage({ message, conversation: conv }),
        );
        if (event.type === 'undecryptable' && message.kind === 'control') {
          pendingControlsRef.current.set(message.id, message);
          continue;
        }
        working = applyDecryptedEvent(working, event);
      }
      // Distribution evtl. gerade nachgeladen → gemerkte call_key erneut.
      const retried = await enqueueDecrypt(() => retryControls(e2ee, conv));
      for (const event of retried) working = applyDecryptedEvent(working, event);
      if (!isStillCurrent()) return;
      setMessages(working);
      setHasMore(page.hasMore);
    } catch (cause) {
      if (!isStillCurrent()) return;
      setError(
        cause instanceof Error
          ? cause.message
          : translate(readStoredLanguage(), 'chat.error.loadOlder'),
      );
    } finally {
      setLoadingOlder(false);
    }
  }, [conversationId, e2ee, enqueueDecrypt, retryControls, hasMore, loadingOlder]);

  // ── Senden ─────────────────────────────────────────────────────────────

  const reloadConversations = chat.reloadConversations;

  /**
   * Nach epochbezogenem 400: frische Konversation (neue `keyEpoch`) laden,
   * Kontext/Liste aktualisieren (zeigt den Epochen-Hinweis) und den Cursor im
   * Ref auf die neuere Epoche setzen.
   */
  const refreshConversationForEpoch = useCallback(async (): Promise<void> => {
    if (conversationId === null) return;
    try {
      const fresh = await apiClient.getConversation(conversationId);
      conversationRef.current = resolveConversationForSend(conversationRef.current, fresh);
    } catch {
      // Liste dennoch neu laden; der Refresh unten kann den Fehler beheben.
    }
    void reloadConversations();
  }, [conversationId, reloadConversations]);

  const sendPayload = useCallback(
    async (
      payload: OutgoingPayload,
      optimistic?: (clientId: string) => ChatMessageView | null,
    ): Promise<void> => {
      const conv = conversationRef.current;
      const e2eeInstance = e2ee;
      if (conversationId === null || conv === null || e2eeInstance === null) {
        throw new Error('Keine Konversation oder E2EE nicht bereit.');
      }
      // Niemals mit dem State der vorherigen Konversation senden.
      if (!readyRef.current || conv.id !== conversationId) {
        throw new Error('Konversation wird gewechselt. Bitte erneut senden.');
      }
      const senderUserId = myUserIdRef.current ?? '';
      const senderDeviceId = apiClient.currentDeviceId ?? '';
      // Monoton: Reihenfolge bleibt auch bei mehreren Nachrichten pro ms stabil.
      const createdAt = nextOutboxTimestamp();

      setSending(true);
      setSendError(null);

      // Sendekonversation festhalten: wechselt der Nutzer während des Sendens,
      // dürfen Ergebnis-Updates NICHT im neuen Thread erscheinen.
      const sendConversationId = conversationId;
      const patchSend = (updater: (list: ChatMessageView[]) => ChatMessageView[]): void => {
        if (conversationIdRef.current !== sendConversationId) return;
        setMessages(updater);
      };

      // Zielgeräte holen (403 nach Mitgliederwechsel / neue Epoche!). Offline
      // greift der Geräte-Cache; ohne Cache wird der Send *nicht* verworfen,
      // sondern wartet (nur im Speicher) auf die nächste Verbindung.
      let devices: ConversationDevice[];
      try {
        devices = await loadDevicesForSend(conversationId);
      } catch (cause) {
        if (classifySendError(cause) !== 'transient') {
          // Echtes 4xx (z. B. 403/404): wie bisher endgültig „Nicht gesendet".
          const tempClientId = crypto.randomUUID();
          const failed = makeFailedLocal({
            clientId: tempClientId,
            senderUserId,
            senderDeviceId,
            createdAt,
            payload,
          });
          if (failed !== null) {
            pendingRef.current.set(tempClientId, { payload, requests: null });
            patchSend((current) => insertMessageSorted(current, failed));
          }
          setSending(false);
          const message = cause instanceof Error ? cause.message : 'Senden fehlgeschlagen.';
          if (conversationIdRef.current === sendConversationId) setSendError(message);
          throw new Error(message);
        }
        // Offline: Platzhalter sichtbar machen, Klartext nur im RAM merken.
        const placeholderId = crypto.randomUUID();
        const placeholder = optimistic ? optimistic(placeholderId) : null;
        if (placeholder !== null) {
          patchSend((current) =>
            insertMessageSorted(current, { ...placeholder, status: 'queued' }),
          );
        }
        const sameConversation = conversationIdRef.current === conversationId;
        awaitingEncryptionRef.current.set(placeholderId, {
          conversationId,
          payload,
          createdAt,
          optimistic: optimistic ?? null,
        });
        markOutboxWork();
        syncAwaitingCounts();
        setSending(false);
        if (sameConversation) scheduleOutboxRetryRef.current();
        return;
      }

      let result;
      try {
        result = await e2eeInstance.encryptForConversation({
          conversation: conv,
          devices,
          payload,
        });
      } catch (cause) {
        // Verschlüsselung fehlgeschlagen → lokale „nicht gesendet"-Nachricht + Retry.
        // Hier gibt es noch keinen Ciphertext, also auch keinen Outbox-Eintrag.
        const tempClientId = crypto.randomUUID();
        const failed = makeFailedLocal({
          clientId: tempClientId,
          senderUserId,
          senderDeviceId,
          createdAt,
          payload,
        });
        if (failed !== null) {
          pendingRef.current.set(tempClientId, { payload, requests: null });
          patchSend((current) => insertMessageSorted(current, failed));
        }
        setSending(false);
        const message = cause instanceof Error ? cause.message : 'Verschlüsseln fehlgeschlagen.';
        if (conversationIdRef.current === sendConversationId) setSendError(message);
        throw new Error(message);
      }

      const clientId = result.local.clientId;
      // Optimistisch einfügen („wird gesendet").
      const optimisticView = optimistic ? optimistic(clientId) : null;
      if (optimisticView !== null)
        patchSend((current) => insertMessageSorted(current, optimisticView));
      // Klartext nur für den manuellen Retry dieser Sitzung (nie persistiert).
      pendingRef.current.set(clientId, { payload, requests: result.requests });

      // 1) Ciphertext ZUERST in die Outbox — ein Reload/Absturz verliert nichts.
      const entry: OutboxEntry = {
        clientId,
        conversationId,
        payload: { kind: result.local.kind, requests: result.requests },
        createdAt,
        attempts: 0,
        lastError: null,
        lastAttemptAt: null,
      };
      await enqueueOutboxEntry(entry).catch(() => undefined);
      markOutboxWork();

      // 2) Sofort einen Versuch; Ergebnis entscheidet „gesendet" vs. „wartet".
      //    Ist noch eine ältere Nachricht derselben Konversation offen (Backoff),
      //    wird NICHT gesendet: die Reihenfolge darf nicht vertauscht werden.
      const earlier = await listOutboxEntries(conversationId).then(
        (entries) => hasEarlierPendingEntry(entry, entries),
        () => false,
      );
      if (earlier) {
        patchSend((current) => setMessageStatus(current, clientId, 'queued'));
        setSending(false);
        await refreshOutboxCounts();
        scheduleOutboxRetryRef.current();
        return;
      }

      if (!claimOutboxClient(clientId)) {
        // Ein paralleler Lauf (z. B. Reconnect) hat den Eintrag übernommen;
        // dessen Ergebnis aktualisiert die Nachricht.
        setSending(false);
        return;
      }
      let attempt;
      try {
        attempt = await attemptOutboxEntry(entry, {
          transport: outboxTransportRef.current,
          notify: false,
        });
      } finally {
        releaseOutboxClient(clientId);
      }

      if (attempt.outcome === 'sent') {
        const serverMessage = attempt.serverMessage ?? null;
        if (serverMessage !== null) {
          const event = syntheticEventFromPayload(serverMessage, payload, clientId);
          if (event !== null) patchSend((current) => applyDecryptedEvent(current, event));
        } else {
          patchSend((current) => setMessageStatus(current, clientId, 'sent'));
        }
        pendingRef.current.delete(clientId);
        await refreshOutboxCounts();
        setSending(false);
        return;
      }

      if (attempt.outcome === 'terminal') {
        // 4xx bleibt wie bisher: sichtbar „Nicht gesendet" + manueller Retry.
        // Veraltete Epoche (400): alte Requests sind toter Ballast → Retry
        // verschlüsselt frisch mit der neu geladenen Konversation.
        if (shouldResendFreshAfter400(attempt.cause)) {
          const pending = pendingRef.current.get(clientId);
          if (pending !== undefined)
            pendingRef.current.set(clientId, { payload: pending.payload, requests: null });
          await refreshConversationForEpoch();
        }
        const message = attempt.error ?? 'Senden fehlgeschlagen.';
        patchSend((current) => setMessageStatus(current, clientId, 'failed', message));
        if (conversationIdRef.current === sendConversationId) {
          setSendError(message); // Sendefehler → Alert + Retry (nur im Sendethread)
        }
        await refreshOutboxCounts();
        setSending(false);
        throw new Error(message);
      }

      // Netz-/5xx-Fehler: Eintrag bleibt, Nachricht zeigt „wartet auf Verbindung".
      patchSend((current) => setMessageStatus(current, clientId, 'queued'));
      setSending(false);
      await refreshOutboxCounts();
      scheduleOutboxRetryRef.current();
      if (attempt.outcome === 'exhausted') {
        patchSend((current) =>
          setMessageStatus(
            current,
            clientId,
            'failed',
            attempt.error ?? 'Senden fehlgeschlagen.',
          ),
        );
      }
    },
    [
      conversationId,
      e2ee,
      loadDevicesForSend,
      markOutboxWork,
      refreshConversationForEpoch,
      refreshOutboxCounts,
      syncAwaitingCounts,
    ],
  );

  const sendText = useCallback(
    async (body: string, replyToMessageId?: string | null): Promise<void> => {
      if (body.trim() === '') return;
      const payload: OutgoingPayload = {
        type: 'text',
        body,
        ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
      };
      const senderUserId = myUserIdRef.current ?? '';
      const senderDeviceId = apiClient.currentDeviceId ?? '';
      const createdAt = new Date().toISOString();
      await sendPayload(payload, (clientId) =>
        makeOptimisticText({
          clientId,
          senderUserId,
          senderDeviceId,
          body,
          replyToMessageId: replyToMessageId ?? null,
          createdAt,
        }),
      );
    },
    [sendPayload],
  );

  const sendFile = useCallback(
    async (
      file: File,
      caption?: string | null,
      onProgress?: (stage: SendFileStage, progress: number) => void,
    ): Promise<void> => {
      const e2eeInstance = e2ee;
      if (e2eeInstance === null) throw new Error('E2EE nicht bereit.');
      onProgress?.('reading', 0);
      const bytes = new Uint8Array(await file.arrayBuffer());
      onProgress?.('reading', 1);
      onProgress?.('encrypting', 0);
      onProgress?.('uploading', 0);
      const reference = await e2eeInstance
        .encryptAndUploadFile({
          bytes,
          name: file.name,
          mime: file.type !== '' ? file.type : 'application/octet-stream',
        })
        .catch(() => {
          // Sichtbarer Fehler statt stillem Spinner-Abbruch (z. B. kein S3/SeaweedFS).
          const uploadError = translate(readStoredLanguage(), 'chat.error.upload');
          setSendError(uploadError);
          throw new Error(uploadError);
        });
      onProgress?.('uploading', 1);
      onProgress?.('sending', 0);
      const payload: OutgoingPayload = {
        type: 'file',
        attachments: [reference],
        caption: caption ?? null,
      };
      const senderUserId = myUserIdRef.current ?? '';
      const senderDeviceId = apiClient.currentDeviceId ?? '';
      const createdAt = new Date().toISOString();
      await sendPayload(payload, (clientId) =>
        makeOptimisticFile({
          clientId,
          senderUserId,
          senderDeviceId,
          attachments: [reference],
          caption: caption ?? null,
          createdAt,
        }),
      );
      onProgress?.('done', 1);
    },
    [e2ee, sendPayload],
  );

  const sendReaction = useCallback(
    async (targetMessageId: string, emoji: string, action: 'add' | 'remove'): Promise<void> => {
      try {
        await sendPayload({ type: 'reaction', targetMessageId, emoji, action });
      } catch {
        // sendError gesetzt; Reaktion nicht kritisch.
      }
    },
    [sendPayload],
  );

  const sendEdit = useCallback(
    async (targetMessageId: string, body: string): Promise<void> => {
      // Lokale Historie VOR dem Senden festhalten: der Server speichert keine
      // früheren Fassungen, und nach dem Senden ist der alte Text weg.
      const previous = messagesRef.current.find((message) => message.id === targetMessageId);
      const activeConversationId = conversationIdRef.current;
      if (
        previous !== undefined &&
        myUserIdRef.current !== null &&
        activeConversationId !== null &&
        previous.senderUserId === myUserIdRef.current &&
        typeof previous.body === 'string'
      ) {
        recordRevision({
          conversationId: activeConversationId,
          messageId: targetMessageId,
          previousBody: previous.body,
          newBody: body,
        });
      }
      try {
        await sendPayload({ type: 'edit', targetMessageId, body });
      } catch {
        // sendError gesetzt.
      }
    },
    [sendPayload],
  );

  const sendDelete = useCallback(
    async (targetMessageId: string): Promise<void> => {
      try {
        await sendPayload({ type: 'delete', targetMessageId });
      } catch {
        // sendError gesetzt.
      }
    },
    [sendPayload],
  );

  const retryMessage = useCallback(
    async (clientId: string): Promise<void> => {
      const pending = pendingRef.current.get(clientId);
      // Offline (noch nicht verschlüsselt) gemerkt: jetzt Verschlüsselung
      // versuchen und normal weitersenden.
      if (awaitingEncryptionRef.current.has(clientId)) {
        setSendError(null);
        setMessages((current) => setMessageStatus(current, clientId, 'sending'));
        const known = new Set(conversationsRef.current.map((item) => item.id));
        await encryptAwaiting(known);
        await flushOutboxNow('reconnect');
        return;
      }
      // Nach einem Reload ist der Klartext weg; der Ciphertext kann aber noch
      // in der Outbox liegen (z. B. erschöpft) → reinen Ciphertext-Resend nutzen.
      if (pending === undefined) {
        const entry = await listOutboxEntries().then(
          (entries) => entries.find((item) => item.clientId === clientId) ?? null,
          () => null,
        );
        if (entry === null) return;
        setSendError(null);
        setSending(true);
        setMessages((current) => setMessageStatus(current, clientId, 'sending'));
        if (!claimOutboxClient(clientId)) {
          setSending(false);
          return;
        }
        try {
          // Manueller Retry zählt nicht als automatischer Versuch: Grenze
          // zurücksetzen, damit ein erschöpfter Eintrag wieder versucht wird.
          const attempt = await attemptOutboxEntry(
            { ...entry, attempts: 0, lastAttemptAt: null },
            { transport: outboxTransportRef.current, notify: false },
          );
          if (attempt.outcome === 'sent') {
            const serverMessage = attempt.serverMessage ?? null;
            if (serverMessage !== null) {
              const pendingPlain = pendingRef.current.get(clientId);
              const synthetic =
                pendingPlain !== undefined
                  ? syntheticEventFromPayload(serverMessage, pendingPlain.payload, clientId)
                  : null;
              if (synthetic !== null) {
                setMessages((current) => applyDecryptedEvent(current, synthetic));
              }
            } else {
              setMessages((current) => setMessageStatus(current, clientId, 'sent'));
            }
            pendingRef.current.delete(clientId);
          } else {
            setMessages((current) =>
              setMessageStatus(
                current,
                clientId,
                attempt.outcome === 'retry' ? 'queued' : 'failed',
                attempt.error,
              ),
            );
            if (attempt.outcome !== 'retry') {
              setSendError(attempt.error ?? 'Senden fehlgeschlagen.');
            } else {
              scheduleOutboxRetryRef.current();
            }
          }
          await refreshOutboxCounts();
        } finally {
          releaseOutboxClient(clientId);
          setSending(false);
        }
        return;
      }
      setSendError(null);

      // Original-Requests vorhanden: identische clientId erneut senden
      // (idempotent, keine Duplikate bei unklarem Netzwerkfehler).
      if (pending.requests !== null && conversationId !== null) {
        setSending(true);
        setMessages((current) => setMessageStatus(current, clientId, 'sending'));
        if (!claimOutboxClient(clientId)) {
          setSending(false);
          return;
        }
        try {
          // Bestehenden Eintrag (falls vorhanden) übernehmen, damit `createdAt`
          // und damit die Position in der Sende-Reihenfolge erhalten bleiben.
          const existing = await listOutboxEntries().then(
            (entries) => entries.find((item) => item.clientId === clientId) ?? null,
            () => null,
          );
          const entry: OutboxEntry = existing ?? {
            clientId,
            conversationId,
            payload: { kind: kindForPayload(pending.payload), requests: pending.requests },
            createdAt: nextOutboxTimestamp(),
            attempts: 0,
            lastError: null,
            lastAttemptAt: null,
          };
          const attempt = await attemptOutboxEntry(entry, {
            transport: outboxTransportRef.current,
            notify: false,
          });
          if (attempt.outcome === 'sent') {
            const serverMessage = attempt.serverMessage ?? null;
            if (serverMessage !== null) {
              const event = syntheticEventFromPayload(serverMessage, pending.payload, clientId);
              if (event !== null) setMessages((current) => applyDecryptedEvent(current, event));
            } else {
              setMessages((current) => setMessageStatus(current, clientId, 'sent'));
            }
            pendingRef.current.delete(clientId);
          } else {
            // Auch beim Resend kann die Epoche inzwischen veraltet sein → künftig
            // frisch verschlüsseln (kein Endlos-400).
            if (shouldResendFreshAfter400(attempt.cause)) {
              const current = pendingRef.current.get(clientId);
              if (current !== undefined)
                pendingRef.current.set(clientId, { payload: current.payload, requests: null });
              await refreshConversationForEpoch();
            }
            const message = attempt.error ?? 'Senden fehlgeschlagen.';
            setMessages((current) =>
              setMessageStatus(
                current,
                clientId,
                attempt.outcome === 'retry' ? 'queued' : 'failed',
                message,
              ),
            );
            if (attempt.outcome === 'retry') scheduleOutboxRetryRef.current();
            else setSendError(message);
          }
          await refreshOutboxCounts();
        } finally {
          releaseOutboxClient(clientId);
          setSending(false);
        }
        return;
      }

      // Frisch verschlüsseln (Verschlüsselung war fehlgeschlagen ODER
      // epochbezogener 400). Vorher die Konversation neu laden, damit die
      // aktuelle `keyEpoch` verwendet wird.
      await refreshConversationForEpoch();
      const payload = pending.payload;
      setMessages((current) =>
        current.filter((m) => !(m.local === true && m.clientId === clientId)),
      );
      pendingRef.current.delete(clientId);
      const senderUserId = myUserIdRef.current ?? '';
      const senderDeviceId = apiClient.currentDeviceId ?? '';
      const createdAt = new Date().toISOString();
      try {
        if (payload.type === 'text') {
          await sendPayload(payload, (newClientId) =>
            makeOptimisticText({
              clientId: newClientId,
              senderUserId,
              senderDeviceId,
              body: payload.body,
              replyToMessageId: payload.replyToMessageId ?? null,
              createdAt,
            }),
          );
        } else if (payload.type === 'file') {
          await sendPayload(payload, (newClientId) =>
            makeOptimisticFile({
              clientId: newClientId,
              senderUserId,
              senderDeviceId,
              attachments: payload.attachments,
              caption: payload.caption ?? null,
              createdAt,
            }),
          );
        } else {
          await sendPayload(payload);
        }
      } catch {
        // sendError gesetzt.
      }
    },
    [
      conversationId,
      sendPayload,
      refreshConversationForEpoch,
      refreshOutboxCounts,
      encryptAwaiting,
      flushOutboxNow,
    ],
  );

  // ── Typing ausgehend ───────────────────────────────────────────────────

  const typingStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingActiveRef = useRef(false);
  const lastTypingStartAt = useRef<number | null>(null);

  const sendTyping = chat.sendTyping;
  const clearTypingStopTimer = useCallback((): void => {
    if (typingStopTimer.current !== null) {
      clearTimeout(typingStopTimer.current);
      typingStopTimer.current = null;
    }
  }, []);

  const stopTyping = useCallback((): void => {
    clearTypingStopTimer();
    if (typingActiveRef.current && conversationId !== null) {
      sendTyping(conversationId, 'stop');
    }
    typingActiveRef.current = false;
    lastTypingStartAt.current = null;
  }, [sendTyping, conversationId, clearTypingStopTimer]);

  const notifyTyping = useCallback((): void => {
    if (conversationId === null) return;
    if (!currentPreferences().chat.typingSend) return;
    if (!readyRef.current) return;
    const now = Date.now();
    if (!typingActiveRef.current || shouldSendTypingStart(lastTypingStartAt.current, now)) {
      sendTyping(conversationId, 'start');
      lastTypingStartAt.current = now;
      typingActiveRef.current = true;
    }
    clearTypingStopTimer();
    typingStopTimer.current = setTimeout(() => stopTyping(), TYPING_STOP_DELAY_MS);
  }, [sendTyping, conversationId, clearTypingStopTimer, stopTyping]);

  useEffect(() => clearTypingStopTimer, [clearTypingStopTimer]);
  useEffect(() => () => stopTyping(), [conversationId, stopTyping]);

  // ── Abgeleitete Werte ──────────────────────────────────────────────────

  const visibleMessages = useMemo(
    () =>
      messages.filter(
        (m) => m.undecryptable !== undefined || (m.kind !== 'reaction' && m.kind !== 'control'),
      ),
    [messages],
  );

  // Lokaler Mention-Index für Liste/Header; nur bereits entschlüsselte Inhalte.
  useEffect(() => {
    if (conversation === null || myUserId === null) return;
    recordMentionSeqs(
      conversation.id,
      mentionSeqNumbers(messages, conversation.members, myUserId),
    );
  }, [messages, conversation, myUserId]);

  const reactionsFor = useCallback(
    (messageId: string): ReactionSummary[] => aggregateReactions(messages, messageId, myUserId),
    [messages, myUserId],
  );

  const typingUsers = useMemo(
    () =>
      preferences.chat.typingShow
        ? activeTypingKeys(typing, Date.now(), myUserId !== null ? [myUserId] : [])
        : [],
    [typing, myUserId, preferences.chat.typingShow],
  );

  const reactionsForReady = ready ? reactionsFor : (): ReactionSummary[] => [];
  const outboxPending = conversationId !== null ? (outboxCounts[conversationId] ?? 0) : 0;
  const outboxFailed = conversationId !== null ? (outboxFailedCounts[conversationId] ?? 0) : 0;
  const awaitingEncryption = conversationId !== null ? (awaitingCounts[conversationId] ?? 0) : 0;

  return {
    conversation,
    ready,
    messages: ready ? messages : [],
    loading: ready ? loading : conversationId !== null,
    error: ready ? error : null,
    hasMore: ready ? hasMore : false,
    loadingOlder: ready ? loadingOlder : false,
    loadOlder,
    visibleMessages: ready ? visibleMessages : [],
    reactionsFor: reactionsForReady,
    sending: ready ? sending : false,
    sendError: ready ? sendError : null,
    clearSendError: () => setSendError(null),
    sendText,
    sendFile,
    sendReaction,
    sendEdit,
    sendDelete,
    retryMessage,
    /** Anzahl der Nachrichten dieser Konversation, die auf Verbindung warten. */
    outboxPending: ready ? outboxPending + awaitingEncryption : 0,
    /** Davon endgültig fehlgeschlagen (max. 10 Versuche) — manueller Retry. */
    outboxFailed: ready ? outboxFailed : 0,
    /** Manuell „Jetzt senden" (ignoriert Backoff, nur Ciphertext). */
    sendOutboxNow: () => flushOutboxNow('manual'),
    outboxFlushing: ready ? outboxFlushing : false,
    typingUsers: ready ? typingUsers : [],
    notifyTyping,
    stopTyping,
    readByUser: ready ? readByUser : {},
    myUserId,
    catchUpNotice: ready ? catchUpNotice : null,
  };
}

// ── Helfer ───────────────────────────────────────────────────────────────

function kindForPayload(payload: OutgoingPayload): MessageKind {
  switch (payload.type) {
    case 'text':
      return 'text';
    case 'file':
      return 'file';
    case 'reaction':
      return 'reaction';
    case 'edit':
    case 'delete':
    case 'call_key':
      return 'control';
  }
}

function makeFailedLocal(params: {
  clientId: string;
  senderUserId: string;
  senderDeviceId: string;
  createdAt: string;
  payload: OutgoingPayload;
}): ChatMessageView | null {
  if (params.payload.type === 'text') {
    return {
      ...makeOptimisticText({
        clientId: params.clientId,
        senderUserId: params.senderUserId,
        senderDeviceId: params.senderDeviceId,
        body: params.payload.body,
        replyToMessageId: params.payload.replyToMessageId ?? null,
        createdAt: params.createdAt,
      }),
      status: 'failed',
    };
  }
  if (params.payload.type === 'file') {
    return {
      ...makeOptimisticFile({
        clientId: params.clientId,
        senderUserId: params.senderUserId,
        senderDeviceId: params.senderDeviceId,
        attachments: params.payload.attachments,
        caption: params.payload.caption ?? null,
        createdAt: params.createdAt,
      }),
      status: 'failed',
    };
  }
  return null;
}
