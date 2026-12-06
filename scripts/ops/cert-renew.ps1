param(
  [switch]$Force
)

$ErrorActionPreference = 'SilentlyContinue'
$data = 'C:\ProgramData\Nexus'
$log = Join-Path $data 'cert-renew.log'
$flag = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Nexus-Server-Status.txt'
$setup = 'C:\Users\user\AppData\Local\Aetos Control Center\nexus-setup.exe'
$health = 'https://chat.example.com:8443/readyz'
$alert = Join-Path $data 'alert.ps1'
$certPath = Join-Path $data 'certs\cert.pem'
$openssl = 'C:\Program Files\FireDaemon OpenSSL 3\bin\openssl.exe'

function Write-Log([string]$msg) {
  Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg)
}

# Nur erneuern, wenn das Zertifikat tatsaechlich bald ablaeuft (verhindert
# unnoetige Neustarts durch den woechentlichen Task).
if (-not $Force -and (Test-Path $certPath) -and (Test-Path $openssl)) {
  & $openssl x509 -in $certPath -noout -checkend 2160000 *> $null
  if ($LASTEXITCODE -eq 0) {
    $endRaw = (& $openssl x509 -in $certPath -noout -enddate 2>$null) -replace '^notAfter=', ''
    Write-Log "Zertifikat noch > 25 Tage gueltig (bis $($endRaw.Trim())); keine Erneuerung"
    exit 0
  }
  Write-Log 'Zertifikat laeuft in weniger als 25 Tagen ab; Erneuerung wird gestartet'
}

Write-Log 'Zertifikatserneuerung startet'
Disable-ScheduledTask -TaskName 'Nexus Native Watchdog' -ErrorAction SilentlyContinue | Out-Null

& $setup --dir $data tailscale-cert
$certCode = $LASTEXITCODE
Write-Log "tailscale-cert exit=$certCode"

if ($certCode -ne 0) {
  Set-Content -Path $flag -Value ("Nexus-Server: Zertifikatserneuerung fehlgeschlagen.`r`nZeit: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')`r`nBitte Tailscale pruefen und 'tailscale-cert' erneut ausfuehren.`r`nLog: $log") -Encoding UTF8
  & $alert -Title 'Nexus-Zertifikat konnte nicht erneuert werden' -Message "tailscale-cert exit=$certCode. Bitte Tailscale pruefen; das alte Zertifikat laeuft am 28.02.2027 ab." -Level 'error' -Tag 'cert' -Key 'cert-renew' -Data $data
  Enable-ScheduledTask -TaskName 'Nexus Native Watchdog' -ErrorAction SilentlyContinue | Out-Null
  exit 2
}

& $setup --dir $data native-stop | Out-Null
Start-ScheduledTask -TaskName 'Nexus Native Autostart'

$deadline = (Get-Date).AddSeconds(300)
$code = '000'
do {
  Start-Sleep -Seconds 5
  $code = (& curl.exe -sk -o NUL -w '%{http_code}' --max-time 8 $health 2>$null).Trim()
} while ($code -ne '200' -and (Get-Date) -lt $deadline)

Write-Log "readyz=$code"
if ($code -ne '200') {
  Set-Content -Path $flag -Value ("Nexus-Server: Neustart nach Zertifikatserneuerung fehlgeschlagen (readyz=$code).`r`nZeit: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')`r`nLog: $log") -Encoding UTF8
  & $alert -Title 'Nexus-Neustart nach Zertifikatserneuerung fehlgeschlagen' -Message "readyz=$code nach native-stop/start. Log: $log" -Level 'error' -Tag 'cert' -Key 'cert-renew-restart' -Data $data
} else {
  & $alert -Title 'Nexus-Zertifikat erneuert' -Message "Neues Zertifikat aktiv, readyz=200. Naechste Erneuerung: monatlich." -Level 'info' -Tag 'cert'
  & $alert -Title 'Nexus-Zertifikat konnte nicht erneuert werden' -Message 'erledigt: Zertifikat erfolgreich erneuert.' -Level 'info' -Tag 'cert' -Key 'cert-renew' -Data $data
  & $alert -Title 'Nexus-Neustart nach Zertifikatserneuerung fehlgeschlagen' -Message 'erledigt: Neustart nach Zertifikatserneuerung erfolgreich.' -Level 'info' -Tag 'cert' -Key 'cert-renew-restart' -Data $data
}

Enable-ScheduledTask -TaskName 'Nexus Native Watchdog' -ErrorAction SilentlyContinue | Out-Null
Write-Log 'Zertifikatserneuerung beendet'
exit 0
