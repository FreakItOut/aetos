import { describe, expect, it } from 'vitest';
import { isUniqueViolation } from '../../src/lib/errors';

describe('isUniqueViolation', () => {
  it('erkennt einen direkten Postgres-Fehler (23505)', () => {
    expect(isUniqueViolation({ code: '23505' })).toBe(true);
  });

  it('erkennt einen von Drizzle verpackten Treiberfehler (cause)', () => {
    const wrapped = new Error('Failed query', { cause: { code: '23505' } });
    expect(isUniqueViolation(wrapped)).toBe(true);
  });

  it('erkennt verschachtelte Causes (z. B. Drizzle + pg)', () => {
    const wrapped = { cause: new Error('outer', { cause: { code: '23505' } }) };
    expect(isUniqueViolation(wrapped)).toBe(true);
  });

  it('ignoriert andere Fehler und Zyklen', () => {
    expect(isUniqueViolation({ code: '23503' })).toBe(false);
    const cyclic: { cause?: unknown } = {};
    cyclic.cause = cyclic;
    expect(isUniqueViolation(cyclic)).toBe(false);
  });
});
