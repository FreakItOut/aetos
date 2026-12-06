/**
 * Eskalationsstufen der Ops-Alarmierung (`scripts/ops/alert.ps1`).
 *
 * Der Test kopiert das versionierte Skript in ein temporäres Datenverzeichnis
 * und prüft die Stufen sofort → 30 Min → 3 h → 12 h → täglich, die
 * unterdrückte Wiederholung innerhalb einer Stufe sowie die
 * „erledigt“-Meldung mit gelöschtem State.
 *
 * Wichtig für CI: Es wird **ein einziger** PowerShell-Prozess gestartet.
 * Ein Treiber-Skript führt alle Szenarien nacheinander aus und schreibt je Fall
 * den neuen Log-Abschnitt + State in eine Ergebnis-Datei. `exit` innerhalb
 * einer per `&` aufgerufenen `.ps1` beendet nur diese Skript-Ausführung, nicht
 * die Host-Session — deshalb überlebt der Treiber alle `alert.ps1`-Aufrufe.
 * (Vorher: 9 Prozessstarts; auf dem Windows-Runner zu teuer.)
 *
 * Läuft nur unter Windows mit Windows PowerShell; sonst `skip`.
 */

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
 * Ein einzelner PowerShell-Start führt alle Fälle aus; das liegt auch auf
 * langsamen Runnern deutlich unter dem Deckel. Der Wert bleibt großzügig,
 * weil er Hook (Treiber-Lauf) und Tests abdeckt.
 */
const TEST_TIMEOUT_MS = 120_000;

/**
 * Treiber-Skript: führt die Fälle in EINEM Prozess aus.
 *
 * Erwartet eine Plan-JSON mit Pfaden und Fällen; schreibt je Fall
 * `{ name, exitCode, log, stateAfter }` in die Ergebnis-JSON. Die Log-Ausgabe
 * wird als Byte-Delta gelesen — identisch zur früheren `runAlert()`-Semantik.
 */
const DRIVER_PS1 = `
$ErrorActionPreference = 'Stop'

# Plan-Pfad über eine Umgebungsvariable: Argumente mit Leerzeichen (Temp-Ordner,
# Projektpfad) überstehen spawnSync unter Windows nicht zuverlässig.
$Plan = $env:NEXUS_ESCALATION_PLAN
if (-not $Plan) { throw 'NEXUS_ESCALATION_PLAN fehlt.' }

$plan = ConvertFrom-Json -InputObject ([System.IO.File]::ReadAllText($Plan))
if ($null -eq $plan -or $null -eq $plan.PSObject.Properties['cases']) {
  throw "Plan '$Plan' konnte nicht als Objekt gelesen werden."
}

$alert = [string]$plan.alert
$data = [string]$plan.data
$statePath = [string]$plan.statePath
$logPath = [string]$plan.logPath
$resultsPath = [string]$plan.resultsPath

$utf8 = New-Object System.Text.UTF8Encoding($false)
$results = New-Object System.Collections.ArrayList

foreach ($case in $plan.cases) {
  $name = [string]$case.name

  if ($case.resetState) {
    if (Test-Path $statePath) { Remove-Item -Path $statePath -Force }
  } elseif ($null -ne $case.state) {
    $stateJson = $case.state | ConvertTo-Json -Depth 6 -Compress
    [System.IO.File]::WriteAllText($statePath, $stateJson, $utf8)
  }

  $before = 0
  if (Test-Path $logPath) { $before = (Get-Item $logPath).Length }

  $alertParams = @{
    Title   = [string]$case.title
    Message = [string]$case.message
    Level   = [string]$case.level
    Tag     = [string]$case.tag
    Key     = [string]$case.key
    Data    = $data
  }

  # Zuruecksetzen, damit der Exit-Code dieses Falls eindeutig ist.
  $global:LASTEXITCODE = 0
  & $alert @alertParams | Out-Null
  $code = $LASTEXITCODE

  $delta = ''
  if (Test-Path $logPath) {
    $bytes = [System.IO.File]::ReadAllBytes($logPath)
    if ($bytes.Length -gt $before) {
      $delta = [System.Text.Encoding]::UTF8.GetString($bytes, $before, $bytes.Length - $before)
    }
  }

  $stateAfter = ''
  if (Test-Path $statePath) { $stateAfter = [System.IO.File]::ReadAllText($statePath) }

  [void]$results.Add([pscustomobject]@{
    name       = $name
    exitCode   = [int]$code
    log        = $delta
    stateAfter = $stateAfter
  })
}

$json = ConvertTo-Json -InputObject @($results.ToArray()) -Depth 6
[System.IO.File]::WriteAllText($resultsPath, $json, $utf8)
Write-Output 'DRIVER-OK'
`;

interface EscalationStateEntry {
  level: number;
  firstAt: string;
  lastAt: string;
}

interface PlanCase {
  name: string;
  resetState: boolean;
  state: Record<string, EscalationStateEntry> | null;
  level: string;
  message: string;
  title: string;
  tag: string;
  key: string;
}

interface CaseResult {
  name: string;
  exitCode: number;
  log: string;
  stateAfter: string;
}

const DEFAULT_TITLE = 'Nexus: Backup zu alt';
const DEFAULT_MESSAGE = 'Neuestes Backup 40 h alt';
const DEFAULT_KEY = 'backup-age';

function isoMinutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function state(
  level: number,
  firstAt: string,
  lastAt: string,
): Record<string, EscalationStateEntry> {
  return { [DEFAULT_KEY]: { level, firstAt, lastAt } };
}

function alertCase(
  name: string,
  overrides: Partial<PlanCase> = {},
): PlanCase {
  return {
    name,
    resetState: false,
    state: null,
    level: 'warn',
    message: DEFAULT_MESSAGE,
    title: DEFAULT_TITLE,
    tag: 'watchdog',
    key: DEFAULT_KEY,
    ...overrides,
  };
}

let work = '';
let results = new Map<string, CaseResult>();

describeIfWindows('Ops-Eskalation (alert.ps1)', { timeout: TEST_TIMEOUT_MS }, () => {
  beforeAll(() => {
    work = mkdtempSync(path.join(tmpdir(), 'nexus-escalation-'));
    const logPath = path.join(work, 'alert.log');
    const statePath = path.join(work, 'alert-state.json');
    const planPath = path.join(work, 'plan.json');
    const resultsPath = path.join(work, 'results.json');

    copyFileSync(ALERT_PS1, path.join(work, 'alert.ps1'));
    writeFileSync(
      path.join(work, 'alert.json'),
      JSON.stringify({ enabled: false, throttleMinutes: 30 }),
      'utf8',
    );

    // Reihenfolge ist Teil des Vertrags: die Fälle teilen sich Data-Verzeichnis
    // und Drossel-Historie (alert-last.json), genau wie zuvor bei Einzelstarts.
    const cases: PlanCase[] = [
      // 1) Sofort ohne State.
      alertCase('immediate', { resetState: true }),
      // 2) Gleiche Stufe direkt danach: unterdrückt.
      alertCase('repeat'),
      // 3) 31 Minuten offen: Stufe "30 Min".
      alertCase('thirty-minutes', { state: state(0, isoMinutesAgo(31), isoMinutesAgo(31)) }),
      // 4) 3,5 Stunden offen: Stufe "3h".
      alertCase('three-hours', { state: state(1, isoMinutesAgo(210), isoMinutesAgo(31)) }),
      // 5) 13 Stunden offen: Stufe "12h".
      alertCase('twelve-hours', { state: state(2, isoMinutesAgo(780), isoMinutesAgo(210)) }),
      // 6) Höchste Stufe, letzte Meldung vor 2 h: unterdrückt (1×/Tag).
      alertCase('daily-suppressed', { state: state(4, isoMinutesAgo(1500), isoMinutesAgo(120)) }),
      // 7) Höchste Stufe, letzte Meldung vor 25 h: wieder fällig ("1 Tag").
      alertCase('daily-due', { state: state(4, isoMinutesAgo(1500), isoMinutesAgo(1500)) }),
      // 8) "erledigt" bei offener Störung: genau eine Meldung + leerer State.
      alertCase('resolved-first', {
        state: state(1, isoMinutesAgo(60), isoMinutesAgo(10)),
        level: 'info',
        message: 'erledigt: Backup wieder frisch',
      }),
      // 9) Zweite Meldung ohne offene Störung: still (keine neue Zeile).
      alertCase('resolved-second', {
        level: 'info',
        message: 'erledigt: Backup wieder frisch',
      }),
    ];

    writeFileSync(
      planPath,
      JSON.stringify({
        alert: path.join(work, 'alert.ps1'),
        data: work,
        statePath,
        logPath,
        resultsPath,
        cases,
      }),
      'utf8',
    );
    writeFileSync(path.join(work, 'driver.ps1'), DRIVER_PS1, 'utf8');

    const run = spawnSync(
      SHELL as string,
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(work, 'driver.ps1'),
      ],
      {
        encoding: 'utf8',
        timeout: TEST_TIMEOUT_MS - 5_000,
        env: { ...process.env, NEXUS_ESCALATION_PLAN: planPath },
      },
    );

    expect(run.status, `${run.stdout ?? ''}\n${run.stderr ?? ''}`).toBe(0);
    expect(existsSync(resultsPath)).toBe(true);

    const parsed = JSON.parse(
      readFileSync(resultsPath, 'utf8').replace(/^\uFEFF/, ''),
    ) as CaseResult[];
    results = new Map(parsed.map((entry) => [entry.name, entry]));
    for (const entry of parsed) {
      expect(entry.exitCode, `alert.ps1 Exit-Code in Fall "${entry.name}"`).toBe(0);
    }
  }, TEST_TIMEOUT_MS);

  afterAll(() => {
    if (work !== '') rmSync(work, { recursive: true, force: true });
  });

  function logFor(name: string): string {
    const entry = results.get(name);
    expect(entry, `Fall "${name}" fehlt im Treiber-Ergebnis`).toBeDefined();
    return entry?.log ?? '';
  }

  it(
    'sendet sofort, unterdrückt Wiederholungen und steigt dann 30 Min → 3 h → 12 h → täglich',
    { timeout: TEST_TIMEOUT_MS },
    () => {
      expect(logFor('immediate')).toContain('warn | Nexus: Backup zu alt');
      expect(logFor('repeat')).toContain('unterdrueckt');
      expect(logFor('thirty-minutes')).toContain('[30 Min] Nexus: Backup zu alt');
      expect(logFor('three-hours')).toContain('[3h] Nexus: Backup zu alt');
      expect(logFor('twelve-hours')).toContain('[12h] Nexus: Backup zu alt');
      expect(logFor('daily-suppressed')).toContain('unterdrueckt');
      expect(logFor('daily-due')).toContain('[1 Tag] Nexus: Backup zu alt');
    },
  );

  it(
    'meldet "erledigt" genau einmal und löscht den State',
    { timeout: TEST_TIMEOUT_MS },
    () => {
      expect(logFor('resolved-first')).toContain('erledigt: Backup wieder frisch');
      const resolved = results.get('resolved-first');
      expect(resolved?.stateAfter.trim()).toBe('{}');

      // Zweite Meldung ohne offene Störung: still (keine neue Zeile).
      expect(logFor('resolved-second')).toBe('');
    },
  );
});
