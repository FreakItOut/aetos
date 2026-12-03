$ErrorActionPreference = 'SilentlyContinue'
$data = 'C:\ProgramData\Nexus'
$log = Join-Path $data 'watchdog.log'
$flag = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Nexus-Server-Status.txt'
$throttle = Join-Path $data 'watchdog-last-restart.txt'
$setup = 'C:\Users\user\AppData\Local\Nexus Server Control Center\nexus-setup.exe'
$health = 'https://chat.example.com:8443/readyz'
$alert = Join-Path $data 'alert.ps1'

function Write-Log([string]$msg) {
  $line = "[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -Path $log -Value $line
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt 2MB)) {
    Move-Item -Path $log -Destination "$log.1" -Force
  }
}

function Set-Flag([string]$msg) {
  $text = "Nexus-Server: NICHT ERREICHBAR`r`nZeit: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')`r`n$msg`r`n`r`nMassnahme: Tailscale pruefen bzw. 'tailscale up' ausfuehren und anmelden.`r`nLog: $log"
  Set-Content -Path $flag -Value $text -Encoding UTF8
  if (Test-Path $alert) {
    & $alert -Title 'Nexus-Server nicht erreichbar' -Message $msg -Level 'error' -Tag 'watchdog'
  }
}

function Clear-Flag {
  if (Test-Path $flag) {
    Remove-Item -Path $flag -Force
    if (Test-Path $alert) {
      & $alert -Title 'Nexus-Server wieder erreichbar' -Message 'Health-Check ist wieder gruen; das Stoerungs-Flag auf dem Desktop wurde entfernt.' -Level 'info' -Tag 'watchdog'
    }
  }
}

$tsExe = 'C:\Program Files\Tailscale\tailscale.exe'
$state = 'Missing'
if (Test-Path $tsExe) {
  $json = & $tsExe status --json 2>$null | ConvertFrom-Json
  if ($json) { $state = [string]$json.BackendState }
}

if ($state -ne 'Running') {
  Write-Log "Tailscale state=$state; keine Aktion"
  Set-Flag "Tailscale-Zustand: $state. Bitte Tailscale verbinden bzw. neu anmelden."
  exit 0
}

$code = (& curl.exe -sk -o NUL -w '%{http_code}' --max-time 8 $health 2>$null).Trim()
if ($code -eq '200') {
  Clear-Flag
  Write-Log 'readyz=200'
  exit 0
}
Write-Log "readyz=$code"

$auto = Get-ScheduledTask -TaskName 'Nexus Native Autostart' -ErrorAction SilentlyContinue
if ($auto -and $auto.State -eq 'Running') {
  Write-Log 'Autostart-Task laeuft; warte'
  exit 0
}

$now = Get-Date
if (Test-Path $throttle) {
  $raw = (Get-Content -Path $throttle -Raw).Trim()
  $last = [datetime]::MinValue
  [void][datetime]::TryParse($raw, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind, [ref]$last)
  if ($last -ne [datetime]::MinValue -and ($now - $last).TotalMinutes -lt 10) {
    Write-Log "Restart gedrosselt (letzter Neustart $last)"
    Set-Flag "Server nicht erreichbar (readyz=$code); letzter Neustart $last. Bitte pruefen."
    exit 0
  }
}

if (-not (Test-Path $setup)) {
  Write-Log "Manager-CLI fehlt: $setup"
  Set-Flag "Manager-CLI fehlt: $setup"
  exit 0
}

Write-Log 'Stack wird neu gestartet (native-stop + Autostart-Task)'
& $setup --dir $data native-stop | Out-Null
Set-Content -Path $throttle -Value $now.ToString('o') -Encoding ASCII
Start-ScheduledTask -TaskName 'Nexus Native Autostart'

$deadline = (Get-Date).AddSeconds(240)
$code2 = '000'
do {
  Start-Sleep -Seconds 5
  $code2 = (& curl.exe -sk -o NUL -w '%{http_code}' --max-time 8 $health 2>$null).Trim()
} while ($code2 -ne '200' -and (Get-Date) -lt $deadline)

if ($code2 -eq '200') {
  Clear-Flag
  Write-Log 'Neustart erfolgreich (readyz=200)'
} else {
  Set-Flag "Neustart fehlgeschlagen (readyz=$code2). Log: $log"
  Write-Log "Neustart fehlgeschlagen (readyz=$code2)"
}
exit 0
