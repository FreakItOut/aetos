import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ConversationSummary } from '@nexus/protocol';
import { Badge, Button } from '../components/ui';
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BellIcon,
  BellOffIcon,
  CheckIcon,
  DownloadIcon,
  MenuIcon,
  MoreHorizontalIcon,
  PanelIcon,
  PencilIcon,
  PhoneIcon,
  PinIcon,
  SearchIcon,
  ShieldIcon,
  StarIcon,
  UsersIcon,
} from '../components/icons';
import { Avatar } from '../components/Avatar';
import { conversationTitle } from './conversationSort';
import { muteRemaining } from './muteLabel';
import { useI18n } from '../i18n/I18nProvider';
import { useContacts } from '../lib/contacts';
import type { TranslationKey } from '../i18n/messages.de';

export type MuteDuration = 'off' | '1h' | '8h' | '1w' | 'forever';

const MUTE_OPTIONS: Array<{ value: MuteDuration; labelKey: TranslationKey }> = [
  { value: 'off', labelKey: 'chat.mute.off' },
  { value: '1h', labelKey: 'chat.mute.1h' },
  { value: '8h', labelKey: 'chat.mute.8h' },
  { value: '1w', labelKey: 'chat.mute.1w' },
  { value: 'forever', labelKey: 'chat.mute.forever' },
];

const MUTE_UNIT_KEYS = {
  minutes: 'chat.mute.minutes',
  hours: 'chat.mute.hours',
  days: 'chat.mute.days',
} as const;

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
  favorite = false,
  onToggleFavorite,
  pinCount = 0,
  pinsOpen = false,
  onTogglePins,
  archived = false,
  onToggleArchive,
  mutedUntil,
  onSetMute,
  mentionCount = 0,
  onAddContact,
  onExport,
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
  favorite?: boolean | undefined;
  onToggleFavorite?: (() => void) | undefined;
  pinCount?: number | undefined;
  pinsOpen?: boolean | undefined;
  onTogglePins?: (() => void) | undefined;
  archived?: boolean | undefined;
  onToggleArchive?: (() => void) | undefined;
  /** `undefined` = nicht stumm, `null` = unbegrenzt, Zahl = Epoch. */
  mutedUntil?: number | null | undefined;
  onSetMute?: ((duration: MuteDuration) => void) | undefined;
  mentionCount?: number | undefined;
  /** „Aus Chat hinzufügen": Kontakt für den Gesprächspartner anlegen. */
  onAddContact?: (() => void) | undefined;
  /** Chat lokal exportieren (Markdown/TXT). */
  onExport?: (() => void) | undefined;
}): ReactNode {
  const { language, t } = useI18n();
  const contacts = useContacts();
  const [openMenu, setOpenMenu] = useState<'mute' | 'more' | null>(null);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const muteAnchorRef = useRef<HTMLSpanElement | null>(null);
  const moreAnchorRef = useRef<HTMLSpanElement | null>(null);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0, width: 192 });
  const title = conversationTitle(conversation, myUserId, language, contacts);
  const avatarMember =
    conversation.members.find((member) => member.userId !== myUserId) ?? conversation.members[0];
  const avatarSeed =
    conversation.kind === 'group' ? conversation.id : (avatarMember?.userId ?? conversation.id);
  const titleTooltip =
    avatarMember !== undefined && conversation.title?.trim() === ''
      ? `@${avatarMember.handle}`
      : avatarMember !== undefined
        ? `${title} · @${avatarMember.handle}`
        : title;
  const muted = mutedUntil === null || typeof mutedUntil === 'number';
  const remaining = typeof mutedUntil === 'number' ? muteRemaining(mutedUntil) : null;
  const muteLabel = muted
    ? mutedUntil === null
      ? t('chat.mute.foreverLabel')
      : remaining !== null
        ? `${t('chat.muted')} · ${t(MUTE_UNIT_KEYS[remaining.unit], { count: remaining.count })}`
        : t('chat.muted')
    : t('chat.header.mute');
  const activeMuteOption: MuteDuration = !muted
    ? 'off'
    : mutedUntil === null
      ? 'forever'
      : remaining === null
        ? 'off'
        : remaining.unit === 'minutes'
          ? '1h'
          : remaining.unit === 'hours' && remaining.count <= 8
            ? '8h'
            : '1w';

  useEffect(() => {
    if (openMenu === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpenMenu(null);
      const anchor = openMenu === 'mute' ? muteAnchorRef.current : moreAnchorRef.current;
      anchor?.querySelector<HTMLElement>('button')?.focus();
    };
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (menuRef.current?.contains(target) === true) return;
      if (actionsRef.current?.contains(target) === true) return;
      setOpenMenu(null);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [openMenu]);

  useLayoutEffect(() => {
    if (openMenu === null) return undefined;
    const anchor = openMenu === 'mute' ? muteAnchorRef.current : moreAnchorRef.current;
    if (anchor === null) return undefined;
    const reposition = (): void => {
      const rect = anchor.getBoundingClientRect();
      const width = Math.min(
        openMenu === 'mute' ? 192 : 208,
        Math.max(160, window.innerWidth - 16),
      );
      const menuHeight = menuRef.current?.offsetHeight ?? (openMenu === 'mute' ? 220 : 180);
      const margin = 8;
      const maxLeft = Math.max(margin, window.innerWidth - width - margin);
      const left = Math.min(Math.max(margin, rect.right - width), maxLeft);
      let top = rect.bottom + 6;
      if (top + menuHeight > window.innerHeight - margin) {
        top = Math.max(margin, rect.top - menuHeight - 6);
      }
      setMenuPos({ top, left, width });
    };
    reposition();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    const firstItem = menuRef.current?.querySelector<HTMLElement>(
      '[role="menuitemradio"][aria-checked="true"], [role="menuitem"]',
    );
    firstItem?.focus();
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [openMenu]);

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
        <Avatar
          seed={avatarSeed}
          name={title}
          size={36}
          className="hidden rounded-xl sm:inline-grid"
        />
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <h2 className="truncate text-sm font-semibold text-nx-text" title={titleTooltip}>
              {title}
            </h2>
            {mentionCount > 0 ? (
              <span
                data-testid="header-mention-badge"
                role="img"
                aria-label={t('chat.mentions', { count: mentionCount })}
                title={t('chat.mentions', { count: mentionCount })}
                className="shrink-0 rounded-full border border-nx-accent-border bg-nx-accent-soft px-1.5 py-0.5 text-[10px] font-semibold text-nx-accent"
              >
                @{mentionCount > 99 ? '99+' : mentionCount}
              </span>
            ) : null}
            {archived ? (
              <span className="hidden shrink-0 rounded-full border border-nx-border bg-nx-surface-2 px-1.5 py-0.5 text-[10px] text-nx-muted sm:inline">
                {t('chat.archive.badge')}
              </span>
            ) : null}
          </div>
          <p className="truncate text-[11px] text-nx-muted">
            {conversation.kind === 'group'
              ? t('chat.header.group', { count: conversation.members.length })
              : t('chat.header.dm')}
            <span className="mx-1 text-nx-faint">·</span>
            <span title={t('chat.e2eeTitle')}>{t('chat.header.e2ee')}</span>
          </p>
        </div>
      </div>

      <div ref={actionsRef} className="relative flex shrink-0 items-center gap-0.5">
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

        {onTogglePins !== undefined ? (
          <Button
            data-testid="conversation-pins"
            variant="subtle"
            className={`nx-btn-icon relative ${pinsOpen ? 'bg-nx-accent-soft text-nx-accent' : ''}`}
            aria-label={t('chat.pins.button', { count: pinCount })}
            title={t('chat.pins.button', { count: pinCount })}
            aria-pressed={pinsOpen}
            onClick={onTogglePins}
          >
            <PinIcon size={17} />
            {pinCount > 0 ? (
              <span className="absolute -top-0.5 -right-0.5 grid min-w-4 place-items-center rounded-full bg-[var(--nx-accent-solid)] px-1 text-[9px] font-semibold text-[var(--nx-accent-contrast)]">
                {pinCount > 99 ? '99+' : pinCount}
              </span>
            ) : null}
          </Button>
        ) : null}

        {callLabel ? (
          <span className="hidden sm:block">
            <Badge tone="success">
              <span className="inline-block size-1.5 rounded-full bg-nx-success" />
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

        {onToggleFavorite !== undefined ? (
          <Button
            data-testid="conversation-favorite-toggle"
            variant="subtle"
            className={`nx-btn-icon ${favorite ? 'text-amber-300' : ''}`}
            aria-label={favorite ? t('chat.favorite.remove') : t('chat.favorite.add')}
            title={favorite ? t('chat.favorite.remove') : t('chat.favorite.add')}
            aria-pressed={favorite}
            onClick={onToggleFavorite}
          >
            <StarIcon size={17} filled={favorite} />
          </Button>
        ) : null}

        {onSetMute !== undefined ? (
          <span ref={muteAnchorRef} className="inline-flex">
            <Button
              data-testid="conversation-mute"
              variant="subtle"
              className={`nx-btn-icon ${muted ? 'bg-nx-accent-soft text-nx-accent' : ''}`}
              aria-label={muteLabel}
              title={muteLabel}
              aria-haspopup="menu"
              aria-expanded={openMenu === 'mute'}
              onClick={() => setOpenMenu((current) => (current === 'mute' ? null : 'mute'))}
            >
              {muted ? <BellOffIcon size={17} /> : <BellIcon size={17} />}
            </Button>
          </span>
        ) : null}

        <span ref={moreAnchorRef} className="inline-flex">
          <Button
            data-testid="conversation-menu"
            variant="subtle"
            className={`nx-btn-icon ${openMenu === 'more' ? 'bg-nx-accent-soft text-nx-accent' : ''}`}
            aria-label={t('chat.header.more')}
            title={t('chat.header.more')}
            aria-haspopup="menu"
            aria-expanded={openMenu === 'more'}
            onClick={() => setOpenMenu((current) => (current === 'more' ? null : 'more'))}
          >
            <MoreHorizontalIcon size={18} />
          </Button>
        </span>
      </div>
      {typeof document !== 'undefined' && openMenu === 'mute' && onSetMute !== undefined
        ? createPortal(
            <div
              ref={menuRef}
              data-testid="conversation-mute-menu"
              role="menu"
              aria-label={t('chat.mute.title')}
              style={{
                position: 'fixed',
                top: menuPos.top,
                left: menuPos.left,
                width: menuPos.width,
              }}
              className="nx-card z-[1000] max-h-[min(70vh,24rem)] overflow-y-auto p-1"
            >
              {MUTE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={activeMuteOption === option.value}
                  data-testid={`conversation-mute-${option.value}`}
                  onClick={() => {
                    onSetMute(option.value);
                    setOpenMenu(null);
                  }}
                  className="focus-ring flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-nx-text transition hover:bg-nx-surface-2"
                >
                  <span>{t(option.labelKey)}</span>
                  {activeMuteOption === option.value ? <CheckIcon size={14} /> : null}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
      {typeof document !== 'undefined' && openMenu === 'more'
        ? createPortal(
            <div
              ref={menuRef}
              data-testid="conversation-more-menu"
              role="menu"
              aria-label={t('chat.header.more')}
              style={{
                position: 'fixed',
                top: menuPos.top,
                left: menuPos.left,
                width: menuPos.width,
              }}
              className="nx-card z-[1000] max-h-[min(70vh,24rem)] overflow-y-auto p-1"
            >
              <button
                type="button"
                role="menuitem"
                data-testid="conversation-menu-safety"
                onClick={() => {
                  setOpenMenu(null);
                  onOpenSafetyNumber();
                }}
                className="focus-ring flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-nx-text transition hover:bg-nx-surface-2"
              >
                <ShieldIcon size={15} />
                {t('chat.header.safety')}
              </button>
              {!membersDisabled ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-menu-members"
                  aria-pressed={showMembers}
                  onClick={() => {
                    setOpenMenu(null);
                    onToggleMembers();
                  }}
                  className="focus-ring flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-nx-text transition hover:bg-nx-surface-2"
                >
                  <PanelIcon size={15} />
                  <span className="flex-1">
                    {showMembers ? t('chat.header.hideMembers') : t('chat.header.showMembers')}
                  </span>
                </button>
              ) : null}
              {onRename !== undefined && conversation.kind === 'group' ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-menu-rename"
                  onClick={() => {
                    setOpenMenu(null);
                    const next = window.prompt(
                      t('chat.header.renamePrompt'),
                      conversation.title ?? '',
                    );
                    if (next !== null && next.trim() !== '') onRename(next.trim());
                  }}
                  className="focus-ring flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-nx-text transition hover:bg-nx-surface-2"
                >
                  <PencilIcon size={15} />
                  {t('chat.header.rename')}
                </button>
              ) : null}
              {onAddContact !== undefined ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-menu-add-contact"
                  onClick={() => {
                    setOpenMenu(null);
                    onAddContact();
                  }}
                  className="focus-ring flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-nx-text transition hover:bg-nx-surface-2"
                >
                  <UsersIcon size={15} />
                  {t('contacts.addFromChat')}
                </button>
              ) : null}
              {onExport !== undefined ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-menu-export"
                  onClick={() => {
                    setOpenMenu(null);
                    onExport();
                  }}
                  className="focus-ring flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-nx-text transition hover:bg-nx-surface-2"
                >
                  <DownloadIcon size={15} />
                  {t('export.menu')}
                </button>
              ) : null}
              {onToggleArchive !== undefined ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-archive-toggle"
                  onClick={() => {
                    setOpenMenu(null);
                    onToggleArchive();
                  }}
                  className="focus-ring flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-nx-text transition hover:bg-nx-surface-2"
                >
                  {archived ? <ArchiveRestoreIcon size={15} /> : <ArchiveIcon size={15} />}
                  {archived ? t('chat.archive.restore') : t('chat.archive.action')}
                </button>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </header>
  );
}
