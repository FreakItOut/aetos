param(
  [switch]$Apply
)

$ErrorActionPreference = 'Stop'

# Kopiert die versionierten Ops-Skripte nach C:\ProgramData\Nexus und ersetzt
# dabei die oeffentlichen Platzhalter durch die lokalen Werte aus
# local-values.json (gitignored). Ohne -Apply nur Trockenlauf.

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$valuesPath = Join-Path $repoRoot 'local-values.json'
$sourceDir = $PSScriptRoot
$targetDir = 'C:\ProgramData\Nexus'

if (-not (Test-Path $valuesPath)) {
  throw "local-values.json fehlt: $valuesPath"
}

$config = Get-Content $valuesPath -Raw | ConvertFrom-Json
$replacements = @{}
foreach ($prop in $config.replacements.PSObject.Properties) {
  $replacements[$prop.Name] = [string]$prop.Value
}
if ($replacements.Count -eq 0) { throw 'Keine replacements in local-values.json' }

# deploy-local.ps1 selbst wird nicht mitkopiert (es ist ein Repo-Werkzeug,
# kein Betriebsskript auf dem Server).
$files = Get-ChildItem $sourceDir -File |
  Where-Object { $_.Extension -in '.ps1', '.vbs' -and $_.Name -ne 'deploy-local.ps1' }
if ($files.Count -eq 0) { throw "Keine Skripte in $sourceDir" }

function ConvertTo-NormalizedText([string]$value) {
  return $value.Replace("`r`n", "`n")
}

function Get-TextEncoding([string]$path) {
  # Bestehende Datei: ihre Zeilenenden beibehalten (Betriebsskripte sind CRLF,
  # das Repo ist LF). Neue Datei: CRLF, wie auf diesem Server ueblich.
  if (Test-Path $path) {
    $existing = [System.IO.File]::ReadAllText($path)
    if ($existing.Contains("`r`n")) { return "`r`n" }
    if ($existing.Contains("`n")) { return "`n" }
  }
  return "`r`n"
}

$changed = 0
$written = 0
foreach ($file in $files) {
  $text = [System.IO.File]::ReadAllText($file.FullName)
  $rendered = $text
  foreach ($placeholder in $replacements.Keys) {
    $rendered = $rendered.Replace($placeholder, $replacements[$placeholder])
  }
  $target = Join-Path $targetDir $file.Name

  $isNew = -not (Test-Path $target)
  $differs = $isNew -or ((ConvertTo-NormalizedText ([System.IO.File]::ReadAllText($target))) -ne (ConvertTo-NormalizedText $rendered))

  if (-not $differs) {
    Write-Host ("unveraendert {0}" -f $file.Name) -ForegroundColor DarkGray
    continue
  }

  $changed++
  Write-Host ($(if ($isNew) { "NEU      {0}" } else { "AENDERN  {0}" }) -f $file.Name) -ForegroundColor Yellow

  if ($Apply) {
    if (-not (Test-Path $targetDir)) { New-Item -ItemType Directory -Path $targetDir -Force | Out-Null }
    $newline = Get-TextEncoding $target
    $out = (ConvertTo-NormalizedText $rendered).Replace("`n", $newline)
    [System.IO.File]::WriteAllText($target, $out, (New-Object System.Text.UTF8Encoding($false)))
    $written++
    Write-Host ("         geschrieben {0}" -f $target) -ForegroundColor Green
  }
}

if (-not $Apply) {
  Write-Host ""
  Write-Host ("Trockenlauf: {0} Datei(en) wuerden sich aendern. Mit -Apply schreiben." -f $changed) -ForegroundColor Cyan
  if ($changed -gt 0) { exit 0 }
} else {
  Write-Host ("Fertig: {0} Datei(en) geschrieben, {1} unveraendert." -f $written, ($files.Count - $written)) -ForegroundColor Green
}
