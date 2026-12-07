import { describe, expect, it } from 'vitest';
import {
  INVITE_ALPHABET,
  canChangeRole,
  canRemoveMember,
  generateInviteCode,
  isValidInviteCodeFormat,
  normalizeInviteCode,
  wouldLeaveGroupWithoutAdmin,
} from '../../src/lib/group-roles';

describe('canRemoveMember', () => {
  it('lässt jedes Mitglied die Gruppe selbst verlassen', () => {
    expect(
      canRemoveMember({ actorUserId: 'me', actorRole: 'member', targetUserId: 'me' }),
    ).toBe(true);
    expect(
      canRemoveMember({ actorUserId: 'me', actorRole: 'member', targetUserId: 'other' }),
    ).toBe(false);
  });

  it('lässt Admins (und Alt-Owner) andere entfernen', () => {
    expect(
      canRemoveMember({ actorUserId: 'a', actorRole: 'admin', targetUserId: 'b' }),
    ).toBe(true);
    expect(
      canRemoveMember({ actorUserId: 'a', actorRole: 'owner', targetUserId: 'b' }),
    ).toBe(true);
  });
});

describe('canChangeRole', () => {
  it('erlaubt nur Admins und nur admin/member als Ziel', () => {
    expect(canChangeRole({ actorRole: 'admin', nextRole: 'member' })).toBe(true);
    expect(canChangeRole({ actorRole: 'owner', nextRole: 'admin' })).toBe(true);
    expect(canChangeRole({ actorRole: 'member', nextRole: 'admin' })).toBe(false);
    // @ts-expect-error – owner ist kein zulässiger Zielwert
    expect(canChangeRole({ actorRole: 'admin', nextRole: 'owner' })).toBe(false);
  });
});

describe('wouldLeaveGroupWithoutAdmin (letzter Admin)', () => {
  it('verbietet das Herabstufen des letzten Admins', () => {
    expect(
      wouldLeaveGroupWithoutAdmin({
        targetRole: 'admin',
        nextRole: 'member',
        otherAdminCount: 0,
      }),
    ).toBe(true);
  });

  it('erlaubt das Herabstufen, wenn ein weiterer Admin existiert', () => {
    expect(
      wouldLeaveGroupWithoutAdmin({
        targetRole: 'admin',
        nextRole: 'member',
        otherAdminCount: 1,
      }),
    ).toBe(false);
  });

  it('verbietet das Entfernen des letzten Admins', () => {
    expect(
      wouldLeaveGroupWithoutAdmin({
        targetRole: 'admin',
        nextRole: 'removed',
        otherAdminCount: 0,
      }),
    ).toBe(true);
    expect(
      wouldLeaveGroupWithoutAdmin({
        targetRole: 'owner',
        nextRole: 'removed',
        otherAdminCount: 0,
      }),
    ).toBe(true);
  });

  it('lässt normale Mitglieder unbeschränkt entfernen/herabstufen', () => {
    expect(
      wouldLeaveGroupWithoutAdmin({
        targetRole: 'member',
        nextRole: 'removed',
        otherAdminCount: 0,
      }),
    ).toBe(false);
  });

  it('Befördern ist nie durch die letzter-Admin-Regel blockiert', () => {
    expect(
      wouldLeaveGroupWithoutAdmin({
        targetRole: 'admin',
        nextRole: 'admin',
        otherAdminCount: 0,
      }),
    ).toBe(false);
  });
});

describe('Einladungscodes', () => {
  it('erzeugt Codes nur aus dem Crockford-Alphabet', () => {
    for (let index = 0; index < 50; index += 1) {
      const code = generateInviteCode();
      expect(code).toHaveLength(10);
      for (const char of code) expect(INVITE_ALPHABET).toContain(char);
    }
  });

  it('respektiert eine explizite Länge und bleibt im Alphabet', () => {
    const code = generateInviteCode(32);
    expect(code).toHaveLength(32);
    for (const char of code) expect(INVITE_ALPHABET).toContain(char);
  });

  it('erzeugt praktisch eindeutige Codes', () => {
    const codes = new Set(Array.from({ length: 200 }, () => generateInviteCode()));
    expect(codes.size).toBe(200);
  });

  it('normalisiert Eingaben (Trim, Großbuchstaben, Trenner)', () => {
    expect(normalizeInviteCode('  ab-cd 23 ')).toBe('ABCD23');
  });

  it('prüft das Format nach Normalisierung', () => {
    expect(isValidInviteCodeFormat('abcd-2345')).toBe(true);
    expect(isValidInviteCodeFormat('ab')).toBe(false);
    expect(isValidInviteCodeFormat('mit leerzeichen')).toBe(false);
    expect(isValidInviteCodeFormat('0O1I')).toBe(false);
    // Länge max. 32
    expect(isValidInviteCodeFormat('A'.repeat(33))).toBe(false);
  });
});
