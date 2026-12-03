import { describe, expect, it } from 'vitest';
import {
  REQUIRED_SCHEMA_COLUMNS,
  REQUIRED_SCHEMA_TABLES,
  assertSchemaReady,
  type SchemaCheckRunner,
} from '../../src/db/schema-check';

function runner(result: unknown): SchemaCheckRunner {
  return { execute: async () => result };
}

function rowsFor(
  tables: readonly string[],
  missingColumns: readonly string[] = [],
): Array<{ table_name: string; column_name: string }> {
  const rows: Array<{ table_name: string; column_name: string }> = [];
  for (const table of tables) {
    const columns = REQUIRED_SCHEMA_COLUMNS.filter((entry) => entry.table === table).map(
      (entry) => entry.column,
    );
    const present = columns.length > 0 ? columns : ['id'];
    for (const column of present) {
      if (missingColumns.includes(`${table}.${column}`)) continue;
      rows.push({ table_name: table, column_name: column });
    }
    // Tabellen ohne Pflichtspalten müssen trotzdem als vorhanden erkannt werden.
    if (present.length === 0) rows.push({ table_name: table, column_name: 'id' });
  }
  return rows;
}

describe('assertSchemaReady (Startup-Schema-Guard)', () => {
  it('akzeptiert eine vollständig migrierte DB (pg-Form { rows })', async () => {
    await expect(
      assertSchemaReady(runner({ rows: rowsFor(REQUIRED_SCHEMA_TABLES) })),
    ).resolves.toBeUndefined();
  });

  it('akzeptiert auch ein reines Array-Ergebnis', async () => {
    await expect(
      assertSchemaReady(runner(rowsFor(REQUIRED_SCHEMA_TABLES))),
    ).resolves.toBeUndefined();
  });

  it('meldet fehlende Tabellen mit Name und Migrationshinweis', async () => {
    const present = REQUIRED_SCHEMA_TABLES.filter((table) => table !== 'device_keys');
    const promise = assertSchemaReady(runner({ rows: rowsFor(present) }));

    await expect(promise).rejects.toThrow(/device_keys/);
    await expect(promise).rejects.toThrow(/db:migrate/);
    await expect(promise).rejects.toThrow(/Schema unvollständig/i);
  });

  it('meldet fehlende Admin-/Settings-Spalten klar', async () => {
    const rows = rowsFor(REQUIRED_SCHEMA_TABLES, ['users.is_admin', 'app_settings.updated_at']);
    const promise = assertSchemaReady(runner({ rows }));

    await expect(promise).rejects.toThrow(/users\.is_admin/);
    await expect(promise).rejects.toThrow(/app_settings\.updated_at/);
    await expect(promise).rejects.toThrow(/Spalte\(n\)/);
  });

  it('meldet mehrere fehlende Tabellen (z. B. nur Migration 0000)', async () => {
    const present = ['users', 'devices', 'sessions', 'audit_log'];
    const promise = assertSchemaReady(runner({ rows: rowsFor(present) }));

    await expect(promise).rejects.toThrow(/message_envelopes/);
    await expect(promise).rejects.toThrow(/conversation_members/);
  });

  it('behandelt ein leeres Ergebnis als „alle fehlen“', async () => {
    await expect(assertSchemaReady(runner({ rows: [] }))).rejects.toThrow(/users/);
  });
});
