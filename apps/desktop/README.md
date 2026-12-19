# @nexus/desktop — Tauri 2 Shell

Lädt die Web-SPA (`apps/web`) in einem nativen Fenster. Mikrofon und
Screen-Share laufen über WebView2 (`getUserMedia`/`getDisplayMedia`), inklusive
**SFrame-Media-E2EE** (der E2EE-Worker wird aus dem eingebetteten Web-Build
geladen). Nativ (Windows Graphics Capture, WASAPI-Loopback, Master-Key im
OS-Keychain) ist **noch nicht** umgesetzt — siehe „Bekannte Limitationen".

## Voraussetzungen (einmalig)

1. **Rust-Toolchain** (stable) — https://rustup.rs
   ```powershell
   winget install Rustlang.Rustup
   # oder: https://rustup.rs -> rustup-init.exe
   ```
   Falls `cargo` in einer bereits offenen Shell fehlt:
   ```powershell
   $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
   rustup default stable
   ```
2. **MSVC Build Tools 2022** („Desktop development with C++") — inkl. Windows SDK.
3. **WebView2 Runtime** (Windows 11 vorinstalliert; Windows 10: Evergreen-Runtime).
4. **Icons** liegen bereits in `src-tauri/icons/`. Neu erzeugen (optional):
   ```bash
   corepack pnpm --filter @nexus/desktop icons
   ```
5. Die Tauri-Versionen sind gepinnt: `@tauri-apps/cli` (2.x), Rust-Crates
   `tauri`/`tauri-build` 2.x. Bei Mismatch warnt die CLI beim Start
   („Looking up installed tauri packages to check mismatched versions").

## Entwicklung

Die API und die Web-App müssen laufen. Es gibt zwei Wege:

**A) Empfohlen — Tauri startet Vite selbst (`beforeDevCommand`):**

```bash
# Terminal 1: API (Postgres/Redis müssen laufen)
corepack pnpm --filter @nexus/api dev

# Terminal 2: Desktop; Tauri startet `pnpm --filter @nexus/web dev` (Port 5173)
corepack pnpm desktop:dev        # => pnpm --filter @nexus/desktop app:dev
```

**B) Browser-Dev parallel (`pnpm dev`):**

```bash
corepack pnpm dev                # turbo: API + Web (Vite auf 5173) + Media
```

> Achtung: `pnpm dev` belegt Port 5173 bereits. `desktop:dev` startet Vite
> ebenfalls über `beforeDevCommand` → **nicht gleichzeitig** mit `pnpm dev`s
> Web-Teil laufen lassen. Entweder Weg A (API separat + `desktop:dev`) oder erst
> den Web-Dev-Server stoppen, dann `desktop:dev`.

Das Fenster lädt `http://localhost:5173` (Vite-Proxy leitet `/api` und `/ws`
an `http://localhost:8080` weiter). Im Debug-Build öffnet sich automatisch
DevTools (`open_devtools()` nur unter `debug_assertions`).

## Build

```bash
# Debug-Build ohne Installer (schnell, für CI/Verifikation):
corepack pnpm --filter "@nexus/desktop" tauri build --debug --no-bundle
#   -> apps/desktop/src-tauri/target/debug/nexus-desktop.exe

# Release-Bundle (Installer):
corepack pnpm desktop:build
#   -> apps/desktop/src-tauri/target/release/bundle/
```

`beforeBuildCommand` baut zuerst die Web-App (`pnpm --filter @nexus/web build`,
`cwd: ../..`) und bettet `../../web/dist` ein. Release-Builds sind
**serverneutral**: `VITE_API_URL` wird nicht gesetzt; der Client fragt die
Server-Adresse beim ersten Start über die Sperrseite `ServerSetupGate` ab und
speichert sie nur lokal (`localStorage`). Ohne `TAURI_RELEASE` nutzt ein lokaler
Build den Fallback `http://localhost:8080/api/v1`.

### Release-Artefakte & Installation

```powershell
# Serverneutraler Release-Build (Standard, wie CI):
$env:TAURI_RELEASE = "1"
corepack pnpm desktop:build

# Optional: feste Server-URL einbacken (nur eigene Auslieferung):
$env:VITE_API_URL = "https://nexus.example.com/api/v1"
corepack pnpm desktop:build

# Lokaler Installer (bewusst gegen localhost; ohne TAURI_RELEASE):
$env:VITE_API_URL = "http://localhost:8080/api/v1"
corepack pnpm desktop:build
```

`app:build` (`scripts/build.mjs`) übernimmt `VITE_API_URL` nur, wenn sie gesetzt
ist. Im Release-Modus (`TAURI_RELEASE=1` oder `NODE_ENV=production`) bleibt sie
leer → serverneutraler Build (kein Abbruch mehr). Wird zusätzlich `VITE_API_URL`
gesetzt, muss sie absolut mit `https://` sein, auf `/api/v1` enden und darf
nicht auf localhost zeigen. Ohne `TAURI_RELEASE` baut ein lokaler Build gegen
`http://localhost:8080/api/v1` und **loggt eine deutliche Warnung**. Die API
muss unter derselben erreichbaren Basis laufen; `PUBLIC_API_URL` muss die
passende Server-URL liefern (Clients leiten daraus die WS-URL ab).

Erzeugt (Windows, `targets: "all"`):

| Artefakt       | Pfad                                                             | Größe (Beispiel) |
| -------------- | ---------------------------------------------------------------- | ---------------- |
| Portable EXE   | `src-tauri/target/release/nexus-desktop.exe`                     | ~5,0 MiB         |
| NSIS-Installer | `src-tauri/target/release/bundle/nsis/Aetos_<version>_x64-setup.exe` | ~3,9 MiB |
| MSI (WiX)      | `src-tauri/target/release/bundle/msi/Aetos_<version>_x64_en-US.msi`  | ~4,4 MiB |

Die portable `.exe` startet ohne Dev-Server (eingebetteter Web-Build, Fenster
„Aetos", lädt `http://tauri.localhost/`). NSIS/WiX lädt Tauri einmalig von
GitHub. **Code-Signing** (Authenticode-Zertifikat, SmartScreen) ist nicht
konfiguriert und für eine öffentliche Auslieferung erforderlich: Tauri
unterstützt es über `bundle.windows.certificateThumbprint`/`signCommand`
bzw. `TAURI_SIGNING_*`-Umgebungsvariablen — Zertifikat/Passwort gehören in den
Secret-Store, nicht ins Repo.

### Signierung/CI

Der Windows-Release-Build ist als GitHub-Actions-Workflow
(`.github/workflows/desktop.yml`) vorbereitet: Tag `v*` oder manueller
`workflow_dispatch`, Artefakte portable EXE/NSIS/MSI plus `SHA256SUMS.txt`.
Ohne Signierungs-Secrets baut der Job **unsigniert** und erfolgreich.

- **Authenticode:** `WINDOWS_CERTIFICATE_BASE64` und
  `WINDOWS_CERTIFICATE_PASSWORD`; der Workflow importiert das PFX, ermittelt den
  Thumbprint und übergibt ihn als Tauri-`--config` (inkl. Timestamp).
  `scripts/sign-windows.mjs --skip-if-signed` signiert fehlende Artefakte nach,
  `scripts/verify-windows-signature.ps1` prüft EXE/NSIS/MSI
  (`signtool verify /pa /all` + `Get-AuthenticodeSignature`).
- **Tauri-Updater:** aktiv (`bundle.createUpdaterArtifacts`, `plugins.updater`
  → `latest-client.json` im GitHub-Release). Mit
  `TAURI_SIGNING_PRIVATE_KEY`/`_PASSWORD` entstehen NSIS + `.sig`; fehlen sie
  bei einem lokalen Build, schaltet `scripts/build.mjs` die Updater-Artefakte
  automatisch ab (Release-Build mit `TAURI_RELEASE=1` bricht dann ab).
- **Serverneutral:** Es wird keine API-Basis eingebacken (die frühere Variable
  `vars.NEXUS_API_URL` ist entfallen); der Client fragt die Server-Adresse beim
  ersten Start ab. Ein `workflow_dispatch` mit `allow_localhost=true` baut
  bewusst gegen `http://localhost:8080/api/v1` (Testartefakt mit Suffix
  `-localhost`).

Lokaler Test mit selbstsigniertem Zertifikat (ohne gekauftes Zertifikat):
`node scripts/sign-windows.mjs <exe/msi>` mit `WINDOWS_CERTIFICATE_PATH` +
`WINDOWS_CERTIFICATE_PASSWORD`, danach
`pwsh -File scripts/verify-windows-signature.ps1 -Path <dateien>`.
Erwartet: `UnknownError` bei selbstsignierter Kette (nur mit
`-RequireTrusted` ein Fehler). Details in Abschnitt 5.7 von
[`docs/RELEASE.md`](../../docs/RELEASE.md).

Vollständige Checkliste, Zertifikatsbeschaffung, Secret-Namen, Checksummen-
Verifikation und Rollback: [`docs/RELEASE.md`](../../docs/RELEASE.md).

## WebView2: Mikrofon & Screen-Share (Befund)

WebView2 158 stellt `navigator.mediaDevices.getUserMedia` und
`getDisplayMedia` bereit. Verifiziert im laufenden Tauri-Fenster per CDP
(`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=…`) mit
Fake-Flags:

```
--use-fake-ui-for-media-stream --use-fake-device-for-media-stream
--auto-select-desktop-capture-source="Entire screen"
```

Ergebnis: `getUserMedia({audio:true})` → Track „Fake Default Audio Input";
`getDisplayMedia({video:true})` → Screen-Track — d. h. die WebView2-Capture-
Pipeline funktioniert. Ohne Fake-Flags zeigt WebView2 seinen **eigenen**
Berechtigungsdialog (Tauri/wry setzt keinen Permission-Handler). Das reale
Prompt-Verhalten (Mic/Screen) ist noch separat zu testen.

**Minimaler Fix, falls ein Handler nötig wird** (nur wenn WebView2-Prompt nicht
ausreicht): in `lib.rs` via Wry/WebView2 `PermissionRequested` behandeln und
`Mic`/`ScreenCapture` gezielt erlauben — zusätzlicher `webview2-com`/`windows`
Code in `apps/desktop`; aktuell **nicht** umgesetzt, da WebView2-Standardprompt
greift. Für natives Capture bleibt später Windows Graphics Capture geplant.

## Server-Adresse (Erststart)

Im gebündelten Build lädt die WebView die App von `tauri://localhost`
(bzw. `http://tauri.localhost`). **Relative `/api`-Pfade funktionieren dort
nicht** — sie würden gegen die WebView-Origin statt gegen die API gehen.
Release-Builds sind deshalb **serverneutral**: Ohne gespeicherte Adresse zeigt
der Client beim ersten Start die Sperrseite `ServerSetupGate`; die eingegebene
Adresse wird nur lokal (`localStorage`) gespeichert. Optional lässt sich eine
feste Basis einbacken:

```powershell
$env:VITE_API_URL = "https://api.example.com/api/v1"
corepack pnpm desktop:build
```

Im Dev-Betrieb ist das unkritisch: die App läuft unter `http://localhost:5173`,
und der Vite-Proxy greift; Dev-Builds zeigen keine Sperrseite.

## Eigener Server / Server wechseln

Der Client ist nicht an die beim Build eingebettete API gebunden: Web und Desktop
können zur Laufzeit auf **jeden selbst gehosteten Aetos-Server** zeigen.

**In der App**

- Login-Seite: dezenter Link **„Server"** öffnet das Panel.
- Einstellungen → **„Server"**: gleiche Funktion, plus Anzeige, ob die aktuelle
  URL ein eigener Server, der Build-Default (`VITE_API_URL`) oder same-origin ist.
- **„Verbindung testen"** ruft `GET {server-origin}/healthz` auf (die API liefert
  Health an der Wurzel, nicht unter `/api/v1`).
- **„Speichern & neu laden"** (Login) bzw. **„Server wechseln"**
  (Einstellungen) persistiert die URL und lädt den Client neu.
  **„Zurücksetzen"** entfernt die Auswahl (zurück zum Build-Default).

**URL-Regeln**

| Eingabe                             | gespeichert als                    |
| ----------------------------------- | ---------------------------------- |
| `https://nexus.example.com`         | `https://nexus.example.com/api/v1` |
| `https://nexus.example.com/api/v1/` | `https://nexus.example.com/api/v1` |
| `http://localhost:8080`             | `http://localhost:8080/api/v1`     |
| `http://nexus.example.com`          | abgelehnt (http nur Loopback)      |

Loopback = `localhost`, `127.0.0.1`, `[::1]`. Andere Pfade vor `/api/v1` bleiben
erhalten (z. B. `https://host/nexus` → `https://host/nexus/api/v1`).

**Speicherort & Sitzung**

Die Auswahl liegt in `localStorage` unter `nexus.server.url`; sie gilt pro
WebView/Browser-Profil. Der Access-Token lebt nur im Speicher, deshalb beendet
ein Serverwechsel die lokale Sitzung (Reload → Login am neuen Server). Das
HttpOnly-Refresh-Cookie der alten Origin wird nicht mitgenommen.
**E2EE-Schlüssel und der lokale verschlüsselte Schlüsselspeicher bleiben auf
diesem Gerät** und werden durch den Wechsel nicht gelöscht.

**Deep-Link `nexus://server?url=…`**

Der Server-Händler kann den Client direkt auf seinen Server zeigen lassen:

```
nexus://server?url=https%3A%2F%2Fnexus.example.com
```

- Scheme `nexus` ist in `tauri.conf.json` (`plugins.deep-link.desktop.schemes`)
  registriert; der NSIS-Installer trägt es in die Registry ein. In Dev/portable
  registriert die Shell es beim Start selbst (`register_all`).
- Die Rust-Shell parst und validiert die URL (nur `http(s)`, `http` nur Loopback,
  `/api/v1` wird ergänzt), sendet sie als Event `nexus:server-url` an die WebView
  und fokussiert das Fenster. Für den Kaltstart liegt die URL zusätzlich als
  Pending-URL bereit (`take_pending_server_url`), falls das Event vor dem
  React-Mount eintrifft.
- Die Web-App übernimmt die URL **nicht automatisch**: Der Handler legt sie als
  Pending ab und dispatcht `nexus:server-link` (`{ currentUrl, nextUrl }`). Die
  UI zeigt einen Bestätigungsdialog mit aktueller und neuer URL samt
  hervorgehobenem Ziel-Host, „Wechseln" (speichern + Reload) und „Abbrechen"
  (Vorschlag verwerfen). Ohne Klick wird weder gespeichert noch neu geladen. Der
  Dialog erscheint auch beim Kaltstart. Ein zweiter Start der App wird über
  `tauri-plugin-single-instance` an die laufende Instanz geleitet.

## Hinweise zur API-Origin / CORS

Die WebView sendet `Origin: tauri://localhost` (bzw. `http://tauri.localhost`).
Beide Origins sind in der API-Konfiguration (`WEB_ORIGINS`, `apps/api/src/config.ts`)
standardmäßig erlaubt — keine Änderung nötig.

## Sicherheit / CSP

`tauri.conf.json` setzt `app.security.csp` bewusst auf `null` (offen), damit
Dev-Tools/WebRTC/Blob-URLs lokal ohne CSP-Friktion laufen. **Für Release** sollte
eine restriktive CSP gesetzt werden (mind. `default-src 'self'`, passende
`connect-src` für API/WS/SFU, `media-src`/`blob:`).

## Bekannte Limitationen

- **Screen-Sharing / `getDisplayMedia`:** WebView2-Unterstützung ist nicht
  garantiert und wird separat getestet; für natives Capture ist später
  Windows Graphics Capture (`crates/capture`) vorgesehen.
- **System-Audio (WASAPI-Loopback):** noch nicht implementiert (Phase 4).
- Nur ein Fenster („main"); Tray, Notifications und Updater sind noch nicht
  umgesetzt. Deep-Links (`nexus://server?url=…`) laufen über
  `tauri-plugin-deep-link` + `tauri-plugin-single-instance`.
- Tauri-Plugins sind bewusst auf Deep-Link/Single-Instance beschränkt, damit der
  Desktop-Build schlank und reproduzierbar bleibt.
