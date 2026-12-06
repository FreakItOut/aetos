param(
  # Datenordner (Tests/andere Hosts koennen ihn ueberschreiben).
  [string]$Data = 'C:\ProgramData\Nexus',
  # readyz-URL; Default entspricht der Tailnet-Adresse des Servers.
  [string]$HealthUrl = 'https://chat.example.com:8443/readyz',
  # Nur pruefen, nichts senden/neustarten (fuer Tests und Trockenlauf).
  [switch]$DryRun
)

$ErrorActionPreference = 'SilentlyContinue'
$data = $Data
$log = Join-Path $data 'watchdog.log'
$flag = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Nexus-Server-Status.txt'
$throttle = Join-Path $data 'watchdog-last-restart.txt'
$setup = 'C:\Users\user\AppData\Local\Aetos Control Center\nexus-setup.exe'
$health = $HealthUrl
$alert = Join-Path $data 'alert.ps1'
$nativeEnv = Join-Path $data 'native\config\native.env'
$backupRoot = Join-Path $data 'native\backups'
$certPath = Join-Path $data 'certs\cert.pem'
$openssl = 'C:\Program Files\FireDaemon OpenSSL 3\bin\openssl.exe'
$pgBin = Join-Path $data 'native\bin\postgres\17.12\pgsql\bin'
$psql = Join-Path $pgBin 'psql.exe'
$pgHost = '127.0.0.1'
$pgPort = '55432'
$pgUser = 'nexus'

# Schwellen (zentral, wie im Runbook dokumentiert).
$DISK_MIN_GB = 10
$DISK_MIN_PERCENT = 8
$BACKUP_MAX_HOURS = 36
$CERT_MIN_DAYS = 20
$LOGIN_MAX_FAILURES = 20

function Write-Log([string]$msg) {
  $line = "[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -Path $log -Value $line
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt 2MB)) {
    Move-Item -Path $log -Destination "$log.1" -Force
  }
}

# Meldet eine Stoerung. `-Key` ist der stabile Eskalationsschluessel: dieselbe
# Stoerung steigt sofort -> 30 Min -> 3 h -> 12 h -> taeglich (alert.ps1).
function Send-Alert([string]$title, [string]$message, [string]$level = 'warn', [string]$key = '') {
  if ($DryRun) {
    Write-Log "DRYRUN [$level] [$key] $title :: $message"
    return
  }
  if (Test-Path $alert) {
    & $alert -Title $title -Message $message -Level $level -Tag 'watchdog' -Key $key -Data $data
  }
}

# Behebung: alert.ps1 loescht den State und meldet genau einmal "erledigt".
# Nur aufrufen, wenn die Stoerung wirklich offen ist (kein Prozess-Spawn je Lauf).
function Test-OpenAlert([string]$key) {
  $statePath = Join-Path $data 'alert-state.json'
  if (-not (Test-Path $statePath)) { return $false }
  try {
    $parsed = Get-Content $statePath -Raw | ConvertFrom-Json
    if ($null -eq $parsed) { return $false }
    return ($null -ne $parsed.PSObject.Properties[$key])
  } catch {
    return $false
  }
}

function Resolve-Alert([string]$title, [string]$key, [string]$message) {
  if (-not (Test-OpenAlert $key)) { return }
  Send-Alert -title $title -message ("behoben: " + $message) -level 'info' -key $key
}

# Liest einen Wert aus native.env (KEY=value oder KEY="value").
function Read-NativeEnv([string]$key) {
  if (-not (Test-Path $nativeEnv)) { return $null }
  $line = Get-Content $nativeEnv | Where-Object { $_ -match "^$([regex]::Escape($key))=" } | Select-Object -First 1
  if (-not $line) { return $null }
  $value = ($line -split '=', 2)[1].Trim()
  if ($value.Length -ge 2 -and $value.StartsWith('"') -and $value.EndsWith('"')) {
    $value = $value.Substring(1, $value.Length - 2)
  }
  return $value
}

# Betriebspruefungen (Disk, Backup-Alter, TLS-Ablauf, Login-Fehler).
# Jede Stoerung traegt einen festen `-Key`; ihre Eskalation und die
# "erledigt"-Meldung uebernimmt alert.ps1. Fehler in einer Pruefung brechen
# den Watchdog nicht ab.
function Invoke-OpsChecks {
  # 1) Freier Speicher auf C: (< 10 GB oder < 8 %).
  try {
    $disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'"
    if (-not $disk -or -not $disk.Size -or $disk.Size -le 0) {
      Write-Log 'Disk-Pruefung: C: nicht lesbar'
    } else {
      $freeGB = [math]::Round($disk.FreeSpace / 1GB, 1)
      $freePct = [math]::Round(100.0 * $disk.FreeSpace / $disk.Size, 1)
      if ($freeGB -lt $DISK_MIN_GB -or $freePct -lt $DISK_MIN_PERCENT) {
        Write-Log "Disk C: kritisch: $freeGB GB frei ($freePct %)"
        Send-Alert 'Nexus: Speicherplatz C: knapp' `
          "Nur $freeGB GB ($freePct %) auf C: frei (Schwelle: $DISK_MIN_GB GB / $DISK_MIN_PERCENT %). Bitte alte Backups/Logs pruefen und Speicher freigeben." `
          'error' 'disk'
      } else {
        Resolve-Alert 'Nexus: Speicherplatz C: knapp' 'disk' "$freeGB GB ($freePct %) auf C: frei"
      }
    }
  } catch {
    Write-Log "Disk-Pruefung fehlgeschlagen: $($_.Exception.Message)"
  }

  # 2) Neuestes lokales Backup aelter als 36 h.
  try {
    $latestBackup = Get-ChildItem $backupRoot -Directory -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $latestBackup) {
      Write-Log "Backup-Pruefung: kein lokales Backup unter $backupRoot"
      Send-Alert 'Nexus: kein lokales Backup' "Unter $backupRoot wurde kein lokales Backup gefunden. Bitte backup-create/Zeitplan pruefen." 'error' 'backup-missing'
    } else {
      $ageHours = [math]::Round(((Get-Date) - $latestBackup.LastWriteTime).TotalHours, 1)
      if ($ageHours -gt $BACKUP_MAX_HOURS) {
        Write-Log "Backup zu alt: $($latestBackup.Name) ($ageHours h)"
        Send-Alert 'Nexus: lokales Backup zu alt' "Neuestes lokales Backup $($latestBackup.Name) ist $ageHours Stunden alt (Schwelle: $BACKUP_MAX_HOURS h). Bitte Backup-Task pruefen." 'warn' 'backup-age'
      } else {
        Resolve-Alert 'Nexus: lokales Backup zu alt' 'backup-age' "Neuestes lokales Backup $($latestBackup.Name) ist $ageHours Stunden alt"
      }
      Resolve-Alert 'Nexus: kein lokales Backup' 'backup-missing' "wieder Backups unter $backupRoot vorhanden"
    }
  } catch {
    Write-Log "Backup-Pruefung fehlgeschlagen: $($_.Exception.Message)"
  }

  # 3) TLS-Zertifikat < 20 Tage gueltig (openssl, Fallback certutil).
  try {
    if (-not (Test-Path $certPath)) {
      Write-Log "TLS-Pruefung: Zertifikat fehlt: $certPath"
      Send-Alert 'Nexus: TLS-Zertifikat fehlt' "Zertifikat $certPath wurde nicht gefunden. Bitte cert-renew pruefen." 'error' 'cert-missing'
    } else {
      $expiry = $null
      if (Test-Path $openssl) {
        $raw = ((& $openssl x509 -in $certPath -noout -enddate 2>$null) -join ' ').Trim()
        if ($raw -match 'notAfter\s*=\s*(.+)$') {
          $text = (($matches[1] -replace '\s+', ' ').Trim()) -replace '\s*GMT$', ''
          try {
            $expiry = [datetime]::ParseExact($text, 'MMM d HH:mm:ss yyyy',
              [Globalization.CultureInfo]::InvariantCulture,
              [Globalization.DateTimeStyles]::AssumeUniversal)
          } catch { $expiry = $null }
        }
      }
      if (-not $expiry) {
        # Fallback: certutil (Ausgabe je nach Locale "NotAfter" / "Nicht nach").
        $dump = ((& "$env:SystemRoot\system32\certutil.exe" -dump $certPath 2>$null) -join "`n")
        if ($dump -match '(?:NotAfter|Nicht nach)\s*:\s*(.+)') {
          $text = $matches[1].Trim()
          try {
            $expiry = [datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture,
              [Globalization.DateTimeStyles]::AssumeUniversal)
          } catch { $expiry = $null }
        }
      }
      if (-not $expiry) {
        Write-Log 'TLS-Pruefung: Ablaufdatum nicht lesbar (openssl/certutil)'
      } else {
        $daysLeft = [math]::Floor(($expiry.ToUniversalTime() - (Get-Date).ToUniversalTime()).TotalDays)
        if ($daysLeft -lt $CERT_MIN_DAYS) {
          Write-Log "TLS-Zertifikat laeuft bald ab: $daysLeft Tage"
          Send-Alert 'Nexus: TLS-Zertifikat laeuft ab' "Das TLS-Zertifikat ist noch $daysLeft Tage gueltig (Schwelle: $CERT_MIN_DAYS Tage). Bitte Zertifikatserneuerung pruefen." 'warn' 'cert-expiry'
        } else {
          Resolve-Alert 'Nexus: TLS-Zertifikat laeuft ab' 'cert-expiry' "Zertifikat noch $daysLeft Tage gueltig"
        }
      }
      Resolve-Alert 'Nexus: TLS-Zertifikat fehlt' 'cert-missing' "Zertifikat $certPath wieder vorhanden"
    }
  } catch {
    Write-Log "TLS-Pruefung fehlgeschlagen: $($_.Exception.Message)"
  }

  # 4) Gehaeufte Login-Fehler: > 20 in den letzten 15 Minuten.
  try {
    if (-not (Test-Path $psql)) {
      Write-Log "Login-Fehler-Pruefung uebersprungen: psql fehlt ($psql)"
    } else {
      $pgPassword = Read-NativeEnv 'POSTGRES_PASSWORD'
      if (-not $pgPassword) {
        Write-Log 'Login-Fehler-Pruefung uebersprungen: POSTGRES_PASSWORD fehlt in native.env'
      } else {
        $env:PGPASSWORD = $pgPassword
        $countRaw = (& $psql -h $pgHost -p $pgPort -U $pgUser -d nexus -tA -w -v ON_ERROR_STOP=1 `
          -c "select count(*) from audit_log where action = 'user.login_failed' and created_at > now() - interval '15 minutes';" 2>$null)
        $psqlExit = $LASTEXITCODE
        Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
        if ($psqlExit -ne 0 -or -not $countRaw) {
          Write-Log 'Login-Fehler-Pruefung uebersprungen: Datenbank nicht erreichbar'
        } else {
          $failedLogins = 0
          if ([int]::TryParse(($countRaw -join '').Trim(), [ref]$failedLogins)) {
            if ($failedLogins -gt $LOGIN_MAX_FAILURES) {
              Write-Log "Gehaeufte Login-Fehler: $failedLogins in 15 min"
              Send-Alert 'Nexus: viele fehlgeschlagene Logins' "$failedLogins fehlgeschlagene Anmeldungen in den letzten 15 Minuten (Schwelle: $LOGIN_MAX_FAILURES). Bitte audit_log/Quell-IPs pruefen." 'error' 'login-failures'
            } else {
              Resolve-Alert 'Nexus: viele fehlgeschlagene Logins' 'login-failures' "$failedLogins fehlgeschlagene Anmeldungen in 15 min"
            }
          } else {
            Write-Log "Login-Fehler-Pruefung: unerwartete Ausgabe '$countRaw'"
          }
        }
      }
    }
  } catch {
    Write-Log "Login-Fehler-Pruefung fehlgeschlagen: $($_.Exception.Message)"
  }
}

function Set-Flag([string]$msg, [string]$key = 'readyz', [string]$title = 'Nexus-Server nicht erreichbar') {
  $text = "Nexus-Server: NICHT ERREICHBAR`r`nZeit: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')`r`n$msg`r`n`r`nMassnahme: Tailscale pruefen bzw. 'tailscale up' ausfuehren und anmelden.`r`nLog: $log"
  if (-not $DryRun) { Set-Content -Path $flag -Value $text -Encoding UTF8 }
  Send-Alert -title $title -message $msg -level 'error' -key $key
}

function Clear-Flag([string]$key = 'readyz', [string]$title = 'Nexus-Server nicht erreichbar', [string]$message = 'Health-Check ist wieder gruen; das Stoerungs-Flag auf dem Desktop wurde entfernt.') {
  $had = Test-Path $flag
  if ($had -and -not $DryRun) { Remove-Item -Path $flag -Force }
  # Auch ohne Desktop-Flag den Eskalations-State aufloesen (Meldung genau einmal).
  Resolve-Alert $title $key $message
}

# Betriebspruefungen laufen unabhaengig vom Erreichbarkeits-Check.
Invoke-OpsChecks

$tsExe = 'C:\Program Files\Tailscale\tailscale.exe'
$state = 'Missing'
if (Test-Path $tsExe) {
  $json = & $tsExe status --json 2>$null | ConvertFrom-Json
  if ($json) { $state = [string]$json.BackendState }
}

if ($state -ne 'Running') {
  Write-Log "Tailscale state=$state; keine Aktion"
  Set-Flag "Tailscale-Zustand: $state. Bitte Tailscale verbinden bzw. neu anmelden." 'tailscale' 'Nexus: Tailscale nicht verbunden'
  exit 0
}

$code = (& curl.exe -sk -o NUL -w '%{http_code}' --max-time 8 $health 2>$null).Trim()
if ($code -eq '200') {
  Clear-Flag 'tailscale' 'Nexus: Tailscale nicht verbunden' 'Tailscale ist verbunden.'
  Clear-Flag 'readyz' 'Nexus-Server nicht erreichbar' 'Health-Check ist wieder gruen (readyz=200); das Stoerungs-Flag auf dem Desktop wurde entfernt.'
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

if ($DryRun) {
  Write-Log 'DRYRUN: Stack wuerde neu gestartet (native-stop + Autostart-Task)'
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
  Clear-Flag 'readyz' 'Nexus-Server nicht erreichbar' 'Health-Check ist wieder gruen (readyz=200); das Stoerungs-Flag auf dem Desktop wurde entfernt.'
  Write-Log 'Neustart erfolgreich (readyz=200)'
} else {
  Set-Flag "Neustart fehlgeschlagen (readyz=$code2). Log: $log"
  Write-Log "Neustart fehlgeschlagen (readyz=$code2)"
}
exit 0
