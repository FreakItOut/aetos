// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EDIT_HISTORY_KEY_PREFIX,
  MAX_VERSIONS,
  clearAllEditHistory,
  clearEditHistory,
  hasLocalHistory,
  readEditHistory,
  recordRevision,
  resetEditHistoryCache,
  revisionsFor,
} from '../src/lib/editHistory';

const conversationId = 'c1';
const messageId = 'm1';

beforeEach(() => {
  localStorage.clear();
  resetEditHistoryCache();
});

afterEach(() => {
  localStorage.clear();
  resetEditHistoryCache();
});

describe('Bearbeitungshistorie', () => {
  it('merkt sich alte und neue Fassung beim Bearbeiten', () => {
    recordRevision({
      conversationId,
      messageId,
      previousBody: 'Hallo',
      newBody: 'Hallo Welt',
    });

    const revisions = revisionsFor(conversationId, messageId);
    expect(revisions.map((revision) => revision.body)).toEqual(['Hallo', 'Hallo Welt']);
    expect(hasLocalHistory(conversationId, messageId)).toBe(true);
  });

  it('kettet mehrere Bearbeitungen in Reihenfolge', () => {
    recordRevision({ conversationId, messageId, previousBody: 'v1', newBody: 'v2' });
    recordRevision({ conversationId, messageId, previousBody: 'v2', newBody: 'v3' });

    expect(revisionsFor(conversationId, messageId).map((revision) => revision.body)).toEqual([
      'v1',
      'v2',
      'v3',
    ]);
  });

  it('ist idempotent (Doppelzustellung desselben Edits)', () => {
    recordRevision({ conversationId, messageId, previousBody: 'v1', newBody: 'v2' });
    recordRevision({ conversationId, messageId, previousBody: 'v2', newBody: 'v2' });
    recordRevision({ conversationId, messageId, previousBody: 'v2', newBody: 'v2' });

    expect(revisionsFor(conversationId, messageId).map((revision) => revision.body)).toEqual([
      'v1',
      'v2',
    ]);
  });

  it('überlebt einen Reload (Persistenz)', () => {
    recordRevision({ conversationId, messageId, previousBody: 'alt', newBody: 'neu' });
    resetEditHistoryCache();

    const persisted = readEditHistory(conversationId);
    expect(persisted[messageId]?.versions.map((revision) => revision.body)).toEqual([
      'alt',
      'neu',
    ]);
  });

  it('begrenzt die Fassungen pro Nachricht', () => {
    for (let index = 0; index < MAX_VERSIONS * 2; index += 1) {
      recordRevision({
        conversationId,
        messageId,
        previousBody: `v${index}`,
        newBody: `v${index + 1}`,
      });
    }
    const revisions = revisionsFor(conversationId, messageId);
    expect(revisions).toHaveLength(MAX_VERSIONS);
    // Die neueste Fassung bleibt immer erhalten.
    expect(revisions[revisions.length - 1]?.body).toBe(`v${MAX_VERSIONS * 2}`);
  });

  it('hält Chats getrennt', () => {
    recordRevision({ conversationId: 'c1', messageId, previousBody: 'a', newBody: 'b' });
    recordRevision({ conversationId: 'c2', messageId, previousBody: 'x', newBody: 'y' });

    expect(revisionsFor('c1', messageId).map((entry) => entry.body)).toEqual(['a', 'b']);
    expect(revisionsFor('c2', messageId).map((entry) => entry.body)).toEqual(['x', 'y']);
  });

  it('löscht Historie pro Chat und global', () => {
    recordRevision({ conversationId, messageId, previousBody: 'a', newBody: 'b' });
    recordRevision({ conversationId: 'c2', messageId, previousBody: 'x', newBody: 'y' });

    expect(clearEditHistory(conversationId)).toBe(1);
    expect(revisionsFor(conversationId, messageId)).toEqual([]);
    expect(revisionsFor('c2', messageId)).toHaveLength(2);

    expect(clearAllEditHistory()).toBe(1);
    expect(revisionsFor('c2', messageId)).toEqual([]);
    expect(localStorage.getItem(`${EDIT_HISTORY_KEY_PREFIX}c2`)).toBeNull();
  });

  it('ignoriert defektes JSON', () => {
    localStorage.setItem(`${EDIT_HISTORY_KEY_PREFIX}${conversationId}`, '{kaputt');
    expect(readEditHistory(conversationId)).toEqual({});
  });
});
