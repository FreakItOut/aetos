import { vi } from 'vitest';

/**
 * Deterministische Warte-Helfer für Tests — kein „auf gut Glück schlafen".
 *
 * `flushAsync` gibt dem Event-Loop eine feste Zahl von Makrotask-Runden.
 * Damit laufen kurze Promise-Ketten (Mocks, Effekte) zuverlässig zu Ende,
 * ohne dass das Ergebnis von der Wanduhr oder der CPU-Last abhängt.
 *
 * `waitForAssertion` ist `vi.waitFor` mit explizit großzügigem Timeout
 * (Default 10 s): unter CPU-Last brauchen Ketten aus Intervall-Polls länger
 * als die 1 s, die `vi.waitFor` von sich aus zugesteht — ohne dass die
 * Assertion selbst zu streng wäre.
 */
export async function flushAsync(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

export function waitForAssertion<T>(callback: () => T, timeout = 10_000): Promise<T> {
  return vi.waitFor(callback, { timeout });
}
