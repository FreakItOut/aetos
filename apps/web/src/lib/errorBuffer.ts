/**
 * Lokales Fehlerprotokoll (Ringpuffer, **nur lokal**).
 *
 * Zweck: Wenn ein Nutzer ein Problem meldet, soll der Support ein
 * nachvollziehbares Bundle bekommen, ohne dass irgendetwas das Gerät verlässt.
 * Es gibt **keinen Versand**, kein Netzwerk, kein Analytics-SDK.
 *
 * Designregeln
 * ------------
 * - **Ringpuffer mit fester Obergrenze** (`MAX_ERROR_ENTRIES = 100`): Der
 *   Speicher wächst nie unbegrenzt, auch nicht bei einer Fehlerschleife.
 * - **Defensiv gekürzt:** Meldung/Stack werden begrenzt, URLs werden von Query
 *   und Fragment befreit. Ein Support-Bundle soll keine Tokens aus
 *   `?token=…`-URLs mitschleppen.
 * - **Opt-out, Default an:** `nexus.errorlog.enabled` ist lokal, standardmäßig
 *   `true`; ein explizites `false` deaktiviert Aufzeichnung **und** löscht den
 *   Puffer.
 * - **Kein Produktzustand:** Das Modul importiert nichts aus der App und wird
 *   von `main.tsx` bewusst (noch) nicht eingebunden — siehe Report. Damit
 *   ändert es kein Produktverhalten, sondern stellt die Fähigkeit bereit.
 * - **Speicher-Fehler sind nicht fatal:** Ist `localStorage` gesperrt (privater
 *   Modus), bleibt der Puffer im Speicher und überlebt keinen Reload.
 */

/** localStorage-Schlüssel des Ringpuffers. */
export const ERROR_BUFFER_STORAGE_KEY = 'nexus.errorlog.entries';
/** localStorage-Schlüssel des Opt-outs (Default: Aufzeichnung an). */
export const ERROR_RECORDING_KEY = 'nexus.errorlog.enabled';
/** Format-Kennung des exportierten Bundles. */
export const ERROR_BUNDLE_FORMAT = 'nexus-errorlog';

/** Maximale Anzahl gespeicherter Einträge. */
export const MAX_ERROR_ENTRIES = 100;
/** Maximale Länge von `message`. */
export const MAX_MESSAGE_LENGTH = 800;
/** Maximale Länge von `stack`/`source`. */
export const MAX_DETAIL_LENGTH = 2000;

export type ErrorEntryKind = 'error' | 'unhandledrejection';

/** Ein einzelner Fehlereintrag — bewusst flach und JSON-sicher. */
export interface ErrorEntry {
  /** Monoton steigende ID (ms + Zähler), nur für Sortierung/Anzeige. */
  id: number;
  /** Zeitpunkt als ISO-String. */
  at: string;
  kind: ErrorEntryKind;
  /** Gekürzte Meldung; nie `undefined`. */
  message: string;
  /** Gekürzter Stack, falls vorhanden. */
  stack: string | null;
  /** Herkunftsdatei/URL ohne Query/Fragment. */
  source: string | null;
  /**
   * Seitenpfad ohne Query/Fragment (z. B. `/settings`) — hilft beim
   * Reproduzieren, verrät aber keine Suchparameter oder Tokens.
   */
  route: string;
  /** Build-Version, falls der Aufrufer sie kennt. */
  appVersion: string | null;
}

/** Exportformat für das Support-Bundle. */
export interface ErrorBundle {
  format: typeof ERROR_BUNDLE_FORMAT;
  version: 1;
  exportedAt: string;
  count: number;
  /** `true`, wenn die Aufzeichnung beim Export aktiv war. */
  recording: boolean;
  entries: ErrorEntry[];
}

/** Minimal benötigte Browser-APIs (für Tests injizierbar). */
export interface ErrorBufferWindow {
  addEventListener: (type: string, listener: (event: unknown) => void) => void;
  removeEventListener: (type: string, listener: (event: unknown) => void) => void;
}

/** Injizierbarer Storage (Default: `localStorage`, sonst In-Memory). */
export interface ErrorBufferStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

let lastId = 0;

function nextId(): number {
  const now = Date.now();
  lastId = Math.max(now, lastId + 1);
  return lastId;
}

function safeStorage(): ErrorBufferStorage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** In-Memory-Rückfall, damit Aufzeichnung ohne Storage nicht hart scheitert. */
let memoryEntries: ErrorEntry[] = [];
let memoryRecording = true;

function clamp(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

/**
 * Entfernt Query/Fragment aus einer URL und lässt nur den Pfad übrig.
 * Fremde/ungültige Werte werden auf einen harmlosen Platzhalter reduziert.
 */
export function sanitizeUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || value === '') return null;
  try {
    const base = typeof location !== 'undefined' ? location.href : 'http://localhost/';
    const url = new URL(value, base);
    return `${url.origin}${url.pathname}`;
  } catch {
    // Kein parsebarer Wert (z. B. `eval`): nur den Pfad-Teil behalten.
    const withoutQuery = value.split(/[?#]/, 1)[0] ?? value;
    return clamp(withoutQuery, 300);
  }
}

function currentRoute(): string {
  try {
    if (typeof location === 'undefined') return '/';
    return `${location.pathname}${location.hash.startsWith('#/') ? location.hash : ''}`;
  } catch {
    return '/';
  }
}

/** Ist die Aufzeichnung aktiv? Default: an (Opt-out). */
export function isErrorRecordingEnabled(store: ErrorBufferStorage | null = safeStorage()): boolean {
  if (store === null) return memoryRecording;
  try {
    return store.getItem(ERROR_RECORDING_KEY) !== 'false';
  } catch {
    return true;
  }
}

/**
 * Schaltet die Aufzeichnung (lokal). Beim Abschalten wird der bestehende
 * Puffer gelöscht — ein Opt-out ist gleichzeitig „meine Fehler vergessen".
 */
export function setErrorRecordingEnabled(
  enabled: boolean,
  store: ErrorBufferStorage | null = safeStorage(),
): void {
  const safe = store ?? null;
  if (safe === null) {
    memoryRecording = enabled;
    if (!enabled) memoryEntries = [];
    return;
  }
  try {
    if (enabled) {
      safe.removeItem(ERROR_RECORDING_KEY);
    } else {
      safe.setItem(ERROR_RECORDING_KEY, 'false');
      safe.removeItem(ERROR_BUFFER_STORAGE_KEY);
    }
  } catch {
    // Speicher gesperrt: Flag gilt nur für diese Sitzung.
  }
  memoryRecording = enabled;
  if (!enabled) memoryEntries = [];
}

function parseEntries(raw: string | null): ErrorEntry[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isErrorEntry).map(normalizeEntry);
  } catch {
    // Korrupter Puffer ist kein Grund, die App zu stören.
    return [];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isErrorEntry(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    typeof value['id'] === 'number' &&
    typeof value['at'] === 'string' &&
    (value['kind'] === 'error' || value['kind'] === 'unhandledrejection') &&
    typeof value['message'] === 'string' &&
    typeof value['route'] === 'string'
  );
}

function normalizeEntry(value: ErrorEntry): ErrorEntry {
  return {
    id: value.id,
    at: value.at,
    kind: value.kind,
    message: clamp(value.message, MAX_MESSAGE_LENGTH),
    stack: typeof value.stack === 'string' ? clamp(value.stack, MAX_DETAIL_LENGTH) : null,
    source: typeof value.source === 'string' ? value.source : null,
    route: value.route === '' ? '/' : value.route,
    appVersion: typeof value.appVersion === 'string' ? value.appVersion : null,
  };
}

/** Liest alle Einträge, älteste zuerst. */
export function listErrorEntries(store: ErrorBufferStorage | null = safeStorage()): ErrorEntry[] {
  if (store === null) return [...memoryEntries];
  try {
    return parseEntries(store.getItem(ERROR_BUFFER_STORAGE_KEY));
  } catch {
    return [...memoryEntries];
  }
}

function writeEntries(
  entries: readonly ErrorEntry[],
  store: ErrorBufferStorage | null,
): readonly ErrorEntry[] {
  // Älteste zuerst abschneiden: der Ringpuffer behält die **letzten** N.
  const trimmed =
    entries.length > MAX_ERROR_ENTRIES
      ? entries.slice(entries.length - MAX_ERROR_ENTRIES)
      : [...entries];
  if (store === null) {
    memoryEntries = trimmed;
    return trimmed;
  }
  try {
    store.setItem(ERROR_BUFFER_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Quota voll/gesperrt: wenigstens die Sitzung behält den Puffer.
    memoryEntries = trimmed;
  }
  return trimmed;
}

export interface RecordErrorInput {
  kind: ErrorEntryKind;
  message: string;
  stack?: string | null;
  source?: string | null;
}

/**
 * Fügt einen Eintrag hinzu und gibt den neuen Puffer zurück. Respektiert das
 * Opt-out: bei deaktivierter Aufzeichnung passiert nichts.
 */
export function recordError(
  input: RecordErrorInput,
  store: ErrorBufferStorage | null = safeStorage(),
): readonly ErrorEntry[] {
  if (!isErrorRecordingEnabled(store)) return listErrorEntries(store);

  const entry: ErrorEntry = {
    id: nextId(),
    at: new Date().toISOString(),
    kind: input.kind,
    message: clamp(String(input.message), MAX_MESSAGE_LENGTH) || 'Unbekannter Fehler',
    stack:
      typeof input.stack === 'string' && input.stack !== ''
        ? clamp(input.stack, MAX_DETAIL_LENGTH)
        : null,
    source: sanitizeUrl(input.source ?? null),
    route: currentRoute(),
    appVersion: null,
  };
  return writeEntries([...listErrorEntries(store), entry], store);
}

/** Leert den Puffer (z. B. nach dem Export oder „Fehlerprotokoll löschen"). */
export function clearErrorEntries(
  store: ErrorBufferStorage | null = safeStorage(),
): readonly ErrorEntry[] {
  if (store === null) {
    memoryEntries = [];
    return memoryEntries;
  }
  try {
    store.removeItem(ERROR_BUFFER_STORAGE_KEY);
  } catch {
    // egal — In-Memory bleibt konsistent.
  }
  memoryEntries = [];
  return [];
}

/**
 * Exportiert den Puffer als Support-Bundle.
 *
 * **Nur lokal:** Die Funktion gibt ein Objekt zurück; der Aufrufer entscheidet,
 * ob er es als Datei anzeigt/kopiert. Es gibt hier bewusst keinen Upload.
 */
export function exportErrorBundle(
  store: ErrorBufferStorage | null = safeStorage(),
  appVersion: string | null = null,
): ErrorBundle {
  const entries = listErrorEntries(store).map((entry) => ({
    ...entry,
    appVersion: entry.appVersion ?? appVersion,
  }));
  return {
    format: ERROR_BUNDLE_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    count: entries.length,
    recording: isErrorRecordingEnabled(store),
    entries,
  };
}

/** Bundle als lesbarer JSON-String (z. B. für „In Zwischenablage kopieren"). */
export function exportErrorBundleJson(
  store: ErrorBufferStorage | null = safeStorage(),
  appVersion: string | null = null,
): string {
  return JSON.stringify(exportErrorBundle(store, appVersion), null, 2);
}

function messageFrom(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return 'Unbekannter Fehler';
  }
}

function stackFrom(error: unknown): string | null {
  if (error instanceof Error && typeof error.stack === 'string') return error.stack;
  return null;
}

/**
 * Registriert `window.onerror`- und `unhandledrejection`-Listener.
 *
 * Der Rückgabewert entfernt beide Listener wieder (Tests, Teardown).
 */
export function installErrorBuffer(
  target: ErrorBufferWindow,
  store: ErrorBufferStorage | null = safeStorage(),
): () => void {
  const onError = (event: unknown): void => {
    const detail = isRecord(event) ? event : {};
    recordError(
      {
        kind: 'error',
        message: messageFrom(detail['error'] ?? detail['message'] ?? 'Unbekannter Fehler'),
        stack: stackFrom(detail['error']),
        source: typeof detail['filename'] === 'string' ? detail['filename'] : null,
      },
      store,
    );
  };

  const onRejection = (event: unknown): void => {
    const detail = isRecord(event) ? event : {};
    recordError(
      {
        kind: 'unhandledrejection',
        message: messageFrom(detail['reason']),
        stack: stackFrom(detail['reason']),
        source: null,
      },
      store,
    );
  };

  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);

  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}

/** Nur für Tests: In-Memory-Zustand und ID-Zähler zurücksetzen. */
export function resetErrorBufferForTests(): void {
  memoryEntries = [];
  memoryRecording = true;
  lastId = 0;
}
