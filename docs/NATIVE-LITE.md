# Native-Lite-Spike (ohne Docker/WSL)

**Stand:** 27.11.2026 · **Status:** abgeschlossen (Spike, keine Produktionsänderung)
**Ziel:** Messen, ob der Nexus-Stack auf Windows nativ lauffähig ist, inklusive
Login, Nachricht, Datei-Upload und Call mit zwei Browser-Tabs — als
Entscheidungsgrundlage für M4b.

**Arbeitsordner:** `%TEMP%\nexus-native-spike2` (nach dem Spike gelöscht).
**Nicht geändert:** App-Code, Dev-Stack, Produktionsdateien. Nur dieser Bericht
und temporäre Spike-Dateien.

---

## 1. Getestete Komponenten

| Komponente                | Version                 | Quelle                                                 | SHA256 des verwendeten Archivs                                         | Verifikation                                                                |
| ------------------------- | ----------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Node.js (x64)             | 22.23.5                 | nodejs.org `dist/v22.23.5/node-v22.23.5-win-x64.zip`   | `4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3`     | ✅ gegen `SHASUMS256.txt`                                                   |
| PostgreSQL (EDB-Binaries) | 17.12                   | EDB `postgresql-17.12-2-windows-x64-binaries.zip`      | `520c8c6f19abb3b31fa83ec5e486e2f769eedd7593d94e60a7cda8a5bfb4df91`     | SHA notiert (kein Upstream-Hash geprüft)                                    |
| SeaweedFS (`weed.exe`)    | 4.55 (windows amd64)    | GitHub Release 4.55                                    | `12dac2e97997aafb423e9cca3e4d6c9420eacac0291470c7a8b720b6c621f3f2`     | ✅ MD5 `b6e0424fd7e5be4e5b529b543c121bf2` = `seaweedfs.md5`                 |
| Caddy                     | 2.11.9                  | GitHub Release v2.11.9                                 | SHA-512 `98753d5d…b06871`; SHA-256 `ad93112d…e797e472`                 | ✅ SHA-512 = offizielle `caddy_2.11.9_checksums.txt` (Datei listet SHA-512) |
| LiveKit Server            | 1.13.11                 | GitHub Release v1.13.11 (windows amd64)                | `5d071ea43339f0140d24a66f0b2ff8a7bf6c4d0dceb19b30abca835670213667`     | ✅ = `livekit_checksums.txt`                                                |
| Garnet (Microsoft)        | 2.2.14                  | GitHub `win-x64-based-readytorun.zip` (MIT)            | `8d7a99ab34fce4ecdb6c63b54db03407fd442ac083514c752fe98328897e384a`     | ✅ = GitHub-Asset-Digest; 29.357.864 B, 88,5 MB entpackt                    |
| Redis (tporadowski-Port)  | 5.0.14.1                | GitHub tporadowski/redis                               | `018ea18a35876383cbb5f4cd0258adfc87747cf9d619bce1cf73a2e36f720ccf`     | SHA notiert; **zu alt** (siehe Blocker)                                     |
| Memurai Developer         | 4.1.2 (Redis-API 7.2.5) | winget `Memurai.MemuraiDeveloper` / `dist.memurai.com` | MSI `11d009c8e93912e1899b5263d0e7d78907903913e1672b30020612ada6d27446` | Installer schlug fehl; per `msiexec /a` entpackt; Lizenz nur Dev/Test       |

### A) Caddy-Hash — **verifiziert (SHA-512)**

Der frühere „Hash-Konflikt" war ein **Algorithmus-Fehler**: `caddy_2.11.9_checksums.txt`
listet **SHA-512** (128 Hex-Zeichen), verglichen wurde jedoch mit **SHA-256**
(64 Hex-Zeichen).

Frischer Download der exakten URL
`https://github.com/caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_windows_amd64.zip`
(18.384.117 Byte):

| Quelle                                      | Wert                                                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| SHA-256 der ZIP                             | `ad93112d335ee687100c4c9f11bced16ca590377976b7fe7883882b9e797e472` (GitHub-API-Asset-Digest ✅) |
| **SHA-512 der ZIP**                         | **`98753d5d4265…b06871`**                                                                       |
| `caddy_2.11.9_checksums.txt`, Zeile der ZIP | `98753d5d4265…b06871` ✅ **identisch**                                                          |
| SHA-256 der Checksums-Datei                 | `e4e1e43b…e0299f` = GitHub-API-Digest ✅                                                        |

**Ergebnis: Caddy 2.11.9 ist verifiziert und verwendbar.** Der in der
Aufgabenstellung genannte Wert `88347875…aeb8` stimmt **nicht** mit dem
SHA-512 des GitHub-Assets/der offiziellen Checksums überein (vermutlich ein
anderer Build/Artefakt); das Manifest pinnt deshalb den verifizierten Wert
`98753d5d…b06871`. Der Native-Manager prüft SHA-512 beim Download.

Weitere Tools: Windows PowerShell 5.1, Playwright 1.65.1 (Chromium 1255),
Windows SDK `signtool` nicht benötigt.

## 2. Architektur und Ports (alles nativ, ein Host)

| Dienst                       | Prozess                                 | Port(s)                                           |
| ---------------------------- | --------------------------------------- | ------------------------------------------------- |
| PostgreSQL                   | `postgres.exe` (EDB)                    | 55432 (nur 127.0.0.1)                             |
| Redis-Ersatz                 | `GarnetServer.exe` (Garnet 2.2.14, MIT) | 56479 (nur 127.0.0.1)                             |
| Redis/Memurai (Vergleich)    | `memurai.exe`                           | 56379 (nur 127.0.0.1)                             |
| SeaweedFS                    | `weed.exe server`                       | S3 19000, Master 19333, Volume 18081, Filer 18888 |
| LiveKit                      | `livekit-server.exe`                    | HTTP/WS 17880, RTC-TCP 17881, UDP 51000–51100     |
| Caddy                        | `caddy.exe run`                         | HTTP 18080 (Native-Modus; verifiziert, siehe A)   |
| Web/Proxy (nur Garnet-Spike) | Vite 8 Dev-Server                       | 18080 → `/api`,`/ws` an 18082                     |
| API                          | Node 22 `apps/api/dist/index.js`        | 18082 (nur 127.0.0.1)                             |

Im **Garnet-Spike** lieferte Vite die Web-UI; im **M5a-Native-Modus** übernimmt
Caddy 18080 (Reverse Proxy + SPA aus `<dataDir>/apps/web`).

## 3. Reproduzierbare Startbefehle

Alle Pfade relativ zu `$S = "$env:TEMP\nexus-native-spike2"`.

```powershell
# 1) PostgreSQL initialisieren (einmalig; Passwort über pwfile, nicht im Log)
& "$S\bin\postgres\pgsql\bin\initdb.exe" -D "$S\data\pg" -U nexus -A scram-sha-256 --pwfile="$S\config\pg-pw.txt"
# Start (postgresql.conf: port=55432, listen_addresses=127.0.0.1)
& "$S\bin\postgres\pgsql\bin\pg_ctl.exe" start -D "$S\data\pg" -l "$S\logs\pg-native.log"

# 2) Garnet (MIT, Redis-kompatibel) — Lua ist für Rate-Limit/EVALSHA Pflicht
Start-Process "$S\bin\garnet\net10.0\GarnetServer.exe" @(
  '--port','56479','--bind','127.0.0.1','--memory','1g',
  '--lua','--lua-transaction-mode',
  '--checkpointdir', "$S\data\garnet"
)
# Alternative mit Lizenz: Memurai Developer/Enterprise auf 56379

# 3) SeaweedFS
Start-Process "$S\bin\seaweedfs\weed.exe" @(
  'server', "-dir=$S\data\seaweed", '-ip=127.0.0.1',
  '-master.port=19333', '-volume.port=18081', '-filer.port=18888',
  '-s3', '-s3.port=19000', "-s3.config=$S\config\s3.json"
)

# 4) LiveKit
Start-Process "$S\bin\livekit\livekit-server.exe" "--config", "$S\config\livekit.yaml"

# 5) Web-UI + Same-Origin-Proxy (Garnet-Spike: Vite; M5a: Caddy)
$env:VITE_PORT='18080'; $env:VITE_API_PROXY='http://127.0.0.1:18082'
Start-Process cmd.exe -ArgumentList '/c','corepack pnpm --filter @nexus/web dev'

# 6) Migrationen + API (Node 22)
$env:DATABASE_URL='postgres://nexus:<pw>@127.0.0.1:55432/nexus'
$env:REDIS_URL='redis://127.0.0.1:56479'
$env:S3_ENDPOINT='http://127.0.0.1:19000'; $env:S3_ACCESS_KEY='<key>'; $env:S3_SECRET_KEY='<secret>'
$env:S3_BUCKET='nexus-files'; $env:S3_FORCE_PATH_STYLE='true'
# Optional: Origin für presigned URLs (same-origin Proxy /nexus-files/*).
# LAN/TS/Public: öffentliche Origin des Modus; leer = S3_ENDPOINT (Loopback).
$env:S3_PUBLIC_ENDPOINT='http://<origin>'
$env:LIVEKIT_URL='ws://127.0.0.1:17880'; $env:LIVEKIT_API_KEY='<key>'; $env:LIVEKIT_API_SECRET='<secret>'
$env:PUBLIC_API_URL='http://localhost:18080'; $env:WEB_ORIGINS='http://localhost:18080'
$env:WEBAUTHN_RP_ID='localhost'; $env:WEBAUTHN_ORIGINS='http://localhost:18080'
$env:SESSION_COOKIE_INSECURE='true'; $env:NODE_ENV='development'
$env:HOST='127.0.0.1'; $env:PORT='18082'
& "$S\bin\node\node-v22.23.5-win-x64\node.exe" apps\api\dist\migrate.js
Start-Process "$S\bin\node\node-v22.23.5-win-x64\node.exe" 'apps/api/dist/index.js'
```

Web-UI/API: <http://localhost:18080> (Web nutzt relatives `/api/v1`).
Keine Secrets aus dem Spike übernehmen; Test-Schlüssel/Passwörter waren nur
temporär und wurden gelöscht.

### Minimalkonfiguration

Caddy wird bewusst **nicht** dokumentiert/empfohlen (Hash-Konflikt, siehe A).
Der Garnet-Test nutzt den Vite-Dev-Proxy (Same-Origin) mit
`VITE_PORT=18080`, `VITE_API_PROXY=http://127.0.0.1:18082`; produktiv wäre ein
verifizierter Reverse Proxy (oder ein eigener statischer Server mit
`/api`/`/ws`-Proxy) nötig.

`config/livekit.yaml` (TURN aus, feste Ports):

```yaml
port: 17880
rtc:
  tcp_port: 17881
  port_range_start: 51000
  port_range_end: 51100
  use_external_ip: false
keys:
  <LIVEKIT_KEY>: '<LIVEKIT_SECRET>'
logging:
  level: info
```

`config/s3.json` (SeaweedFS-Identität; Keys = API-Env):

```json
{
  "identities": [
    {
      "name": "nexus",
      "credentials": [{ "accessKey": "<S3_ACCESS_KEY>", "secretKey": "<S3_SECRET_KEY>" }],
      "actions": ["Admin", "Read", "Write", "List", "Tagging"]
    }
  ]
}
```

## 4. Messwerte

### Startzeit (kalter Prozessstart, vorhandenes Datenverzeichnis)

| Messung                                                                           | Wert           |
| --------------------------------------------------------------------------------- | -------------- |
| PostgreSQL-Start (`pg_ctl`, Cluster vorhanden)                                    | **0,3–0,4 s**  |
| Garnet 2.2.14 bis Port offen                                                      | **1,05 s**     |
| Garnet → API `/readyz` 200 (PG/SeaweedFS/LiveKit bereits up)                      | **2,47–2,5 s** |
| API allein (`/healthz` 200, Memurai-Lauf)                                         | 2,9 s          |
| Redis/Memurai → SeaweedFS → LiveKit → Caddy → API bis `/readyz` 200 (erster Lauf) | 6,5–6,6 s      |

### RAM (Working Set, idle)

**Memurai-Stack (erster Lauf, nach Neustart + 30 s):**

| Dienst          | Prozesse           | RAM          |
| --------------- | ------------------ | ------------ |
| API (Node 22)   | 1                  | 84,4 MB      |
| PostgreSQL 17   | 6 (Haupt + Worker) | 88,1 MB      |
| Memurai 4.1.2   | 1                  | 38,4 MB      |
| SeaweedFS 4.55  | 1                  | 134,6 MB     |
| LiveKit 1.13.11 | 1                  | 36,2 MB      |
| Caddy 2.11.9    | 1                  | 34,1 MB      |
| **Summe idle**  |                    | **≈ 416 MB** |

**Garnet-Stack (zweiter Lauf, idle nach Neustart + 30 s, ohne Web-Server):**

| Dienst                        | Prozesse | RAM                           |
| ----------------------------- | -------- | ----------------------------- |
| API (Node 22)                 | 1        | 84,5 MB                       |
| PostgreSQL 17                 | 6        | 101,8 MB                      |
| **Garnet 2.2.14**             | 1        | **65,3 MB** (nach Last 80 MB) |
| SeaweedFS 4.55                | 1        | 85,9 MB                       |
| LiveKit 1.13.11               | 1        | 92,0 MB                       |
| **Summe idle ohne Web**       |          | **≈ 429,5 MB**                |
| Vite-Dev-Server (Web + Proxy) | 1        | 213,9 MB                      |
| **Summe inkl. Vite**          |          | **≈ 643 MB**                  |

Unter Last (Playwright mit Garnet: 2 Browser, Call, Upload) lagen API bei
~194 MB, Vite bei ~214 MB; Gesamt-Summe inkl. aller Dienste ~846 MB. Ein
produktiver statischer Web-Server wäre deutlich leichter als der Vite-Dev-Server.

### Platz

| Posten                                                                     | Größe        |
| -------------------------------------------------------------------------- | ------------ |
| Laufzeit-Binaries (wie entpackt, inkl. pgAdmin/StackBuilder)               | **1.383 MB** |
| davon PostgreSQL gesamt                                                    | 961 MB       |
| PostgreSQL **ohne** pgAdmin 4/StackBuilder (`bin`+`lib`+`share`)           | **≈ 137 MB** |
| Node 22                                                                    | 95 MB        |
| SeaweedFS                                                                  | 154 MB       |
| LiveKit                                                                    | 55 MB        |
| Caddy (verifiziert, M5a)                                                   | 50 MB        |
| Memurai (Vergleich)                                                        | 23 MB        |
| **Garnet 2.2.14**                                                          | **88,5 MB**  |
| **Realistischer Runtime-Footprint (ohne pgAdmin, mit Garnet, ohne Caddy)** | **≈ 530 MB** |
| Datenverzeichnis nach Memurai-Test (6 User, 7 Nachrichten, 2 Anhänge)      | 48,6 MB      |
| Datenverzeichnis nach Garnet-Test (2 User, 3 Nachrichten, 1 Anhang)        | 48,6–49 MB   |
| SeaweedFS-Daten (Ciphertext-Anhänge)                                       | < 0,1 MB     |
| Downloads beider Läufe (nicht zur Laufzeit nötig)                          | ~1.000 MB    |

## 5. Funktionale Nachweise

- `/healthz` 200 und `/readyz` 200 (Memurai-Lauf über Caddy; Garnet-Lauf direkt
  auf 18082 bzw. Web über Vite-Proxy 18080).
- Migrationen: `node dist/migrate.js` → „wende Migrationen aus … / fertig“.
- **Playwright-Test** (`spike/native`, temporär):
  „Login, DM-Nachricht, Datei-Upload und Call mit zwei Tabs“ →
  **1 passed** im Memurai-Lauf (10,1 s / 20,2 s) und **1 passed** im
  Garnet-Lauf (9,1 s), jeweils inklusive:
  - Registrierung + expliziter Login in frischem Browser-Kontext (neues Gerät),
  - DM anlegen, E2EE-Nachricht senden und beim zweiten Nutzer entschlüsselt sehen,
  - Datei hochladen (S3-presigned), Anhang-Karte bei beiden Nutzern,
  - Call mit zwei Tabs: je 2 Teilnehmer im Overlay, danach Leave.
- **Garnet-Kompatibilität** (RESP gegen 127.0.0.1:56479, ioredis):
  `PING=PONG`, `SET=OK`, `GET=value`, **`GETDEL=value`**, danach `GET=null`,
  `TTL=30`, `INCR=1`. Die API startet und `/readyz` ist 200; Rate-Limit nutzt
  `EVALSHA` erfolgreich (dafür `--lua --lua-transaction-mode`).
- DB-/Audit-Beleg: Memurai-Lauf `users=6`, `messages=7`, `attachments=2`,
  `rtc.token_issued=4`, `user.login=3`; Garnet-Lauf `users=2`, `messages=3`,
  `attachments=1`, `rtc.token_issued=2`, `ws.ticket_issued=6`.
- WebSocket/Realtime: mit Memurai **und** Garnet liefen Ticket-Handshake, Push,
  Nachricht und Call in den Playwright-Läufen fehlerfrei; mit dem zu alten
  Redis 5.0.14.1 scheiterte jeder Handshake an `GETDEL` (siehe 6.1).
- Call funktionierte ohne TURN (beide Clients lokal); TURN-NAT-Pfad **nicht**
  getestet.

## 6. Blocker und Risiken

### 6.1 Redis-Ersatz: Garnet ja, tporadowski nein, Memurai lizenzpflichtig

- Es gibt **kein offizielles Redis für Windows**. Der getestete
  tporadowski-Port (`Redis 5.0.14.1`, BSD-ähnlich, inoffiziell) ist zu alt:
  Die API nutzt `GETDEL` (Redis ≥ 6.2) für WS-Tickets →
  `ERR unknown command 'getdel'`, jeder WebSocket-Handshake scheitert. Folge:
  keine Realtime-Nachrichten, keine Calls, Presence/DMs ohne Push.
- **Garnet 2.2.14 (Microsoft, MIT)** funktioniert als Ersatz:
  - Quelle/Format: `win-x64-based-readytorun.zip` (29.357.864 B, 88,5 MB
    entpackt), SHA256 `8d7a99ab…e384a` = GitHub-API-Asset-Digest.
  - `PING`, `SET/GET`, **`GETDEL`**, `TTL`, `INCR`, `EVALSHA` (Rate-Limit),
    Pub/Sub und der komplette Playwright-Flow (Login, DM, Upload, Call mit
    zwei Tabs) liefen.
  - **Pflichtflag:** `--lua` (ohne schlägt `EVALSHA` fehl: „This instance has
    Lua scripting support disabled“, `/readyz` 500). Zusätzlich genutzt:
    `--lua-transaction-mode` für atomare Rate-Limit-Skripte.
  - RAM idle **65,3 MB** (nach Last 80 MB), Start bis Port **1,05 s**.
  - Grenzen: Garnet ist nicht Redis (Command-Abdeckung/Verhalten kann
    abweichen); Windows-Artefakt ist ein .NET-10-Readytorun-Build ohne
    getesteten Dienst-Installer; Persistenz/Backup, Cluster und Langzeitstabilität
    sind für M4b zu prüfen. Trotzdem: **lizenzfrei und hier voll kompatibel.**
- **Memurai Developer 4.1.2** (Redis-API 7.2.5) funktioniert ebenfalls
  vollständig (GETDEL, WS, Calls) und bleibt kommerzielle Fallback-Option.
  Lizenz: Developer-Edition ist für Entwicklung/Test kostenlos;
  **Produktion/Redistribution erfordert eine kommerzielle Lizenz** (vor M4b
  juristisch/vertraglich prüfen). Der MSI-Installer schlug in dieser Umgebung
  mit 1603 fehl; per `msiexec /a` entpackt und manuell gestartet — für ein
  Produkt braucht es einen sauberen, signierten Installer/Service.

**Entscheidung:** **Garnet ersetzt Memurai** für den Native-Lite-Pfad
(lizenzfrei); Memurai bleibt Fallback, wenn kommerzieller Support/garantierte
Redis-Kompatibilität gefordert ist.

### 6.2 PostgreSQL

- EDB-Binaries laufen, aber nur als Vordergrundprozess; **kein Windows-Dienst**,
  keine Autostart-/Recovery-Integration. `initdb`, `pg_ctl`, Passwortdatei,
  Port-/ACL-Konfiguration und Updates müssen vom Manager übernommen werden.
- 137 MB Nutzlast (ohne pgAdmin); Datenverzeichnis/Backup/Restore nativ nicht
  getestet (vorhandene Docker-Backups sind Volume-basiert).

### 6.3 LiveKit auf Windows

- Binary 1.13.11 läuft, meldet aber „Windows detected, capacity management is
  unavailable" (keine CPU-/Lastmessung). TURN/Relay und TLS-TURN wurden nicht
  getestet.
- Native-Konfiguration (M5a): `bind_addresses: [127.0.0.1]`, `rtc.node_ip:
127.0.0.1`, `rtc.use_external_ip: false`, `rtc.enable_loopback_candidate:
true`, `rtc.ips.includes: [127.0.0.1/32]`. Damit binden die UDP-ICE-Sockets
  an Loopback; `Get-NetUDPEndpoint` zeigt während eines Calls **keine**
  `0.0.0.0`-Listener im Bereich 51000–51100.
- `rtc.tcp_port` lässt sich in 1.13.11 **nicht** deaktivieren (`tcp_port: 0`
  und Weglassen fallen auf 17881 zurück); der TCP-Listener lauscht auf `::`
  (dual-stack). Schutz: Windows-Firewall-Regel `Nexus Native RTC TCP` mit
  `remoteip=127.0.0.1`, ebenso `Nexus Native RTC UDP` (51000–51100/UDP) —
  keine allgemeine Freigabe. `firewall apply` ist elevated, sonst best effort
  mit Warnung.
- Kein Windows-Dienst, nur Konsolenprozess.

### 6.4 TLS/Zertifikate

- HTTPS braucht ACME (öffentliche DNS/Ports) oder ein manuell verteiltes
  CA-/Tailscale-Zertifikat. Windows-Zertifikatsspeicher/Trust-Verteilung ist
  nicht integriert. Ein Reverse Proxy ist zusätzlich nötig; **Caddy 2.11.9 ist
  SHA-512-verifiziert** und einsetzbar (siehe A).

### 6.5 Caddy — verifiziert (Korrektur)

- Der frühere „Hash-Konflikt" war ein Vergleich von **SHA-256** (ZIP) gegen
  **SHA-512** (Caddys Checksums-Datei). Mit korrektem Algorithmus stimmt der
  SHA-512 der ZIP (`98753d5d…b06871`) exakt mit
  `caddy_2.11.9_checksums.txt` überein. Der in der Aufgabenstellung genannte
  Wert `88347875…aeb8` gehört **nicht** zu diesem GitHub-Asset.
- **Caddy 2.11.9 ist damit verifiziert einsetzbar** (Pin: SHA-512 + SHA-256).
  Der Garnet-Spike nutzte Vite nur als schnelleren Proxy; M5a verwendet Caddy.

### 6.6 Betrieb

- **Autostart/Supervision:** je nach Aufbau 5–7 Prozesse (PG, Garnet/Memurai,
  SeaweedFS, LiveKit, API, Web/Proxy), keine Dienste; ohne Service-Wrapper
  (WinSW/NSSM) enden sie bei Logoff/Reboot. Nicht Teil des Spikes.
- **Updates:** Node, PostgreSQL, SeaweedFS, LiveKit, Garnet (und ein
  verifizierter Reverse Proxy) müssen einzeln gepinnt/aktualisiert und mit
  Checksummen geprüft werden; kein Auto-Update.
- **Firewall/ACLs:** mehrere Listener; Datenverzeichnisse (PG, Seaweed,
  Garnet) brauchen restriktive ACLs; Secrets (S3-Keys, LiveKit-Keys,
  DB-Passwort, Manager-Token) dürfen nicht in Klartext-Configs landen.
- **Persistenz:** Garnet lief mit `--checkpointdir`, aber ohne
  Wiederanlauf-/Backup-Test; Memurai lief ohne RDB/AOF. Produktion braucht
  Persistenz, Backup und Wiederanlauf-Tests.
- **Web-UI:** `apps/web/dist` nutzt relatives `/api/v1`; im Spike proxied der
  Vite-Dev-Server `/api`/`/ws`. Ein Produktivbetrieb braucht einen
  verifizierten Proxy (Caddy derzeit nicht) oder CORS/WS-URL-Anpassung.

## 7. Entscheidung

**Technisch machbar und mit Garnet lizenzfrei — aber kein einfacher
Docker-Ersatz.** Der komplette Flow (Login, E2EE-Nachricht, Upload, Call mit
zwei Tabs) lief nativ mit Garnet; **Caddy 2.11.9 ist verifiziert**, der Aufwand
liegt im Betrieb (Supervisor, Services, Updates, Backups).

- **Garnet (MIT)** ersetzt Memurai für den Native-Lite-Pfad: lizenzfrei,
  GETDEL/EVALSHA/WS/Call verifiziert, ~65 MB RAM, 1 s Start.
  Einschränkung: nicht Redis, `.NET`-Readytorun-Artefakt, Persistenz/Service/
  Langzeitbetrieb noch nicht produktionsreif geprüft.
- **Memurai** bleibt Fallback, wenn kommerzieller Support oder garantierte
  Redis-Kompatibilität gefordert ist (Lizenzkosten).
- **Caddy 2.11.9** ist SHA-512-verifiziert und wird für Native-Lite verwendet
  (Same-Origin-Proxy `/api`, `/ws`, `/rtc`, SPA).
- Empfehlung: **Native-Lite mit Garnet + Caddy umsetzen**, wenn „kein Docker"
  gewünscht ist; sonst bleibt Docker/WSL die robustere Variante.

- **Nicht** „einfach Docker ersetzen": Sechs Prozesse, Service-/Update-/
  TLS-/Firewall-Aufwand sowie Windows-Dienste/Autostart fehlen noch.
- **Nicht** „nicht empfehlenswert": Der vollständige Funktionsumfang lief
  nativ mit Garnet in ~430 MB RAM (ohne Web-Server) und ~2,5 s API-Start.
- Wenn „kein Docker" zwingend ist: **Garnet** als lizenzfreier Redis-Ersatz
  weiter härten (Persistenz/Service/Upgrade), Caddy/TLS für LAN, Tailscale und
  Public ausbauen. Ohne diesen Zwang bleibt Docker/WSL die robustere Variante.

## 8. Aufwand M4b (Schätzung)

| Arbeitspaket                                                            | Aufwand                                   |
| ----------------------------------------------------------------------- | ----------------------------------------- |
| Garnet-Entscheidung + Service/Installer + Persistenz/Backup + Lua-Flags | 2–3 PT                                    |
| PostgreSQL nativ: initdb/Service/ACL/Backup/Restore/Updates             | 2–3 PT                                    |
| SeaweedFS/LiveKit: Service-Wrapper, Ports, Firewall, Logs               | 2–3 PT                                    |
| Reverse Proxy/TLS für LAN/Tailscale/Public (Caddy verifiziert)          | 1–2 PT                                    |
| TLS/Zertifikate, Secrets, Config-Härtung                                | 1–2 PT                                    |
| Manager-Integration (Start/Stop/Status/Health für 6 Prozesse)           | 2–3 PT                                    |
| QA: Neuinstallation, Reboot, Update, Firewall, Cleanup, Doku            | 2–3 PT                                    |
| **Summe**                                                               | **≈ 12–18 Personentage (2,5–3,5 Wochen)** |

Vor M5b zu klären: Garnet-Persistenz/Service/Upgrade und Langzeitkompatibilität,
Windows-Dienste/Autostart oder Service-Wrapper, und ob PostgreSQL-Backups nativ
(pg_dump) statt Volume-Tar abgebildet werden. Caddy ist verifiziert (SHA-512,
Abschnitt A) und im Native-Modus im Einsatz.

## 9. M5a — Native-Modus im Manager (umgesetzt)

Der Manager hat einen fünften Modus **`native`** (nur Windows x64, lokal,
`127.0.0.1`, HTTP). Docker-Modi (`local`/`lan`/`public`/`tailscale`) bleiben
unverändert.

### Commands

```ts
nativePrepare() -> { ok, components: [{name, version, installed}] }
nativeStart() / nativeStop() / nativeRestart() -> void
nativeStatus() -> { running, services: [{name, state, health, pid}] }
nativeLogs(service, lines) -> string[]
nativeProbe() -> { supported, binariesInstalled, running, ports }
// Events: native:progress, native:changed
```

CLI:

```powershell
nexus-setup --dir <d> configure --mode native
nexus-setup --dir <d> native-prepare
nexus-setup --dir <d> native-start
nexus-setup --dir <d> native-status
nexus-setup --dir <d> native-stop
```

### Manifest und Binaries

`infra/manager/native-manifest.json` (im Bundle) pinnt URL, Version, Archivtyp,
SHA256/SHA512, Zielordner und Executable-Pfade. Caddy nutzt **SHA-512**
(`98753d5d…`), alle anderen SHA-256. Downloads landen in
`<dataDir>/native/downloads`, werden **vor** dem Entpacken geprüft und nach
`<dataDir>/native/bin/<name>/<version>/` entpackt (Zip-Traversal und Symlinks
verboten, `.installed`-Marker mit Hash, idempotent). PostgreSQL wird ohne
pgAdmin/StackBuilder installiert.

### Layout

```
<dataDir>/
  api-runtime/{dist,drizzle,node_modules,package.json}   # ~52 MB
  apps/web/…                                             # SPA
  native/
    bin/<name>/<version>/    Downloads/Extrakte
    data/{pg,garnet,seaweed}
    logs/                    <service>.log, postgres.log, migrate.log
    config/                  native.env, Caddyfile, livekit.yaml, s3.json
    downloads/               geprüfte Archive
    state.json               PIDs/Startzeit
```

`native.env` wird beim ersten `configure`/`prepare` mit
`secrets::ensure_secrets` erzeugt (Postgres-Passwort, JWT, S3, LiveKit,
Secrets-Key) und ACL-geschützt. Die API erhält ihre Env beim Start (keine
Klartext-Kopie außerhalb des ACL-geschützten `native.env`).

### API-Runtime (Bundle)

`scripts/manager-bundle.mjs` baut `server/api-runtime` mit
`pnpm --filter @nexus/api deploy --prod --config.node-linker=hoisted` und
behält nur `dist/`, `drizzle/`, `package.json`, `node_modules/`. `.env`,
Quellen, Tests, Configs und Maps werden entfernt. **Größe: 52,1 MB**
(Installer wächst entsprechend). `nativeStart` startet
`node dist/index.js` mit cwd `<dataDir>/api-runtime`; Migrationen laufen über
`dist/migrate.js`. Der gehoisted Linker ist nötig, weil der Bundle-Copy keine
Symlinks kopiert (erster Lauf: `ERR_MODULE_NOT_FOUND drizzle-orm`).

### Start/Stop und Messwerte (real)

Start: PostgreSQL → Garnet → SeaweedFS → LiveKit → API → Caddy; Migrationen
vor der API. **Start-Gate:** `nativeStart` startet ohne aktive Native-Firewall
nur mit `allowWithoutFirewall: true`; sonst Fehler
„Firewall-Regeln zuerst anwenden (UAC) oder bewusst ohne Firewall starten.“
(CLI: `native-start --allow-without-firewall`; UI: Checkbox
„Ohne Firewall starten (nicht empfohlen)“). Stop umgekehrt (Caddy → API →
LiveKit → SeaweedFS → Garnet → PostgreSQL via `pg_ctl stop`), PIDs/Prozessbaum
aus `state.json`.

**Harte Timeouts:** `pg_ctl` 10 s (Stop 6 s), `taskkill` 5 s, Health 2 s,
Gesamt-Stop-Budget 10 s. `taskkill` wird in Stop-Reihenfolge **gestartet**,
aber parallel eingesammelt (sequenzielles Warten kostete auf Windows ~1,7 s je
Prozess). Fehlt `state.json`, räumt ein Port-Fallback
(55432/56479/19000/17880/17881/18082/18080) die Listener per `taskkill /T /F`.
`probe`/`status` nutzen einen einzigen `netstat`-Scan statt vieler
`connect_timeout`-Versuche und prüfen HTTP/`pg_isready` nur bei offenem Port.

| Messung                                                       | Wert                                                                                          |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `native-prepare` erster Lauf (Downloads + Entpacken + initdb) | **80,7 s**                                                                                    |
| `native-prepare` idempotent (alles installiert)               | **10,9 s** (Bundle-Copy 52 MB)                                                                |
| `native-start` bis `/readyz` 200                              | **25–27 s** (finaler Fix-Lauf 31–35 s)                                                        |
| `native-stop`                                                 | **2,8 s**, keine Ports/Prozesse, State leer                                                   |
| `native-probe` sofort nach Stop (inkl. Prozessstart der CLI)  | **166 ms**                                                                                    |
| `native-status` sofort nach Stop (inkl. Prozessstart der CLI) | **169 ms**                                                                                    |
| In-Prozess-Harness (Stop → Probe/Status)                      | Stop 1,7 s, Probe 136 ms, Status 132 ms                                                       |
| RAM idle (nach Neustart + 30 s)                               | PG 89,7 · Garnet 64,6 · SeaweedFS 161 · LiveKit 37,5 · API 83,7 · Caddy 34,2 → **≈ 470,7 MB** |
| RAM unter Last (Playwright)                                   | ~0,9–1,0 GB (SeaweedFS-Go-Heap/API)                                                           |
| `native/bin`                                                  | 623 MB                                                                                        |
| Downloads                                                     | 514 MB                                                                                        |
| PostgreSQL-Daten                                              | 48,6 MB                                                                                       |
| API-Runtime                                                   | 52,3 MB                                                                                       |
| `native-start` bei laufendem Stack                            | klarer Fehler („erst native-stop“)                                                            |

### Funktionale Nachweise

- `/healthz` und `/readyz` über Caddy 18080: **200**.
- `native-status`: alle sechs Dienste `running/healthy` mit PID.
- Playwright (zwei Browser, Login, DM, Datei-Upload, Call mit zwei Tabs):
  **1 passed (8,1 s)** auf dem finalen Debug-Build.
- `native-stop`: Ports 55432/56479/19000/17880/17881/18080/18082 frei,
  keine Spike-Prozesse; Status `running:false`.

### Local-only und Härtung (M5a-Audit)

- **LiveKit UDP:** `bind_addresses: [127.0.0.1]`, `rtc.node_ip: 127.0.0.1`,
  `rtc.ips.includes: [127.0.0.1/32]`, `use_external_ip: false`. Während echter
  Calls (zwei Tabs, finaler Build) waren die einzigen Endpunkte im Bereich
  51000–51100 `127.0.0.1:51047` und `127.0.0.1:51081` (livekit-server);
  **kein** `0.0.0.0`/`::`. Call-Test: **1 passed (17,7 s)**.
- **LiveKit TCP:** 17881/TCP lauscht in 1.13.11 auf `::` und lässt sich nicht
  abschalten (`tcp_port: 0`/weglassen → Fallback auf 17881). Deshalb
  Firewall-Regeln `Nexus Native RTC TCP` (17881/TCP) und
  `Nexus Native RTC UDP` (51000–51100/UDP), jeweils `remoteip=127.0.0.1`;
  `firewallStatus`/`firewallApply` verwenden sie im Native-Modus. Anwenden ist
  elevated (UAC) und best effort. `nativeProbe`/`nativeStatus` liefern
  `firewallActive` (beide Regeln via `netsh` geprüft); `nativeStart` liefert
  ohne Regeln `warnings` und startet trotzdem. UI: roter Hinweis + Apply-Button
  (`native-firewall-apply`) im NativePanel, Apply-Hinweis im Wizard vor dem
  Start.
- **ACLs:** `ensure_layout` und `prepare` härten `native/data/**` und
  `native/logs/**` pro Objekt (Verzeichnisse `(OI)(CI)F`, Dateien `F`, kein
  `/T`) — `icacls` zeigt nur den aktuellen Benutzer, auch für `data/pg` und
  `PG_VERSION`.
- **Ports:** `native-prepare` prüft 55432, 56479, 19000, 17880, 17881, 18082,
  18080 und bricht mit Liste der belegten Ports ab.
- **CSP + Bind:** native Caddyfile sendet `default-src 'self'; script-src
'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:;
media-src 'self' blob:; connect-src 'self' ws: wss: http://127.0.0.1:19000;
frame-ancestors 'none'`
  (HTTP, `ws:` für den lokalen WebSocket, `http://127.0.0.1:19000` für
  presigned S3-Uploads/Downloads). Zusätzlich `bind 127.0.0.1`:
  ohne diese Direktive bindet Caddy 2.11.9 auf Windows trotz
  `http://127.0.0.1:18080` an `0.0.0.0`/`::` (real geprüft: mit `bind` nur
  `127.0.0.1:18080`, LAN-Zugriff `000`).
- **Manifest:** `component.version` und `component.remove` werden gegen `..`,
  absolute Pfade und Separatoren validiert.
- **WebAuthn/Passkeys:** Native nutzt `http://127.0.0.1:18080`. Passkeys
  brauchen einen RP-ID-fähigen Hostnamen (kein IP-Origin) — im Native-Modus
  gibt es **keine Passkeys**; Anmeldung per Passwort.
- **S3/CSP:** Die Native-CSP erlaubt `http://127.0.0.1:19000` in
  `connect-src` (presigned Uploads/Downloads); realer Playwright-Upload
  (64 KB) **1 passed (5,3 s)**. Docker-Caddy bleibt unverändert.
- **S3 in HTTPS-Modi (LAN/TS/Public):** Presigned URLs dürfen nicht auf
  `S3_ENDPOINT` (`http://127.0.0.1:19000`) zeigen — ein Handy erreicht damit
  sich selbst, und über HTTPS blockt der Browser die HTTP-URL als Mixed
  Content. Die API signiert deshalb gegen `S3_PUBLIC_ENDPOINT` (öffentliche
  Origin des Modus), während `HeadObject` intern über `S3_ENDPOINT` läuft.
  Voraussetzung ist ein same-origin Proxy `/nexus-files/*` → S3 (Host-Header
  unverändert, sonst schlägt die SigV4-Prüfung fehl).
- **S3/CSP (Loopback-Dev):** ohne `S3_PUBLIC_ENDPOINT` bleibt die bisherige
  Loopback-CSP gültig; sie deckt nur den lokalen Fall ab.
- **Probe:** `probe` erkennt Native an `manager.json` (`mode: native`) oder
  `native/config/native.env`: `server.configured=true`, `server.mode=native`,
  `server.installed` aus `native/bin`, `server.running` aus State/Health.
  `nativeProbe.components` liefert Name/Version/installiert aus Manifest +
  `.installed`-Marker.
- **Probe/Status ohne GUI-Hänger:** Alle externen Aufrufe im Probe-Pfad
  (`cmd ver`, `net session`, `docker …`, `wsl …`, `tailscale …`) laufen über
  `winproc` (`CREATE_NO_WINDOW`, 2 s pro Aufruf, Gesamtbudget 4 s); bei
  Timeout liefern sie „nicht verfügbar“. `compose::statuses` (`docker compose
ps`) ist read-only ohne Compose-Lock und auf 2 s begrenzt. Auch
  `write_private_text` (State/Secrets → `whoami`, `icacls`) sowie
  `initdb`/`psql`/`createdb`/Migrationen/`tasklist`/`weed shell` sind auf
  `winproc` umgestellt — sonst blockierte der GUI-Stop nach dem State-Write.
  Tests: `probe` <5 s und `probe.rs` enthält kein rohes `Command`.
- **Admin-API:** `api_env` setzt `NEXUS_MANAGER_TOKEN` (aus `native.env`) nur
  im nativen API-Prozess, nie `MANAGER_TOKEN`; Token erscheint nicht in Logs.
  `GET /api/v1/admin/settings` real **200** (direkt 18082 und über Caddy).
- **S3-Bucket:** wird per S3-API mit SigV4-PUT angelegt (Retry bis 20 s für
  die SeaweedFS-Master-Wahl), **nicht** mehr über `weed shell` — das blockierte
  im GUI ohne Konsole. UI: Start-Timeout 180 s, Stop-Timeout 30 s.
- **Stop-Latenz (Release-GUI):** `nativeStop` beendet Prozesse primär per
  `taskkill /T /F` (auch PostgreSQL; `pg_ctl stop -m immediate` höchstens 3 s
  davor) und hält das Gesamtbudget bei **5 s**. `stop_native_listeners` läuft
  nur noch als Fallback, wenn kein Prozess aus `state.json` beendet werden
  konnte (`netstat` kostet bis zu 2 s). Der Command kehrt direkt nach dem Stop
  zurück; `native:changed` wird asynchron mit einem leichten Payload
  (`running:false`, ohne HTTP/psql-Checks) emittiert, die UI lädt den vollen
  Status selbst per `nativeStatus`. Unit-Tests: Stop <5 s, Status-Spy (Stop
  löst keinen vollen Status aus), leichter Event-Payload, `probe`/`status` <1 s.
- **Release-Smoke (gepackte EXE, CDP, nativer Stack):** Dashboard nach
  **1,19 s** (Splash weg; Prozessstart 1,52 s), `probe` **1,18 s**, UI-Stop
  **0,52 s** inkl. Status-Refresh (Command/CLI-Stop **0,37 s**), Start-Button
  nach Firewall-Gate sofort nutzbar, UI-Start **65,6 s** bis `/readyz` 200 und
  6/6 healthy, Firewall-Banner/Gate und Warnung nach Opt-in sichtbar,
  Konsole **0 Fehler**. `api-runtime` 52,3 MB (12.584 Dateien) im Bundle,
  ohne `.env`; Installer 0.4.0 **9,8 MB**.

### Grenzen (M5b)

- Nur `local`/HTTP; LAN/Tailscale/Public und TLS fehlen. Native-Firewall ist
  loopback-only implementiert (`firewallApply`, elevated/best effort);
  Windows-Dienste/Autostart/Recovery fehlen.
- Keine Windows-Dienste/Autostart; Prozesse leben im Manager-Kontext, Stop per
  PID-Tracking (kein Job-Object). Manager-Crash kann Prozesse hinterlassen —
  `native-stop`/nächster Start räumt auf.
- Native-Updates für das Server-Bundle (Apps/API/Web/Binaries) seit M5b-3;
  die Manager-App selbst bleibt beim Installer. Docker-Update unverändert.
- Garnet-Persistenz/Checkpoint-Wiederanlauf, Upgrade-Strategie und
  Langzeitstabilität sind nicht produktionsgeprüft.
- LiveKit-TURN/Relay ist im Native-Modus standardmäßig deaktiviert (außer im
  Manager-Modus `tailscale`; optionales Opt-in im Tailnet: siehe
  `docs/TURN-TAILNET.md`); Mehrbenutzer-Last offen.
  Ab M5b-2 sind LAN/Tailscale/Public mit scoped Firewall-Regeln möglich
  (siehe unten); local bleibt Loopback mit 17881/TCP-Block.
- Der Vite-Proxy wird im Native-Modus **nicht** benötigt; Caddy ist im Einsatz.

---

## M5b-2: Native LAN/Tailscale/Public

`manager.json`:

```json
"native": {
  "network": "lan",
  "lanHost": "192.168.1.10",
  "ports": { "http": 8080, "https": 8443 }
}
```

| Netz      | Caddy                       | Bind         | TLS                      | LiveKit                 | Firewall-Scope                 |
| --------- | --------------------------- | ------------ | ------------------------ | ----------------------- | ------------------------------ |
| local     | `http://127.0.0.1:18080`    | 127.0.0.1    | –                        | node_ip 127.0.0.1       | 17881/TCP block, UDP 127.0.0.1 |
| lan       | `https://<lanHost>[:https]` | 0.0.0.0      | `tls internal`           | node_ip = LAN-IPv4      | exaktes LAN-CIDR               |
| tailscale | `https://<host>[:https]`    | Tailnet-IPv4 | Cert oder `tls internal` | node_ip = Tailnet-IP    | 100.64.0.0/10                  |
| public    | `https://<domain>[:https]`  | 0.0.0.0      | ACME                     | `use_external_ip: true` | Any (public)                   |

- API bleibt immer `127.0.0.1:18082`; LiveKit HTTP/WS `127.0.0.1:17880`
  hinter Caddy (`/rtc*`, `/twirp/*`). `PUBLIC_API_URL`, WebAuthn-Origins und
  `__Host-`-Cookie folgen der Basis-URL; `TRUST_PROXY=true` für HTTPS.
- Caddy-Storage liegt unter `<dataDir>/native/data/caddy`; die interne CA
  kann mit `nexus-setup ... export-ca` nach `<dataDir>/caddy-root.crt`
  kopiert werden. LAN/Tailscale nutzen `auto_https disable_redirects`, Public
  ACME inklusive HTTP-Redirect.
- Firewall wird pro Netz neu gesetzt: alle Native-Regeln löschen, dann HTTP/
  HTTPS/17881/TCP/UDP mit dem passenden Remote-Scope. `firewallActive` prüft
  alle Eigenschaften (Name, Enabled, Richtung, Aktion, Protokoll, Port,
  Remote-IP). Der Start-Gate gilt für jedes Netz.
- Health/Ready folgen der Site-Adresse: local `http://127.0.0.1:18080`, LAN
  `https://<lanHost>:<httpsPort>`, Tailscale `https://<host>[:port]`, Public
  `https://<domain>[:port]`; interne Certs über `insecure`. `nativeStatus`
  liefert `webUrl`, Startfehler nennen URL + letzte Caddy-Zeile und stoppen
  den Stack.
- Presigned Datei-URLs: LAN/TS/Public setzen
  `S3_PUBLIC_ENDPOINT=https://<host>[:port]`; Caddy proxyt
  `/nexus-files/*` unverändert nach `127.0.0.1:19000`. Local bleibt direkter
  S3-Zugriff (127.0.0.1:19000). Docker nutzt denselben Pfad
  (`seaweedfs:8333`) und `S3_PUBLIC_ENDPOINT=https://app.<domain>`; CSP deckt
  same-origin über `'self'`.
- **P2-Fix (LAN):** `LocalSubnet` ist interface-relativ und deckt in Windows
  auch WSL2/Hyper-V-Netze (172.27.x) ab; Windows-Dialogregeln für
  `caddy.exe`/`livekit-server.exe` (`RemoteAddress=Any`, `LocalPort=Any`)
  hebeln Port-Regeln aus. Jetzt wird aus `lanHost`/aufgelöster IPv4 und der
  Interface-Netzmaske ein **exaktes CIDR** (`192.168.1.0/24`) gesetzt; `apply`
  entfernt breite inbound-Allow-Programmregeln der beiden Binaries unter
  `<dataDir>/native/bin` und meldet `removedProgramRules`.
  `firewallActive=false` + Warnung, solange eine breite Programmregel aktiv
  ist. `removeFirewall` löscht nur Nexus-Regeln; Programmregeln bleiben
  entfernt (Windows kann sie beim nächsten Programmstart neu anlegen → Apply
  erneut).
- **Grenze:** WSL2/Hyper-V-Traffic wird auf diesem Host trotz
  `remoteip=192.168.1.0/24` (und auch mit einer `Action=Block`-Regel für
  `17881/TCP`) von `netsh advfirewall` nicht gefiltert — die WSL-Verbindung zu
  `192.168.1.10:8443/17881` bleibt offen (Hyper-V-Firewall). Der
  WSL-blockiert/erlaubt-Beleg ist damit nicht reproduzierbar; der Endbeleg
  braucht einen echten zweiten LAN-Client.
- Verifikation (M5b-2): LAN `192.168.1.10:8443` → `/healthz`/`/readyz` 200,
  `/rtc` mit WebSocket-Upgrade 401, Caddy `0.0.0.0:8443`, LiveKit
  `0.0.0.0:17881`, Firewall `192.168.1.0/24`; Tailscale-Render mit
  `100.64.0.5` und Start-Override an LAN-IP; Public-Caddyfile mit
  `chat.example.com` via `caddy validate` gültig.

---

## M5b-3: Native Updates

`checkUpdate`/`applyUpdate`/`rollbackUpdate` bleiben im UI-Vertrag; das Backend
dispatcht nach `mode`:

- **Native apply:** signierten Feed prüfen (Ed25519 über
  `version\nurl\nsha256`, Release-Key) → SHA256 des ZIP → Native-Backup
  (`native/backups/<id>`) → Stop → Server-Bundle nach `server.bak-<ts>` →
  ZIP nach Staging entpacken (Traversal-/Größen-Schutz; `version.json` muss
  Feed-Version entsprechen und neuer sein) → Bundle kopieren (inkl.
  `api-runtime`) → `native-prepare` mit neuem `native-manifest.json`
  (idempotent, vorhandene Binärversionen werden übersprungen) → Start +
  `/readyz`. Jeder Fehler nach dem Stop rollt `server.bak` zurück, führt
  prepare/start aus und meldet „vorheriger Stand wiederhergestellt: ja/nein“.
- **Native rollback:** Stop → letztes `server.bak-*` zurück → prepare/start →
  Health.
- **Docker:** unverändert (Compose-Images, Volume-Backup).
- Das **Manager-Binary selbst** wird nicht per Feed aktualisiert (Installer).
- Real geprüft: lokaler signierter Feed 0.4.0→0.4.1 (`/readyz` 200, 6/6
  healthy, Native-Backup vorhanden) → Rollback 0.4.0 healthy; simulierter
  Health-Fehler (API-Start kaputt) → automatischer Rollback ja, 0.4.0 healthy;
  Docker-`update-check` mit demselben Feed weiter signiert/verifiziert.

---

**Hinweis:** Die Spikes haben keine Secrets, Zertifikate oder Schlüssel
hinterlassen; Test-Prozesse und `%TEMP%\nexus-native-spike2` sowie
`%TEMP%\nexus-native-e2e` wurden beendet/gelöscht. Der Docker-Dev-Stack wurde
nicht verändert.
