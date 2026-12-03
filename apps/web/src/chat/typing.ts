/**
 * Typing-Indikator, pure Logik.
 *
 * Eingehend: `typing start` → Nutzer 6 s anzeigen (`TYPING_TIMEOUT_MS`),
 * `stop` entfernt; abgelaufene Einträge werden gepruned.
 * Ausgehend: `start` bei Tastatureingabe, `stop` nach 2 s Inaktivität
 * (`TYPING_STOP_DELAY_MS`) oder beim Senden.
 */

export type TypingState = Readonly<Record<string, number>>;

export const TYPING_TIMEOUT_MS = 6000;
export const TYPING_STOP_DELAY_MS = 2000;
/** Mindestabstand zwischen zwei `start`-Sends (Throttle). */
export const TYPING_START_INTERVAL_MS = 2000;

export const EMPTY_TYPING: TypingState = {};

export function addTyping(state: TypingState, key: string, now: number, timeoutMs: number = TYPING_TIMEOUT_MS): TypingState {
  return { ...state, [key]: now + timeoutMs };
}

export function removeTyping(state: TypingState, key: string): TypingState {
  if (!(key in state)) return state;
  const next: Record<string, number> = { ...state };
  delete next[key];
  return next;
}

export function pruneTyping(state: TypingState, now: number): TypingState {
  let changed = false;
  const next: Record<string, number> = {};
  for (const [key, expiresAt] of Object.entries(state)) {
    if (expiresAt > now) next[key] = expiresAt;
    else changed = true;
  }
  return changed ? next : state;
}

export function isTyping(state: TypingState, key: string, now: number): boolean {
  const expiresAt = state[key];
  return expiresAt !== undefined && expiresAt > now;
}

export function activeTypingKeys(state: TypingState, now: number, exclude: readonly string[] = []): string[] {
  const excluded = new Set(exclude);
  return Object.entries(state)
    .filter(([key, expiresAt]) => expiresAt > now && !excluded.has(key))
    .map(([key]) => key)
    .sort();
}

// ── Ausgehend ──────────────────────────────────────────────────────────────

/** `start` senden, wenn der letzte `start` länger als `intervalMs` her ist. */
export function shouldSendTypingStart(lastStartAt: number | null, now: number, intervalMs: number = TYPING_START_INTERVAL_MS): boolean {
  return lastStartAt === null || now - lastStartAt >= intervalMs;
}
