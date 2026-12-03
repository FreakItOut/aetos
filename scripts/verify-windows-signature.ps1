#Requires -Version 5.1
<#
.SYNOPSIS
  Prüft Authenticode-Signaturen von EXE/MSI/NSIS-Dateien.

.DESCRIPTION
  Führt `signtool verify /pa /all` und `Get-AuthenticodeSignature` aus.
  Exit 1, wenn eine Signatur fehlt/ungültig ist. Eine nicht vertrauenswürdige
  Kette (z. B. selbstsigniertes Testzertifikat) wird als Warnung gemeldet und
  ist mit `-RequireTrusted` ein Fehler.

.PARAMETER Path
  Dateien oder Verzeichnisse (EXE/MSI werden rekursiv gesucht).

.PARAMETER RequireTrusted
  Nur Status `Valid` akzeptieren (Produktions-/Frisch-Rechner-Prüfung).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true, Position = 0, ValueFromRemainingArguments = $true)]
  [string[]]$Path,
  [string]$SigntoolPath = $env:SIGNTOOL_PATH,
  [switch]$RequireTrusted
)

$ErrorActionPreference = 'Stop'

function Resolve-Signtool {
  param([string]$Explicit)
  if (-not [string]::IsNullOrWhiteSpace($Explicit)) {
    if (Test-Path -LiteralPath $Explicit) { return (Resolve-Path -LiteralPath $Explicit).Path }
    throw "SIGNTOOL_PATH existiert nicht: $Explicit"
  }
  $fromPath = Get-Command signtool.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($fromPath) { return $fromPath.Source }
  foreach ($root in @('C:\Program Files (x86)\Windows Kits\10\bin', 'C:\Program Files\Windows Kits\10\bin')) {
    if (-not (Test-Path -LiteralPath $root)) { continue }
    $candidate = Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue |
      Sort-Object Name -Descending |
      ForEach-Object { Join-Path $_.FullName 'x64\signtool.exe' } |
      Where-Object { Test-Path -LiteralPath $_ } |
      Select-Object -First 1
    if ($candidate) { return $candidate }
  }
  throw 'signtool.exe nicht gefunden (Windows SDK installieren oder SIGNTOOL_PATH setzen).'
}

function Expand-Artifacts {
  param([string[]]$Items)
  $files = New-Object System.Collections.Generic.List[string]
  $expanded = foreach ($item in $Items) {
    # Erlaubt auch `-Path a,b` bzw. `-Path "a;b"` von der Kommandozeile.
    $item -split '[,;]' | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' }
  }
  foreach ($item in $expanded) {
    if (-not (Test-Path -LiteralPath $item)) {
      throw "Pfad fehlt: $item"
    }
    $resolved = (Resolve-Path -LiteralPath $item).Path
    if (Test-Path -LiteralPath $resolved -PathType Container) {
      Get-ChildItem -LiteralPath $resolved -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Extension -in @('.exe', '.msi') } |
        ForEach-Object { $files.Add($_.FullName) }
    } else {
      $files.Add($resolved)
    }
  }
  return @($files | Select-Object -Unique)
}

$signtool = Resolve-Signtool -Explicit $SigntoolPath
$files = Expand-Artifacts -Items $Path
if ($files.Count -eq 0) {
  throw 'Keine EXE/MSI-Dateien zum Prüfen gefunden.'
}

Write-Output "[verify] signtool: $signtool"
$failed = 0
foreach ($file in $files) {
  Write-Output "[verify] ============================================================"
  Write-Output "[verify] FILE=$file"

  $previousEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $verifyOutput = & $signtool verify /pa /all /v $file 2>&1
  $signtoolExit = $LASTEXITCODE
  $ErrorActionPreference = $previousEap
  $signtoolOk = ($signtoolExit -eq 0)
  Write-Output "[verify] SIGNTOOL=$(if ($signtoolOk) { 'OK' } else { 'FAIL' }) (exit $signtoolExit)"

  $signature = Get-AuthenticodeSignature -LiteralPath $file
  $status = [string]$signature.Status
  $signer = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { '-' }
  $timestamp = if ($signature.TimeStamperCertificate) {
    "$($signature.TimeStamperCertificate.Subject) (bis $($signature.TimeStamperCertificate.NotAfter.ToString('u')))"
  } else { '-' }

  $untrusted = $status -in @('UnknownError', 'NotTrusted')
  $structuralFailure = $status -in @('NotSigned', 'HashMismatch', 'Incompatible', 'NotSupportedFileFormat')
  $trust = if ($status -eq 'Valid') { 'trusted' } elseif ($untrusted) { 'untrusted (self-signed/Test)' } else { 'invalid' }

  Write-Output "[verify] STATUS=$status"
  Write-Output "[verify] SIGNER=$signer"
  Write-Output "[verify] TIMESTAMP=$timestamp"
  Write-Output "[verify] TRUST=$trust"

  $ok = $signtoolOk
  if (-not $ok -and $untrusted -and $signature.SignerCertificate) {
    # Selbstsigniert/Test: Kette nicht vertrauenswürdig, Signatur aber vorhanden.
    $ok = $true
    Write-Output "[verify] WARNUNG: Signatur vorhanden, Kette nicht vertrauenswürdig (erwartet bei Testzertifikaten)."
  }
  if ($RequireTrusted -and $status -ne 'Valid') {
    $ok = $false
    Write-Output "[verify] FEHLER: -RequireTrusted gesetzt und Status ist '$status'."
  }
  if ($structuralFailure) {
    $ok = $false
  }
  if (-not $signtoolOk) {
    $detail = ($verifyOutput | Select-Object -First 6) -join ' | '
    Write-Output "[verify] DETAIL=$detail"
  }
  Write-Output "[verify] RESULT=$(if ($ok) { 'OK' } else { 'FAIL' })"
  if (-not $ok) { $failed += 1 }
}

if ($failed -gt 0) {
  Write-Output "[verify] $failed Datei(en) ohne gültige Signatur."
  exit 1
}
Write-Output "[verify] Alle $($files.Count) Datei(en) signiert und konsistent."
exit 0
