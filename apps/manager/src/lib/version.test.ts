import { describe, expect, it } from 'vitest';
import { UNKNOWN_VERSION, normalizeVersion } from './version';

describe('Versionen', () => {
  it('fällt ohne Build-Konstante auf „unbekannt“ zurück', () => {
    expect(normalizeVersion(undefined)).toBe(UNKNOWN_VERSION);
    expect(normalizeVersion('')).toBe(UNKNOWN_VERSION);
    expect(normalizeVersion('   ')).toBe(UNKNOWN_VERSION);
  });

  it('übernimmt gesetzte Versionen ohne Leerraum', () => {
    expect(normalizeVersion('0.6.1')).toBe('0.6.1');
    expect(normalizeVersion(' 0.1.0 ')).toBe('0.1.0');
  });
});
