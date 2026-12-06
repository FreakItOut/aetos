param(
  # Datenordner (Tests/andere Hosts koennen ihn ueberschreiben).
  [string]$Data = 'C:\ProgramData\Nexus',
  # Nur berichten, nichts loeschen (auch keine DB-Zeilen).
  [switch]$DryRun,
  # Nur die Auswahl-Funktionen laden, keinen Lauf starten. Fuer Tests:
  #   . .\retention.ps1 -FunctionsOnly
  [switch]$FunctionsOnly
)

$ErrorActionPreference = 'SilentlyContinue'

# ── Regeln ───────────────────────────────────────────────────────────────
# Grandfather-Father-Son: pro Tag/Woche/Monat bleibt die jeweils neueste
# Sicherung. Die Zahlen sind die Anzahl der Buckets, nicht der Dateien.
$DAILY_KEEP = 7
$WEEKLY_KEEP = 4
$MONTHLY_KEEP = 12
# Off-site: die bestehende `keep`-Logik bleibt, zusaetzlich ein Monatsarchiv.
$OFFSITE_DEFAULT_KEEP = 14
$OFFSITE_MONTHLY_KEEP = 12
# Audit-Log und Anrufhistorie: 12 Monate.
$DB_RETENTION = '12 months'

# ── Auswahl-Logik (rein funktional, ohne Datei-/DB-Zugriff) ──────────────

# Montag der Kalenderwoche als sortierbarer Schluessel (ISO-naeher als
# GetWeekOfYear, weil Jahresgrenzen keine Rolle spielen).
function Get-RetentionWeekKey([datetime]$Value) {
  $offset = (([int]$Value.DayOfWeek) + 6) % 7   # Montag = 0
  return $Value.AddDays(-$offset).ToString('yyyy-MM-dd')
}

# Je Bucket (Tag/Woche/Monat) die neueste Sicherung; die neuesten `Count`
# Buckets gewinnen.
function Select-BucketNewest {
  param(
    [object[]]$Items,
    [scriptblock]$Key,
    [int]$Count
  )
  if ($Count -le 0 -or $Items.Count -eq 0) { return @() }
  $buckets = @{}
  foreach ($item in $Items) {
    $bucket = [string](& $Key $item)
    if (-not $buckets.ContainsKey($bucket)) {
      $buckets[$bucket] = $item
    } elseif ($item.Timestamp -gt $buckets[$bucket].Timestamp) {
      $buckets[$bucket] = $item
    }
  }
  $selected = @()
  $keys = @($buckets.Keys | Sort-Object -Descending)
  foreach ($bucketKey in ($keys | Select-Object -First $Count)) {
    $selected += $buckets[$bucketKey]
  }
  return $selected
}

function New-RetentionPlan {
  param([object[]]$Items, [object[]]$KeepItems)
  $keepIds = @{}
  foreach ($item in $KeepItems) { $keepIds[[string]$item.Id] = $true }
  $keep = @($Items | Where-Object { $keepIds.ContainsKey([string]$_.Id) })
  $delete = @($Items | Where-Object { -not $keepIds.ContainsKey([string]$_.Id) })
  return [pscustomobject]@{
    KeepIds   = @($keep | ForEach-Object { [string]$_.Id })
    DeleteIds = @($delete | ForEach-Object { [string]$_.Id })
    Keep      = $keep
    Delete    = $delete
  }
}

# Lokale Backups: 7 taeglich / 4 woechentlich / 12 monatlich.
# `Items` sind Objekte mit Id (Backup-Zeitstempel) und Timestamp (UTC).
function Get-GfsPlan {
  param(
    [object[]]$Items = @(),
    [int]$Daily = 7,
    [int]$Weekly = 4,
    [int]$Monthly = 12
  )
  $sorted = @($Items | Sort-Object -Property Timestamp -Descending)
  $selected = New-Object System.Collections.ArrayList
  $seen = @{}
  $dailyItems = Select-BucketNewest -Items $sorted -Key { param($i) $i.Timestamp.ToString('yyyy-MM-dd') } -Count $Daily
  $weeklyItems = Select-BucketNewest -Items $sorted -Key { param($i) Get-RetentionWeekKey $i.Timestamp } -Count $Weekly
  $monthlyItems = Select-BucketNewest -Items $sorted -Key { param($i) $i.Timestamp.ToString('yyyy-MM') } -Count $Monthly
  foreach ($item in @($dailyItems) + @($weeklyItems) + @($monthlyItems)) {
    if ($null -eq $item) { continue }
    $id = [string]$item.Id
    if ($seen.ContainsKey($id)) { continue }
    $seen[$id] = $true
    [void]$selected.Add($item)
  }
  return New-RetentionPlan -Items $sorted -KeepItems @($selected)
}

# Off-site-Archive: die neuesten `Keep` (bestehende Regel) plus je Monat das
# neueste Archiv der letzten `Monthly` Monate.
function Get-OffsitePlan {
  param(
    [object[]]$Items = @(),
    [int]$Keep = 14,
    [int]$Monthly = 12
  )
  $sorted = @($Items | Sort-Object -Property Timestamp -Descending)
  # Lokale Variablennamen bewusst nicht `$keep`/`$monthly`: PowerShell ist
  # case-insensitiv und wuerde die Parameter ueberschreiben.
  $selected = New-Object System.Collections.ArrayList
  $seen = @{}
  $flatItems = @($sorted | Select-Object -First ([Math]::Max(0, $Keep)))
  $monthlyItems = Select-BucketNewest -Items $sorted -Key { param($i) $i.Timestamp.ToString('yyyy-MM') } -Count $Monthly
  foreach ($item in @($flatItems) + @($monthlyItems)) {
    if ($null -eq $item) { continue }
    $id = [string]$item.Id
    if ($seen.ContainsKey($id)) { continue }
    $seen[$id] = $true
    [void]$selected.Add($item)
  }
  return New-RetentionPlan -Items $sorted -KeepItems @($selected)
}

# Backup-IDs sind UTC-Zeitstempel (YYYYMMDDTHHMMSSZ); alles andere ist keine
# Nexus-Sicherung und wird nicht angefasst.
function ConvertFrom-BackupId([string]$Id) {
  if ($Id -notmatch '^\d{8}T\d{6}Z$') { return $null }
  try {
    return [datetime]::ParseExact(
      $Id, 'yyyyMMddTHHmmssZ',
      [Globalization.CultureInfo]::InvariantCulture,
      [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal)
  } catch {
    return $null
  }
}

# Zeitstempel aus einem Off-site-Dateinamen (`nexus-<stamp>.tar.gz.enc`).
# Fallback ist die Dateiaenderungszeit (fuer fremd benannte Archive).
function Get-OffsiteTimestamp([string]$Name, [datetime]$LastWriteTime) {
  if ($Name -match '^nexus-(\d{8}T\d{6}Z)\.tar\.gz\.enc$') {
    $stamp = ConvertFrom-BackupId $matches[1]
    if ($null -ne $stamp) { return $stamp }
  }
  return $LastWriteTime.ToUniversalTime()
}

# Nur Tests/Diagnose: Plan als JSON ausgeben (keine Seiteneffekte).
function ConvertTo-PlanJson($Plan) {
  return ([pscustomobject]@{
      KeepIds   = @($Plan.KeepIds)
      DeleteIds = @($Plan.DeleteIds)
    } | ConvertTo-Json -Compress -Depth 4)
}

if ($FunctionsOnly) { return }

# ── Lauf ─────────────────────────────────────────────────────────────────
$data = $Data
$log = Join-Path $data 'retention.log'
$alert = Join-Path $data 'alert.ps1'
$backupRoot = Join-Path $data 'native\backups'
$offsiteConfigPath = Join-Path $data 'offsite.json'
$settingsPath = Join-Path $data 'manager-settings.json'
$nativeEnv = Join-Path $data 'native\config\native.env'
$pgBin = Join-Path $data 'native\bin\postgres\17.12\pgsql\bin'
$psql = Join-Path $pgBin 'psql.exe'
$pgHost = '127.0.0.1'
$pgPort = '55432'
$pgUser = 'nexus'
$pgDatabase = 'nexus'

function Write-Log([string]$msg) {
  if (-not (Test-Path $data)) { New-Item -ItemType Directory -Path $data -Force | Out-Null }
  Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg)
}

# Alarm nur im echten Lauf (DryRun berichtet ausschliesslich).
function Send-Alert([string]$title, [string]$message, [string]$level = 'warn', [string]$key = '') {
  if ($DryRun) {
    Write-Log "DRYRUN [$level] [$key] $title :: $message"
    return
  }
  if (Test-Path $alert) {
    & $alert -Title $title -Message $message -Level $level -Tag 'retention' -Key $key -Data $data | Out-Null
  }
}

# Offener Alarm fuer diesen Schluessel? Nur dann "erledigt" melden, sonst
# entstuende bei jedem erfolgreichen Lauf eine unnoetige Info-Meldung.
function Test-OpenAlert([string]$key) {
  $statePath = Join-Path $data 'alert-state.json'
  if (-not (Test-Path $statePath)) { return $false }
  try {
    $parsed = Get-Content $statePath -Raw | ConvertFrom-Json
    if ($null -eq $parsed) { return $false }
    return ($null -ne $parsed.PSObject.Properties[$key])
  } catch {
    return $false
  }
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

if ((Test-Path $log) -and ((Get-Item $log).Length -gt 1MB)) {
  Move-Item -Path $log -Destination "$log.1" -Force
}

Write-Log ("START Retention (DryRun={0})" -f [bool]$DryRun)

$errors = New-Object System.Collections.ArrayList
$summary = New-Object System.Collections.ArrayList

# Tages-Regel kann aus manager-settings.json angehoben werden (keep > 7).
$dailyKeep = $DAILY_KEEP
if (Test-Path $settingsPath) {
  try {
    $settings = Get-Content $settingsPath -Raw | ConvertFrom-Json
    $configured = [int]$settings.backupSchedule.keep
    if ($configured -gt $dailyKeep) { $dailyKeep = $configured }
  } catch {
    Write-Log "WARNUNG: manager-settings.json nicht lesbar ($($_.Exception.Message)); nutze $DAILY_KEEP taeglich"
  }
}

# 1) Lokale Backups (GFS).
try {
  if (-not (Test-Path $backupRoot)) {
    Write-Log "Lokale Backups: Ordner fehlt ($backupRoot); uebersprungen"
    [void]$summary.Add('lokal:0/0')
  } else {
    $items = @()
    foreach ($dir in (Get-ChildItem $backupRoot -Directory -ErrorAction SilentlyContinue)) {
      $stamp = ConvertFrom-BackupId $dir.Name
      if ($null -eq $stamp) {
        Write-Log "Ignoriere fremden Ordner: $($dir.Name)"
        continue
      }
      $items += [pscustomobject]@{
        Id        = [string]$dir.Name
        Path      = [string]$dir.FullName
        Timestamp = $stamp
      }
    }
    $plan = Get-GfsPlan -Items $items -Daily $dailyKeep -Weekly $WEEKLY_KEEP -Monthly $MONTHLY_KEEP
    Write-Log ("Lokale Backups: {0} gefunden, {1} behalten, {2} loeschen (daily={3} weekly={4} monthly={5})" -f `
        $items.Count, $plan.KeepIds.Count, $plan.DeleteIds.Count, $dailyKeep, $WEEKLY_KEEP, $MONTHLY_KEEP)
    foreach ($item in @($plan.Delete)) {
      if ($DryRun) {
        Write-Log "DRYRUN loeschen: $($item.Id)"
      } else {
        Remove-Item -LiteralPath $item.Path -Recurse -Force
        if (Test-Path $item.Path) {
          [void]$errors.Add("Lokales Backup $($item.Id) konnte nicht geloescht werden")
        } else {
          Write-Log "geloescht: $($item.Id)"
        }
      }
    }
    [void]$summary.Add(("lokal:{0}/{1}" -f $plan.KeepIds.Count, $items.Count))
  }
} catch {
  [void]$errors.Add("Lokale Retention: $($_.Exception.Message)")
}

# 2) Off-site-Archive (keep + Monatsarchiv).
try {
  if (-not (Test-Path $offsiteConfigPath)) {
    Write-Log 'Off-site: offsite.json fehlt; uebersprungen'
    [void]$summary.Add('offsite:0/0')
  } else {
    $config = Get-Content $offsiteConfigPath -Raw | ConvertFrom-Json
    $destination = [string]$config.destination
    if (-not $destination) { $destination = 'D:\Nexus-Backups' }
    $keep = $OFFSITE_DEFAULT_KEEP
    if ($config.keep) { $keep = [int]$config.keep }
    if (-not (Test-Path $destination)) {
      Write-Log "Off-site: Ziel fehlt ($destination); uebersprungen"
      [void]$summary.Add('offsite:0/0')
    } else {
      $archives = @()
      foreach ($file in (Get-ChildItem $destination -File -Filter 'nexus-*.tar.gz.enc' -ErrorAction SilentlyContinue)) {
        # Massgeblich ist der Zeitstempel IM Dateinamen (nexus-<stamp>.tar.gz.enc).
        # LastWriteTime taugt nicht: Kopieren/Mirroring kann alle Dateien auf
        # dieselbe Zeit setzen, dann waere die Reihenfolge beliebig.
        $archives += [pscustomobject]@{
          Id        = [string]$file.Name
          Path      = [string]$file.FullName
          Timestamp = (Get-OffsiteTimestamp $file.Name $file.LastWriteTime)
        }
      }
      $plan = Get-OffsitePlan -Items $archives -Keep $keep -Monthly $OFFSITE_MONTHLY_KEEP
      Write-Log ("Off-site: {0} gefunden, {1} behalten, {2} loeschen (keep={3} monthly={4})" -f `
          $archives.Count, $plan.KeepIds.Count, $plan.DeleteIds.Count, $keep, $OFFSITE_MONTHLY_KEEP)
      foreach ($item in @($plan.Delete)) {
        if ($DryRun) {
          Write-Log "DRYRUN loeschen: $($item.Id)"
        } else {
          Remove-Item -LiteralPath $item.Path -Force
          Remove-Item -LiteralPath ("{0}.sha256" -f $item.Path) -Force
          if (Test-Path $item.Path) {
            [void]$errors.Add("Off-site-Archiv $($item.Id) konnte nicht geloescht werden")
          } else {
            Write-Log "geloescht: $($item.Id)"
          }
        }
      }
      [void]$summary.Add(("offsite:{0}/{1}" -f $plan.KeepIds.Count, $archives.Count))
    }
  }
} catch {
  [void]$errors.Add("Off-site-Retention: $($_.Exception.Message)")
}

# 3) Datenbank: audit_log und Anrufhistorie aelter als 12 Monate.
try {
  $pgPassword = Read-NativeEnv 'POSTGRES_PASSWORD'
  if (-not (Test-Path $psql)) {
    Write-Log "DB-Retention: psql fehlt ($psql); uebersprungen"
    [void]$summary.Add('audit:uebersprungen')
    [void]$summary.Add('anrufe:uebersprungen')
  } elseif (-not $pgPassword) {
    Write-Log 'DB-Retention: POSTGRES_PASSWORD fehlt in native.env; uebersprungen'
    [void]$summary.Add('audit:uebersprungen')
    [void]$summary.Add('anrufe:uebersprungen')
  } else {
    $envPort = Read-NativeEnv 'POSTGRES_PORT'
    if ($envPort -match '^\d+$') { $pgPort = $envPort }
    $env:PGPASSWORD = $pgPassword
    # Erreichbarkeit zuerst: ein gestoppter Stack ist kein Retention-Fehler.
    $probe = @(& $psql -h $pgHost -p $pgPort -U $pgUser -d $pgDatabase -tA -w -v ON_ERROR_STOP=1 -c 'select 1' 2>&1)
    $probeCode = $LASTEXITCODE
    if ($probeCode -ne 0) {
      Write-Log "DB-Retention: Datenbank nicht erreichbar (exit $probeCode); uebersprungen"
      [void]$summary.Add('audit:db-aus')
      [void]$summary.Add('anrufe:db-aus')
    } else {
      $targets = @(
        @{ Name = 'audit_log'; Stmt = "DELETE FROM audit_log WHERE created_at < now() - interval '$DB_RETENTION'";
           Count = "SELECT count(*) FROM audit_log WHERE created_at < now() - interval '$DB_RETENTION'" },
        @{ Name = 'calls'; Stmt = "DELETE FROM calls WHERE started_at < now() - interval '$DB_RETENTION' AND state NOT IN ('ringing','active')";
           Count = "SELECT count(*) FROM calls WHERE started_at < now() - interval '$DB_RETENTION' AND state NOT IN ('ringing','active')" }
      )
      foreach ($target in $targets) {
        $sql = $target.Stmt
        if ($DryRun) { $sql = $target.Count }
        $raw = @(& $psql -h $pgHost -p $pgPort -U $pgUser -d $pgDatabase -tA -w -v ON_ERROR_STOP=1 -c $sql 2>&1)
        $code = $LASTEXITCODE
        $text = (@($raw) | Out-String).Trim()
        if ($code -ne 0) {
          Write-Log "DB-Retention $($target.Name) fehlgeschlagen (exit $code): $text"
          [void]$errors.Add("DB-Retention $($target.Name) fehlgeschlagen")
          [void]$summary.Add(("{0}:fehler" -f $target.Name))
          continue
        }
        $rows = 0
        if ($text -match '(\d+)\s*$') { $rows = [int]$matches[1] }
        if ($DryRun) {
          Write-Log "DRYRUN $($target.Name): $rows Zeilen aelter als 12 Monate"
          [void]$summary.Add(("{0}:dry {1}" -f $target.Name, $rows))
        } else {
          Write-Log "$($target.Name): $rows Zeilen aelter als 12 Monate geloescht"
          [void]$summary.Add(("{0}:{1} geloescht" -f $target.Name, $rows))
        }
      }
    }
    Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
  }
} catch {
  Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
  [void]$errors.Add("DB-Retention: $($_.Exception.Message)")
}

$summaryText = ($summary -join '; ')
if ($errors.Count -gt 0) {
  $message = ($errors -join '; ')
  Write-Log "ERGEBNIS: fehler - $message"
  Send-Alert 'Nexus Retention fehlgeschlagen' $message 'error' 'retention'
  exit 1
}

if ($DryRun) {
  Write-Log "ERGEBNIS: dry-run - $summaryText"
} else {
  Write-Log "ERGEBNIS: ok - $summaryText"
  if (Test-OpenAlert 'retention') {
    Send-Alert 'Nexus Retention fehlgeschlagen' 'erledigt: Retention wieder erfolgreich.' 'info' 'retention'
  }
}
exit 0
