/**
 * Reine Log-Auswertung für das Dashboard.
 *
 * Die Level-Erkennung ist bewusst heuristisch (kein strukturiertes Logformat):
 * Fehler-/Warnmuster werden vor dem Info-Fall geprüft. Filterung läuft
 * vollständig clientseitig und ist ohne IPC testbar.
 */

export const LOG_LIMITS = [100, 200, 500, 1000] as const;

/** So viele der letzten Fehler zeigt „Nur letzte Fehler“. */
export const MAX_LAST_ERRORS = 50;

export type LogLevel = 'error' | 'warn' | 'info';
export type LogFilterLevel = 'all' | LogLevel;

const ERROR_PATTERNS: RegExp[] = [
  /\b(error|errors|fehler|fatal|panic|exception|traceback|critical|crit)\b/i,
  /\b(failed|failure|fehlgeschlagen|abgebrochen)\b/i,
  /"level"\s*:\s*"(error|fatal|critical)"/i,
  /\blevel=(error|fatal|critical)\b/i,
  /\[(error|fatal|critical)\]/i,
  /❌/,
];

const WARN_PATTERNS: RegExp[] = [
  /\b(warn|warning|warnung|warnungen|deprecated)\b/i,
  /"level"\s*:\s*"warn(ing)?"/i,
  /\blevel=warn(ing)?\b/i,
  /\[(warn|warning)\]/i,
  /⚠/,
];

/** Heuristik: error vor warn vor info. */
export function logLevelOf(line: string): LogLevel {
  if (ERROR_PATTERNS.some((pattern) => pattern.test(line))) return 'error';
  if (WARN_PATTERNS.some((pattern) => pattern.test(line))) return 'warn';
  return 'info';
}

export interface LogFilterOptions {
  /** Freitext, case-insensitive. */
  query: string;
  level: LogFilterLevel;
  /** Erzwingt Fehler und begrenzt auf die letzten `MAX_LAST_ERRORS`. */
  errorsOnly: boolean;
}

/** Filtert Zeilen in-place-frei; Reihenfolge bleibt erhalten. */
export function filterLogLines(lines: string[], options: LogFilterOptions): string[] {
  const query = options.query.trim().toLowerCase();
  const level: LogFilterLevel = options.errorsOnly ? 'error' : options.level;
  let result = lines;
  if (level !== 'all') {
    result = result.filter((line) => logLevelOf(line) === level);
  }
  if (query !== '') {
    result = result.filter((line) => line.toLowerCase().includes(query));
  }
  if (options.errorsOnly && result.length > MAX_LAST_ERRORS) {
    result = result.slice(-MAX_LAST_ERRORS);
  }
  return result;
}

export function logLevelCounts(lines: string[]): Record<LogLevel, number> {
  const counts: Record<LogLevel, number> = { error: 0, warn: 0, info: 0 };
  for (const line of lines) {
    counts[logLevelOf(line)] += 1;
  }
  return counts;
}

/** Teilt Backend-Ausgabe robust in Zeilen (CRLF/LF, ohne letzte Leerzeile). */
export function splitLogText(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}
