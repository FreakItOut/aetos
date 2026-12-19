# Abnahmeprotokoll — Nexus (E2EE-Chat, Dateien, Sprachchat/Screen, Desktop)

**Stand:** 27.11.2026 · **Version:** 0.1.0
**Ergebnis:** funktional abgenommen für den dokumentierten Umfang; vollständige
Verifikation grün (`corepack pnpm verify:all` → Exit 0). Alle P0/P1/P2 sind
geschlossen; offen sind ausschließlich P3-Härtungen und Produkt-/Betriebsthemen
(Abschnitt 6).

---

## 1. Abnahmekriterien und Ergebnis

| Kriterium                                       | Nachweis                                                                      | Ergebnis |
| ----------------------------------------------- | ----------------------------------------------------------------------------- | -------- |
| Server sieht keine Klartexte/Keys               | E2EE-Payloads (X3DH/Double Ratchet/Sender Keys), SFrame-Medien                | erfüllt  |
| Text, Dateien, Gruppen, Reaktionen, Suche lokal | Unit + Integration + E2E `chat`, `files`, `reload`                            | erfüllt  |
| Sprachchat + Screen-Sharing, Medien-E2EE        | E2E `call`, `call-late-join`, `call-owner-leave`                              | erfüllt  |
| Key-Rotation bei Owner-Leave und Revoke         | E2E Owner-Leave, Integration Device-/Session-Revoke                           | erfüllt  |
| Mehrere Geräte pro Konto (stabile Install-ID)   | Integration `device-install`, E2E `keybackup` (2 Geräte)                      | erfüllt  |
| Verlauf auf ein neues Gerät übertragen          | E2E `keybackup` (Datei → neues Gerät → Verlauf lesbar)                        | erfüllt  |
| Installierbarer Desktop-Client                  | Tauri 2 Release-Build (portable EXE, NSIS, MSI)                               | erfüllt  |
| Produktions-Deployment vorbereitet              | Prod-Compose, Caddy/TLS, TURN, `deploy:check`, Runbook                        | erfüllt  |
| Selbst-Hosting per Händler (M2)                 | Benutzer-Admin, Backups/Restore, Updates/Rollback, Firewall, Registrierung    | erfüllt  |
| Tailscale-Modus + signierte Updates (M3)        | Tailnet-Binding, `tailscale cert`/CA-Fallback, Ed25519-Update-Signatur        | erfüllt  |
| Code-Signing-Pipeline (M4)                      | `signtool`-Skripte, CI secret-gated, Selbsttest mit Testzertifikat            | erfüllt  |
| Native-Lite-Machbarkeit (M4)                    | Spike: nativ Chat/Datei/Call, Garnet statt Memurai, Messwerte/Blocker         | erfüllt  |
| Native-Modus ohne Docker (M5a)                  | Gepinnte Binaries, Supervisor, Start/Stop/Status/Logs, lokal, Call/Chat/Datei | erfüllt  |
| LAN-RTC von einem zweiten Host (WSL2)           | Call 2 Teilnehmer, SFrame, FP-Agreement, Screen-Share, UDP                    | erfüllt  |
| CI/Release-Prozess                              | GitHub-Actions (Quality/Integration/E2E/Desktop) + `RELEASE.md`               | erfüllt  |
| Automatisierte Verifikation in einem Kommando   | `corepack pnpm verify:all`                                                    | erfüllt  |

---

## 2. Verifikation (letzter Gesamtlauf)

```
corepack pnpm verify:all   →  Exit 0 („Alle Schritte grün")
```

Reihenfolge: Lint → Typecheck → Unit → Integration → Build → E2E.

| Ebene       | Anzahl | Aufschlüsselung                                                                                                                      |
| ----------- | -----: | ------------------------------------------------------------------------------------------------------------------------------------ |
| Unit-Tests  |    679 | protocol 27 · crypto 84 · sdk 66 · media 52 · api 114 · **manager 85** · web 251                                                     |
| Integration |     57 | echte Postgres/Redis: Auth/Sessions/Geräte/Install-ID, Admin-API, Konversationen, Nachrichten, Uploads, RTC, Revoke, CORS, S3-Public |
| Browser-E2E |      7 | `chat`, `call`, `files`, `reload`, `call-late-join`, `call-owner-leave`, `keybackup`                                                 |
| Lint        |      0 | 0 Errors (1 Warnung in einer Web-Testdatei)                                                                                          |
| Typecheck   |      0 | alle 6 Pakete                                                                                                                        |
| Build       |      0 | alle Pakete + Web-Bundle                                                                                                             |

### E2E-Szenarien

| Spec                       | Prüft                                                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chat.spec.ts`             | Registrierung, DM/Gruppe, E2EE-Nachrichten, Zustellung, Suche lokal                                                                                                                         |
| `files.spec.ts`            | Verschlüsselter Upload/Download über presigned URLs (SeaweedFS), Größe/Hash, Zugriffsschutz                                                                                                 |
| `reload.spec.ts`           | Persistenz: Reload entsperrt Verlauf, Nachrichten bleiben lesbar                                                                                                                            |
| `call.spec.ts`             | 2 Nutzer: SFrame aktiv, Key-Fingerprint-Agreement, **0 Decryption-Fehler**, Screen-Video verschlüsselt                                                                                      |
| `call-late-join.spec.ts`   | 3 Nutzer mit spätem Join: Key-Adoption, FP-Agreement, SFrame, Screen-Video                                                                                                                  |
| `call-owner-leave.spec.ts` | Key-Owner verlässt → FP rotiert (beide Verbliebenen identisch), SFrame bleibt, **0 Decryption-Fehler**, späterer Join + Screen                                                              |
| `keybackup.spec.ts`        | Gerät A erstellt Backup → Gerät B (neue Identität) importiert → DM- und Gruppen-Verlauf lesbar, **Gerät B sendet neu (Prekey-Session), Bob liest es**; falsche Backup-Passphrase abgewiesen |

---

## 3. Sicherheitsmodell (Kurzfassung)

- **Nachrichten/Dateien:** X3DH + Double Ratchet (1:1) bzw. Sender Keys
  (Gruppen); Dateien chunked AES-GCM, Schlüssel nur im E2EE-Payload.
- **Medien:** SFrame im Web-Worker. Der 32-Byte-Call-Key wird als
  E2EE-`control`-Nachricht (`call_key`) über den Chat-Ratchet verteilt
  (Owner = niedrigste User-ID, Rang-Wait, Owner-Broadcast für Late-Joins).
  Der SFU sieht ausschließlich Chiffrat.
- **Rotation:** Key-Auswahl nach höchster `rotation` (Tie: niedrigster Owner).
  Rekey bei **Owner-Leave** und **Epoch-Wechsel** (Device-/Session-Revoke,
  Mitglied entfernt); normale Disconnects lösen **keinen** Rekey aus.
- **Übergangsfenster:** Keyring (`keyringSize: 16`, Slot = `rotation mod 16`);
  der Frame-Trailer trägt den Key-Index, In-Flight-Frames der vorherigen
  Generation bleiben lesbar — ohne Dual-Worker und ohne Klartext-Fallback.
- **Geräteidentität:** Ein Gerät ist an eine **Install-ID** gebunden
  (`x-nexus-device-install` → `devices.install_id`). Gleiche Installation
  (Re-Login) erhält dasselbe Gerät, ein anderes Browser-Profil/App eine eigene
  `deviceId` mit eigener E2EE-Identität; Name+Plattform sind nur Legacy-Fallback.
  Ein E2EE-Reset rotiert die Install-ID und beendet die Sitzung.
- **Revoke:** Device-/Session-Widerruf entfernt das Gerät aus laufenden Calls
  (`removeParticipant`) und erhöht `keyEpoch` der aktiven Konversationen
  (rotiert Chat-/Call-Keys).
- **Key-Backup:** Ein lokal erzeugter Container (`nexus-keybackup` v1) schützt
  `plaintext/` und `senderkey/` mit Argon2id + AES-256-GCM (AAD bindet den
  vollständigen Header); die Datei verlässt das Gerät nur durch den Nutzer.
  Der Import füllt **nur Lücken**; Identität, Prekeys, Meta und
  Ratchet-Sessions sind bewusst nicht enthalten — neue Nachrichten laufen über
  frische, gerätegebundene X3DH-Sessions mit Prekey.
- **Ehrliche Anzeige:** `call-sframe` nur bei aktiver SFrame-Verschlüsselung;
  `call-remote-e2ee` (`all`/`partial`/`unknown`) prüft die empfangenen
  Publications und warnt sichtbar, wenn ein Teilnehmer unverschlüsselt sendet.

**Nicht verborgen:** Metadaten (wer mit wem, Zeitpunkte, Größen) sieht der
Server; der Call-Key ist ein **gemeinsamer** Gruppenkey (kein MLS).

---

## 4. Desktop-Artefakte (Release, gebündelt)

Build: 27.11.2026 17:47, `VITE_API_URL=http://localhost:8080/api/v1` (nur Build-Default;
der Client kann die Server-URL zur Laufzeit wechseln).

| Artefakt       | Pfad                                                                          | Größe    |
| -------------- | ----------------------------------------------------------------------------- | -------- |
| Portable EXE   | `apps/desktop/src-tauri/target/release/nexus-desktop.exe`                     | 5,22 MiB |
| NSIS-Installer | `apps/desktop/src-tauri/target/release/bundle/nsis/Nexus_0.1.0_x64-setup.exe` | 3,25 MiB |
| MSI (WiX)      | `apps/desktop/src-tauri/target/release/bundle/msi/Nexus_0.1.0_x64_en-US.msi`  | 3,74 MiB |

Die portable EXE lädt die eingebettete Web-App von `http://tauri.localhost/`
(kein Dev-Server nötig), inklusive E2EE-Worker.

### 4.1 Produktion & CI (vorbereitet, validiert)

| Artefakt                                        | Zweck                                                                                                 |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `infra/docker-compose.prod.yml`                 | Caddy (ACME), API, Migrate-Job, Postgres, Redis, SeaweedFS, LiveKit/TURN; DB/Redis/S3 ohne Host-Ports |
| `apps/api/Dockerfile`                           | Multi-Stage, non-root, `HEALTHCHECK /healthz`, `dist/index.js` + `dist/migrate.js`                    |
| `infra/caddy/Caddyfile.prod`                    | TLS/HSTS/CSP, SPA, `/api` + `/ws`, `rtc.` → LiveKit, `*.map` blockiert                                |
| `services/livekit/livekit.prod.yaml`            | `use_external_ip`, TCP 7881, UDP 50000–50100, TURN 3478 + Relay 50101–50200                           |
| `.env.production.example` + `pnpm deploy:check` | Env-Vorlage und Prüfung (Domains, Secrets, keine Dev-Defaults)                                        |
| `.github/workflows/{ci,e2e,desktop}.yml`        | Quality/Integration, nächtliches E2E, Windows-Release mit SHA256 + optionalem Signing                 |
| `docs/DEPLOYMENT.md`, `docs/RELEASE.md`         | Runbook und Release-/Signing-Prozess                                                                  |

**Verifiziert:** `docker compose … config` (Dev + Prod, mit Vorlage), API-Image
gebaut (539 MB), `migrate` gegen Postgres, `/healthz` + `/readyz` 200,
`caddy validate` + `adapt` (CSP-Domains korrekt substituiert), LiveKit-Start mit
TURN-Relay-Log, `deploy:check` **9/9** Tests (URL-Pfade, Redis-Pflicht,
`__Host-`-Regeln) plus Positiv-/Negativläufe, Workflows per actionlint und
Shell-/PowerShell-Parser. Prod-Härtung: Redis-Auth, `no-new-privileges`,
`cap_drop` (API/LiveKit/Caddy), enge CSP, `*.map` blockiert.

### 4.2 Nexus Server Control Center 0.4.0 (Release, 28.11. 14:24)

| Artefakt         | Pfad                                                                                                | Größe     |
| ---------------- | --------------------------------------------------------------------------------------------------- | --------- |
| Portable EXE     | `apps/manager/src-tauri/target/release/nexus-manager.exe`                                           | 5,90 MiB  |
| NSIS-Installer   | `apps/manager/src-tauri/target/release/bundle/nsis/Nexus Server Control Center_0.4.0_x64-setup.exe` | 10,02 MiB |
| Updater-Signatur | `…_0.4.0_x64-setup.exe.sig`                                                                         | 464 B     |

**Signatur:** Die Artefakte sind mit einem **selbstsignierten Testzertifikat** signiert (`CN=Nexus Test`, RFC-3161-Timestamp; Status `UnknownError` = nicht vertrauenswürdige Kette, erwartet). Für die öffentliche Auslieferung ist ein OV/EV-Zertifikat nötig; die CI signiert bei vorhandenen Secrets, sonst unsigniert. Signier-/Prüfskripte: `scripts/sign-windows.mjs`, `scripts/verify-windows-signature.ps1`.

**Verifiziert (M1–M5a):** Bundle mit Web-UI + Doku; Local/LAN/Tailscale-Setup;
Tailscale bindet **nur** an `100.64.0.0/10` (0.0.0.0/Loopback/LAN/public abgelehnt),
Override nur Test/Dev; `/rtc` 401 ohne Token (WS), 101 mit gültigem JWT; TLS via
`tailscale cert` oder eigene CA; Admin (Token, Nutzer, Reset mit Session-Revoke,
Registrierung); Backups (ACL Besitzer, Marker-Restore, korrupter Dump → Rollback);
**signierte Updates** (Ed25519, Release-Key eingebettet, manipuliert → blockiert,
Apply/Rollback mit Health); Firewall-Status; Single-Instance; **Native-Modus**
(6 Dienste, Chat/Datei/Call, Stop **0,5 s**, Probe **1,2 s**, Start→healthy,
Firewall-Gate + **Block-Regel 17881/TCP** (local) bzw. LAN/Tailscale/Public-Scopes, data/logs benutzerprivat,
**Autostart** (Task Scheduler) und **native Backups** mit Marker-Restore/Rollback); UI ohne
Konsolen-/CSP-Fehler; „Über" 0.4.0.

### 4.3 Signing & Native-Lite (M4/M5a)

- **Signing-Pipeline:** `scripts/sign-windows.mjs` + `verify-windows-signature.ps1`; lokaler Selbsttest mit `CN=Nexus Test` (Timestamp, Status `UnknownError` = erwartet); CI signiert bei vorhandenen Secrets, sonst unsigniert. Für SmartScreen ist ein **OV/EV-Zertifikat** nötig.
- **Native-Modus (M5b):** integriert für **Lokal, LAN, Tailscale, Öffentlich** — 6 gepinnte Dienste (Node, PostgreSQL, SeaweedFS, LiveKit, **Garnet MIT**, **Caddy SHA-512**), Chat/Datei/Call grün; UI-Stop **0,5 s**, Dashboard **1,2 s**, Firewall-Gate + netzabhängige Regeln, **Autostart**, **native Backups** (Marker-Restore/Rollback) und **native Updates** (0.4.0→0.4.1→Rollback, Health-Fehler → Auto-Rollback), **App-Updater** (signiert, installiert 0.4.1, manipulierter Feed blockiert). Offen: LAN-RTC-Beleg von einem zweiten Gerät, Public-TURN, HTTPS-Update-Feed-Hosting. Details: `docs/NATIVE-LITE.md`.
- **Native-Lite-Spike:** Node/Postgres/SeaweedFS/LiveKit nativ; **Garnet 2.2.14 (MIT)** ersetzt Redis (GETDEL/EVALSHA/WS/Call verifiziert), ~430–470 MB idle, Call/Datei/Chat grün. **Caddy 2.11.9 ist SHA-512-verifiziert** (der frühere „Hash-Konflikt" war SHA-256 vs. SHA-512). Der Spike ist in M5a als lokaler Modus integriert; offen bleiben Dienste/Autostart, LAN/Tailscale/Public und native Backups/Updates.

- **App-Updater (M6):** Tauri-Updater mit eigenem Keypair (Public Key eingebettet, Private Key außerhalb des Repos); lokaler E2E: NSIS 0.4.0 → 0.4.1 installiert, manipulierte Feed-Signatur blockiert; CI signiert und erzeugt `.sig`/`latest.json`/`latest-client.json`; die Feeds werden über GitHub-Releases bereitgestellt.

### 4.4 LAN-RTC-Beleg von zweiten Hosts (WSL2 + Handy)

| Prüfung      | Ergebnis                                                                                                       |
| ------------ | -------------------------------------------------------------------------------------------------------------- |
| Zweiter Host | Ubuntu 24.04 WSL2, `172.27.203.48/20` (Docker-Container ist **kein** gültiger Host: Host-Loopback-NAT)         |
| Stack        | Native LAN `https://192.168.1.10:8443`, `/healthz`/`/readyz` 200, `/rtc` 401                                  |
| Call         | **2 Teilnehmer** in beiden Kontexten, `call-sframe` aktiv, `call-remote-e2ee=all`, FP **`aecb38a6`** identisch |
| Screen-Share | `call-screen-encrypted=true`, `remote-screen` sichtbar                                                         |
| Medien       | LiveKit: `connectionType: "udp"`, Client `172.27.203.48:59725`                                                 |
| Fehler       | 0 Page-Errors (je 1 erwarteter 401-RTC-Probe)                                                                  |

Screenshots: `%TEMP%\opencode\lan-rtc\out\{alice-call,bob-call,alice-screen-share}.png`, `result.json` mit `ok:true`.

**Dabei gefundene Firewall-Lücken (Fix umgesetzt):**

- `LocalSubnet` ist **interface-relativ** — WSL-/Hyper-V-Netze gelten als lokal. Fix: Regeln scopen jetzt auf das **echte LAN-CIDR** (`192.168.1.0/24`).
- Windows-**Programm-Allow-Regeln** für `caddy.exe`/`livekit-server.exe` (`Any/Any`) hebeln Port-/Subnetz-Regeln aus. Fix: werden beim Apply entfernt und in `firewallActive` geprüft.
- **Wichtige Grenze:** WSL2-Traffic wird von `netsh advfirewall` auf diesem Host **gar nicht gefiltert** (Hyper-V-Firewall), auch eine explizite Block-Regel griff nicht. Der **Call-Beleg** ist gültig, der **Firewall-Scope-Beleg** (blockiert/erlaubt) braucht ein **physisches LAN-Gerät**.

**Physisches Handy im LAN (nachgeholt):** Login-Seite geladen, Anmeldung/Call und **Datei-Download** erfolgreich. Der Datei-Download schlug zunächst mit „failed to fetch" fehl, weil presigned URLs auf `http://127.0.0.1:19000` zeigten (Mixed Content/Loopback). Fix: **`S3_PUBLIC_ENDPOINT`** (same-origin) + Caddy-Route `/nexus-files/*` → SeaweedFS; danach Upload/Download über `https://192.168.1.10:8443/nexus-files/...` (PUT/GET **200**) und am Handy bestätigt.

**Grenze:** Ein „von außen blockiert"-Beleg (Nicht-LAN-Quelle) fehlt weiterhin; WSL2-Traffic wird von `netsh advfirewall` gar nicht gefiltert. Die LAN-Freigabe ist mit dem physischen Handy belegt, die Außen-Sperre nur strukturell (CIDR/Scopes).

---

## 5. Betrieb

```bash
corepack pnpm infra:up        # Postgres, Redis, SeaweedFS
corepack pnpm infra:rtc       # LiveKit (SFU) lokal
corepack pnpm dev             # API + Web (Vite)
corepack pnpm desktop:build   # Installer
corepack pnpm verify:all      # Lint, Typecheck, Unit, Integration, Build, E2E
```

---

## 6. Verbleibende Grenzen (bewusst offen)

| Schwere | Grenze                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P3      | **Backup-Abhängigkeit:** Verlauf auf einem neuen Gerät setzt ein zuvor erstelltes Backup voraus; ohne Backup und ohne Passphrase ist er nicht rekonstruierbar (kein Server-Anteil, kein Key-Escrow). Wiederherstellbar ist der Plaintext-Cache (max. 2.000 Nachrichten) plus Gruppen-Epochen — ältere, nicht gecachte 1:1-Nachrichten nicht.                                                                                                                              |
| P3      | **Install-ID ist kein Secret:** Sie ordnet nur Geräte zu (kein Authenticator); mit gültigen Konto-Credentials und bekannter ID ließe sich eine Sitzung an ein bestehendes Gerät binden. UUID v4, nicht in API-DTOs, aber in `localStorage`/Audit-Meta.                                                                                                                                                                                                                    |
| P3      | **Storage-Verlust/Identitätswechsel:** Wird der E2EE-Speicher gelöscht/evictet, erkennt der Client die neue Identität (Fingerprint im `localStorage`), rotiert die Install-ID und verlangt eine Neuanmeldung (neues Gerät). Alter Verlauf ist dann nur mit Backup lesbar.                                                                                                                                                                                                 |
| P3      | **Legacy-Gerätezeile:** Vor Einführung der Install-ID angelegte Geräte (`install_id IS NULL`) bleiben als eigener Eintrag sichtbar; sie können in den Einstellungen widerrufen werden. Neue Logins erzeugen **keine** Duplikate (Auflösung strikt per Install-ID).                                                                                                                                                                                                        |
| P3      | **Rotation-Preemption/Cap:** Ein Mitglied kann eine höhere `rotation` setzen (kein Vertraulichkeitsgewinn, Shared Key); `rotation = 1 000 000` blockiert weitere Rekeys bis zum Epoch-/Key-Wechsel (DoS durch Mitglied).                                                                                                                                                                                                                                                  |
| P3      | **Token-TTL/best-effort Kick:** Ein widerrufenes Gerät kann mit einem bereits ausgestellten LiveKit-Token (max. 3600 s) bis zum Ablauf verbunden bleiben; der Key ist dann bereits rotiert.                                                                                                                                                                                                                                                                               |
| P3      | **>32 Key-Owner pro Epoche:** Eviction nach niedrigster Rotation; Gleichstand ist order-abhängig.                                                                                                                                                                                                                                                                                                                                                                         |
| P3      | **Multi-Device desselben Owners:** gleicher Keyring-Slot bei identischer Rotation; seltene Divergenz möglich.                                                                                                                                                                                                                                                                                                                                                             |
| P3      | **`isEncrypted` ist SFU-gemeldet** (`undefined` zählt als verschlüsselt) — der SFU kann lügen, aber nicht entschlüsseln.                                                                                                                                                                                                                                                                                                                                                  |
| P3      | **16er-Keyring-Wrap:** nach 16 Rotationen überschreibt ein Slot den ältesten Key (nur theoretisch im Grace-Fenster).                                                                                                                                                                                                                                                                                                                                                      |
| Produkt | **Native-Modus (ohne Docker, M5b):** Lokal/LAN/Tailscale/Öffentlich, Autostart, native Backups/Restore und native Updates (Bundle+Binaries, Rollback); ~470–830 MB RAM, 500 MB Downloads. **LAN-Call-Beleg** von WSL2 (2 Teilnehmer, SFrame/UDP) und **physischem Handy** (Login, Call, Datei-Download nach S3-Public-Fix); **Außen-Sperre** nur strukturell (CIDR/Scopes). Offen: Public-TURN, HTTPS-Update-Feed-Hosting, OV/EV-Signing. Details: `docs/NATIVE-LITE.md`. |
| Produkt | **Deployment:** `infra/docker-compose.prod.yml` + `Caddyfile.prod` + LiveKit/TURN + Runbook sind vorhanden und validiert (Compose/Image/Health/Config), aber **nicht** auf realer Infrastruktur mit DNS/TLS ausgerollt.                                                                                                                                                                                                                                                   |
| Produkt | **Server-Händler (M2):** Docker Desktop/WSL2 wird benötigt (~1,5–2 GB RAM); Installation erfordert UAC, ggf. Neustart. Enthalten: Assistent, Start/Stop/Health, Benutzerverwaltung, Backups/Restore, Updates/Rollback, Firewall-Regeln, Registrierungsschalter. Offen: Tailscale-Modus, Code-Signing, Native-Lite ohne Docker.                                                                                                                                            |
| Produkt | **LAN-Modus:** HTTPS mit eigener Caddy-CA — das Zertifikat muss auf Server-PC und Clients vertraut werden; Passkeys benötigen einen Hostnamen (keine IP).                                                                                                                                                                                                                                                                                                                 |
| Produkt | **Code-Signing** (Authenticode) für öffentliche Auslieferung; CI ist secret-gated vorbereitet, es fehlt ein Zertifikat. SmartScreen bleibt bis dahin aktiv.                                                                                                                                                                                                                                                                                                               |
| Produkt | **Hardware-Screen-Picker:** realer WebView2-Berechtigungsdialog manuell zu prüfen.                                                                                                                                                                                                                                                                                                                                                                                        |
| Produkt | **MLS/Sealed Sender** für größere Gruppen und Metadaten-Schutz.                                                                                                                                                                                                                                                                                                                                                                                                           |

---

## 7. Reproduzierbarkeit

- Test-E2E nutzt eine isolierte Instanz (`nexus_e2e`, API 8081, Web 5174,
  Redis DB 1) und echte Dienste — keine App-Mocks.
- Integrationstests migrieren ihre eigene `nexus_test`-DB.
- Details: [TESTING.md](TESTING.md) · Protokoll: [PROTOCOL.md](PROTOCOL.md) ·
  Architektur: [ARCHITECTURE.md](ARCHITECTURE.md)

---

## 8. Nachtrag 29.11.2026 - Betriebsstand und Produktentscheidungen

Dieser Abschnitt ergaenzt Abschnitt 6. Die dort genannten Punkte
"Public-TURN", "HTTPS-Update-Feed-Hosting" und "OV/EV-Signing" sind damit
entschieden bzw. zurueckgestellt.

### 8.1 Betrieb (Native-LAN)

- **Autostart:** Windows-Task `Nexus Native Autostart` (bei Anmeldung,
  per-user). Start ueber den Task verifiziert (Exit 0); laeuft der Stack
  bereits, endet der Task mit "Native-Stack laeuft bereits" (Exit 0).
- **Backup:** Task `Nexus Native Backup`, taeglich 03:00, Aufbewahrung 7
  (`manager-settings.json`). Erstes Backup `20261129T193925Z` (419,9 MB,
  Manifest/SHA256 geprueft, Status ok).
- **Firewall:** 24 alte Programm-Allow-Regeln (`nexus-manager.exe`,
  `nexus-setup.exe`, `nexus_manager_lib-*.exe` aus Build-/Temp-Pfaden) wurden
  entfernt. Zusaetzlich zwei LAN-scoped Programm-Regeln fuer `caddy.exe`
  (TCP/UDP, Remote `192.168.1.0/24`, Profile Privat/Oeffentlich), weil Windows
  beim Caddy-Start sonst Any/Any-Regeln anlegt und der Autostart am
  `firewallActive`-Gate scheitert. `firewallActive` ist true; die vier
  Port-Regeln bleiben unveraendert.
- **CA:** `C:\ProgramData\Nexus\caddy-root.crt` (Root-CA, gueltig bis
  06.10.2036); im Windows-Zertifikatsspeicher des Benutzers vorhanden.

### 8.2 Artefakte (29.11.2026)

- **Client neu gebaut** (Nexus 0.1.0, Build 29.11. 21:44):
  `VITE_API_URL=https://192.168.1.10:8443/api/v1` als Standard-Server
  (im Client aenderbar). NSIS 3,25 MiB, MSI 3,74 MiB, portable 5,22 MiB.
  Die Versionsnummer bleibt 0.1.0; der Inhalt ist neuer als der Build vom
  27.11. (Web-UI vom 28.11.).
- **Manager 0.4.0** unveraendert (enthaelt denselben Web-Build; Hash von
  `apps/web/index.html` identisch), per-user installiert unter
  `%LOCALAPPDATA%\Nexus Server Control Center`.
- **Tasks umgestellt:** Autostart und Backup zeigen jetzt auf die installierte
  `nexus-manager.exe`, nicht mehr auf `target\release`.
- **Ablage:** `C:\Users\user\Desktop\Nexus-Apps\` inkl.
  `SHA256SUMS.txt` und `README.txt`.
- **Desktop-Client:** CORS-Preflight fuer `http://tauri.localhost` liefert 204
  mit `Access-Control-Allow-Origin` und Credentials (API-Allowlist unveraendert).

### 8.3 Entscheidungen

- **Kein oeffentliches VPS-Deployment.** Der Serverbetrieb bleibt Self-Hosting
  auf dem eigenen Windows-PC (LAN; optional Tailscale). Damit entfallen
  Domain/ACME, Public-TURN und der "Aussen-Sperre"-Beleg als Pflichtpunkte.
  Tailscale als Fernzugang bleibt optional.
- **Kein Code-Signing (Authenticode).** Kostenentscheidung. Die Installer
  bleiben unsigniert; die SmartScreen-Warnung ("Unbekannter Herausgeber")
  bleibt und ist in `Desktop\Nexus-Apps\README.txt` dokumentiert.
- **Kein HTTPS-Update-Feed vorerst.** Updates erfolgen durch erneute
  Installation der bereitgestellten Artefakte; die vorhandene `.sig` wird
  nicht genutzt. Ein Feed kann spaeter nachgeruestet werden - dann ist ein
  Build mit der Endpoint-URL noetig.
- Die P3-Grenzen aus Abschnitt 6 (Backup-Abhaengigkeit, Install-ID,
  16er-Keyring, Hardware-Screen-Picker, Passkeys nur mit Hostname) bleiben
  unveraendert.
---

## 9. Nachtrag 30.11.2026 - Tailscale-Modus

### 9.1 Einrichtung

- Tailscale 1.104.5, Tailnet `user@example.com`.
- Node: `chat.example.com` / `100.64.0.10`.
- HTTPS-Zertifikate im Tailnet aktiviert; `tailscale cert` schreibt
  `C:\ProgramData\Nexus\certs\{cert,key}.pem` (oeffentliches Zertifikat).
- `manager.json`: `native.network = tailscale`, Host/IP gesetzt,
  HTTPS-Port 8443. Caddy bindet ausschliesslich an die Tailnet-IPv4 und
  nutzt das Tailscale-Zertifikat (kein CA-Import auf Clients noetig).
- Firewall: nur `100.64.0.0/10`; Ports 8443/17881, UDP 51000-51100;
  `firewallActive: true`.
- Autostart-Task: 30 s Verzoegerung nach Login + 3 Wiederholungen, damit
  der Tailscale-Dienst vor dem Stackstart bereit ist.

### 9.2 Bugfix: Caddy-Readiness im Tailscale-Modus

- **Symptom:** Start endete nach 60 s mit "Caddy startet nicht", der Stack
  wurde zurueckgerollt, obwohl Caddy korrekt lief (`/readyz` ueber die
  Tailnet-URL war 200).
- **Ursache:** `native::start_with` pruefte Caddy per `wait_tcp(...)`, das
  hart auf `127.0.0.1` verbindet. Im Tailscale-Modus lauscht Caddy nur auf
  der Tailnet-IP.
- **Fix (`apps/manager/src-tauri/src/native.rs`):** `tcp_open_at` /
  `wait_tcp_at` und `caddy_probe_addr` (Tailscale -> Tailnet-IPv4, sonst
  Loopback); Caddy-Check nutzt die tatsaechliche Bind-Adresse, der
  HTTP-Check auf `/readyz` bleibt. 4 neue Unit-Tests.
- **Verifikation:** `cargo test native::` 27/27, `cargo check` und
  `cargo fmt --check` gruen; Manager 0.4.0 (Build 30.11.) neu installiert;
  Autostart-Task Exit 0, `readyz 200` nach ~17 s.
- **Offen (Test-Isolation):** Zwei vorbestehende Tests in `caddy.rs` /
  `config.rs` lesen das reale dataDir und schlagen fehl, solange
  Tailscale-Zertifikate unter `C:\ProgramData\Nexus\certs` liegen. CI ohne
  diese Dateien bleibt gruen.

### 9.3 Client und Zugriff

- Desktop-Client 0.1.0 neu gebaut mit
  `VITE_API_URL=https://chat.example.com:8443/api/v1`
  als Default; CORS-Preflight fuer `http://tauri.localhost` = 204.
- Client installiert und gestartet; API-Log zeigt Refresh-Request ueber die
  Tailnet-Adresse.
- Verifikation: `healthz`, `readyz`, Web = 200 mit gueltigem Zertifikat;
  Caddy lauscht nur auf `100.64.0.10:8443`.
- **Grenze:** Im Tailscale-Modus ist der LAN-Zugang
  (`https://192.168.1.10:8443`) deaktiviert (Bind nur Tailnet). Ein
  Zurueckwechseln erfordert Netzwerkwechsel + erneutes Firewall-Apply.
- **Noch offen:** Praktischer Beleg vom Handy ueber das Mobilfunknetz
  (Tailscale-App + Login) und ein Call/Datei-Test in diesem Modus.
---

## 10. Nachtrag 03.12.2026 - Tailscale+LAN-Hybrid und Android-Grenze

Dieser Abschnitt praezisiert Abschnitt 9: TURN allein loest das
Android-Problem nicht; Anrufe vom Handy laufen im WLAN ueber LAN-Medien,
Fern-Anrufe ueber PC/Laptop.

### 10.1 Umsetzung

- `render_livekit` (Tailscale): `rtc.ips.includes` enthaelt **Tailnet-IP und
  echte LAN-IPv4**; kein `node_ip`, damit LiveKit die RTC-Sockets auf allen
  Interfaces bindet. LAN-IP-Ermittlung ueber `firewall::real_lan_ipv4()`
  (virtuelle Adapter wie Hyper-V/WSL gefiltert, 192.168/16 bevorzugt),
  Fallback `effective_lan_host()`/`detect_lan_ipv4()`.
- Firewall Native-Tailscale: 9 Regeln - HTTP/HTTPS, RTC TCP/UDP, TURN,
  TURN-Relay, TURN/TLS (443) fuer `100.64.0.0/10`; zusaetzlich
  `Nexus Native RTC TCP LAN` (17881/TCP) und `Nexus Native RTC UDP LAN`
  (51000-51100/UDP) fuer das erkannte LAN-CIDR (hier `192.168.1.0/24`).
- TURN/TLS lauscht auf Port **443** (LiveKit hardcodet
  `turns:<domain>:443` im Join-Response); UDP-TURN 3478 und Relay
  50101-50200 bleiben.

### 10.2 Verifikation

- LiveKit-Log: Handy-Teilnehmer `participant active`, ausgewaehlter Kandidat
  `udp4 192.168.1.10:51006` (LAN), davor Tailnet-Kandidat.
- `readyz` 200, Autostart-Task Exit 0, `firewallActive: true` (9 Regeln).
- Chat/Dateien ueber Tailscale; Anruf im WLAN erfolgreich.

### 10.3 Android-Grenze (bewusst)

- Chrome und Firefox auf Android senden im Tailscale-Modus **keine**
  STUN/TURN-Pakete und keine Tailnet-ICE-Kandidaten (nur physische
  Host-Kandidaten); der Server sieht keine Pakete auf 3478/443. Auch
  "Verbindungen ohne VPN blockieren" aendert das nicht.
- Folge: Handy-Anrufe funktionieren nur im WLAN (LAN-Medien). Fuer
  Fern-Anrufe ist der Windows-Client (PC/Laptop) der vorgesehene Weg.
- Ein oeffentlicher TURN (Domain/VPS oder Portfreigabe mit stabiler
  oeffentlicher IP) waere die Alternative; vom Nutzer ausgeschlossen.

### 10.4 Tailscale-Stabilitaet

- Nach Neustart/Service-Restart verlor der Tailscale-Dienst die Anmeldung
  (`NoState`/`NeedsLogin`); Caddy konnte `100.64.0.10:8443` nicht binden und
  beendete sich, der Rest des Stacks lief weiter.
- Abhilfe: erneute Anmeldung (`tailscale up --force-reauth`), danach Stack
  neu starten. Im Admin **Disable key expiry** fuer PC und Handy setzen.
- Der Autostart-Task (30 s Delay, 3 Retries) kann eine abgelaufene
  Tailscale-Anmeldung nicht ersetzen.
- **Watchdog (03.12.):** Task `Nexus Native Watchdog` (bei Anmeldung +2 min,
  danach alle 5 min). Prueft Tailscale-Status und `readyz`:
  - Tailscale nicht `Running` -> Statusdatei auf dem Desktop, keine Aktion;
  - `readyz` != 200 und Tailscale laeuft -> `native-stop` + Autostart-Task,
    danach 240 s auf `readyz` warten; Neustart gedrosselt auf 10 min;
  - Log: `C:\ProgramData\Nexus\watchdog.log`.
  Live getestet: Stack gestoppt -> Watchdog startete ihn neu (`readyz=200`,
  Exit 0).

### 10.5 E2EE nach Geraete-/Origin-Wechsel

- PC-Reset und Wechsel der Web-Origin (LAN -> Tailscale) erzeugen neue
  Geraete/Identitaeten. Alte Nachrichten haben fuer diese Geraete keine
  Envelopes (`Kein Envelope fuer dieses Geraet`); neue Nachrichten
  funktionieren. Alten Verlauf nur ueber Key-Backup importieren.
### 10.6 Test-Isolation (03.12.2026)

- Die zwei umgebungsabhaengigen Tests in `caddy.rs`/`config.rs` nutzen jetzt
  ein eindeutiges temporaeres dataDir ohne `certs/`; kein Zugriff mehr auf
  `C:\ProgramData\Nexus`. Damit sind sie unabhaengig von echten
  Tailscale-Zertifikaten.
- Verifikation: `cargo test` (gesamte Lib) **153 passed, 0 failed, 3 ignored**;
  `cargo check --all-targets` und `cargo fmt -- --check` sauber (nur die
  vorbestehende `unused_mut`-Warnung in `winproc.rs`).
### 10.7 Restore-Probe und Aufraeumen (03.12.2026)

- **Restore-Probe:** Frisches Backup `20261203T080903Z` (440 MB, verified)
  erstellt und per `nexus-setup backup-restore --id ...` zurueckgespielt:
  `{"ok":true,"warnings":[]}`. Automatisches Pre-Restore-Backup
  `20261203T080921Z`. Stack danach alle Dienste `healthy`, `readyz 200`.
  Watchdog waehrend der Probe deaktiviert, danach aktiviert (Lauf `readyz=200`,
  Exit 0).
- **Aufgeraeumt:**
  - alte Manager-Installer 0.1.0/0.2.0/0.3.0 geloescht (0.4.0 + `.sig` bleibt),
  - altes WebView-Profilbackup `EBWebView.bak-20261130` (93,4 MiB) geloescht,
  - 8 breite Programm-Allow-Regeln entfernt (`nexus-manager.exe` installiert
    und Build, `nexus-manager-0.4.0-portable.exe`, `nexus_manager_lib-*.exe`).
- Verbleibend: 9 Native-Portregeln + zwei LAN-scoped Caddy-Programmregeln
  (`192.168.1.0/24`, bewusst als Prompt-Unterdrueckung); `firewallActive: true`.
### 10.8 UI-Update (03.12.2026)

- **Client (Web/Desktop):** Sprachchat ist kein Vollbild-Modal mehr, sondern ein
  angedocktes Panel: Desktop rechte Spalte (344 px), mobil Bottom-Panel
  (max. 45 dvh, einklappbar). Chat und Composer bleiben bedienbar; kein
  `aria-modal`, Escape beendet den Call nicht mehr. Mobile Sidebar als Drawer.
  Feinschliff fuer Sidebar, Konversationen, Nachrichten, Composer, Login/Home,
  Komponenten und responsive Layouts.
- **Manager:** dezenter visueller Feinschliff (Design-Tokens, Sidebar,
  Dashboard, Users/Backups/Updates/Settings/About/Wizard, Komponenten) ohne
  Funktions-/API-Aenderung.
- **Verifikation:** Web 254 Tests, Manager 85 Tests, Typecheck und Builds
  gruen. Manager 0.4.0 neu gebaut/installiert; Server-Weboberflaeche unter
  `C:\ProgramData\Nexus\apps\web` aktualisiert; Desktop-Client 0.1.0 neu
  gebaut/installiert (Tailnet-Default); `/api/v1/me` 200, `readyz` 200.
### 10.9 Betriebs-Haertung (03.12.2026)

- **Zertifikat:** woechentlicher Task `Nexus Native Cert Renew` (Mo 04:10);
  erneuert nur bei < 25 Tagen Restlaufzeit, startet den Stack neu und prueft
  `readyz`. Manuell: `nexus-setup tailscale-cert`.
- **Autostart:** `autostart-wrapper.ps1` wartet bis zu 3 Minuten auf
  `BackendState=Running` und eine Tailnet-IP; bei Timeout Desktop-Flag statt
  halbem Start. Task `Nexus Native Autostart` nutzt den Wrapper.
- **Alarmierung:** `alert.ps1` (ntfy/Webhook optional, sonst lokal), verdrahtet
  in Watchdog, Zertifikat und Off-site-Backup; Drossel 30 Minuten. Config:
  `alert.json` (Default deaktiviert, kein Datenabfluss).
- **Off-site-Backup:** Task `Nexus Native Offsite Backup` (taeglich 03:30),
  AES-256-CBC/PBKDF2-200k, Entschluesselungs-Probe, SHA256, `keep=14`.
  Ziel `D:\Nexus-Backups` (separates physisches Laufwerk). Erster Lauf:
  `nexus-20261203T080921Z.tar.gz.enc` (420,1 MiB, verifiziert).
- **Watchdog-Fix:** Die Wiederholung des Watchdog-Triggers war ausgelaufen (letzter Lauf 09:10). Trigger neu gesetzt: Anmeldung +2 min plus unbegrenzte 5-Minuten-Wiederholung; `NextRunTime` wird wieder gefuellt.\n- **HTTP/3:** neue Firewallregel `Nexus Native HTTPS UDP` (UDP 8443,
  Tailnet-Scope) ergaenzt und angewendet; 23 Firewall-Tests gruen.
- **Manager 0.5.2:** Systemzustand-Panel (TLS-Restlaufzeit, Tailscale,
  Backup-Alter lokal/off-site, Datentraeger, Watchdog, readyz-Latenz),
  Schwellen zentral, 90 Tests gruen. PWA-Manifest mit korrektem MIME-Typ.
- **Doku:** `docs/RUNBOOK.md`, `docs/TAILSCALE-ACL.md`, `docs/SIGNING.md`,
  `CHANGELOG.md`; Git-Repository initialisiert.
### 10.10 Client 0.2.0 (03.12.2026)

- **Suche:** Filter in der Konversationsliste (Titel + Vorschau, debounced) und
  Nachrichtensuche im entschluesselten Verlauf (Trefferzaehler, Springen,
  Escape). Kein neuer API-Call.
- **Entwuerfe:** pro Konversation in `localStorage`, Wiederherstellung beim
  Wechsel, Loeschen nach erfolgreichem Senden; Reply/Edit haben Vorrang.
- **Benachrichtigungen:** Web-Notifications nur bei verborgenem Tab und nicht
  aktiver Konversation, ohne eigenen Nachrichten; Inhalt standardmaessig aus;
  Throttle 1x/5 s; Klick oeffnet die Konversation; Call-Notification.
- **PWA:** Manifest, Icons, Service Worker (network-first, Offline-Seite; kein
  Cache fuer API/WS/RTC/Medien), Installationsbanner nur bei
  `beforeinstallprompt`, nicht in Tauri.
- **Call:** Status Warte/Verbunden, einklappbarer WLAN-Hinweis, Diagnose
  Direkt/Relay + RTT aus vorhandenen Stats.
- **Onboarding:** Hinweis Backup/Import beim Setup, einmalige Backup-Erinnerung.
- **Verifikation:** Web 35 Dateien / 272 Tests, Typecheck und Build gruen.
  Desktop-Client 0.2.0 gebaut/installiert (Tailnet-Default), `/api/v1/me` 200.
- **Deployment:** Web-Dist (relative API-URL) unter `C:\ProgramData\Nexus\apps\web`
  ausgerollt; `readyz` 200.
### 10.11 Sicherheits- und Betriebsrunde (03.12.2026)

- **Registrierung geschlossen:** `app_settings.registrationOpen=false` gesetzt und
  verifiziert (POST /auth/register → 403 `registration_closed`, kein Konto angelegt).
  Neue Nutzer nur noch ueber den Manager anlegen.
- **Push-Alarmierung aktiv:** ntfy-Topic in `alert.json` (Thema nur lokal, nicht im
  Repo). Testnachricht wurde zugestellt (`alert.log`: "Alarm versendet").
- **Git-Remote:** privates Repo `FreakItOut/aetos`, Branch `main` gepusht.
  GitHub-CI laeuft bei jedem Push.
- **Ops-Skripte versioniert:** `scripts/ops/` (Watchdog, Zertifikat, Backup,
  Off-site, Restore-Drill, Alert, Autostart-Wrapper).
- **Restore-Drill:** `restore-drill.ps1` + Task `Nexus Native Restore Drill`
  (monatlich, aktiv Jan/Apr/Jul/Okt). Erster Lauf verifiziert: Hash, tar,
  `pg_restore --list` fuer `nexus-20261203T080921Z` erfolgreich.
- **Runbook:** Neustart-Test, Restore-Drill und Alarmierung dokumentiert.
### 10.12 Anrufe, Push und Komfort (03.12.2026)

- **Backend:** `calls` + `push_subscriptions` (Migrationen 0007/0008),
  Invite/Answer/Decline/End/Historie, Timeout 60 s -> missed, WS-Events
  `call.invite`/`call.updated`/`call.ended`, Web Push mit automatisch erzeugten
  VAPID-Keys. 134 API-Unit-Tests, 63 Integrationstests.
- **Client 0.3.0:** Klingel-Karte mit Countdown/Klingelton, Annehmen/Ablehnen/
  Besetzt, Anrufhistorie mit Zurueckrufen, Web-Push-Karte in den Einstellungen,
  Service-Worker-Push, Sprung zur Antwort, Ungelesen-Trenner, Bild-/PDF-/Text-
  Vorschau, Drag & Drop und Paste im Composer. 43 Dateien / 324 Tests.
- **Manager 0.6.0:** Wartungsaktionen (Backup, Off-site, Restore-Drill,
  Alarmtest, Watchdog, Zertifikat) mit Whitelist-Command; Log-Suche, Level-
  Filter, Kopieren/Export. 101 Tests, 6 Rust-Action-Tests.
- **Betrieb:** Registrierung geschlossen (403 verifiziert), ntfy-Alarme aktiv
  (Test zugestellt), privates Git-Repo + CI, Restore-Drill automatisiert.
- **Deployment:** API-Runtime inkl. Migrationen eingespielt (`calls`,
  `push_subscriptions` vorhanden), Web-Dist ausgerollt, Client 0.3.0 und
  Manager 0.6.0 installiert; `readyz` 200, `/me` 200.
- **CI-Fix:** Unique-Verletzung bei parallelen Geräte-Logins wird jetzt ueber die
  Cause-Kette erkannt (23505) und als Upsert behandelt; SDK-Backup-Test mit
  30-s-Timeout.
### 10.13 Call-Fix und E2E-Abnahme (04.12.2026)

- **Caller-Fix:** `call.updated`/`call.ended` schliessen das Initiator-Geraet nicht
  mehr aus; der Anrufer wechselt nach dem Annehmen auf "Verbunden".
- **Gruppen-Leave:** 1:1 beendet fuer beide; in Gruppen trennt "Verlassen" nur
  lokal, der letzte Teilnehmer raeumt auf, der Initiator hat "Fuer alle beenden".
- **E2E:** Playwright mit Desktop- und Mobile-Projekt; Suche, Entwuerfe, PWA,
  Benachrichtigungen, Call-Panel und Legacy-Call-Specs gruen (12/12 bzw. 5/5).
- **Client 0.3.1** gebaut/installiert, Web-Dist ausgerollt; 333 Web-Tests gruen.
- **CI:** Quality gruen (SDK-Timeout, Geraete-Race behoben); Integration nach
  Presence-Stabilisierung erneut geprueft.
### 10.14 Geraete-Paket (04.12.2026)

- **Key-Transfer-Relay:** `key_transfers` (Migration 0009), TTL 10 Minuten,
  einmalig, max. 2 MiB/3 offene; atomarer Consume, Eigentuemerbindung.
- **Client 0.4.0:** QR/Code-Uebertragung der verschluesselten Key-Sicherung,
  optionaler Kamera-Scan, "Alle anderen Sitzungen abmelden" mit Bestaetigung.
- **Sicherheit:** Server sieht nur Ciphertext; Geheimnis bleibt im QR/Code;
  keine Payload-Logs; Audit nur mit Transfer-ID.
- **Verifikation:** API 144 Unit + 70 Integration, Protocol 39, Web 359 Tests;
  Migration eingespielt (`key_transfers` vorhanden), Endpunkte 400/401 korrekt.
### 10.15 Audit, Suche, i18n und Performance (04.12.2026)

- **Audit-Log:** API `GET /api/v1/admin/audit` (Filter, Keyset-Pagination,
  Manager-Auth); Manager-Seite mit Kategorien, Details, JSON/CSV-Export
  (129 Manager-Tests, 177 Rust-Tests).
- **Chatuebergreifende Suche:** lokal entschluesselt, max. 50 Chats/2000
  Nachrichten, gruppiert, Sprung zur Nachricht, Fortschritt/Abbruch
  (Web 379 Tests).
- **i18n:** 587 Schluessel DE/EN, Umschalter in den Einstellungen, Fallback DE;
  bestehende Tests bleiben durch Default DE gruen.
- **Performance:** Einstieg 706 -> 572 kB, Haupt-Chunk 706 -> 87 kB; Chat,
  Einstellungen, Markdown, LiveKit lazy.
- **Deployment:** API-Runtime mit Audit-Endpunkt, Web-Dist, Client 0.5.0,
  Manager 0.6.1 installiert; `readyz` 200. Endpunkt live geprueft.
### 10.16 DM-Create-Race behoben (04.12.2026)

- Ursache: Composer blieb beim Konversationswechsel kurz an der alten DM; der
  Entwurf der neuen DM ueberschrieb eingegebenen Text. `useConversation` hielt
  Nachrichten/Lesestaende der alten ID.
- Fix: `stateConversationId`/`ready`, leere Daten bei ID-Wechsel, Sende-/Lade-/
  Typing-Guards, `key={conversationId}` fuer den Composer, deaktiviert waehrend
  des Dialogs.
- Regression: `e2e/dm-create-send.spec.ts` 3x Desktop + 2x Mobile gruen;
  Suche/Entwuerfe/Global-Suche/Chat weiter gruen. Client 0.5.1 ausgerollt.
### 10.17 Design-Relaunch und Einstellungen (04.12.2026)

- **Design:** Tokens (Graphit/Mitternacht/Warm, sechs Akzente, Dichte,
  Schriftgroesse, Kontrast, Bewegung), neue Shell/Chat/Call/Dialoge, Icons;
  Einstellungen als Sektionen. Manager analog.
- **Neue funktionale Einstellungen:** Anzeigename, Notification-Ton/Ruhezeiten,
  Chat-Stummschaltung, Lesebestaetigungen/Tippen, Bilder auf Klick,
  Standard-Mikrofon/-Ausgabe, stumm starten, Rauschunterdrueckung,
  Klingelton-Lautstaerke, Cache/Entwuerfe loeschen.
- **Manager:** Auto-Refresh, Logzeilen, Bestaetigungen, Ton, Ueber-Seite.
- **Verifikation:** Web 406 Tests, Manager 141 Tests; Client 0.6.1 und
  Manager 0.7.1 installiert, Web ausgerollt, `readyz` 200.
### 10.18 Gesamtpaket 2 (04.12.2026)

- **Client 0.7.0:** Light/System-Theme, Pins/Favoriten/Archiv, Avatare,
  Erwaehnungen, Mute-Dauern, Suchfilter, Sprachnachrichten, Media-Player,
  Lazy-Bilder, Listen-Performance, A11y.
- **Manager 0.8.0:** Support-Bundle, Verlaufs-Sparklines, Konfigurationsansicht.
- **API:** Migration 0010 (conversation_pins, conversation_favorites,
  archived_at), Pins-/Favoriten-/Archiv-Endpunkte + WS-Event.
- **Ops:** echter Restore (temporaere DB), neue Alarm-Schwellen, unsichtbare
  Tasks via run-hidden.vbs, E2E-Smoke-CI, Dependabot/Gitleaks.
- **Verifikation:** Web 444 Tests, Manager 161, API 153 + 77 Integration,
  Protocol 57; Clients/Manager installiert, `readyz` 200.
### 10.19 Rebranding FreakItOut (04.12.2026)

- **Marke:** Client heisst sichtbar "FreakItOut", Manager "FreakItOut Control
  Center"; neues Adler-Logo (SVG/PNG/Icons), Rot/Schwarz/Weiss, dezentes
  Hexagon-Muster, Rot als Default-Akzent in allen Themes inkl. Hell/System.
- **Unveraendert:** interne Identifier (`dev.nexus.chat`,
  `com.nexus.servercontrol`), Protokoll-/Deep-Link-Namen und
  `C:\ProgramData\Nexus`; E2EE- und Serverdaten bleiben erhalten.
- **Neue Installationsorte:** `%LOCALAPPDATA%\FreakItOut` (Client) und
  `%LOCALAPPDATA%\FreakItOut Control Center` (Manager); Autostart/Watchdog/
  Zertifikats-Skripte auf den neuen Pfad umgestellt, alte Installationen und
  Shortcuts entfernt.
- **Versionen:** Client 0.8.0, Manager 0.9.0; Web 67 Dateien / 455 Tests,
  Manager 163 Tests; `readyz` 200, Client `/me` 200.
### 10.20 Umbenennung auf Aetos 1.0.0 (04.12.2026)

- Sichtbare Marke: **Aetos** (Client), **Aetos Control Center** (Manager);
  Adler-Marke und Rot/Schwarz bleiben, Wortzug im Logo ist "AETOS".
- Neue Installationsorte `%LOCALAPPDATA%\Aetos` und
  `%LOCALAPPDATA%\Aetos Control Center`; Autostart/Watchdog/Zertifikat auf
  die neuen Pfade umgestellt, alte FreakItOut-Installationen/Shortcuts entfernt.
- Unveraendert: Identifier (`dev.nexus.chat`, `com.nexus.servercontrol`),
  Deep-Link `nexus:`, ProgramData `C:\ProgramData\Nexus`; E2EE/Schluessel
  bleiben erhalten (`/me` 200 nach Umstellung).
- Versionen: Client 1.0.0, Manager 1.0.0, Web 1.0.0; Manager-Bundle enthaelt
  das neue Web-UI.
### 10.21 Betriebsrunde 1.1.0 (06.12.2026)

- **Vorfall:** Nach der Umbenennung zeigte `Nexus Native Backup` auf den alten
  FreakItOut-Pfad; 2 Tage kein Backup, Watchdog alarmierte alle 5 Minuten.
  Task repariert, Backups nachgeholt, Fix in `scripts/ops/fix-backup-task.ps1`.
- **Selbstheilung:** Manager prueft/heilt alle Task-Pfade bei jedem Start
  (live verifiziert: absichtlich beschaedigter Task wurde automatisch korrigiert).
- **Selbsttest, Alarm-Eskalation, Offline-Outbox, Ungelesen-Badge,
  Notification-Aktionen, Windows-Dienst (optional), Einzel-Dienststeuerung,
  zweite Offsite-Kopie, Restore inkl. Login-Datenpruefung.**
- **Verifikation:** Web 552 Tests, Manager 185, Rust 237; Client/Manager 1.1.0
  installiert; `readyz` 200.
### 10.22 Sicherheits- und Komfortpaket 1.2.0 (06.12.2026)

- **Auto-Lock** (Default 15 min, Call-Ausnahme, optional beim Verbergen) und
  **Neue-Geraet-Meldung** (In-App sichtbar, Web Push im Hintergrund).
- **Recovery-Kit** (Pfade/Befehle, keine Secrets) und **Restore-Assistent** im
  Control Center (Preflight, Namensbestaetigung, Healthcheck).
- **Tray/Autostart** im Desktop-Client (Close-to-Tray, minimiert starten).
- **Release-Workflow** fuer Tag-Builds mit SHA256SUMS.
- **Verifikation:** Web 590 Tests, Manager 190, API 158; Client/Manager 1.2.0
  installiert, `readyz` 200.
### 10.23 Qualitaets- und Betriebspaket 1.3.0 (06.12.2026)

- Sicherheits-Dashboard, QR-Safety-Number, Schluesselrotation (indirekt),
  Gruppenrollen + Einladungslinks, Kontakte, Edit-Historie, Export,
  dauerhafter Ungelesen-Marker.
- Retention/DB-Wartung/Speicherbericht/Konfig-Backup/DR-Zeit; drei neue
  unsichtbare Tasks angelegt und Dry-Run verifiziert.
- ADRs, Performance-Budget (634/700 kB), axe-Baseline leer, i18n-Test.
- Verifikation: Web 727, Manager 221, API 170 (+94 Integration), Rust 271;
  Client/Manager 1.3.0 installiert, `readyz` 200.