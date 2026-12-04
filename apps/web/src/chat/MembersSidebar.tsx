import { useState, type FormEvent, type ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { Alert, Button, Input, PresenceDot } from '../components/ui';
import { useChat } from '../hooks/useChat';
import { useT } from '../i18n/I18nProvider';

/** Rechte Mitgliederleiste; Hinzufügen/Entfernen nur in Gruppen. */
export function MembersSidebar({ conversation }: { conversation: ConversationSummary }): ReactNode {
  const t = useT();
  const chat = useChat();
  const myUserId = chat.myUserId;
  const isGroup = conversation.kind === 'group';
  const [handle, setHandle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function addMember(event: FormEvent): Promise<void> {
    event.preventDefault();
    const value = handle.trim().replace(/^@/, '');
    if (value === '') return;
    setBusy(true);
    setError(null);
    try {
      await chat.addConversationMember(conversation.id, value);
      setHandle('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('members.error.add'));
    } finally {
      setBusy(false);
    }
  }

  async function removeMember(userId: string): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await chat.removeConversationMember(conversation.id, userId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('members.error.remove'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside
      aria-label={t('members.title')}
      className="hidden w-64 shrink-0 flex-col border-l border-white/5 bg-zinc-900/40 p-4 lg:flex xl:w-72"
    >
      <h3 className="mb-3 flex items-center justify-between text-xs font-semibold tracking-wide text-zinc-400 uppercase">
        {t('members.title')}
        <span className="rounded-full bg-white/5 px-2 py-0.5 text-[10px] font-medium text-zinc-400">
          {conversation.members.length}
        </span>
      </h3>
      <ul className="flex-1 space-y-0.5 overflow-y-auto">
        {conversation.members.map((member) => (
          <li key={member.userId} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-white/5">
            <div className="flex min-w-0 items-center gap-2">
              <div className="relative shrink-0">
                <div className="grid size-8 place-items-center rounded-full bg-white/5 text-[11px] font-semibold text-zinc-300">
                  {initials(member.displayName)}
                </div>
                <span className="absolute -right-0.5 -bottom-0.5 rounded-full ring-2 ring-zinc-900">
                  <PresenceDot status={chat.presenceOf(member.userId)} />
                </span>
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm text-zinc-200">
                  {member.displayName}
                  {member.userId === myUserId ? (
                    <span className="text-zinc-500"> {t('members.you')}</span>
                  ) : null}
                </p>
                <p className="truncate text-xs text-zinc-500">@{member.handle}</p>
              </div>
            </div>
            {isGroup && member.userId !== myUserId ? (
              <Button
                variant="subtle"
                className="px-1.5 py-1 text-xs"
                title={t('members.remove')}
                aria-label={t('members.removeAria', { name: member.displayName })}
                disabled={busy}
                onClick={() => void removeMember(member.userId)}
              >
                ✕
              </Button>
            ) : null}
          </li>
        ))}
      </ul>

      {isGroup ? (
        <form onSubmit={(event) => void addMember(event)} className="mt-3 space-y-2 border-t border-white/5 pt-3">
          <Input
            label={t('members.addLabel')}
            placeholder="@handle"
            value={handle}
            onChange={(event) => setHandle(event.target.value)}
            disabled={busy}
          />
          <Button type="submit" variant="ghost" className="w-full" pending={busy} disabled={handle.trim() === ''}>
            {t('members.add')}
          </Button>
          {error ? <Alert>{error}</Alert> : null}
        </form>
      ) : null}
    </aside>
  );
}

/** Initialen für den Mitglieder-Avatar (max. zwei Buchstaben). */
function initials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
  if (parts.length === 0) return '?';
  const first = parts[0]?.[0] ?? '';
  const second = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return `${first}${second}`.toUpperCase() || '?';
}
