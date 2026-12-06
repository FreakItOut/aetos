param(
  [switch]$Force
)

$ErrorActionPreference = 'SilentlyContinue'

# Verschlueffelt das neueste lokale Backup und legt es am konfigurierten Ziel ab.
# Konfiguration: C:\ProgramData\Nexus\offsite.json
#   { "enabled": true, "destination": "D:\\Nexus-Backups", "keep": 14,
#     "passphraseFile": "C:\\ProgramData\\Nexus\\offsite-passphrase.txt" }
# Das Passwort NIEMALS nur auf diesem Rechner lassen: ausdrucken/sicher verwahren.

$data = 'C:\ProgramData\Nexus'
$log = Join-Path $data 'offsite-backup.log'
$alert = Join-Path $data 'alert.ps1'
$configPath = Join-Path $data 'offsite.json'
$backupRoot = Join-Path $data 'native\backups'
$openssl = 'C:\Program Files\FireDaemon OpenSSL 3\bin\openssl.exe'

function Write-Log([string]$msg) {
  Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg)
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt 1MB)) {
    Move-Item -Path $log -Destination "$log.1" -Force
  }
}

function Fail([string]$msg) {
  Write-Log "FEHLER: $msg"
  if (Test-Path $alert) { & $alert -Title 'Nexus Off-site-Backup fehlgeschlagen' -Message $msg -Level 'error' -Tag 'backup' -Key 'offsite-backup' -Data $data }
  exit 1
}

if (-not (Test-Path $configPath)) {
  Write-Log 'offsite.json fehlt - Off-site-Backup deaktiviert'
  exit 0
}
$config = $null
try { $config = Get-Content $configPath -Raw | ConvertFrom-Json } catch { Fail "offsite.json ungueltig: $_" }
if (-not $config.enabled -and -not $Force) {
  Write-Log 'Off-site-Backup ist deaktiviert'
  exit 0
}
if (-not (Test-Path $openssl)) { Fail "OpenSSL fehlt: $openssl" }

$destination = [string]$config.destination
if (-not $destination) { $destination = 'D:\Nexus-Backups' }
$keep = 14
if ($config.keep) { $keep = [int]$config.keep }
$passFile = [string]$config.passphraseFile
if (-not $passFile) { $passFile = Join-Path $data 'offsite-passphrase.txt' }

if (-not (Test-Path $passFile)) {
  $chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $bytes = New-Object byte[] 48
  $rng.GetBytes($bytes)
  $pass = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
  Set-Content -Path $passFile -Value $pass -Encoding ASCII -NoNewline
  Write-Log "Neues Passwort erzeugt: $passFile"
  if (Test-Path $alert) { & $alert -Title 'Nexus Off-site-Backup: Passwort erzeugt' -Message "Neues Verschluesselungspasswort liegt in $passFile. Bitte ausdrucken/sicher offline verwahren - ohne es ist das Off-site-Backup nicht wiederherstellbar." -Level 'warn' -Tag 'backup' }
}

$latest = Get-ChildItem $backupRoot -Directory | Sort-Object Name -Descending | Select-Object -First 1
if (-not $latest) { Fail "Kein lokales Backup unter $backupRoot gefunden" }

$stamp = $latest.Name
$outDir = $destination
if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
$tarPath = Join-Path $env:TEMP "nexus-offsite-$stamp.tar.gz"
$encPath = Join-Path $outDir "nexus-$stamp.tar.gz.enc"

Write-Log "Starte Off-site-Backup fuer $stamp -> $encPath"
Remove-Item $tarPath, $encPath -Force

& "$env:SystemRoot\system32\tar.exe" -czf $tarPath -C $latest.FullName .
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $tarPath)) { Fail "Archivierung fehlgeschlagen (tar exit $LASTEXITCODE)" }

& $openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -in $tarPath -out $encPath -pass "file:$passFile"
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $encPath)) { Fail "Verschluesselung fehlgeschlagen (openssl exit $LASTEXITCODE)" }

# Verifizieren: entschluesseln und Archiv lesen.
$verifyPath = Join-Path $env:TEMP "nexus-offsite-verify.tar.gz"
Remove-Item $verifyPath -Force
& $openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in $encPath -out $verifyPath -pass "file:$passFile"
if ($LASTEXITCODE -ne 0) { Fail 'Entschluesselung der Probe fehlgeschlagen' }
& "$env:SystemRoot\system32\tar.exe" -tzf $verifyPath > $null
if ($LASTEXITCODE -ne 0) { Fail 'Probe-Archiv ist nicht lesbar' }
Remove-Item $verifyPath, $tarPath -Force

$hash = (Get-FileHash $encPath -Algorithm SHA256).Hash.ToLower()
"$hash  $(Split-Path $encPath -Leaf)" | Set-Content -Path "$encPath.sha256" -Encoding ASCII
$size = [math]::Round((Get-Item $encPath).Length / 1MB, 1)
Write-Log "OK: $encPath ($size MiB) sha256=$hash"

# Vorherige Fehlschlaege sind damit erledigt (State loeschen + einmal melden).
if (Test-Path $alert) {
  & $alert -Title 'Nexus Off-site-Backup fehlgeschlagen' -Message 'erledigt: Off-site-Backup wieder erfolgreich.' -Level 'info' -Tag 'backup' -Key 'offsite-backup' -Data $data
}

# Alte Off-site-Archive gemaess Aufbewahrung entfernen.
$old = Get-ChildItem $outDir -File -Filter 'nexus-*.tar.gz.enc' | Sort-Object LastWriteTime -Descending
if ($old.Count -gt $keep) {
  $old | Select-Object -Skip $keep | ForEach-Object {
    Write-Log "Entferne altes Archiv $($_.Name)"
    Remove-Item $_.FullName -Force
    Remove-Item "$($_.FullName).sha256" -Force
  }
}
exit 0
