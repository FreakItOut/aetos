/**
 * Aufbewahrungs-Auswahl (Grandfather-Father-Son) von `scripts/ops/retention.ps1`.
 *
 * Der Test lädt nur die reinen Auswahl-Funktionen (`-FunctionsOnly`) und ruft
 * sie im selben PowerShell-Prozess mehrfach auf. Es werden keine Dateien
 * gelöscht und keine Datenbank angefasst.
 *
 * Läuft nur unter Windows mit Windows PowerShell; sonst `skip`.
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');
const RETENTION_PS1 = path.join(ROOT, 'scripts/ops/retention.ps1');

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

// Unter Last (Turbo/Vitest startet viele Worker parallel auf dem Windows-Runner)
// braucht der PowerShell-Treiber teils deutlich länger als 55 s; großzügiger
// Deckel nur gegen echte Hänger, inhaltliche Assertions bleiben unverändert.
const TEST_TIMEOUT_MS = 180_000;

const DRIVER = `
$ErrorActionPreference = 'Stop'
. '${RETENTION_PS1.replace(/'/g, "''")}' -FunctionsOnly

function Make-Item([string]$id) {
  return [pscustomobject]@{
    Id        = $id
    Path      = "C:\\fake\\$id"
    Timestamp = (ConvertFrom-BackupId $id)
  }
}

function Plan([object[]]$items, [int]$daily = 7, [int]$weekly = 4, [int]$monthly = 12) {
  $plan = Get-GfsPlan -Items $items -Daily $daily -Weekly $weekly -Monthly $monthly
  return [pscustomobject]@{ keep = @($plan.KeepIds); delete = @($plan.DeleteIds) }
}

$result = [ordered]@{}

# 1) 20 taegliche Backups -> 7 taeglich + 4 woechentlich + 12 monatlich.
$daily = @()
for ($day = 1; $day -le 20; $day++) {
  $daily += Make-Item ("202606{0:D2}T020000Z" -f $day)
}
$result.twentyDaily = Plan $daily 7 4 12

# 2) Dieselbe Uhrzeit an mehreren Tagen: pro Tag gewinnt die neueste Zeit.
$sameDay = @(
  (Make-Item '20260601T020000Z'),
  (Make-Item '20260601T120000Z'),
  (Make-Item '20260601T220000Z')
)
$result.sameDay = Plan $sameDay 1 1 1

# 3) Jeden Tag eine Sicherung ueber 3 Monate: woechentlich/monatlich greifen.
$long = @()
$start = [datetime]::SpecifyKind([datetime]'2026-01-01T02:00:00', [System.DateTimeKind]::Utc)
for ($i = 0; $i -lt 90; $i++) {
  $long += Make-Item ($start.AddDays($i).ToString('yyyyMMddTHHmmssZ'))
}
$result.long = Plan $long 7 4 12

# 4) Off-site: 20 Archive, keep=14, monthly=12 -> neueste 14 plus Monatsneueste.
$offsite = @()
for ($i = 0; $i -lt 20; $i++) {
  $offsite += Make-Item ($start.AddDays($i * 5).ToString('yyyyMMddTHHmmssZ'))
}
$offPlan = Get-OffsitePlan -Items $offsite -Keep 14 -Monthly 12
$result.offsite = [pscustomobject]@{ keep = @($offPlan.KeepIds); delete = @($offPlan.DeleteIds) }

# 4b) Off-site-Zeitstempel aus dem Dateinamen (LastWriteTime ist unzuverlaessig).
$result.offsiteStamp = @(
  (Get-OffsiteTimestamp 'nexus-20260620T020000Z.tar.gz.enc' ([datetime]'2020-01-01')).ToString('yyyy-MM-dd'),
  (Get-OffsiteTimestamp 'fremd.tar.gz.enc' ([datetime]'2026-06-01T10:00:00Z')).ToString('yyyy-MM-dd')
)

# 5) Grenzfaelle: leer, ein Element, keep=0.
$result.empty = Plan @() 7 4 12
$result.single = Plan @((Make-Item '20260601T020000Z')) 7 4 12
$result.zero = Plan $daily 0 0 0

# 6) Woche/Monat: Montag als Wochenanfang.
$result.weekKeyMon = Get-RetentionWeekKey ([datetime]'2026-06-01T10:00:00Z')   # Montag
$result.weekKeySun = Get-RetentionWeekKey ([datetime]'2026-06-07T10:00:00Z')   # Sonntag

$result | ConvertTo-Json -Depth 6 -Compress
`;

interface PlanResult {
  keep: string[];
  delete: string[];
}

interface DriverResult {
  twentyDaily: PlanResult;
  sameDay: PlanResult;
  long: PlanResult;
  offsite: PlanResult;
  empty: PlanResult;
  single: PlanResult;
  zero: PlanResult;
  weekKeyMon: string;
  weekKeySun: string;
  offsiteStamp: string[];
}

function runDriver(): DriverResult {
  const run = spawnSync(
    SHELL as string,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', DRIVER],
    { encoding: 'utf8', timeout: TEST_TIMEOUT_MS - 5_000 },
  );
  const details = [
    `status=${String(run.status)}`,
    `signal=${String(run.signal)}`,
    `error=${run.error?.message ?? '—'}`,
  ].join(', ');
  expect(
    run.status,
    `Retention-Treiber fehlgeschlagen (${details}) – Timeout oder Prozessabbruch?\n${run.stdout ?? ''}\n${run.stderr ?? ''}`,
  ).toBe(0);
  const stdout = (run.stdout ?? '').replace(/^\uFEFF/, '').trim();
  return JSON.parse(stdout) as DriverResult;
}

describeIfWindows('Retention-Auswahl (GFS, retention.ps1)', { timeout: TEST_TIMEOUT_MS }, () => {
  const result = SHELL === null ? null : runDriver();

  it('behaelt bei 20 taeglichen Sicherungen 7+4+12 Buckets ohne Doppelzaehlung', () => {
    const plan = result?.twentyDaily;
    expect(plan).toBeDefined();
    if (plan === undefined) return;
    // Kein Backup doppelt, jede Id entweder behalten oder geloescht.
    const all = [...plan.keep, ...plan.delete];
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBe(20);
    // Die neueste Sicherung muss immer behalten werden.
    expect(plan.keep).toContain('20260620T020000Z');
    // 7 Tage + 4 Wochen + 12 Monate decken mehr als 7 ab, aber nicht alle 20.
    expect(plan.keep.length).toBeGreaterThanOrEqual(7);
    expect(plan.keep.length).toBeLessThan(20);
  });

  it('waehlt pro Tag nur die neueste Sicherung', () => {
    const plan = result?.sameDay;
    expect(plan).toBeDefined();
    if (plan === undefined) return;
    expect(plan.keep).toEqual(['20260601T220000Z']);
    expect(plan.delete.sort()).toEqual(['20260601T020000Z', '20260601T120000Z']);
  });

  it('haelt bei 90 Tagen alle 12 Monats-Buckets und je 4 Wochen', () => {
    const plan = result?.long;
    expect(plan).toBeDefined();
    if (plan === undefined) return;
    // Jan/Feb/Maerz ~ 3 Monate -> alle vorhandenen Monate behalten.
    const months = new Set(plan.keep.map((id) => id.slice(0, 6)));
    expect(months.size).toBeGreaterThanOrEqual(3);
    // Neueste Sicherung bleibt.
    expect(plan.keep).toContain('20260331T020000Z');
    expect(plan.delete.length).toBeGreaterThan(0);
  });

  it('respektiert keep fuer Off-site und ergaenzt Monatsarchive', () => {
    const plan = result?.offsite;
    expect(plan).toBeDefined();
    if (plan === undefined) return;
    const all = [...plan.keep, ...plan.delete];
    expect(new Set(all).size).toBe(all.length);
    expect(plan.keep.length).toBeGreaterThanOrEqual(14);
    const months = new Set(plan.keep.map((id) => id.slice(0, 6)));
    expect(months.size).toBeGreaterThanOrEqual(2);
  });

  it('behandelt leere Listen und keep=0 ohne Fehler', () => {
    expect(result?.empty.keep).toEqual([]);
    expect(result?.empty.delete).toEqual([]);
    expect(result?.single.keep).toEqual(['20260601T020000Z']);
    expect(result?.single.delete).toEqual([]);
    expect(result?.zero.keep).toEqual([]);
    expect(result?.zero.delete.length).toBe(20);
  });

  it('nutzt Montag als Wochenanfang', () => {
    expect(result?.weekKeyMon).toBe('2026-06-01');
    expect(result?.weekKeySun).toBe('2026-06-01');
  });

  it('liest den Off-site-Zeitstempel aus dem Dateinamen (Fallback Dateizeit)', () => {
    expect(result?.offsiteStamp).toEqual(['2026-06-20', '2026-06-01']);
  });

  it('liefert dieselbe Auswahl wie die Rust-Implementierung (Soll-Parität)', () => {
    const plan = result?.twentyDaily;
    expect(plan).toBeDefined();
    if (plan === undefined) return;
    // Die Rust-Seite (backup::gfs_selection) hält bei 20 täglichen Sicherungen
    // im Juni 2026 exakt diese 8 IDs. Weicht das Script ab, ist eine der beiden
    // Regel-Implementierungen gedriftet.
    const expected = [
      '20260620T020000Z',
      '20260619T020000Z',
      '20260618T020000Z',
      '20260617T020000Z',
      '20260616T020000Z',
      '20260615T020000Z',
      '20260614T020000Z',
      '20260607T020000Z',
    ];
    expect(plan.keep.slice().sort()).toEqual(expected.slice().sort());
  });
});
