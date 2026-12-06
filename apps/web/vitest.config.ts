import { defineConfig } from 'vitest/config';

/**
 * Vitest-Konfiguration der Web-App.
 *
 * Ohne diese Datei fiel Vitest auf `vite.config.ts` zurück, die keinen
 * `test`-Block hat — es galten also die Defaults (testTimeout 5000 ms,
 * hookTimeout 10000 ms). Im pre-push laufen `web`, `api` und `sdk` über turbo
 * gleichzeitig; unter dieser CPU-Last braucht ein jsdom-Render plus Assertion
 * regelmäßig länger als 5 s. Das Ergebnis waren reine TestTimeoutError-
 * Fehlschläge (keine Assertion-Fehler), also Last, kein Produktfehler.
 */
export default defineConfig({
  test: {
    // Standard bleibt `node`; DOM-Tests markieren sich per
    // `// @vitest-environment jsdom`-Docblock. Das entspricht dem bisherigen
    // Verhalten und ändert keine Testsemantik.
    environment: 'node',
    setupFiles: ['./test/setup.ts'],

    // Großzügige, aber endliche Grenzen: genug Luft für CPU-lastige
    // Parallel-Läufe, aber ein hängender Test blockiert die Suite nie.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    teardownTimeout: 10_000,

    // Ein Worker pro Testdatei (isolate) ist für jsdom-Tests wichtig: globale
    // Stubs (matchMedia, fetch, Notification, …) dürfen nicht zwischen
    // Dateien lecken. `forks` ist der robuste Default für jsdom.
    pool: 'forks',
    isolate: true,

    // 81 Dateien × frisches jsdom-Environment konkurrieren sonst mit den
    // parallel laufenden api-/sdk-Suiten um dieselben Kerne. Die Hälfte der
    // Kerne hält die Laufzeit im Rahmen und senkt die Timing-Varianz.
    maxWorkers: '50%',
    minWorkers: 1,

    // Keine Wiederholung: Flakes sollen sichtbar bleiben, nicht verdeckt.
    retry: 0,

    // Deterministische Dateireihenfolge, damit Fehlschläge reproduzierbar sind.
    sequence: { shuffle: false },
  },
});
