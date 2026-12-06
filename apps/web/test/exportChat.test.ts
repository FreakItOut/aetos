import { describe, expect, it } from 'vitest';
import type { ChatMessageView } from '../src/chat/messageModel';
import {
  buildExport,
  exportFilename,
  exportableMessages,
  isWithinRange,
} from '../src/lib/exportChat';

function message(
  id: string,
  body: string,
  createdAt: string,
  overrides: Partial<ChatMessageView> = {},
): ChatMessageView {
  return {
    id,
    seq: 1,
    clientId: null,
    senderUserId: 'u1',
    senderDeviceId: 'd1',
    kind: 'text',
    createdAt,
    editedAt: null,
    body,
    ...overrides,
  };
}

const members = [{ userId: 'u1', displayName: 'Alice' }];

describe('Chat-Export: Inhalt', () => {
  it('erzeugt Markdown mit Kopf, Warnung und Nachrichten', () => {
    const result = buildExport({
      format: 'markdown',
      title: 'Team',
      conversationId: 'c1',
      language: 'de',
      messages: [message('m1', 'Hallo Welt', '2026-12-01T10:00:00.000Z')],
      members,
      exportedAt: new Date('2026-12-06T12:00:00.000Z'),
    });

    expect(result.filename).toMatch(/^chat-team-20261206-\d{4}\.md$/);
    expect(result.mimeType).toBe('text/markdown');
    expect(result.messageCount).toBe(1);
    expect(result.content).toContain('# Team');
    expect(result.content).toContain('UNVERSCHLÜSSELT');
    expect(result.content).toContain('Hallo Welt');
    expect(result.content).toContain('Alice');
  });

  it('erzeugt TXT ohne Markdown-Syntax', () => {
    const result = buildExport({
      format: 'txt',
      title: 'Team',
      conversationId: 'c1',
      language: 'en',
      messages: [message('m1', 'Hello', '2026-12-01T10:00:00.000Z')],
      members,
      exportedAt: new Date('2026-12-06T12:00:00.000Z'),
    });
    expect(result.filename.endsWith('.txt')).toBe(true);
    expect(result.content).toContain('Alice:');
    expect(result.content).toContain('Hello');
    expect(result.content).not.toContain('# Team');
  });

  it('kennzeichnet bearbeitete Nachrichten und Anhänge', () => {
    const result = buildExport({
      format: 'txt',
      title: 'Team',
      conversationId: 'c1',
      language: 'de',
      messages: [
        message('m1', 'Neu', '2026-12-01T10:00:00.000Z', {
          editedAt: '2026-12-01T10:05:00.000Z',
        }),
        message('m2', '', '2026-12-01T10:01:00.000Z', {
          kind: 'file',
          caption: 'Foto',
          attachments: [
            {
              attachmentId: 'a1',
              fileKey: 'k',
              name: 'a.png',
              mime: 'image/png',
              size: 1,
              chunkCount: 1,
            },
          ],
        }),
      ],
      members,
      exportedAt: new Date('2026-12-06T12:00:00.000Z'),
    });
    expect(result.content).toContain('(bearbeitet)');
    expect(result.content).toContain('Foto');
    expect(result.content).toContain('Anhang');
  });

  it('lässt gelöschte und nicht entschlüsselbare Nachrichten aus', () => {
    const result = buildExport({
      format: 'txt',
      title: 'Team',
      conversationId: 'c1',
      language: 'de',
      messages: [
        message('m1', 'sichtbar', '2026-12-01T10:00:00.000Z'),
        message('m2', 'gelöscht', '2026-12-01T10:01:00.000Z', { deleted: true }),
        {
          ...message('m3', '', '2026-12-01T10:02:00.000Z'),
          undecryptable: { reason: 'kein Schlüssel' },
        },
      ],
      members,
      exportedAt: new Date('2026-12-06T12:00:00.000Z'),
    });
    expect(result.messageCount).toBe(1);
    expect(result.content).toContain('sichtbar');
    expect(result.content).not.toContain('gelöscht');
    // Ehrlicher Hinweis auf ausgelassene Nachrichten.
    expect(result.content).toContain('nicht entschlüsselbare');
  });

  it('sortiert chronologisch, auch bei unsortierter Eingabe', () => {
    const result = buildExport({
      format: 'txt',
      title: 'Team',
      conversationId: 'c1',
      language: 'de',
      messages: [
        message('m2', 'zweitens', '2026-12-01T11:00:00.000Z'),
        message('m1', 'erstens', '2026-12-01T10:00:00.000Z'),
      ],
      members,
      exportedAt: new Date('2026-12-06T12:00:00.000Z'),
    });
    expect(result.content.indexOf('erstens')).toBeLessThan(result.content.indexOf('zweitens'));
  });
});

describe('Chat-Export: Zeitraum', () => {
  it('filtert inklusiv nach Tagen', () => {
    const messages = [
      message('m1', 'vorher', '2026-11-30T10:00:00.000Z'),
      message('m2', 'drin', '2026-12-01T10:00:00.000Z'),
      message('m3', 'danach', '2026-12-03T10:00:00.000Z'),
    ];
    const selected = exportableMessages(messages, {
      from: new Date(2026, 11, 1),
      to: new Date(2026, 11, 1),
    });
    expect(selected.map((entry) => entry.id)).toEqual(['m2']);
  });

  it('behandelt offene Grenzen', () => {
    expect(isWithinRange('2026-12-01T10:00:00.000Z', { from: null, to: null })).toBe(true);
    expect(
      isWithinRange('2026-12-01T10:00:00.000Z', {
        from: null,
        to: new Date(2026, 11, 5),
      }),
    ).toBe(true);
  });

  it('meldet leeren Zeitraum ehrlich', () => {
    const result = buildExport({
      format: 'txt',
      title: 'Team',
      conversationId: 'c1',
      language: 'de',
      messages: [message('m1', 'alt', '2026-01-01T10:00:00.000Z')],
      members,
      range: { from: new Date(2026, 11, 1), to: new Date(2026, 11, 5) },
      exportedAt: new Date('2026-12-06T12:00:00.000Z'),
    });
    expect(result.messageCount).toBe(0);
    expect(result.content).toContain('Keine Nachrichten');
  });
});

describe('Chat-Export: Dateiname', () => {
  it('erzeugt sichere, sprechende Namen', () => {
    expect(
      exportFilename({ title: 'Projekt: Alpha/Beta!', format: 'txt', at: new Date(2026, 0, 2, 3, 4) }),
    ).toBe('chat-projekt-alpha-beta-20260102-0304.txt');
    expect(exportFilename({ title: '   ', format: 'markdown' })).toMatch(/^chat-chat-\d{8}-\d{4}\.md$/);
  });
});
