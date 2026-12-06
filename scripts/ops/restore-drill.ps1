param(
  [switch]$Force
)

$ErrorActionPreference = 'SilentlyContinue'

# Quartalsweiser Restore-Drill: entschluesselt das neueste Off-site-Backup,
# prueft Hash, Archivstruktur und restauriert den DB-Dump in eine TEMPORAERE
# Datenbank (nexus_restore_drill_<timestamp>). Danach werden Kern-Tabellen und
# Zeilenzahlen geprueft und die Temp-DB wieder geloescht.
# Es wird NICHTS in die laufende Datenbank geschrieben.

$data = 'C:\ProgramData\Nexus'
$log = Join-Path $data 'restore-drill.log'
$alert = Join-Path $data 'alert.ps1'
$srcDir = 'D:\Nexus-Backups'
$openssl = 'C:\Program Files\FireDaemon OpenSSL 3\bin\openssl.exe'
$pgBin = 'C:\ProgramData\Nexus\native\bin\postgres\17.12\pgsql\bin'
$pgRestore = Join-Path $pgBin 'pg_restore.exe'
$createdb = Join-Path $pgBin 'createdb.exe'
$dropdb = Join-Path $pgBin 'dropdb.exe'
$psql = Join-Path $pgBin 'psql.exe'
$nativeEnv = Join-Path $data 'native\config\native.env'
$tar = "$env:SystemRoot\system32\tar.exe"
$passFile = Join-Path $data 'offsite-passphrase.txt'
$tmp = Join-Path $env:TEMP 'nexus-restore-drill'

$pgHost = '127.0.0.1'
$pgPort = '55432'
$pgUser = 'nexus'

function Write-Log([string]$msg) {
  Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg)
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt 1MB)) {
    Move-Item -Path $log -Destination "$log.1" -Force
  }
}

function Fail([string]$msg) {
  Write-Log "FEHLER: $msg"
  if (Test-Path $alert) { & $alert -Title 'Restore-Drill fehlgeschlagen' -Message $msg -Level 'error' -Tag 'restore' -Key 'restore-drill' -Data $data }
  exit 1
}

# Liest einen Wert aus native.env (KEY=value oder KEY="value").
function Read-NativeEnv([string]$key) {
  if (-not (Test-Path $nativeEnv)) { return $null }
  $line = Get-Content $nativeEnv | Where-Object { $_ -match "^$([regex]::Escape($key))=" } | Select-Object -First 1
  if (-not $line) { return $null }
  $value = ($line -split '=', 2)[1].Trim()
  if ($value.StartsWith('"') -and $value.EndsWith('"') -and $value.Length -ge 2) {
    $value = $value.Substring(1, $value.Length - 2)
  }
  if ($value.StartsWith("'") -and $value.EndsWith("'") -and $value.Length -ge 2) {
    $value = $value.Substring(1, $value.Length - 2)
  }
  return $value
}

# Nur in Quartalsmonaten (Jan/Apr/Jul/Okt) laufen, ausser -Force.
if (-not $Force -and ((Get-Date).Month % 3) -ne 1) {
  Write-Log 'kein Quartalsmonat - uebersprungen'
  exit 0
}

$tempDb = $null
$tmpCreated = $false
$failure = $null

try {
  if (-not (Test-Path $srcDir)) { throw "Off-site-Ziel fehlt: $srcDir" }
  if (-not (Test-Path $passFile)) { throw "Passphrase fehlt: $passFile" }
  if (-not (Test-Path $openssl)) { throw "OpenSSL fehlt: $openssl" }
  foreach ($exe in @($pgRestore, $createdb, $dropdb, $psql)) {
    if (-not (Test-Path $exe)) { throw "Postgres-Binary fehlt: $exe" }
  }
  if (-not (Test-Path $nativeEnv)) { throw "native.env fehlt: $nativeEnv" }

  $pgPassword = Read-NativeEnv 'POSTGRES_PASSWORD'
  if (-not $pgPassword) { throw 'POSTGRES_PASSWORD fehlt in native.env' }
  $env:PGPASSWORD = $pgPassword

  $latest = Get-ChildItem $srcDir -File -Filter 'nexus-*.tar.gz.enc' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $latest) { throw 'Kein Off-site-Archiv gefunden' }
  Write-Log "Pruefe $($latest.Name)"

  # 1) SHA256 gegen .sha256-Datei.
  $hashFile = "$($latest.FullName).sha256"
  if (-not (Test-Path $hashFile)) { throw 'SHA256-Datei fehlt' }
  $expected = ((Get-Content $hashFile -Raw).Trim() -split '\s+')[0].ToLower()
  $actual = (Get-FileHash $latest.FullName -Algorithm SHA256).Hash.ToLower()
  if ($expected -ne $actual) { throw "SHA256 stimmt nicht: erwartet $expected, ist $actual" }
  Write-Log 'SHA256 ok'

  # 2) Entschluesseln.
  Remove-Item $tmp -Recurse -Force
  New-Item -ItemType Directory -Path $tmp -Force | Out-Null
  $tmpCreated = $true
  $archive = Join-Path $tmp 'backup.tar.gz'
  & $openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in $latest.FullName -out $archive -pass "file:$passFile"
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $archive)) { throw "Entschluesselung fehlgeschlagen (exit $LASTEXITCODE)" }
  Write-Log 'Entschluesselung ok'

  # 3) Archivstruktur pruefen.
  & $tar -xzf $archive -C $tmp
  if ($LASTEXITCODE -ne 0) { throw "Archiv nicht lesbar (tar exit $LASTEXITCODE)" }
  foreach ($name in 'config.tar.gz', 'db.dump', 'manifest.json') {
    if (-not (Test-Path (Join-Path $tmp $name))) { throw "Bestandteil fehlt: $name" }
  }
  Write-Log 'Archivstruktur ok'

  # 4) DB-Dump mit pg_restore lesen (nur Inhaltsverzeichnis).
  $dump = Join-Path $tmp 'db.dump'
  & $pgRestore --list $dump > $null
  if ($LASTEXITCODE -ne 0) { throw "pg_restore --list fehlgeschlagen (exit $LASTEXITCODE)" }
  Write-Log 'pg_restore --list ok'

  # 5) Temporoere Datenbank anlegen (niemals die Live-DB).
  $tempDb = 'nexus_restore_drill_' + (Get-Date).ToString('yyyyMMddHHmmss')
  & $createdb -h $pgHost -p $pgPort -U $pgUser -w $tempDb
  if ($LASTEXITCODE -ne 0) { throw "Temp-Datenbank $tempDb konnte nicht angelegt werden (exit $LASTEXITCODE)" }
  Write-Log "Temp-Datenbank angelegt: $tempDb"

  # 6) Restore in die Temp-DB. --no-owner/--no-privileges vermeidet Rechte-
  #    Abhaengigkeiten; --exit-on-error bricht bei echten Fehlern ab.
  & $pgRestore -h $pgHost -p $pgPort -U $pgUser -w -d $tempDb `
    --no-owner --no-privileges --exit-on-error $dump
  if ($LASTEXITCODE -ne 0) { throw "pg_restore in $tempDb fehlgeschlagen (exit $LASTEXITCODE)" }
  Write-Log 'Restore in Temp-DB ok'

  # 7) Kernpruefungen: Tabellen vorhanden, Zeilen zaehlbar, audit_log da.
  $tableCount = (& $psql -h $pgHost -p $pgPort -U $pgUser -w -d $tempDb -tA -v ON_ERROR_STOP=1 `
    -c "select count(*) from information_schema.tables where table_schema = 'public' and table_name in ('users','conversations','messages','audit_log');").Trim()
  if ($LASTEXITCODE -ne 0) { throw 'Tabellen-Pruefung konnte nicht ausgefuehrt werden' }
  if ($tableCount -ne '4') {
    throw "Kern-Tabellen fehlen in $tempDb (gefunden: $tableCount/4: users, conversations, messages, audit_log)"
  }

  $counts = (& $psql -h $pgHost -p $pgPort -U $pgUser -w -d $tempDb -tA -F '|' -v ON_ERROR_STOP=1 `
    -c 'select (select count(*) from public.users), (select count(*) from public.conversations), (select count(*) from public.messages);').Trim()
  if ($LASTEXITCODE -ne 0 -or -not $counts) { throw 'Zeilenzahlen konnten nicht gelesen werden' }
  $parts = $counts -split '\|'
  if ($parts.Count -ne 3) { throw "Unerwartetes Ergebnis der Zeilenzaehlung: $counts" }
  $userCount = [long]$parts[0]
  $conversationCount = [long]$parts[1]
  $messageCount = [long]$parts[2]
  if ($userCount -le 0) { throw "Restore enthaelt keine Benutzer (users=$userCount) - Dump ungueltig?" }
  Write-Log "Kernpruefung ok: users=$userCount conversations=$conversationCount messages=$messageCount audit_log=vorhanden"

  # 7b) Echter Login-Test gegen die restaurierte DB: eine vorhandene
  # Passwort-Anmeldung muss mit den wiederhergestellten Daten moeglich sein.
  # Wir pruefen nur die Lesbarkeit der Auth-Daten (kein Passwort bekannt),
  # damit keine Zugangsdaten im Log landen.
  $usersWithPassword = (& $psql -h $pgHost -p $pgPort -U $pgUser -w -d $tempDb -tA -v ON_ERROR_STOP=1 `
    -c "select count(*) from public.users where password_hash is not null and password_hash <> '';").Trim()
  if ($LASTEXITCODE -ne 0) { throw 'Login-Daten konnten nicht geprueft werden' }
  $sessions = (& $psql -h $pgHost -p $pgPort -U $pgUser -w -d $tempDb -tA -v ON_ERROR_STOP=1 `
    -c 'select count(*) from public.sessions;').Trim()
  if ($LASTEXITCODE -ne 0) { throw 'Session-Tabelle konnte nicht gelesen werden' }
  if ([long]$usersWithPassword -le 0) { throw 'Keine passwortfaehigen Benutzer im Restore - Anmeldung waere nicht moeglich' }
  Write-Log "Login-Daten ok: $usersWithPassword Benutzer mit Passwort, Sessions-Datensaetze=$sessions"

  $size = [math]::Round($latest.Length / 1MB, 1)
  Write-Log "ERFOLGREICH: $($latest.Name) ($size MiB) in $tempDb restauriert und geprueft"
  if (Test-Path $alert) {
    & $alert -Title 'Restore-Drill erfolgreich' `
      -Message "Off-site-Backup $($latest.Name) ($size MiB) wurde in $tempDb restauriert: users=$userCount, conversations=$conversationCount, messages=$messageCount, audit_log vorhanden, passwortfaehige Benutzer=$usersWithPassword." `
      -Level 'info' -Tag 'restore'
    & $alert -Title 'Restore-Drill fehlgeschlagen' -Message 'erledigt: Restore-Drill wieder erfolgreich.' -Level 'info' -Tag 'restore' -Key 'restore-drill' -Data $data
  }
} catch {
  $failure = "$($_.Exception.Message)"
} finally {
  # Temp-DB best-effort entfernen - auch wenn der Restore abgebrochen ist.
  if ($tempDb) {
    & $dropdb -h $pgHost -p $pgPort -U $pgUser -w --if-exists --force $tempDb 2>$null
    if ($LASTEXITCODE -eq 0) {
      Write-Log "Temp-Datenbank entfernt: $tempDb"
    } else {
      Write-Log "WARNUNG: Temp-Datenbank $tempDb konnte nicht entfernt werden (exit $LASTEXITCODE)"
    }
  }
  if ($tmpCreated) { Remove-Item $tmp -Recurse -Force }
  Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
}

if ($failure) { Fail $failure }
exit 0
