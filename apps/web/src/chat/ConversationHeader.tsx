import type { ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { Badge, Button } from '../components/ui';
import { conversationTitle } from './conversationSort';
import { useI18n } from '../i18n/I18nProvider';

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
  const { language, t } = useI18n();
  const title = conversationTitle(conversation, myUserId, language);
  return (
    <header className="flex items-center justify-between gap-2 border-b border-white/5 bg-zinc-900/30 px-3 py-2.5 backdrop-blur sm:px-4">
      <div className="flex min-w-0 items-center gap-2">
        {onOpenSidebar !== undefined ? (
          <Button
            variant="ghost"
            className="px-2.5 py-1.5 text-sm lg:hidden"
            aria-label={t('app.sidebarOpen')}
            title={t('app.conversations')}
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
              ? t('chat.header.group', { count: conversation.members.length })
              : t('chat.header.dm')}
            <span className="mx-1 text-zinc-700">·</span>
            <span title={t('chat.e2eeTitle')}>{t('chat.header.e2ee')}</span>
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onToggleSearch !== undefined ? (
          <Button
            data-testid="message-search-toggle"
            variant="ghost"
            className="px-2.5 py-1.5 text-xs"
            aria-label={
              searchOpen ? t('chat.header.searchOpen') : t('chat.header.search')
            }
            title={t('chat.header.search')}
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
            aria-label={t('chat.header.startCall')}
            title={t('chat.header.startCall')}
            disabled={callDisabled === true}
            onClick={onStartCall}
          >
            📞
          </Button>
        ) : null}
        <Button
          variant="ghost"
          className="px-2.5 py-1.5 text-xs"
          aria-label={t('chat.header.safety')}
          title={t('chat.header.safety')}
          onClick={onOpenSafetyNumber}
        >
          🛡️<span className="ml-1 hidden lg:inline">{t('chat.header.safety')}</span>
        </Button>
        {!membersDisabled ? (
          <Button
            variant="ghost"
            className="px-2.5 py-1.5 text-xs"
            aria-label={
              showMembers ? t('chat.header.hideMembers') : t('chat.header.showMembers')
            }
            title={t('chat.header.membersToggle')}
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
            aria-label={t('chat.header.rename')}
            title={t('chat.header.rename')}
            onClick={() => {
              const next = window.prompt(t('chat.header.renamePrompt'), conversation.title ?? '');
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
