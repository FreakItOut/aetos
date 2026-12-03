/**
 * Lokale Entwürfe pro Konversation (`nexus.draft.<conversationId>`).
 * Nur Text; Anhänge/Reply/Edit werden nicht persistiert.
 */

export const DRAFT_KEY_PREFIX = 'nexus.draft.';

export function draftStorageKey(conversationId: string): string {
  return `${DRAFT_KEY_PREFIX}${conversationId}`;
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** Entwurf lesen; leerer/fehlender Wert → ''. */
export function readDraft(conversationId: string): string {
  try {
    return storage()?.getItem(draftStorageKey(conversationId)) ?? '';
  } catch {
    return '';
  }
}

/** Entwurf speichern; leerer Text entfernt den Eintrag. */
export function writeDraft(conversationId: string, text: string): void {
  try {
    const store = storage();
    if (store === null) return;
    if (text === '') store.removeItem(draftStorageKey(conversationId));
    else store.setItem(draftStorageKey(conversationId), text);
  } catch {
    // Blockierter Speicher → Entwurf lebt nur im aktuellen Composer.
  }
}

/** Entwurf nach erfolgreichem Senden löschen. */
export function clearDraft(conversationId: string): void {
  try {
    storage()?.removeItem(draftStorageKey(conversationId));
  } catch {
    // Ignorieren — Senden war erfolgreich.
  }
}
