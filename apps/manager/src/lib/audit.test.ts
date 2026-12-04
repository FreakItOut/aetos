import { describe, expect, it } from 'vitest';
import {
  EMPTY_AUDIT_FILTERS,
  auditActor,
  auditCategoryLabel,
  auditCategoryOf,
  auditCsv,
  auditEntryToCopyText,
  auditExportName,
  auditJson,
  buildAuditQuery,
  formatAuditMeta,
  shortId,
  type AuditEntry,
} from './audit';

const ENTRY: AuditEntry = {
  id: 'e1',
  action: 'admin.user.update',
  actorUserId: '11111111-2222-3333-4444-555555555555',
  actorHandle: 'alice',
  target: 'bob, "der Zweite"',
  ip: '203.0.113.7',
  meta: { changed: ['isAdmin'], note: 'Zeile\nmit Umbruch' },
  createdAt: '2026-12-01T10:00:00.000Z',
};

describe('buildAuditQuery', () => {
  it('sendet standardmäßig nur das Limit', () => {
    expect(buildAuditQuery(EMPTY_AUDIT_FILTERS)).toEqual({ limit: 50 });
  });

  it('übernimmt alle gesetzten Filter und trimmt sie', () => {
    const query = buildAuditQuery(
      {
        action: ' admin.* ',
        actor: ' alice ',
        target: ' bob ',
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-02T00:00:00.000Z',
        limit: 100,
      },
      ' 42 ',
    );

    expect(query).toEqual({
      limit: 100,
      before: '42',
      action: 'admin.*',
      actorUserId: 'alice',
      target: 'bob',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-02T00:00:00.000Z',
    });
  });

  it('lässt leere Filter weg und klemmt das Limit', () => {
    const query = buildAuditQuery(
      { action: '  ', actor: '', target: '   ', from: '', to: '', limit: 9_999 },
      '   ',
    );

    expect(query).toEqual({ limit: 200 });
    expect(buildAuditQuery({ ...EMPTY_AUDIT_FILTERS, limit: 0 }).limit).toBe(1);
  });
});

describe('auditCategoryOf', () => {
  it.each([
    ['admin.user.update', 'admin'],
    ['admin.settings.update', 'admin'],
    ['session.revoked', 'session'],
    ['call.invited', 'call'],
    ['rtc.token_issued', 'call'],
    ['device.revoked', 'device'],
    ['keys.uploaded', 'device'],
    ['user.login_failed', 'auth'],
    ['totp.enabled', 'auth'],
    ['passkey.login', 'auth'],
    ['conversation.created', 'other'],
  ] as const)('ordnet %s der Kategorie %s zu', (action, category) => {
    expect(auditCategoryOf(action)).toBe(category);
  });

  it('liefert deutsche Badge-Texte', () => {
    expect(auditCategoryLabel('admin')).toBe('Admin');
    expect(auditCategoryLabel('device')).toBe('Gerät');
    expect(auditCategoryLabel('other')).toBe('Sonstig');
  });
});

describe('Akteur', () => {
  it('bevorzugt den Handle, sonst Unbekannt, sonst System', () => {
    expect(auditActor(ENTRY)).toEqual({
      label: 'alice',
      detail: '11111111-2222-3333-4444-555555555555',
    });
    expect(auditActor({ ...ENTRY, actorHandle: null }).label).toBe('Unbekannt');
    expect(auditActor({ ...ENTRY, actorHandle: null, actorUserId: null }).label).toBe('System');
    expect(shortId('11111111-2222-3333-4444-555555555555')).toBe('11111111…');
  });
});

describe('Meta und Export', () => {
  it('zeigt Meta gekürzt und leer als Strich', () => {
    expect(formatAuditMeta(null)).toBe('—');
    expect(formatAuditMeta({})).toBe('—');
    expect(formatAuditMeta({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(formatAuditMeta({ text: 'x'.repeat(50) }, 20).endsWith('…')).toBe(true);
  });

  it('erzeugt JSON und CSV der aktuellen Seite', () => {
    expect(JSON.parse(auditJson([ENTRY]))).toEqual([ENTRY]);

    const csv = auditCsv([ENTRY]);
    const [header, row] = csv.split('\r\n');
    expect(header).toBe('id,createdAt,action,actorUserId,actorHandle,target,ip,meta');
    expect(row).toContain('"bob, ""der Zweite"""');
    expect(row).toContain('alice');
    expect(csv.split('\r\n')).toHaveLength(2);
  });

  it('kopiert eine Zeile als lesbaren Text', () => {
    const text = auditEntryToCopyText(ENTRY);
    expect(text).toContain('Aktion: admin.user.update');
    expect(text).toContain('Akteur: alice (11111111-2222-3333-4444-555555555555)');
    expect(text).toContain('IP: 203.0.113.7');
  });

  it('benennt Exportdateien mit Zeitstempel', () => {
    expect(auditExportName('csv', new Date('2026-12-04T10:15:00.000Z'))).toBe(
      'audit-log-20261204-101500.csv',
    );
  });
});
