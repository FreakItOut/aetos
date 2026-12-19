# Release-Prozess & Code-Signing — Nexus

**Stand:** 27.11.2026 · **Version:** 0.1.0
**Gilt für:** Windows-Desktop-Client, Nexus Server Control Center (Manager),
CI und Browser-E2E.
**Nicht enthalten:** Deployment von API/Web, Datenbank-Migrationen im Betrieb,
Infrastruktur-Provisionierung.

Die Workflows in `.github/workflows/` sind für ein GitHub-Repository
vorbereitet. Das Arbeitsverzeichnis ist derzeit **kein Git-Repository**; die
Dateien sind deshalb lokal nicht ausführbar, aber vollständig validierbar
(siehe [Abschnitt 10](#10-lokale-prüfung-der-workflows)). Alle Annahmen stehen
in [Abschnitt 11](#11-annahmen-und-grenzen).

---

## 1. Überblick: Workflows und Trigger

| Workflow | Datei                           | Trigger                                                      | Inhalt                                                                                                                                                |
| -------- | ------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| CI       | `.github/workflows/ci.yml`      | `push` auf `main`, jeder `pull_request`, `workflow_dispatch` | Job `quality`: Lint → Typecheck → Unit-Tests → Build. Job `integration`: echte Postgres 17 + Redis 7. Job `compose`: validiert Dev- und Prod-Compose. |
| E2E      | `.github/workflows/e2e.yml`     | `workflow_dispatch`, nächtlich `0 3 * * *` (UTC)             | Docker-Compose-Stack (Postgres, Redis, SeaweedFS, LiveKit) + Playwright-Chromium.                                                                     |
| Desktop  | `.github/workflows/desktop.yml` | Tags `v*`, `workflow_dispatch`                               | Windows-x64-Release: portable EXE, NSIS, MSI, `SHA256SUMS.txt`; optionale Signierung.                                                                 |
| Manager  | `.github/workflows/manager.yml` | Tags `v*`, `workflow_dispatch`                               | Windows-x64-Release des Server Control Centers: NSIS + portable EXE, `SHA256SUMS.txt`, eingebetteter Update-Public-Key, optionale Authenticode-Signierung. |

Alle Workflows setzen `permissions: contents: read` und eine
Concurrency-Gruppe mit `cancel-in-progress: true`. Es gibt **kein**
`pull_request_target` und keine Secrets in PR-getriggerten Jobs. Der
Desktop-Workflow läuft nur bei Tags oder manuell, nie auf Fork-PRs.

### CI (`ci.yml`)

- **quality** (`ubuntu-latest`): Node.js 22, pnpm 12.23.0 via
  `packageManager`/Corepack, pnpm-Store-Cache über `actions/setup-node@v4`.
  Reihenfolge: `pnpm install --frozen-lockfile` → `pnpm lint` →
  `pnpm typecheck` → `pnpm test` → `pnpm build`.
- **integration** (`ubuntu-latest`): Service-Container
  `postgres:17-alpine` (DB `nexus_test`, User `nexus`, Passwort
  `nexus-dev-password`) und `redis:7-alpine`, beide mit Healthcheck. Die URLs
  werden als `NEXUS_TEST_DATABASE_URL` / `NEXUS_TEST_REDIS_URL` gesetzt.
  Die Migrationen führt der Test-Harness selbst aus
  (`drizzle-orm/node-postgres/migrator`); CI migriert nicht separat.
- **compose** (`ubuntu-latest`): validiert die Entwicklungs-Compose
  (`docker compose -f infra/docker-compose.yml config --quiet`) **und** die
  Produktions-Compose mit der Vorlage
  (`docker compose --env-file .env.production.example -f infra/docker-compose.prod.yml config --quiet`).
  Zusätzlich laufen die Deploy-Check-Unit-Tests
  (`corepack pnpm test:deploy-check`, `node --test`), die
  `scripts/deploy-check.mjs` gegen gültige/ungültige Env-Varianten prüfen.

### E2E (`e2e.yml`)

1. Node.js 22 + pnpm, `pnpm install --frozen-lockfile`.
2. `pnpm exec playwright install --with-deps chromium`.
3. Runner-IPv4 ermitteln und als `LIVEKIT_NODE_IP` exportieren
   (`pickLanIp` aus `scripts/infra-rtc.mjs`, Fallback `hostname -I`).
4. `pnpm infra:up`, `pnpm infra:storage`, `pnpm infra:rtc`.
5. `pnpm test:e2e` (startet eine isolierte API auf 8081, Web auf 5174 und
   führt die Playwright-Specs aus).
6. Bei Fehler: `playwright-report/`, `test-results/` und die Server-Logs aus
   `/tmp/nexus-e2e-*` als Artefakt (`e2e-failure-…`, 14 Tage).
7. Immer: `docker compose … down -v`.

### Desktop (`desktop.yml`)

1. `windows-latest`, Node.js 22, pnpm, Rust stable (MSVC).
2. **Serverneutral:** Es gibt keine Pflicht-URL mehr. Release-Builds backen
   **keine** API-Basis ein; der Client fragt die Server-Adresse beim ersten
   Start ab (`ServerSetupGate`) und speichert sie lokal. Dadurch enthalten die
   veröffentlichten Artefakte keine Infrastruktur-Angaben des Erstellers.
3. **Optional feste URL:** Für eine eigene, feste Auslieferung kann beim
   lokalen Build `VITE_API_URL` gesetzt werden (`build.mjs` prüft Format und
   `/api/v1`). Der CI-Release-Build ignoriert die Variable bewusst.
4. **Lokaler Ausnahmefall:** Mit `allow_localhost=true` wird gegen
   `http://localhost:8080/api/v1` gebaut, mit deutlicher Warnung und
   dem Artefakt-Suffix `-localhost`.
5. Ohne Signierungs-Secrets: normaler, unsignierter Build über
   `pnpm desktop:build` (kein Fehlschlag).
6. Mit `WINDOWS_CERTIFICATE_BASE64` + `WINDOWS_CERTIFICATE_PASSWORD`: PFX
   importieren, Thumbprint ermitteln und als temporäre Tauri-Config über
   `--config` an `tauri build` geben (Tauri signiert EXE/Installer inkl.
   Timestamp). Danach signiert `scripts/sign-windows.mjs --skip-if-signed`
   fehlende Artefakte nach und `scripts/verify-windows-signature.ps1` prüft
   EXE, NSIS und MSI (`signtool verify /pa /all` + `Get-AuthenticodeSignature`).
7. `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` werden
   an den Build durchgereicht, sofern gesetzt.
8. `SHA256SUMS.txt` wird **nach** der Signierung erzeugt und alle Artefakte
   werden als `nexus-desktop-windows` (bzw. `-localhost`) hochgeladen
   (30 Tage).

### Manager (`manager.yml`)

1. `windows-latest`, Node.js 22, pnpm, Rust stable (MSVC).
2. **Pflicht-Key:** `NEXUS_UPDATE_PUBLIC_KEY` kommt aus
   `vars.NEXUS_UPDATE_PUBLIC_KEY`; fehlt er oder ist er kein 32-Byte-Ed25519-
   Base64, schlägt der Job **vor** dem Build fehl.
3. `pnpm install --frozen-lockfile`, dann
   `pnpm --filter @nexus/manager tauri build`.
4. `beforeBuildCommand` baut Web-UI und Server-Bundle; der Public Key wird via
   `option_env!("NEXUS_UPDATE_PUBLIC_KEY")` in die Rust-Binary eingebettet.
5. Optional Authenticode: PFX aus Secrets importieren → Thumbprint →
   `scripts/sign-windows.mjs` signiert portable EXE und NSIS-Installer mit
   Timestamp; `scripts/verify-windows-signature.ps1` prüft die Signatur.
6. `SHA256SUMS.txt` (nach der Signierung) erzeugen und Artefakte als
   `nexus-manager-windows` hochladen (30 Tage).

---

## 2. Versionierung

Nexus folgt **SemVer** (`MAJOR.MINOR.PATCH`). Solange die öffentliche API und
das Datenformat nicht stabil sind, bleibt `MAJOR` bei `0`; breaking Changes
erhöhen `MINOR`.

### Synchron zu halten

| Datei                                    | Feld              | Relevanz                                                    |
| ---------------------------------------- | ----------------- | ----------------------------------------------------------- |
| `package.json` (Root)                    | `version`         | Workspace-/Tooling-Version                                  |
| `apps/api/package.json`                  | `version`         | API-Paket                                                   |
| `apps/web/package.json`                  | `version`         | Web-Bundle                                                  |
| `apps/desktop/package.json`              | `version`         | Desktop-Paket                                               |
| `apps/desktop/src-tauri/tauri.conf.json` | `version`         | **Installer-/Produktversion** (NSIS/MSI, Fenster-Metadaten) |
| `apps/desktop/src-tauri/Cargo.toml`      | `package.version` | Rust-Crate; `Cargo.lock` danach neu erzeugen/committen      |
| `apps/manager/package.json`              | `version`         | Manager-Paket, Bundle-`version.json`                        |
| `apps/manager/src-tauri/tauri.conf.json` | `version`         | **Installer-/Produktversion** des Managers                  |
| `apps/manager/src-tauri/Cargo.toml`      | `package.version` | Rust-Crate; `Cargo.lock` danach neu erzeugen/committen      |

Die Pakete unter `packages/*` sind interne, private Workspace-Pakete. Sie können
aus Konsistenzgründen mitgezogen werden, sind aber nicht Teil des
Desktop-/Manager-Release-Artefakts.

### Ablauf

1. Zielversion festlegen, z. B. `0.2.0`.
2. Version setzen: `node scripts/bump-version.mjs <x.y.z> [--dry-run]`
   aktualisiert `apps/{web,desktop,manager}/package.json`, beide
   `tauri.conf.json`, beide `Cargo.toml`/`Cargo.lock` (Workspace-Paket) und
   legt den CHANGELOG-Abschnitt an. Danach `Cargo.lock` mit `cargo check`
   verifizieren und die Änderung committen. Der frühere Weg (alle Dateien
   von Hand) bleibt gültig; `apps/api/package.json` und Root-`package.json`
   führt das Skript bewusst nicht mit.
3. Konsistenz prüfen:

   ```powershell
   Select-String -Path package.json,apps/api/package.json,apps/web/package.json,apps/desktop/package.json,apps/desktop/src-tauri/tauri.conf.json -Pattern '"version": "0\.2\.0"'
   Select-String -Path apps/desktop/src-tauri/Cargo.toml -Pattern '^version = "0\.2\.0"'
   ```

4. `corepack pnpm install --frozen-lockfile` (Lockfile muss unverändert
   installierbar sein).
5. Release Notes schreiben (GitHub Release) und den Tag setzen:

   ```powershell
   git tag -a v0.2.0 -m "Nexus 0.2.0"
   git push origin v0.2.0
   ```

Der Tag `v0.2.0` startet `.github/workflows/desktop.yml`. Der Workflow baut die
Artefakte, signiert optional und lädt sie hoch; er **erstellt kein** GitHub
Release. Das Veröffentlichen der Release Notes/Assets bleibt ein manueller
Schritt.

> **Pre-Releases:** `v0.2.0-rc.1` ist als Tag zulässig. WiX/MSI ist bei der
> Produktversion auf drei numerische Komponenten beschränkt; wenn der MSI-Build
> bei einem Pre-Release scheitert, nur NSIS und portable EXE veröffentlichen
> oder die Pre-Release-Version ohne Suffix bauen.

---

## 3. Release-Checkliste

### Vor dem Tag

- [ ] `main` ist grün: CI `quality` + `integration` + `compose` erfolgreich
      (inkl. Prod-Compose gegen `.env.production.example`).
- [ ] E2E manuell oder nächtlich erfolgreich (insbesondere `call`,
      `call-owner-leave`, `keybackup`).
- [ ] Version in allen Dateien aus Abschnitt 2 synchron; `Cargo.lock`
      aktualisiert.
- [ ] Release Notes / Known Issues vorbereitet.
- [ ] Produktions-API deployed und erreichbar; der Client fragt die Adresse
      beim ersten Start ab (keine eingebackene URL im Release).
- [ ] `PUBLIC_API_URL` der API liefert dieselbe erreichbare Basis (Clients
      leiten daraus die WebSocket-URL ab).
- [ ] Signierungs-Secrets aktuell und nicht abgelaufen (falls signiert wird).
- [ ] `pnpm verify:all` lokal **oder** CI-äquivalenter Lauf grün (Docker
      erforderlich).
- [ ] Desktop-Build lokal gegengeprüft (mindestens `--debug --no-bundle`).

### Tag und Build

- [ ] Tag `vX.Y.Z` gepusht.
- [ ] `Desktop (Windows)`-Workflow erfolgreich; alle drei Artefakte vorhanden.
- [ ] `SHA256SUMS.txt` vorhanden und plausibel.
- [ ] Signatur geprüft (falls Secrets gesetzt):
      `pwsh -File scripts/verify-windows-signature.ps1 -Path <artefakte>`.

### Nach dem Build

- [ ] Artefakte heruntergeladen und Checksummen verifiziert
      (Abschnitt 6).
- [ ] Smoke-Test auf einem frischen Windows-10/11-x64-System:
      Installation (NSIS **und** MSI), Start, Login, Nachricht senden,
      Neustart ohne Update.
- [ ] Portable EXE startet ohne Installation (WebView2 vorhanden).
- [ ] Release Notes mit Version, Checksummen-Hinweis, bekannten Limits und
      Signierungsstatus veröffentlichen.
- [ ] Alte Releases/Artefakte nicht löschen (Rollback, Abschnitt 8).
- [ ] Nach 24–48 h: Fehlerberichte/SmartScreen-Rückmeldungen sichten.

---

## 4. Build-Kommandos

### Lokal (Windows, unsigniert)

```powershell
corepack pnpm install --frozen-lockfile

# Serverneutraler Release-Build (wie CI):
$env:TAURI_RELEASE = '1'
corepack pnpm desktop:build

# Optional: feste Server-URL einbacken (nur fuer eine eigene Auslieferung):
$env:VITE_API_URL = 'https://nexus.example.com/api/v1'
corepack pnpm desktop:build
```

`TAURI_RELEASE=1` erzeugt einen serverneutralen Build (keine URL eingebacken).
Wird zusätzlich `VITE_API_URL` gesetzt, muss sie absolut mit `https://` sein,
auf `/api/v1` enden und darf nicht auf `localhost` zeigen. Ohne
`TAURI_RELEASE` baut `apps/desktop/scripts/build.mjs` gegen
`http://localhost:8080/api/v1` und warnt.

### Nur kompilieren (schnelle Verifikation, kein Installer)

```powershell
corepack pnpm --filter "@nexus/desktop" tauri build --debug --no-bundle
# -> apps/desktop/src-tauri/target/debug/nexus-desktop.exe
```

### Über GitHub Actions

```powershell
# Manueller Lauf (serverneutral):
gh workflow run desktop.yml

# Nur für lokale Tests: erzeugt ein Artefakt mit Suffix "-localhost".
gh workflow run desktop.yml -f allow_localhost=true

# Release-Lauf über Tag (serverneutral):
git tag -a v0.2.0 -m "Nexus 0.2.0"
git push origin v0.2.0
```

Tag-Builds (`v*`) und manuelle Läufe erzeugen denselben serverneutralen Build:
keine API-Basis, kein `localhost`. Nur `allow_localhost=true` baut bewusst gegen
`http://localhost:8080/api/v1` (Testartefakt mit Suffix `-localhost`).

Der Workflow lädt ein Artefakt `nexus-desktop-windows` (bzw.
`nexus-desktop-windows-localhost` im lokalen Ausnahmefall) mit folgender Struktur
(relativ zum gemeinsamen Release-Verzeichnis):

```text
nexus-desktop.exe
bundle/nsis/Nexus_0.2.0_x64-setup.exe
bundle/msi/Nexus_0.2.0_x64_en-US.msi
SHA256SUMS.txt
```

### Signierter Build über den Workflow

Signiert wird ausschließlich über Secrets (Abschnitt 5). Es gibt **kein**
zusätzliches Kommando: Sind `WINDOWS_CERTIFICATE_BASE64` und
`WINDOWS_CERTIFICATE_PASSWORD` gesetzt, wählt der Workflow automatisch den
signierten Build-Pfad; andernfalls baut er unsigniert weiter.

---

## 5. Signing

### 5.1 Zwei getrennte Signaturen

| Signatur                 | Zweck                                         | Secrets                                                           | Wirkung                                                                                   |
| ------------------------ | --------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Windows Authenticode** | Vertrauen/SmartScreen für EXE, NSIS, MSI      | `WINDOWS_CERTIFICATE_BASE64`, `WINDOWS_CERTIFICATE_PASSWORD`      | Signiert die Binaries mit einem Code-Signing-Zertifikat.                                  |
| **Tauri-Updater**        | Kryptografische Signatur der Update-Artefakte | `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Nur relevant, wenn der Updater aktiviert ist und `createUpdaterArtifacts` erzeugt werden. |

Die beiden Schlüssel sind **nicht** austauschbar. Authenticode schützt die
Windows-Installation; der Tauri-Updater-Schlüssel schützt den Update-Kanal.

### 5.2 Authenticode-Zertifikat beschaffen

1. Code-Signing-Zertifikat bei einer öffentlich vertrauenswürdigen CA kaufen
   (z. B. DigiCert, Sectigo, GlobalSign). Für SmartScreen-Reputation ist ein
   **EV-Zertifikat** deutlich besser, aber kein garantierter Sofort-Schutz.
2. Identitätsprüfung des Unternehmens/Projekts durchlaufen (kann mehrere Tage
   dauern).
3. Ein **exportierbares PFX** mit privatem Schlüssel erzeugen. Der Workflow
   unterstützt derzeit ausschließlich PFX-Import. **OV/EV-Zertifikate** werden
   von CAs häufig auf Hardware-Token/HSM oder Cloud-Signing-Diensten
   ausgeliefert; diese benötigen einen `signCommand`/Signing-Service und sind
   **nicht** Teil dieses Gerüsts. Für SmartScreen ist EV meist besser, aber
   kein garantierter Sofort-Schutz.
4. PFX und Passwort nur in einem Secret-Store ablegen; PFX nach dem Upload
   lokal löschen. Niemals `*.pfx`, `*.p12`, `*.pem`, `*.key`, `*.b64` oder
   Passwörter committen (`.gitignore`/`.dockerignore` decken das ab).
5. **Timestamping:** Jede Signatur erhält einen RFC-3161-Zeitstempel
   (`/tr` + `/td SHA256`), damit sie nach Ablauf des Zertifikats gültig bleibt.
   Der Standard ist `http://timestamp.digicert.com`; abweichend über
   `WINDOWS_TIMESTAMP_URL` setzbar. Ohne Timestamp wäre die Signatur nur bis
   zum Zertifikatsablauf gültig.
6. **Rotation:** Neues Zertifikat bei der CA beantragen, PFX/Secret ersetzen,
   Thumbprint ändern sich automatisch. Alte Signaturen bleiben durch den
   Timestamp prüfbar; Releases vor dem Wechsel mit dem alten Zertifikat
   ausliefern. Bei Kompromittierung: CA-Revocation, Secrets löschen, neues
   Zertifikat, Patch-Release.

### 5.3 Secrets und Variablen setzen

Repository → Settings → Secrets and variables → Actions:

| Name                                 | Typ                    | Pflicht                                                  | Inhalt                                                                       |
| ------------------------------------ | ---------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `NEXUS_UPDATE_PUBLIC_KEY`            | **Variable** (`vars.`) | **ja** für Manager-Release                               | 32-Byte-Ed25519-Public-Key (base64) für den Update-Feed                      |
| `WINDOWS_CERTIFICATE_BASE64`         | Secret                 | nein                                                     | Base64 des PFX                                                               |
| `WINDOWS_CERTIFICATE_PASSWORD`       | Secret                 | nein                                                     | PFX-Passwort                                                                 |
| `TAURI_SIGNING_PRIVATE_KEY`          | Secret                 | nein                                                     | Inhalt (oder Pfad) des Tauri-Updater-Private-Keys                            |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Secret                 | nein                                                     | Passwort des Updater-Keys                                                    |

```powershell
# PFX als Base64 in die Zwischenablage (oder direkt an gh):
$base64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes('C:\secure\nexus-codesign.pfx'))
$base64 | gh secret set WINDOWS_CERTIFICATE_BASE64
gh secret set WINDOWS_CERTIFICATE_PASSWORD
```

Eine API-URL-Variable ist **nicht** nötig: Release-Builds sind serverneutral.

Der Workflow bäckt bewusst keine API-Basis ein. Ein `workflow_dispatch` mit
`allow_localhost=true` ist die **einzige** Ausnahme und erzeugt ein Artefakt
mit dem Suffix `-localhost`; dieser Build ist nicht für die Auslieferung
bestimmt.

Falls Secrets auf **Environment**-Ebene liegen, muss der Job im Workflow ein
`environment:` erhalten; das aktuelle Gerüst nutzt Repository-/Organisations-
Secrets ohne Environment.

### 5.4 Was die Workflows mit dem Zertifikat machen

1. Prüft, ob beide Authenticode-Secrets nicht leer sind. Fehlt eines, baut der
   Job unsigniert weiter (Warnung, kein Fehlschlag).
2. Schreibt das PFX nach `$RUNNER_TEMP`, importiert es nach
   `Cert:\CurrentUser\My` und wählt das Zertifikat mit privatem Schlüssel. Die
   PFX-Datei wird direkt nach dem Import gelöscht; der Runner ist ephemer.
3. Setzt `WINDOWS_CERTIFICATE_SHA1=<Thumbprint>` für die Signier-/Prüfschritte.
4. **Desktop:** Tauri erhält eine temporäre Config
   (`certificateThumbprint` + `timestampUrl`) und signiert EXE/Installer beim
   Bundling. **Manager:** wird unsigniert gebaut.
5. **Nachsignieren:** `node scripts/sign-windows.mjs <dateien>` signiert
   EXE/MSI/NSIS mit
   `signtool sign /fd SHA256 /tr <timestamp> /td SHA256 /sha1 <thumbprint>`
   (Desktop mit `--skip-if-signed`, damit Tauri-signierte Artefakte unberührt
   bleiben). Timestamp-URL: `WINDOWS_TIMESTAMP_URL`, Default
   `http://timestamp.digicert.com`.
6. **Prüfen:** `scripts/verify-windows-signature.ps1` führt
   `signtool verify /pa /all` und `Get-AuthenticodeSignature` aus und meldet
   Status, Signer und Timestamp. Exit 1 bei fehlender/ungültiger Signatur;
   eine nicht vertrauenswürdige Kette (selbstsigniert) ist nur mit
   `-RequireTrusted` ein Fehler.
7. Erst **danach** entsteht `SHA256SUMS.txt` — die Checksummen decken die
   signierten Bytes ab.

PFX und Passwort werden nie als Repository-Datei oder Log ausgegeben; der
Thumbprint ist öffentlich und erscheint lediglich im Build-Log. Das Passwort
wird nur als Secret-Umgebungsvariable an PowerShell übergeben.

### 5.5 SmartScreen

- Unsigned Builds lösen „Windows hat den Start dieser App verhindert“ bzw.
  „Unbekannter Herausgeber“ aus.
- Ein gültiges Authenticode-Zertifikat zeigt den Herausgeber, garantiert aber
  **keine** sofortige Reputationsfreigabe. Neue Zertifikate/Versionen können
  weiterhin eine Warnung erhalten, bis Microsoft Reputation aufgebaut hat.
- EV-Zertifikate haben in der Regel eine bessere Startreputation, beseitigen
  aber nicht jede Warnung.
- Bei falscher Signatur/abgelaufenem Zertifikat: neues Patch-Release bauen,
  Zertifikat erneuern, ggf. CA-Revocation einleiten.

### 5.6 Tauri-Updater-Signatur

Beide Tauri-Apps (Desktop-Client und Control Center) nutzen den Tauri-Updater
mit demselben Ed25519-Schlüsselpaar:

- `apps/desktop/src-tauri/tauri.conf.json` und
  `apps/manager/src-tauri/tauri.conf.json` setzen
  `bundle.createUpdaterArtifacts: true`, `plugins.updater.pubkey` und
  `plugins.updater.endpoints`:
  - Control Center: `https://github.com/FreakItOut/aetos/releases/latest/download/latest.json`
  - Desktop-Client: `https://github.com/FreakItOut/aetos/releases/latest/download/latest-client.json`
- Der Release-Workflow erzeugt beide Feeds aus den `.sig`-Dateien
  (`Aetos-Control-Setup.exe.sig`, `Aetos-Client-Setup.exe.sig`) und dem
  CHANGELOG und veröffentlicht sie im Release (Details Abschnitt 9).
  Tag und Version in den `tauri.conf.json` müssen übereinstimmen, sonst bricht
  der Workflow vor dem Veröffentlichen ab.
- `TAURI_SIGNING_PRIVATE_KEY` (Key-Inhalt oder Pfad) und
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` müssen als Secrets gesetzt sein; ohne
  sie bricht ein Release-Build (`TAURI_RELEASE=1`) mit klarer Meldung ab.
  Lokale/Dispatch-Builds ohne Schlüssel schalten `createUpdaterArtifacts`
  automatisch per `--config` ab (`apps/desktop/scripts/build.mjs`, `manager.yml`)
  und erzeugen keine `.sig`-Dateien.
- Der öffentliche Schlüssel steht im Repo, der private niemals.

Schlüsselpaar erzeugen (nur falls rotiert werden muss):

```powershell
corepack pnpm --filter @nexus/desktop exec tauri signer generate -w "$env:USERPROFILE\.tauri\aetos-updater.key"
```

Rotation: Neues Schlüsselpaar erzeugen, öffentlichen Key mit einem neuen Release
ausliefern, erst danach alte Updates einstellen. Ein verlorener privater Key
macht den Update-Kanal unbrauchbar; ein kompromittierter Key erfordert sofortige
Rotation und Warnung an Nutzer.

> Unabhängig davon nutzt das **Server-Bundle** (API/Web/Dienste im Control
> Center) einen eigenen signierten Feed (`scripts/sign-update.mjs`); siehe
> Abschnitt 12.

### 5.7 Lokaler Signatur-Test (ohne gekauftes Zertifikat)

Mit einem selbstsignierten Zertifikat lassen sich Signieren und Prüfen lokal
vollständig testen. **Nur Test** — selbstsigniert ist nicht vertrauenswürdig
und erzeugt weiterhin SmartScreen-Warnungen.

```powershell
# 1) Testzertifikat (CurrentUser\My) + PFX in %TEMP%
$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=Nexus Test" `
  -KeyUsage DigitalSignature -CertStoreLocation Cert:\CurrentUser\My `
  -NotAfter (Get-Date).AddDays(3)
$pwPlain = [guid]::NewGuid().ToString('N')
$pw = ConvertTo-SecureString $pwPlain -AsPlainText -Force
$pfx = Join-Path $env:TEMP 'nexus-test-codesign.pfx'
Export-PfxCertificate -Cert $cert -FilePath $pfx -Password $pw | Out-Null

# 2) Signieren (EXE + NSIS/MSI)
$env:WINDOWS_CERTIFICATE_PATH = $pfx
$env:WINDOWS_CERTIFICATE_PASSWORD = $pwPlain
node scripts/sign-windows.mjs `
  apps\manager\src-tauri\target\release\nexus-manager.exe `
  "apps\manager\src-tauri\target\release\bundle\nsis\Nexus Server Control Center_0.4.0_x64-setup.exe"

# 3) Prüfen (ohne -RequireTrusted: Kette selbstsigniert ist erwartet)
pwsh -File scripts/verify-windows-signature.ps1 -Path `
  "apps\manager\src-tauri\target\release\nexus-manager.exe,apps\manager\src-tauri\target\release\bundle\nsis\Nexus Server Control Center_0.4.0_x64-setup.exe"

# 4) Aufräumen (Zertifikat + PFX + Passwort)
Remove-Item "Cert:\CurrentUser\My\$($cert.Thumbprint)" -Force
Remove-Item $pfx -Force
Remove-Item Env:WINDOWS_CERTIFICATE_PATH, Env:WINDOWS_CERTIFICATE_PASSWORD
```

Erwartete Ausgabe:

- `signtool` signiert mit Timestamp („Successfully signed“).
- `scripts/verify-windows-signature.ps1` meldet `STATUS=UnknownError`,
  `TRUST=untrusted (self-signed/Test)`, den Signer (`CN=Nexus Test`) und den
  Timestamp; Exit **0**, weil die Signatur kryptografisch gültig ist.
- Mit `-RequireTrusted` (oder auf einem frischen Rechner ohne importiertes
  Testzertifikat) bleibt der Status unvertrauenswürdig → Exit **1**.
- Ohne Zertifikat meldet `sign-windows.mjs` „Signierung übersprungen“ und
  beendet sich mit **0** (Dev-Build).
- Ein unsigniertes Artefakt lässt die Prüfung mit Exit **1** fehlschlagen.

PFX, Passwort und Zertifikat niemals committen; nach dem Test löschen.

### 5.8 Prüfung auf einem frischen Windows-Rechner

1. Release-Artefakte + `SHA256SUMS.txt` auf einen frischen Windows-10/11-x64-
   Rechner kopieren (kein importiertes Testzertifikat).
2. `Get-FileHash` gegen `SHA256SUMS.txt` prüfen.
3. `scripts/verify-windows-signature.ps1 -Path <artefakte> -RequireTrusted`:
   erwartet `STATUS=Valid` und `TRUST=trusted` (öffentliche CA-Kette).
4. EXE-Eigenschaften → **Digitale Signaturen**: Signer, Zeitstempel und
   „Gültig“ prüfen.
5. Installation/Start testen; SmartScreen-Warnung nur bei fehlender
   Reputation (siehe 5.5), nicht wegen ungültiger Signatur.

---

## 6. Checksummen verifizieren

Der Workflow erzeugt `SHA256SUMS.txt` im Release-Verzeichnis: pro Datei eine
Zeile `<64-stelliger-lowercase-hex>  <pfad-relativ-zum-release-verzeichnis>`,
LF-Zeilenenden. Die Pfade entsprechen der Struktur des GitHub-Artefakts
(`nexus-desktop.exe`, `bundle/nsis/…`, `bundle/msi/…`).

### Windows (PowerShell)

```powershell
$expected = ((Select-String -Path .\SHA256SUMS.txt -Pattern 'bundle/nsis/Nexus_0.2.0_x64-setup.exe').Line -split '\s+')[0]
$actual   = (Get-FileHash .\bundle\nsis\Nexus_0.2.0_x64-setup.exe -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actual -ne $expected) { throw "Checksummen-Mismatch: $actual != $expected" }
"OK: $actual"
```

Alternativ:

```powershell
certutil -hashfile .\bundle\nsis\Nexus_0.2.0_x64-setup.exe SHA256
```

### Linux/macOS

```bash
sha256sum -c SHA256SUMS.txt
# macOS:
shasum -a 256 -c SHA256SUMS.txt
```

Checksummen belegen **Integrität** (Datei unverändert), nicht **Authentizität**
(Absender). Letztere liefert nur die Authenticode-Signatur bzw. eine
vertrauenswürdige Quelle.

---

## 7. Artefakt-Namen und -Pfade

| Artefakt       | Pfad im Build                                             | Dateiname (Beispiel 0.2.0)  |
| -------------- | --------------------------------------------------------- | --------------------------- |
| Portable EXE   | `apps/desktop/src-tauri/target/release/nexus-desktop.exe` | `nexus-desktop.exe`         |
| NSIS-Installer | `apps/desktop/src-tauri/target/release/bundle/nsis/`      | `Nexus_0.2.0_x64-setup.exe` |
| MSI (WiX)      | `apps/desktop/src-tauri/target/release/bundle/msi/`       | `Nexus_0.2.0_x64_en-US.msi` |
| Checksummen    | `apps/desktop/src-tauri/target/release/SHA256SUMS.txt`    | `SHA256SUMS.txt`            |

`productName` ist `Nexus`, die Architektur `x64` (Windows MSVC). Die
tatsächlichen Namen hängen von Version und Tauri-Bundler ab; für Skripte immer
per Glob (`bundle/nsis/*.exe`, `bundle/msi/*.msi`) arbeiten, nicht den
Versionsstring hart kodieren.

GitHub-Artefakt: `nexus-desktop-windows` (30 Tage Aufbewahrung), im lokalen
Ausnahmefall `nexus-desktop-windows-localhost`. Bei einem fehlgeschlagenen
E2E-Lauf: `e2e-failure-<run-id>-<attempt>` (14 Tage).

---

## 8. Rollback

### Desktop-Client

Es gibt derzeit **keinen Auto-Updater**. Ein Rollback ist eine erneute
Installation der vorherigen Version:

1. Letztes bekannt gutes Release-Artefakt + `SHA256SUMS.txt` herunterladen und
   verifizieren.
2. NSIS: alte Version deinstallieren, dann den älteren Installer ausführen.
   MSI: Windows Installer blockiert Downgrades teilweise; ggf. zuerst
   deinstallieren (`msiexec /x <ProductCode>` bzw. „Apps & Features“).
3. Portable EXE: einfach die ältere `nexus-desktop.exe` verwenden; sie schreibt
   keine Installer-Registrierung.
4. Release Notes/Status aktualisieren, Fehlerursache dokumentieren.

Falls die neue Version ein inkompatibles Datenformat im lokalen Key-Store
geschrieben hat, vor dem Downgrade ein Key-Backup exportieren und die
Kompatibilität prüfen. Der Server ist die Wahrheit für Konten/Nachrichten; der
Client darf keine serverseitigen Migrationen rückgängig machen.

### Server/API und Datenbank

- API/Web werden nicht von `desktop.yml` deployt. Ein Rollback des Servers
  erfolgt über die jeweilige Deployment-Pipeline.
- Datenbank-Migrationen sind forward-only. Ein echter Rollback braucht ein
  Restore aus dem Backup; vor jedem Release ein verifiziertes Backup ziehen.
- Desktop-Client und API müssen zueinander kompatibel sein. Bei breaking
  API-Änderungen zuerst den Client ausrollen, der beide Varianten spricht, oder
  die alte API parallel betreiben.

### Signatur-/Secret-Vorfall

- Zertifikat kompromittiert: bei der CA widerrufen, Secrets löschen/rotieren,
  neues Patch-Release signieren, Nutzer informieren.
- Updater-Key kompromittiert: Kanal sofort deaktivieren, neues Schlüsselpaar,
  neues Client-Release mit neuem Public Key.
- Fehlgeschlagenen Workflow nicht durch Löschen des Tags „reparieren“;
  stattdessen neuen Patch-Tag bauen. Tags gelten als unveränderlich.

---

## 9. Unterstützte Plattformen und Grenzen

- **Desktop:** Windows 10 (22H2+) und Windows 11, **x64**; WebView2 Runtime
  erforderlich (Windows 11 vorinstalliert, Windows 10 Evergreen). Kein
  macOS-/Linux-Build, kein ARM64.
- **Manager:** Windows 10/11 x64, NSIS + portable EXE; kein MSI, kein
  macOS-/Linux-Build.
- **Installer:** Desktop nutzt NSIS und MSI (WiX) über Tauris `targets: "all"`;
  der Manager nutzt NSIS (`targets: ["nsis"]`). Tauri lädt Bundling-Werkzeuge
  beim ersten Build von GitHub.
- **CI:** GitHub-hosted Runner (`ubuntu-latest`, `windows-latest`). E2E
  benötigt Docker Compose und ausreichend Speicher/Zeit; der Lauf ist bewusst
  nicht auf PRs.
- **Signing:** Authenticode nur per PFX-Secret; Hardware-Token/Cloud-HSM ist
  nicht implementiert. Ohne Secrets ist der Build unsigniert und erfolgreich.
- **Updater:** Der Desktop-Client hat keinen Auto-Updater. Der Manager prüft
  Updates über einen **Ed25519-signierten Feed** (`latest.json`) und blockiert
  unsignierte/manipulierte Feeds (außer explizitem `allowUnsignedUpdates` in
  Dev/QA).
- **Veröffentlichung:** Der Workflow lädt Artefakte hoch, erstellt aber kein
  GitHub Release und keinen Upload zu einem CDN. Das bleibt manuell.
- **Secrets:** Organisationen können Secrets zentral setzen; Fork-PRs erhalten
  keine Secrets. Deshalb läuft der Desktop-Workflow nicht auf PRs.
- **Supply Chain:** Actions sind über Major-Tags (`@v4`) gebunden, nicht über
  Commit-SHAs. Für höhere Sicherheit SHAs pinnen.

---

## 10. Lokale Prüfung der Workflows

Da das Verzeichnis kein Git-Repository ist, können die Workflows nicht auf
GitHub laufen. Lokal prüfbar sind Syntax, Formatierung und die verwendeten
Skripte.

### YAML/Markdown-Syntax

```powershell
corepack pnpm exec prettier --check .github/workflows/*.yml docs/RELEASE.md apps/desktop/README.md
```

Prettier parst YAML mit einem echten YAML-Parser und meldet Syntaxfehler. Für
GitHub-Actions-spezifische Prüfungen (Ausdrücke, Action-Eingaben) ist
[`actionlint`](https://github.com/rhysd/actionlint) empfehlenswert:

```powershell
actionlint .github/workflows/*.yml
```

### Skripte, die die Workflows aufrufen

```powershell
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
```

Signatur-Skripte (ohne Zertifikat überspringt `sign-windows.mjs` sauber):

```powershell
node scripts/sign-windows.mjs --help
pwsh -File scripts/verify-windows-signature.ps1 -Path <artefakt.exe>
```

Ein vollständiger Selbsttest steht in Abschnitt 5.7.

### Integrationstests lokal (Docker)

```powershell
corepack pnpm infra:up
docker exec nexus-postgres-1 createdb -U nexus nexus_test 2>$null
$env:NEXUS_TEST_DATABASE_URL = 'postgres://nexus:nexus-dev-password@localhost:5432/nexus_test'
$env:NEXUS_TEST_REDIS_URL    = 'redis://localhost:6379'
corepack pnpm test:integration
```

Die Testdatenbank muss existieren; die Migrationen legt der Harness an. In CI
kommt sie aus dem Postgres-Service.

### E2E lokal

```powershell
corepack pnpm exec playwright install chromium
corepack pnpm test:e2e
```

### Desktop lokal

```powershell
corepack pnpm --filter "@nexus/desktop" tauri build --debug --no-bundle
```

### Compose-Konfiguration

```powershell
# Entwicklungs-Stack:
docker compose -f infra/docker-compose.yml config --quiet

# Produktions-Stack gegen die Vorlage (CI macht dasselbe):
docker compose --env-file .env.production.example -f infra/docker-compose.prod.yml config --quiet

# Deploy-Check-Unit-Tests (CI, compose-Job):
corepack pnpm test:deploy-check
```

Die Prod-Validierung nutzt bewusst `CHANGE_ME`-Werte aus
`.env.production.example`; sie prüft die Compose-Syntax/Variablenauflösung, nicht
die Produktionsreife der Secrets (dafür ist `deploy:check` zuständig).

---

## 11. Annahmen und Grenzen

1. **Kein Git-Repo im Arbeitsverzeichnis.** Die Workflows sind für ein
   GitHub-Repository geschrieben; `git tag`/`gh workflow run` funktionieren erst
   nach Initialisierung und Push.
2. **GitHub-hosted Runner.** E2E nutzt Docker Compose auf `ubuntu-latest`; die
   Runner-IP wird zur Laufzeit ermittelt. Self-hosted Runner mit anderer
   Netzwerk-/Docker-Konfiguration können abweichen.
3. **Node.js 22** ist die CI-Basis (Root verlangt `>=22.12`). Lokal ist auch
   eine neuere Version möglich; die Workflows pinnen auf 22.
4. **pnpm 12.23.0** stammt aus `packageManager`; die Lockfile-Version ist 9.0.
   `--frozen-lockfile` setzt voraus, dass `pnpm-lock.yaml` committed ist.
5. **Dev-Zugangsdaten** (`nexus` / `nexus-dev-password`, DB `nexus_test`) sind
   nur für CI/Service-Container bestimmt, nicht für Produktion.
6. **E2E ist kein Release-Gate.** Der nächtliche Lauf kann flaky sein
   (Browser/WebRTC/Docker); vor einem Release manuell prüfen.
7. **Kein Release-Publishing.** Artefakte werden nur als
   GitHub-Actions-Artefakt bereitgestellt. Der Desktop hat keinen Auto-Updater;
   der Manager nutzt den signierten `latest.json`-Feed (Abschnitt 12).
8. **Signierung ist optional.** Ohne Secrets bleibt der Build unsigniert; das
   ist beabsichtigt und kein Fehler.
9. **Nur Windows x64.** Andere Targets sind nicht konfiguriert.
10. **Release-Builds sind serverneutral.** Sie enthalten keine API-Basis; der
    Client fragt die Server-Adresse beim ersten Start ab und speichert sie
    lokal. Eine eingebackene `VITE_API_URL` ist nur für eigene, feste
    Auslieferungen gedacht und wird im CI-Release nicht verwendet. Der
    Localhost-Build ist ausschließlich über `workflow_dispatch` +
    `allow_localhost=true` erreichbar.
11. **Prod-Compose-Validierung** prüft die Compose-Syntax und
    Variablenauflösung mit `.env.production.example`, nicht die Produktionsreife
    der Secrets. Dafür ist `deploy:check` zuständig.
12. **Deploy-Check-Unit-Tests** laufen im `compose`-Job über
    `corepack pnpm test:deploy-check` (`node --test`). Sie prüfen das Skript
    `scripts/deploy-check.mjs`, nicht die echte Produktions-Env.

---

## 12. Manager-Release (Nexus Server Control Center)

### Workflow und Pflicht-Variable

`.github/workflows/manager.yml` baut den Windows-Installer bei Tags `v*` oder
manuell (`workflow_dispatch`). Der Workflow verwendet
`windows-latest`, Node.js 22, pnpm, Rust stable und lädt
`nexus-manager-windows` mit NSIS-Installer, portabler EXE und
`SHA256SUMS.txt` hoch.

Der Update-Public-Key ist **Pflicht**:

```text
vars.NEXUS_UPDATE_PUBLIC_KEY = <32-Byte-Ed25519-Public-Key, base64>
```

Fehlt die Variable oder ist sie kein gültiges 32-Byte-Base64, schlägt der Job
**vor dem Build** mit einer klaren Meldung fehl. Der Public Key ist öffentlich
und gehört als Repository-Variable (nicht als Secret) hinterlegt; der private
Key bleibt außerhalb des Repos.

### Build und Artefakte

```powershell
# Public Key aus der Key-Datei in die Build-Umgebung laden:
$env:NEXUS_UPDATE_PUBLIC_KEY = (Get-Content "$env:USERPROFILE\.nexus\update-signing\public.b64" -Raw).Trim()
corepack pnpm --filter @nexus/manager tauri build
```

`beforeBuildCommand` baut Web-UI und Server-Bundle; der Key wird über
`option_env!("NEXUS_UPDATE_PUBLIC_KEY")` in die Rust-Binary eingebettet.

| Artefakt       | Pfad                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------- |
| Portable EXE   | `apps/manager/src-tauri/target/release/nexus-manager.exe`                                               |
| NSIS-Installer | `apps/manager/src-tauri/target/release/bundle/nsis/Nexus Server Control Center_<version>_x64-setup.exe` |
| Checksummen    | `apps/manager/src-tauri/target/release/SHA256SUMS.txt`                                                  |

`tauri.conf.json` bündelt nur NSIS (`targets: ["nsis"]`); ein MSI wird für den
Manager nicht erzeugt. Der Workflow signiert portable EXE und NSIS-Installer
optional per Authenticode (`scripts/sign-windows.mjs` + Timestamp) und prüft
sie anschließend (`scripts/verify-windows-signature.ps1`). Ohne
Signierungs-Secrets bleibt der Build unsigniert — dann greift die
SmartScreen-Warnung (Abschnitt 5.5).

### Update-Feed signieren

```powershell
# Einmalig: Ed25519-Keypair erzeugen (Default: %USERPROFILE%\.nexus\update-signing)
node scripts/sign-update.mjs --init

# Nach Änderung von version/url/sha256: Feed signieren
node scripts/sign-update.mjs --feed .\latest.json `
  --key "$env:USERPROFILE\.nexus\update-signing\private.b64"
```

Der Feed (`latest.json`) enthält `version`, `url`, `sha256` und `signature`.
Signiert wird exakt `version + "\n" + url + "\n" + sha256`. `url` muss HTTPS
sein; HTTP ist nur für `localhost`/`127.0.0.1`/`::1` in Dev/QA erlaubt.
`allowUnsignedUpdates` bleibt im Release `false`.

### Verifikation

```powershell
cd apps\manager\src-tauri
cargo run --bin nexus-setup -- --dir C:\Nexus update-check
# alternativ in der Manager-UI: Einstellungen → Updates → Prüfen
```

Erwartet: `signed: true` und `verified: true`. Ein unsignierter/manipulierter
Feed oder ein nicht zum eingebetteten Key passender Feed wird blockiert.
Zusätzlich die Checksumme des ZIPs mit `SHA256SUMS.txt` bzw. dem im Feed
hinterlegten `sha256` abgleichen.

### Key-Rotation

1. Neues Keypair mit `node scripts/sign-update.mjs --init --out keys-neu`
   erzeugen; privaten Key offline/im Secret-Store sichern.
2. `vars.NEXUS_UPDATE_PUBLIC_KEY` auf den neuen Public Key setzen und einen
   neuen Manager bauen/veröffentlichen.
3. Diesen Übergangsrelease mit dem **alten** privaten Key signieren, damit
   bestehende Clients ihn noch verifizieren können.
4. Erst wenn die Clients den neuen Public Key eingebettet haben, den Feed mit
   dem neuen privaten Key signieren; alte Clients würden neue Signaturen
   ablehnen.
5. Alten privaten Key erst nach Abschluss der Migration löschen/archivieren.

Bei kompromittiertem privatem Key: Kanal sofort sperren, neues Keypair
erzeugen, neuen Manager mit neuem Public Key ausliefern und Nutzer warnen.

---

## 9. Manager-App-Updater (Tauri, getrennt vom Server-Update)

Der Server-Update-Feed (Ed25519, `NEXUS_UPDATE_PUBLIC_KEY`) und der
**Tauri-App-Updater** sind getrennte Schlüssel/Kanäle:

| | Server-Bundle | Händler-App (Tauri) |
|---|---|---|
| Schlüssel | `~/.nexus/update-signing/private.b64` | `%USERPROFILE%\.nexus\updater\key` (+ `key.pub`) |
| Öffentlich | `vars.NEXUS_UPDATE_PUBLIC_KEY` (Build) | `plugins.updater.pubkey` in `tauri.conf.json` |
| Feed | `latest.json` (`version,url,sha256,signature`) | `latest.json` (`platforms.windows-x86_64.signature,url`) |
| Artefakt | Server-Bundle-ZIP | NSIS-`.exe` + `.exe.sig` |

### Keypair
- Erzeugen **außerhalb des Repos**:
  `pnpm --filter @nexus/manager tauri signer generate --ci --password <pw> --write-keys "$env:USERPROFILE\.nexus\updater\key"`
  → `key` (privat, nie ausgeben/einchecken) und `key.pub` (Public).
- `tauri.conf.json` → `plugins.updater.pubkey` enthält den **Public Key**.
- `.gitignore`/`.dockerignore` schließen `updater/`, `*.key`, `*.b64` aus.
- CI: `TAURI_SIGNING_PRIVATE_KEY` (Key-Inhalt oder Pfad) und
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` als Secrets. Ohne beide baut der Job
  mit `createUpdaterArtifacts=false` weiter (kein Fehlschlag, keine
  Updater-Signatur).
- Lokal: `TAURI_SIGNING_PRIVATE_KEY` auf den Key-Pfad setzen; `tauri build`
  erzeugt `<NSIS>.exe.sig`.

### Endpoint/Schema
- Default: `plugins.updater.endpoints =
  ["https://github.com/FreakItOut/aetos/releases/latest/download/latest.json"]`.
  GitHub löst `latest` auf das neueste (nicht-Pre-)Release auf. Für lokale
  Tests überschreibbar per `tauri build --config <json>`.
- Der **Release-Workflow** (`.github/workflows/release.yml`) erzeugt
  `latest.json` automatisch nach dem Sammeln der Artefakte: Signatur aus
  `Aetos-Control-Setup.exe.sig`, Notizen aus dem passenden CHANGELOG-Abschnitt,
  Download-URL auf das Asset `Aetos-Control-Setup.exe` dieses Tags, und
  veröffentlicht sie zusammen mit `SHA256SUMS.txt` im Release. Die Datei
  wird zusätzlich in die Prüfsummen aufgenommen.
- `manager.yml` (Tags/`workflow_dispatch`) erzeugt weiterhin ein eigenes
  `latest.json` als Workflow-Artefakt (nicht veröffentlicht); maßgeblich für
  App-Updates ist allein das GitHub-Release.
- **Desktop-Client (ab 1.5.0):** dieselbe Mechanik mit eigenem Feed
  `latest-client.json` (`plugins.updater.endpoints` →
  `.../releases/latest/download/latest-client.json`, Version aus
  `apps/desktop/src-tauri/tauri.conf.json`, Signatur
  `Aetos-Client-Setup.exe.sig`, URL auf `Aetos-Client-Setup.exe`). Der Client
  bietet „Nach Updates suchen“ in den Einstellungen (nur in der installierten
  Tauri-App); Download/Installation nur nach Bestätigung mit Neustart.
  Beide Apps nutzen denselben Updater-Pubkey.
- `latest.json`:
  ```json
  {
    "version": "0.4.1",
    "notes": "…",
    "pub_date": "2026-11-28T10:00:00Z",
    "platforms": {
      "windows-x86_64": {
        "signature": "<Inhalt der .exe.sig>",
        "url": "https://github.com/FreakItOut/aetos/releases/download/v1.4.1/Aetos-Control-Setup.exe"
      }
    }
  }
  ```
- Signatur ist eine Minisign-Signatur über die NSIS-EXE (inkl.
  Trusted-Comment/Version); der Updater prüft sie vor der Installation.
- **HTTPS ist Pflicht.** `dangerousInsecureTransportProtocol` bleibt im
  Release `false`; nur lokale Tests bauen mit
  `{"plugins":{"updater":{"endpoints":["http://127.0.0.1:8098/latest.json"],"dangerousInsecureTransportProtocol":true}}}`.
- **Wichtig:** Authenticode-Signierung verändert die EXE. Deshalb erzeugt CI
  die Updater-`.sig` **nach** Authenticode neu (`tauri signer sign …`), dann
  `latest.json`.

### Verhalten
- `check` → Anzeige „Update verfügbar“; **kein** stilles Apply.
- Nutzer bestätigt → Download → Signaturprüfung → NSIS-Installer → Relaunch.
- Manager-App-Update ist unabhängig vom Server-Bundle-Update
  (`M5b-3`); beide können getrennt ausgerollt werden.

### Rollback/fehlgeschlagene Updates
- Bei Signatur-/Download-Fehler bleibt die laufende Version installiert.
- Rollback der App = vorherige NSIS-Version erneut installieren (die
  Server-Daten unter `%ProgramData%\Nexus` bleiben unberührt); danach
  `update-check` erneut ausführen.

### Rotation
1. Neues Tauri-Keypair erzeugen; privaten Key im Secret-Store sichern.
2. `plugins.updater.pubkey` auf den neuen Public Key setzen und einen Manager
   mit neuem Key bauen/verteilen (Übergangsrelease mit dem **alten** Key
   signieren, solange Clients den alten Pubkey eingebettet haben).
3. Erst nach Verteilung `TAURI_SIGNING_PRIVATE_KEY`/`_PASSWORD` in CI auf den
   neuen Key umstellen und Feeds damit signieren.
4. Alten Key erst nach abgeschlossener Migration archivieren/löschen; bei
   Kompromittierung sofort neuen Key + neuen Manager ausliefern.

### Lokaler E2E-Nachweis (M6)
0.4.0 signiert gebaut und per NSIS installiert; lokaler Feed (HTTP,
`dangerousInsecureTransportProtocol` nur im Testbuild) mit signiertem
0.4.1-NSIS → App erkennt 0.4.1, installiert nach Bestätigung, danach läuft
0.4.1 („Über“/App-Karte zeigt 0.4.1). Manipulierter Feed (0.4.2-URL auf
falsches Installer-Artefakt, Signatur passt nicht) → Installation blockiert,
App bleibt 0.4.1.
