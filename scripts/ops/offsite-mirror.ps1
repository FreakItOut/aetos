param(
  [switch]$Force
)

$ErrorActionPreference = 'SilentlyContinue'

# Zweite Off-site-Kopie: spiegelt das neueste verschluesselte Backup auf ein
# zweites Ziel (z. B. USB/NAS/OneDrive-Ordner). Die Datei bleibt verschluesselt;
# es wird nie Klartext kopiert. Laeuft taeglich nach dem Off-site-Backup.

$data = 'C:\ProgramData\Nexus'
$log = Join-Path $data 'offsite-mirror.log'
$alert = Join-Path $data 'alert.ps1'
$configPath = Join-Path $data 'offsite-mirror.json'

function Write-Log([string]$msg) {
  Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg)
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt 1MB)) {
    Move-Item -Path $log -Destination "$log.1" -Force
  }
}

function Fail([string]$msg) {
  Write-Log "FEHLER: $msg"
  if (Test-Path $alert) { & $alert -Title 'Zweite Off-site-Kopie fehlgeschlagen' -Message $msg -Level 'error' -Tag 'backup' -Key 'offsite-mirror' -Data $data }
  exit 1
}

if (-not (Test-Path $configPath)) {
  Write-Log 'offsite-mirror.json fehlt - zweite Kopie deaktiviert'
  exit 0
}
$config = $null
try { $config = Get-Content $configPath -Raw | ConvertFrom-Json } catch { Fail "offsite-mirror.json ungueltig: $_" }
if (-not $config.enabled -and -not $Force) { Write-Log 'zweite Kopie deaktiviert'; exit 0 }

$source = if ($config.source) { [string]$config.source } else { 'D:\Nexus-Backups' }
$target = [string]$config.target
if (-not $target) { Fail 'Kein Ziel (target) konfiguriert' }
$keep = if ($config.keep) { [int]$config.keep } else { 6 }

if (-not (Test-Path $source)) { Fail "Quelle fehlt: $source" }
$latest = Get-ChildItem $source -File -Filter 'nexus-*.tar.gz.enc' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $latest) { Fail "Kein Archiv in $source gefunden" }

# Schutz gegen Scheinsicherheit: liegen Quelle und Ziel auf demselben
# Datentraeger, ist das KEINE zweite Kopie (Plattenfehler trifft beide).
$sourceDrive = (Get-Item $source).PSDrive.Name
$targetParent = Split-Path -Qualifier $target
if ($targetParent) {
  $targetDrive = $targetParent.TrimEnd(':')
  if ($targetDrive -eq $sourceDrive -and -not $config.allowSameDisk) {
    Fail "Ziel $target liegt auf demselben Datentraeger wie die Quelle ($($sourceDrive):). Das ist keine zweite Kopie. Bitte USB/NAS/Cloud waehlen oder allowSameDisk=true setzen."
  }
}

# Ziel kann ein Ordner (lokal/USB/NAS) oder ein OneDrive-Pfad sein.
if (-not (Test-Path $target)) {
  try { New-Item -ItemType Directory -Path $target -Force | Out-Null } catch { Fail "Ziel nicht erreichbar: $target" }
}

$destFile = Join-Path $target $latest.Name
$destHash = "$destFile.sha256"

# Schon vorhanden und gleich gross? Dann nur Hash pruefen.
$needCopy = $true
if (Test-Path $destFile) {
  if ((Get-Item $destFile).Length -eq $latest.Length) {
    $needCopy = $false
  }
}

if ($needCopy) {
  Copy-Item $latest.FullName $destFile -Force
  if (-not (Test-Path $destFile)) { Fail "Kopie nach $destFile fehlgeschlagen" }
  Write-Log "kopiert: $($latest.Name) -> $destFile"
} else {
  Write-Log "bereits vorhanden: $($latest.Name)"
}

# Hash der Kopie verifizieren (Ende-zu-Ende, erkennt stille Korruption).
$expected = (Get-FileHash $latest.FullName -Algorithm SHA256).Hash.ToLower()
$actual = (Get-FileHash $destFile -Algorithm SHA256).Hash.ToLower()
if ($expected -ne $actual) { Fail "Hash der Kopie stimmt nicht: $destFile" }
"$actual  $($latest.Name)" | Set-Content $destHash -Encoding ASCII
Write-Log "verifiziert: $($latest.Name) sha256=$actual"

# Aufbewahrung am Spiegelziel.
$old = Get-ChildItem $target -File -Filter 'nexus-*.tar.gz.enc' | Sort-Object LastWriteTime -Descending
if ($old.Count -gt $keep) {
  $old | Select-Object -Skip $keep | ForEach-Object {
    Write-Log "entferne alte Kopie $($_.Name)"
    Remove-Item $_.FullName -Force
    Remove-Item "$($_.FullName).sha256" -Force
  }
}

$size = [math]::Round($latest.Length / 1MB, 1)
if (Test-Path $alert) {
  & $alert -Title 'Zweite Off-site-Kopie ok' -Message "$($latest.Name) ($size MiB) nach $target gespiegelt und per SHA256 verifiziert." -Level 'info' -Tag 'backup'
  & $alert -Title 'Zweite Off-site-Kopie fehlgeschlagen' -Message 'erledigt: Zweite Off-site-Kopie wieder erfolgreich.' -Level 'info' -Tag 'backup' -Key 'offsite-mirror' -Data $data
}
exit 0
