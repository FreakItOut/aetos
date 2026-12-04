import { describe, expect, it } from 'vitest';
import {
  parseSearchQuery,
  messageMatchesFilters,
  searchFilterText,
} from '../src/chat/searchFilters';
import { highlightSegments, messageMatchesQuery } from '../src/chat/messageSearch';
import type { ChatMessageView } from '../src/chat/messageModel';

const members = [{ userId: 'u1', handle: 'alice', displayName: 'Alice' }];

function message(overrides: Partial<ChatMessageView> = {}): ChatMessageView {
  return {
    id: 'm1',
    seq: 1,
    clientId: null,
    senderUserId: 'u1',
    senderDeviceId: 'd1',
    kind: 'text',
    createdAt: '2026-06-15T10:00:00.000Z',
    editedAt: null,
    body: 'Hallo Welt',
    ...overrides,
  };
}

describe('Suchfilter', () => {
  it('parst Filter und behandelt unbekannte Tokens als Text', () => {
    const parsed = parseSearchQuery(
      'hallo von:@alice vor:2026-12-31 nach:2026-01-01 hat:datei foo:bar',
    );
    expect(parsed).toEqual({
      text: 'hallo foo:bar',
      fromHandle: 'alice',
      beforeDate: '2026-12-31',
      afterDate: '2026-01-01',
      hasFile: true,
      hasFilters: true,
    });
    expect(searchFilterText('von:alice')).toBe('');
  });

  it('wendet Absender, Zeitraum und Anhangfilter an', () => {
    const filters = parseSearchQuery('von:alice nach:2026-01-01 vor:2026-12-31');
    expect(messageMatchesFilters(message(), filters, members)).toBe(true);
    expect(
      messageMatchesFilters(message(), parseSearchQuery('vor:2026-06-01'), members),
    ).toBe(false);
    expect(
      messageMatchesFilters(message(), parseSearchQuery('nach:2026-06-15'), members),
    ).toBe(false);
    expect(
      messageMatchesFilters(message({ kind: 'text' }), parseSearchQuery('hat:datei'), members),
    ).toBe(false);
    expect(
      messageMatchesFilters(message({ kind: 'file' }), parseSearchQuery('hat:datei'), members),
    ).toBe(true);
  });

  it('matcht Text und Filter gemeinsam und hebt nur den Freitext hervor', () => {
    expect(messageMatchesQuery(message(), 'welt von:alice', members)).toBe(true);
    expect(messageMatchesQuery(message(), 'welt von:bob', members)).toBe(false);
    expect(highlightSegments('Hallo Welt', 'welt von:alice')).toEqual([
      { text: 'Hallo ', match: false },
      { text: 'Welt', match: true },
    ]);
  });
});
