/**
 * Reine Helfer für die Audit-Log-Ansicht: Query-Aufbau, Kategorien,
 * Meta-Darstellung und Export. Ohne IPC, damit gut testbar.
 */

export const AUDIT_LIMITS = [50, 100, 200] as const;

export type AuditCategory = 'auth' | 'session' | 'call' | 'device' | 'admin' | 'other';

export interface AuditEntry {
  id: string;
  action: string;
  actorUserId: string | null;
  actorHandle: string | null;
  target: string | null;
  ip: string | null;
  /** Wird unverändert angezeigt; keine Secrets ergänzen. */
  meta: unknown;
  createdAt: string | null;
}

export interface AuditPage {
  entries: AuditEntry[];
  nextBefore: string | null;
}

export interface AuditQuery {
  limit: number;
  before?: string;
  action?: string;
  actorUserId?: string;
  target?: string;
  from?: string;
  to?: string;
}

export interface AuditFilters {
  /** Exakter Aktionsname oder Präfix mit `*`. */
  action: string;
  /** Handle oder User-UUID. */
  actor: string;
  /** Teilstring im Ziel. */
  target: string;
  /** Wert aus `datetime-local` (lokal) oder ISO. */
  from: string;
  to: string;
  limit: number;
}

export const EMPTY_AUDIT_FILTERS: AuditFilters = {
  action: '',
  actor: '',
  target: '',
  from: '',
  to: '',
  limit: 50,
};

/** Gängige Kategorien für das Aktions-Dropdown. */
export const AUDIT_ACTION_PRESETS: Array<{ value: string; label: string }> = [
  { value: 'admin.*', label: 'admin.* – Administration' },
  { value: 'session.*', label: 'session.* – Sitzungen' },
  { value: 'call.*', label: 'call.* – Anrufe' },
  { value: 'device.*', label: 'device.* – Geräte' },
  { value: 'user.*', label: 'user.* – Anmeldung' },
  { value: 'totp.*', label: 'totp.* – TOTP' },
  { value: 'passkey.*', label: 'passkey.* – Passkeys' },
];

const CATEGORY_BY_PREFIX: Array<[string, AuditCategory]> = [
  ['admin.', 'admin'],
  ['session.', 'session'],
  ['call.', 'call'],
  ['rtc.', 'call'],
  ['device.', 'device'],
  ['keys.', 'device'],
  ['user.', 'auth'],
  ['totp.', 'auth'],
  ['passkey.', 'auth'],
  ['key_transfer.', 'auth'],
];

const CATEGORY_LABELS: Record<AuditCategory, string> = {
  auth: 'Auth',
  session: 'Session',
  call: 'Call',
  device: 'Gerät',
  admin: 'Admin',
  other: 'Sonstig',
};

export function auditCategoryOf(action: string): AuditCategory {
  const normalized = action.trim().toLowerCase();
  for (const [prefix, category] of CATEGORY_BY_PREFIX) {
    if (normalized.startsWith(prefix)) return category;
  }
  return 'other';
}

export function auditCategoryLabel(category: AuditCategory): string {
  return CATEGORY_LABELS[category];
}

export function clampAuditLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 50;
  const rounded = Math.trunc(limit);
  if (rounded < 1) return 1;
  if (rounded > 200) return 200;
  return rounded;
}

/** `datetime-local`/ISO → ISO-UTC; unparsebare Werte bleiben unverändert. */
function normalizeTime(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '') return '';
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? trimmed : date.toISOString();
}

/** Baut den typisierten Tauri-Payload; leere Filter werden weggelassen. */
export function buildAuditQuery(filters: AuditFilters, before?: string): AuditQuery {
  const query: AuditQuery = { limit: clampAuditLimit(filters.limit) };

  const beforeValue = before?.trim() ?? '';
  if (beforeValue !== '') query.before = beforeValue;

  const action = filters.action.trim();
  if (action !== '') query.action = action;

  const actor = filters.actor.trim();
  if (actor !== '') query.actorUserId = actor;

  const target = filters.target.trim();
  if (target !== '') query.target = target;

  const from = normalizeTime(filters.from);
  if (from !== '') query.from = from;

  const to = normalizeTime(filters.to);
  if (to !== '') query.to = to;

  return query;
}

export interface AuditActor {
  label: string;
  detail: string | null;
}

/** Handle vor UUID; ohne Akteur gilt der Eintrag als Systemereignis. */
export function auditActor(entry: AuditEntry): AuditActor {
  if (entry.actorHandle !== null && entry.actorHandle.trim() !== '') {
    return { label: entry.actorHandle, detail: entry.actorUserId };
  }
  if (entry.actorUserId !== null && entry.actorUserId.trim() !== '') {
    return { label: 'Unbekannt', detail: entry.actorUserId };
  }
  return { label: 'System', detail: null };
}

export function shortId(value: string): string {
  return value.length > 12 ? `${value.slice(0, 8)}…` : value;
}

/** Kompaktes JSON für CSV/Kopieren; `null`/leer → leerer String. */
export function auditMetaJson(meta: unknown): string {
  if (meta === null || meta === undefined) return '';
  try {
    const text = JSON.stringify(meta);
    return text === undefined ? '' : text;
  } catch {
    return '';
  }
}

/** Aufklappbares, gekürztes JSON für die Tabelle. */
export function formatAuditMeta(meta: unknown, maxLength = 600): string {
  const text = auditMetaJson(meta);
  if (text === '' || text === '{}' || text === '[]') return '—';
  let pretty = text;
  try {
    pretty = JSON.stringify(meta, null, 2);
  } catch {
    pretty = text;
  }
  if (pretty === undefined) return '—';
  return pretty.length > maxLength ? `${pretty.slice(0, maxLength)}…` : pretty;
}

export function auditEntryToCopyText(entry: AuditEntry): string {
  const actor = auditActor(entry);
  const meta = auditMetaJson(entry.meta);
  return [
    `Zeit: ${entry.createdAt ?? '—'}`,
    `Aktion: ${entry.action}`,
    `Akteur: ${actor.label}${actor.detail ? ` (${actor.detail})` : ''}`,
    `Ziel: ${entry.target ?? '—'}`,
    `IP: ${entry.ip ?? '—'}`,
    `Details: ${meta === '' ? '—' : meta}`,
  ].join('\n');
}

const CSV_COLUMNS = [
  'id',
  'createdAt',
  'action',
  'actorUserId',
  'actorHandle',
  'target',
  'ip',
  'meta',
] as const;

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function csvValue(entry: AuditEntry, column: (typeof CSV_COLUMNS)[number]): string {
  switch (column) {
    case 'id':
      return entry.id;
    case 'createdAt':
      return entry.createdAt ?? '';
    case 'action':
      return entry.action;
    case 'actorUserId':
      return entry.actorUserId ?? '';
    case 'actorHandle':
      return entry.actorHandle ?? '';
    case 'target':
      return entry.target ?? '';
    case 'ip':
      return entry.ip ?? '';
    case 'meta':
      return auditMetaJson(entry.meta);
  }
}

export function auditCsv(entries: AuditEntry[]): string {
  const lines = [CSV_COLUMNS.join(',')];
  for (const entry of entries) {
    lines.push(CSV_COLUMNS.map((column) => csvCell(csvValue(entry, column))).join(','));
  }
  return lines.join('\r\n');
}

export function auditJson(entries: AuditEntry[]): string {
  return JSON.stringify(entries, null, 2);
}

/** Dateiname mit lokalem Zeitstempel, z. B. `audit-log-20261204-101500.csv`. */
export function auditExportName(kind: 'json' | 'csv', now: Date = new Date()): string {
  const stamp = now
    .toISOString()
    .slice(0, 19)
    .replaceAll('-', '')
    .replaceAll(':', '')
    .replace('T', '-');
  return `audit-log-${stamp}.${kind}`;
}
