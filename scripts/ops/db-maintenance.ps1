param(
  # Datenordner (Tests/andere Hosts koennen ihn ueberschreiben).
  [string]$Data = 'C:\ProgramData\Nexus',
  # Nur berichten (Groesse/Bloat), kein VACUUM.
  [switch]$DryRun
)

$ErrorActionPreference = 'SilentlyContinue'

# Monatliche DB-Wartung:
#   VACUUM (ANALYZE) auf der Live-DB, danach Groesse/Zeilen je Kerntabelle und
#   ein Bloat-Hinweis (einfache Heuristik ueber tote Tupel).
# Kein Restart, kein erzwungenes Locking: VACUUM laeuft online, ohne andere
# Verbindungen zu blockieren. Bei Fehler wird alarmiert, der Stack bleibt
# unberuehrt (kein Stop/Start in diesem Skript).

$data = $Data
$log = Join-Path $data 'db-maintenance.log'
$alert = Join-Path $data 'alert.ps1'
$nativeEnv = Join-Path $data 'native\config\native.env'
$pgBin = Join-Path $data 'native\bin\postgres\17.12\pgsql\bin'
$psql = Join-Path $pgBin 'psql.exe'
$pgHost = '127.0.0.1'
$pgPort = '55432'
$pgUser = 'nexus'
$pgDatabase = 'nexus'

# Kerntabellen fuer Groesse/Zeilen/Bloat (nur diese, keine freie Eingabe).
$CORE_TABLES = @('users', 'conversations', 'messages', 'attachments', 'calls', 'audit_log')

# Bloat-Heuristik: tote Tupel > 20 % und > 1000 absolute (kleine Tabellen
# brauchen kein VACUUM). Bewusst konservativ und nur ein Hinweis.
$BLOAT_DEAD_RATIO = 0.2
$BLOAT_DEAD_MIN = 1000

function Write-Log([string]$msg) {
  Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg)
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt 1MB)) {
    Move-Item -Path $log -Destination "$log.1" -Force
  }
}

function Fail([string]$msg) {
  Write-Log "FEHLER: $msg"
  if (-not $DryRun -and (Test-Path $alert)) {
    & $alert -Title 'Nexus DB-Wartung fehlgeschlagen' -Message $msg -Level 'error' -Tag 'db' -Key 'db-maintenance' -Data $data | Out-Null
  }
  exit 1
}

function Read-NativeEnv([string]$key) {
  if (-not (Test-Path $nativeEnv)) { return $null }
  $line = Get-Content $nativeEnv | Where-Object { $_ -match "^$([regex]::Escape($key))=" } | Select-Object -First 1
  if (-not $line) { return $null }
  $value = ($line -split '=', 2)[1].Trim()
  if ($value.Length -ge 2 -and $value.StartsWith('"') -and $value.EndsWith('"')) {
    $value = $value.Substring(1, $value.Length - 2)
  }
  return $value
}

function Invoke-Sql([string]$sql) {
  $raw = @(& $psql -h $pgHost -p $pgPort -U $pgUser -d $pgDatabase -tA -F '|' -w -v ON_ERROR_STOP=1 -c $sql 2>&1)
  return [pscustomobject]@{ ExitCode = $LASTEXITCODE; Output = (@($raw) | Out-String).Trim() }
}

Write-Log ("START DB-Wartung (DryRun={0})" -f [bool]$DryRun)

# Ohne Native-Installation (kein `native/`-Baum) gibt es nichts zu warten –
# das ist kein Fehler und darf keinen Alarm auslösen. Fehlt psql innerhalb
# einer vorhandenen Installation, ist das dagegen ein echter Fehler.
$nativeRoot = Join-Path $data 'native'
if (-not (Test-Path $nativeRoot)) {
  Write-Log "Keine Native-Installation ($nativeRoot fehlt); DB-Wartung uebersprungen"
  exit 0
}
if (-not (Test-Path $psql)) { Fail "psql fehlt: $psql" }
$pgPassword = Read-NativeEnv 'POSTGRES_PASSWORD'
if (-not $pgPassword) { Fail 'POSTGRES_PASSWORD fehlt in native.env' }
$envPort = Read-NativeEnv 'POSTGRES_PORT'
if ($envPort -match '^\d+$') { $pgPort = $envPort }
$env:PGPASSWORD = $pgPassword

try {
  $probe = Invoke-Sql 'select 1'
  if ($probe.ExitCode -ne 0) {
    # Gestoppter Stack ist kein Wartungsfehler: nur Hinweis, kein Alarm.
    Write-Log 'Datenbank nicht erreichbar; Wartung uebersprungen (Stack gestoppt?)'
    Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
    exit 0
  }

  if ($DryRun) {
    Write-Log 'DRYRUN: VACUUM (ANALYZE) wuerde ausgefuehrt'
  } else {
    $vacuum = Invoke-Sql 'VACUUM (ANALYZE)'
    if ($vacuum.ExitCode -ne 0) { Fail "VACUUM (ANALYZE) fehlgeschlagen (exit $($vacuum.ExitCode)): $($vacuum.Output)" }
    Write-Log 'VACUUM (ANALYZE) ok'
  }

  # Groesse + Zeilen je Kerntabelle (pg_total_relation_size inkl. Indexe).
  # Zeilen kommen aus pg_stat_user_tables (nach VACUUM ANALYZE aktuell) –
  # bewusst kein `count(*)` auf grossen Tabellen.
  $tables = ($CORE_TABLES | ForEach-Object { "'" + ($_ -replace "'", "''") + "'" }) -join ', '
  $statsSql = @"
SELECT c.relname,
       pg_total_relation_size(c.oid),
       coalesce(s.n_live_tup, 0)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname IN ($tables)
ORDER BY 2 DESC
"@
  $stats = Invoke-Sql $statsSql
  if ($stats.ExitCode -ne 0) { Fail "Tabellenstatistik fehlgeschlagen: $($stats.Output)" }
  foreach ($line in ($stats.Output -split "`n")) {
    $trimmed = $line.Trim()
    if (-not $trimmed) { continue }
    $parts = $trimmed -split '\|'
    if ($parts.Count -lt 3) { continue }
    $name = $parts[0]
    $bytes = 0L
    [void][long]::TryParse($parts[1], [ref]$bytes)
    $rows = $parts[2]
    $mb = [math]::Round($bytes / 1MB, 2)
    Write-Log ("Tabelle {0}: {1} Zeilen, {2} MiB" -f $name, $rows, $mb)
  }

  # Bloat-Hinweis: tote Tupel aus pg_stat_user_tables.
  $bloatSql = @"
SELECT relname, n_live_tup, n_dead_tup,
       CASE WHEN (n_live_tup + n_dead_tup) > 0
            THEN round(100.0 * n_dead_tup / (n_live_tup + n_dead_tup), 1)
            ELSE 0 END
FROM pg_stat_user_tables
WHERE relname IN ($tables)
ORDER BY n_dead_tup DESC
"@
  $bloat = Invoke-Sql $bloatSql
  if ($bloat.ExitCode -ne 0) {
    Write-Log "Bloat-Pruefung uebersprungen: $($bloat.Output)"
  } else {
    $hints = New-Object System.Collections.ArrayList
    foreach ($line in ($bloat.Output -split "`n")) {
      $trimmed = $line.Trim()
      if (-not $trimmed) { continue }
      $parts = $trimmed -split '\|'
      if ($parts.Count -lt 4) { continue }
      $name = $parts[0]
      $live = [long]0
      $dead = [long]0
      $ratio = [double]0
      [void][long]::TryParse($parts[1], [ref]$live)
      [void][long]::TryParse($parts[2], [ref]$dead)
      [void][double]::TryParse($parts[3], [ref]$ratio)
      if ($dead -le 0) { continue }
      $share = $ratio / 100.0
      $flagged = $dead -ge $BLOAT_DEAD_MIN -and $share -ge $BLOAT_DEAD_RATIO
      Write-Log ("Bloat {0}: live={1} dead={2} ({3} %){4}" -f `
          $name, $live, $dead, $ratio, $(if ($flagged) { ' HINWEIS' } else { '' }))
      if ($flagged) { [void]$hints.Add(("{0}={1}% tot" -f $name, $ratio)) }
    }
    if ($hints.Count -gt 0) {
      Write-Log ("Bloat-Hinweis: " + ($hints -join ', ') + ' - beobachten; VACUUM FULL nur manuell in Wartungsfenster.')
    } else {
      Write-Log 'Bloat-Hinweis: unauffaellig'
    }
  }

  Write-Log 'ERGEBNIS: ok'
  Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
  exit 0
} catch {
  Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
  Fail "Unerwarteter Fehler: $($_.Exception.Message)"
}
