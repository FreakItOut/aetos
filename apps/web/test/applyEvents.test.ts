import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@nexus/protocol';
import type { DecryptedEvent } from '@nexus/sdk';
import { applyDecryptedEvent, type ChatMessageView } from '../src/chat/messageModel';

const baseMsg: ChatMessage = {
  id: '11111111-1111-4111-8111-111111111111',
  seq: 1,
  conversationId: '11111111-1111-4111-8111-111111111111',
  senderUserId: '22222222-2222-4222-8222-222222222222',
  senderDeviceId: '33333333-3333-4333-8333-333333333333',
  kind: 'text',
  replyToMessageId: null,
  threadRootId: null,
  createdAt: '2026-11-26T10:00:00.000Z',
  editedAt: null,
  attachmentIds: [],
  envelope: null,
};

const textView: ChatMessageView = {
  id: baseMsg.id,
  seq: 1,
  clientId: 'c1',
  senderUserId: baseMsg.senderUserId,
  senderDeviceId: baseMsg.senderDeviceId,
  kind: 'text',
  createdAt: baseMsg.createdAt,
  editedAt: null,
  body: 'original',
};

describe('applyDecryptedEvent', () => {
  it('text einfügen', () => {
    const event: DecryptedEvent = { type: 'text', message: baseMsg, body: 'hallo', replyToMessageId: null, clientId: 'c1' };
    const list = applyDecryptedEvent([], event);
    expect(list).toHaveLength(1);
    expect(list[0]?.body).toBe('hallo');
  });

  it('undecryptable → Karte, kein Absturz', () => {
    const event: DecryptedEvent = { type: 'undecryptable', message: baseMsg, reason: 'Sender-Key unbekannt' };
    const list = applyDecryptedEvent([], event);
    expect(list[0]?.undecryptable?.reason).toBe('Sender-Key unbekannt');
  });

  it('key_distribution → noop', () => {
    const event: DecryptedEvent = { type: 'key_distribution', message: { ...baseMsg, kind: 'control' }, groupId: 'g', epoch: 0 };
    expect(applyDecryptedEvent([textView], event)).toEqual([textView]);
  });

  it('edit ändert body + editedAt', () => {
    const event: DecryptedEvent = {
      type: 'edit',
      message: { ...baseMsg, id: '99999999-9999-4999-8999-999999999999', seq: 2, kind: 'control', createdAt: '2026-11-26T11:00:00.000Z' },
      targetMessageId: baseMsg.id,
      body: 'geändert',
    };
    const list = applyDecryptedEvent([textView], event);
    expect(list[0]?.body).toBe('geändert');
    expect(list[0]?.editedAt).toBe('2026-11-26T11:00:00.000Z');
  });

  it('delete markiert gelöscht', () => {
    const event: DecryptedEvent = {
      type: 'delete',
      message: { ...baseMsg, id: '99999999-9999-4999-8999-999999999999', seq: 2, kind: 'control' },
      targetMessageId: baseMsg.id,
    };
    const list = applyDecryptedEvent([textView], event);
    expect(list[0]?.deleted).toBe(true);
    expect(list[0]?.body).toBeUndefined();
  });

  it('undecryptable überschreibt eine bereits entschlüsselte Nachricht (gleiche id) NICHT', () => {
    const good: ChatMessageView = { ...textView, body: 'gute Nachricht' };
    const event: DecryptedEvent = { type: 'undecryptable', message: baseMsg, reason: 'Doppelzustellung' };
    const list = applyDecryptedEvent([good], event);
    expect(list).toHaveLength(1);
    expect(list[0]?.body).toBe('gute Nachricht');
    expect(list[0]?.undecryptable).toBeUndefined();
  });

  it('fremdes edit (anderer Sender) wird ignoriert', () => {
    const foreignEdit: DecryptedEvent = {
      type: 'edit',
      message: {
        ...baseMsg,
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        seq: 2,
        kind: 'control',
        senderUserId: '99999999-9999-4999-8999-999999999999',
        senderDeviceId: '88888888-8888-4888-8888-888888888888',
      },
      targetMessageId: baseMsg.id,
      body: 'gehackt',
    };
    const list = applyDecryptedEvent([textView], foreignEdit);
    expect(list[0]?.body).toBe('original');
  });

  it('fremdes delete (anderes Gerät) wird ignoriert', () => {
    const foreignDelete: DecryptedEvent = {
      type: 'delete',
      message: {
        ...baseMsg,
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        seq: 2,
        kind: 'control',
        senderDeviceId: '88888888-8888-4888-8888-888888888888',
      },
      targetMessageId: baseMsg.id,
    };
    const list = applyDecryptedEvent([textView], foreignDelete);
    expect(list[0]?.deleted).toBeUndefined();
  });

  it('file-Event mit Attachments', () => {
    const event: DecryptedEvent = {
      type: 'file',
      message: { ...baseMsg, kind: 'file' },
      caption: null,
      attachments: [{ attachmentId: 'a', fileKey: 'k', name: 'f.txt', mime: 'text/plain', size: 3, chunkCount: 1 }],
      clientId: 'cf',
    };
    const list = applyDecryptedEvent([], event);
    expect(list[0]?.kind).toBe('file');
    expect(list[0]?.attachments?.[0]?.name).toBe('f.txt');
  });
});
