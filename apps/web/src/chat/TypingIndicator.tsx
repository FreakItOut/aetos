import type { ReactNode } from 'react';
import { useT } from '../i18n/I18nProvider';

/** „X schreibt …"-Indikator. */
export function TypingIndicator({ names }: { names: string[] }): ReactNode {
  const t = useT();
  if (names.length === 0) return null;
  let label: string;
  if (names.length === 1) label = t('typing.one', { name: names[0] ?? '' });
  else if (names.length === 2)
    label = t('typing.two', { first: names[0] ?? '', second: names[1] ?? '' });
  else label = t('typing.many', { count: names.length });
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
