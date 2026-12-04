import type { ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { Badge, Button } from '../components/ui';
import {
  BellIcon,
  BellOffIcon,
  MenuIcon,
  PanelIcon,
  PencilIcon,
  PhoneIcon,
  SearchIcon,
  ShieldIcon,
  UsersIcon,
} from '../components/icons';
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
  muted = false,
  onToggleMute,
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
  muted?: boolean | undefined;
  onToggleMute?: (() => void) | undefined;
}): ReactNode {
  const { language, t } = useI18n();
  const title = conversationTitle(conversation, myUserId, language);
  return (
    <header className="flex items-center justify-between gap-2 border-b border-nx-border bg-nx-surface/80 px-2 py-2 backdrop-blur sm:px-4">
      <div className="flex min-w-0 items-center gap-2">
        {onOpenSidebar !== undefined ? (
          <Button
            variant="subtle"
            className="nx-btn-icon lg:hidden"
            aria-label={t('app.sidebarOpen')}
            title={t('app.conversations')}
            onClick={onOpenSidebar}
          >
            <MenuIcon size={18} />
          </Button>
        ) : null}
        <div
          aria-hidden
          className={`hidden size-9 shrink-0 place-items-center rounded-xl text-sm font-semibold sm:grid ${
            conversation.kind === 'group'
              ? 'bg-nx-accent-soft text-nx-accent'
              : 'bg-nx-surface-2 text-nx-text'
          }`}
        >
          {conversation.kind === 'group' ? (
            <UsersIcon size={17} />
          ) : (
            title.slice(0, 1).toUpperCase()
          )}
        </div>
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-nx-text" title={title}>
            {title}
          </h2>
          <p className="truncate text-[11px] text-nx-muted">
            {conversation.kind === 'group'
              ? t('chat.header.group', { count: conversation.members.length })
              : t('chat.header.dm')}
            <span className="mx-1 text-nx-faint">·</span>
            <span title={t('chat.e2eeTitle')}>{t('chat.header.e2ee')}</span>
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {onToggleSearch !== undefined ? (
          <Button
            data-testid="message-search-toggle"
            variant="subtle"
            className={`nx-btn-icon ${searchOpen ? 'bg-nx-accent-soft text-nx-accent' : ''}`}
            aria-label={searchOpen ? t('chat.header.searchOpen') : t('chat.header.search')}
            title={t('chat.header.search')}
            aria-pressed={searchOpen}
            onClick={onToggleSearch}
          >
            <SearchIcon size={17} />
          </Button>
        ) : null}
        {callLabel ? (
          <span className="hidden sm:block">
            <Badge tone="success">
              <span className="inline-block size-1.5 rounded-full bg-emerald-400" />
              {callLabel}
            </Badge>
          </span>
        ) : null}
        {onStartCall !== undefined ? (
          <Button
            data-testid="call-start"
            variant="subtle"
            className="nx-btn-icon"
            aria-label={t('chat.header.startCall')}
            title={t('chat.header.startCall')}
            disabled={callDisabled === true}
            onClick={onStartCall}
          >
            <PhoneIcon size={17} />
          </Button>
        ) : null}
        {onToggleMute !== undefined ? (
          <Button
            data-testid="conversation-mute"
            variant="subtle"
            className={`nx-btn-icon ${muted ? 'bg-nx-accent-soft text-nx-accent' : ''}`}
            aria-label={muted ? t('chat.header.unmute') : t('chat.header.mute')}
            title={muted ? t('chat.header.unmute') : t('chat.header.mute')}
            aria-pressed={muted}
            onClick={onToggleMute}
          >
            {muted ? <BellOffIcon size={17} /> : <BellIcon size={17} />}
          </Button>
        ) : null}
        <Button
          variant="subtle"
          className="nx-btn-icon"
          aria-label={t('chat.header.safety')}
          title={t('chat.header.safety')}
          onClick={onOpenSafetyNumber}
        >
          <ShieldIcon size={17} />
        </Button>
        {!membersDisabled ? (
          <Button
            variant="subtle"
            className={`nx-btn-icon hidden sm:flex ${showMembers ? 'bg-nx-accent-soft text-nx-accent' : ''}`}
            aria-label={showMembers ? t('chat.header.hideMembers') : t('chat.header.showMembers')}
            title={t('chat.header.membersToggle')}
            aria-pressed={showMembers}
            onClick={onToggleMembers}
          >
            <PanelIcon size={17} />
          </Button>
        ) : null}
        {onRename !== undefined && conversation.kind === 'group' ? (
          <Button
            variant="subtle"
            className="nx-btn-icon hidden sm:flex"
            aria-label={t('chat.header.rename')}
            title={t('chat.header.rename')}
            onClick={() => {
              const next = window.prompt(t('chat.header.renamePrompt'), conversation.title ?? '');
              if (next !== null && next.trim() !== '') onRename(next.trim());
            }}
          >
            <PencilIcon size={16} />
          </Button>
        ) : null}
      </div>
    </header>
  );
}
