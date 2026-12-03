import { defineConfig } from 'drizzle-kit';

/**
 * drizzle-kit benötigt DATABASE_URL nur für push/migrate/studio;
 * "generate" arbeitet rein aus dem Schema.
 */
export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url:
      process.env['DATABASE_URL'] ??
      'postgres://nexus:nexus-dev-password@localhost:5432/nexus',
  },
  strict: true,
  verbose: true,
});
