import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ChatSocket, type SocketStatus } from '@nexus/sdk';
import type {
  ConversationSummary,
  CreateConversationRequest,
  MyProfile,
  PresenceStatus,
  WsServerMessage,
} from '@nexus/protocol';
import { apiClient } from '../lib/client';
import { useAuth } from '../auth/AuthProvider';
import { readStoredLanguage, translate } from '../i18n/I18nProvider';
import { sortConversations } from '../chat/conversationSort';
import { isPreviewDecryptable } from '../chat/messageModel';
import { resetMentionStore } from '../chat/mentionStore';
import type { DirectoryUser, PresenceState, SettablePresence } from './useDirectory';

/** KeyEpoch-Hinweis (PROTOCOL §conversations: Epoche erhöht sich). */
export const KEY_EPOCH_NOTICE = 'Neue Epoche - Sender Keys werden beim nächsten Senden neu ausgehandelt';

/** Lokalisierter Epoche-Hinweis (Default Deutsch). */
export function keyEpochNotice(): string {
  return translate(readStoredLanguage(), 'chat.epoch.new');
}

export type ChatEventListener = (message: WsServerMessage) => void;

/**
 * Nach einem Beitritt per Einladungslink (`/join/:code`) gesetzte Ziel-ID.
 * Der ChatProvider konsumiert den Schlüssel einmalig und öffnet den Chat.
 */
export const OPEN_CONVERSATION_STORAGE_KEY = 'nexus.openConversation';

export interface ChatContextValue {
  // Socket
  socketStatus: SocketStatus;
  /** Roh-Events abonnieren (msg.new, typing, read.updated, conversation.* …). */
  subscribeEvents(listener: ChatEventListener): () => void;
  /** Typing senden. */
  sendTyping(conversationId: string, state: 'start' | 'stop'): void;
  // Präsenz
  myPresence: SettablePresence;
  setPresence(status: SettablePresence): void;
  presenceOf(userId: string): PresenceState;
  users: DirectoryUser[];
  // Identität
  myUserId: string | null;
  myProfile: MyProfile | null;
  currentDeviceId: string | null;
  // Konversationen
  conversations: ConversationSummary[];
  conversationsLoading: boolean;
  /** Mindestens ein Listenabruf abgeschlossen (Erfolg oder Fehler). */
  conversationsLoaded: boolean;
  conversationsError: string | null;
  reloadConversations(): Promise<void>;
  createConversation(input: { kind: 'dm' | 'group'; memberHandles: string[]; title?: string | undefined }): Promise<ConversationSummary>;
  updateConversationTitle(conversationId: string, title: string): Promise<ConversationSummary>;
  addConversationMember(conversationId: string, handle: string): Promise<ConversationSummary>;
  removeConversationMember(conversationId: string, userId: string): Promise<ConversationSummary>;
  setConversationMemberRole(
    conversationId: string,
    userId: string,
    role: 'admin' | 'member',
  ): Promise<ConversationSummary>;
  setConversationFavorite(conversationId: string, favorite: boolean): Promise<void>;
  setConversationArchived(conversationId: string, archived: boolean): Promise<void>;
  // Auswahl
  selectedConversationId: string | null;
  selectConversation(conversationId: string | null): void;
  // Lesestand
  /** conversationId → userId → höchste gelesene seq. */
  readState: Record<string, Record<string, number>>;
  markConversationRead(conversationId: string, messageSeq: number): Promise<void>;
  // Key-Epoch
  epochNotices: Record<string, string>;
  clearEpochNotice(conversationId: string): void;
}

const ChatContext = createContext<ChatContextValue | null>(null);

interface PresenceEntryState {
  status: PresenceState;
  lastSeenAt: string | null;
}

const SETTABLE_PRESENCE: readonly SettablePresence[] = ['online', 'idle', 'dnd'];

export function ChatProvider({ children }: { children: ReactNode }): ReactNode {
  const { profile } = useAuth();
  const myProfile = profile;
  const myUserId = profile?.user.id ?? null;
  const [socketStatus, setSocketStatus] = useState<SocketStatus>('idle');
  const [myPresence, setMyPresenceState] = useState<SettablePresence>('online');
  const myPresenceRef = useRef<SettablePresence>('online');
  const [presence, setPresence] = useState<Record<string, PresenceEntryState>>({});
  const [users, setUsers] = useState<DirectoryUser[]>([]);

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const conversationsRef = useRef<ConversationSummary[]>([]);
  conversationsRef.current = conversations;
  const [conversationsLoading, setConversationsLoading] = useState(false);
  const [conversationsLoaded, setConversationsLoaded] = useState(false);
  const [conversationsError, setConversationsError] = useState<string | null>(null);

  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const selectedConversationIdRef = useRef<string | null>(null);
  selectedConversationIdRef.current = selectedConversationId;

  const [readState, setReadState] = useState<Record<string, Record<string, number>>>({});
  const [epochNotices, setEpochNotices] = useState<Record<string, string>>({});

  // Mention-Index gehört zur Session; bei Logout/Userwechsel verwerfen.
  useEffect(() => {
    resetMentionStore();
    return () => resetMentionStore();
  }, [myUserId]);

  const socketRef = useRef<ChatSocket | null>(null);
  const listenersRef = useRef<Set<ChatEventListener>>(new Set());
  const myUserIdRef = useRef<string | null>(null);
  myUserIdRef.current = myUserId;

  // ── Events ─────────────────────────────────────────────────────────────

  const notify = useCallback((message: WsServerMessage): void => {
    for (const listener of listenersRef.current) {
      try {
        listener(message);
      } catch (error) {
        console.error('[nexus] Chat-Event-Listener Fehler:', error);
      }
    }
  }, []);

  const applyPresenceEntry = useCallback((userId: string, status: PresenceStatus, lastSeenAt: string | null): void => {
    setPresence((current) => ({ ...current, [userId]: { status, lastSeenAt } }));
  }, []);

  const upsertConversation = useCallback((conversation: ConversationSummary): void => {
    const existing = conversationsRef.current.find((item) => item.id === conversation.id);
    if (existing && existing.keyEpoch < conversation.keyEpoch) {
      setEpochNotices((notices) => ({ ...notices, [conversation.id]: keyEpochNotice() }));
    }
    setConversations((current) => {
      const rest = current.filter((item) => item.id !== conversation.id);
      return sortConversations([...rest, conversation]);
    });
  }, []);

  const handleMessage = useCallback(
    (message: WsServerMessage): void => {
      switch (message.type) {
        case 'presence.snapshot':
          for (const entry of message.entries) applyPresenceEntry(entry.userId, entry.status, entry.lastSeenAt);
          break;
        case 'presence.updated':
          applyPresenceEntry(message.entry.userId, message.entry.status, message.entry.lastSeenAt);
          break;
        case 'conversation.new':
          upsertConversation(message.conversation);
          break;
        case 'conversation.updated':
          upsertConversation(message.conversation);
          break;
        case 'read.updated':
          setReadState((current) => ({
            ...current,
            [message.conversationId]: {
              ...current[message.conversationId],
              [message.userId]: message.messageSeq,
            },
          }));
          break;
        case 'msg.new': {
          const conversationId = message.conversationId;
          const msg = message.message;
          const isActive = selectedConversationIdRef.current === conversationId;
          const fromSelf = myUserIdRef.current !== null && msg.senderUserId === myUserIdRef.current;
          const viewVisible = typeof document === 'undefined' || document.visibilityState === 'visible';
          setConversations((current) =>
            sortConversations(
              current.map((conversation) => {
                if (conversation.id !== conversationId) return conversation;
                // Preview/Unread nur für Content — Control (call_key) und
                // Reaktionen werden nie für eine Vorschau entschlüsselt.
                const isContent = isPreviewDecryptable(msg.kind);
                const countsUnread = isContent && !fromSelf && !(isActive && viewVisible);
                return {
                  ...conversation,
                  lastMessage: {
                    seq: msg.seq,
                    senderUserId: msg.senderUserId,
                    kind: msg.kind,
                    createdAt: msg.createdAt,
                  },
                  unreadCount: countsUnread ? conversation.unreadCount + 1 : conversation.unreadCount,
                };
              }),
            ),
          );
          break;
        }
        default:
          break;
      }
      notify(message);
    },
    [applyPresenceEntry, notify, upsertConversation],
  );

  // ── Socket ─────────────────────────────────────────────────────────────

  useEffect(() => {
    if (myUserId === null) return;
    const socket = new ChatSocket({
      api: apiClient,
      presence: myPresenceRef.current,
      onStatus: (status) => setSocketStatus(status),
      onMessage: handleMessage,
    });
    socketRef.current = socket;
    socket.connect();
    return () => {
      socket.close();
      socketRef.current = null;
      setSocketStatus('idle');
    };
  }, [myUserId, handleMessage]);

  // Nutzerliste für Präsenz + Mitgliederauflösung.
  useEffect(() => {
    if (myUserId === null) return;
    let cancelled = false;
    void (async () => {
      try {
        const directory = await apiClient.users();
        if (cancelled) return;
        setUsers(
          directory.users.map((user) => ({
            id: user.id,
            handle: user.handle,
            displayName: user.displayName,
            presence: user.presence,
          })),
        );
      } catch {
        // Präsenz ist optional; Chat funktioniert weiter.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [myUserId]);

  const presenceUserIds = useMemo(() => {
    const ids = new Set<string>();
    for (const user of users) ids.add(user.id);
    for (const conversation of conversations) {
      for (const member of conversation.members) ids.add(member.userId);
    }
    if (myUserId !== null) ids.delete(myUserId);
    return [...ids].sort();
  }, [users, conversations, myUserId]);

  useEffect(() => {
    if (socketStatus !== 'open') return;
    socketRef.current?.subscribe(presenceUserIds);
  }, [socketStatus, presenceUserIds]);

  const conversationIds = useMemo(() => conversations.map((conversation) => conversation.id).sort(), [conversations]);
  useEffect(() => {
    if (socketStatus !== 'open') return;
    // immer die KOMPLETTE aktuelle Liste; ersetzt das Abo.
    socketRef.current?.subscribeConversations(conversationIds);
  }, [socketStatus, conversationIds]);

  // ── Konversationen laden ───────────────────────────────────────────────

  const reloadConversations = useCallback(async (): Promise<void> => {
    setConversationsLoading(true);
    setConversationsError(null);
    try {
      const list =
        typeof apiClient.listConversationsIncludingArchived === 'function'
          ? await apiClient.listConversationsIncludingArchived()
          : await apiClient.listConversations();
      const previousById = new Map(conversationsRef.current.map((item) => [item.id, item]));
      for (const conversation of list) {
        const previous = previousById.get(conversation.id);
        if (previous && previous.keyEpoch < conversation.keyEpoch) {
          setEpochNotices((notices) => ({ ...notices, [conversation.id]: keyEpochNotice() }));
        }
      }
      setConversations(sortConversations(list));
    } catch (cause) {
      setConversationsError(cause instanceof Error ? cause.message : 'Konversationen konnten nicht geladen werden.');
    } finally {
      setConversationsLoading(false);
      setConversationsLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (myUserId === null) return;
    void reloadConversations();
  }, [myUserId, reloadConversations]);

  /**
   * Nach `/join/:code` gesetzte Zielkonversation öffnen, sobald die Liste da
   * ist. Der Schlüssel wird sofort konsumiert (kein Wiederöffnen bei Reload).
   */
  useEffect(() => {
    if (myUserId === null || conversations.length === 0) return;
    let target: string | null = null;
    try {
      target = sessionStorage.getItem(OPEN_CONVERSATION_STORAGE_KEY);
      if (target !== null) sessionStorage.removeItem(OPEN_CONVERSATION_STORAGE_KEY);
    } catch {
      return;
    }
    if (target !== null && conversations.some((conversation) => conversation.id === target)) {
      setSelectedConversationId(target);
    }
  }, [myUserId, conversations]);

  // ── Präsenz-Toggle ─────────────────────────────────────────────────────

  const setMyPresence = useCallback((status: SettablePresence): void => {
    if (!SETTABLE_PRESENCE.includes(status)) return;
    myPresenceRef.current = status;
    setMyPresenceState(status);
    socketRef.current?.setPresence(status);
  }, []);

  // ── Konversations-Operationen ──────────────────────────────────────────

  const createConversation = useCallback(
    async (input: { kind: 'dm' | 'group'; memberHandles: string[]; title?: string | undefined }): Promise<ConversationSummary> => {
      const request: CreateConversationRequest = {
        kind: input.kind,
        memberHandles: input.memberHandles,
        ...(input.title !== undefined && input.title.trim() !== '' ? { title: input.title.trim() } : {}),
      };
      const conversation = await apiClient.createConversation(request);
      upsertConversation(conversation);
      return conversation;
    },
    [upsertConversation],
  );

  const updateConversationTitle = useCallback(
    async (conversationId: string, title: string): Promise<ConversationSummary> => {
      const conversation = await apiClient.updateConversationTitle(conversationId, title);
      upsertConversation(conversation);
      return conversation;
    },
    [upsertConversation],
  );

  const addConversationMember = useCallback(
    async (conversationId: string, handle: string): Promise<ConversationSummary> => {
      const conversation = await apiClient.addConversationMember(conversationId, handle);
      upsertConversation(conversation);
      return conversation;
    },
    [upsertConversation],
  );

  const removeConversationMember = useCallback(
    async (conversationId: string, userId: string): Promise<ConversationSummary> => {
      const conversation = await apiClient.removeConversationMember(conversationId, userId);
      upsertConversation(conversation);
      return conversation;
    },
    [upsertConversation],
  );

  const setConversationMemberRole = useCallback(
    async (
      conversationId: string,
      userId: string,
      role: 'admin' | 'member',
    ): Promise<ConversationSummary> => {
      const conversation = await apiClient.setConversationMemberRole(
        conversationId,
        userId,
        role,
      );
      upsertConversation(conversation);
      return conversation;
    },
    [upsertConversation],
  );

  const setConversationFavorite = useCallback(
    async (conversationId: string, favorite: boolean): Promise<void> => {
      if (typeof apiClient.setConversationFavorite !== 'function') return;
      const result = await apiClient.setConversationFavorite(conversationId, favorite);
      setConversations((current) =>
        current.map((conversation) =>
          conversation.id === conversationId
            ? { ...conversation, favorite: result.favorite }
            : conversation,
        ),
      );
    },
    [],
  );

  const setConversationArchived = useCallback(
    async (conversationId: string, archived: boolean): Promise<void> => {
      if (typeof apiClient.setConversationArchived !== 'function') return;
      const result = await apiClient.setConversationArchived(conversationId, archived);
      setConversations((current) =>
        current.map((conversation) =>
          conversation.id === conversationId
            ? { ...conversation, archived: result.archived }
            : conversation,
        ),
      );
    },
    [],
  );

  const markConversationRead = useCallback(async (conversationId: string, messageSeq: number): Promise<void> => {
    try {
      await apiClient.markRead(conversationId, messageSeq);
    } catch {
      // Lesestand ist best-effort; UI nicht blockieren.
    }
    const myId = myUserIdRef.current;
    setReadState((current) => ({
      ...current,
      [conversationId]: {
        ...current[conversationId],
        ...(myId !== null ? { [myId]: messageSeq } : {}),
      },
    }));
    setConversations((current) =>
      current.map((conversation) =>
        conversation.id === conversationId
          ? { ...conversation, lastReadSeq: Math.max(conversation.lastReadSeq, messageSeq), unreadCount: 0 }
          : conversation,
      ),
    );
  }, []);

  const subscribeEvents = useCallback((listener: ChatEventListener): (() => void) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const sendTyping = useCallback((conversationId: string, state: 'start' | 'stop'): void => {
    socketRef.current?.setTyping(conversationId, state);
  }, []);

  const clearEpochNotice = useCallback((conversationId: string): void => {
    setEpochNotices((current) => {
      if (!(conversationId in current)) return current;
      const next = { ...current };
      delete next[conversationId];
      return next;
    });
  }, []);

  // ── Context ────────────────────────────────────────────────────────────

  const value = useMemo<ChatContextValue>(
    () => ({
      socketStatus,
      subscribeEvents,
      sendTyping,
      myPresence,
      setPresence: setMyPresence,
      presenceOf: (userId: string) =>
        presence[userId]?.status ?? users.find((user) => user.id === userId)?.presence.status ?? 'offline',
      users,
      myUserId,
      myProfile,
      currentDeviceId: apiClient.currentDeviceId,
      conversations,
      conversationsLoading,
      conversationsLoaded,
      conversationsError,
      reloadConversations,
      createConversation,
      updateConversationTitle,
      addConversationMember,
      removeConversationMember,
      setConversationMemberRole,
      setConversationFavorite,
      setConversationArchived,
      selectedConversationId,
      selectConversation: setSelectedConversationId,
      readState,
      markConversationRead,
      epochNotices,
      clearEpochNotice,
    }),
    [
      socketStatus,
      subscribeEvents,
      sendTyping,
      myPresence,
      setMyPresence,
      presence,
      users,
      myUserId,
      myProfile,
      conversations,
      conversationsLoading,
      conversationsLoaded,
      conversationsError,
      reloadConversations,
      createConversation,
      updateConversationTitle,
      addConversationMember,
      removeConversationMember,
      setConversationMemberRole,
      setConversationFavorite,
      setConversationArchived,
      selectedConversationId,
      readState,
      markConversationRead,
      epochNotices,
      clearEpochNotice,
    ],
  );

  return createElement(ChatContext.Provider, { value }, children);
}

export function useChat(): ChatContextValue {
  const context = useContext(ChatContext);
  if (!context) throw new Error('useChat muss innerhalb von <ChatProvider> genutzt werden.');
  return context;
}
