# Windows-Dienst `AetosServer` - Diagnose und Notfall-Entfernung
#
# Referenzkopie. Der Normalfall laeuft ueber den Manager (Einstellungen ->
# "Windows-Dienst", ein UAC-Dialog mit Rollback). Dieses Skript ist fuer die
# Diagnose ohne UAC und den Notfall gedacht, wenn der Manager nicht startet.
#
#   powershell -ExecutionPolicy Bypass -File service-status.ps1
#   powershell -ExecutionPolicy Bypass -File service-status.ps1 -Remove   # elevated
#
param(
  [switch]$Remove
)

$ErrorActionPreference = 'Continue'
$serviceName = 'AetosServer'
$dataDir = 'C:\ProgramData\Nexus'
$tasks = @('Nexus Native Autostart', 'Nexus Native Watchdog')
$stopFile = Join-Path $dataDir 'native\service.stop'
$pidFile = Join-Path $dataDir 'native\service.pid'
$log = Join-Path $dataDir 'service.log'

function Write-Step([string]$message) {
  Write-Host "[service] $message"
}

Write-Step "Dienst: $serviceName"
& sc.exe query $serviceName
$query = (& sc.exe queryex $serviceName 2>$null) -join "`n"
if ($query -match 'PID\s*:\s*(\d+)') {
  Write-Step "Dienst-PID: $($matches[1])"
} else {
  Write-Step 'Dienst-PID: (nicht laufend)'
}

if (Test-Path $log) {
  Write-Step "Log (letzte 10 Zeilen): $log"
  Get-Content $log -Tail 10 | ForEach-Object { Write-Host "  $_" }
} else {
  Write-Step "Log fehlt: $log"
}

foreach ($task in $tasks) {
  $info = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
  if ($info) {
    Write-Step "Task '$task': State=$($info.State)"
  } else {
    Write-Step "Task '$task': fehlt"
  }
}

if (-not $Remove) {
  Write-Step 'Nur Diagnose. Fuer die Notfall-Entfernung: -Remove (erhoeht ausfuehren).'
  exit 0
}

Write-Step 'Notfall-Entfernung startet.'
New-Item -ItemType Directory -Force -Path (Split-Path $stopFile) | Out-Null
Set-Content -Path $stopFile -Value ([DateTime]::UtcNow.ToString('o')) -Encoding ASCII
& sc.exe stop $serviceName | Out-Null

$deadline = (Get-Date).AddSeconds(45)
do {
  Start-Sleep -Seconds 2
  $query = (& sc.exe query $serviceName 2>$null) -join "`n"
  if ($query -match 'STOPPED' -or $query -match '1060') { break }
} while ((Get-Date) -lt $deadline)

if ($query -notmatch 'STOPPED' -and (Test-Path $pidFile)) {
  $loopPid = (Get-Content $pidFile -Raw).Trim()
  if ($loopPid -match '^\d+$') {
    Write-Step "Beende Dienst-Loop hart (PID $loopPid)."
    & taskkill.exe /PID $loopPid /T /F 2>$null | Out-Null
  }
}

Remove-Item -Path $stopFile -Force -ErrorAction SilentlyContinue
& sc.exe delete $serviceName | Out-Null

foreach ($task in $tasks) {
  & schtasks.exe /Change /TN $task /ENABLE 2>$null | Out-Null
  Write-Step "Task '$task' wieder aktiviert."
}

Write-Step 'Fertig. Bitte mit service-status.ps1 pruefen.'
exit 0
