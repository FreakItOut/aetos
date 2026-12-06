import { afterEach, vi } from 'vitest';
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

afterEach(() => {
  cleanup();
  // Fake-Timer dürfen nicht in den nächsten Test lecken: sonst warten
  // `waitFor` und echte Timer auf eine Uhr, die niemand mehr vorspult.
  if (vi.isFakeTimers()) {
    vi.useRealTimers();
  }
});
