$ErrorActionPreference = 'SilentlyContinue'
$data = 'C:\ProgramData\Nexus'
$log = Join-Path $data 'autostart-wrapper.log'
$flag = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Nexus-Server-Status.txt'
$manager = 'C:\Users\user\AppData\Local\Nexus Server Control Center\nexus-manager.exe'
$ts = 'C:\Program Files\Tailscale\tailscale.exe'

function Write-Log([string]$msg) {
  Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg)
}

$ready = $false
for ($i = 0; $i -lt 36; $i++) {
  if (Test-Path $ts) {
    $json = & $ts status --json 2>$null | ConvertFrom-Json
    if ($json -and $json.BackendState -eq 'Running' -and $json.Self.TailscaleIPs) {
      $ready = $true
      break
    }
  }
  Start-Sleep -Seconds 5
}

if (-not $ready) {
  Write-Log 'Tailscale nicht bereit; Autostart abgebrochen'
  Set-Content -Path $flag -Value ("Nexus-Server: Tailscale nicht bereit.`r`nZeit: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')`r`nBitte 'tailscale up' ausfuehren und anmelden.`r`nLog: $log") -Encoding UTF8
  exit 2
}

Write-Log 'Tailscale bereit; starte Manager-Autostart'
& $manager --native-autostart
$code = $LASTEXITCODE
Write-Log "Manager-Autostart exit=$code"
exit $code
