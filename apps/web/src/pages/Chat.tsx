import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { useE2EE } from '../e2ee/E2EEProvider';
import { ChatProvider, useChat } from '../hooks/useChat';
import { useConversation } from '../hooks/useConversation';
import { usePins } from '../hooks/usePins';
import { Alert, Badge, Button, PresenceDot, Spinner } from '../components/ui';
import {
  CloseIcon,
  InfoIcon,
  LogOutIcon,
  MenuIcon,
  MessageIcon,
  PhoneIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  UsersIcon,
} from '../components/icons';
import { Avatar } from '../components/Avatar';
import { BrandLockup } from '../components/Brand';
import { ShortcutsDialog } from '../components/ShortcutsDialog';
import { E2EEUnlockScreen } from '../chat/E2EEUnlock';
import { ConversationList } from '../chat/ConversationList';
import { ConversationHeader } from '../chat/ConversationHeader';
import { MessageList } from '../chat/MessageList';
import { MessageSearchBar } from '../chat/MessageSearchBar';
import { GlobalSearchDialog } from '../chat/GlobalSearchDialog';
import { matchingMessageIds } from '../chat/messageSearch';
import { unreadMentionCountFor, useMentionSeqMap } from '../chat/mentionStore';
import { formatMessageTime } from '../chat/timeFormat';
import { BackupReminder } from '../chat/BackupReminder';
import { OnboardingCoach } from '../onboarding/OnboardingCoach';
import { Composer } from '../chat/Composer';
import { OutboxNotice } from '../chat/OutboxNotice';
import { EditHistoryDialog } from '../chat/EditHistoryDialog';
import { ExportDialog } from '../chat/ExportDialog';
import { revisionsFor, useEditHistory } from '../lib/editHistory';
import { MembersSidebar } from '../chat/MembersSidebar';
import { QuickContactDialog } from '../chat/QuickContactDialog';
import { CreateConversationDialog } from '../chat/CreateConversationDialog';
import { SafetyNumberDialog } from '../chat/SafetyNumberDialog';
import { TypingIndicator } from '../chat/TypingIndicator';
import { conversationTitle } from '../chat/conversationSort';
import { canStartCall } from '../call/callState';
import { CallLoadingNotice, CallOverlayBoundary } from '../call/CallOverlayBoundary';
import { IncomingCallCard } from '../call/IncomingCallCard';
import { CallHistoryPanel } from '../call/CallHistoryPanel';
import { useCall } from '../call/useCall';
import { setAutoLockCallActive } from '../lib/autoLock';
import { useMessageNotifications } from '../notifications/useMessageNotifications';
import { useCallNotifications } from '../notifications/useCallNotifications';
import { useDeviceNotifications } from '../notifications/useDeviceNotifications';
import { DeviceNewNotice } from '../notifications/DeviceNewNotice';
import { useMessageNotificationActions } from '../notifications/useMessageNotificationActions';
import { useUnreadBadge } from '../notifications/useUnreadBadge';
import type { ChatMessageView } from '../chat/messageModel';
import type { SettablePresence } from '../hooks/useDirectory';
import { useI18n } from '../i18n/I18nProvider';
import {
  conversationMuteUntil,
  setConversationMuteFor,
  usePreferences,
} from '../lib/preferences';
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
  const preferences = usePreferences();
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
  const [pinsOpen, setPinsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** Chatübergreifende Suche (Dialog). */
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  /** Zielnachricht nach Klick auf einen Suchtreffer. */
  const [pendingJump, setPendingJump] = useState<{
    conversationId: string;
    messageId: string;
  } | null>(null);
  /** „Aus Chat hinzufügen": Handle des Gesprächspartners. */
  const [contactFor, setContactFor] = useState<{ handle: string; displayName: string } | null>(
    null,
  );
  /** Bearbeitungsverlauf (lokal) einer eigenen Nachricht. */
  const [historyFor, setHistoryFor] = useState<ChatMessageView | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const editHistory = useEditHistory(conversationId);

  const navigate = useNavigate();
  const location = useLocation();
  const conversation = conv.conversation;
  const myUserId = chat.myUserId;
  const mentionSeqMap = useMentionSeqMap();
  const mutedUntil =
    conversationId !== null ? conversationMuteUntil(conversationId, preferences) : undefined;
  const conversationMentionCount =
    conversation !== null && conversationId !== null
      ? unreadMentionCountFor(mentionSeqMap, conversationId, conversation.lastReadSeq)
      : 0;
  const {
    pins,
    pinnedIds,
    error: pinError,
    togglePin,
  } = usePins(conversationId, chat.subscribeEvents);
  const myHandle = chat.myProfile?.user.handle ?? '';
  const myDisplayName = chat.myProfile?.user.displayName ?? myHandle;
  const callActive = call.status !== 'idle';

  // Auto-Lock: Ein aktiver Anruf verhindert die Sperre (Timer läuft danach
  // weiter). Der globale Gate liegt außerhalb der Chat-Seite und liest diesen
  // veröffentlichten Status.
  useEffect(() => {
    setAutoLockCallActive(callActive);
    return () => setAutoLockCallActive(false);
  }, [callActive]);

  const memberName = (userId: string): string =>
    conversation?.members.find((m) => m.userId === userId)?.displayName ?? t('common.unknown');

  const epochNotice = conversationId !== null ? chat.epochNotices[conversationId] : undefined;

  const searchMatches = useMemo(
    () =>
      matchingMessageIds(
        conv.visibleMessages,
        searchQuery,
        conversation?.members ?? [],
      ),
    [conv.visibleMessages, searchQuery, conversation],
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
  const [callAnnouncement, setCallAnnouncement] = useState('');
  const previousCallStatusRef = useRef(call.status);
  useEffect(() => {
    const previous = previousCallStatusRef.current;
    previousCallStatusRef.current = call.status;
    if (call.status === 'ringing') {
      setCallAnnouncement(
        call.incomingCall !== null
          ? t('a11y.call.incoming', { name: callTitle })
          : t('a11y.call.ringing', { name: callTitle }),
      );
      return;
    }
    if (call.status === 'active' && previous !== 'active') {
      setCallAnnouncement(t('a11y.call.connected', { name: callTitle }));
      return;
    }
    if (call.status === 'idle' && previous !== 'idle') {
      setCallAnnouncement(t('a11y.call.ended'));
      return;
    }
    if (call.status === 'error' && previous !== 'error') {
      setCallAnnouncement(t('a11y.call.failed'));
    }
  }, [call.status, call.incomingCall, callTitle, t]);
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
  const socketLabel =
    chat.socketStatus === 'open'
      ? t('connection.open')
      : (() => {
          const key = CONNECTION_KEYS[chat.socketStatus];
          return key === undefined ? chat.socketStatus : t(key);
        })();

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

  // „?" öffnet außerhalb von Eingabefeldern die Tastaturhilfe.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== '?' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.matches('input, textarea, select') ||
          target.isContentEditable ||
          target.closest('[contenteditable="true"]') !== null)
      ) {
        return;
      }
      event.preventDefault();
      setShortcutsOpen(true);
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

  useEffect(() => {
    setPinsOpen(false);
  }, [conversationId]);

  function toggleFavorite(conversationIdToUpdate: string, favorite: boolean): void {
    void chat.setConversationFavorite(conversationIdToUpdate, favorite).catch(() => undefined);
  }

  function toggleArchive(conversationIdToUpdate: string, archived: boolean): void {
    void chat.setConversationArchived(conversationIdToUpdate, archived).catch(() => undefined);
  }

  function setMuteDuration(
    duration: 'off' | '1h' | '8h' | '1w' | 'forever',
  ): void {
    if (conversationId === null) return;
    const durationMs =
      duration === 'off'
        ? ('off' as const)
        : duration === 'forever'
          ? null
          : duration === '1h'
            ? 60 * 60 * 1000
            : duration === '8h'
              ? 8 * 60 * 60 * 1000
              : 7 * 24 * 60 * 60 * 1000;
    setConversationMuteFor(conversationId, durationMs);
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
    incoming: call.incomingCall?.call.id !== undefined,
    callId: call.incomingCall?.call.id ?? null,
  });

  // Ungelesen-Badge: Tab-/Fenstertitel + Favicon (Zahlen aus readState/Mentions).
  useUnreadBadge({
    conversations: chat.conversations,
    myUserId,
    readState: chat.readState,
    enabled: preferences.notifications.unreadBadge,
  });

  // Benachrichtigungs-Aktionen für Nachrichten (open/mute).
  useMessageNotificationActions({
    onOpenConversation: (id) => {
      navigate('/');
      selectConversation(id);
    },
  });

  // Neues Gerät am Konto: In-App-Hinweis nur im sichtbaren Tab
  // (Hintergrund übernimmt Web Push vom Server), dedupliziert pro Sitzung.
  const deviceNotifications = useDeviceNotifications({
    subscribeEvents: chat.subscribeEvents,
    currentDeviceId: chat.currentDeviceId,
  });

  return (
    <div className="relative flex h-full min-h-0 overflow-hidden bg-nx-bg text-nx-text">
      <p className="sr-only" role="status" aria-live="assertive">
        {callAnnouncement}
      </p>
      {/* ── Sidebar (mobil als Drawer) ──────────────────────────────── */}
      {sidebarOpen ? (
        <button
          type="button"
          aria-label={t('app.sidebarClose')}
          className="fixed inset-0 z-30 cursor-default bg-nx-overlay backdrop-blur-sm lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      ) : null}

      <aside
        aria-label={t('app.sidebarLabel')}
        className={`nx-hex-pattern fixed inset-y-0 left-0 z-40 flex w-80 max-w-[86vw] shrink-0 flex-col border-r border-nx-border bg-nx-surface transition-transform duration-200 ease-out lg:static lg:z-auto lg:w-72 lg:translate-x-0 lg:shadow-none ${
          sidebarOpen ? 'translate-x-0 shadow-[var(--nx-shadow-pop)]' : '-translate-x-full'
        }`}
      >
        <header className="flex items-center gap-2.5 border-b border-nx-border px-3.5 py-3">
          <BrandLockup size={30} className="min-w-0 flex-1" />
          <span className="flex items-center gap-1.5 text-[11px] text-nx-muted">
            <PresenceDot status={chat.myPresence} />
          </span>
          <Button
            data-testid="shortcuts-open"
            variant="subtle"
            className="nx-btn-icon focus-ring"
            title={t('shortcuts.open')}
            aria-label={t('shortcuts.open')}
            onClick={() => setShortcutsOpen(true)}
          >
            <InfoIcon size={17} />
          </Button>
          <Button
            data-testid="global-search-open"
            variant="subtle"
            className="nx-btn-icon focus-ring"
            title={t('app.searchAllTitle')}
            aria-label={t('app.searchAllAria')}
            onClick={() => setGlobalSearchOpen(true)}
          >
            <SearchIcon size={17} />
          </Button>
          <button
            type="button"
            aria-label={t('app.sidebarClose')}
            onClick={() => setSidebarOpen(false)}
            className="focus-ring grid size-10 shrink-0 place-items-center rounded-[var(--nx-radius-control)] text-nx-muted transition hover:bg-nx-surface-2 hover:text-nx-text lg:hidden"
          >
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="border-b border-nx-border px-3 py-2.5">
          <div
            className="nx-segmented"
            role="group"
            aria-label={t('app.presenceLabel')}
          >
            {STATUS_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => chat.setPresence(option.value)}
                aria-pressed={chat.myPresence === option.value}
                className={`nx-segment focus-ring text-[11px] ${
                  chat.myPresence === option.value ? 'is-active' : ''
                }`}
              >
                {t(option.labelKey)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2 py-2">
          <ConversationList
            conversations={chat.conversations}
            selectedId={conversationId}
            myUserId={myUserId}
            onSelect={selectConversation}
            onCreate={() => setCreating(true)}
            onToggleFavorite={toggleFavorite}
            onToggleArchive={toggleArchive}
          />
        </div>

        <footer className="border-t border-nx-border p-2.5">
          <div className="mb-2 flex items-center justify-between gap-2 px-1">
            <Badge tone={chat.socketStatus === 'open' ? 'success' : 'neutral'}>
              <span
                aria-hidden
                className={`inline-block size-1.5 rounded-full ${
                  chat.socketStatus === 'open' ? 'bg-nx-success' : 'bg-nx-faint'
                }`}
              />
              {socketLabel}
            </Badge>
            <span className="truncate text-[11px] text-nx-faint">{t('brand.name')}</span>
          </div>

          <div className="grid grid-cols-2 gap-1">
            <Link
              to="/"
              aria-current={location.pathname === '/' ? 'page' : undefined}
              className={`nx-nav-item focus-ring text-xs ${
                location.pathname === '/' ? 'is-active' : ''
              }`}
            >
              <span className="nx-nav-icon">
                <MessageIcon size={16} />
              </span>
              {t('app.chat')}
            </Link>
            <Link
              to="/directory"
              aria-current={location.pathname === '/directory' ? 'page' : undefined}
              className={`nx-nav-item focus-ring text-xs ${
                location.pathname === '/directory' ? 'is-active' : ''
              }`}
            >
              <span className="nx-nav-icon">
                <UsersIcon size={16} />
              </span>
              {t('app.users')}
            </Link>
            <button
              type="button"
              data-testid="call-history-open"
              aria-pressed={historyOpen}
              className={`nx-nav-item focus-ring text-xs ${historyOpen ? 'is-active' : ''}`}
              onClick={() => setHistoryOpen(true)}
            >
              <span className="nx-nav-icon">
                <PhoneIcon size={16} />
              </span>
              {t('app.calls')}
            </button>
            <Link
              to="/settings"
              aria-current={location.pathname === '/settings' ? 'page' : undefined}
              className={`nx-nav-item focus-ring text-xs ${
                location.pathname === '/settings' ? 'is-active' : ''
              }`}
            >
              <span className="nx-nav-icon">
                <SettingsIcon size={16} />
              </span>
              {t('app.settings')}
            </Link>
          </div>

          <div className="mt-2 flex items-center gap-2 border-t border-nx-border pt-2.5">
            <Avatar seed={myUserId ?? myHandle} name={myDisplayName} size={36} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium leading-tight">{myDisplayName}</p>
              <p className="truncate text-[11px] text-nx-muted">@{myHandle}</p>
            </div>
            <button
              type="button"
              title={t('app.signOut')}
              aria-label={t('app.signOut')}
              onClick={() => {
                lock();
                void signOut();
              }}
              className="focus-ring grid size-10 shrink-0 place-items-center rounded-[var(--nx-radius-control)] text-nx-muted transition hover:bg-nx-surface-2 hover:text-nx-text"
            >
              <LogOutIcon size={17} />
            </button>
          </div>
        </footer>
      </aside>

      {/* ── Chat + rechte Spalten (Call dockt rechts bzw. unten an) ──── */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <BackupReminder />
          <OnboardingCoach
            conversationsReady={
              chat.conversationsLoaded &&
              !chat.conversationsLoading &&
              chat.conversationsError === null
            }
            hasConversations={chat.conversations.length > 0}
            onOpenNewConversation={() => setCreating(true)}
          />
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
                favorite={conversation.favorite}
                onToggleFavorite={() => toggleFavorite(conversation.id, !conversation.favorite)}
                pinCount={pins.length}
                pinsOpen={pinsOpen}
                onTogglePins={() => setPinsOpen((open) => !open)}
                archived={conversation.archived}
                onToggleArchive={() => toggleArchive(conversation.id, !conversation.archived)}
                mutedUntil={mutedUntil}
                onSetMute={setMuteDuration}
                mentionCount={conversationMentionCount}
                onAddContact={
                  conversation.kind === 'dm'
                    ? () => {
                        const other = conversation.members.find(
                          (member) => member.userId !== myUserId,
                        );
                        if (other !== undefined) {
                          setContactFor({
                            handle: other.handle,
                            displayName: other.displayName,
                          });
                        }
                      }
                    : undefined
                }
                onExport={() => setExportOpen(true)}
              />

              {pinsOpen ? (
                <div
                  data-testid="pins-panel"
                  className="border-b border-nx-border bg-nx-surface/60 px-3 py-2 sm:px-4"
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="flex items-center gap-2 text-xs font-semibold tracking-wide text-nx-muted uppercase">
                      {t('chat.pins.title', { count: pins.length })}
                    </p>
                    <button
                      type="button"
                      aria-label={t('chat.pins.close')}
                      title={t('chat.pins.close')}
                      onClick={() => setPinsOpen(false)}
                      className="focus-ring grid size-8 place-items-center rounded-lg text-nx-muted hover:bg-nx-surface-2 hover:text-nx-text"
                    >
                      <CloseIcon size={14} />
                    </button>
                  </div>
                  {pinError !== null ? (
                    <div className="mb-2">
                      <Alert>{pinError}</Alert>
                    </div>
                  ) : null}
                  {pins.length === 0 ? (
                    <p className="py-3 text-center text-xs text-nx-muted">
                      {t('chat.pins.empty')}
                    </p>
                  ) : (
                    <ul className="max-h-48 space-y-1 overflow-y-auto">
                      {pins.map((pin) => {
                        const pinnedMessage = conv.visibleMessages.find(
                          (message) => message.id === pin.messageId,
                        );
                        const senderId = pinnedMessage?.senderUserId ?? pin.pinnedByUserId;
                        const sender =
                          conversation.members.find((member) => member.userId === senderId)
                            ?.displayName ?? t('common.unknown');
                        const snippet =
                          pinnedMessage?.body ??
                          pinnedMessage?.caption ??
                          (pinnedMessage?.kind === 'file'
                            ? t('chat.message.attachment')
                            : t('chat.pins.missing'));
                        return (
                          <li key={`${pin.messageId}:${pin.createdAt}`}>
                            <button
                              type="button"
                              data-testid="pin-item"
                              onClick={() => {
                                setPendingJump({
                                  conversationId: conversation.id,
                                  messageId: pin.messageId,
                                });
                                setPinsOpen(false);
                              }}
                              className="focus-ring flex w-full items-start gap-2 rounded-lg border border-nx-border bg-nx-surface-2 px-2.5 py-2 text-left transition hover:bg-nx-surface-3"
                            >
                              <PinIcon size={14} className="mt-0.5 shrink-0 text-nx-accent" />
                              <span className="min-w-0 flex-1">
                                <span className="flex items-baseline justify-between gap-2">
                                  <span className="truncate text-xs font-medium text-nx-text">
                                    {sender}
                                  </span>
                                  <span className="shrink-0 text-[10px] tabular-nums text-nx-faint">
                                    {formatMessageTime(pin.createdAt, language)}
                                  </span>
                                </span>
                                <span className="mt-0.5 block truncate text-xs text-nx-muted">
                                  {snippet}
                                </span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ) : null}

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
                <div className="border-b border-nx-border px-3 py-2 sm:px-4">
                  <Alert tone="info">
                    <div className="flex items-center justify-between gap-3">
                      <span>{epochNotice}</span>
                      {conversationId !== null ? (
                        <button
                          type="button"
                          className="focus-ring shrink-0 rounded p-1 text-nx-muted hover:bg-nx-surface-3 hover:text-nx-text"
                          aria-label={t('app.closeNotice')}
                          onClick={() => chat.clearEpochNotice(conversationId)}
                        >
                          <CloseIcon size={14} />
                        </button>
                      ) : null}
                    </div>
                  </Alert>
                </div>
              ) : null}

              {conv.catchUpNotice !== null ? (
                <div className="px-3 py-2 sm:px-4">
                  <Alert tone="info">{conv.catchUpNotice}</Alert>
                </div>
              ) : null}

              {conv.outboxPending > 0 || conv.outboxFailed > 0 ? (
                <OutboxNotice
                  count={conv.outboxPending}
                  failed={conv.outboxFailed}
                  flushing={conv.outboxFlushing}
                  onSendNow={() => void conv.sendOutboxNow()}
                />
              ) : null}

              {chat.conversationsError ? (
                <div className="px-3 py-2 sm:px-4">
                  <Alert>{chat.conversationsError}</Alert>
                </div>
              ) : null}
              {conv.error ? (
                <div className="px-3 py-2 sm:px-4">
                  <Alert>{conv.error}</Alert>
                </div>
              ) : null}
              {conv.sendError ? (
                <div className="px-3 py-2 sm:px-4">
                  <Alert>
                    <div className="flex items-center justify-between gap-3">
                      <span>{t('app.sendFailed', { error: conv.sendError })}</span>
                      <button
                        type="button"
                        className="focus-ring shrink-0 rounded p-1"
                        aria-label={t('app.closeError')}
                        onClick={conv.clearSendError}
                      >
                        <CloseIcon size={14} />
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
                onShowEditHistory={(message) => setHistoryFor(message)}
                pinnedIds={pinnedIds}
                onTogglePin={(message, pinned) => void togglePin(message.id, pinned)}
              />

              <TypingIndicator
                names={
                  preferences.chat.typingShow
                    ? conv.typingUsers.map((userId) => memberName(userId))
                    : []
                }
              />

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
              <div className="flex items-center gap-2 border-b border-nx-border bg-nx-surface px-3 py-2 lg:hidden">
                <Button
                  variant="ghost"
                  className="nx-btn-icon"
                  aria-label={t('app.sidebarOpen')}
                  title={t('app.conversations')}
                  onClick={() => setSidebarOpen(true)}
                >
                  <MenuIcon size={18} />
                </Button>
                <span className="nx-wordmark text-[13px]">{t('brand.name')}</span>
              </div>
              <div className="nx-hex-pattern flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                {chat.conversationsLoading ? (
                  <Spinner />
                ) : (
                  <>
                    <BrandLockup
                      size={54}
                      showTagline
                      className="flex-col text-center"
                      wordmarkClassName="text-[19px]"
                    />
                    <h2 className="mt-2 text-lg font-semibold text-nx-text">
                      {t('app.selectConversation.title')}
                    </h2>
                    <p className="max-w-sm text-sm leading-relaxed text-nx-muted">
                      {t('app.selectConversation.body')}
                    </p>
                    <Button onClick={() => setCreating(true)}>
                      <PlusIcon size={16} />
                      {t('app.newConversation')}
                    </Button>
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

      {shortcutsOpen ? <ShortcutsDialog onClose={() => setShortcutsOpen(false)} /> : null}

      {deviceNotifications.alert !== null ? (
        <DeviceNewNotice
          device={deviceNotifications.alert}
          onOpenDevices={() => {
            deviceNotifications.dismiss();
            navigate('/settings?section=security');
          }}
          onDismiss={deviceNotifications.dismiss}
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
                className="focus-ring shrink-0 rounded p-1 text-nx-muted hover:bg-nx-surface-3 hover:text-nx-text"
                aria-label={t('app.closeNotice')}
                onClick={call.clearNotice}
              >
                <CloseIcon size={14} />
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

      {contactFor !== null ? (
        <QuickContactDialog
          handle={contactFor.handle}
          displayName={contactFor.displayName}
          onClose={() => setContactFor(null)}
        />
      ) : null}

      {historyFor !== null && conversationId !== null ? (
        <EditHistoryDialog
          revisions={revisionsFor(conversationId, historyFor.id, editHistory)}
          currentBody={historyFor.body}
          onClose={() => setHistoryFor(null)}
        />
      ) : null}

      {exportOpen && conversation !== null ? (
        <ExportDialog
          title={conversationTitle(conversation, myUserId, language)}
          conversationId={conversation.id}
          messages={conv.visibleMessages}
          members={conversation.members}
          onClose={() => setExportOpen(false)}
        />
      ) : null}
    </div>
  );
}
