param(
  [switch]$Force
)

$ErrorActionPreference = 'SilentlyContinue'

# Quartalsweiser Restore-Drill: entschluesselt das neueste Off-site-Backup,
# prueft Hash, Archivstruktur und ob der DB-Dump von pg_restore gelesen werden
# kann. Es wird NICHTS in die laufende Datenbank geschrieben.

$data = 'C:\ProgramData\Nexus'
$log = Join-Path $data 'restore-drill.log'
$alert = Join-Path $data 'alert.ps1'
$srcDir = 'D:\Nexus-Backups'
$openssl = 'C:\Program Files\FireDaemon OpenSSL 3\bin\openssl.exe'
$pgRestore = 'C:\ProgramData\Nexus\native\bin\postgres\17.12\pgsql\bin\pg_restore.exe'
$tar = "$env:SystemRoot\system32\tar.exe"
$passFile = Join-Path $data 'offsite-passphrase.txt'
$tmp = Join-Path $env:TEMP "nexus-restore-drill"

function Write-Log([string]$msg) {
  Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg)
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt 1MB)) {
    Move-Item -Path $log -Destination "$log.1" -Force
  }
}

function Fail([string]$msg) {
  Write-Log "FEHLER: $msg"
  if (Test-Path $alert) { & $alert -Title 'Restore-Drill fehlgeschlagen' -Message $msg -Level 'error' -Tag 'restore' }
  exit 1
}

# Nur in Quartalsmonaten (Jan/Apr/Jul/Okt) laufen, ausser -Force.
if (-not $Force -and ((Get-Date).Month % 3) -ne 1) {
  Write-Log 'kein Quartalsmonat - uebersprungen'
  exit 0
}

if (-not (Test-Path $srcDir)) { Fail "Off-site-Ziel fehlt: $srcDir" }
if (-not (Test-Path $passFile)) { Fail "Passphrase fehlt: $passFile" }
if (-not (Test-Path $openssl)) { Fail "OpenSSL fehlt: $openssl" }
if (-not (Test-Path $pgRestore)) { Fail "pg_restore fehlt: $pgRestore" }

$latest = Get-ChildItem $srcDir -File -Filter 'nexus-*.tar.gz.enc' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $latest) { Fail 'Kein Off-site-Archiv gefunden' }
Write-Log "Pruefe $($latest.Name)"

# 1) SHA256 gegen .sha256-Datei.
$hashFile = "$($latest.FullName).sha256"
if (-not (Test-Path $hashFile)) { Fail 'SHA256-Datei fehlt' }
$expected = ((Get-Content $hashFile -Raw).Trim() -split '\s+')[0].ToLower()
$actual = (Get-FileHash $latest.FullName -Algorithm SHA256).Hash.ToLower()
if ($expected -ne $actual) { Fail "SHA256 stimmt nicht: erwartet $expected, ist $actual" }
Write-Log 'SHA256 ok'

# 2) Entschluesseln.
Remove-Item $tmp -Recurse -Force
New-Item -ItemType Directory -Path $tmp -Force | Out-Null
$archive = Join-Path $tmp 'backup.tar.gz'
& $openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in $latest.FullName -out $archive -pass "file:$passFile"
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $archive)) { Fail "Entschluesselung fehlgeschlagen (exit $LASTEXITCODE)" }
Write-Log 'Entschluesselung ok'

# 3) Archivstruktur pruefen.
& $tar -xzf $archive -C $tmp
if ($LASTEXITCODE -ne 0) { Fail "Archiv nicht lesbar (tar exit $LASTEXITCODE)" }
foreach ($name in 'config.tar.gz', 'db.dump', 'manifest.json') {
  if (-not (Test-Path (Join-Path $tmp $name))) { Fail "Bestandteil fehlt: $name" }
}
Write-Log 'Archivstruktur ok'

# 4) DB-Dump mit pg_restore lesen (nur Inhaltsverzeichnis).
$dump = Join-Path $tmp 'db.dump'
& $pgRestore --list $dump > $null
if ($LASTEXITCODE -ne 0) { Fail "pg_restore --list fehlgeschlagen (exit $LASTEXITCODE)" }
Write-Log 'pg_restore --list ok'

$size = [math]::Round($latest.Length / 1MB, 1)
Remove-Item $tmp -Recurse -Force
Write-Log "ERFOLGREICH: $($latest.Name) ($size MiB), Hash und Dump gueltig"
if (Test-Path $alert) {
  & $alert -Title 'Restore-Drill erfolgreich' -Message "Off-site-Backup $($latest.Name) ($size MiB) wurde entschluesselt und geprueft (Hash, tar, pg_restore)." -Level 'info' -Tag 'restore'
}
exit 0
