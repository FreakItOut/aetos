import { describe, expect, it } from 'vitest';
import {
  MAX_LAST_ERRORS,
  filterLogLines,
  logLevelCounts,
  logLevelOf,
  splitLogText,
} from './logs';

const LINES = [
  '2026-12-03 10:00:00 INFO api gestartet',
  '2026-12-03 10:00:01 WARN langsame Verbindung',
  '2026-12-03 10:00:02 ERROR Datenbank nicht erreichbar',
  '2026-12-03 10:00:03 info request /health 200',
  '2026-12-03 10:00:04 Fehler beim Schreiben',
  '2026-12-03 10:00:05 Warning: veraltete Konfiguration',
];

describe('Log-Level-Heuristik', () => {
  it('erkennt Fehler groß/klein und deutsch/englisch', () => {
    expect(logLevelOf('ERROR: kaputt')).toBe('error');
    expect(logLevelOf('error: kaputt')).toBe('error');
    expect(logLevelOf('2026-01-01 Fehler beim Start')).toBe('error');
    expect(logLevelOf('fatal panic exception traceback')).toBe('error');
    expect(logLevelOf('{"level":"error","msg":"x"}')).toBe('error');
    expect(logLevelOf('level=critical')).toBe('error');
    expect(logLevelOf('❌ Verbindung fehlgeschlagen')).toBe('error');
  });

  it('erkennt Warnungen vor dem Info-Fall', () => {
    expect(logLevelOf('WARN langsam')).toBe('warn');
    expect(logLevelOf('warning: deprecated')).toBe('warn');
    expect(logLevelOf('Warnung: Speicher knapp')).toBe('warn');
    expect(logLevelOf('{"level":"warn"}')).toBe('warn');
    expect(logLevelOf('⚠ Akku schwach')).toBe('warn');
  });

  it('fällt sonst auf info zurück und vermeidet Wortteile', () => {
    expect(logLevelOf('request /health 200')).toBe('info');
    expect(logLevelOf('information about the system')).toBe('info');
    expect(logLevelOf('fehlerfrei gestartet')).toBe('info');
    expect(logLevelOf('')).toBe('info');
  });
});

describe('Log-Filter', () => {
  it('sucht case-insensitive', () => {
    const result = filterLogLines(LINES, { query: 'DATENBANK', level: 'all', errorsOnly: false });
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('Datenbank');
    expect(
      filterLogLines(LINES, { query: 'gestern', level: 'all', errorsOnly: false }),
    ).toHaveLength(0);
  });

  it('filtert nach Level', () => {
    expect(
      filterLogLines(LINES, { query: '', level: 'error', errorsOnly: false }),
    ).toHaveLength(2);
    expect(
      filterLogLines(LINES, { query: '', level: 'warn', errorsOnly: false }),
    ).toHaveLength(2);
    expect(
      filterLogLines(LINES, { query: '', level: 'info', errorsOnly: false }),
    ).toHaveLength(2);
  });

  it('kombiniert Suche und Level', () => {
    const result = filterLogLines(LINES, {
      query: 'schreiben',
      level: 'error',
      errorsOnly: false,
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('Schreiben');
  });

  it('„Nur letzte Fehler“ liefert höchstens die letzten Fehler', () => {
    const manyErrors = Array.from(
      { length: MAX_LAST_ERRORS + 10 },
      (_, index) => `ERROR Fehler ${index}`,
    );
    expect(
      filterLogLines(manyErrors, { query: '', level: 'info', errorsOnly: true }),
    ).toHaveLength(MAX_LAST_ERRORS);
  });

  it('zählt Level und teilt Text robust', () => {
    expect(logLevelCounts(LINES)).toEqual({ error: 2, warn: 2, info: 2 });
    expect(splitLogText('a\r\nb\n')).toEqual(['a', 'b']);
    expect(splitLogText('')).toEqual([]);
  });
});
