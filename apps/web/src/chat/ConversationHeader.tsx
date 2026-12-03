import type { ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { Badge, Button } from '../components/ui';
import { conversationTitle } from './conversationSort';

export function ConversationHeader({
  conversation,
  myUserId,
  showMembers,
  membersDisabled = false,
  onOpenSidebar,
  onToggleMembers,
  onOpenSafetyNumber,
  onRename,
  onStartCall,
  callLabel,
  callDisabled,
  searchOpen = false,
  onToggleSearch,
}: {
  conversation: ConversationSummary;
  myUserId: string | null;
  showMembers: boolean;
  /** Während eines Calls ist die Mitgliederleiste ausgeblendet. */
  membersDisabled?: boolean | undefined;
  /** Mobil: Konversations-Sidebar öffnen. */
  onOpenSidebar?: (() => void) | undefined;
  onToggleMembers: () => void;
  onOpenSafetyNumber: () => void;
  onRename?: ((title: string) => void) | undefined;
  onStartCall?: (() => void) | undefined;
  callLabel?: string | null | undefined;
  callDisabled?: boolean | undefined;
  searchOpen?: boolean | undefined;
  onToggleSearch?: (() => void) | undefined;
}): ReactNode {
  const title = conversationTitle(conversation, myUserId);
  return (
    <header className="flex items-center justify-between gap-2 border-b border-white/5 bg-zinc-900/30 px-3 py-2.5 backdrop-blur sm:px-4">
      <div className="flex min-w-0 items-center gap-2">
        {onOpenSidebar !== undefined ? (
          <Button
            variant="ghost"
            className="px-2.5 py-1.5 text-sm lg:hidden"
            aria-label="Seitenleiste öffnen"
            title="Konversationen"
            onClick={onOpenSidebar}
          >
            ☰
          </Button>
        ) : null}
        <div
          aria-hidden
          className="hidden size-8 shrink-0 place-items-center rounded-lg bg-white/5 text-sm font-semibold text-zinc-300 sm:grid"
        >
          {conversation.kind === 'group' ? '👥' : title.slice(0, 1).toUpperCase()}
        </div>
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-zinc-100" title={title}>
            {title}
          </h2>
          <p className="truncate text-[11px] text-zinc-500">
            {conversation.kind === 'group'
              ? `Gruppe · ${conversation.members.length} Mitglieder`
              : 'Direktnachricht'}
            <span className="mx-1 text-zinc-700">·</span>
            <span title="Ende-zu-Ende-verschlüsselt">🔒 E2EE</span>
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onToggleSearch !== undefined ? (
          <Button
            data-testid="message-search-toggle"
            variant="ghost"
            className="px-2.5 py-1.5 text-xs"
            aria-label={searchOpen ? 'Nachrichtensuche schließen' : 'Nachrichten durchsuchen'}
            title="Nachrichten durchsuchen"
            aria-pressed={searchOpen}
            onClick={onToggleSearch}
          >
            🔍
          </Button>
        ) : null}
        {callLabel ? (
          <span className="hidden sm:block">
            <Badge tone="success">● {callLabel}</Badge>
          </span>
        ) : null}
        {onStartCall !== undefined ? (
          <Button
            data-testid="call-start"
            variant="ghost"
            className="px-2.5 py-1.5 text-xs"
            aria-label="Sprachchat starten"
            title="Sprachchat starten"
            disabled={callDisabled === true}
            onClick={onStartCall}
          >
            📞
          </Button>
        ) : null}
        <Button
          variant="ghost"
          className="px-2.5 py-1.5 text-xs"
          aria-label="Safety Number"
          title="Safety Number"
          onClick={onOpenSafetyNumber}
        >
          🛡️<span className="ml-1 hidden lg:inline">Safety Number</span>
        </Button>
        {!membersDisabled ? (
          <Button
            variant="ghost"
            className="px-2.5 py-1.5 text-xs"
            aria-label={showMembers ? 'Mitglieder ausblenden' : 'Mitglieder anzeigen'}
            title="Mitglieder ein-/ausblenden"
            aria-pressed={showMembers}
            onClick={onToggleMembers}
          >
            👥
          </Button>
        ) : null}
        {onRename !== undefined && conversation.kind === 'group' ? (
          <Button
            variant="ghost"
            className="px-2.5 py-1.5 text-xs"
            aria-label="Titel ändern"
            title="Titel ändern"
            onClick={() => {
              const next = window.prompt('Neuer Titel', conversation.title ?? '');
              if (next !== null && next.trim() !== '') onRename(next.trim());
            }}
          >
            ✏️
          </Button>
        ) : null}
      </div>
    </header>
  );
}
