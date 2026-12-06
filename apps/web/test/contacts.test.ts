// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CONTACTS_STORAGE_KEY,
  contactFor,
  deleteContact,
  displayNameFor,
  normalizeContactHandle,
  readContacts,
  resetContactsCache,
  saveContact,
  toggleContactFavorite,
} from '../src/lib/contacts';

beforeEach(() => {
  localStorage.clear();
  resetContactsCache();
});

afterEach(() => {
  localStorage.clear();
  resetContactsCache();
});

describe('Kontakte: Speicher', () => {
  it('legt Kontakte an, aktualisiert per Handle und normalisiert', () => {
    saveContact({ handle: '  @Alice ', alias: 'Alex', note: 'Arbeit' });
    saveContact({ handle: 'bob', alias: 'Bob' });

    const stored = readContacts();
    expect(stored.map((contact) => contact.handle).sort()).toEqual(['alice', 'bob']);
    expect(contactFor('@ALICE')?.alias).toBe('Alex');
  });

  it('aktualisiert nur die übergebenen Felder (Upsert)', () => {
    saveContact({ handle: 'alice', alias: 'Alex', note: 'Arbeit' });
    saveContact({ handle: 'Alice', alias: 'Alexandra' });

    const contact = contactFor('alice');
    expect(contact?.alias).toBe('Alexandra');
    // Notiz bleibt erhalten, weil nicht mitgegeben.
    expect(contact?.note).toBe('Arbeit');
  });

  it('löscht Kontakte idempotent', () => {
    saveContact({ handle: 'alice', alias: 'Alex' });
    deleteContact('alice');
    expect(readContacts()).toEqual([]);
    expect(() => deleteContact('alice')).not.toThrow();
  });

  it('ignoriert leere Kontakte beim Speichern', () => {
    saveContact({ handle: 'alice', alias: '   ', note: '' });
    expect(readContacts()).toEqual([]);
  });

  it('schaltet Favoriten um, ohne leere Kontakte zu erzeugen', () => {
    saveContact({ handle: 'alice', alias: 'Alex' });
    toggleContactFavorite('alice');
    expect(contactFor('alice')?.favorite).toBe(true);
    toggleContactFavorite('alice');
    expect(contactFor('alice')?.favorite).toBe(false);

    // Unbekannter Handle bleibt ein No-op.
    toggleContactFavorite('niemand');
    expect(contactFor('niemand')).toBeUndefined();
  });

  it('überlebt defektes JSON und fremde Versionen ohne Crash', () => {
    localStorage.setItem(CONTACTS_STORAGE_KEY, '{kaputt');
    expect(readContacts()).toEqual([]);
    localStorage.setItem(CONTACTS_STORAGE_KEY, JSON.stringify({ version: 99, contacts: [] }));
    expect(readContacts()).toEqual([]);
  });

  it('filtert ungültige Einträge aus dem Speicher', () => {
    localStorage.setItem(
      CONTACTS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        contacts: [
          { handle: '', alias: 'leer' },
          { handle: 'alice', alias: 'Alex', favorite: 'ja' },
          { handle: 'bob', note: 'Notiz', favorite: true },
        ],
      }),
    );
    const contacts = readContacts();
    expect(contacts.map((contact) => contact.handle)).toEqual(['alice', 'bob']);
    expect(contactFor('alice')?.favorite).toBe(false);
    expect(contactFor('bob')?.favorite).toBe(true);
  });
});

describe('Kontakte: Anzeigename', () => {
  it('bevorzugt Spitzname, dann Server-Anzeigename, dann @handle', () => {
    const contacts = [
      {
        handle: 'alice',
        alias: 'Alex',
        note: '',
        favorite: false,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    expect(displayNameFor('alice', 'Alice Liddell', contacts)).toBe('Alex');
    expect(displayNameFor('bob', 'Bob Builder', contacts)).toBe('Bob Builder');
    expect(displayNameFor('carol', '', contacts)).toBe('@carol');
    expect(displayNameFor('carol', null, contacts)).toBe('@carol');
  });

  it('normalisiert Handles einheitlich', () => {
    expect(normalizeContactHandle('  @@Alice ')).toBe('alice');
    expect(normalizeContactHandle('')).toBe('');
  });
});
