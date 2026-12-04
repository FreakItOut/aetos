/**
 * Lokale Entwürfe pro Konversation (`nexus.draft.<conversationId>`).
 * Nur Text; Anhänge/Reply/Edit werden nicht persistiert.
 */

export const DRAFT_KEY_PREFIX = 'nexus.draft.';
export const DRAFTS_CHANGED_EVENT = 'nexus:drafts-changed';

function emitDraftsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(DRAFTS_CHANGED_EVENT));
  }
}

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
    emitDraftsChanged();
  } catch {
    // Blockierter Speicher → Entwurf lebt nur im aktuellen Composer.
  }
}

/** Entwurf nach erfolgreichem Senden löschen. */
export function clearDraft(conversationId: string): void {
  try {
    storage()?.removeItem(draftStorageKey(conversationId));
    emitDraftsChanged();
  } catch {
    // Ignorieren — Senden war erfolgreich.
  }
}

/** Alle lokalen Entwürfe löschen (Einstellungen → Daten). Liefert die Anzahl. */
export function clearAllDrafts(): number {
  try {
    const store = storage();
    if (store === null) return 0;
    const keys: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key !== null && key.startsWith(DRAFT_KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
    emitDraftsChanged();
    return keys.length;
  } catch {
    return 0;
  }
}

export interface StoredDraft {
  conversationId: string;
  text: string;
}

/** Übersicht für die Einstellungen; Reihenfolge = Speicherreihenfolge. */
export function listDrafts(): StoredDraft[] {
  try {
    const store = storage();
    if (store === null) return [];
    const drafts: StoredDraft[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key === null || !key.startsWith(DRAFT_KEY_PREFIX)) continue;
      const text = store.getItem(key) ?? '';
      if (text === '') continue;
      drafts.push({ conversationId: key.slice(DRAFT_KEY_PREFIX.length), text });
    }
    return drafts;
  } catch {
    return [];
  }
}
