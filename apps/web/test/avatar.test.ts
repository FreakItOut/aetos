import { describe, expect, it } from 'vitest';
import { avatarColor, initialsOf } from '../src/chat/avatar';

describe('Avatar-Farben', () => {
  it('ist deterministisch und liefert stabile Hex-Farben', () => {
    expect(avatarColor('11111111-1111-4111-8111-111111111111')).toBe(
      avatarColor('11111111-1111-4111-8111-111111111111'),
    );
    expect(avatarColor('user-a')).toMatch(/^#[0-9a-f]{6}$/i);
    const colors = new Set(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => avatarColor(id)));
    expect(colors.size).toBeGreaterThan(1);
  });

  it('erzeugt Initialen aus ein oder zwei Namensteilen', () => {
    expect(initialsOf('Alice')).toBe('A');
    expect(initialsOf('Alice Smith')).toBe('AS');
    expect(initialsOf('  ')).toBe('?');
  });
});
