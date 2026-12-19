# Nexus Server Control Center (Windows)

Tauri-2-App, die den Nexus-Server **komplett lokal auf Windows** installiert und
steuert: Docker-Desktop-Erkennung/-Installation, Server-Bundle entpacken, Modus
wählen, Secrets erzeugen, Compose starten/stoppen, Health/Logs, ersten Admin
anlegen und Client-Kopplung (URL/QR/Deep-Link).

- **Kein Netzwerk-Listener** der App. Docker läuft ausschließlich über die CLI
  (`docker`/`docker compose`), kein Docker-Socket-Zugriff.
- Identifier: `com.nexus.servercontrol` · NSIS-Installer · Fenster 1100×720.

## Voraussetzungen

- Windows 10/11 (x64), WebView2 (Windows 11 vorinstalliert).
- Für die Installation aus der App: Internet, UAC (Docker Desktop via winget,
  WSL2 via `wsl --install --no-distribution`), ggf. Neustart nach WSL2-Setup.
- Virtualisierung im BIOS/UEFI aktiv (sonst schlägt WSL2/Docker fehl).

## Entwicklung

```bash
corepack pnpm install
corepack pnpm manager:bundle      # baut apps/manager/server/ (Compose + Quellen + Web-UI)
corepack pnpm manager:dev         # Vite auf :5174
corepack pnpm manager:tauri dev   # Tauri-App (bundle + Vite via beforeDevCommand)
```

Der Tauri-Build führt `manager:bundle` automatisch vor dem Vite-Build aus
(`beforeBuildCommand`).

Build/Checks:

```bash
corepack pnpm --filter @nexus/manager build   # Vite -> apps/manager/dist
cd apps/manager/src-tauri && cargo check      # Rust
cd apps/manager/src-tauri && cargo test       # reine Funktionen
```

Installer (NSIS) erfordert Rust + Tauri-CLI:

```bash
corepack pnpm manager:tauri build -- --bundles nsis
```

Artefakt: `apps/manager/src-tauri/target/release/bundle/nsis/Nexus Server Control Center_0.4.0_x64-setup.exe`
(Produktversion aus `tauri.conf.json`/`Cargo.toml` = `0.4.0`; Bundle-`version.json`
wird aus `apps/manager/package.json` erzeugt und ist ebenfalls `0.4.0`).

### Code-Signing (Windows, optional)

Der Manager-Workflow (`.github/workflows/manager.yml`) signiert portable EXE und
NSIS-Installer optional per Authenticode, gesteuert über
`WINDOWS_CERTIFICATE_BASE64` + `WINDOWS_CERTIFICATE_PASSWORD`; ohne Secrets
bleibt der Build unsigniert und erfolgreich. Timestamp via
`signtool /tr` (Default `http://timestamp.digicert.com`), danach
`signtool verify /pa /all` + `Get-AuthenticodeSignature`, erst dann
`SHA256SUMS.txt`.

Lokal (auch ohne gekauftes Zertifikat, selbstsigniertes Testzertifikat):

```powershell
$env:WINDOWS_CERTIFICATE_PATH = 'C:\secure\nexus-test.pfx'
$env:WINDOWS_CERTIFICATE_PASSWORD = '<passwort>'
node scripts/sign-windows.mjs apps\manager\src-tauri\target\release\nexus-manager.exe `
  "apps\manager\src-tauri\target\release\bundle\nsis\Nexus Server Control Center_0.4.0_x64-setup.exe"

pwsh -File scripts/verify-windows-signature.ps1 -Path "apps\manager\src-tauri\target\release\nexus-manager.exe"
```

Selbstsigniert → `STATUS=UnknownError`/untrusted (mit `-RequireTrusted` Exit 1);
ohne Zertifikat meldet das Signierskript „übersprungen“ (Exit 0). Zertifikat,
PFX und Passwort niemals committen. Details: [`docs/RELEASE.md`](../../docs/RELEASE.md).

## Ablauf (M1)

1. **probe** – erkennt Windows, Docker (installiert/läuft/Version/Compose), WSL,
   freie Ports (80/443/7881/3478) und den Server-Zustand.
2. **installDocker** (falls nötig) – WSL2 + Docker Desktop via winget (erhöht),
   Docker Desktop starten, bis 5 min auf `docker info` warten; Fortschritt über
   das Event `setup:progress`.
3. **prepareServer** – kopiert das gebündelte `server/**` nach `dataDir`
   (idempotent; vorhandene `.env`/`Caddyfile` bleiben erhalten).
4. **writeConfig(config)** – erzeugt fehlende Secrets (Ed25519-JWK, Secrets-Key,
   DB-/Redis-Passwörter, LiveKit-/S3-Credentials), schreibt `<dataDir>/.env`
   (ACL nur aktueller Benutzer) und die modusabhängige `Caddyfile`.
5. **startStack** – `docker compose ... up -d --build`, danach Health-Poll auf
   `/healthz` (max. 120 s). **stopStack**/**restartStack** analog.
6. **createAdmin** – `POST /api/v1/auth/register` mit
   `x-nexus-device-name: Nexus Manager`, `x-nexus-device-platform: windows`,
   `x-nexus-device-install: manager-<uuid>` (UUID pro Installation persistiert).
7. **pairing** – URL (ohne `/api/v1`), `nexus://server?url=…` und QR-PNG-Data-URL
   für die Client-App.

### Modi

| Modus    | Caddyfile                                                 | URL-Beispiel               | Hinweis                                                                                                                                                               |
| -------- | --------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `local`  | `http://localhost` (kein TLS/HSTS)                        | `http://localhost`         | Nur Loopback-Ports; kein TURN; Cookies ohne `__Host-`.                                                                                                                |
| `lan`    | `https://<lanHost>` + `tls internal` (LiveKit via `/rtc`) | `https://192.168.1.10`     | CA-Zertifikat muss auf Clients vertraut sein; LiveKit `wss://<host>[:port]` über `/rtc` — **kein DNS-Eintrag**; kein TURN; Passkeys brauchen Hostname (IP ⇒ Warnung). |
| `public` | `<domain>` + ACME (`acmeEmail`)                           | `https://chat.example.com` | DNS A/AAAA + offene Ports (inkl. TURN) nötig.                                                                                                                         |
| `tailscale` | `https://<tailscale.host>` + Tailscale-Zertifikat oder `tls internal` | `https://server.tailnet.ts.net` | Nur Tailnet-IP gebunden (kein 0.0.0.0); keine Firewall-/TURN-Regeln; Details `docs/DEPLOYMENT-TAILSCALE.md`. |
| `native` | `http://127.0.0.1:18080` (Caddy, HTTP) | `http://127.0.0.1:18080` | **Experimentell:** nativ ohne Docker/WSL (Node/PG/Garnet/SeaweedFS/LiveKit/Caddy); nur lokal; Details `docs/NATIVE-LITE.md`. |

Standard-Ports: 80/443 (konfigurierbar; URLs enthalten bei ≠443 den Port).
`local` bindet Caddy/LiveKit/RTC nur an `127.0.0.1` (keine TURN-Ports), `lan`
veröffentlicht Caddy + RTC-Medien auf `0.0.0.0` (LiveKit intern, Signaling über
`wss://<host>[:port]/rtc`), `public` zusätzlich TURN (3478 + Relay
50101–50200/udp). `tailscale` bindet Caddy, 7881/TCP und 50000–50100/UDP
ausschließlich an die Tailnet-IPv4; `7880` wird nicht veröffentlicht, TURN ist
aus. Eine Runtime-`livekit.yaml` setzt `use_external_ip`/`node_ip`/
`turn.enabled` je Modus.

### Tailscale

- `tailscaleStatus()` liefert `{installed,running,hostname,ipv4,httpsEnabled}`;
  `installTailscale()` installiert `Tailscale.Tailscale` erhöht (winget,
  Fortschritt `tailscale:progress`).
- `tailscaleCert()` ruft `tailscale cert <host>` und schreibt
  `<dataDir>/certs/{cert,key}.pem` (read-only in Caddy gemountet). Caddy nutzt
  dann `tls /certs/cert.pem /certs/key.pem`; sonst `tls internal` + `exportCa`.
  `useCert` (Default true) steuert das.
- Bind-IP = `tailscale.ip`, sonst `tailscale status` (100.x), sonst die
  Host-IP — **nur innerhalb `100.64.0.0/10`**. `0.0.0.0`, Loopback, LAN- und
  öffentliche IPv4 werden abgelehnt; `configure` verweigert den Modus ohne
  Tailnet-IPv4. Ausnahme nur für Tests/Dev:
  `tailscale.allowNonTailscaleIp`/CLI `--allow-non-tailscale-ip` (deutliche
  Warnung; nicht in der Release-UI anbieten).
- Firewall: keine Regeln; Tailnet-ACLs übernehmen den Zugriff.

### Native (experimentell, M5a)

`mode = native` startet den Stack **ohne Docker/WSL** auf Windows x64.
`native.network` wählt `local` (Default, 127.0.0.1/HTTP 18080),
`lan`, `tailscale` oder `public` (Details M5b-2):

- `nativePrepare()` lädt gepinnte Binaries aus
  `infra/manager/native-manifest.json` (Node 22.23.5, PostgreSQL 17.12 ohne
  pgAdmin, SeaweedFS 4.55, LiveKit 1.13.11, Garnet 2.2.14, Caddy 2.11.9;
  SHA256, Caddy SHA-512), prüft vor dem Entpacken, entpackt traversal-sicher
  nach `<dataDir>/native/bin/<name>/<version>/` und initialisiert PostgreSQL
  (scram, `55432`, `127.0.0.1`).
- `nativeStart()` startet PG → Garnet (`--lua --lua-transaction-mode`, 56479) →
  SeaweedFS (S3 19000) → LiveKit (17880/17881, UDP 51000–51100) → API
  (`api-runtime/dist/index.js`, 18082) → Caddy (18080, `/api`,`/ws`,
  `/healthz`,`/readyz`,`/rtc`, SPA) und pollt `/readyz` 120 s. Ohne aktive
  Native-Firewall verlangt der Start `allowWithoutFirewall: true` (sonst
  Fehler „Firewall-Regeln zuerst anwenden (UAC) oder bewusst ohne Firewall
  starten.“; CLI: `native-start --allow-without-firewall`). `nativeStop()`
  beendet in umgekehrter Reihenfolge (PG via `pg_ctl stop`), PIDs in
  `<dataDir>/native/state.json`; harte Timeouts (pg_ctl 10 s/Stop 6 s,
  taskkill 5 s, Health 2 s), Budget 10 s, Port-Fallback ohne State.
- `nativeStatus()`/`nativeLogs()` liefern Dienste (PID/Health) und Logs;
  `nativeProbe()` prüft Binaries/Ports und liefert `components`
  (Name/Version/installiert), `running` und `firewallActive`. `probe` erkennt
  Native an `manager.json`/`native/config/native.env` und meldet
  `server.configured=true`, `server.mode=native`, `server.running` aus dem
  Native-Status (nicht Docker). Alle externen Probe-/Status-Aufrufe laufen
  versteckt über `winproc` (2 s pro Aufruf, Probe-Budget 4 s); `docker compose
  ps` ist lock-frei und 2 s begrenzt. Auch State-/Secret-Writes (`whoami`,
  `icacls`) und Native-Setup-Aufrufe (`initdb`, `psql`, Migrationen,
  `tasklist`, `weed shell`) sind versteckt und zeitbegrenzt. Events:
  `native:progress`, `native:changed`.
- `getMode()` liefert den aktiven Modus. Backups (`createBackup` etc.) sind im
  Native-Modus nativ implementiert (siehe M5b unten); Updates bleiben Docker.
- Layout: `<dataDir>/native/{bin,data,logs,config,downloads,backups}`; Secrets in
  `native/config/native.env` (ACL); API-Runtime in `<dataDir>/api-runtime`.
  `native/data/**` und `native/logs/**` bekommen **einmalig** eine vererbbare
  ACL (`(OI)(CI)F` für Ordner, `F` für Dateien, nur aktueller Benutzer, kein
  `/T`); der Marker `.acl-hardened` überspringt die Rekursion bei weiteren
  Starts/Configure. Nach `initdb` wird sie erzwungen erneuert.
  Junctions/Reparse-Points werden nicht verfolgt.
- `native-prepare` prüft alle Native-Ports (55432, 56479, 19000, 17880,
  17881, 18082, 18080) und bricht bei Belegung ab. Die native Caddyfile setzt
  eine restriktive CSP (`default-src 'self'`, `frame-ancestors 'none'`,
  `connect-src 'self' ws: wss: http://127.0.0.1:19000` für S3-Uploads) und
  `bind 127.0.0.1` (Caddy bindet sonst auf Windows an alle Interfaces).
- Firewall (`firewall apply`, elevated): Native legt eine **Block-Regel**
  `Nexus Native RTC TCP Block` an (`dir=in action=block protocol=TCP
  localport=17881 remoteip=any profile=any`) und erlaubt nur UDP-Loopback
  (`Nexus Native RTC UDP`, 51000–51100/UDP, `remoteip=127.0.0.1`). Additive
  Allow-Regeln für 127.0.0.1 hätten 17881 nicht geschützt; Block-Regeln haben
  in der Windows-Firewall Vorrang. Es werden keine Program-Allow-Regeln
  (z. B. `livekit-server.exe`) angelegt. Lokale Calls nutzen UDP-Loopback;
  LiveKit-HTTP bindet an `127.0.0.1`.
- `nativeProbe`/`nativeStatus` liefern `firewallActive`; für die Block-Regel
  werden Name, Enabled, Richtung, Aktion, Protokoll, Port und RemoteIP per
  `netsh` geprüft (nicht nur Existenz). `nativeStart`, `startStack` und
  `nativeRestart` nehmen `allowWithoutFirewall` an (Default **false**): ohne
  aktive Regeln bricht der Start ab; mit `true` startet er und liefert
  `warnings` („RTC-Port 17881/TCP ist ohne Firewall im LAN erreichbar —
  Regeln anwenden (UAC).“). NativePanel zeigt bei `firewallActive=false` einen
  roten Hinweis mit `native-firewall-apply` und eine bewusste
  „Ohne Firewall starten“-Checkbox; der Wizard bietet denselben Apply-Schritt
  und dieselbe Checkbox vor dem Start an.
- Admin/Settings: `api_env` setzt `NEXUS_MANAGER_TOKEN` aus `native.env` nur im
  nativen API-Prozess (nie `MANAGER_TOKEN`, nie in Logs);
  `GET /api/v1/admin/settings` ist damit 200 (direkt 18082 und über Caddy).
- S3-Bucket: SigV4-`PUT /<bucket>` mit Retry (20 s) statt `weed shell`
  (blockierte im GUI ohne Konsole). UI-Start-Timeout 180 s, Stop 30 s.
- Release-Smoke: Dashboard 1,3 s nach WebView-Start (Splash weg),
  `probe` 1,58 s, `nativeProbe` 136 ms, UI-Stop 3,4 s, UI-Start 66 s →
  `/readyz` 200/6/6 healthy, finaler Stop 5,1 s.
- **WebAuthn/Passkeys:** Native läuft auf `http://127.0.0.1:18080`. Passkeys
  benötigen einen RP-ID-fähigen Hostnamen (kein IP-Origin) — im Native-Modus
  daher **keine Passkeys**; Anmeldung per Passwort. Details in
  `docs/NATIVE-LITE.md`.
- Grenzen M5a: nur lokal/HTTP; Update/Admin nicht nativ, Garnet-Persistenz/Last
  offen. Autostart und native Backups siehe M5b. Docker-Modi bleiben Standard.

## M5b-1 — Native Autostart und Backups

- **Autostart (Task Scheduler, per-user):** Beim Anmelden startet
  `"<Manager-Exe>" --native-autostart` den Native-Stack ohne Fenster, wenn er
  nicht läuft (`allowWithoutFirewall=false`, Log
  `native/logs/autostart.log`, Exit 0/2). `nativeAutostartStatus()` liefert
  `{supported,enabled,taskName}` für `Nexus Native Autostart`,
  `setNativeAutostart(enabled)` legt den Task an bzw. löscht ihn.
  `schtasks /Create /SC ONLOGON` ist der Primärweg; verweigert die lokale
  Richtlinie das ohne UAC, wird derselbe Task über die Task-Scheduler-API
  (`Register-ScheduledTask -AtLogOn -User <aktueller Benutzer>`) angelegt.
  Nach einem App-Umzug zeigt der Task auf den alten Pfad → einmal
  deaktivieren/aktivieren (oder `setNativeAutostart(true)` erneut).
  Die Tasks nutzen den Default-Datenordner `%ProgramData%\Nexus`; für einen
  abweichenden Datenordner den Task manuell mit `--dir <dataDir>` anlegen.
- **Backups (`<dataDir>/native/backups/<YYYYMMDDTHHMMSSZ>/`):**
  `createBackup()` erzeugt `db.dump` (nativer `pg_dump -Fc`), `seaweed.tar.gz`
  (`native/data/seaweed`), `config.tar.gz` (`native/config`) und
  `manifest.json` (Version, Zeit, Größen, SHA256); ACL bleibt benutzerprivat.
  `restoreBackup(id)` prüft SHA256, erstellt ein Pre-Restore-Backup, stoppt den
  Stack, startet PostgreSQL kurz für `pg_restore --clean --if-exists
  --no-owner`, entpackt die Verzeichnisse (Staging + Austausch, Tar-Traversal
  geprüft), startet den Stack neu und wartet auf `/readyz`. Fehler lösen einen
  automatischen Rollback auf das Pre-Restore-Backup aus. Native-Restore ist für
  dieselbe Installation gedacht: PostgreSQL-Rollenpasswörter stecken nicht im
  Dump; ein fremdes `native.env` aus einem anderen `dataDir` kann deshalb zum
  Rollback führen.
- **Zeitplan:** `setBackupSchedule({enabled,time,keep})` legt im Native-Modus
  den per-user Task `Nexus Native Backup` an
  (`"<Exe>" --native-backup`, `/SC DAILY /ST HH:MM`, ohne Admin) oder löscht
  ihn. Der Lauf erstellt ein Backup und wendet `keep` an; Log
  `native/logs/backup.log`. `getBackupSchedule()` liefert weiterhin
  `{enabled,time,keep}` aus `manager-settings.json`.

## M5b-2 — Native Netzwerke (LAN/Tailscale/Public)

`ServerConfig.native` (optional, Default `local`):

```json
{
  "network": "local|lan|tailscale|public",
  "lanHost": "192.168.1.10",
  "domain": "chat.example.com",
  "acmeEmail": "admin@example.com",
  "tailscale": { "host": "nexus.tailnet.ts.net", "ip": "100.64.0.5", "useCert": true },
  "ports": { "http": 8080, "https": 8443 }
}
```

- **local:** unverändert — Caddy `http://127.0.0.1:18080`, `bind 127.0.0.1`,
  API 18082 hinter Caddy, `17881/TCP` per Block-Regel gesperrt, UDP nur
  Loopback. `native.ports` wird ignoriert.
- **lan:** Caddy `https://<lanHost>[:httpsPort]` mit `tls internal`, `bind
  0.0.0.0`; API bleibt `127.0.0.1:18082`, LiveKit HTTP/WS `127.0.0.1:17880`
  hinter `/rtc` und `/twirp/*`; `PUBLIC_API_URL=https://…`,
  `__Host-nexus_refresh`, `TRUST_PROXY=true`; LiveKit `node_ip` = LAN-IPv4,
  `use_external_ip:false`; RTC 17881/TCP + UDP 51000–51100 auf allen
  Interfaces. Firewall: Allow 8080/8443/17881/UDP nur für das **echte
  LAN-CIDR** aus `lanHost` + lokaler Interface-Netzmaske (z. B.
  `192.168.1.0/24`), keine Public-Regel. Root-CA mit
  `exportCa`/`nexus-setup export-ca`.
- **tailscale:** Caddy bindet nur an die Tailnet-IPv4 (CGNAT 100.64.0.0/10);
  `tls <certs/cert.pem> <certs/key.pem>` wenn vorhanden, sonst `tls internal`;
  LiveKit `node_ip` = Tailnet-IP, `use_external_ip:false`; Firewall Allow nur
  `100.64.0.0/10`, keine Public-Regeln. `--allow-non-tailscale-ip` ist ein
  Test-Override (Bind an LAN-IP).
- **public:** Caddy `https://<domain>` mit ACME (`email acmeEmail`), `bind
  0.0.0.0`, Port 80/443 (oder `native.ports` — ACME braucht extern 80/443);
  LiveKit `use_external_ip:true`, kein `node_ip`; Firewall Allow
  80/443/17881/UDP public. TURN ist im Native-Modus **deaktiviert**
  (dokumentiert; bei Bedarf separat betreiben).
- **Firewall/Gate:** Vor jedem Apply werden **alle** Nexus-Native-Regeln
  entfernt; danach nur die Regeln des aktiven Netzes. `firewallActive` prüft
  Name/Enabled/Richtung/Aktion/Protokoll/Port/Remote-Scope jeder erwarteten
  Regel. `nativeStart`/`startStack`/`nativeRestart` benötigen für **alle**
  Netze passende Regeln oder `allowWithoutFirewall=true`.
- **P2-Härtung (LAN):** `LocalSubnet` ist interface-relativ (WSL2/Hyper-V
  172.27.x galt als „lokal“) und Windows-Dialog-Programmregeln für
  `caddy.exe`/`livekit-server.exe` (Any/Any) hebelten die Port-Regeln aus.
  Deshalb: LAN-Scope = exaktes CIDR (`lanHost` + Netzmaske, z. B.
  `192.168.1.0/24`); `apply` löscht breite inbound-Allow-Programmregeln dieser
  Binaries unter `<dataDir>/native/bin` und meldet sie als
  `removedProgramRules`; `firewallActive=false` + Warnung, solange eine solche
  Regel existiert. Grenze: WSL2/Hyper-V-Traffic wird in dieser Umgebung trotz
  Scope/Block nicht von der Defender-Firewall gefiltert (Hyper-V-Firewall);
  ein externer LAN-Client ist für den Endbeleg nötig.
- **Caddy-Speicher:** `<dataDir>/native/data/caddy` (interne CA unter
  `pki/authorities/local/root.crt`); LAN/Tailscale nutzen
  `auto_https disable_redirects` (kein unnötiger Port-80-Listener), Public
  nutzt ACME inkl. HTTP-Redirect.
- **Health/Ready je Netz:** `web_url(config)` ist local
  `http://127.0.0.1:18080`, LAN `https://<lanHost>:<httpsPort>`, Tailscale
  `https://<host>[:port]`, Public `https://<domain>[:port]`. Start/Status/
  Probe/CLI nutzen dieselbe URL (kein hartes 127.0.0.1 außer local); interne
  Certs werden mit `insecure` geprüft. Bei Start-Timeout nennt der Fehler die
  gepollte URL + letzte Caddy-Logzeile; der bereits gestartete Stack wird im
  Fehlerpfad gestoppt.
- **Presigned Datei-URLs:** Native LAN/Tailscale/Public setzen
  `S3_PUBLIC_ENDPOINT=https://<host>[:port]`; Caddy proxyt
  `/nexus-files/*` (Pfad bleibt) nach `127.0.0.1:19000` (local direkt, ohne
  Proxy). Docker: `infra/caddy/Caddyfile.prod` → `seaweedfs:8333`,
  `docker-compose.prod.yml` → `S3_PUBLIC_ENDPOINT=https://app.${NEXUS_DOMAIN}`,
  Manager-Override → `${NEXUS_S3_PUBLIC_ENDPOINT}`. Same-origin ist durch
  `connect-src 'self'` gedeckt.

## Headless-CLI (Diagnose/QA)

Dasselbe Backend ohne UI — nützlich für Server-Setups und automatisierte Läufe:

```bash
cargo run --bin nexus-setup -- --help
cargo run --bin nexus-setup -- --dir C:\Nexus probe
cargo run --bin nexus-setup -- --dir C:\Nexus configure --mode local --http-port 8088 --https-port 8443
cargo run --bin nexus-setup -- --dir C:\Nexus start
cargo run --bin nexus-setup -- --dir C:\Nexus status
cargo run --bin nexus-setup -- --dir C:\Nexus admin --handle admin --password '…'
cargo run --bin nexus-setup -- --dir C:\Nexus pairing
cargo run --bin nexus-setup -- --dir C:\Nexus update-check
cargo run --bin nexus-setup -- --dir C:\Nexus update-apply
cargo run --bin nexus-setup -- --dir C:\Nexus update-rollback
cargo run --bin nexus-setup -- --dir C:\Nexus firewall status
cargo run --bin nexus-setup -- --dir C:\Nexus firewall apply
cargo run --bin nexus-setup -- --dir C:\Nexus firewall remove
cargo run --bin nexus-setup -- --dir C:\Nexus export-ca
cargo run --bin nexus-setup -- --dir C:\Nexus native-probe
cargo run --bin nexus-setup -- --dir C:\Nexus native-start --allow-without-firewall
cargo run --bin nexus-setup -- --dir C:\Nexus native-status
cargo run --bin nexus-setup -- --dir C:\Nexus native-stop
# Native-Netz konfigurieren (local|lan|tailscale|public):
cargo run --bin nexus-setup -- --dir C:\Nexus configure --mode native --native-network lan \
  --lan-host 192.168.1.10 --http-port 8080 --https-port 8443
# Manager-Binary ohne GUI (Task Scheduler):
nexus-manager.exe --native-autostart   # nutzt %ProgramData%\Nexus
nexus-manager.exe --native-backup
nexus-manager.exe --native-backup --dir D:\Nexus   # Test/eigener Datenordner
cargo run --bin nexus-setup -- --dir C:\Nexus tailscale-status
cargo run --bin nexus-setup -- --dir C:\Nexus tailscale-cert
cargo run --bin nexus-setup -- --dir C:\Nexus configure --mode tailscale --tailscale-host server.tailnet.ts.net --tailscale-ip 100.101.102.103
cargo run --bin nexus-setup -- --dir C:\Nexus configure --mode native
cargo run --bin nexus-setup -- --dir C:\Nexus native-prepare
cargo run --bin nexus-setup -- --dir C:\Nexus native-start
cargo run --bin nexus-setup -- --dir C:\Nexus native-status
cargo run --bin nexus-setup -- --dir C:\Nexus native-stop
cargo run --bin nexus-setup -- --dir C:\Nexus stop
```

- `configure` kopiert das Server-Bundle, erzeugt Secrets/`.env`/`Caddyfile` und
  `manager.json`; `start` baut/startet Compose und pollt `/healthz`; `status`
  liefert JSON (One-Shot-Services `migrate`/`storage-init` zählen nicht als
  unhealthy); `pairing` schreibt `pairing.png` in den dataDir; `stop` entfernt
  Container/Netzwerk (Volumes bleiben).
- Exit-Codes: 0 = ok, 1 = Laufzeit-/Healthfehler, 2 = Aufruf-/Argumentfehler.
- Compose-Projektname ist **pro dataDir deterministisch**:
  `nexus-<8 hex sha256(canonical dataDir)>` (z. B. `nexus-1a2b3c4d`). Zwei
  Instanzen teilen damit weder Container, Netzwerk, Ports noch Volumes
  (`<project>_seaweeddata`, `<project>_caddydata`, …). Der Name steht im
  Backup-Manifest (`project`). Compose-Aufrufe sind intern serialisiert und
  wiederholen „already in progress“/„No such container“ einmal mit Backoff.
  Alte Test-Volumes `nexus-prod_*` können nach der Umstellung manuell entfernt
  werden (keine Migration nötig, M2 unveröffentlicht).
- **Local-Modus** startet die API mit `NODE_ENV=development` (Compose-Override),
  weil `ws://localhost:7880` als LiveKit-URL in der Produktionsvalidierung
  unzulässig ist. Für `lan`/`public` gilt `NODE_ENV=production`.

## Daten & Deinstallation

- Standard-Datenverzeichnis: `%ProgramData%\Nexus`
  - `server/` – entpacktes Bundle (Compose, API/Packages, Web-Dist)
  - `.env` – Secrets (nur aktueller Benutzer, **niemals loggen**)
  - `Caddyfile`, `manager.json`, `.manager-install-id`
  - `certs/` – Tailscale-Zertifikat (`cert.pem`, `key.pem`; nur tailscale-Modus)
  - `backups/` – `<YYYYMMDDTHHMMSSZ>/` (siehe unten)
  - Docker-Volumes liegen in Docker (`<compose project>_*`, pro dataDir
    `nexus-<8hex>_*`) – **nicht** im dataDir.
- Deinstallation: App deinstallieren, optional `%ProgramData%\Nexus` löschen und
  im dataDir `docker compose ... down -v` ausführen (entfernt Volumes/Container);
  Docker Desktop/WSL2 werden nicht automatisch deinstalliert. M1 bietet bewusst
  **keinen** „alles löschen“-Button; `stop` entfernt nur Container/Netzwerk und
  lässt Daten-Volumes bestehen.

## Sicherheit

- Secrets entstehen lokal in Rust; `.env` erhält eine restriktive ACL.
- Keine Secrets in Logs/Fehlermeldungen; `readLogs` liefert nur Compose-Logs.
- Kein Netzwerk-Listener, kein Docker-Socket-Mount.
- `installDocker` nutzt eine erhöhte PowerShell nur für WSL2/winget und meldet
  Fehler (UAC, Neustart, Virtualisierung) explizit.

## M2 — Admin, Backups, Updates, Firewall

Das Setup erzeugt zusätzlich `NEXUS_MANAGER_TOKEN` (32 B base64) in `.env`; der
Manager spricht die Admin-API ausschließlich mit
`Authorization: Bearer <NEXUS_MANAGER_TOKEN>` an. `createAdmin` nutzt jetzt
`POST /api/v1/admin/users` mit `isAdmin: true` (funktioniert auch bei
geschlossener Registrierung). Fehlt der Token: „Server neu einrichten“.

### Admin-Commands

| Command                                               | Rückgabe                                                                         |
| ----------------------------------------------------- | -------------------------------------------------------------------------------- |
| `adminStats()`                                        | `{users,disabledUsers,conversations,messages,activeSessions,storageBytes\|null}` |
| `listUsers({query?,cursor?,limit?})`                  | `{users: AdminUser[], nextCursor: string\|null}`                                 |
| `createUser({handle,password,displayName?,isAdmin?})` | `{user}`                                                                         |
| `updateUser(id,{displayName?,isAdmin?,isDisabled?})`  | `{user}`                                                                         |
| `resetUserPassword(id,password)`                      | `void`                                                                           |
| `revokeUserSessions(id)`                              | `{revoked}`                                                                      |
| `getSettings()` / `setRegistration(open)`             | `{registrationOpen}`                                                             |

`AdminUser = {id,handle,displayName?,isAdmin,isDisabled,createdAt?,lastSeenAt?}`.

### Backups (`<dataDir>/backups/<YYYYMMDDTHHMMSSZ>/`)

`createBackup()` → `db.dump` (pg_dump -Fc) + `seaweeddata.tar.gz` +
`caddydata.tar.gz` + `caddyconfig.tar.gz` + `manifest.json` (Version, Zeit,
Projekt, Größen, SHA256). `listBackups()` prüft SHA256 (`status: ok|corrupt`).
`restoreBackup(id)` erstellt **automatisch ein Pre-Restore-Backup**, stoppt
api/caddy/seaweedfs, `pg_restore --clean --if-exists --no-owner`, entpackt die
Volumes, startet den Stack und prüft `/healthz`. Bei einem Fehler wird
automatisch das Pre-Restore-Backup eingespielt; die Meldung enthält
„vorheriger Stand wiederhergestellt: ja/nein“ (bei „nein“ Pfad + CLI-Befehl).
`deleteBackup(id)` nur innerhalb `backups/` (Timestamp-ID, kein Traversal).
Backup-Ordner und -Dateien erhalten dieselbe restriktive Benutzer-ACL wie `.env`
(keine Vererbung; SYSTEM/Administratoren entfernt). Das `dataDir` selbst wird
beim `configure` gehärtet (nur das Verzeichnis, nicht rekursiv – der
Server-Bundle-Baum bleibt für den Docker-Backend lesbar). ACL-Härtung ist
**Best-Effort und nie ein Restore-Kriterium**: Der Principal kommt aus `whoami`
(`DOMAIN\user`), Fehler werden als Warnung (`backup:progress` Schritt `warning`
/ `warnings` im Backup-Objekt) gemeldet, Backup und Restore laufen weiter.
Hinweis: `icacls /T` mit `(OI)(CI)` ist tabu (hinterlässt Dateien mit leerer
DACL); Verzeichnisse werden einzeln gehärtet.

Zeitplan: `getBackupSchedule()` / `setBackupSchedule({enabled,time:"HH:MM",keep})`
legt einen Windows-Task `Nexus Backup` an (`schtasks`, `--backup`-CLI). Der
Task-Lauf erstellt ein Backup und wendet `keep` an. CLI:
`nexus-setup --dir <dataDir> --backup` (headless, ohne Fenster).

Im **Native-Modus** gelten dieselben Commands, aber anderer Pfad/Inhalt:
`<dataDir>/native/backups/…` mit `db.dump`/`seaweed.tar.gz`/`config.tar.gz`,
Task `Nexus Native Backup` (`--native-backup`, per-user ohne Admin) und
`/readyz` statt `/healthz` (Details unter M5b-1).

### Updates (signiert)

`checkUpdate()` liest `updateUrl` aus `manager-settings.json`, lädt
`<url>/latest.json` (`{version,url,sha256,signature}`) und vergleicht semver mit
`server/version.json`. **Vor** Download/Apply wird die Ed25519-Signatur über
`version + "\n" + url + "\n" + sha256` geprüft. Public Key: **Release-Builds
müssen** `NEXUS_UPDATE_PUBLIC_KEY` zur Build-Zeit setzen (eingebettet); ohne
Key meldet der Release-Manager „Updates sind deaktiviert (kein Public Key)“.
In Debug-Builds greift zusätzlich die Laufzeit-Variable (Dev/QA) — kein stiller
Release-Fallback. `checkUpdate()` liefert
`{current,available,version,signed,verified,unsignedAllowed,warnings}`.
Ohne Signatur oder mit ungültiger Signatur blockiert `applyUpdate()`; nur
`allowUnsignedUpdates=true` (Default **false**, Dev/Local) akzeptiert
unsignierte Feeds – mit Warnung (`unsignedAllowed` im Ergebnis). `applyUpdate()`
lädt, prüft SHA256, erstellt ein Backup, sichert das Bundle nach
`server.bak-<ts>`, tauscht es, baut/startet und prüft Health; bei Fehler
automatischer Rollback (inkl. erneutem Healthcheck). `rollbackUpdate()` stellt
das letzte `server.bak-*` wieder her.
ZIP-Einträge werden validiert (relativ, kein `..`, kein absoluter Pfad);
Limits: `latest.json` ≤ 64 KiB, Download ≤ 1 GiB, entpackt ≤ 2 GiB
(Zip-Bomb-Schutz); Update-URL nur HTTPS (HTTP nur für exakte Loopback-Hosts
`localhost`, `127.0.0.1`, `::1`; kein Präfix-Match, keine Userinfo
`user:pass@`, keine relativen URLs). Dieselbe Prüfung gilt für `latest.url`
beim ZIP-Download. Release/Signierung: `docs/RELEASE.md`
(`scripts/sign-update.mjs`).

**Native-Modus (M5b-3):** `applyUpdate()` nutzt denselben signierten Feed,
zieht aber nur das Server-Bundle (Apps/API/Web/Binaries) nach:
Native-Backup → Stop → Bundle nach `server.bak-<ts>` → ZIP-Entpacken
(Traversal-/Größen-Schutz, `version.json` muss zum Feed passen und neuer sein)
→ `native-prepare` (lädt/verifiziert neue Binaries aus
`infra/manager/native-manifest.json`; vorhandene Versionen werden
übersprungen) → Start + `/readyz`. Fehler bei Kopie/Prepare/Start lösen einen
automatischen Rollback aus (`server.bak` zurück, prepare/start, Meldung
„vorheriger Stand wiederhergestellt: ja/nein“). `rollbackUpdate()` macht
denselben Schritt ohne Feed. Das **Manager-Binary selbst** wird nicht per
Feed aktualisiert (weiterhin Installer). `api-runtime` gehört zum Bundle und
wird mitgetauscht.

**Manager-App-Updater (Tauri, getrennt):** `tauri-plugin-updater` +
`tauri-plugin-process`; UI-Karte „Händler-App“ (Über/Einstellungen) prüft,
zeigt die Version und installiert **nur nach Bestätigung**; danach Relaunch.
Public Key: `plugins.updater.pubkey` in `tauri.conf.json` (privater Key liegt
unter `%USERPROFILE%\.nexus\updater\key`, nie im Repo). Endpoint
`https://github.com/FreakItOut/aetos/releases/latest/download/latest.json`;
der Release-Workflow erzeugt `latest.json` aus der NSIS-`.sig` und den
CHANGELOG-Notizen. Beim Start prüft die App still und zeigt bei verfügbarem
Update ein Banner („Details“ → Update-Karte). `latest.json` liefert
`platforms["windows-x86_64"]{signature,url}` zur NSIS-`.sig`.
`dangerousInsecureTransportProtocol` nur in lokalen Testbuilds. CI signiert
nach Authenticode neu und lädt `.sig`+`latest.json` hoch; ohne
`TAURI_SIGNING_PRIVATE_KEY`/`_PASSWORD` wird ohne Updater-Artefakte gebaut
(kein Fehlschlag). Details/Key-Rotation: `docs/RELEASE.md`.

### Firewall

`firewallStatus()` → `{supported,rules:[{name,enabled}],active}` aus
`netsh advfirewall`. `applyFirewall()`/`removeFirewall()` nutzen erhöhte
PowerShell (`UAC`). Regeln je Modus: local/tailscale keine, LAN App-Ports +
7881/TCP + 50000–50100/UDP, public zusätzlich 3478/UDP + 50101–50200/UDP.
**Moduswechsel:** Apply entfernt zuerst alle bekannten Nexus-Regeln (feste
Namen aller Modi) und legt dann die des aktuellen Modus an; Remove löscht alle
Nexus-Regeln. Headless: `nexus-setup --dir <dataDir> firewall
status|apply|remove` (`status` ohne UAC; `apply`/`remove` erhöht wie die UI).

### Single-Instance

`tauri-plugin-single-instance` ist als erstes Plugin registriert: Ein zweiter
Start beendet sich und fokussiert das bestehende Fenster (`main`) — kein
zweiter Manager auf demselben Rechner/Datenordner.

Events: `admin:progress`, `backup:progress`, `update:progress`,
`firewall:progress`, `tailscale:progress` (`{step,message,percent}`).

## IPC-Vertrag

Siehe `src-tauri/src/model.rs` (camelCase-Serde): `probe`, `prepareServer`,
`writeConfig`, `startStack`, `stopStack`, `restartStack`, `stackStatus`,
`readLogs`, `createAdmin`, `pairing`, `openExternal`, `exportCa`,
`openDataDir`, `openDocs`, `installDocker`, `tailscaleStatus`,
`installTailscale`, `tailscaleCert`; Events `setup:progress` und
`stack:changed`.
`writeConfig` liefert zusätzlich `warnings` (z. B. LAN-IP ⇒ Passkey-Hinweis,
Tailscale ohne Zertifikat ⇒ CA-Hinweis).

## Troubleshooting

- **Docker läuft nicht:** Docker Desktop starten; nach WSL2-Installation ist oft
  ein Windows-Neustart nötig.
- **Port belegt:** `probe().ports` prüfen; Ports in `writeConfig` ändern (HTTPS
  braucht dann die URL mit Port).
- **LAN-Zertifikat:** `tls internal`-CA über `exportCa` nach
  `<dataDir>/caddy-root.crt` exportieren und auf den Clients importieren (oder
  öffentlichen Modus verwenden).
- **Kein Health:** `readLogs('api', 200)` und `readLogs('caddy', 200)` prüfen.
