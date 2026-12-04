import { describe, expect, it } from 'vitest';
import type { ConversationSummary } from '@nexus/protocol';
import { sortConversations, conversationTitle, conversationLastActivity } from '../src/chat/conversationSort';

function conv(overrides: Partial<ConversationSummary> & { id: string }): ConversationSummary {
  return {
    kind: 'dm',
    title: null,
    e2eeMode: 'ratchet',
    keyEpoch: 0,
    createdAt: '2026-11-26T10:00:00.000Z',
    members: [],
    lastMessage: null,
    lastReadSeq: 0,
    unreadCount: 0,
    favorite: false,
    archived: false,
    ...overrides,
  };
}

describe('Konversations-Sortierung', () => {
  it('absteigend nach letzter Aktivität (letzte Nachricht, sonst Erstellung)', () => {
    const a = conv({ id: 'a', createdAt: '2026-11-20T10:00:00.000Z', lastMessage: { seq: 1, senderUserId: null, kind: 'text', createdAt: '2026-11-26T12:00:00.000Z' } });
    const b = conv({ id: 'b', createdAt: '2026-11-25T10:00:00.000Z' });
    const c = conv({ id: 'c', createdAt: '2026-11-21T10:00:00.000Z', lastMessage: { seq: 3, senderUserId: null, kind: 'text', createdAt: '2026-11-24T10:00:00.000Z' } });
    expect(sortConversations([b, c, a]).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });

  it('conversationLastActivity fällt auf createdAt zurück', () => {
    const c = conv({ id: 'a', createdAt: '2026-11-20T10:00:00.000Z' });
    expect(conversationLastActivity(c)).toBe(Date.parse('2026-11-20T10:00:00.000Z'));
  });

  it('stabil per id bei Gleichstand', () => {
    const a = conv({ id: 'a', createdAt: '2026-11-26T10:00:00.000Z' });
    const b = conv({ id: 'b', createdAt: '2026-11-26T10:00:00.000Z' });
    expect(sortConversations([b, a]).map((x) => x.id)).toEqual(['a', 'b']);
  });
});

describe('conversationTitle', () => {
  it('Titel hat Vorrang', () => {
    expect(conversationTitle(conv({ id: 'a', title: 'Team', kind: 'group' }), 'me')).toBe('Team');
  });

  it('DM ohne Titel → Name des anderen Mitglieds', () => {
    const c = conv({
      id: 'a',
      members: [
        { userId: 'me', handle: 'me', displayName: 'Ich', role: 'member', joinedAt: '2026-11-26T10:00:00.000Z' },
        { userId: 'other', handle: 'o', displayName: 'Andere', role: 'member', joinedAt: '2026-11-26T10:00:00.000Z' },
      ],
    });
    expect(conversationTitle(c, 'me')).toBe('Andere');
  });
});
