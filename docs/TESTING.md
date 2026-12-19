# Testing

Nexus hat drei Testebenen plus einen vollständigen Browser-E2E-Lauf:

| Ebene       | Kommando                         | Umfang                                                                                                                |
| ----------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Unit        | `corepack pnpm test`             | Reine Logik in API/Web/Paketen (Vitest)                                                                               |
| Integration | `corepack pnpm test:integration` | API + echte Postgres/Redis, WebSocket, Auth, E2EE-Envelopes                                                           |
| E2E         | `corepack pnpm test:e2e`         | Zwei echte Nutzer in Chromium: Registrierung, E2EE, Chat, Datei-Anhang, Reload/Unlock, Sprachcall, Mute, Screen-Share |
| Alles       | `corepack pnpm verify:all`       | lint → typecheck → test → test:integration → build → test:e2e                                                         |

## Qualitäts-Gates (CI)

Drei Gates laufen zusätzlich zur Testsuite und sind **hart** (kein „weich"):
Eine Überschreitung beendet den Job mit Exit-Code 1 und klarer Meldung.

### Performance-Budget (`.github/scripts/bundle-budget.mjs`)

Der Job `performance-budget` in `.github/workflows/ci.yml` baut das Web-Paket,
misst die Dauer der Web-Suite und prüft danach:

| Budget        | Grenze  | Was zählt                                                           |
| ------------- | ------- | ------------------------------------------------------------------- |
| Einstieg      | 700 kB  | JS aus `index.html` (`<script src>` + `<link rel="modulepreload">`) |
| Einzelchunk   | 900 kB  | jede emittierte `.js`/`.mjs`-Datei (LiveKit/SFrame bewusst groß)    |
| Web-Testdauer | < 120 s | `pnpm --filter @nexus/web test` (Wanduhr, inkl. Vitest-Start)       |

Größen werden dezimal gerechnet (1 kB = 1000 B), also strenger als KiB. Der
Job gibt zusätzlich eine Tabelle (Chunk, kB, gzip-kB) im Log aus. Lokal:

```powershell
corepack pnpm --filter @nexus/web build
node .github/scripts/bundle-budget.mjs --web-test-seconds 90
```

Ein Budget wird **nicht** stillschweigend angehoben: erst Chunk splitten/lazy
laden oder die Abhängigkeit ersetzen; nur mit Begründung (ADR 0006) ändern.

### Zugänglichkeit (`e2e/a11y.spec.ts`)

`@axe-core/playwright` prüft Login, Chat, Einstellungen (Konto, Sicherheit,
Darstellung) und das Call-Panel auf `serious`/`critical`-Violations — Desktop
und Mobil. Bekannte Befunde stehen begründet in `e2e/a11y-baseline.ts`; der
Test schlägt bei jeder **neuen** Regel-ID fehl (Ziel: keine neuen Befunde).
`moderate`/`minor` sind bewusst nicht Teil des Gates.

```powershell
corepack pnpm exec playwright test e2e/a11y.spec.ts --list   # nur auflisten
corepack pnpm exec playwright test e2e/a11y.spec.ts          # braucht laufende API+Web
```

### i18n-Vollständigkeit (`apps/web/test/i18n.completeness.test.ts`)

Prüft DE/EN-Schlüsselgleichheit, leere Werte, gleiche Platzhalter je Schlüssel,
deutsche Zeichenfolgen in EN-Werten (Heuristik + begründete Allowlist) und dass
die Bereiche Sicherheit/Desktop (und ein etwaiger Wartungsbereich) Schlüssel
haben. Läuft in der normalen Web-Suite mit.

## Lokales Fehlerprotokoll (Support-Bundle)

`apps/web/src/lib/errorBuffer.ts` stellt einen **lokalen** Ringpuffer (max. 100
Einträge) für `window.onerror`/`unhandledrejection` bereit. Es gibt **keinen
Versand** und kein Analytics-SDK; der Export ist ein JSON-Bundle
(`format: "nexus-errorlog"`) mit gekürzten Meldungen und sanierten URLs (ohne
Query/Fragment, damit keine Tokens mitgehen). Die Aufzeichnung ist lokal per
`nexus.errorlog.enabled` schaltbar und standardmäßig **an**; ein Opt-out löscht
den Puffer. Das Modul ist bewusst **nicht** in `main.tsx`/Settings verdrahtet
(kein Produktverhalten geändert) — die UI-Einstellung „Fehlerprotokoll
aufzeichnen" ist ein separater Produkt-Schritt. Siehe ADR 0006 (Teststrategie).

## Voraussetzungen

- Windows mit PowerShell, Node ≥ 22.12, `corepack`/pnpm.
- Docker Desktop mit laufendem Docker-Engine (Postgres, Redis, LiveKit,
  SeaweedFS). Der E2E-Runner startet Storage und Bucket selbst über
  `corepack pnpm infra:storage`; manuell ist nur Docker nötig.
- Für die Integrationstests (Teil von `verify:all`) muss die Testdatenbank
  einmalig existieren; die Migrationen darin erledigt der Harness selbst:

  ```powershell
  docker exec -it nexus-postgres-1 createdb -U nexus nexus_test
  ```

  (`createdb` schlägt fehl, wenn die DB schon existiert – dann ist alles gut.)

- Einmalig die Playwright-Browser installieren:

  ```powershell
  corepack pnpm install
  corepack pnpm exec playwright install chromium
  ```

  Der Lauf nutzt Chrome for Testing im neuen Headless-Modus (Channel `chromium`),
  weil nur dieser `getDisplayMedia` für den Screen-Share-Test zuverlässig
  unterstützt. Falls der Download nicht möglich ist, kann ein System-Browser
  verwendet werden:

  ```powershell
  $env:PLAYWRIGHT_CHANNEL = 'msedge'
  corepack pnpm test:e2e
  ```

  `msedge` muss installiert sein; Der Screen-Share-Test kann damit je nach
  Edge-Version einen sichtbaren Picker benötigen.

- Die **Dev-Server des Nutzers bleiben unangetastet**. E2E nutzt eine eigene
  Instanz:
  - API: `http://localhost:8081`
  - Web: `http://localhost:5174`
  - Datenbank: `nexus_e2e` (wird vor jedem Lauf gelöscht/neu angelegt)
  - Redis: DB 1 (wird vor jedem Lauf geleert)
  - S3: `http://localhost:9000` (SeaweedFS aus dem `storage`-Profil, Bucket
    `nexus-files`)

## Ein Kommando

```powershell
corepack pnpm test:e2e
```

`scripts/e2e.mjs` erledigt alles automatisch:

1. `corepack pnpm infra:up` (Postgres/Redis) und `corepack pnpm infra:rtc`
   (LiveKit bewirbt die Host-LAN-IP als `NODE_IP`).
2. `corepack pnpm infra:storage` startet SeaweedFS (S3 auf Port 9000) und legt
   den privaten Bucket `nexus-files` idempotent an; der Runner wartet
   zusätzlich auf `http://localhost:9000/healthz`.
3. `nexus_e2e` droppen/neu anlegen, Migrationen mit überschriebenem
   `DATABASE_URL` ausführen, Redis-DB 1 leeren.
4. API auf 8081 und Vite auf 5174 als Kindprozesse starten; warten auf
   `/healthz` bzw. HTTP 200. Die API erhält
   `S3_ENDPOINT=http://localhost:9000` und die Dev-S3-Credentials aus
   `services/storage/s3.json`.
5. `playwright test` ausführen, Exit-Code durchreichen.
6. Prozessbäume zuverlässig beenden (Windows: `taskkill /PID … /T /F`) – auch
   bei Fehlern, Abbruch (Ctrl+C) und Timeouts.

Die Server-Logs liegen nach dem Lauf unter
`%TEMP%\nexus-e2e-<timestamp>\{api,web}.log`. Bei einem Fehlschlag werden die
letzten Zeilen automatisch auf der Konsole ausgegeben.

Optionale Umgebungsvariablen:

| Variable                 | Default                    | Zweck                            |
| ------------------------ | -------------------------- | -------------------------------- |
| `E2E_DATABASE`           | `nexus_e2e`                | Name der Wegwerf-Datenbank       |
| `E2E_DATABASE_URL`       | abgeleitet                 | Explizite DB-URL                 |
| `E2E_REDIS_URL`          | `redis://localhost:6379/1` | Isolierte Redis-DB               |
| `E2E_POSTGRES_CONTAINER` | `nexus-postgres-1`         | Container für DB-Reset/DB-Checks |
| `E2E_REDIS_CONTAINER`    | `nexus-redis-1`            | Container für `FLUSHDB`          |
| `E2E_S3_URL`             | `http://localhost:9000`    | S3-Endpoint (SeaweedFS)          |
| `PLAYWRIGHT_CHANNEL`     | `chromium`                 | Browser-Channel (z. B. `msedge`) |

## Was automatisiert ist

Jeder Test öffnet **zwei Browser-Kontexte** (zwei Nutzer, getrennte Cookies,
localStorage und IndexedDB) im selben Chromium-Browser.

### `e2e/chat.spec.ts`

- Registrierung zweier Nutzer mit zufälligen Handles (`e2etest…`), Passwort und
  Anzeigename.
- E2EE-Ersteinrichtung beider Nutzer (Passphrase ≥ 12 Zeichen) inklusive
  Argon2id-Ableitung, Salt-Persistenz und **Key-Upload**; der Test wartet, bis
  die Chat-Shell erst nach erfolgreichem `bootstrap()` erscheint.
- Nutzer A legt eine DM mit B an und sendet eine Nachricht.
- B erhält die DM per WebSocket-Push, öffnet sie und sieht den **entschlüsselten**
  Klartext.
- DB-Gegenprobe: `message_envelopes` enthält mindestens ein Envelope, aber
  weder im Ciphertext noch im Header den Klartext.
- Antwort von B nach A bestätigt den bidirektionalen Ratchet.

### `e2e/call.spec.ts`

- Beide Nutzer öffnen dieselbe DM und starten per `📞` (`call-start`) einen Call.
- Beide Overlays erscheinen, beide sehen **2 Teilnehmer** (lokal + remote) und
  den Status **„Im Gespräch“**; die Dauer läuft weiter.
- **SFrame-Media-E2EE**: Beide Seiten zeigen das Badge `call-sframe`
  („🔒 E2EE (SFrame)“) und den Hinweis „Medien sind Ende-zu-Ende-verschlüsselt
  (SFrame); der SFU sieht nur Chiffrat“. Der Call-Key wird vor dem Beitritt über
  eine E2EE-`control`-Nachricht ausgehandelt; die SFrame-Worker ver- und
  entschlüsseln die Media-Frames im Client.
- **Agreement-Mechanismus**: Deterministischer **Owner-Rang** aus den
  lexikografisch sortierten User-IDs; jeder Teilnehmer wartet
  `Rang × 1,5 s` auf den Key eines niedrigeren Rangs, bevor er selbst einen
  erzeugt (**Rank-Wait**). Der Key-Owner **re-broadcastet** den bestehenden Key
  beim Join eines Neulings (**Owner-Broadcast**, kein Key-Change); findet der
  Neuling keinen Owner-Key, erzeugt er nach dem Rank-Wait selbst einen.
- **Rekey-Election bei Leave**: Verlässt der Key-Owner den Call, wird die
  Election unter den **aktuellen Call-Teilnehmern** neu berechnet. Nur der
  niedrigste verbliebene Rang erzeugt den neuen Key (Rotation+1); höhere Ränge
  warten und adoptieren ihn. Damit entstehen keine zwei parallelen
  Rotationskandidaten.
- **Key-Ring-Grace**: Der `RotationKeyProvider` hält `keyringSize: 16` Slots;
  der Slot ist `rotation mod 16`. Beim Rekey wird der neue Key in seinen Slot
  gelegt, ohne den alten Slot zu überschreiben. In-Flight-Frames mit dem alten
  Rotationsindex bleiben damit entschlüsselbar (kein Decryption-Fenster).
- **Key-Agreement**: `call-key-fp` („Key xxxxxxxx“, SHA-256-Kurzform) wird bei
  Alice und Bob bis zu **5 s gepollt** und muss **identisch** sein. Bei
  Abweichung/Timeout nennt die Assertion beide Werte.
- **Screen-Share verschlüsselt**: Nach dem Teilen ist `call-screen-encrypted`
  bei Alice `true` (lokale Screen-Publication ist SFrame-verschlüsselt); erst
  danach wird Bobs `remote-screen`-Video geprüft.
- **Kein sichtbarer Call-Key-Event**: Vor dem Call wird eine normale Nachricht
  gesendet und die sichtbare Nachrichtenzahl gezählt. Während des aktiven Calls
  (nach der Key-Aushandlung) und nach dem Verlassen bleibt die Zahl konstant –
  die `control`-Message erscheint nicht im Chat.
- Remote-Audio: verstecktes `<audio>` unter `[data-nexus-call-audio]` ist
  vorhanden, hat ein `srcObject` und spielt (`paused === false`,
  `readyState ≥ 2`).
- **Mute**: `call-mute` wechselt von „Mikrofon an“ zu „Stumm“.
- **Screen-Share**: A klickt `call-share-text` (Fake-Display-Capture), B sieht
  das `remote-screen`-Video mit `videoWidth > 0`. `call-share-stop` beendet die
  Übertragung, das Remote-Video verschwindet.
- **Verlassen**: A verlässt; Bs Teilnehmerzahl sinkt von 2 auf 1. Danach
  verlässt B ebenfalls.

Damit sind Signaling (Token/Room-Join), SFrame-Key-Aushandlung, ICE über die
beworbene Host-LAN-IP, Teilnehmer-Sync, Mute-Signaling sowie
Screen-Share-Publish und -Preview abgedeckt.

### `e2e/call-late-join.spec.ts`

- Drei Nutzer (Alice, Bob, Carol) registrieren und eine **Gruppe** mit allen
  drei Handles anlegen (`createGroup`); alle drei öffnen die Gruppe.
- Alice + Bob starten den Call: 2 Teilnehmer und `call-sframe` auf beiden
  Seiten.
- Nach **> 10 s Join-Grace** startet Carol den Call. Erwartet werden
  3 Teilnehmer auf allen drei Seiten.
- **Agreement nach Rekey**: `call-key-fp` wird bei Alice, Bob und Carol
  ausgelesen und bis zu **10 s gepollt**, bis alle drei identisch sind. Das ist
  bewusst tolerant gegenüber der Sender-Key-Distribution und dem Rank-Wait/
  Owner-Broadcast nach dem Rekey; die Gleichheit selbst bleibt harte Assertion.
  Bei Timeout enthält die Fehlermeldung alle drei Werte.
- Erst danach wird `call-sframe` auf allen drei Seiten geprüft → die
  SFrame-Key-Aushandlung/Rekey funktioniert auch für späte Teilnehmer.
- Audio nach dem Rekey: Alice/Bob haben je 2 Remote-Audio-Elemente (Bob/Carol
  bzw. Alice/Carol), Carol ebenfalls 2.
- Carol teilt den Bildschirm (Fake-Capture); `call-screen-encrypted` ist bei
  Carol `true`. Danach sehen Alice und Bob `remote-screen` mit
  `videoWidth > 0` → der Rekey-Medienpfad liefert verschlüsseltes Video.
- Carol verlässt: Verbleibende sehen 2 Teilnehmer, `call-sframe` bleibt
  sichtbar (Leave-Rekey), Carols Remote-Video und ihr Audio verschwinden.
- Damit ist neben dem normalen Call auch der **Late-Join-/Rekey-Pfad** mit
  Audio und Video abgedeckt.

### `e2e/call-owner-leave.spec.ts`

- Vier Nutzer (Alice, Bob, Carol, Dave) registrieren und eine **Gruppe mit allen
  vier** anlegen; alle öffnen sie.
- Alice/Bob/Carol starten den Call: 3 Teilnehmer, `call-sframe` auf allen,
  FP-Agreement.
- **Owner-Ermittlung**: niedrigste User-ID unter den Call-Teilnehmern, direkt
  aus der E2E-DB gelesen (`select id from users where handle = …`). Der Owner
  startet den Call mit einem weiteren Mitglied, damit er tatsächlich den
  ersten Key erzeugt (ein reiner Late-Join übernimmt den bestehenden Key ohne
  Rotation und wäre nicht der Key-Owner).
- Der Owner verlässt den Call. Die beiden Verbliebenen warten auf
  2 Teilnehmer, einen **neuen `call-key-fp`** (Rotation, `notEqualTo` dem alten
  Key) und weiterhin sichtbares `call-sframe`. Die **Rekey-Election** unter den
  verbliebenen Call-Teilnehmern sorgt dafür, dass nur der niedrigste Rang den
  neuen Key erzeugt und der andere ihn adoptiert. Browser-Konsolen werden auf
  `InvalidKey`/`Decryption failed` geprüft: **0 Fehler** – der Key-Ring
  (`RotationKeyProvider`, Index = `rotation mod 16`) hält die vorherigen
  Rotationsslots, sodass In-Flight-Frames des alten Keys weiter entschlüsselt
  werden. Die Assertion ist strikt (kein Toleranzfenster).
- **Identity-Normalisierung**: Der Call-Key-Owner ist eine User-UUID, LiveKit
  liefert als Participant-Identity aber `${userId}:${deviceId}`. Der
  Leave-Handler vergleicht deshalb über `identityBelongsToUser(...)` (User-Teil
  vor dem Doppelpunkt) und löst nur beim Verlassen des echten Key-Owners einen
  Rekey aus.
- **Dave joint spät** in den bereits rotierten Call: 3 Teilnehmer,
  FP-Agreement aller drei (Poll 10 s), `call-sframe` auf allen.
- Ein Verbliebener teilt den Bildschirm; die anderen zwei sehen `remote-screen`
  mit `videoWidth > 0` – Medienpfad bleibt nach Rotation und Late-Join intakt.

Damit ist auch **Owner-Leave/Revoke mit anschließender Key-Rotation** und ein
weiterer Late-Join nach der Rotation abgedeckt.

### `e2e/keybackup.spec.ts`

- Zwei Nutzer (Alice, Bob), DM mit Alice→Bob-Nachricht und Bobs Antwort,
  zusätzlich eine Gruppe mit Nachricht.
- Alice erstellt in **Einstellungen → Chat-Schlüssel → „Sicherung &
  Geräte-Umzug“** ein Backup (`e2ee-backup-create`) mit einer
  **Backup-Passphrase** (min. 12 Zeichen, unabhängig von der E2EE-Passphrase).
  Der Download `nexus-keybackup-*.json` wird per Playwright abgefangen; geprüft
  wird nur der Header `format: "nexus-keybackup"`, `data` bleibt Chiffrat.
- **Gerät B**: frischer Browser-Context, Login als Alice, E2EE-**Setup mit
  anderer Geräte-Passphrase**. Die **Install-ID** des Profils ist neu
  (`x-nexus-device-install` → `devices.install_id`), daher entsteht ein
  **eigenes Gerät**; in Einstellungen → **Geräte** sind A und B sichtbar
  (assertet: 2 Geräte). Im Verlauf ist der alte Klartext nicht lesbar
  (fehlt oder „Nachricht kann nicht entschlüsselt werden“).
- **Negativ**: Import mit falscher Backup-Passphrase → sichtbarer Fehler,
  `imported` bleibt 0/aus.
- **Restore**: Datei + korrekte Backup-Passphrase → `e2ee-backup-result` zeigt
  `imported > 0`; `e2ee-backup-reload`, danach sind DM-Nachricht, Bobs Antwort
  und die Gruppennachricht auf Gerät B lesbar.
- **Neu senden nach Restore**: Alice auf Gerät B sendet `nach dem Umzug …` an
  Bob; Bob (Gerät A) liest den Klartext (Poll 15 s) – das belegt die frische
  X3DH-/**Prekey-Session**. Bob antwortet `antwort nach umzug …`, Gerät B liest
  die Antwort; zusätzlich sendet Gerät B eine Gruppennachricht, die Bob sieht.
  Importierte Ratchet-Sessions sind dafür nicht nötig (Backup enthält keine
  `session/*`).
- Unhandled Page-Errors werden gesammelt und assertet (Decryption-Fehler auf
  fremden Geräte-Keys sind vor dem Restore erwartbar und werden nicht als
  Konsolenfehler-Assertion gewertet).
- **Integrationstests**: `apps/api/test/integration/device-install.integration.test.ts`
  und `multi-device.integration.test.ts` decken Install-ID/Geräteanlage und
  Multi-Device-Sessions serverseitig ab.

### Desync-Schutz (Geräte)

Nach einem Session-Expiry/Revoke wird **kein `bootstrap()`-Key-Upload unter der
alten Device-ID** mehr ausgeführt. Das Gerät wird verworfen und muss sich neu
anmelden; mit derselben Install-ID entsteht dabei kein Duplikat, eine neue
Install-ID ergibt ein neues Gerät. Den Pfad decken Unit-/Integrationstests ab
(Web-Desync-Tests, `device-install`/`multi-device`); der Browser-E2E prüft die
Gerätezahl nach Login/Re-Login im Key-Backup-Szenario.

### Prod-Env/Compose-Check

Vor einem Release die Produktionskonfiguration prüfen:

```powershell
corepack pnpm deploy:check --env-file <prod.env>
docker compose --env-file <prod.env> -f infra/docker-compose.prod.yml config --quiet
```

`deploy:check` validiert Domains, DB-/Redis-Passwörter (≠ Dev-Default, ≥16,
URL-sicher), JWKs, `SECRETS_ENCRYPTION_KEY` (32 B base64), LiveKit-/S3-Secrets,
`PUBLIC_API_URL`/`LIVEKIT_URL` (https/wss als reine Origin) und das
`__Host-`-Cookie (kein `SESSION_COOKIE_DOMAIN`). Das Compose-Config muss
fehlerfrei rendern; veröffentlicht werden nur 80/443/tcp, 7881/tcp,
50000–50100/udp, 3478/udp und 50101–50200/udp — keine Postgres-/Redis-/S3-Ports.
Alle Services setzen `no-new-privileges`; die API läuft im Image als non-root
(`USER nexus`). Details: `docs/DEPLOYMENT.md`, `docs/RELEASE.md`.

### Agreement-Diagnose bei Rot

Die Assertion-Message nennt die Fingerprint-/Screen-Werte. Auswertung:

| Befund                                                    | Verdacht                                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Fingerprints unterschiedlich                              | Key-Store/Aushandlung (control, Epoch, Rank-Wait)                                                      |
| Alter FP nach Owner-Leave                                 | Rotation/Revoke greift nicht (Owner-Cleanup, Rekey)                                                    |
| Decryption-Fehler bei/nach Owner-Leave                    | Key-Ring/Grace defekt (Rotation-Index, In-Flight)                                                      |
| Backup auf A, Restore B: Verlauf fehlt                    | Key-Backup/Restore, Geräteidentität, falsche Passphrase                                                |
| Zweites Gerät = neue Install-ID                           | Eigenes `devices`-Row; Restore + neu senden → Bob liest (Prekey)                                       |
| Restore B → neu senden → Bob liest nicht                  | Prekey-/X3DH-Session auf neuem Gerät (keine importierten Ratchet-Sessions)                             |
| Revoke/Session-Expired → Bootstrap unter alter Device-ID  | Desync-Schutz: Gerät verwerfen, neu anmelden                                                           |
| Prod-Env/Compose ungültig                                 | `deploy:check`/Compose-Config; siehe `docs/DEPLOYMENT.md`, `docs/RELEASE.md`                           |
| Manager/Setup nicht healthy                               | `nexus-setup status`, Bundle/Exposure; siehe `docs/DEPLOYMENT.md`                                      |
| LAN `/rtc` kein 101 / Exposure falsch                     | Caddy/LiveKit-Runtime, Token/WS, Ports; siehe `docs/DEPLOYMENT.md`                                     |
| Native: RTC 17881 offen / UI hängt bei „Server-Umgebung"  | LiveKit RTC-Bind/Firewall; `probe`-Kindprozesse ohne `CREATE_NO_WINDOW`/Timeout; `docs/NATIVE-LITE.md` |
| Admin-API 401/200 oder Registrierung falsch               | `NEXUS_MANAGER_TOKEN`, Admin-Routen, Settings; `docs/DEPLOYMENT.md`                                    |
| Deaktivierung: Login nicht 403 / Sessions bleiben         | `isDisabled`, Session-Revoke im Admin-Service                                                          |
| Backup/Restore: Marker bleibt / Health rot                | Manifest/ACL/pg_restore, Pre-Restore-Backup; `docs/RELEASE.md`                                         |
| Update/Rollback: Version/Health falsch                    | Update-Feed/Apply/Rollback (Rust/UI); `docs/RELEASE.md`                                                |
| Firewall-Status fehlt                                     | `firewallStatus` ohne UAC, Regelsets je Modus; `docs/DEPLOYMENT.md`                                    |
| Tailscale: `0.0.0.0`/7880/TURN offen oder `/rtc` ohne 401 | `tailscale.host/ip`, Compose-Override, Caddy/LiveKit, Zertifikat; `docs/DEPLOYMENT.md`                 |
| Tailscale bindet LAN/Public/0.0.0.0 ohne Override         | `validate_bind_ip` (100.64.0.0/10), `allowNonTailscaleIp` nur Tests/Dev; `docs/DEPLOYMENT.md`          |
| Release ohne Public Key prüft Updates trotzdem            | `NEXUS_UPDATE_PUBLIC_KEY` per `option_env!` einbetten; Runtime-Env im Release ignorieren               |
| Update-Signatur fehlt/ungültig oder Apply trotzdem frei   | `NEXUS_UPDATE_PUBLIC_KEY` (Build), Signatur-Payload, `allowUnsignedUpdates`; `docs/RELEASE.md`         |
| Zweiter Manager-Start öffnet ein zweites Fenster          | `tauri-plugin-single-instance`, Fokus/Unminimize im Callback                                           |
| Owner-Leave ohne Rekey bei `userId:deviceId`              | Identity-Normalisierung (`identityBelongsToUser`)                                                      |
| Fingerprints gleich, `call-screen-encrypted` false        | Track/Manager (Screen-Publication nicht verschlüsselt)                                                 |
| Fingerprints gleich, `true`, `videoWidth` 0               | SFrame-Worker/Frame-Pfad (Entschlüsselung/Decode)                                                      |

### `e2e/files.spec.ts`

- Zwei Nutzer, DM, dann eine **64-KB-Binärdatei** mit eindeutigem
  Klartext-Marker über `message-attach-input` (`setInputFiles`) senden.
- Beide sehen die Anhang-Karte mit Dateiname und **„64 KB“**.
- Bob lädt über den UI-Button „Download“ herunter (`page.waitForEvent('download')`).
  Die heruntergeladenen Bytes werden mit dem Original verglichen
  (`Buffer.equals`, exakt 65 536 Byte).
- **Server-Gegenprobe**: Der Test schneidet die vom UI genutzte Antwort
  `GET /api/v1/attachments/<id>/urls` mit, ruft die **presigned GET-URLs ohne
  Client-Entschlüsselung** ab und prüft die gespeicherten Chunks:
  - der Klartext-Marker kommt **nicht** vor (`indexOf(marker) === -1`),
  - die Objekt-Bytes sind **nicht** identisch mit der Originaldatei,
  - sie sind wegen AEAD-Overhead **größer** als der Klartext.
- Damit ist sowohl der E2EE-Dateipfad (Chunking, Upload, Download, Entschlüsselung)
  als auch die Serverseite (nur Ciphertext im Objektspeicher) abgedeckt.

### `e2e/reload.spec.ts`

- Zwei Nutzer, DM, Alice sendet eine Nachricht.
- Bob **reloadet** die Seite: Die E2EE-Sitzung ist gesperrt, der Unlock-Screen
  erscheint. Bob entsperrt über `e2ee-passphrase` + `e2ee-submit`.
- Nach dem Entsperren öffnet Bob die DM wieder; die Nachricht ist sichtbar und
  erscheint **genau einmal** (kein Duplikat).
- Bob antwortet, dann reloadet und entsperrt Alice. Beide Nachrichten sind im
  Verlauf je **genau einmal** vorhanden.
- Geprüft wird damit: HttpOnly-Refresh-Cookie, IndexedDB-Key-Store,
  Salt-Persistenz, erneute Entschlüsselung und Message-Sync nach Reload.

### Browser-Flags

`playwright.config.ts` setzt:

```text
--use-fake-ui-for-media-stream
--use-fake-device-for-media-stream
--auto-select-desktop-capture-source=Entire screen
--enable-usermedia-screen-capturing
--autoplay-policy=no-user-gesture-required
```

Fake-Mikrofon und Fake-Display-Capture ersetzen echte Geräte und den nativen
Screen-Picker. Der Screen-Share-Test läuft auf dieser Maschine **headless** im
neuen Chromium-Headless-Modus. Sollte eine Chromium-Version `getDisplayMedia`
headless verweigern, kann `e2e/call.spec.ts` mit `test.use({ headless: false })`
headed laufen; das ist auf dieser Maschine erlaubt (dann erscheint ein
Browserfenster).

## Was **nicht** automatisiert ist

- **Echtes Mikrofon/Audio-Hardware**: Fake-Gerät liefert einen synthetischen
  Track. Pegel, Rauschunterdrückung (RNNoise) und Gerätewechsel werden nicht
  akustisch bewertet.
- **Nativer Screen-/Fenster-Picker**: Die Auswahl „Entire screen“ wird per Flag
  erzwungen. Fenster-/Tab-Auswahl, Systemaudio-Freigabe und Berechtigungsdialoge
  des Betriebssystems sind nicht abgedeckt.
- **Tauri/WebView2-Desktop-App**: E2E testet die Web-App im Chromium-Browser,
  nicht das Desktop-Fenster, dessen WebView2-Berechtigungen oder Auto-Update.
- **Echte Netzwerk-Hardware**: Kein WLAN-Wechsel, kein Sleep/Resume, kein
  restriktives NAT/TURN-Szenario. Getestet wird der lokale Docker-SFU mit
  Host-LAN-IP.
- **Passkeys/WebAuthn, TOTP** und Mehrgeräte-Sync (mehr als zwei Geräte pro
  Nutzer) haben eigene Unit-/Integrationstests, sind aber nicht Teil des
  Browser-E2E.
- **Storage-Ausfall**: Ein absichtlich gestoppter S3-Speicher wird nicht
  getestet (zu invasiv für den gemeinsamen Container); die Fehlerpfade sind
  durch Frontend-Unit-Tests abgedeckt.
- **SFrame-Kryptographie im Detail**: Der E2E prüft Badge, Key-Aushandlung,
  Late-Join-Rekey, konstante Chat-Nachrichtenzahl und funktionierende
  Audio-/Video-Wiedergabe. Es wird kein Netzwerk-Mitschnitt (PCAP) des SFU
  ausgewertet, um Chiffrat auf Paketebene zu beweisen; die Aussage „SFU sieht
  nur Chiffrat“ folgt aus der SFrame-Implementierung (Worker verschlüsselt vor
  dem Publish).
- **Visuelle Regression**: Es gibt keine Screenshot-Baselines; Screenshots/
  Videos/Traces entstehen nur bei Fehlschlägen.

## Manuelle Rest-Checkliste

Vor einem Release zusätzlich einmal von Hand prüfen:

1. **Echtes Mikrofon**: Call mit zwei echten Geräten/Browsern, sprechen, Pegel
   und RNNoise prüfen, Mikrofon wechseln.
2. **Nativer Screen-Picker**: „Text“ und „Bewegung“ starten, Fenster vs.
   gesamter Bildschirm wählen, Systemaudio bestätigen/ablehnen.
3. **Desktop-App**: Tauri/WebView2-Fenster öffnen, Call und Screen-Share aus der
   App heraus, Berechtigungsdialoge des Systems.
4. **Netzwerk**: Anderes Gerät im LAN als Gegenstelle, WLAN-Wechsel während
   eines Calls, Reconnect-Verhalten.
5. **Persistenz auf echtem Gerät**: Browser vollständig schließen und neu
   starten (nicht nur Reload) → „Chat entsperren“ mit derselben Passphrase;
   danach Verlauf und Schlüssel prüfen.
6. **Zwei echte Geräte**: Nachricht von Gerät A an Gerät B (Multi-Device-
   Envelopes), Lesebestätigungen und Präsenz.

## Fehlerbehebung

- **„Port 8081/5174 belegt“**: Alten E2E-Lauf beenden. Der Orchestrator räumt
  normalerweise selbst auf; nach einem harten Absturz ggf.
  `Get-NetTCPConnection -LocalPort 8081,5174` prüfen.
- **„Sprachserver nicht erreichbar“**: `corepack pnpm infra:rtc` erneut
  ausführen. LiveKit muss die aktuelle Host-LAN-IP bewerben; nach DHCP-/WLAN-
  Wechsel ändert sich diese.
- **Postgres/Redis nicht bereit**: `corepack pnpm infra:up`, dann
  `docker ps` prüfen.
- **S3/Storage nicht bereit**: `corepack pnpm infra:storage` ausführen und
  `http://localhost:9000/healthz` prüfen. Port 9000 muss frei sein; ein alter
  manueller SeaweedFS-Container blockiert das Compose-Profil.
- **Chromium fehlt**: `corepack pnpm exec playwright install chromium` oder
  `PLAYWRIGHT_CHANNEL=msedge` verwenden.
- **Argon2id ist langsam**: Das ist erwartet (64 MiB, Time-Cost 3 pro Hash,
  zusätzlich im Browser für die E2EE-Passphrase). Die Timeouts sind großzügig;
  nicht auf Retries ausweichen, sondern die Ursache beheben.

## Wartung & Retention (Ops-Skripte)

Die Langzeit-Aufgaben sind über vier Ebenen abgesichert:

| Test | Datei | Was geprüft wird |
| --- | --- | --- |
| GFS-Auswahl (PowerShell) | `apps/manager/test/retention.test.ts` | Lädt `retention.ps1 -FunctionsOnly`: 7/4/12-Buckets, „neueste pro Tag", Wochenanfang Montag, Off-site `keep` + Monatsarchiv, leere Eingaben und **Parität zur Rust-Implementierung** |
| GFS-Auswahl (Rust) | `src-tauri/src/backup.rs` (`gfs_selection`) | Dieselben Regeln nativ, inkl. Fremdordner-Schutz und `keep=0` |
| Dry-Run real | `apps/manager/test/ops-dryrun.test.ts` | Startet `retention.ps1`, `db-maintenance.ps1`, `storage-report.ps1` mit `-DryRun` im Temp-Ordner: Exit 0, Log-Einträge, **keine Löschung**, kein Bericht geschrieben |
| Wartungskarte (UI) | `src/components/MaintenancePanel.test.tsx`, `src/lib/maintenance.test.ts` | Zustände (ok/warn/kritisch/idle), DR-Dauer, Dry-Run-Weitergabe, Fehler, Task-Nachziehen |
| Log-Parsing (DR-Zeit) | `src-tauri/src/maintenance.rs` | Dauer aus `restore-drill.log`, Fehler-/Dry-Run-Ergebnisse, echte Logform bei der Ignore-Suite (`--ignored`) |

Manuell (ohne Löschen) prüfen:

```powershell
powershell -File scripts/ops/retention.ps1 -DryRun
powershell -File scripts/ops/db-maintenance.ps1 -DryRun
powershell -File scripts/ops/storage-report.ps1 -DryRun
```

PowerShell-Syntaxcheck (vor dem Kopieren nach `C:\ProgramData\Nexus`):

```powershell
$errs = $null
[System.Management.Automation.Language.Parser]::ParseFile(
  'scripts/ops/retention.ps1', [ref]$null, [ref]$errs
) | Out-Null
$errs.Count   # muss 0 sein
```

## Selektor-Konventionen

Bevorzugt werden Rollen/Texte (deutsch) und die vereinbarten TestIDs:

`conversation-create`, `conversation-dm`, `conversation-handles`,
`conversation-submit`, `message-input`, `message-send`, `message-attach-input`,
`e2ee-passphrase`, `e2ee-submit`, `call-start`, `call-overlay`, `call-sframe`,
`call-key-fp`, `call-screen-encrypted`, `call-participants`, `participant`,
`call-mute`, `call-share-text`, `call-share-stop`, `remote-screen`,
`call-leave`.

Fehlt eine TestID, wird sie im Frontend ergänzt – nicht per fragiler
CSS-/Klassen-Selektoren umgangen.
