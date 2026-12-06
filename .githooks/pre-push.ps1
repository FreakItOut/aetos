# Git pre-push: schuetzt main vor Force-Push und laesst nur gruene Staende durch.
#
# Notausgaenge (bewusst explizit):
#   SKIP_HOOKS=1     alle Pruefungen ueberspringen
#   ALLOW_FORCE=1    Force-Push auf main erlauben
#   SKIP_TESTS=1     nur Force-Push pruefen, keine Tests
#
# Aktivieren:  git config core.hooksPath .githooks

$ErrorActionPreference = 'Stop'

function Fail([string]$message) {
  Write-Host ''
  Write-Host "  X  $message" -ForegroundColor Red
  Write-Host ''
  exit 1
}

if ($env:SKIP_HOOKS -eq '1') {
  Write-Host 'pre-push: SKIP_HOOKS=1 - Pruefungen uebersprungen' -ForegroundColor Yellow
  exit 0
}

# --- Refs von stdin lesen -------------------------------------------------
# Format: <local ref> <local sha> <remote ref> <remote sha>
$refs = @()
foreach ($line in $input) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $parts = $line -split '\s+'
  if ($parts.Count -lt 4) { continue }
  $refs += [pscustomobject]@{
    LocalRef  = $parts[0]
    LocalSha  = $parts[1]
    RemoteRef = $parts[2]
    RemoteSha = $parts[3]
  }
}

$repoRoot = (git rev-parse --show-toplevel).Trim()
Push-Location $repoRoot
try {
  # --- Force-Push-Erkennung ----------------------------------------------
  $forceTargets = @()
  foreach ($ref in $refs) {
    if ($ref.RemoteRef -notmatch '^refs/heads/') { continue }
    if ($ref.RemoteSha -match '^0+$') { continue }          # neuer Branch
    if ($ref.LocalSha -match '^0+$') { continue }           # Loeschen

    # Ist der entfernte Stand ein Vorfahre des lokalen? Dann ist es ein
    # normaler (fast-forward) Push. Sonst wuerde Historie ersetzt.
    git merge-base --is-ancestor $ref.RemoteSha $ref.LocalSha 2>$null
    if ($LASTEXITCODE -ne 0) {
      $forceTargets += $ref.RemoteRef
    }
  }

  if ($forceTargets.Count -gt 0) {
    $list = ($forceTargets -join ', ')
    if ($env:ALLOW_FORCE -ne '1') {
      Fail "Force-Push erkannt ($list). Das ueberschreibt die Historie.`n     Wenn du das wirklich willst: `$env:ALLOW_FORCE=1; git push --force"
    }
    Write-Host "pre-push: Force-Push auf $list ausdruecklich erlaubt (ALLOW_FORCE=1)" -ForegroundColor Yellow
  }

  if ($env:SKIP_TESTS -eq '1') {
    Write-Host 'pre-push: SKIP_TESTS=1 - Tests uebersprungen' -ForegroundColor Yellow
    exit 0
  }

  # --- Typecheck + Tests --------------------------------------------------
  Write-Host 'pre-push: Typecheck ...' -ForegroundColor Cyan
  corepack pnpm typecheck
  if ($LASTEXITCODE -ne 0) { Fail 'Typecheck fehlgeschlagen - Push abgebrochen.' }

  Write-Host 'pre-push: Tests ...' -ForegroundColor Cyan
  corepack pnpm test
  if ($LASTEXITCODE -ne 0) { Fail 'Tests fehlgeschlagen - Push abgebrochen.' }

  Write-Host 'pre-push: alles gruen' -ForegroundColor Green
  exit 0
} finally {
  Pop-Location
}
