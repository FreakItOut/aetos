import { useState, type FormEvent, type ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { Alert, Button, Input, PresenceDot } from '../components/ui';
import { CloseIcon, UsersIcon, ShieldCheckIcon, StarIcon } from '../components/icons';
import { Avatar } from '../components/Avatar';
import { useChat } from '../hooks/useChat';
import { useT } from '../i18n/I18nProvider';
import { useContacts, displayNameFor } from '../lib/contacts';
import { InviteLinkDialog } from './InviteLinkDialog';

/**
 * Rechte Mitgliederleiste.
 *
 * Rollen: Admins sehen Befördern/Herabstufen und den Einladungslink; normale
 * Mitglieder sehen nur die Rollen-Anzeige (kein Versehen-Herumklicken).
 */
export function MembersSidebar({ conversation }: { conversation: ConversationSummary }): ReactNode {
  const t = useT();
  const chat = useChat();
  const contacts = useContacts();
  const myUserId = chat.myUserId;
  const isGroup = conversation.kind === 'group';
  const me = conversation.members.find((member) => member.userId === myUserId);
  const isAdmin = me?.role === 'admin' || me?.role === 'owner';
  const [handle, setHandle] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  /** Rolle, die gerade umgeschaltet wird (userId) — deaktiviert nur diese Zeile. */
  const [roleBusy, setRoleBusy] = useState<string | null>(null);

  async function addMember(event: FormEvent): Promise<void> {
    event.preventDefault();
    const value = handle.trim().replace(/^@/, '');
    if (value === '') return;
    setBusy('add');
    setError(null);
    try {
      await chat.addConversationMember(conversation.id, value);
      setHandle('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('members.error.add'));
    } finally {
      setBusy(null);
    }
  }

  async function removeMember(userId: string): Promise<void> {
    setBusy(userId);
    setError(null);
    try {
      await chat.removeConversationMember(conversation.id, userId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('members.error.remove'));
    } finally {
      setBusy(null);
    }
  }

  async function changeRole(userId: string, next: 'admin' | 'member'): Promise<void> {
    setRoleBusy(userId);
    setError(null);
    try {
      await chat.setConversationMemberRole(conversation.id, userId, next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('members.error.role'));
    } finally {
      setRoleBusy(null);
    }
  }

  return (
    <aside
      aria-label={t('members.title')}
      className="hidden w-64 shrink-0 flex-col border-l border-nx-border bg-nx-surface/60 p-4 lg:flex xl:w-72"
    >
      <h3 className="mb-3 flex items-center justify-between text-xs font-semibold tracking-wide text-nx-muted uppercase">
        <span className="flex items-center gap-2">
          <UsersIcon size={15} />
          {t('members.title')}
        </span>
        <span className="rounded-full border border-nx-border bg-nx-surface-2 px-2 py-0.5 text-[10px] font-medium text-nx-muted">
          {conversation.members.length}
        </span>
      </h3>

      {isGroup && isAdmin ? (
        <Button
          variant="ghost"
          data-testid="members-invite"
          className="mb-3 w-full text-xs"
          onClick={() => setInviteOpen(true)}
        >
          {t('invite.open')}
        </Button>
      ) : null}

      <ul className="flex-1 space-y-0.5 overflow-y-auto">
        {conversation.members.map((member) => {
          const memberIsAdmin = member.role === 'admin' || member.role === 'owner';
          const isSelf = member.userId === myUserId;
          const displayName = displayNameFor(member.handle, member.displayName, contacts);
          const rowBusy = busy === member.userId || roleBusy === member.userId;
          return (
            <li
              key={member.userId}
              data-testid="member-row"
              data-role={member.role}
              className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-nx-surface-2"
            >
              <div className="flex min-w-0 items-center gap-2">
                <div className="relative shrink-0">
                  <Avatar seed={member.userId} name={displayName} size={32} />
                  <span className="absolute -right-0.5 -bottom-0.5 rounded-full ring-2 ring-[var(--nx-surface)]">
                    <PresenceDot status={chat.presenceOf(member.userId)} />
                  </span>
                </div>
                <div className="min-w-0">
                  <p className="flex items-center gap-1 truncate text-sm text-nx-text">
                    <span className="truncate" title={`@${member.handle}`}>
                      {displayName}
                    </span>
                    {isSelf ? <span className="text-nx-faint"> {t('members.you')}</span> : null}
                    {memberIsAdmin ? (
                      <span
                        data-testid="member-admin-badge"
                        role="img"
                        title={t('members.role.admin')}
                        aria-label={t('members.role.admin')}
                        className="shrink-0 text-nx-accent"
                      >
                        <ShieldCheckIcon size={12} />
                      </span>
                    ) : null}
                  </p>
                  <p className="truncate text-xs text-nx-muted">
                    @{member.handle}
                    {isGroup ? (
                      <span className="text-nx-faint">
                        {' '}
                        · {memberIsAdmin ? t('members.role.admin') : t('members.role.member')}
                      </span>
                    ) : null}
                  </p>
                </div>
              </div>
              {isGroup ? (
                <div className="flex shrink-0 items-center gap-0.5">
                  {isAdmin && !isSelf ? (
                    <Button
                      variant="subtle"
                      data-testid="member-role-toggle"
                      className="nx-btn-xs"
                      title={
                        memberIsAdmin ? t('members.demote') : t('members.promote')
                      }
                      aria-label={
                        memberIsAdmin
                          ? t('members.demoteAria', { name: displayName })
                          : t('members.promoteAria', { name: displayName })
                      }
                      disabled={rowBusy}
                      onClick={() => void changeRole(member.userId, memberIsAdmin ? 'member' : 'admin')}
                    >
                      {memberIsAdmin ? <StarIcon size={13} /> : <ShieldCheckIcon size={13} />}
                    </Button>
                  ) : null}
                  {member.userId !== myUserId && (isAdmin || isSelf) ? (
                    <Button
                      variant="subtle"
                      data-testid="member-remove"
                      className="nx-btn-xs"
                      title={t('members.remove')}
                      aria-label={t('members.removeAria', { name: displayName })}
                      disabled={rowBusy}
                      onClick={() => void removeMember(member.userId)}
                    >
                      <CloseIcon size={13} />
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      {isGroup && isAdmin ? (
        <form
          onSubmit={(event) => void addMember(event)}
          className="mt-3 space-y-2 border-t border-nx-border pt-3"
        >
          <Input
            label={t('members.addLabel')}
            placeholder="@handle"
            value={handle}
            onChange={(event) => setHandle(event.target.value)}
            disabled={busy !== null}
          />
          <Button
            type="submit"
            variant="ghost"
            className="w-full"
            pending={busy === 'add'}
            disabled={handle.trim() === ''}
          >
            {t('members.add')}
          </Button>
        </form>
      ) : null}

      {error ? (
        <div className="mt-2">
          <Alert>{error}</Alert>
        </div>
      ) : null}

      {inviteOpen ? (
        <InviteLinkDialog
          conversationId={conversation.id}
          onClose={() => setInviteOpen(false)}
        />
      ) : null}
    </aside>
  );
}
