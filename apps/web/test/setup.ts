import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup, configure } from '@testing-library/react';

/**
 * Globale Test-Härtung für die Web-Suite.
 *
 * `waitFor`/`findBy*` geben standardmäßig nach 1 s auf. Unter CPU-Last
 * (pre-push startet web/api/sdk parallel) ist ein React-Render in jsdom
 * regelmäßig langsamer als das — ohne dass der Test fehlerhaft wäre.
 * Das großzügige Limit verändert keine Assertion, es gibt ihr nur Zeit.
 * Es bleibt unter `testTimeout` (30 s), damit ein echter Hänger weiterhin
 * als Timeout auffällt.
 */
configure({ asyncUtilTimeout: 10_000 });

/**
 * Web-Storage zwischen Tests leeren.
 *
 * `localStorage`/`sessionStorage` überleben einen Test innerhalb derselben
 * Datei (und, je nach Pool-Konfiguration, auch zwischen Dateien). Ein Test,
 * der eine gespeicherte Server-URL oder Draft-Einstellung hinterlässt, kann
 * so einen späteren `toBeNull()`-Check falsch fehlschlagen lassen.
 * Defensiv in try/catch: nicht jede Umgebung hat Storage.
 */
function clearWebStorage(): void {
  for (const kind of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = globalThis[kind as 'localStorage'];
      if (storage && typeof storage.clear === 'function') storage.clear();
    } catch {
      // Storage nicht verfügbar (z. B. blockiert) → nichts zu löschen.
    }
  }
}

beforeEach(() => {
  clearWebStorage();
});

afterEach(() => {
  cleanup();
  // Fake-Timer dürfen nicht in den nächsten Test lecken: sonst warten
  // `waitFor` und echte Timer auf eine Uhr, die niemand mehr vorspult.
  if (vi.isFakeTimers()) {
    vi.useRealTimers();
  }
  clearWebStorage();
});
