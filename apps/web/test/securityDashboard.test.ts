// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { ConversationSummary, Device } from '@nexus/protocol';
import {
  BACKUP_STALE_DAYS,
  DAY_MS,
  backupAge,
  daysSince,
  markKeyBackupCreated,
  noteIdentityFingerprint,
  readLastKeyBackup,
  readLastKeyRotation,
  recordKeyRotation,
  resetSecurityMetaForTests,
  rotationReminderDue,
} from '../src/lib/securityDashboard';

const NOW = new Date('2026-12-06T12:00:00.000Z');

beforeEach(() => {
  localStorage.clear();
  resetSecurityMetaForTests();
});

describe('Sicherheits-Metadaten (localStorage)', () => {
  it('merkt sich die erste Sichtung des Fingerprints und zählt Tage', () => {
    const first = noteIdentityFingerprint('abcdef0123456789', NOW);
    expect(first).toBe(NOW.toISOString());

    const later = new Date(NOW.getTime() + 3 * DAY_MS);
    // Gleicher Fingerprint → unverändert.
    expect(noteIdentityFingerprint('abcdef0123456789', later)).toBe(NOW.toISOString());
    expect(daysSince(first, later)).toBe(3);
  });

  it('startet das Alter bei geändertem Fingerprint neu', () => {
    noteIdentityFingerprint('aaaa1111bbbb2222', NOW);
    const later = new Date(NOW.getTime() + 10 * DAY_MS);
    const next = noteIdentityFingerprint('cccc3333dddd4444', later);
    expect(next).toBe(later.toISOString());
    expect(daysSince(next, later)).toBe(0);
  });

  it('ohne Fingerprint kein Alter', () => {
    expect(noteIdentityFingerprint(null, NOW)).toBeNull();
  });

  it('Backup-Alter: nie / frisch / fällig / überfällig', () => {
    expect(backupAge(null, NOW)).toBe('never');

    markKeyBackupCreated(NOW);
    expect(readLastKeyBackup()).toBe(NOW.toISOString());
    expect(backupAge(NOW.toISOString(), new Date(NOW.getTime() + 5 * DAY_MS))).toBe('fresh');

    const due = new Date(NOW.getTime() + (BACKUP_STALE_DAYS - 1) * DAY_MS);
    expect(backupAge(NOW.toISOString(), due)).toBe('due');

    const stale = new Date(NOW.getTime() + (BACKUP_STALE_DAYS + 1) * DAY_MS);
    expect(backupAge(NOW.toISOString(), stale)).toBe('stale');
  });

  it('Rotation: Erinnerung erst ab 60 Tagen', () => {
    expect(rotationReminderDue(null, NOW)).toBe(false);
    recordKeyRotation(NOW);
    expect(readLastKeyRotation()).toBe(NOW.toISOString());

    const day59 = new Date(NOW.getTime() + 59 * DAY_MS);
    expect(rotationReminderDue(NOW.toISOString(), day59)).toBe(false);
    const day60 = new Date(NOW.getTime() + 60 * DAY_MS);
    expect(rotationReminderDue(NOW.toISOString(), day60)).toBe(true);
  });

  it('korrupte Werte zählen als unbekannt statt zu raten', () => {
    localStorage.setItem('nexus.security.lastKeyRotationAt', 'kein-datum');
    expect(readLastKeyRotation()).toBeNull();
    expect(daysSince(null, NOW)).toBeNull();
  });
});

describe('Dashboard-Zahlen (reine Aggregation)', () => {
  function device(id: string, opts: Partial<Device> = {}): Device {
    return {
      id,
      name: `Gerät ${id}`,
      platform: 'web',
      createdAt: NOW.toISOString(),
      lastSeenAt: null,
      revokedAt: null,
      current: false,
      ...opts,
    };
  }

  it('zählt nur aktive Geräte und markiert dieses Gerät', () => {
    const devices: Device[] = [
      device('1', { current: true, lastSeenAt: '2026-12-06T10:00:00.000Z' }),
      device('2', { lastSeenAt: '2026-12-06T11:00:00.000Z' }),
      device('3', { revokedAt: NOW.toISOString() }),
    ];
    // Aggregation aus useSecurityDashboard: gleiche Regeln hier gespiegelt.
    const active = devices.filter((entry) => entry.revokedAt === null);
    expect(active).toHaveLength(2);
    expect(devices.find((entry) => entry.current)?.id).toBe('1');
  });

  it('1:1-Konversationen sind die Basis der Safety-Zählung', () => {
    const conversations: ConversationSummary[] = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        kind: 'dm',
        title: null,
        e2eeMode: 'ratchet',
        keyEpoch: 3,
        createdAt: NOW.toISOString(),
        members: [],
        lastMessage: null,
        lastReadSeq: 0,
        unreadCount: 0,
        favorite: false,
        archived: false,
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        kind: 'group',
        title: 'Team',
        e2eeMode: 'sender_key',
        keyEpoch: 1,
        createdAt: NOW.toISOString(),
        members: [],
        lastMessage: null,
        lastReadSeq: 0,
        unreadCount: 0,
        favorite: false,
        archived: false,
      },
    ];
    expect(conversations.filter((entry) => entry.kind === 'dm')).toHaveLength(1);
  });
});
