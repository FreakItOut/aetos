import type { ReactNode } from 'react';

/** „X schreibt …"-Indikator. */
export function TypingIndicator({ names }: { names: string[] }): ReactNode {
  if (names.length === 0) return null;
  let label: string;
  if (names.length === 1) label = `${names[0]} schreibt …`;
  else if (names.length === 2) label = `${names[0]} und ${names[1]} schreiben …`;
  else label = `${names.length} Personen schreiben …`;
  return (
    <div className="px-4 pb-1 text-xs text-zinc-500" aria-live="polite">
      <span className="mr-1 inline-flex gap-0.5">
        <span className="size-1 animate-bounce rounded-full bg-zinc-500 [animation-delay:-0.3s]" />
        <span className="size-1 animate-bounce rounded-full bg-zinc-500 [animation-delay:-0.15s]" />
        <span className="size-1 animate-bounce rounded-full bg-zinc-500" />
      </span>
      {label}
    </div>
  );
}
