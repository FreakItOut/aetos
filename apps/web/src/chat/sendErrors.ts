import type { ConversationSummary } from '@nexus/protocol';

/**
 * Fehlerklassifikation für Sende-Retry.
 *
 * Ein HTTP 400 mit Epochenbezug bedeutet: der Request wurde mit einer veralteten
 * `keyEpoch` verschlüsselt (z. B. Mitgliederwechsel). Die alten Requests dürfen
 * NICHT erneut gesendet werden — stattdessen Konversation neu laden und frisch
 * verschlüsseln.
 */

interface ErrorLike {
  status?: unknown;
  code?: unknown;
  message?: unknown;
}

function readError(error: unknown): ErrorLike {
  if (typeof error !== 'object' || error === null) return {};
  return error as ErrorLike;
}

function readStatus(error: unknown): number | null {
  const status = readError(error).status;
  return typeof status === 'number' ? status : null;
}

export function isEpochRelated400(error: unknown): boolean {
  if (readStatus(error) !== 400) return false;
  const { code, message } = readError(error);
  const haystack = `${typeof code === 'string' ? code : ''} ${typeof message === 'string' ? message : ''}`.toLowerCase();
  // Bekannte/erwartbare Formulierungen: epoch / epoche / stale …
  return /epoch|epoche|stale/.test(haystack);
}

/** Retry nach epochbezogenem 400: neu verschlüsseln statt alte Requests senden. */
export function shouldResendFreshAfter400(error: unknown): boolean {
  return isEpochRelated400(error);
}

/**
 * Nach einem Refresh die frische Konversation verwenden — aber nie eine
 * ältere Epoche über eine neuere legen.
 */
export function resolveConversationForSend(
  current: ConversationSummary | null,
  fresh: ConversationSummary,
): ConversationSummary {
  if (current === null) return fresh;
  return fresh.keyEpoch >= current.keyEpoch ? fresh : current;
}
