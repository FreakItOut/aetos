import { describe, expect, it } from 'vitest';
import {
  dayKey,
  formatMessageTime,
  formatDayLabel,
  shouldShowDaySeparator,
  formatConversationTime,
  formatFileSize,
} from '../src/chat/timeFormat';

// Lokale Zeitzone (keine UTC-Annahmen in den Assertions).
function localIso(y: number, m: number, d: number, h = 12, min = 0): string {
  return new Date(y, m - 1, d, h, min, 0, 0).toISOString();
}

describe('Zeit-Formatierung de-DE', () => {
  it('formatMessageTime → HH:MM', () => {
    const value = formatMessageTime(localIso(2026, 11, 26, 9, 5));
    expect(value).toMatch(/09:05/);
  });

  it('dayKey lokal YYYY-MM-DD', () => {
    expect(dayKey(localIso(2026, 11, 26, 23, 30))).toBe('2026-11-26');
  });

  it('formatDayLabel: Heute / Gestern / Datum', () => {
    const now = new Date(2026, 10, 26, 12, 0, 0);
    expect(formatDayLabel(localIso(2026, 11, 26, 8), now)).toBe('Heute');
    expect(formatDayLabel(localIso(2026, 11, 25, 8), now)).toBe('Gestern');
    const other = formatDayLabel(localIso(2026, 11, 20, 8), now);
    expect(other).toContain('20');
    expect(other).toContain('November');
  });

  it('shouldShowDaySeparator nur bei Tageswechsel', () => {
    expect(shouldShowDaySeparator(null, localIso(2026, 11, 26))).toBe(true);
    expect(shouldShowDaySeparator(localIso(2026, 11, 26, 8), localIso(2026, 11, 26, 20))).toBe(false);
    expect(shouldShowDaySeparator(localIso(2026, 11, 26, 8), localIso(2026, 11, 27, 8))).toBe(true);
  });

  it('formatConversationTime: Uhrzeit heute, Datum sonst', () => {
    const now = new Date(2026, 10, 26, 12, 0, 0);
    expect(formatConversationTime(localIso(2026, 11, 26, 9, 30), now)).toMatch(/09:30/);
    const older = formatConversationTime(localIso(2026, 11, 1, 9, 30), now);
    expect(older).toContain('2026');
  });
});

describe('formatFileSize', () => {
  it('B / KB / MB', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1024)).toBe('1 KB');
    expect(formatFileSize(1536)).toContain('KB');
    expect(formatFileSize(5 * 1024 * 1024)).toContain('MB');
  });
});
