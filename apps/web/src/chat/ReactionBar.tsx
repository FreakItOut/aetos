import type { ReactNode } from 'react';
import { REACTION_EMOJIS, type ReactionSummary } from './messageModel';
import { useT } from '../i18n/I18nProvider';

export function ReactionBar({
  reactions,
  onToggle,
}: {
  reactions: ReactionSummary[];
  onToggle: (emoji: string, action: 'add' | 'remove') => void;
}): ReactNode {
  const t = useT();
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {reactions.map((reaction) => (
        <button
          key={reaction.emoji}
          type="button"
          title={reaction.users.join(', ')}
          aria-label={`${t('chat.reactionAria', {
            emoji: reaction.emoji,
            people: t('chat.reaction', { count: reaction.count }),
          })}${reaction.mine ? t('chat.reactionMine') : ''}`}
          aria-pressed={reaction.mine}
          onClick={() => onToggle(reaction.emoji, reaction.mine ? 'remove' : 'add')}
          className={`focus-ring inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs transition ${
            reaction.mine
              ? 'border-nx-accent-border bg-nx-accent-soft text-nx-text'
              : 'border-nx-border bg-nx-surface-2 text-nx-muted hover:bg-nx-surface-3'
          }`}
        >
          <span>{reaction.emoji}</span>
          <span className="tabular-nums">{reaction.count}</span>
        </button>
      ))}
      <span className="ml-0.5 hidden items-center gap-0.5 group-hover:inline-flex">
        {REACTION_EMOJIS.filter((emoji) => !reactions.some((r) => r.emoji === emoji)).map((emoji) => (
          <button
            key={emoji}
            type="button"
            title={t('chat.reactWith', { emoji })}
            aria-label={t('chat.reactWith', { emoji })}
            onClick={() => onToggle(emoji, 'add')}
            className="focus-ring rounded-full px-1 py-0.5 text-xs opacity-60 hover:bg-nx-surface-3 hover:opacity-100"
          >
            {emoji}
          </button>
        ))}
      </span>
    </div>
  );
}
