/**
 * Eskalationsstufen der Ops-Alarmierung (`scripts/ops/alert.ps1`).
 *
 * Der Test kopiert das versionierte Skript in ein temporäres Datenverzeichnis
 * und prüft die Stufen sofort → 30 Min → 3 h → 12 h → täglich, die
 * unterdrückte Wiederholung innerhalb einer Stufe sowie die
 * „erledigt“-Meldung mit gelöschtem State.
 *
 * Läuft nur unter Windows mit Windows PowerShell; sonst `skip`.
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');
const ALERT_PS1 = path.join(ROOT, 'scripts/ops/alert.ps1');

function powershell(): string | null {
  if (process.platform !== 'win32') return null;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
    encoding: 'utf8',
  });
  return result.status === 0 ? 'powershell.exe' : null;
}

const SHELL = powershell();
const describeIfWindows = SHELL === null ? describe.skip : describe;

/**
 * Jeder Aufruf von `alert.ps1` startet einen eigenen PowerShell-Prozess
 * (Start ~1 s, ohne Warmstart deutlich mehr). Der erste Test ruft das Skript
 * 7x hintereinander, der zweite 2x. Das liegt ueber dem Vitest-Default (5 s),
 * ist aber reine Prozessstart-Zeit und damit legitim langsam: deshalb ein
 * grosszuegiges, explizites Timeout statt abgeschwaechter Pruefungen.
 */
const TEST_TIMEOUT_MS = 120_000;

const work = mkdtempSync(path.join(tmpdir(), 'nexus-escalation-'));
const logPath = path.join(work, 'alert.log');
const statePath = path.join(work, 'alert-state.json');

function writeState(level: number, firstAt: string, lastAt: string): void {
  writeFileSync(
    statePath,
    JSON.stringify({ 'backup-age': { level, firstAt, lastAt } }),
    'utf8',
  );
}

/** Startet alert.ps1 für einen Schweregrad; liefert die neu geschriebenen Log-Bytes. */
function runAlert(args: { level?: string; message?: string; key?: string } = {}): string {
  const before = existsSync(logPath) ? readFileSync(logPath).length : 0;
  const result = spawnSync(
    SHELL as string,
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(work, 'alert.ps1'),
      '-Title',
      'Nexus: Backup zu alt',
      '-Message',
      args.message ?? 'Neuestes Backup 40 h alt',
      '-Level',
      args.level ?? 'warn',
      '-Tag',
      'watchdog',
      '-Key',
      args.key ?? 'backup-age',
      '-Data',
      work,
    ],
    { encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
  if (!existsSync(logPath)) return '';
  return readFileSync(logPath).subarray(before).toString('utf8');
}

function isoMinutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

describeIfWindows('Ops-Eskalation (alert.ps1)', { timeout: TEST_TIMEOUT_MS }, () => {
  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
  });

  it(
    'sendet sofort, unterdrückt Wiederholungen und steigt dann 30 Min → 3 h → 12 h → täglich',
    { timeout: TEST_TIMEOUT_MS },
    () => {
      copyFileSync(ALERT_PS1, path.join(work, 'alert.ps1'));
      writeFileSync(
        path.join(work, 'alert.json'),
        JSON.stringify({ enabled: false, throttleMinutes: 30 }),
        'utf8',
      );
      rmSync(statePath, { force: true });

      // 1) Sofort ohne State.
      expect(runAlert()).toContain('warn | Nexus: Backup zu alt');

      // 2) Gleiche Stufe direkt danach: unterdrückt.
      expect(runAlert()).toContain('unterdrueckt');

      // 3) 31 Minuten offen: Stufe "30 Min".
      writeState(0, isoMinutesAgo(31), isoMinutesAgo(31));
      expect(runAlert()).toContain('[30 Min] Nexus: Backup zu alt');

      // 4) 3,5 Stunden offen: Stufe "3h".
      writeState(1, isoMinutesAgo(210), isoMinutesAgo(31));
      expect(runAlert()).toContain('[3h] Nexus: Backup zu alt');

      // 5) 13 Stunden offen: Stufe "12h".
      writeState(2, isoMinutesAgo(780), isoMinutesAgo(210));
      expect(runAlert()).toContain('[12h] Nexus: Backup zu alt');

      // 6) Höchste Stufe, letzte Meldung vor 2 h: unterdrückt (1×/Tag).
      writeState(4, isoMinutesAgo(1500), isoMinutesAgo(120));
      expect(runAlert()).toContain('unterdrueckt');

      // 7) Höchste Stufe, letzte Meldung vor 25 h: wieder fällig ("1 Tag").
      writeState(4, isoMinutesAgo(1500), isoMinutesAgo(1500));
      expect(runAlert()).toContain('[1 Tag] Nexus: Backup zu alt');
    },
  );

  it(
    'meldet "erledigt" genau einmal und löscht den State',
    { timeout: TEST_TIMEOUT_MS },
    () => {
      writeState(1, isoMinutesAgo(60), isoMinutesAgo(10));

      const first = runAlert({ level: 'info', message: 'erledigt: Backup wieder frisch' });
      expect(first).toContain('erledigt: Backup wieder frisch');
      expect(readFileSync(statePath, 'utf8').trim()).toBe('{}');

      // Zweite Meldung ohne offene Störung: still (keine neue Zeile).
      const second = runAlert({ level: 'info', message: 'erledigt: Backup wieder frisch' });
      expect(second).toBe('');
    },
  );
});
