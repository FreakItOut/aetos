import type { ReactNode } from 'react';
import { avatarColor, initialsOf } from '../chat/avatar';

/** Deterministischer Initialen-Avatar; Farbe kommt aus einer stabilen Palette. */
export function Avatar({
  seed,
  name,
  size = 36,
  className = '',
}: {
  /** Stabile ID (userId, bei Gruppen die conversationId). */
  seed: string;
  name: string;
  size?: number;
  className?: string;
}): ReactNode {
  return (
    <span
      aria-hidden
      title={name}
      className={`inline-grid shrink-0 place-items-center rounded-full font-semibold text-white ring-1 ring-black/10 ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10, Math.round(size * 0.38)),
        backgroundColor: avatarColor(seed),
      }}
    >
      {initialsOf(name)}
    </span>
  );
}
