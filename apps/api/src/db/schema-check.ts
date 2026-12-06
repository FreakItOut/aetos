import { sql, type SQL } from 'drizzle-orm';

/**
 * Fail-fast-Guard beim Serverstart: Prüft, ob die Kerntabellen und die für
 * Admin/Settings nötigen Spalten der aktuellen Migrationen existieren. Eine nur
 * teilweise migrierte Dev-DB führte sonst zu 500ern mitten im Betrieb.
 */

export const REQUIRED_SCHEMA_TABLES = [
  'users',
  'app_settings',
  'devices',
  'sessions',
  'key_transfers',
  'device_keys',
  'one_time_prekeys',
  'conversations',
  'conversation_members',
  'conversation_pins',
  'conversation_favorites',
  'conversation_invites',
  'messages',
  'message_envelopes',
  'attachments',
  'message_attachments',
  'calls',
  'push_subscriptions',
  'audit_log',
] as const;

export const REQUIRED_SCHEMA_COLUMNS = [
  { table: 'users', column: 'is_admin' },
  { table: 'users', column: 'is_disabled' },
  { table: 'app_settings', column: 'key' },
  { table: 'app_settings', column: 'value' },
  { table: 'app_settings', column: 'updated_at' },
  { table: 'conversation_members', column: 'archived_at' },
] as const;

/** Minimal-Ausschnitt von Drizzle, damit der Check ohne echte DB testbar ist. */
export interface SchemaCheckRunner {
  execute(query: SQL): PromiseLike<unknown> | Promise<unknown>;
}

export async function assertSchemaReady(db: SchemaCheckRunner): Promise<void> {
  const result = await db.execute(
    sql`select table_name, column_name from information_schema.columns where table_schema = 'public'`,
  );
  const schema = schemaFrom(result);

  const missingTables = REQUIRED_SCHEMA_TABLES.filter((table) => !schema.has(table));
  const missingColumns = REQUIRED_SCHEMA_COLUMNS.filter(
    ({ table, column }) => !schema.get(table)?.has(column),
  ).map(({ table, column }) => `${table}.${column}`);

  if (missingTables.length === 0 && missingColumns.length === 0) return;

  const details: string[] = [];
  if (missingTables.length > 0) {
    details.push(`${missingTables.length} Kerntabelle(n): ${missingTables.join(', ')}`);
  }
  if (missingColumns.length > 0) {
    details.push(`${missingColumns.length} Spalte(n): ${missingColumns.join(', ')}`);
  }

  throw new Error(
    `Datenbank-Schema unvollständig: ${details.join('; ')}.\n` +
      '    Migrationen ausführen:  corepack pnpm --filter @nexus/api db:migrate\n' +
      '    Danach die API neu starten.',
  );
}

/** Extrahiert Tabelle → vorhandene Spalten (pg: `{ rows }`, sonst Array). */
function schemaFrom(result: unknown): Map<string, Set<string>> {
  const rows = Array.isArray(result)
    ? result
    : Array.isArray((result as { rows?: unknown } | null)?.rows)
      ? ((result as { rows: unknown[] }).rows as unknown[])
      : [];

  const schema = new Map<string, Set<string>>();
  for (const row of rows) {
    if (typeof row === 'string') {
      schema.set(row, new Set());
      continue;
    }
    if (!row || typeof row !== 'object') continue;
    const record = row as Record<string, unknown>;
    const table = record['table_name'] ?? record['tableName'];
    if (typeof table !== 'string') continue;
    const columns = schema.get(table) ?? new Set<string>();
    const column = record['column_name'] ?? record['columnName'];
    if (typeof column === 'string') columns.add(column);
    schema.set(table, columns);
  }
  return schema;
}
