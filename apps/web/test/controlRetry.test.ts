import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@nexus/protocol';
import type { DecryptedEvent } from '@nexus/sdk';
import { retryPendingControls } from '../src/chat/controlRetry';

function control(id: string, seq: number): ChatMessage {
  return {
    id,
    seq,
    conversationId: '11111111-1111-4111-8111-111111111111',
    senderUserId: '22222222-2222-4222-8222-222222222222',
    senderDeviceId: '33333333-3333-4333-8333-333333333333',
    kind: 'control',
    replyToMessageId: null,
    threadRootId: null,
    createdAt: '2026-11-27T10:00:00.000Z',
    editedAt: null,
    attachmentIds: [],
    envelope: null,
  };
}

const undecryptable = (message: ChatMessage): DecryptedEvent => ({
  type: 'undecryptable',
  message,
  reason: 'unknown_sender_key',
});

describe('retryPendingControls', () => {
  it('behält undecryptable call_key und entfernt ihn nach erfolgreichem Retry', async () => {
    const message = control('m1', 1);
    const pending = new Map<string, ChatMessage>([[message.id, message]]);
    const decrypt = vi.fn().mockResolvedValueOnce(undecryptable(message));

    const first = await retryPendingControls({ pending, decrypt });
    expect(first.events).toHaveLength(0);
    expect(pending.has(message.id)).toBe(true);
    expect(first.remainingIds).toEqual([message.id]);

    const keyEvent: DecryptedEvent = {
      type: 'call_key',
      message,
      key: 'call-key',
      epoch: 0,
      ownerUserId: 'owner',
      expiresAt: Date.now() + 60_000,
      rotation: 0,
    };
    decrypt.mockResolvedValueOnce(keyEvent);

    const second = await retryPendingControls({ pending, decrypt });
    expect(second.events).toHaveLength(1);
    expect(second.events[0]?.type).toBe('call_key');
    expect(pending.size).toBe(0);
    expect(second.remainingIds).toEqual([]);
  });

  it('verarbeitet in seq-Reihenfolge und behält weiter fehlschlagende Einträge', async () => {
    const first = control('later', 5);
    const second = control('earlier', 2);
    const pending = new Map<string, ChatMessage>([
      [first.id, first],
      [second.id, second],
    ]);
    const seen: string[] = [];
    const decrypt = vi.fn(async (message: ChatMessage) => {
      seen.push(message.id);
      return message.id === 'later' ? undecryptable(message) : undecryptable(message);
    });

    const result = await retryPendingControls({ pending, decrypt });
    expect(seen).toEqual(['earlier', 'later']);
    expect(result.events).toHaveLength(0);
    expect(result.remainingIds).toEqual(['later', 'earlier']);
    expect(pending.size).toBe(2);
  });

  it('entfernt Einträge, deren decrypt wirft, nicht', async () => {
    const message = control('m1', 1);
    const pending = new Map<string, ChatMessage>([[message.id, message]]);
    const decrypt = vi.fn().mockRejectedValue(new Error('boom'));
    const result = await retryPendingControls({ pending, decrypt });
    expect(result.events).toHaveLength(0);
    expect(pending.has(message.id)).toBe(true);
  });
});
