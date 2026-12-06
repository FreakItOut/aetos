# Repariert den Backup-Task nach Umbenennungen: zeigt auf den aktuellen
# Manager-Pfad und laeuft wie die anderen Tasks unsichtbar.
$ErrorActionPreference = 'Stop'
$data = 'C:\ProgramData\Nexus'
$log = Join-Path $data 'hidden-tasks.log'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$wrapper = Join-Path $data 'run-hidden.vbs'

$candidates = @(
  (Join-Path $env:LOCALAPPDATA 'Aetos Control Center\nexus-manager.exe'),
  (Join-Path $env:LOCALAPPDATA 'Aetos\nexus-manager.exe')
)
$manager = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $manager) { throw 'nexus-manager.exe nicht gefunden' }

$task = Get-ScheduledTask -TaskName 'Nexus Native Backup' -ErrorAction Stop
$action = New-ScheduledTaskAction -Execute $manager -Argument '--native-backup'
$settings = $task.Settings
$settings.Hidden = $true
Set-ScheduledTask -TaskName 'Nexus Native Backup' -Action $action -Settings $settings | Out-Null

Add-Content -Path $log -Value ("[{0}] Backup-Task repariert -> {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $manager)

# Sofort einen Lauf ausloesen, damit das Backup-Alter wieder stimmt.
$p = Start-Process -FilePath $manager -ArgumentList '--native-backup' -PassThru -WindowStyle Hidden
$p.WaitForExit(600000) | Out-Null
Add-Content -Path $log -Value ("[{0}] Backup-Lauf exit={1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $p.ExitCode)
