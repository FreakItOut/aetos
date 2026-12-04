import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { useE2EE } from '../e2ee/E2EEProvider';
import { ChatProvider, useChat } from '../hooks/useChat';
import { useConversation } from '../hooks/useConversation';
import { Alert, Badge, Button, PresenceDot, Spinner } from '../components/ui';
import { E2EEUnlockScreen } from '../chat/E2EEUnlock';
import { ConversationList } from '../chat/ConversationList';
import { ConversationHeader } from '../chat/ConversationHeader';
import { MessageList } from '../chat/MessageList';
import { MessageSearchBar } from '../chat/MessageSearchBar';
import { GlobalSearchDialog } from '../chat/GlobalSearchDialog';
import { matchingMessageIds } from '../chat/messageSearch';
import { BackupReminder } from '../chat/BackupReminder';
import { Composer } from '../chat/Composer';
import { MembersSidebar } from '../chat/MembersSidebar';
import { CreateConversationDialog } from '../chat/CreateConversationDialog';
import { SafetyNumberDialog } from '../chat/SafetyNumberDialog';
import { TypingIndicator } from '../chat/TypingIndicator';
import { conversationTitle } from '../chat/conversationSort';
import { canStartCall } from '../call/callState';
import { CallLoadingNotice, CallOverlayBoundary } from '../call/CallOverlayBoundary';
import { IncomingCallCard } from '../call/IncomingCallCard';
import { CallHistoryPanel } from '../call/CallHistoryPanel';
import { useCall } from '../call/useCall';
import { useMessageNotifications } from '../notifications/useMessageNotifications';
import { useCallNotifications } from '../notifications/useCallNotifications';
import type { ChatMessageView } from '../chat/messageModel';
import type { SettablePresence } from '../hooks/useDirectory';
import { useI18n } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/messages.de';

/** Call-Overlay erst bei Bedarf laden (hält `livekit-client` aus dem Haupt-Chunk). */
const CallOverlay = lazy(() =>
  import('../call/CallOverlay').then((module) => ({ default: module.CallOverlay })),
);

const STATUS_OPTIONS: Array<{ value: SettablePresence; labelKey: TranslationKey }> = [
  { value: 'online', labelKey: 'presence.online' },
  { value: 'idle', labelKey: 'presence.idle' },
  { value: 'dnd', labelKey: 'presence.dnd' },
];

const CONNECTION_KEYS: Record<string, TranslationKey> = {
  idle: 'connection.idle',
  connecting: 'connection.connecting',
  open: 'connection.open',
  reconnecting: 'connection.reconnecting',
  closed: 'connection.closed',
};

/** `/` → Chat. E2EE-entsperrt rendert das Chat-Layout. */
export function ChatPage(): ReactNode {
  const { status } = useE2EE();
  if (status !== 'ready') return <E2EEUnlockScreen />;
  return (
    <ChatProvider>
      <ChatShell />
    </ChatProvider>
  );
}

function ChatShell(): ReactNode {
  const { language, t } = useI18n();
  const chat = useChat();
  const { lock, e2ee } = useE2EE();
  const { signOut } = useAuth();

  const conversationId = chat.selectedConversationId;
  const conv = useConversation(conversationId);
  const call = useCall();

  const [creating, setCreating] = useState(false);
  const [showMembers, setShowMembers] = useState(true);
  const [safetyOpen, setSafetyOpen] = useState(false);
  const [replying, setReplying] = useState<ChatMessageView | null>(null);
  const [editing, setEditing] = useState<ChatMessageView | null>(null);
  /** Mobile: Konversations-Sidebar als Drawer. */
  const [sidebarOpen, setSidebarOpen] = useState(false);
  /** Nachrichtensuche im geladenen Verlauf. */
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeMatch, setActiveMatch] = useState(0);
  /** Globale Anrufhistorie (Sidebar-Button). */
  const [historyOpen, setHistoryOpen] = useState(false);
  /** Chatübergreifende Suche (Dialog). */
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  /** Zielnachricht nach Klick auf einen Suchtreffer. */
  const [pendingJump, setPendingJump] = useState<{
    conversationId: string;
    messageId: string;
  } | null>(null);

  const navigate = useNavigate();
  const conversation = conv.conversation;
  const myUserId = chat.myUserId;
  const myHandle = chat.myProfile?.user.handle ?? '';
  const myDisplayName = chat.myProfile?.user.displayName ?? myHandle;
  const callActive = call.status !== 'idle';

  const memberName = (userId: string): string =>
    conversation?.members.find((m) => m.userId === userId)?.displayName ?? t('common.unknown');

  const epochNotice = conversationId !== null ? chat.epochNotices[conversationId] : undefined;

  const searchMatches = useMemo(
    () => matchingMessageIds(conv.visibleMessages, searchQuery),
    [conv.visibleMessages, searchQuery],
  );
  const normalizedMatch =
    searchMatches.length === 0 ? 0 : Math.min(Math.max(activeMatch, 0), searchMatches.length - 1);
  const activeMatchMessageId =
    searchOpen && searchMatches.length > 0 ? (searchMatches[normalizedMatch] ?? null) : null;

  const callConversation =
    call.conversationId !== null
      ? (chat.conversations.find((item) => item.id === call.conversationId) ?? null)
      : null;
  const callTitle =
    callConversation !== null
      ? conversationTitle(callConversation, myUserId, language)
      : t('call.sidebar');
  const callLabel =
    call.conversationId === conversationId
      ? call.status === 'active'
        ? t('call.connected', { duration: call.durationLabel })
        : call.status === 'ringing'
          ? t('call.ringing')
          : call.status === 'connecting'
            ? t('call.connecting')
            : null
      : null;
  const callBusy = call.status !== 'idle' && call.status !== 'error';
  const callNotice = call.notice;
  const clearCallNotice = call.clearNotice;

  // Kurzer Hinweis (z. B. „Anruf abgelehnt") blendet sich nach einigen Sekunden aus.
  useEffect(() => {
    if (callActive || callNotice === null) return;
    const timer = setTimeout(clearCallNotice, 6000);
    return () => clearTimeout(timer);
  }, [callActive, callNotice, clearCallNotice]);

  // Drawer per Escape schließen (beendet bewusst keinen Call).
  useEffect(() => {
    if (!sidebarOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setSidebarOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sidebarOpen]);

  // Ctrl/Cmd+Shift+F öffnet die chatübergreifende Suche.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === 'f'
      ) {
        event.preventDefault();
        setGlobalSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Neue Suche/Konversation → beim ersten Treffer beginnen.
  useEffect(() => {
    setActiveMatch(0);
  }, [searchQuery, conversationId]);

  // Escape schließt die Nachrichtensuche.
  useEffect(() => {
    if (!searchOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setSearchOpen(false);
        setSearchQuery('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [searchOpen]);

  async function handleSendText(body: string, replyToMessageId?: string | null): Promise<void> {
    try {
      await conv.sendText(body, replyToMessageId ?? null);
    } catch {
      // conv.sendError hat Details.
    }
  }

  async function handleSubmitEdit(targetMessageId: string, body: string): Promise<void> {
    await conv.sendEdit(targetMessageId, body);
  }

  function selectConversation(id: string): void {
    chat.selectConversation(id);
    setReplying(null);
    setEditing(null);
    setSidebarOpen(false);
    setSearchOpen(false);
    setSearchQuery('');
    setPendingJump(null);
  }

  /** Klick auf globalen Suchtreffer: Chat öffnen und zur Nachricht springen. */
  function openGlobalSearchHit(conversationId: string, messageId: string): void {
    setGlobalSearchOpen(false);
    selectConversation(conversationId);
    setPendingJump({ conversationId, messageId });
  }

  function toggleSearch(): void {
    if (searchOpen) {
      setSearchOpen(false);
      setSearchQuery('');
    } else {
      setSearchOpen(true);
    }
  }

  function jumpMatch(direction: 1 | -1): void {
    if (searchMatches.length === 0) return;
    setActiveMatch((normalizedMatch + direction + searchMatches.length) % searchMatches.length);
  }

  // Benachrichtigungen für neue Nachrichten (Tab im Hintergrund) + Anrufe.
  useMessageNotifications({
    subscribeEvents: chat.subscribeEvents,
    conversations: chat.conversations,
    selectedConversationId: conversationId,
    myUserId,
    e2ee,
    onOpenConversation: (id) => {
      navigate('/');
      selectConversation(id);
    },
  });
  useCallNotifications({
    status: call.status,
    conversationId: call.conversationId,
    title: callTitle,
  });

  return (
    <div className="relative flex h-full min-h-0 overflow-hidden bg-zinc-950 text-zinc-100">
      {/* ── Sidebar (mobil als Drawer) ──────────────────────────────── */}
      {sidebarOpen ? (
        <button
          type="button"
          aria-label={t('app.sidebarClose')}
          className="fixed inset-0 z-30 cursor-default bg-black/60 backdrop-blur-sm lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      ) : null}

      <aside
        aria-label={t('app.sidebarLabel')}
        className={`fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] shrink-0 flex-col border-r border-white/5 bg-zinc-900/80 backdrop-blur transition-transform duration-200 ease-out lg:static lg:z-auto lg:translate-x-0 lg:shadow-none ${
          sidebarOpen ? 'translate-x-0 shadow-2xl shadow-black/50' : '-translate-x-full'
        }`}
      >
        <header className="flex items-center gap-3 border-b border-white/5 p-4">
          <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-indigo-500/30 to-indigo-500/10 text-sm font-bold text-indigo-200 ring-1 ring-indigo-400/20">
            N
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <PresenceDot status={chat.myPresence} />
              <span className="truncate text-sm font-medium text-zinc-100">{myDisplayName}</span>
            </div>
            <span className="truncate text-xs text-zinc-500">@{myHandle}</span>
          </div>
          <button
            type="button"
            aria-label={t('app.sidebarClose')}
            onClick={() => setSidebarOpen(false)}
            className="focus-ring grid size-8 shrink-0 place-items-center rounded-lg text-zinc-400 transition hover:bg-white/5 hover:text-zinc-200 lg:hidden"
          >
            ✕
          </button>
        </header>

        {/* Präsenz-Umschalter wie in Home */}
        <div className="border-b border-white/5 p-3">
          <div
            className="flex gap-1 rounded-lg bg-white/5 p-1"
            role="group"
            aria-label={t('app.presenceLabel')}
          >
            {STATUS_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => chat.setPresence(option.value)}
                aria-pressed={chat.myPresence === option.value}
                className={`focus-ring flex-1 rounded-md px-1.5 py-1.5 text-[11px] font-medium transition ${
                  chat.myPresence === option.value
                    ? 'bg-indigo-500 text-white shadow-sm shadow-indigo-950/40'
                    : 'text-zinc-300 hover:bg-white/5'
                }`}
              >
                {t(option.labelKey)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between px-3 py-2">
          <span className="text-xs font-semibold tracking-wide text-zinc-400 uppercase">
            {t('app.conversations')}
          </span>
          <div className="flex items-center gap-1">
            <Button
              data-testid="global-search-open"
              variant="ghost"
              className="px-2 py-1 text-sm"
              title={t('app.searchAllTitle')}
              aria-label={t('app.searchAllAria')}
              onClick={() => setGlobalSearchOpen(true)}
            >
              🔍
            </Button>
            <Button
              data-testid="conversation-create"
              variant="ghost"
              className="px-2 py-1 text-sm"
              title={t('app.newConversation')}
              aria-label={t('app.newConversation')}
              onClick={() => setCreating(true)}
            >
              +
            </Button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2 pb-2">
          <ConversationList
            conversations={chat.conversations}
            selectedId={conversationId}
            myUserId={myUserId}
            onSelect={selectConversation}
          />
        </div>

        <footer className="space-y-2 border-t border-white/5 p-3">
          <div className="flex items-center justify-between gap-2">
            <Badge tone={chat.socketStatus === 'open' ? 'success' : 'neutral'}>
              {chat.socketStatus === 'open'
                ? t('connection.open')
                : (() => {
                    const key = CONNECTION_KEYS[chat.socketStatus];
                    return key === undefined ? chat.socketStatus : t(key);
                  })()}
            </Badge>
            <span className="truncate text-[11px] text-zinc-500">{t('app.nexus')}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <Link
              to="/directory"
              className="focus-ring rounded-lg px-2 py-1 text-xs text-zinc-300 transition-colors hover:bg-white/5 hover:text-zinc-100"
            >
              {t('app.users')}
            </Link>
            <button
              type="button"
              data-testid="call-history-open"
              className="focus-ring rounded-lg px-2 py-1 text-xs text-zinc-300 transition-colors hover:bg-white/5 hover:text-zinc-100"
              onClick={() => setHistoryOpen(true)}
            >
              {t('app.calls')}
            </button>
            <Link
              to="/settings"
              className="focus-ring rounded-lg px-2 py-1 text-xs text-zinc-300 transition-colors hover:bg-white/5 hover:text-zinc-100"
            >
              {t('app.settings')}
            </Link>
            <Button
              variant="subtle"
              className="px-2 py-1 text-xs"
              title={t('app.signOut')}
              onClick={() => {
                lock();
                void signOut();
              }}
            >
              {t('app.signOut')}
            </Button>
          </div>
        </footer>
      </aside>

      {/* ── Chat + rechte Spalten (Call dockt rechts bzw. unten an) ──── */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <BackupReminder />
          {conversation !== null ? (
            <>
              <ConversationHeader
                conversation={conversation}
                myUserId={myUserId}
                showMembers={showMembers}
                membersDisabled={callActive}
                onOpenSidebar={() => setSidebarOpen(true)}
                onToggleMembers={() => setShowMembers((value) => !value)}
                onOpenSafetyNumber={() => setSafetyOpen(true)}
                onRename={(title) => void chat.updateConversationTitle(conversation.id, title)}
                onStartCall={
                  conversationId !== null
                    ? () => void call.startOutgoingCall(conversationId)
                    : undefined
                }
                callLabel={callLabel}
                callDisabled={!canStartCall(call.status, conversationId)}
                searchOpen={searchOpen}
                onToggleSearch={toggleSearch}
              />

              {searchOpen ? (
                <MessageSearchBar
                  query={searchQuery}
                  total={searchMatches.length}
                  currentIndex={normalizedMatch}
                  onChange={setSearchQuery}
                  onPrev={() => jumpMatch(-1)}
                  onNext={() => jumpMatch(1)}
                  onClose={() => {
                    setSearchOpen(false);
                    setSearchQuery('');
                  }}
                />
              ) : null}

              {epochNotice !== undefined ? (
                <div className="border-b border-amber-400/20 bg-amber-500/5 px-4 py-2">
                  <Alert tone="info">
                    <div className="flex items-center justify-between gap-3">
                      <span>{epochNotice}</span>
                      {conversationId !== null ? (
                        <button
                          type="button"
                          className="focus-ring rounded px-1 text-xs text-zinc-400 hover:text-zinc-200"
                          aria-label={t('app.closeNotice')}
                          onClick={() => chat.clearEpochNotice(conversationId)}
                        >
                          ✕
                        </button>
                      ) : null}
                    </div>
                  </Alert>
                </div>
              ) : null}

              {conv.catchUpNotice !== null ? (
                <div className="px-4 py-2">
                  <Alert tone="info">{conv.catchUpNotice}</Alert>
                </div>
              ) : null}

              {chat.conversationsError ? (
                <div className="px-4 py-2">
                  <Alert>{chat.conversationsError}</Alert>
                </div>
              ) : null}
              {conv.error ? (
                <div className="px-4 py-2">
                  <Alert>{conv.error}</Alert>
                </div>
              ) : null}
              {conv.sendError ? (
                <div className="px-4 py-2">
                  <Alert>
                    <div className="flex items-center justify-between gap-3">
                      <span>{t('app.sendFailed', { error: conv.sendError })}</span>
                      <button
                        type="button"
                        className="focus-ring rounded px-1 text-xs"
                        aria-label={t('app.closeError')}
                        onClick={conv.clearSendError}
                      >
                        ✕
                      </button>
                    </div>
                  </Alert>
                </div>
              ) : null}

              <MessageList
                messages={conv.visibleMessages}
                conversation={conversation}
                myUserId={myUserId}
                loading={conv.loading}
                hasMore={conv.hasMore}
                loadingOlder={conv.loadingOlder}
                onLoadOlder={() => void conv.loadOlder()}
                reactionsFor={conv.reactionsFor}
                readByUser={conv.readByUser}
                searchQuery={searchOpen ? searchQuery : ''}
                activeMatchMessageId={activeMatchMessageId}
                jumpToMessageId={
                  pendingJump !== null && pendingJump.conversationId === conversationId
                    ? pendingJump.messageId
                    : null
                }
                onJumpToMessageHandled={() => setPendingJump(null)}
                onReply={(message) => {
                  setEditing(null);
                  setReplying(message);
                }}
                onToggleReaction={(targetMessageId, emoji, action) =>
                  void conv.sendReaction(targetMessageId, emoji, action)
                }
                onEdit={(message) => {
                  setReplying(null);
                  setEditing(message);
                }}
                onDelete={(message) => void conv.sendDelete(message.id)}
                onRetry={(clientId) => void conv.retryMessage(clientId)}
              />

              <TypingIndicator names={conv.typingUsers.map((userId) => memberName(userId))} />

              <Composer
                key={conversationId ?? 'none'}
                conversationId={conversationId}
                disabled={creating || !conv.ready}
                sending={conv.sending}
                replyTo={replying}
                editing={editing}
                onCancelReply={() => setReplying(null)}
                onCancelEdit={() => setEditing(null)}
                onSendText={handleSendText}
                onSubmitEdit={handleSubmitEdit}
                onSendFile={(file, caption, onProgress) =>
                  conv.sendFile(file, caption ?? null, onProgress)
                }
                onTyping={conv.notifyTyping}
                onStopTyping={conv.stopTyping}
              />
            </>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center gap-2 border-b border-white/5 px-3 py-2 lg:hidden">
                <Button
                  variant="ghost"
                  className="px-2.5 py-1.5 text-sm"
                  aria-label={t('app.sidebarOpen')}
                  title={t('app.conversations')}
                  onClick={() => setSidebarOpen(true)}
                >
                  ☰
                </Button>
                <span className="text-sm font-semibold text-zinc-200">{t('app.nexus')}</span>
              </div>
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                {chat.conversationsLoading ? (
                  <Spinner />
                ) : (
                  <>
                    <div className="grid size-12 place-items-center rounded-2xl bg-gradient-to-br from-indigo-500/25 to-indigo-500/5 text-xl ring-1 ring-indigo-400/20">
                      💬
                    </div>
                    <h2 className="text-base font-semibold text-zinc-200">
                      {t('app.selectConversation.title')}
                    </h2>
                    <p className="max-w-sm text-sm leading-relaxed text-zinc-500">
                      {t('app.selectConversation.body')}
                    </p>
                    <Button onClick={() => setCreating(true)}>{t('app.newConversation')}</Button>
                  </>
                )}
              </div>
            </div>
          )}
        </main>

        {/* Mitglieder rechts — während eines Calls ausgeblendet (Breite fürs Call-Panel). */}
        {conversation !== null && showMembers && !callActive ? (
          <MembersSidebar conversation={conversation} />
        ) : null}

        {/* Sprachchat: Desktop rechte Spalte, mobil Bottom-Panel. */}
        {callActive ? (
          <CallOverlayBoundary onEndCall={() => void call.endCall()}>
            <Suspense fallback={<CallLoadingNotice />}>
              <CallOverlay call={call} title={callTitle} />
            </Suspense>
          </CallOverlayBoundary>
        ) : null}
      </div>

      {creating ? (
        <CreateConversationDialog
          onClose={() => setCreating(false)}
          onCreate={async (input) => {
            const conversation = await chat.createConversation(input);
            // Lokaler Switch: setzt Reply/Edit/Suche zurück und schließt auf
            // Mobile den Drawer; die neue ID wird atomar vom Loader übernommen.
            selectConversation(conversation.id);
          }}
        />
      ) : null}

      {safetyOpen && conversationId !== null ? (
        <SafetyNumberDialog conversationId={conversationId} onClose={() => setSafetyOpen(false)} />
      ) : null}

      {globalSearchOpen ? (
        <GlobalSearchDialog
          conversations={chat.conversations}
          myUserId={myUserId}
          e2ee={e2ee}
          onClose={() => setGlobalSearchOpen(false)}
          onOpenHit={openGlobalSearchHit}
        />
      ) : null}

      {/* Kurzer Hinweis, wenn kein Call-Panel mehr sichtbar ist (z. B. abgelehnt). */}
      {!callActive && call.notice !== null ? (
        <div
          data-testid="call-notice"
          className="fixed inset-x-3 top-3 z-50 mx-auto w-auto max-w-sm sm:inset-x-auto sm:left-4 sm:top-4 sm:mx-0"
        >
          <Alert tone="info">
            <div className="flex items-start justify-between gap-2">
              <span>{call.notice}</span>
              <button
                type="button"
                className="focus-ring shrink-0 rounded px-1 text-xs"
                aria-label={t('app.closeNotice')}
                onClick={call.clearNotice}
              >
                ✕
              </button>
            </div>
          </Alert>
        </div>
      ) : null}

      {call.incomingCall !== null ? (
        <IncomingCallCard
          incoming={call.incomingCall}
          remainingMs={call.incomingRemainingMs}
          muted={call.ringtoneMuted}
          busy={callBusy}
          onAccept={() => void call.acceptIncomingCall()}
          onDecline={(busy) => void call.declineIncomingCall({ busy })}
          onToggleMute={call.toggleRingtoneMuted}
        />
      ) : null}

      {historyOpen ? (
        <CallHistoryPanel
          myUserId={myUserId}
          conversations={chat.conversations}
          onClose={() => setHistoryOpen(false)}
          onOpenConversation={(id) => {
            selectConversation(id);
            setHistoryOpen(false);
          }}
          onRedial={(id) => {
            selectConversation(id);
            setHistoryOpen(false);
            void call.startOutgoingCall(id);
          }}
        />
      ) : null}
    </div>
  );
}
