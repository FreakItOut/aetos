/**
 * Lokales Adressbuch (`nexus.contacts`): Handle → Anzeigename, Notiz, Favorit.
 *
 * Bewusst rein lokal (localStorage) und ohne Server-Sync:
 *  - Spitznamen sind eine Sicht dieses Geräts, kein Teil des Profils.
 *  - Der Schlüssel ist das normalisierte Handle (klein, ohne `@`), weil
 *    Nutzer-IDs zwar stabil sind, aber der Handle der Schlüssel ist, den
 *    Nutzer tatsächlich kennen (Chat-Liste, Suche, Teilen).
 *
 * Wie `preferences.ts`: versionierter Speicher, `useSyncExternalStore` für die
 * UI, defensive `sanitize`-Migration (defektes JSON → leeres Adressbuch).
 */

import { useSyncExternalStore } from 'react';

export const CONTACTS_STORAGE_KEY = 'nexus.contacts';
export const CONTACTS_VERSION = 1;

/** Maximallängen (Anzeige bleibt einzeilig, Storage bleibt klein). */
export const CONTACT_NAME_MAX = 60;
export const CONTACT_NOTE_MAX = 280;

export interface Contact {
  /** Normalisiertes Handle (klein, ohne `@`) — Primärschlüssel. */
  handle: string;
  /** Optionaler Spitzname; leer = Original-Anzeigename verwenden. */
  alias: string;
  note: string;
  favorite: boolean;
  updatedAt: string;
}

export interface ContactsState {
  contacts: Contact[];
}

/** Handle normalisieren: `@Alice ` → `alice`. */
export function normalizeContactHandle(handle: string): string {
  return handle.trim().replace(/^@+/, '').toLowerCase();
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function sanitizeContacts(value: unknown): Contact[] {
  if (!Array.isArray(value)) return [];
  const byHandle = new Map<string, Contact>();
  for (const item of value) {
    const record = asRecord(item);
    const handle = normalizeContactHandle(
      typeof record.handle === 'string' ? record.handle : '',
    );
    if (handle === '') continue;
    const alias = text(record.alias, CONTACT_NAME_MAX);
    const note = text(record.note, CONTACT_NOTE_MAX);
    const favorite = record.favorite === true;
    const updatedAt =
      typeof record.updatedAt === 'string' && Number.isFinite(Date.parse(record.updatedAt))
        ? record.updatedAt
        : new Date(0).toISOString();
    // Ein leerer Eintrag ohne Inhalt ist kein Kontakt.
    if (alias === '' && note === '' && !favorite) continue;
    byHandle.set(handle, { handle, alias, note, favorite, updatedAt });
  }
  return [...byHandle.values()].sort((a, b) => a.handle.localeCompare(b.handle));
}

export function readContacts(): Contact[] {
  try {
    const store = storage();
    if (store === null) return [];
    const raw = store.getItem(CONTACTS_STORAGE_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    const record = asRecord(parsed);
    if (record.version !== CONTACTS_VERSION) return [];
    return sanitizeContacts(record.contacts);
  } catch {
    return [];
  }
}

let snapshot: Contact[] | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function writeContacts(next: Contact[]): Contact[] {
  const safe = sanitizeContacts(next);
  snapshot = safe;
  try {
    storage()?.setItem(
      CONTACTS_STORAGE_KEY,
      JSON.stringify({ version: CONTACTS_VERSION, contacts: safe }),
    );
  } catch {
    // Privater Modus: Adressbuch gilt für die Sitzung, ohne Persistenz.
  }
  notify();
  return safe;
}

function getSnapshot(): Contact[] {
  snapshot ??= readContacts();
  return snapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** React-Hook: Adressbuch, reagiert sofort auf Änderungen. */
export function useContacts(): Contact[] {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export interface ContactInput {
  handle: string;
  alias?: string | undefined;
  note?: string | undefined;
  favorite?: boolean | undefined;
}

/**
 * Legt einen Kontakt an oder aktualisiert ihn (Upsert per Handle).
 * Liefert das neue Adressbuch.
 */
export function saveContact(input: ContactInput, now: Date = new Date()): Contact[] {
  const handle = normalizeContactHandle(input.handle);
  if (handle === '') return getSnapshot();
  const current = getSnapshot();
  const existing = current.find((contact) => contact.handle === handle);
  const next: Contact = {
    handle,
    alias: text(input.alias ?? existing?.alias ?? '', CONTACT_NAME_MAX),
    note: text(input.note ?? existing?.note ?? '', CONTACT_NOTE_MAX),
    favorite: input.favorite ?? existing?.favorite ?? false,
    updatedAt: now.toISOString(),
  };
  return writeContacts([...current.filter((contact) => contact.handle !== handle), next]);
}

/** Entfernt einen Kontakt; unbekannte Handles sind ein No-op. */
export function deleteContact(handle: string): Contact[] {
  const normalized = normalizeContactHandle(handle);
  if (normalized === '') return getSnapshot();
  return writeContacts(getSnapshot().filter((contact) => contact.handle !== normalized));
}

/** Favorit umschalten (legt keinen leeren Kontakt an, wenn keiner existiert). */
export function toggleContactFavorite(handle: string, now: Date = new Date()): Contact[] {
  const normalized = normalizeContactHandle(handle);
  const existing = getSnapshot().find((contact) => contact.handle === normalized);
  if (existing === undefined) return getSnapshot();
  return saveContact({ handle: normalized, favorite: !existing.favorite }, now);
}

/** Kontakt zu einem Handle (oder `undefined`). */
export function contactFor(
  handle: string | null | undefined,
  contacts: readonly Contact[] = getSnapshot(),
): Contact | undefined {
  if (handle === null || handle === undefined) return undefined;
  const normalized = normalizeContactHandle(handle);
  if (normalized === '') return undefined;
  return contacts.find((contact) => contact.handle === normalized);
}

/**
 * Bevorzugter Anzeigename: Spitzname → Original-Anzeigename → `@handle`.
 * `fallback` ist der vom Server gelieferte Anzeigename.
 */
export function displayNameFor(
  handle: string,
  fallbackDisplayName: string | null | undefined,
  contacts: readonly Contact[] = [],
): string {
  const contact = contactFor(handle, contacts);
  if (contact !== undefined && contact.alias !== '') return contact.alias;
  const trimmed = fallbackDisplayName?.trim() ?? '';
  if (trimmed !== '') return trimmed;
  return handle === '' ? '' : `@${normalizeContactHandle(handle)}`;
}

/** Nur für Tests/Logout: In-Memory-Stand verwerfen. */
export function resetContactsCache(): void {
  snapshot = null;
  notify();
}
