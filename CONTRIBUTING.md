# Beitragen zu Aetos

Danke für Interesse am Projekt! Aetos ist eine selbst gehostete, Ende-zu-Ende
verschlüsselte Chat-/Datei-/Anruf-Plattform (Web, Tauri-Desktop, Windows-Server).
Dieser Leitfaden beschreibt, wie Änderungen sauber eingebracht werden.

## Voraussetzungen

- **Node.js 22** und **Corepack** (`corepack enable`) – pnpm wird über
  `packageManager` in der `package.json` gepinnt.
- **Docker** (für Integrationstests, E2E und die lokale Infrastruktur).
- **Rust** (stable) nur für die Tauri-Apps in `apps/desktop/src-tauri` und
  `apps/manager/src-tauri`.

## Erste Schritte

```powershell
corepack pnpm install
corepack pnpm typecheck
corepack pnpm test
```

Weitere Befehle (Details in [docs/TESTING.md](docs/TESTING.md)):

| Befehl | Zweck |
| --- | --- |
| `corepack pnpm lint` | ESLint über das Monorepo |
| `corepack pnpm test:integration` | API-Integrationstests (echte Postgres/Redis) |
| `corepack pnpm test:e2e` | Playwright-E2E (startet die Docker-Infrastruktur) |
| `corepack pnpm verify:all` | Gesamtlauf (wie CI) |
| `corepack pnpm infra:up` | Lokale Dev-Infrastruktur (Postgres, Redis, …) |

## Git-Hooks

Das Repo enthält Hooks unter `.githooks/` (Commit-Nachricht + Pre-Push:
Force-Push-Schutz, Tests/Typecheck). Aktivieren:

```powershell
git config core.hooksPath .githooks
```

Notausgänge nur bewusst: `SKIP_HOOKS=1`, `SKIP_TESTS=1`, `ALLOW_FORCE=1`.

## Pull Requests

- `main` ist geschützt: Änderungen über **Branch + Pull Request**, direkte Pushes
  werden abgelehnt. Pflicht-Checks (u. a. Quality, Integration, gitleaks,
  CodeQL, cargo-audit) müssen grün sein.
- Bitte kleinteilige, thematisch saubere Commits; **Conventional Commits**
  (`feat(scope): …`, `fix(scope): …`, `docs: …`, `chore(deps): …`).
- Neue Funktionen und Bugfixes brauchen Tests; UI-Texte gehören in **DE und EN**
  (`apps/web/src/i18n/`). Die vollständige i18n-Prüfung läuft in der CI.
- UI-Änderungen müssen die Barrierefreiheits-Baseline (axe) und das
  Performance-Budget (Bundle-Größe) einhalten.

## Sicherheit und Daten

- **Keine echten Secrets** committen (`.env*`, Schlüssel, Tokens, Passphrasen,
  Server-Adressen/private IPs). Gitleaks prüft die gesamte Historie; Test-Fixtures
  nur mit offensichtlichen Dummy-Werten.
- **Schwachstellen nicht als öffentliches Issue melden**, sondern über die
  [Security Policy](SECURITY.md) (privates GitHub-Advisory).
- In Issues/Logs keine Nachrichteninhalte, Schlüssel, Passphrasen oder
  persönlichen Server-Adressen posten. Die E2EE-Architektur sieht ohnehin vor,
  dass Server und Dritte keine Klartexte oder privaten Schlüssel sehen.

## Versionen veröffentlichen (Maintainer)

```powershell
node scripts/bump-version.mjs 1.5.0 --dry-run
node scripts/bump-version.mjs 1.5.0
# CHANGELOG-Eintrag prüfen, Branch + PR, nach Merge:
git tag -a v1.5.0 -m "Aetos 1.5.0"
git push origin v1.5.0
```

Der Release-Workflow baut die Windows-Artefakte, veröffentlicht sie mit
`SHA256SUMS.txt` und erzeugt `latest.json` für das App-Update des Control
Centers. Details: [docs/RELEASE.md](docs/RELEASE.md).

## Lizenz

Mit dem Einreichen eines Beitrags stimmst du zu, dass dein Beitrag unter der
[MIT-Lizenz](LICENSE) dieses Projekts steht.
