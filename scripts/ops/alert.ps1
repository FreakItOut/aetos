param(
  [Parameter(Mandatory = $true)][string]$Title,
  [Parameter(Mandatory = $true)][string]$Message,
  [ValidateSet('info', 'warn', 'error')][string]$Level = 'warn',
  [string]$Tag = 'nexus'
)

$ErrorActionPreference = 'SilentlyContinue'

# Zentrale Alarmierung fuer Watchdog, Zertifikatserneuerung und Off-site-Backup.
# Konfiguration: C:\ProgramData\Nexus\alert.json
#   { "enabled": true, "ntfyUrl": "https://ntfy.sh", "ntfyTopic": "nexus-...",
#     "webhookUrl": "", "throttleMinutes": 30 }
# Ohne Konfiguration wird nur lokal geloggt (kein Datenabfluss).

$data = 'C:\ProgramData\Nexus'
$log = Join-Path $data 'alert.log'
$configPath = Join-Path $data 'alert.json'
$statePath = Join-Path $data 'alert-last.json'

function Write-Log([string]$line) {
  Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $line)
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt 1MB)) {
    Move-Item -Path $log -Destination "$log.1" -Force
  }
}

$config = $null
if (Test-Path $configPath) {
  try { $config = Get-Content $configPath -Raw | ConvertFrom-Json } catch { Write-Log "alert.json ungueltig: $_" }
}

$throttle = 30
if ($config -and $config.throttleMinutes) { $throttle = [int]$config.throttleMinutes }

# Gleiche Meldung innerhalb des Fensters nicht erneut senden.
$hash = [System.BitConverter]::ToString(
  [System.Security.Cryptography.SHA256]::Create().ComputeHash(
    [System.Text.Encoding]::UTF8.GetBytes("$Level|$Title|$Message")
  )
).Replace('-', '').Substring(0, 16)
$now = Get-Date

$last = @{}
if (Test-Path $statePath) {
  try { $last = Get-Content $statePath -Raw | ConvertFrom-Json -AsHashtable } catch { $last = @{} }
}
$suppressed = $false
if ($last.ContainsKey($hash)) {
  $prev = [datetime]::MinValue
  [void][datetime]::TryParse([string]$last[$hash], [Globalization.CultureInfo]::InvariantCulture,
    [Globalization.DateTimeStyles]::RoundtripKind, [ref]$prev)
  if ($prev -ne [datetime]::MinValue -and ($now - $prev).TotalMinutes -lt $throttle) { $suppressed = $true }
}
$last[$hash] = $now.ToString('o')
try { ($last | ConvertTo-Json -Compress) | Set-Content -Path $statePath -Encoding UTF8 } catch { }

if ($suppressed) {
  Write-Log "unterdrueckt ($Level): $Title"
  exit 0
}

$hostName = $env:COMPUTERNAME
$body = "$Title`n`n$Message`n`nHost: $hostName`nZeit: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
Write-Log "$Level | $Title | $Message"

# Windows-Ereignisprotokoll (Quelle anlegen darf fehlschlagen, wenn nicht elevated).
try {
  if (-not [System.Diagnostics.EventLog]::SourceExists('Nexus')) {
    New-EventLog -LogName Application -Source 'Nexus' -ErrorAction Stop
  }
  $type = switch ($Level) { 'error' { 'Error' } 'warn' { 'Warning' } default { 'Information' } }
  Write-EventLog -LogName Application -Source 'Nexus' -EventId 4242 -EntryType $type -Message $body -ErrorAction Stop
} catch { }

if (-not $config -or -not $config.enabled) { exit 0 }

$sent = $false
if ($config.ntfyTopic) {
  $base = if ($config.ntfyUrl) { [string]$config.ntfyUrl } else { 'https://ntfy.sh' }
  $url = "$($base.TrimEnd('/'))/$($config.ntfyTopic)"
  $priority = switch ($Level) { 'error' { '5' } 'warn' { '4' } default { '3' } }
  $tags = if ($Level -eq 'error') { 'rotating_light' } elseif ($Level -eq 'warn') { 'warning' } else { 'white_check_mark' }
  try {
    Invoke-RestMethod -Method Post -Uri $url -Body $body -TimeoutSec 15 `
      -Headers @{ Title = $Title; Priority = $priority; Tags = $tags } | Out-Null
    $sent = $true
  } catch { Write-Log "ntfy fehlgeschlagen: $($_.Exception.Message)" }
}

if ($config.webhookUrl) {
  $payload = @{ title = $Title; message = $Message; level = $Level; host = $hostName; tag = $Tag } | ConvertTo-Json -Compress
  try {
    Invoke-RestMethod -Method Post -Uri ([string]$config.webhookUrl) -Body $payload -ContentType 'application/json' -TimeoutSec 15 | Out-Null
    $sent = $true
  } catch { Write-Log "Webhook fehlgeschlagen: $($_.Exception.Message)" }
}

if ($sent) { Write-Log 'Alarm versendet' } else { Write-Log 'Alarm nicht versendet (kein Kanal konfiguriert/erreichbar)' }
exit 0
