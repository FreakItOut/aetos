# Stellt alle Nexus-Tasks auf den unsichtbaren wscript-Wrapper um.
# Muss elevated laufen (Set-ScheduledTask auf vom Installer erzeugte Tasks).
$ErrorActionPreference = 'Stop'
$data = 'C:\ProgramData\Nexus'
$log = Join-Path $data 'hidden-tasks.log'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$wrapper = Join-Path $data 'run-hidden.vbs'

$tasks = [ordered]@{
  'Nexus Native Watchdog'      = 'watchdog.ps1'
  'Nexus Native Cert Renew'    = 'cert-renew.ps1'
  'Nexus Native Offsite Backup'= 'offsite-backup.ps1'
  'Nexus Native Restore Drill' = 'restore-drill.ps1'
  'Nexus Native Autostart'     = 'autostart-wrapper.ps1'
  'Nexus Native Retention'     = 'retention.ps1'
  'Nexus Native DB Maintenance'= 'db-maintenance.ps1'
  'Nexus Native Storage Report'= 'storage-report.ps1'
}

function Write-Log([string]$msg) {
  Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg)
}

foreach ($name in $tasks.Keys) {
  $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if (-not $task) { Write-Log "Task fehlt: $name"; continue }
  $script = Join-Path $data $tasks[$name]
  if (-not (Test-Path $script)) { Write-Log "Skript fehlt: $script"; continue }
  $action = New-ScheduledTaskAction -Execute $wscript -Argument ('//B "{0}" "{1}"' -f $wrapper, $script)
  $settings = $task.Settings
  $settings.Hidden = $true
  Set-ScheduledTask -TaskName $name -Action $action -Settings $settings | Out-Null
  Write-Log "umgestellt: $name -> run-hidden.vbs ($($tasks[$name]))"
}

# Watchdog sofort einmal ausfuehren, damit der naechste Lauf nicht 5 Minuten wartet.
Start-ScheduledTask -TaskName 'Nexus Native Watchdog' -ErrorAction SilentlyContinue
Write-Log 'fertig'
