import { describe, expect, it } from 'vitest';
import {
  CONVERSATION_INVITE_MAX_OPEN,
  CONVERSATION_INVITE_TTL_DAYS,
  acceptConversationInviteResponseSchema,
  conversationInviteCodeSchema,
  conversationInviteSchema,
  conversationInvitePreviewSchema,
  createConversationInviteResponseSchema,
  isConversationAdminRole,
  setMemberRoleRequestSchema,
} from '../src/index';

const conversationId = '8f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e';
const now = '2026-12-06T10:00:00.000Z';

describe('Gruppenrollen', () => {
  it('akzeptiert nur admin/member als setzbare Rolle', () => {
    expect(setMemberRoleRequestSchema.safeParse({ role: 'admin' }).success).toBe(true);
    expect(setMemberRoleRequestSchema.safeParse({ role: 'member' }).success).toBe(true);
    // `owner` ist ein Alt-Wert und darf nicht neu gesetzt werden.
    expect(setMemberRoleRequestSchema.safeParse({ role: 'owner' }).success).toBe(false);
    expect(setMemberRoleRequestSchema.safeParse({ role: 'superuser' }).success).toBe(false);
  });

  it('behandelt owner als Admin (Bestandsdaten)', () => {
    expect(isConversationAdminRole('admin')).toBe(true);
    expect(isConversationAdminRole('owner')).toBe(true);
    expect(isConversationAdminRole('member')).toBe(false);
    expect(isConversationAdminRole(null)).toBe(false);
    expect(isConversationAdminRole(undefined)).toBe(false);
  });
});

describe('Einladungslinks', () => {
  it('prüft Code-Zeichen und Länge', () => {
    expect(conversationInviteCodeSchema.safeParse('abcd2345').success).toBe(true);
    expect(conversationInviteCodeSchema.safeParse('ABCD-2345_x').success).toBe(true);
    expect(conversationInviteCodeSchema.safeParse('ab').success).toBe(false);
    expect(conversationInviteCodeSchema.safeParse('mit leerzeichen').success).toBe(false);
    expect(conversationInviteCodeSchema.safeParse('../../etc').success).toBe(false);
  });

  it('validiert die Erstellungs-Antwort und setzt usedCount-Default', () => {
    const parsed = createConversationInviteResponseSchema.parse({
      invite: { code: 'abcd2345', expiresAt: now, createdAt: now },
    });
    expect(parsed.invite.usedCount).toBe(0);
    expect(parsed.invite.code).toBe('abcd2345');
    // Listen-Antworten tragen keinen Klartext-Code (explizit null).
    expect(
      conversationInviteSchema.parse({ code: null, expiresAt: now, createdAt: now }).code,
    ).toBeNull();
    // Die Erstellungs-Antwort verlangt einen Code.
    expect(
      createConversationInviteResponseSchema.safeParse({
        invite: { code: null, expiresAt: now, createdAt: now },
      }).success,
    ).toBe(false);
  });

  it('liefert die Vorschau-Form', () => {
    expect(
      conversationInvitePreviewSchema.safeParse({
        conversationId,
        kind: 'group',
        title: 'Team',
        memberCount: 4,
        expiresAt: now,
        alreadyMember: false,
      }).success,
    ).toBe(true);
    expect(
      conversationInvitePreviewSchema.safeParse({ conversationId, kind: 'group' }).success,
    ).toBe(false);
  });

  it('validiert die Beitritts-Antwort', () => {
    const conversation = {
      id: conversationId,
      kind: 'group',
      title: 'Team',
      e2eeMode: 'sender_key',
      keyEpoch: 1,
      createdAt: now,
      members: [],
      lastMessage: null,
      lastReadSeq: 0,
      unreadCount: 0,
      favorite: false,
      archived: false,
    };
    expect(
      acceptConversationInviteResponseSchema.safeParse({ conversation, joined: true }).success,
    ).toBe(true);
    expect(acceptConversationInviteResponseSchema.safeParse({ conversation }).success).toBe(false);
  });

  it('dokumentiert TTL und Obergrenze', () => {
    expect(CONVERSATION_INVITE_TTL_DAYS).toBe(7);
    expect(CONVERSATION_INVITE_MAX_OPEN).toBe(5);
  });
});
