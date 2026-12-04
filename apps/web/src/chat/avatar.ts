/** Deterministische, kontrastsichere Avatar-Farben (kein Upload). */

const AVATAR_COLORS = [
  '#4f46e5',
  '#0e7490',
  '#047857',
  '#b45309',
  '#be123c',
  '#7e22ce',
  '#1d4ed8',
  '#334155',
] as const;

function hash(value: string): number {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
}

export function avatarColor(seed: string): string {
  return AVATAR_COLORS[hash(seed) % AVATAR_COLORS.length] ?? AVATAR_COLORS[0];
}

export function initialsOf(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
  if (parts.length === 0) return '?';
  const first = parts[0]?.[0] ?? '';
  const second = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return `${first}${second}`.toUpperCase() || '?';
}
