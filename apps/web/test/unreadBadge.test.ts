// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationSummary } from '@nexus/protocol';
import {
  BADGE_MAX,
  computeUnreadBadge,
  formatBadgeCount,
  formatDocumentTitle,
  resetUnreadBadgeCache,
  syncUnreadBadge,
} from '../src/lib/unreadBadge';

function conversation(overrides: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id: 'c1',
    kind: 'dm',
    title: null,
    e2eeMode: 'ratchet',
    keyEpoch: 0,
    createdAt: '2026-12-01T10:00:00.000Z',
    members: [],
    lastMessage: {
      seq: 10,
      senderUserId: 'other',
      kind: 'text',
      createdAt: '2026-12-01T10:05:00.000Z',
    },
    lastReadSeq: 0,
    unreadCount: 3,
    favorite: false,
    archived: false,
    ...overrides,
  };
}

beforeEach(() => {
  resetUnreadBadgeCache();
  document.title = 'Aetos';
  document.head.innerHTML = '<link rel="icon" href="/favicon.svg" type="image/svg+xml" />';
  // jsdom hat keinen 2D-Canvas: still null liefern statt Konsolen-Warnung.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  resetUnreadBadgeCache();
  document.title = 'Aetos';
  document.head.innerHTML = '';
  vi.restoreAllMocks();
});

describe('Ungelesen-Badge: Zählung', () => {
  it('summiert ungelesene Nachrichten und Erwähnungen', () => {
    const counts = computeUnreadBadge({
      conversations: [
        conversation({
          id: 'c1',
          unreadCount: 3,
          lastMessage: {
            seq: 10,
            senderUserId: 'o',
            kind: 'text',
            createdAt: '2026-12-01T10:00:00.000Z',
          },
        }),
        conversation({
          id: 'c2',
          unreadCount: 2,
          lastMessage: {
            seq: 5,
            senderUserId: 'o',
            kind: 'text',
            createdAt: '2026-12-01T10:00:00.000Z',
          },
        }),
      ],
      myUserId: 'me',
      mentionSeqs: { c1: [4, 8], c2: [2] },
    });
    // c1: 3 ungelesene (seq 8–10, Erwähnung 8 zählt mit), Erwähnung 4 liegt davor → extra.
    // c2: 2 ungelesene (seq 4–5), Erwähnung 2 liegt davor → extra.
    expect(counts).toEqual({ unread: 5, mentions: 3, extraMentions: 2, total: 7 });
  });

  it('zählt Erwähnungen nicht doppelt, wenn sie schon im Ungelesen-Fenster liegen', () => {
    const counts = computeUnreadBadge({
      conversations: [
        conversation({
          unreadCount: 3,
          lastMessage: {
            seq: 10,
            senderUserId: 'o',
            kind: 'text',
            createdAt: '2026-12-01T10:00:00.000Z',
          },
        }),
      ],
      myUserId: 'me',
      mentionSeqs: { c1: [8, 9] },
    });
    expect(counts).toEqual({ unread: 3, mentions: 2, extraMentions: 0, total: 3 });
  });

  it('zählt ältere Erwähnungen zusätzlich, wenn der Server-Zähler sie nicht kennt', () => {
    const counts = computeUnreadBadge({
      conversations: [
        conversation({
          unreadCount: 1,
          lastMessage: {
            seq: 10,
            senderUserId: 'o',
            kind: 'text',
            createdAt: '2026-12-01T10:00:00.000Z',
          },
        }),
      ],
      myUserId: 'me',
      mentionSeqs: { c1: [4, 10] },
    });
    // Fenster: nur seq 10; Erwähnung seq 4 liegt außerhalb und zählt extra.
    expect(counts).toEqual({ unread: 1, mentions: 2, extraMentions: 1, total: 2 });
  });

  it('ignoriert eigene/gelesene Sequenzen über readState', () => {
    const counts = computeUnreadBadge({
      conversations: [conversation({ unreadCount: 4, lastReadSeq: 2 })],
      myUserId: 'me',
      readState: { c1: { me: 9 } },
      mentionSeqs: { c1: [3, 9, 12] },
    });
    // Server sagt 4, lokal ist bis 9 gelesen → nur seq 10 zählt; Erwähnung 12
    // liegt außerhalb (würde doppelt zählen), 9 ist gelesen.
    expect(counts).toEqual({ unread: 1, mentions: 1, extraMentions: 0, total: 1 });
  });

  it('zählt archivierte Chats nicht mit', () => {
    const counts = computeUnreadBadge({
      conversations: [conversation({ archived: true, unreadCount: 5 })],
      myUserId: 'me',
    });
    expect(counts.total).toBe(0);
  });
});

describe('Ungelesen-Badge: Formatierung', () => {
  it('begrenzt große Zahlen auf 99+', () => {
    expect(formatBadgeCount(0)).toBe('');
    expect(formatBadgeCount(3)).toBe('3');
    expect(formatBadgeCount(BADGE_MAX)).toBe('99');
    expect(formatBadgeCount(120)).toBe('99+');
  });

  it('baut den Titel mit Zähler und ohne (Originaltitel)', () => {
    expect(formatDocumentTitle(0, 'Aetos')).toBe('Aetos');
    expect(formatDocumentTitle(3, 'Aetos')).toBe('(3) Aetos');
    expect(formatDocumentTitle(3, 'Aetos', false)).toBe('Aetos');
  });
});

describe('Ungelesen-Badge: Anwenden', () => {
  it('setzt Titel und Favicon-Farbe bei Zählern > 0', () => {
    const result = syncUnreadBadge({ count: 3, enabled: true });
    expect(result.title).toBe('(3) Aetos');
    expect(document.title).toBe('(3) Aetos');
    expect(result.faviconUpdated).toBe(true);

    const link = document.querySelector('link[rel="icon"]');
    const href = link?.getAttribute('href') ?? '';
    // jsdom hat keinen 2D-Canvas: dann bleibt das Original-Favicon (kein Crash).
    if (href.startsWith('data:')) {
      expect(href).toMatch(/^data:image\/png/);
      expect(link?.getAttribute('type')).toBe('image/png');
    } else {
      expect(href).toBe('/favicon.svg');
    }
  });

  it('erzeugt ein Canvas-Favicon mit Zähler (2D-Kontext gemockt)', () => {
    const calls: Array<{ method: string; args: unknown[] }> = [];
    const context = {
      beginPath: () => calls.push({ method: 'beginPath', args: [] }),
      moveTo: () => undefined,
      lineTo: () => undefined,
      quadraticCurveTo: () => undefined,
      closePath: () => undefined,
      fill: () => calls.push({ method: 'fill', args: [] }),
      fillRect: (...args: unknown[]) => calls.push({ method: 'fillRect', args }),
      arc: (...args: unknown[]) => calls.push({ method: 'arc', args }),
      stroke: () => undefined,
      fillText: (...args: unknown[]) => calls.push({ method: 'fillText', args }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      font: '',
      textAlign: '',
      textBaseline: '',
    };
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as never);
    const toDataURL = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/png;base64,AAAA');

    const result = syncUnreadBadge({ count: 12, enabled: true });
    expect(result.title).toBe('(12) Aetos');
    const link = document.querySelector('link[rel="icon"]');
    expect(link?.getAttribute('href')).toBe('data:image/png;base64,AAAA');
    expect(link?.getAttribute('type')).toBe('image/png');
    // Zähler steht als Text im Punkt.
    expect(calls.some((entry) => entry.method === 'fillText' && entry.args[0] === '12')).toBe(true);

    getContext.mockRestore();
    toDataURL.mockRestore();
  });

  it('stellt bei 0 den Originaltitel und das Original-Favicon wieder her', () => {
    syncUnreadBadge({ count: 3, enabled: true });
    const result = syncUnreadBadge({ count: 0, enabled: true });

    expect(result.title).toBe('Aetos');
    expect(document.title).toBe('Aetos');
    expect(result.faviconUpdated).toBe(false);
    const link = document.querySelector('link[rel="icon"]');
    expect(link?.getAttribute('href')).toBe('/favicon.svg');
    expect(link?.getAttribute('type')).toBe('image/svg+xml');
  });

  it('blendet den Zähler bei deaktivierter Einstellung aus', () => {
    const result = syncUnreadBadge({ count: 5, enabled: false });
    expect(result).toEqual({ title: 'Aetos', count: 0, faviconUpdated: false });
    expect(document.title).toBe('Aetos');
    const link = document.querySelector('link[rel="icon"]');
    expect(link?.getAttribute('href')).toBe('/favicon.svg');
  });

  it('behält einen fremden Originaltitel bei', () => {
    document.title = 'Chat – Aetos';
    resetUnreadBadgeCache();
    expect(syncUnreadBadge({ count: 2, enabled: true }).title).toBe('(2) Chat – Aetos');
    expect(syncUnreadBadge({ count: 0, enabled: true }).title).toBe('Chat – Aetos');
  });

  it('verwirft einen schon vorhandenen Zähler-Präfix (Reload)', () => {
    document.title = '(7) Aetos';
    resetUnreadBadgeCache();
    expect(syncUnreadBadge({ count: 2, enabled: true }).title).toBe('(2) Aetos');
    expect(syncUnreadBadge({ count: 0, enabled: true }).title).toBe('Aetos');
  });
});
