import type { ReactNode } from 'react';
import { REACTION_EMOJIS, type ReactionSummary } from './messageModel';

export function ReactionBar({
  reactions,
  onToggle,
}: {
  reactions: ReactionSummary[];
  onToggle: (emoji: string, action: 'add' | 'remove') => void;
}): ReactNode {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {reactions.map((reaction) => (
        <button
          key={reaction.emoji}
          type="button"
          title={reaction.users.join(', ')}
          aria-label={`${reaction.emoji} Reaktion, ${reaction.count} ${reaction.count === 1 ? 'Person' : 'Personen'}${reaction.mine ? ', von dir' : ''}`}
          aria-pressed={reaction.mine}
          onClick={() => onToggle(reaction.emoji, reaction.mine ? 'remove' : 'add')}
          className={`focus-ring inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs transition ${
            reaction.mine
              ? 'border-indigo-400/40 bg-indigo-500/20 text-indigo-100'
              : 'border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10'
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
            title={`Mit ${emoji} reagieren`}
            aria-label={`Mit ${emoji} reagieren`}
            onClick={() => onToggle(emoji, 'add')}
            className="focus-ring rounded-full px-1 py-0.5 text-xs opacity-60 hover:bg-white/10 hover:opacity-100"
          >
            {emoji}
          </button>
        ))}
      </span>
    </div>
  );
}
