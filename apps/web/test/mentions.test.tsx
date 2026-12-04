// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  countUnreadMentions,
  findMentionedUserIds,
  mentionSeqNumbers,
  messageMentionsUser,
} from '../src/chat/mentions';
import { MessageMarkdown } from '../src/chat/MessageMarkdown';
import type { ChatMessageView } from '../src/chat/messageModel';

const members = [
  { userId: 'u1', handle: 'alice', displayName: 'Alice Smith' },
  { userId: 'u2', handle: 'bob', displayName: 'Bob' },
];

function message(
  seq: number,
  senderUserId: string,
  body: string,
): ChatMessageView {
  return {
    id: `m${seq}`,
    seq,
    clientId: null,
    senderUserId,
    senderDeviceId: 'd1',
    kind: 'text',
    createdAt: '2026-12-04T10:00:00.000Z',
    editedAt: null,
    body,
  };
}

afterEach(cleanup);

describe('Erwähnungen', () => {
  it('erkennt @handle und @displayName, aber keine Präfixe', () => {
    expect(findMentionedUserIds('Hallo @alice!', members)).toEqual(['u1']);
    expect(findMentionedUserIds('Hi @Alice Smith', members)).toEqual(['u1']);
    expect(findMentionedUserIds('@alicex', members)).toEqual([]);
    expect(findMentionedUserIds('keine Erwähnung', members)).toEqual([]);
  });

  it('zählt nur fremde, ungelesene Nachrichten', () => {
    const messages = [
      message(1, 'u2', 'Hallo @alice'),
      message(2, 'u1', 'Ich @alice'),
      message(3, 'u2', 'Nur so'),
      message(4, 'u2', 'Noch @alice'),
    ];
    expect(countUnreadMentions(messages, members, 'u1', 2)).toBe(1);
    expect(countUnreadMentions(messages, members, 'u1', 4)).toBe(0);
    expect(mentionSeqNumbers(messages, members, 'u1')).toEqual([1, 4]);
    expect(messageMentionsUser(messages[1]!, members, 'u1')).toBe(false);
  });

  it('hebt Erwähnungen im gerenderten Markdown hervor', () => {
    render(<MessageMarkdown content="Hallo @alice!" mentionNames={['@alice']} />);
    expect(screen.getByTestId('message-mention').textContent).toBe('@alice');
  });
});
