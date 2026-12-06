param(
  [Parameter(Mandatory = $true)][string]$Title,
  [Parameter(Mandatory = $true)][string]$Message,
  [ValidateSet('info', 'warn', 'error')][string]$Level = 'warn',
  [string]$Tag = 'nexus',
  # Stabiler Schluessel einer Stoerung (z. B. 'backup-age'). Ohne -Key wird
  # der Titel als Schluessel verwendet.
  [string]$Key = '',
  # Datenordner, damit Tests/andere Hosts nicht fest verdrahtet sind.
  [string]$Data = 'C:\ProgramData\Nexus'
)

$ErrorActionPreference = 'SilentlyContinue'

# Zentrale Alarmierung fuer Watchdog, Zertifikatserneuerung und Off-site-Backup.
# Konfiguration: C:\ProgramData\Nexus\alert.json
#   { "enabled": true, "ntfyUrl": "https://ntfy.sh", "ntfyTopic": "nexus-...",
#     "webhookUrl": "", "throttleMinutes": 30 }
# Ohne Konfiguration wird nur lokal geloggt (kein Datenabfluss).
#
# Eskalation pro Stoerung (State: <Data>\alert-state.json):
#   sofort -> 30 Min -> 3 h -> 12 h -> danach 1x/Tag.
# Die Eskalation uebersteuert die Drossel: faellige Stufen werden auch dann
# gesendet, wenn dieselbe Meldung kurz zuvor schon rausging. Titel traegt die
# Stufe ("[3h] Nexus: Backup zu alt"), damit die Alarmierung nicht im Rauschen
# untergeht.

$log = Join-Path $Data 'alert.log'
$configPath = Join-Path $Data 'alert.json'
$statePath = Join-Path $Data 'alert-state.json'
$legacyStatePath = Join-Path $Data 'alert-last.json'

# Eskalationsstufen in Minuten; 0 = sofort. Danach taeglich.
$ESCALATION_MINUTES = @(0, 30, 180, 720, 1440)
$ESCALATION_LABELS = @('sofort', '30 Min', '3h', '12h', '1 Tag')

function Write-Log([string]$line) {
  if (-not (Test-Path $Data)) { New-Item -ItemType Directory -Path $Data -Force | Out-Null }
  Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $line)
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt 1MB)) {
    Move-Item -Path $log -Destination "$log.1" -Force
  }
}

function ConvertTo-Hashtable {
  param($value)
  if ($null -eq $value) { return $null }
  if ($value -is [System.Collections.IDictionary]) {
    $map = @{}
    foreach ($key in @($value.Keys)) { $map[[string]$key] = ConvertTo-Hashtable $value[$key] }
    return $map
  }
  if ($value -is [System.Management.Automation.PSCustomObject]) {
    $map = @{}
    foreach ($property in $value.PSObject.Properties) {
      $map[$property.Name] = ConvertTo-Hashtable $property.Value
    }
    return $map
  }
  if ($value -is [System.Collections.IEnumerable] -and -not ($value -is [string])) {
    return @($value | ForEach-Object { ConvertTo-Hashtable $_ })
  }
  return $value
}

# Get-Content | ConvertFrom-Json reicht fuer Windows PowerShell 5.1: das
# Schalter -AsHashtable fehlt dort, deshalb objektweise umwandeln.
function Read-JsonHashtable([string]$path) {
  if (-not (Test-Path $path)) { return @{} }
  try {
    $raw = Get-Content $path -Raw
    if (-not $raw -or -not $raw.Trim()) { return @{} }
    $parsed = $raw | ConvertFrom-Json
    if ($null -eq $parsed) { return @{} }
    return (ConvertTo-Hashtable $parsed)
  } catch {
    return @{}
  }
}

function Write-JsonHashtable([string]$path, $value) {
  try {
    ($value | ConvertTo-Json -Depth 6 -Compress) | Set-Content -Path $path -Encoding UTF8
  } catch { }
}

function Resolve-AlertKey {
  param([string]$title, [string]$tag, [string]$key)
  if ($key -and $key.Trim()) { return $key.Trim().ToLower() }
  return ("{0}|{1}" -f $tag, $title.Trim()).ToLower()
}

# Liefert Stufe, Label und ob jetzt gesendet werden muss.
function Next-Escalation {
  param($entry, [datetime]$now)

  $firstAt = $now
  if ($entry -and $entry['firstAt']) {
    $parsed = [datetime]::MinValue
    if ([datetime]::TryParse([string]$entry['firstAt'], [Globalization.CultureInfo]::InvariantCulture,
        [Globalization.DateTimeStyles]::RoundtripKind, [ref]$parsed)) {
      $firstAt = $parsed
    }
  }

  $level = 0
  if ($entry -and $null -ne $entry['level']) { $level = [int]$entry['level'] }
  $minutesOpen = ($now - $firstAt).TotalMinutes

  # Passende Stufe anhand der offenen Zeit bestimmen; mindestens die zuletzt
  # gemeldete Stufe, damit ein Level nie zurueckfaellt.
  $desired = 0
  for ($i = 0; $i -lt $ESCALATION_MINUTES.Count; $i++) {
    if ($minutesOpen -ge $ESCALATION_MINUTES[$i]) { $desired = $i }
  }
  if ($desired -lt $level) { $desired = $level }
  if ($desired -ge $ESCALATION_MINUTES.Count) { $desired = $ESCALATION_MINUTES.Count - 1 }

  $due = $true
  if ($entry -and $entry['lastAt']) {
    $last = [datetime]::MinValue
    if ([datetime]::TryParse([string]$entry['lastAt'], [Globalization.CultureInfo]::InvariantCulture,
        [Globalization.DateTimeStyles]::RoundtripKind, [ref]$last)) {
      if ($desired -eq 0 -and $level -eq 0) {
        # Stufe 0 nur einmal je Stoerung.
        $due = $false
      } elseif ($desired -gt $level) {
        # Naechste Stufe ist erreicht -> immer senden.
        $due = $true
      } else {
        # Gleiche (hoechste) Stufe: hoechstens einmal pro Tag.
        $dailyMinutes = $ESCALATION_MINUTES[$ESCALATION_MINUTES.Count - 1]
        $due = (($now - $last).TotalMinutes -ge $dailyMinutes)
      }
    }
  }

  return [pscustomobject]@{
    Level  = [int]$desired
    Label  = [string]$ESCALATION_LABELS[$desired]
    Due    = [bool]$due
    FirstAt = $firstAt
  }
}

$config = Read-JsonHashtable $configPath
$throttle = 30
if ($config -and $null -ne $config['throttleMinutes']) { $throttle = [int]$config['throttleMinutes'] }

$now = Get-Date

# ── Erledigt-Meldung ────────────────────────────────────────────────────
# Ein behobener Alarm raeumt seinen State auf und meldet genau einmal
# "erledigt" (auch wenn die Drossel die Wiederholungen zuvor unterdrueckt hat).
if ($Level -eq 'info' -and $Message -match '^\s*(erledigt|behoben|wieder\s+ok)\b') {
  $state = Read-JsonHashtable $statePath
  $keyDone = Resolve-AlertKey -title $Title -tag $Tag -key $Key
  if (-not $state.ContainsKey($keyDone)) {
    # Keine offene Stoerung: still bleiben (kein Log-Spam bei jedem Lauf).
    exit 0
  }
  $state.Remove($keyDone)
  Write-JsonHashtable $statePath $state
}

# ── Drossel (gleiche Meldung im Fenster) ────────────────────────────────
$hash = [System.BitConverter]::ToString(
  [System.Security.Cryptography.SHA256]::Create().ComputeHash(
    [System.Text.Encoding]::UTF8.GetBytes("$Level|$Title|$Message")
  )
).Replace('-', '').Substring(0, 16)

$legacy = Read-JsonHashtable $legacyStatePath
$suppressed = $false
if ($legacy.ContainsKey($hash)) {
  $prev = [datetime]::MinValue
  [void][datetime]::TryParse([string]$legacy[$hash], [Globalization.CultureInfo]::InvariantCulture,
    [Globalization.DateTimeStyles]::RoundtripKind, [ref]$prev)
  if ($prev -ne [datetime]::MinValue -and ($now - $prev).TotalMinutes -lt $throttle) { $suppressed = $true }
}
$legacy[$hash] = $now.ToString('o')
# Aufraeumen: nur die letzten 200 Drossel-Eintraege behalten.
if ($legacy.Count -gt 200) {
  $keep = @{}
  $legacy.GetEnumerator() |
    Sort-Object { [string]$_.Value } -Descending |
    Select-Object -First 200 |
    ForEach-Object { $keep[$_.Key] = $_.Value }
  $legacy = $keep
}
Write-JsonHashtable $legacyStatePath $legacy

# ── Eskalation ─────────────────────────────────────────────────────────
# 'info' und 'error' ohne Key eskalieren nicht (Testalarme, Einzelfehler).
$escalate = ($Level -ne 'info')
$key = Resolve-AlertKey -title $Title -tag $Tag -key $Key
$state = Read-JsonHashtable $statePath
$entry = $null
if ($state.ContainsKey($key)) { $entry = $state[$key] }
$stage = Next-Escalation -entry $entry -now $now

if ($suppressed -and -not ($escalate -and $stage.Due)) {
  Write-Log "unterdrueckt ($Level): $Title"
  exit 0
}

$displayTitle = $Title
if ($escalate -and $stage.Level -gt 0) {
  $displayTitle = "[{0}] {1}" -f $stage.Label, $Title
}

# State fuer die naechste Meldung fortschreiben.
if ($escalate) {
  $nextLevel = [int]$stage.Level
  $firstAt = $stage.FirstAt.ToString('o')
  $state[$key] = @{ level = $nextLevel; firstAt = $firstAt; lastAt = $now.ToString('o') }
  Write-JsonHashtable $statePath $state
}

$hostName = $env:COMPUTERNAME
$body = "$displayTitle`n`n$Message`n`nHost: $hostName`nZeit: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
Write-Log "$Level | $displayTitle | $Message"

# Windows-Ereignisprotokoll (Quelle anlegen darf fehlschlagen, wenn nicht elevated).
try {
  if (-not [System.Diagnostics.EventLog]::SourceExists('Nexus')) {
    New-EventLog -LogName Application -Source 'Nexus' -ErrorAction Stop
  }
  $type = switch ($Level) { 'error' { 'Error' } 'warn' { 'Warning' } default { 'Information' } }
  Write-EventLog -LogName Application -Source 'Nexus' -EventId 4242 -EntryType $type -Message $body -ErrorAction Stop
} catch { }

if (-not $config -or -not $config['enabled']) { exit 0 }

$sent = $false
if ($config['ntfyTopic']) {
  $base = if ($config['ntfyUrl']) { [string]$config['ntfyUrl'] } else { 'https://ntfy.sh' }
  $url = "$($base.TrimEnd('/'))/$($config['ntfyTopic'])"
  $priority = switch ($Level) { 'error' { '5' } 'warn' { '4' } default { '3' } }
  $tags = if ($Level -eq 'error') { 'rotating_light' } elseif ($Level -eq 'warn') { 'warning' } else { 'white_check_mark' }
  try {
    Invoke-RestMethod -Method Post -Uri $url -Body $body -TimeoutSec 15 `
      -Headers @{ Title = $displayTitle; Priority = $priority; Tags = $tags } | Out-Null
    $sent = $true
  } catch { Write-Log "ntfy fehlgeschlagen: $($_.Exception.Message)" }
}

if ($config['webhookUrl']) {
  $payload = @{ title = $displayTitle; message = $Message; level = $Level; host = $hostName; tag = $Tag } |
    ConvertTo-Json -Compress
  try {
    Invoke-RestMethod -Method Post -Uri ([string]$config['webhookUrl']) -Body $payload -ContentType 'application/json' -TimeoutSec 15 | Out-Null
    $sent = $true
  } catch { Write-Log "Webhook fehlgeschlagen: $($_.Exception.Message)" }
}

if ($sent) { Write-Log 'Alarm versendet' } else { Write-Log 'Alarm nicht versendet (kein Kanal konfiguriert/erreichbar)' }
exit 0
