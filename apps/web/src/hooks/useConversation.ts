import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage, ConversationSummary, SendMessageRequest } from '@nexus/protocol';
import type { DecryptedEvent, NexusE2EE, OutgoingPayload } from '@nexus/sdk';
import { apiClient } from '../lib/client';
import { enqueueDecrypt } from '../lib/decryptQueue';
import { useE2EE } from '../e2ee/E2EEProvider';
import { useChat } from './useChat';
import { readStoredLanguage, translate } from '../i18n/I18nProvider';
import { currentPreferences, usePreferences } from '../lib/preferences';
import { mentionSeqNumbers } from '../chat/mentions';
import { recordMentionSeqs } from '../chat/mentionStore';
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
      const e2eeInstance = e2ee;
      const conv = conversationRef.current;
      if (!e2eeInstance || !conv) return;
      // Dedupe VOR dem Entschlüsseln (Doppelzustellung Initial-Load + msg.new).
      if (isKnownMessage(messagesRef.current, message.id)) return;
      await enqueueDecrypt(async () => {
        const event = await e2eeInstance.decryptMessage({ message, conversation: conv });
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
        setMessages((current) => applyDecryptedEvent(current, event));

        if (event.type === 'key_distribution') {
          // Distribution ist jetzt gespeichert → gemerkte Control-Nachrichten
          // in Reihenfolge erneut versuchen (im selben serialisierten Block).
          const retried = await retryControls(e2eeInstance, conv);
          if (retried.length > 0) {
            setMessages((current) => retried.reduce(applyDecryptedEvent, current));
          }
        }
      });
    },
    [e2ee, enqueueDecrypt, retryControls],
  );

  // ── Initial-Load ───────────────────────────────────────────────────────
  // Generations-Guard gegen StrictMode-Doppel-Effekte + unmount:
  // eine veraltete Lauf-Nummer wird nicht weiterverarbeitet.

  const loadGenRef = useRef(0);
  /** Für welche Konversation gilt der aktuelle `messages`-State? (Catch-up-Guard) */
  const loadedConversationRef = useRef<string | null>(null);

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
    setStateConversationId(
      conversationId !== null && conversationAvailable ? conversationId : null,
    );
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
  }, [conversationId, conversationAvailable, e2ee, enqueueDecrypt, retryControls]);

  // ── msg.new + typing ───────────────────────────────────────────────────

  const subscribeEvents = chat.subscribeEvents;
  useEffect(() => {
    if (conversationId === null) return;
    return subscribeEvents((event) => {
      if (event.type === 'msg.new' && event.conversationId === conversationId) {
        void ingest(event.message);
      } else if (event.type === 'typing' && event.conversationId === conversationId) {
        const key = event.userId;
        if (myUserId !== null && key === myUserId) return;
        setTyping((current) =>
          event.state === 'start'
            ? addTyping(current, key, Date.now())
            : removeTyping(current, key),
        );
      }
    });
  }, [conversationId, subscribeEvents, ingest, myUserId]);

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
      setMessages(working);
      setHasMore(page.hasMore);
    } catch (cause) {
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
      const createdAt = new Date().toISOString();

      setSending(true);
      setSendError(null);

      let result;
      try {
        // Zielgeräte frisch holen (403 nach Mitgliederwechsel / neue Epoche!).
        const devices = await apiClient.conversationDevices(conversationId);
        result = await e2eeInstance.encryptForConversation({
          conversation: conv,
          devices,
          payload,
        });
      } catch (cause) {
        // Verschlüsselung fehlgeschlagen → lokale „nicht gesendet"-Nachricht + Retry.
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
          setMessages((current) => insertMessageSorted(current, failed));
        }
        setSending(false);
        const message = cause instanceof Error ? cause.message : 'Verschlüsseln fehlgeschlagen.';
        setSendError(message);
        throw new Error(message);
      }

      const clientId = result.local.clientId;
      // Optimistisch einfügen.
      const optimisticView = optimistic ? optimistic(clientId) : null;
      if (optimisticView !== null)
        setMessages((current) => insertMessageSorted(current, optimisticView));
      pendingRef.current.set(clientId, { payload, requests: result.requests });

      try {
        // **requests sequenziell** in Sendereihenfolge (Key-Distribution zuerst!).
        let serverMessage: ChatMessage | null = null;
        for (const request of result.requests) {
          serverMessage = await apiClient.sendMessage(conversationId, request);
        }
        // Own-Message ersetzen (keine Duplikate; Sync-Push deduped per clientId/id).
        if (serverMessage !== null) {
          const event = syntheticEventFromPayload(serverMessage, payload, clientId);
          if (event !== null) setMessages((current) => applyDecryptedEvent(current, event));
        } else {
          setMessages((current) => setMessageStatus(current, clientId, 'sent'));
        }
        pendingRef.current.delete(clientId);
      } catch (cause) {
        // Veraltete Epoche (400): alte Requests sind toter Ballast → Retry
        // verschlüsselt frisch mit der neu geladenen Konversation.
        if (shouldResendFreshAfter400(cause)) {
          const entry = pendingRef.current.get(clientId);
          if (entry !== undefined)
            pendingRef.current.set(clientId, { payload: entry.payload, requests: null });
          await refreshConversationForEpoch();
        }
        const message = cause instanceof Error ? cause.message : 'Senden fehlgeschlagen.';
        setMessages((current) => setMessageStatus(current, clientId, 'failed', message));
        setSendError(message); // Sendefehler → Alert + Retry
        setSending(false);
        throw cause;
      }
      setSending(false);
    },
    [conversationId, e2ee, refreshConversationForEpoch],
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
      if (pending === undefined) return;
      setSendError(null);

      // Original-Requests vorhanden: identische clientId erneut senden
      // (idempotent, keine Duplikate bei unklarem Netzwerkfehler).
      if (pending.requests !== null && conversationId !== null) {
        setSending(true);
        setMessages((current) => setMessageStatus(current, clientId, 'sending'));
        try {
          let serverMessage: ChatMessage | null = null;
          for (const request of pending.requests) {
            serverMessage = await apiClient.sendMessage(conversationId, request);
          }
          if (serverMessage !== null) {
            const event = syntheticEventFromPayload(serverMessage, pending.payload, clientId);
            if (event !== null) setMessages((current) => applyDecryptedEvent(current, event));
          } else {
            setMessages((current) => setMessageStatus(current, clientId, 'sent'));
          }
          pendingRef.current.delete(clientId);
        } catch (cause) {
          // Auch beim Resend kann die Epoche inzwischen veraltet sein → künftig
          // frisch verschlüsseln (kein Endlos-400).
          if (shouldResendFreshAfter400(cause)) {
            const entry = pendingRef.current.get(clientId);
            if (entry !== undefined)
              pendingRef.current.set(clientId, { payload: entry.payload, requests: null });
            await refreshConversationForEpoch();
          }
          const message = cause instanceof Error ? cause.message : 'Senden fehlgeschlagen.';
          setMessages((current) => setMessageStatus(current, clientId, 'failed', message));
          setSendError(message);
        } finally {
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
    [conversationId, sendPayload, refreshConversationForEpoch],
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
    typingUsers: ready ? typingUsers : [],
    notifyTyping,
    stopTyping,
    readByUser: ready ? readByUser : {},
    myUserId,
    catchUpNotice: ready ? catchUpNotice : null,
  };
}

// ── Helfer ───────────────────────────────────────────────────────────────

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
