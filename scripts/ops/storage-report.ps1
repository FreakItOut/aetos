param(
  # Datenordner (Tests/andere Hosts koennen ihn ueberschreiben).
  [string]$Data = 'C:\ProgramData\Nexus',
  # Nur berichten (dieses Skript loescht grundsaetzlich nichts; der Schalter
  # bleibt fuer einen einheitlichen Aufruf und fuer Tests).
  [switch]$DryRun
)

$ErrorActionPreference = 'SilentlyContinue'

# Woechentlicher Dateispeicher-Bericht. Es wird BERICHTET, nie geloescht.
#
# Quellen:
#   * Dateisystem: Volumes/Filer unter <Data>\native\data\seaweed
#     (SeaweedFS legt Objekt-Chunks in Volume-Dateien ab; die Verzeichnisgroesse
#     ist die belegte Speichermenge).
#   * Datenbank (optional): Anzahl/Groesse der Anhaenge, Top-10 und Anhaenge
#     ohne zugehoerige Nachricht. Ohne erreichbare DB bleibt der Bericht bei
#     den Dateisystem-Zahlen.

$data = $Data
$log = Join-Path $data 'storage-report.log'
$reportPath = Join-Path $data 'storage-report.txt'
$alert = Join-Path $data 'alert.ps1'
$seaweedDir = Join-Path $data 'native\data\seaweed'
$nativeEnv = Join-Path $data 'native\config\native.env'
$pgBin = Join-Path $data 'native\bin\postgres\17.12\pgsql\bin'
$psql = Join-Path $pgBin 'psql.exe'
$pgHost = '127.0.0.1'
$pgPort = '55432'
$pgUser = 'nexus'
$pgDatabase = 'nexus'

$TOP_COUNT = 10
$ORPHAN_LIMIT = 50

function Write-Log([string]$msg) {
  Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg)
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt 1MB)) {
    Move-Item -Path $log -Destination "$log.1" -Force
  }
}

function Fail([string]$msg) {
  Write-Log "FEHLER: $msg"
  if (-not $DryRun -and (Test-Path $alert)) {
    & $alert -Title 'Nexus Speicher-Bericht fehlgeschlagen' -Message $msg -Level 'error' -Tag 'storage' -Key 'storage-report' -Data $data | Out-Null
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

function Format-Bytes([long]$bytes) {
  if ($bytes -lt 1KB) { return "$bytes B" }
  if ($bytes -lt 1MB) { return ("{0:N1} KB" -f ($bytes / 1KB)) }
  if ($bytes -lt 1GB) { return ("{0:N1} MB" -f ($bytes / 1MB)) }
  return ("{0:N2} GB" -f ($bytes / 1GB))
}

function Add-Line([System.Collections.ArrayList]$lines, [string]$text = '') {
  [void]$lines.Add($text)
}

Write-Log ("START Speicher-Bericht (DryRun={0})" -f [bool]$DryRun)

try {
  $lines = New-Object System.Collections.ArrayList
  Add-Line $lines 'Nexus Dateispeicher-Bericht'
  Add-Line $lines ('=' * 30)
  Add-Line $lines ("Erstellt: {0}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))
  Add-Line $lines ("Datenordner: {0}" -f $data)
  Add-Line $lines ''

  # 1) Dateisystem: Volume-/Filer-Dateien von SeaweedFS.
  Add-Line $lines 'Dateisystem (native/data/seaweed)'
  Add-Line $lines ('-' * 30)
  if (-not (Test-Path $seaweedDir)) {
    Add-Line $lines "  Ordner fehlt: $seaweedDir"
    Write-Log 'Dateisystem: seaweed-Ordner fehlt'
  } else {
    $files = @(Get-ChildItem $seaweedDir -Recurse -File -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -notlike '.vid_stamp' -and $_.Name -notlike 'vol_dir.uuid' })
    $totalBytes = [long]0
    foreach ($file in $files) { $totalBytes += $file.Length }
    Add-Line $lines ("  Dateien: {0}" -f $files.Count)
    Add-Line $lines ("  Belegt:  {0}" -f (Format-Bytes $totalBytes))
    $topFiles = @($files | Sort-Object Length -Descending | Select-Object -First $TOP_COUNT)
    if ($topFiles.Count -gt 0) {
      Add-Line $lines ''
      Add-Line $lines '  Groesste Dateien (Volumes):'
      $rank = 0
      foreach ($file in $topFiles) {
        $rank += 1
        $relative = $file.FullName.Substring($seaweedDir.Length).TrimStart('\')
        Add-Line $lines ("    {0,2}. {1} - {2}" -f $rank, $relative, (Format-Bytes $file.Length))
      }
    }
    Write-Log ("Dateisystem: {0} Dateien, {1}" -f $files.Count, (Format-Bytes $totalBytes))
  }
  Add-Line $lines ''

  # 2) Datenbank: Anhaenge (Objekte), Top-10, Waisen.
  Add-Line $lines 'Objekte (Datenbank: attachments)'
  Add-Line $lines ('-' * 30)
  $pgPassword = Read-NativeEnv 'POSTGRES_PASSWORD'
  $dbOk = $false
  if (-not (Test-Path $psql)) {
    Add-Line $lines "  Datenbank nicht verfuegbar (psql fehlt: $psql)"
  } elseif (-not $pgPassword) {
    Add-Line $lines '  Datenbank nicht verfuegbar (POSTGRES_PASSWORD fehlt in native.env)'
  } else {
    $envPort = Read-NativeEnv 'POSTGRES_PORT'
    if ($envPort -match '^\d+$') { $pgPort = $envPort }
    $env:PGPASSWORD = $pgPassword
    $probe = Invoke-Sql 'select 1'
    if ($probe.ExitCode -ne 0) {
      Add-Line $lines '  Datenbank nicht erreichbar (Stack gestoppt?)'
    } else {
      $dbOk = $true
      $totals = Invoke-Sql 'SELECT count(*), coalesce(sum(total_bytes), 0) FROM attachments'
      if ($totals.ExitCode -eq 0 -and $totals.Output) {
        $parts = ($totals.Output -split "`n")[0].Trim() -split '\|'
        if ($parts.Count -ge 2) {
          $objects = [long]0
          $bytes = [long]0
          [void][long]::TryParse($parts[0], [ref]$objects)
          [void][long]::TryParse($parts[1], [ref]$bytes)
          Add-Line $lines ("  Objekte: {0}" -f $objects)
          Add-Line $lines ("  Groesse: {0}" -f (Format-Bytes $bytes))
          Write-Log ("Datenbank: {0} Anhaenge, {1}" -f $objects, (Format-Bytes $bytes))
        }
      } else {
        Add-Line $lines "  Uebersicht nicht lesbar: $($totals.Output)"
      }

      Add-Line $lines ''
      Add-Line $lines ("  Top {0} groesste Objekte:" -f $TOP_COUNT)
      $topSql = "SELECT id, total_bytes, status, created_at FROM attachments ORDER BY total_bytes DESC LIMIT $TOP_COUNT"
      $top = Invoke-Sql $topSql
      if ($top.ExitCode -eq 0) {
        $rank = 0
        foreach ($line in ($top.Output -split "`n")) {
          $trimmed = $line.Trim()
          if (-not $trimmed) { continue }
          $parts = $trimmed -split '\|'
          if ($parts.Count -lt 4) { continue }
          $rank += 1
          $size = [long]0
          [void][long]::TryParse($parts[1], [ref]$size)
          Add-Line $lines ("    {0,2}. {1} - {2} ({3}, {4})" -f $rank, $parts[0], (Format-Bytes $size), $parts[2], $parts[3])
        }
        if ($rank -eq 0) { Add-Line $lines '    (keine Anhaenge)' }
      } else {
        Add-Line $lines "  Top-Liste nicht lesbar: $($top.Output)"
      }

      Add-Line $lines ''
      Add-Line $lines '  Anhaenge ohne zugehoerige Nachricht (nur Bericht):'
      $orphanSql = @"
SELECT a.id, a.total_bytes, a.status, a.created_at
FROM attachments a
LEFT JOIN message_attachments ma ON ma.attachment_id = a.id
WHERE ma.attachment_id IS NULL
ORDER BY a.total_bytes DESC
LIMIT $ORPHAN_LIMIT
"@
      $orphans = Invoke-Sql $orphanSql
      if ($orphans.ExitCode -eq 0) {
        $count = 0
        $orphanBytes = [long]0
        foreach ($line in ($orphans.Output -split "`n")) {
          $trimmed = $line.Trim()
          if (-not $trimmed) { continue }
          $parts = $trimmed -split '\|'
          if ($parts.Count -lt 4) { continue }
          $count += 1
          $size = [long]0
          [void][long]::TryParse($parts[1], [ref]$size)
          $orphanBytes += $size
          Add-Line $lines ("    - {0} - {1} ({2}, {3})" -f $parts[0], (Format-Bytes $size), $parts[2], $parts[3])
        }
        if ($count -eq 0) {
          Add-Line $lines '    (keine)'
        } else {
          Add-Line $lines ("    Summe: {0} Objekte, {1}" -f $count, (Format-Bytes $orphanBytes))
          Write-Log ("Waisen: {0} Anhaenge ohne Nachricht ({1})" -f $count, (Format-Bytes $orphanBytes))
        }
      } else {
        Add-Line $lines "  Waisen-Liste nicht lesbar: $($orphans.Output)"
      }
    }
    Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
  }

  Add-Line $lines ''
  Add-Line $lines 'Hinweis: Dieser Bericht loescht nichts. Aufraeumen nur manuell nach Pruefung.'

  $text = ($lines -join "`r`n") + "`r`n"
  if ($DryRun) {
    Write-Log 'DRYRUN: Bericht wird angezeigt, aber nicht geschrieben'
    Write-Output $text
  } else {
    Set-Content -Path $reportPath -Value $text -Encoding UTF8
    Write-Log ("Bericht geschrieben: {0}" -f $reportPath)
    Write-Log ("ERGEBNIS: ok (db={0})" -f $(if ($dbOk) { 'ja' } else { 'nein' }))
  }
  exit 0
} catch {
  Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
  Fail "Unerwarteter Fehler: $($_.Exception.Message)"
}
