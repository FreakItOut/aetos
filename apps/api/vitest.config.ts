import { defineConfig } from 'vitest/config';

/**
 * Integrationstests brauchen mehr Zeit als Unit-Tests:
 * Migrationen, Argon2id (64 MiB pro Hash), WebSocket-Handshakes und S3-Roundtrips.
 */
export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
