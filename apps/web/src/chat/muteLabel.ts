export type MuteRemaining = {
  unit: 'minutes' | 'hours' | 'days';
  count: number;
};

export function muteRemaining(until: number, now: number = Date.now()): MuteRemaining | null {
  const remainingMs = until - now;
  if (remainingMs <= 0) return null;
  const minutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  if (minutes < 60) return { unit: 'minutes', count: minutes };
  const hours = Math.ceil(minutes / 60);
  if (hours < 48) return { unit: 'hours', count: hours };
  return { unit: 'days', count: Math.ceil(hours / 24) };
}
