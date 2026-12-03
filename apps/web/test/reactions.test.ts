import { describe, expect, it } from 'vitest';
import { aggregateReactions, hasOwnReaction, type ChatMessageView } from '../src/chat/messageModel';

let seq = 0;
function reaction(params: {
  senderUserId: string;
  emoji: string;
  action: 'add' | 'remove';
  targetMessageId?: string;
}): ChatMessageView {
  seq += 1;
  return {
    id: `r${seq}`,
    seq,
    clientId: null,
    senderUserId: params.senderUserId,
    senderDeviceId: 'd',
    kind: 'reaction',
    createdAt: '2026-11-26T10:00:00.000Z',
    editedAt: null,
    reactionTargetId: params.targetMessageId ?? 'msg-1',
    reactionEmoji: params.emoji,
    reactionAction: params.action,
  };
}

describe('Reaktions-Aggregation (add/remove)', () => {
  it('zählt pro Emoji; letzter add/remove pro Nutzer gewinnt', () => {
    const list: ChatMessageView[] = [
      reaction({ senderUserId: 'alice', emoji: '👍', action: 'add' }),
      reaction({ senderUserId: 'bob', emoji: '👍', action: 'add' }),
      reaction({ senderUserId: 'alice', emoji: '👍', action: 'remove' }), // alice nimmt zurück
      reaction({ senderUserId: 'carol', emoji: '❤️', action: 'add' }),
    ];
    const result = aggregateReactions(list, 'msg-1', 'me');
    const thumb = result.find((r) => r.emoji === '👍');
    const heart = result.find((r) => r.emoji === '❤️');
    expect(thumb?.count).toBe(1); // nur bob
    expect(thumb?.users).toEqual(['bob']);
    expect(heart?.count).toBe(1);
  });

  it('remove ohne vorheriges add → keine Reaktion', () => {
    const list = [reaction({ senderUserId: 'a', emoji: '🎉', action: 'remove' })];
    expect(aggregateReactions(list, 'msg-1', null)).toEqual([]);
  });

  it('Toggle add→remove entfernt eigene Reaktion (mine)', () => {
    const me = 'me';
    const list = [reaction({ senderUserId: me, emoji: '😂', action: 'add' })];
    expect(hasOwnReaction(list, 'msg-1', '😂', me)).toBe(true);
    const toggled = [...list, reaction({ senderUserId: me, emoji: '😂', action: 'remove' })];
    expect(hasOwnReaction(toggled, 'msg-1', '😂', me)).toBe(false);
  });

  it('Reaktionen auf andere Ziele werden ignoriert', () => {
    const list = [reaction({ senderUserId: 'a', emoji: '👍', action: 'add', targetMessageId: 'other' })];
    expect(aggregateReactions(list, 'msg-1', null)).toEqual([]);
  });

  it('bekannte Emojis (👍 ❤️ 😂 🎉) zuerst', () => {
    const list = [
      reaction({ senderUserId: 'a', emoji: '🚀', action: 'add' }),
      reaction({ senderUserId: 'b', emoji: '🎉', action: 'add' }),
      reaction({ senderUserId: 'c', emoji: '👍', action: 'add' }),
    ];
    const order = aggregateReactions(list, 'msg-1', null).map((r) => r.emoji);
    expect(order[0]).toBe('👍');
    expect(order[1]).toBe('🎉');
    expect(order[order.length - 1]).toBe('🚀');
  });
});
