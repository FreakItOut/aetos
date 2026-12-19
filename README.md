# Aetos — Chat- & Kommunikationsplattform

Sichere Echtzeit-Kommunikation: Ende-zu-Ende-verschlüsselte Nachrichten und
Dateien, hochwertiger Sprachchat mit KI-Rauschunterdrückung, Screen-Sharing —
Web-App **und** Desktop-App (Tauri 2).

> **Status: Phasen 0–4 + Desktop-App (Tauri 2) + Server-Händler (M1) abgeschlossen.**
> Auth/Devices, E2EE-Text & Dateien, Gruppen (Sender Keys), Sprachchat/Screen-Sharing
> (LiveKit, inkl. **SFrame-Media-E2EE** mit über den Chat-Ratchet verteiltem Call-Key),
> **verschlüsseltes Key-Backup für den Geräte-Umzug**, der Desktop-Client und das
> **Aetos Control Center** (Selbst-Hosting per Assistent) laufen Ende-zu-Ende.
> Qualität: **1443 Unit-Tests**,
> **94 Integrationstests** (echte Postgres/Redis), **90 Browser-E2E-Tests** (28 Specs) — ein Kommando:
> `corepack pnpm verify:all` (Details: **[docs/TESTING.md](docs/TESTING.md)**).
> Spezifikation: **[docs/PROTOCOL.md](docs/PROTOCOL.md)**, Architektur:
> **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

## Eindrücke

<table>
  <tr>
    <td><img src="docs/screenshots/chat-dark.png" alt="Chat im dunklen Theme" width="420"></td>
    <td><img src="docs/screenshots/chat-light.png" alt="Chat im hellen Theme" width="420"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/call-panel.png" alt="Sprachanruf mit Teilnehmern und Mediensteuerung" width="420"></td>
    <td><img src="docs/screenshots/settings-dark.png" alt="Einstellungen: Theme, Akzentfarbe, Dichte, Schriftgröße" width="420"></td>
  </tr>
</table>

Die Screenshots stammen aus den automatisierten UI-Tests (synthetische
Testdaten). Weitere Bilder gibt es auf der
[Projektseite](https://freakitout.github.io/aetos/), die Installer liegen unter
**[Releases](https://github.com/FreakItOut/aetos/releases/latest)**.

## Enthalten (Phasen 0–4 + Desktop)

| Bereich             | Stand                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Monorepo            | pnpm-Workspaces + Turborepo, TypeScript strict, ESLint, Prettier                                                                                                                                                                                                                                                                                                                                                                                   |
| Infrastruktur       | `infra/docker-compose.yml`: Postgres 17, Redis 7, **SeaweedFS S3** (`storage`-Profil), **LiveKit** (`rtc`-Profil), Caddy (`edge`-Profil)                                                                                                                                                                                                                                                                                                           |
| `packages/protocol` | Geteilte Zod-Schemas: Auth, Devices, Sessions, Key-Bundles, **Konversationen, Nachrichten/Envelopes, Anhänge**, WS-Events                                                                                                                                                                                                                                                                                                                          |
| `packages/crypto`   | E2EE-Kern: X3DH, Double Ratchet (Skipped-Keys, Persistenz), Sender Keys, Safety Numbers, chunked AES-GCM-Dateikrypto, verschlüsselter Key-Store (IndexedDB/Memory), **Key-Backup-Container (Argon2id + AES-256-GCM)** — 84 Tests                                                                                                                                                                                                                   |
| `packages/sdk`      | `ApiClient` (Auth, Refresh-Rotation, Key-Upload/Claim, Konversationen, Nachrichten, Anhänge, **RTC-Token**) + `ChatSocket` (Ticket-Auth, Reconnect, Heartbeat, Präsenz) + **`NexusE2EE`** (X3DH/Ratchet/Sender-Keys/Dateien, Sync-Kopien, `lock()`, **`exportBackup`/`restoreBackup`**)                                                                                                                                                            |
| `packages/media`    | Mikrofon-/Audio-Pipeline (RNNoise-WASM, VAD, Devices), LiveKit-Anbindung                                                                                                                                                                                                                                                                                                                                                                           |
| `apps/desktop`      | Tauri 2 Shell (Windows): lädt den Web-Build, Server-Adresse beim ersten Start (optional fest via `VITE_API_URL`), NSIS/MSI/portable Release                                                                                                                                                                                                                                                                                                                                        |
| `apps/api`          | Fastify 5: Auth (Argon2id, Passkeys, TOTP), Geräte-/Sitzungsverwaltung mit **stabiler Geräteidentität (Install-ID)**, Prekey-Verteilung mit **atomarem OPK-Verbrauch**, **DM-/Gruppenräume mit Schlüsselepoche**, **Nachrichten-Pipeline (geräteweise Envelopes, Gruppen-Payloads, Idempotenz via clientId)**, **presigned S3-Uploads mit Größenprüfung**, WS-Push (`msg.new`, Typing, Lesestand, Konversationsereignisse), Rate-Limits, Audit-Log |
| Echtzeit            | Redis Pub/Sub-Fanout über ein `nexus:gateway`-Event (Nachrichten-Zustellung pro Gerät, Subscription-geprüft), Einmal-Tickets, Präsenz, Sofort-Trennung bei Sitzungswiderruf                                                                                                                                                                                                                                                                        |
| Tests               | **1443 Unit-Tests** + **94 Integrationstests** + **90 Browser-E2E-Tests** (28 Specs; echte X3DH-Sessions, DM/Gruppen, Datei-Upload/Download via presigned URLs/SeaweedFS, Zugriffsschutz, Idempotenz, Mitgliederwechsel, RTC-Token, Cookies, Call inkl. **Owner-Leave-Key-Rotation**, **Key-Backup auf ein neues Gerät inkl. Weiter-Senden**, **Server-Händler**). `corepack pnpm verify:all`; Details in **[docs/TESTING.md](docs/TESTING.md)**                     |

## Schnellstart

```bash
# 1) Toolchain: Node >= 22.12; pnpm via corepack (falls pnpm fehlt)
corepack pnpm install

# 2) Infrastruktur starten (Postgres + Redis; MinIO nur für Datei-Anhänge)
corepack pnpm infra:up
# optional: + MinIO (S3-Storage für verschlüsselte Datei-Anhänge)
corepack pnpm infra:storage

# 3) API-Konfiguration
cp apps/api/.env.example apps/api/.env
corepack pnpm keys:generate   # gibt JWT-/Secret-Zeilen für apps/api/.env aus

# 4) Datenbank migrieren (WICHTIG: nach infra:up, vor dem API-Start)
corepack pnpm db:migrate

# 5) API starten (http://localhost:8080)
corepack pnpm --filter @nexus/api dev
```

Die Reihenfolge **`infra:up` → `db:migrate` → API-Start** ist bindend. Der
API-Start prüft das Schema (Fail-fast-Guard): Fehlt eine Kerntabelle, bricht er
sofort mit einer Meldung ab, welche Tabellen fehlen und dass
`corepack pnpm --filter @nexus/api db:migrate` auszuführen ist — statt später
mit `500 relation "…" does not exist` mitten im E2EE-Setup zu scheitern.

> **pnpm einrichten:** Falls `pnpm` fehlt — `npm i -g pnpm` (installiert nach
> `%APPDATA%\npm`, keine Adminrechte nötig) oder `corepack pnpm …` als Wrapper.
> Falls PowerShell `pnpm.ps1` blockiert (ExecutionPolicy), nutze `pnpm.cmd`
> oder `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

### Troubleshooting

- **`relation "device_keys" does not exist` (oder eine andere Kerntabelle):**
  Die Dev-DB ist nicht (vollständig) migriert. `corepack pnpm db:migrate`
  ausführen und die API **neu starten**. Der Startup-Check listet fehlende
  Tabellen namentlich auf und verweigert den Start.
- **API-Start bricht mit „Datenbank-Schema unvollständig“ ab:** wie oben —
  Migrationen nachziehen. (Hinweis: `db:migrate` ist idempotent.)
- **`connection refused` auf 5432/6379:** `corepack pnpm infra:up` ausführen
  (Postgres/Redis im Compose-Default).

### Tests

```bash
corepack pnpm test            # Unit-Tests (ohne externe Dienste)
corepack pnpm typecheck       # alle Pakete
corepack pnpm lint

# Integration (Postgres+Redis müssen laufen; eigene Testdatenbank!)
docker exec -it nexus-postgres-1 createdb -U nexus nexus_test
NEXUS_TEST_DATABASE_URL=postgres://nexus:nexus-dev-password@localhost:5432/nexus_test \
NEXUS_TEST_REDIS_URL=redis://localhost:6379 \
corepack pnpm test:integration
```

> Die Integrationstests **migrieren ihre eigene `nexus_test`-DB selbst**
> (via `drizzle-orm/migrator` im Harness) — ein separates `db:migrate` für die
> Testdatenbank ist nicht nötig und die Dev-DB `nexus` bleibt unberührt.

Nur der Krypto-Kern (schnell, ohne Infrastruktur):

```bash
corepack pnpm --filter @nexus/crypto test
```

## Struktur

```
apps/api                 Fastify: REST + WS-Gateway
apps/web                 Vite + React + Tailwind (SPA)
apps/desktop             Tauri 2 (lädt den Web-Build)
apps/manager             Aetos Control Center (Tauri 2, Windows) — Server einrichten/steuern
packages/protocol        Zod-Schemas & Typen (geteilter Vertrag)
packages/crypto          E2EE-Kern (X3DH, Double Ratchet, Sender Keys, Datei-Krypto, Key-Store)
packages/sdk             Client-SDK für Web & Desktop
infra/                   docker-compose, Caddy, DB-Init
docs/ARCHITECTURE.md     Systemarchitektur, DB-Schema, Roadmap
docs/PROTOCOL.md         E2EE-Spezifikation (Algorithmen, Formate, Domänentrennung)
docs/TESTING.md          Teststrategie, Matrizen, E2E-Szenarien
docs/ABNAHME.md          Abnahmeprotokoll (Nachweise, Artefakte, Restgrenzen)
docs/NATIVE-LITE.md      Spike: Windows nativ ohne Docker (Messwerte, Blocker, Entscheidung)
```

## Toolchain-Hinweise

- **TypeScript 6.0** (statt 7): typescript-eslint 8.x unterstützt die native
  TS-7-Linie noch nicht. Der Typecheck läuft mit TS 7 identisch durch; sobald
  typescript-eslint nachzieht, kann `typescript` auf `^7` angehoben werden.
- **Tauri/Rust** ist nur für den Desktop-Client nötig. Turbos `build`/`dev`
  überspringt `apps/desktop` absichtlich — die Skripte heißen dort
  `app:dev` / `app:build` (siehe `apps/desktop/README.md`).
- **pnpm-Settings** gehören in `pnpm-workspace.yaml` (pnpm ≥ 11 ignoriert das
  `pnpm`-Feld der package.json), u. a. `allowBuilds` für esbuild/@node-rs/argon2.
- **Docker-Profile:** `pnpm infra:up` startet nur Postgres + Redis (Default).
  `pnpm infra:storage` ergänzt **SeaweedFS** (S3, Profil `storage`, nur für
  Datei-Anhänge; legt den Bucket automatisch an); `--profile edge` ergänzt Caddy,
  `--profile rtc` LiveKit (Phase 4). Produktions-S3 bleibt über `S3_*` konfigurierbar.

## API-Überblick (Phase 1)

```
POST /api/v1/auth/register | login | refresh | logout
GET  /api/v1/auth/sessions            DELETE /api/v1/auth/sessions/:id
POST /api/v1/auth/totp/setup | enable | disable | verify
POST /api/v1/auth/webauthn/register/options | register/verify
POST /api/v1/auth/webauthn/login/options    | login/verify
GET  /api/v1/auth/webauthn/credentials      DELETE …/credentials/:id
GET  /api/v1/me                       PATCH /api/v1/me
GET  /api/v1/devices                  PATCH /api/v1/devices/:id   POST …/revoke
GET  /api/v1/users?query=             GET  /api/v1/users/:id/devices
PUT  /api/v1/keys/device              POST /api/v1/keys/claim
POST /api/v1/conversations            GET  /api/v1/conversations[/:id]
PATCH /api/v1/conversations/:id       POST/DELETE /api/v1/conversations/:id/members
GET  /api/v1/conversations/:id/devices
GET  /api/v1/conversations/:id/messages?after=&before=&limit=
POST /api/v1/conversations/:id/messages     POST /api/v1/conversations/:id/read
POST /api/v1/attachments/init         POST /api/v1/attachments/:id/complete
GET  /api/v1/attachments/:id/urls
POST /api/v1/ws/ticket                WS: /ws?ticket=…
GET  /healthz | /readyz
```

### Objektspeicher (S3)

Die API spricht S3-kompatiblen Speicher über `S3_*`-Variablen an
(`apps/api/.env.example`). Datei-Anhänge brauchen S3, der Chat selbst nicht.

```bash
corepack pnpm infra:storage   # SeaweedFS (S3) + Bucket nexus-files (idempotent)
```

> **Warum SeaweedFS?** `minio/minio` ist hier nicht ziehbar (Docker Hub
> `pull access denied`, MinIO-Binary 410), `quay.io/minio/minio` verlangt Login
> (`401`). SeaweedFS (`chrislusf/seaweedfs:4.55`) läuft als S3-Gateway auf
> `localhost:9000` (Container-Port 8333). `pnpm infra:storage` startet es und
> legt den Bucket `nexus-files` über `scripts/storage-init.mjs` an.
> Produktions-S3 jeder Art funktioniert weiter über `S3_*`.

**Presigned-Flow gegen echten Storage testen:**

```bash
corepack pnpm --filter @nexus/api exec tsx src/scripts/storage-smoke.ts
#   → presigned PUT/GET 200, Bytes identisch (kein x-amz-checksum-Problem)
```

Die Integrationstests nutzen einen **In-Process-S3-Stub** und brauchen keinen
Container.

### Sprachchat/Screen-Sharing (LiveKit, Phase 4)

Medien sind per **SFrame-Media-E2EE** geschützt: Der 32-Byte-Call-Key wird als
E2EE-`control`-Nachricht (`call_key`) über den Chat-Ratchet verteilt (Owner =
niedrigste User-ID, Rang-Wait 1,5 s, Re-Broadcast für Late-Joins). Key-Auswahl:
**höchste `rotation`**, Tie → niedrigster Owner. **Device-/Session-Widerruf**
erhöht die Konversations-Epoche, rotiert damit Chat-/Call-Keys und kickt das
Gerät aus laufenden Calls; Owner-Leave/Rekey erhöht die Rotation. **Calls sind
zwingend SFrame** — ist E2EE gesperrt, wird kein Call gestartet. Der SFU sieht
nur Chiffrat. Details: [PROTOCOL §11.1](docs/PROTOCOL.md).

Der SFU läuft self-hosted im Compose-Profil `rtc` (Image gepinnt):

```bash
corepack pnpm infra:rtc   # LiveKit v1.13.11 (7880/7881, UDP 50000–50100)
```

> **Wichtig auf Docker Desktop (Windows):** `pnpm infra:rtc` ermittelt die
> primäre **Host-LAN-IPv4** (192.168._/10._, ohne WSL/Hyper-V/`vEthernet`/Docker-
> Bridges) und setzt sie als `LIVEKIT_NODE_IP` → LiveKit bewirbt sie per
> `NODE_IP`/`--node-ip`. Ohne diese Adresse verbindet zwar das Signaling, ICE
> scheitert aber („Sprachserver nicht erreichbar", `SIGNAL_SOURCE_CLOSE`,
> Session-Dauer 0 s), weil der Client nur Container-/Hairpin-Kandidaten sieht.
> IP explizit setzen: `$env:LIVEKIT_NODE_IP="192.168.1.10"; corepack pnpm infra:rtc`.
> Bei IP-Wechsel (DHCP/Wi-Fi) einfach `pnpm infra:rtc` erneut ausführen.

Konfiguration in `apps/api/.env` (Dev-Defaults passen zu
`services/livekit/livekit.yaml`): `LIVEKIT_URL` (Dev-Default `ws://localhost:7880`;
in Produktion **Pflicht**, muss `wss://` sein und darf nicht auf localhost zeigen,
z. B. `wss://rtc.example.com`), `LIVEKIT_API_KEY`/`LIVEKIT_API_SECRET` (in
Produktion **Pflicht**, sonst Startfehler) und `LIVEKIT_TOKEN_TTL_SECONDS`
(Default 600). Clients holen ein kurzlebiges Token über
`POST /api/v1/rtc/token` (`api.rtcToken(conversationId)`); nur Mitglieder der
Konversation erhalten eines, der Room ist die Konversations-ID.

**TURN ist nicht im Default-Stack:** `services/turn/turnserver.conf` liegt nur
als Referenz bei; lokal deckt der LiveKit-TCP-Fallback 7881 restriktive Netze ab.
Produktiv einen eigenständigen TURN-Server mit `use-auth-secret`, `external-ip`
und TLS betreiben (siehe `docs/ARCHITECTURE.md` §5.2/§8.5).

### Key-Backup & Geräte-Umzug

Der Verlauf lässt sich auf ein neues Gerät (oder in die Desktop-App) mitnehmen —
**ohne Server**: Einstellungen → „Chat-Schlüssel" → **Sicherung erstellen** lädt
eine Datei `nexus-keybackup-*.json` herunter. Sie ist mit einer **eigenen
Backup-Passphrase** verschlüsselt (Argon2id 64 MiB/t=3 → AES-256-GCM, AAD bindet
den vollständigen Header); die Passphrase ist unabhängig vom Login und **nicht
wiederherstellbar**. Auf dem neuen Gerät: E2EE einrichten (neue Geräteidentität),
dann **Sicherung einspielen** (Datei + Backup-Passphrase). Enthalten sind
`plaintext/` (der zuletzt gecachte Verlauf, bis 2.000 Nachrichten) und
`senderkey/` (Gruppen-Epochen) — **keine** Identität, Prekeys, Meta oder
Ratchet-Sessions. Ältere, nicht mehr gecachte 1:1-Nachrichten lassen sich auf
einem neuen Gerät nicht rekonstruieren. Der Import füllt nur Lücken; neue
Nachrichten laufen über frische, gerätegebundene X3DH-Sessions.
Details: [PROTOCOL §12](docs/PROTOCOL.md).

### Desktop-App installieren (Tauri 2 / Windows)

**Endnutzer** brauchen nur die **WebView2-Runtime** (Windows 11 vorinstalliert;
Windows 10: Evergreen-Runtime). **Zum Bauen** zusätzlich Rust (stable) und MSVC
Build Tools 2022.

```powershell
# Release-Build inkl. Web-App. Standard ist serverneutral: der Client fragt die
# Server-Adresse beim ersten Start ab und speichert sie nur lokal.
corepack pnpm desktop:build

# Optional eine feste Server-URL einbacken (eigene Auslieferung):
# $env:VITE_API_URL = "https://api.example.com/api/v1"
```

Artefakte (Windows, `targets: "all"`):

```
apps/desktop/src-tauri/target/release/nexus-desktop.exe                     # portable, ohne Installer
apps/desktop/src-tauri/target/release/bundle/nsis/Aetos_<version>_x64-setup.exe # NSIS-Installer
apps/desktop/src-tauri/target/release/bundle/msi/Aetos_<version>_x64_en-US.msi  # MSI
```

Die portable `.exe` startet ohne Dev-Server (eingebetteter Web-Build, Fenster
„Aetos", WebView2). Der Build lädt NSIS/WiX einmalig von GitHub. **Code-Signing**
ist für die auslieferbare App nötig (Windows SmartScreen/Zertifikat) und hier
nicht konfiguriert — siehe `apps/desktop/README.md`.

Zur Laufzeit kann der Client auf **jeden selbst gehosteten Aetos-Server** zeigen.
Ein serverneutraler Build (Standard) zeigt beim ersten Start die Seite
„Mit Server verbinden" und speichert die Adresse nur lokal; danach änderbar
über Login → „Server", Einstellungen → „Server", oder Deep-Link
`nexus://server?url=…`: siehe
**[apps/desktop/README.md → Eigener Server / Server wechseln](apps/desktop/README.md#eigener-server--server-wechseln)**.

**WebView2-Medien/Screen-Share (Befund):** In WebView2 158 sind
`navigator.mediaDevices.getUserMedia` und `getDisplayMedia` vorhanden. Mit
WebView2-Flags (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--use-fake-ui-for-media-stream
--use-fake-device-for-media-stream --auto-select-desktop-capture-source="Entire screen"`)
lieferten beide echte Tracks (Fake-Mikrofon, Screen-Track) — d. h. die
WebView2-Pipeline kann Capture. Ohne Fake-Flags zeigt WebView2 seinen eigenen
Berechtigungsdialog (Tauri setzt keinen eigenen Permission-Handler); das
tatsächliche Prompt-Verhalten ist separat zu prüfen.

## Aetos Control Center (Selbst-Hosting per Assistent)

`apps/manager` ist eine **Tauri-2-App für Windows**, die den Server komplett
einrichtet und steuert — ohne Terminal:

1. **Voraussetzungen** prüfen (Windows/WSL2/Docker/Ports); Docker Desktop wird
   auf Wunsch per `winget` installiert (UAC, ggf. Neustart).
2. **Modus wählen**: **Lokal** (nur `127.0.0.1`, kein TLS), **LAN** (HTTPS mit
   eigener CA, `rtc.<host>` über `wss://`) oder **Öffentlich** (Domain + ACME).
3. **Server einrichten und starten**: Secrets werden erzeugt, Web-Build ist im
   Bundle, Images gebaut, Migrationen ausgeführt, Health abgewartet.
4. **Admin anlegen**, danach **verbinden**: URL, QR-Code und Deep-Link
   `nexus://server?url=…` für den Desktop-Client.

**M2-Funktionen:** Benutzerverwaltung (anlegen, deaktivieren, Passwort-Reset mit
Sofort-Revoke aller Sitzungen/optional Passkeys), **Backups** (DB-Dump +
SeaweedFS/Caddy-Volumes, Manifest mit SHA-256, Restore mit automatischem
Pre-Backup, Zeitplan über die Windows-Aufgabenplanung), **Updates** (Feed mit
SHA-256-Prüfung, Backup, Rollback bei Fehler), **Firewall-Regeln** je Modus und
ein **Registrierungsschalter**. Jeder Datenordner bekommt ein eigenes
Compose-Projekt (`nexus-<hash>`), damit sich mehrere Instanzen nicht stören.

**M3-Funktionen:** **Tailscale-Modus** (Bindung nur an die Tailnet-IP, keine
offenen Ports, `tailscale cert` oder eigene CA, LiveKit over `wss://`),
**signierte Updates** (Ed25519 über Version/URL/SHA-256, Public Key im Build,
unsigniert nur mit bewusstem Dev-Schalter) und **Single-Instance** (nur ein
Händler-Fenster pro Rechner). Runbook:
[apps/manager/docs/DEPLOYMENT-TAILSCALE.md](apps/manager/docs/DEPLOYMENT-TAILSCALE.md).

**M5a (experimentell):** **Native-Modus ohne Docker** — der Händler lädt
gepinnte Windows-Binaries (Node, PostgreSQL, SeaweedFS, LiveKit, **Garnet (MIT)**
statt Redis, **Caddy SHA-512-verifiziert**) und startet/stoppt den Stack lokal
(`127.0.0.1`, HTTP 18080) mit Status/Logs. Windows-only, noch ohne
Dienste/Autostart und nur lokal; Messwerte/Blocker in
[docs/NATIVE-LITE.md](docs/NATIVE-LITE.md).

**M5b-1:** **Autostart** über die Windows-Aufgabenplanung (per-user, kein UAC)
und **native Backups** (pg_dump + SeaweedFS/Config-Tar, Manifest/SHA, Restore
mit Pre-Backup/Rollback, täglicher Task).

**M5b-2/3:** **Native LAN/Tailscale/Öffentlich** (HTTPS/CA, Tailnet-Bindung,
ACME, netzabhängige Firewall-Regeln) und **native Updates** (signiertes Bundle

- Binaries, Backup, Rollback bei Health-Fehler).

**M6:** **Signierter App-Updater** für den Händler (Tauri-Updater, eigenes
Keypair, `latest.json` + `.sig`, Installation nur nach Bestätigung); der
Server-Update-Pfad bleibt davon getrennt. Ein produktiver HTTPS-Feed muss noch
gehostet werden.

**LAN-RTC-Beleg:** Call von WSL2 als zweitem Host (2 Teilnehmer, SFrame,
FP-Agreement, Screen-Share, UDP) und **physisches Handy** im LAN (Login, Call,
Datei-Download). Der Datei-Download scheiterte zunächst an presigned URLs auf
`127.0.0.1:19000` (Mixed Content); Fix: **`S3_PUBLIC_ENDPOINT`** same-origin +
Caddy `/nexus-files/*`. Firewall-Regeln auf LAN-CIDR gescoped, Programm-Allow-
Regeln entfernt.

```powershell
corepack pnpm manager:dev        # Händler im Dev-Modus
corepack pnpm manager:build      # Bundle + Frontend
corepack pnpm manager:bundle     # Server-Bundle nach apps/manager/server/
corepack pnpm --filter @nexus/manager tauri build   # NSIS-Installer
```

Artefakte: `apps/manager/src-tauri/target/release/nexus-manager.exe` (portable) und
`apps/manager/src-tauri/target/release/bundle/nsis/Aetos Control Center_<version>_x64-setup.exe`
(inkl. nativer API-Runtime).

Daten liegen unter `%ProgramData%\Nexus` (Secrets mit Benutzer-ACL; interner
Projektname „Nexus" bleibt in IDs und Pfaden erhalten). Der Händler
öffnet **keinen** Netzwerk-Port. Grenzen (M1): Docker Desktop/WSL2 (~2 GB RAM),
UAC, unsigniert; Benutzer-/Backup-/Update-Verwaltung folgt in M2.
Details: **[apps/manager/README.md](apps/manager/README.md)**.

## Produktion (Docker Compose, TLS, CI)

Der Produktions-Stack liegt separat in `infra/docker-compose.prod.yml`:
Caddy (ACME/TLS für App + SFU), API-Container (`apps/api/Dockerfile`,
non-root, Healthcheck), Migrationen als One-Shot, Postgres/Redis/SeaweedFS
**ohne** Host-Ports, LiveKit mit TCP-Fallback und TURN. Nur 80/443,
7881/tcp, 50000–50100/udp, 3478/udp und 50101–50200/udp (TURN-Relay) sind
öffentlich.

```bash
cp .env.production.example .env.production   # Domains + Secrets eintragen
corepack pnpm deploy:check
corepack pnpm --filter @nexus/web build
docker compose --env-file .env.production -f infra/docker-compose.prod.yml up -d --build
```

Vollständiges Runbook (DNS, Firewall, Secrets, Backups, Upgrade/Rollback,
TURN-TLS, Härtung): **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**.
CI (Lint/Typecheck/Unit/Integration, nächtliches E2E) und der Windows-Release
mit optionalem Code-Signing: **[docs/RELEASE.md](docs/RELEASE.md)** und
`.github/workflows/`.

## Sicherheit

Schwachstellen bitte **privat** über GitHub-Advisories melden – Ablauf und
Geltungsbereich: [SECURITY.md](SECURITY.md). Keine öffentlichen Issues für
Sicherheitslücken.

## Sicherheitsnotizen (Phase 1)

- Access-Token: EdDSA-JWT, 10 min, **nur im Speicher** des Clients.
- Refresh-Token: opak, HttpOnly-Cookie. Standard `nexus_refresh` mit Path
  `/api/v1/auth`; in Produktion `__Host-nexus_refresh` (Path=/, Secure, kein
  Domain). Rotation mit Reuse-Detection (15-s-Toleranzfenster für parallele Tabs).
- Widerruf (Session/Gerät/„überall abmelden“) wirkt **sofort** — auch für laufende
  WebSocket-Verbindungen (Redis-Marker + Pub/Sub).
- Audit-Log für Login/Revoke/2FA/Passkeys; Logs mit Redaction
  (keine Cookies/Bearer-Tokens, keine Nachrichteninhalte — die gibt es hier ohnehin nicht).
- Rate-Limits pro IP und Route (Login 10/5 min, Register 5/h, global 300/min) über Redis.
- In Produktion sind `JWT_*` und `SECRETS_ENCRYPTION_KEY` Pflicht; der Start schlägt sonst fehl.

## Lizenz

MIT — siehe [LICENSE](LICENSE). Copyright (c) 2026 FreakItOut.
