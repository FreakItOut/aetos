/**
 * Ops-Skripte real ausführen (`-DryRun`) in einem temporären Datenordner.
 *
 * Geprüft wird die Ende-zu-Ende-Kette: PowerShell startet, das Skript liest
 * Konfiguration/Backups, schreibt sein Log und beendet mit Exit 0 – **ohne**
 * etwas zu löschen. Die Datenbank-Stufen laufen ins Leere (kein psql), was
 * ausdrücklich als "übersprungen" gilt.
 *
 * Läuft nur unter Windows mit Windows PowerShell; sonst `skip`.
 */

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');
const OPS = path.join(ROOT, 'scripts/ops');

function powershell(): string | null {
  if (process.platform !== 'win32') return null;
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'],
    { encoding: 'utf8' },
  );
  return result.status === 0 ? 'powershell.exe' : null;
}

const SHELL = powershell();
const describeIfWindows = SHELL === null ? describe.skip : describe;
const TIMEOUT_MS = 120_000;

function runScript(script: string, args: string[]): { status: number | null; output: string } {
  const result = spawnSync(
    SHELL as string,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
    { encoding: 'utf8', timeout: TIMEOUT_MS - 10_000 },
  );
  return {
    status: result.status,
    output: `${result.stdout ?? ''}\n${result.stderr ?? ''}`,
  };
}

function backupId(daysAgo: number): string {
  const date = new Date(Date.UTC(2026, 5, 20, 2, 0, 0));
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date.toISOString().replace(/[-:]/g, '').replace('.000', '');
}

let work = '';

describeIfWindows('Ops-Skripte – Dry-Run real', { timeout: TIMEOUT_MS }, () => {
  beforeAll(() => {
    work = mkdtempSync(path.join(tmpdir(), 'nexus-ops-dryrun-'));
    const backups = path.join(work, 'native', 'backups');
    mkdirSync(backups, { recursive: true });
    // 20 tägliche Sicherungen -> GFS muss etwas löschen dürfen (Dry-Run: nur loggen).
    for (let index = 0; index < 20; index += 1) {
      mkdirSync(path.join(backups, backupId(index)), { recursive: true });
    }
    mkdirSync(path.join(work, 'native', 'data', 'seaweed'), { recursive: true });
    writeFileSync(path.join(work, 'native', 'data', 'seaweed', '1.dat'), 'volumen');
  });

  afterAll(() => {
    if (work !== '') rmSync(work, { recursive: true, force: true });
  });

  it('Retention -DryRun: Exit 0, Log mit Plan, keine Löschung', () => {
    const result = runScript(path.join(OPS, 'retention.ps1'), ['-Data', work, '-DryRun']);
    expect(result.status, result.output).toBe(0);

    const log = readFileSync(path.join(work, 'retention.log'), 'utf8');
    expect(log).toContain('START Retention (DryRun=True)');
    expect(log).toContain('DRYRUN loeschen');
    expect(log).toContain('ERGEBNIS: dry-run');
    expect(log).toContain('20 gefunden');
  });

  it('Retention -DryRun: gelöschte IDs sind weiterhin vorhanden', () => {
    const root = path.join(work, 'native', 'backups');
    // 21 Ordner (20 + evtl. ein von der Logik behaltener) – Dry-Run löscht nie.
    const entries = readdirSync(root);
    expect(entries.length).toBe(20);
    for (let index = 0; index < 20; index += 1) {
      expect(existsSync(path.join(root, backupId(index)))).toBe(true);
    }
  });

  it('DB-Wartung -DryRun ohne Native-Installation: Exit 0, kein Alarm', () => {
    const bare = mkdtempSync(path.join(tmpdir(), 'nexus-ops-bare-'));
    try {
      const result = runScript(path.join(OPS, 'db-maintenance.ps1'), ['-Data', bare, '-DryRun']);
      expect(result.status, result.output).toBe(0);
      const log = readFileSync(path.join(bare, 'db-maintenance.log'), 'utf8');
      expect(log).toContain('START DB-Wartung (DryRun=True)');
      expect(log).toContain('Keine Native-Installation');
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it('DB-Wartung: fehlendes psql in vorhandener Installation ist ein Fehler', () => {
    const installed = mkdtempSync(path.join(tmpdir(), 'nexus-ops-inst-'));
    try {
      mkdirSync(path.join(installed, 'native'), { recursive: true });
      const result = runScript(path.join(OPS, 'db-maintenance.ps1'), [
        '-Data',
        installed,
        '-DryRun',
      ]);
      expect(result.status, result.output).toBe(1);
      const log = readFileSync(path.join(installed, 'db-maintenance.log'), 'utf8');
      expect(log).toContain('FEHLER: psql fehlt');
      // Stack bleibt unberuehrt: das Skript startet/stoppt nichts.
      expect(log).not.toContain('Neustart');
    } finally {
      rmSync(installed, { recursive: true, force: true });
    }
  });

  it('Speicher-Bericht -DryRun: Exit 0, gibt Bericht aus, schreibt keine Datei', () => {
    const result = runScript(path.join(OPS, 'storage-report.ps1'), ['-Data', work, '-DryRun']);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('Nexus Dateispeicher-Bericht');
    expect(result.output).toContain('native');
    // Dry-Run schreibt den Bericht nicht.
    expect(existsSync(path.join(work, 'storage-report.txt'))).toBe(false);
    const log = readFileSync(path.join(work, 'storage-report.log'), 'utf8');
    expect(log).toContain('DRYRUN: Bericht wird angezeigt');
  });
});
