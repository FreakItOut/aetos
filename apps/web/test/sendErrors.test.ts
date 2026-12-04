import { describe, expect, it } from 'vitest';
import type { ConversationSummary } from '@nexus/protocol';
import {
  isEpochRelated400,
  resolveConversationForSend,
  shouldResendFreshAfter400,
} from '../src/chat/sendErrors';

function conv(id: string, keyEpoch: number): ConversationSummary {
  return {
    id,
    kind: 'group',
    title: null,
    e2eeMode: 'sender_key',
    keyEpoch,
    createdAt: '2026-11-26T10:00:00.000Z',
    members: [],
    lastMessage: null,
    lastReadSeq: 0,
    unreadCount: 0,
    favorite: false,
    archived: false,
  };
}

describe('shouldResendFreshAfter400 (Stale-Epoch-Retry)', () => {
  it('400 mit Epochen-Code → frisch verschlüsseln', () => {
    expect(shouldResendFreshAfter400({ status: 400, code: 'EPOCH_MISMATCH', message: '' })).toBe(true);
    expect(isEpochRelated400({ status: 400, code: 'epoch_changed' })).toBe(true);
  });

  it('400 mit Epochen-Text (stale / Epoche) → frisch verschlüsseln', () => {
    expect(shouldResendFreshAfter400({ status: 400, message: 'stale epoch' })).toBe(true);
    expect(shouldResendFreshAfter400({ status: 400, message: 'Neue Epoche erforderlich' })).toBe(true);
  });

  it('400 ohne Epochenbezug → NICHT frisch verschlüsseln (z. B. Validierung/Idempotenz)', () => {
    expect(shouldResendFreshAfter400({ status: 400, code: 'VALIDATION', message: 'invalid body' })).toBe(false);
    expect(shouldResendFreshAfter400(new Error('400'))).toBe(false); // kein status-Feld
  });

  it('andere Status → false', () => {
    expect(shouldResendFreshAfter400({ status: 403, message: 'epoch forbidden' })).toBe(false);
    expect(shouldResendFreshAfter400({ status: 500, message: 'epoch' })).toBe(false);
    expect(shouldResendFreshAfter400(null)).toBe(false);
    expect(shouldResendFreshAfter400(undefined)).toBe(false);
  });
});

describe('resolveConversationForSend (frische Konversation nach Refresh)', () => {
  it('nach erfolgreichem Refresh die frische Konversation mit höherer keyEpoch wählen', () => {
    const stale = conv('c1', 3);
    const fresh = conv('c1', 5);
    expect(resolveConversationForSend(stale, fresh).keyEpoch).toBe(5);
  });

  it('nie eine ältere Epoche über eine neuere legen', () => {
    const current = conv('c1', 5);
    const older = conv('c1', 4);
    expect(resolveConversationForSend(current, older).keyEpoch).toBe(5);
  });

  it('ohne aktuelle → frische', () => {
    expect(resolveConversationForSend(null, conv('c1', 1)).keyEpoch).toBe(1);
  });
});
