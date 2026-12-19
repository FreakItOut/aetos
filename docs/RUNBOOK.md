# Nexus – Betriebs-Runbook

Kurzreferenz für den self-hosted Windows-Server. Alle Pfade beziehen sich auf
`C:\ProgramData\Nexus`, die CLI auf
`%LOCALAPPDATA%\Aetos Control Center\nexus-setup.exe` (im Folgenden `nexus-setup`).

## 1. Tägliche Checks

| Was | Wie |
|---|---|
| Erreichbarkeit | `curl.exe -sk -o NUL -w "%{http_code}" https://chat.example.com:8443/readyz` → `200` |
| Manager | Startmenü → „Aetos Control Center“ → Dashboard/Systemzustand |
| Logs | `native\logs\api.log`, `caddy.log`, `livekit.log`, `watchdog.log` |
| Desktop-Flag | Existiert `Nexus-Server-Status.txt` auf dem Desktop, liegt eine Störung vor |

## 2. Start / Stopp / Neustart

```powershell
$setup = "$env:LOCALAPPDATA\Aetos Control Center\nexus-setup.exe"
& $setup --dir C:\ProgramData\Nexus native-status
& $setup --dir C:\ProgramData\Nexus native-stop
Start-ScheduledTask -TaskName 'Nexus Native Autostart'
```

Der Autostart-Task läuft über `autostart-wrapper.ps1`: Er wartet bis zu 3 Minuten
auf Tailscale (`BackendState=Running` + Tailnet-IP) und startet erst dann den Stack.
Ist Tailscale nicht bereit, wird das Desktop-Flag geschrieben und der Start
abgebrochen – kein halb gestarteter Server.

## 3. Tailscale

```powershell
& 'C:\Program Files\Tailscale\tailscale.exe' status
& 'C:\Program Files\Tailscale\tailscale.exe' up
```

- Key-Expiry ist deaktiviert; bei `NeedsLogin` neu anmelden.
- Nach jedem Tailscale-Update/Neustart den Dienst nicht unnötig neu starten.
- Handy-Anrufe funktionieren **im WLAN**; ohne optionales Tailnet-TURN (siehe
  [TURN-TAILNET.md](TURN-TAILNET.md)) nur dort. Fern-Anrufe über den Windows-Client
  (im Tailnet) bzw. mit Tailscale-App auf dem Handy und Tailnet-TURN.

## 4. TLS-Zertifikat

- Task `Nexus Native Cert Renew` läuft **wöchentlich (Mo 04:10)** und erneuert nur,
  wenn weniger als 25 Tage Restlaufzeit bestehen (kein unnötiger Neustart).
- Manuell:

```powershell
& "$env:LOCALAPPDATA\Aetos Control Center\nexus-setup.exe" --dir C:\ProgramData\Nexus tailscale-cert
```

- Danach Stack neu starten (macht der Task automatisch) und `readyz` prüfen.
- Aktuelles Zertifikat: `native\..\certs\cert.pem`, Ablauf über den Manager
  (Systemzustand) oder `openssl x509 -in cert.pem -noout -enddate`.

## 5. Backups

### Lokal (täglich 03:00)

```powershell
& $setup --dir C:\ProgramData\Nexus backup-create
& $setup --dir C:\ProgramData\Nexus backup-list
& $setup --dir C:\ProgramData\Nexus backup-prune --keep 7
```

Ablage: `native\backups\<UTC-Zeitstempel>\` mit `db.dump`, `config.tar.gz`,
`seaweed.tar.gz`, `manifest.json`, `config-manifest/`.

Der **geplante** Lauf hält nicht nur die neuesten `keep` Sicherungen, sondern
wendet die GFS-Regel (7 täglich / 4 wöchentlich / 12 monatlich) an; Details in
Abschnitt 19. `backup-prune` bleibt der manuelle Notausgang mit fester Anzahl.

### Off-site (täglich 03:30, verschlüsselt)

Task `Nexus Native Offsite Backup` → `offsite-backup.ps1`:

1. neuestes lokales Backup als `tar.gz` packen,
2. mit AES-256-CBC/PBKDF2 (200k Iterationen) verschlüsseln,
3. entschlüsseln und Archiv testen,
4. als `nexus-<stamp>.tar.gz.enc` + `.sha256` nach `D:\Nexus-Backups` legen,
5. alte Archive gemäß `keep` (Default 14) löschen.

Konfiguration: `offsite.json`. Passwort: `offsite-passphrase.txt` – **ausdrucken
oder offline verwahren**. Ohne dieses Passwort ist das Off-site-Backup wertlos.

### Zweite Kopie (Spiegel)

Task `Nexus Native Offsite Mirror` (täglich 03:45) kopiert das neueste
verschlüsselte Archiv nach `offsite-mirror.json` → `target` (z. B. USB/NAS/
OneDrive-Ordner) und verifiziert die Kopie per SHA256. Standard ist
**deaktiviert** (`enabled: false`); Ziel eintragen und aktivieren, danach
`offsite-mirror.ps1 -Force` testen. Aufbewahrung über `keep` (Default 6).

### Wiederherstellen

```powershell
# Off-site entschlüsseln
& 'C:\Program Files\FireDaemon OpenSSL 3\bin\openssl.exe' enc -d -aes-256-cbc -pbkdf2 -iter 200000 `
  -in D:\Nexus-Backups\nexus-20261203T080921Z.tar.gz.enc `
  -out $env:TEMP\restore.tar.gz -pass file:C:\ProgramData\Nexus\offsite-passphrase.txt

# lokales Backup einspielen
& $setup --dir C:\ProgramData\Nexus backup-restore --id 20261203T080921Z
```

Vor jedem Restore entsteht automatisch ein Pre-Restore-Backup. Restore-Drill
zuletzt erfolgreich am 03.12.2026 (seit dem erweiterten Drill: echte
Wiederherstellung in eine Temp-DB, siehe Abschnitt 11).

## 6. Alarmierung

`alert.ps1` meldet Störungen aus Watchdog, Zertifikatserneuerung und Off-site-Backup.
Standard ist **lokal** (Log + Windows-Ereignisprotokoll + Desktop-Flag).

Für Push-Alarme `alert.json` ausfüllen:

```json
{
  "enabled": true,
  "ntfyUrl": "https://ntfy.sh",
  "ntfyTopic": "nexus-<zufall>",
  "webhookUrl": "",
  "throttleMinutes": 30
}
```

- ntfy: App auf dem Handy abonnieren, Topic geheim halten.
- Webhook: beliebiger JSON-Endpunkt (`{title,message,level,host,tag}`).
- Gleiche Meldung wird max. einmal pro `throttleMinutes` gesendet.
- Test: `powershell -File C:\ProgramData\Nexus\alert.ps1 -Title Test -Message Hallo -Level info`

## 7. Watchdog

Alle Nexus-Tasks laufen über `run-hidden.vbs` (`wscript.exe //B`), damit kein
Konsolenfenster aufblitzt. Nach einem Manager-Update/Neuinstall der Tasks
`hide-tasks.ps1` elevated ausführen.

- Task alle 5 Minuten, Log `watchdog.log`, Neustart-Drossel 10 Minuten.
- Prüft Tailscale-Status, `readyz`, Autostart-Lauf; startet den Stack bei Bedarf neu.
- Schreibt/entfernt das Desktop-Flag und löst Alarme aus.
- Zusätzliche Betriebsprüfungen (unabhängig von Tailscale/`readyz`, jede
  Meldung höchstens einmal pro Lauf und über `alert.ps1` gedrosselt):

  | Prüfung | Schwelle | Quelle |
  |---|---|---|
  | Freier Speicher `C:` | < 10 GB **oder** < 8 % | `Get-CimInstance Win32_LogicalDisk` |
  | Alter des neuesten lokalen Backups | > 36 h (bzw. kein Backup) | `native\backups` |
  | TLS-Zertifikat | < 20 Tage Restlaufzeit | `certs\cert.pem`, `openssl enddate`, Fallback `certutil` |
  | Fehlgeschlagene Logins | > 20 `user.login_failed` in 15 min | `audit_log` via `psql` (Port 55432) |

  Ist die Datenbank für die Login-Prüfung nicht erreichbar, wird nur ein Hinweis
  ins `watchdog.log` geschrieben – der Watchdog stürzt nicht ab und startet
  deshalb nichts neu.

## 8. Firewall / HTTP3

- Regeln: `Get-NetFirewallRule -DisplayName 'Nexus Native*'`.
- TCP **und UDP 8443** müssen erlaubt sein (UDP = HTTP/3/QUIC).
  Fehlt UDP, laden Browser teils mit Timeouts; dann entweder Regel anwenden oder
  HTTP/3 in Caddy deaktivieren.
- Medienports nur aus Tailnet (`100.64.0.0/10`) und LAN (`192.168.1.0/24`).

## 9. Updates

```powershell
& $setup --dir C:\ProgramData\Nexus update-check
& $setup --dir C:\ProgramData\Nexus update-apply
& $setup --dir C:\ProgramData\Nexus update-rollback
```

**App-Updates (signiert):** Control Center und Desktop-Client prüfen den
jeweiligen GitHub-Feed (`latest.json` / `latest-client.json` unter
`https://github.com/FreakItOut/aetos/releases/latest/download/`, Ed25519,
Pubkey eingebettet). Das Control Center zeigt beim Start ein Banner, wenn ein
Update verfügbar ist („Details“ führt zur Update-Karte, wo auch manuell
„Nach App-Update suchen“ geht). Der Client hat die manuelle Suche in den
Einstellungen. Installation immer erst nach Bestätigung mit Neustart – kein
stilles Apply. Server-Bundle-Updates laufen weiter über
`update-check`/`update-apply`.

Kein Code-Signing: Installer manuell aus `Desktop\Aetos-Apps` installieren,
immer `SHA256SUMS.txt` prüfen:

```powershell
Get-FileHash .\Aetos-Client-Setup.exe -Algorithm SHA256
```

## 10. Häufige Störungen

| Symptom | Ursache / Lösung |
|---|---|
| Seite lädt nicht, `readyz` timeout | Tailscale nicht `Running` → `tailscale up`, dann Autostart-Task starten |
| `ERR_CONNECTION_ABORTED` beim Laden | UDP 8443 fehlt (HTTP/3) oder Zertifikat abgelaufen |
| Handy-Anruf scheitert | Handy nicht im WLAN (oder ohne Tailnet-TURN nicht erreichbar, siehe [TURN-TAILNET.md](TURN-TAILNET.md)); Tailnet-ACL blockt 51000–51100/50101–50200 bzw. 3478/UDP (TURN) |
| Neues Gerät sieht alten Verlauf nicht | E2EE: Backup auf altem Gerät erstellen und auf neuem einspielen |
| `Passphrase falsch` und kein Zugang | Auf dem Unlock-Screen „Lokale E2EE-Daten zurücksetzen“ (Verlauf bleibt nur als Ciphertext) |

## 11. Restore-Drill

Task `Nexus Native Restore Drill` läuft monatlich am 1. um 05:00 und arbeitet nur
in Quartalsmonaten (Jan/Apr/Jul/Okt). Seit dem erweiterten Drill wird das
Backup **wirklich** in eine temporäre Datenbank eingespielt – die Live-DB
(`nexus`) wird dabei nie beschrieben.

Ablauf (`restore-drill.ps1`):

1. neuestes `nexus-*.tar.gz.enc` aus `D:\Nexus-Backups`,
2. SHA256 gegen `.sha256`,
3. Entschlüsselung mit `offsite-passphrase.txt`,
4. Archivstruktur (`config.tar.gz`, `db.dump`, `manifest.json`),
5. `pg_restore --list` auf dem Dump,
6. Temp-DB **`nexus_restore_drill_<yyyyMMddHHmmss>`** auf
   `127.0.0.1:55432` (User `nexus`, Passwort aus
   `native\config\native.env`) anlegen,
7. `db.dump` mit `pg_restore --no-owner --no-privileges --exit-on-error`
   in die Temp-DB restaurieren,
8. Kernprüfungen: `users`, `conversations`, `messages`, `audit_log` vorhanden;
   Zeilenzahlen zählbar; `users` > 0; Ergebnis landet im Log,
9. Temp-DB per `dropdb --if-exists --force` löschen (auch im Fehlerfall).

Manuell: `powershell -File C:\ProgramData\Nexus\restore-drill.ps1 -Force`
(bzw. aus dem Repository `scripts\ops\restore-drill.ps1`).
Log: `restore-drill.log`; Fehler lösen einen Alarm aus.

Erwartete Logzeile bei Erfolg:

```
Kernpruefung ok: users=<n> conversations=<n> messages=<n> audit_log=vorhanden
ERFOLGREICH: nexus-<stamp>.tar.gz.enc (<MiB>) in nexus_restore_drill_<stamp> restauriert und geprueft
Temp-Datenbank entfernt: nexus_restore_drill_<stamp>
```

Nach einem Abbruch prüfen, ob eine Temp-DB übrig blieb:

```powershell
& 'C:\ProgramData\Nexus\native\bin\postgres\17.12\pgsql\bin\psql.exe' `
  -h 127.0.0.1 -p 55432 -U nexus -d postgres `
  -c "select datname from pg_database where datname like 'nexus_restore_drill_%';"
```

Eine übrig gebliebene DB kann gefahrlos gelöscht werden:
`dropdb -h 127.0.0.1 -p 55432 -U nexus --if-exists --force <name>`.

## 12. Windows-Dienst `AetosServer` (optional)

Der Dienst ist **optional** und nie automatisch aktiv. Ohne Dienst laufen
Autostart und Watchdog unverändert als Tasks (Fallback). Bei installiertem
Dienst werden genau diese beiden Tasks deaktiviert, damit es keine doppelten
Starts gibt.

| Eigenschaft | Wert |
|---|---|
| Dienstname | `AetosServer` |
| Kommandozeile | `nexus-manager.exe --native-service` (Dienstkonto `LocalSystem`, Start `auto`) |
| Loop | Stack starten → auf Ende warten → bei Fehler mit Backoff (10 s → max. 120 s) neu starten |
| Stop-Signal | `<dataDir>\native\service.stop` (sauberer Stop; der Loop beendet den Stack) |
| PID-Datei | `<dataDir>\native\service.pid` |
| Log | `C:\ProgramData\Nexus\service.log` |
| Ersetzte Tasks | `Nexus Native Autostart`, `Nexus Native Watchdog` |

Installieren/Entfernen ausschließlich über den Manager (Einstellungen →
„Windows-Dienst“), nach Bestätigung und **einem** UAC-Dialog. Fehlschläge
rollen im erhöhten Skript zurück (Dienst löschen, Tasks wieder aktivieren); die
Tasks bleiben der Fallback. Ein Rollback-Fehler wird im Fehlertext genannt.

```powershell
# Nur Diagnose (kein UAC)
sc.exe query AetosServer
Get-Content C:\ProgramData\Nexus\service.log -Tail 20

# Notfall: Dienst entfernen, ohne den Manager zu starten
sc.exe stop AetosServer
sc.exe delete AetosServer
schtasks.exe /Change /TN "Nexus Native Autostart" /ENABLE
schtasks.exe /Change /TN "Nexus Native Watchdog" /ENABLE
```

### Wichtig: ACL und Dienstkonto

Der Datenordner ist bewusst auf den aktuellen Benutzer beschränkt
(ACL-Härtung). Der Dienst läuft als `LocalSystem` und kann diesen Ordner weder
lesen noch schreiben. Der Manager **verweigert die Installation** mit genau
diesem Hinweis, statt einen dauerhaft fehlschlagenden Dienst anzulegen
(`icacls <dataDir> /findsid "*S-1-5-18"`). Empfohlen bleibt der Task-Betrieb.
Wer den Dienst wirklich will, muss die Härtung bewusst schwächen
(`icacls <dataDir> /grant "*S-1-5-18:(OI)(CI)M"`) — vorher Backup und
Risikoabwägung.

## 13. Einzelne Dienste steuern (nur Reparatur)

Die API bietet keine Einzelsteuerung. Im Manager (Dashboard → Native →
„Einzelne Dienste“) gibt es deshalb eine eng begrenzte Reparatur-Aktion:

- **Namen (Whitelist):** `postgres`, `garnet`, `seaweedfs`, `livekit`, `api`.
- **Aktionen:** `start` | `stop` | `restart` — feste IDs, kein freier Befehl.
- `stop`/`restart` beenden **nur** Prozesse aus `native\state.json`, deren Image
  unter `<dataDir>\native\bin` liegt (Reuse-Schutz wie beim Stack-Stop).
- `start`/`restart` sind nur als Reparatur im **laufenden** Stack erlaubt
  (mindestens ein anderer nativer Dienst läuft); ein komplett gestoppter Stack
  wird normal gestartet.
- **API:** nur `stop`. Ein Einzelstart braucht Env/Token-Werte aus dem
  Stack-Start; dafür den Server neu starten. Fehlermeldung: „nicht unterstützt“.

Bestätigung: `stop`/`restart` fragen nach (Einstellung „vor destruktiven
Aktionen nachfragen“). Danach aktualisiert die Karte den Gesundheitsstatus.

## 14. Neustart-Test (nach Windows-Update oder Stromausfall)

Der wichtigste ungetestete Pfad ist ein echter Reboot. Ablauf:

1. Vorher: `readyz` = 200 notieren, Manager geschlossen.
2. Neu starten und **nicht** manuell eingreifen.
3. Nach der Anmeldung bis zu 5 Minuten warten (Autostart wartet auf Tailscale).
4. Prüfen:
   ```powershell
   & 'C:\Program Files\Tailscale\tailscale.exe' status
   curl.exe -sk -o NUL -w "%{http_code}" https://chat.example.com:8443/readyz
   Get-ScheduledTaskInfo -TaskName 'Nexus Native Watchdog'
   Get-Content C:\ProgramData\Nexus\watchdog.log -Tail 3
   ```
5. Erwartet: Tailscale `Running`, `readyz` 200, Watchdog `NextRunTime` gefüllt,
   kein `Nexus-Server-Status.txt` auf dem Desktop.
6. Wenn nicht: `tailscale up` ausführen, Autostart-Task starten, Log prüfen.

## 15. Alarmierung

`alert.json` ist aktiv mit einem ntfy-Topic. Das Topic ist ein Geheimnis
(Bearer-Capability) und steht nur lokal in der Config, nicht im Repository.
Handy: ntfy-App installieren und `https://ntfy.sh/<topic>` abonnieren.
Test: `powershell -File C:\ProgramData\Nexus\alert.ps1 -Title Test -Message Hallo -Level info`.
## 16. Öffentliches TURN – bewusst nicht aktiviert (Entscheidung 04.12.2026)

Geprüft und verworfen, um die Heim-IP nicht zu exponieren:

- Öffentliche IPv4 vorhanden (kein CGNAT), **keine** öffentliche IPv6.
- Eingehend 443/3478 von drei externen Knoten: **Timeout** → keine Portfreigabe.
- UPnP/SSDP nicht verfügbar; Router-Freigaben nur manuell.
- TURN/TLS nutzt das `ts.net`-Zertifikat; der Name löst bei aktiver Tailscale-App
  auf die 100.x-Adresse auf und ist für Android-WebRTC unerreichbar. Öffentliches
  TURN bräuchte DDNS + eigenes Let's-Encrypt-Zertifikat + Relay-Ports.

Entscheidung: **keine öffentliche Freigabe.** Ohne optionales Tailnet-TURN
(siehe unten) Handy-Anrufe nur im WLAN, Fern-Anrufe über den Windows-Client.
Bei Bedarf später:
- Option A: Router-Freigaben 3478/UDP, 443/TCP, 50101–50200/UDP + DuckDNS + DNS-01.
- Option B: kleiner TURN-VPS (statische IP, kein Heim-Risiko), empfohlen falls
  sich die Anforderung ändert.

**Ohne öffentliche Freigabe:** Ein optionales TURN **innerhalb des Tailnets**
(Geräte mit Tailscale-App, z. B. Handy unterwegs) ist als Opt-in dokumentiert –
siehe **[TURN-TAILNET.md](TURN-TAILNET.md)** (LiveKit-eingebettetes TURN, nur
Tailnet-Firewallregeln, Test- und Rollback-Schritte; keine öffentlichen Ports).

## 17. CI, E2E-Smoke und Supply Chain

- **CI** (`.github/workflows/ci.yml`): Lint, Typecheck, Unit, Build,
  Integrationstests und Compose-Validierung bei PR/Push auf `main`.
- **E2E-Smoke** (`.github/workflows/e2e-smoke.yml`): bei jedem Push auf `main`
  eine kleine Chromium-Auswahl (`chat`, `settings`, `dm-create-send`,
  `call-panel`) gegen die Docker-Infrastruktur. Timeout 30 Minuten, pnpm- und
  Playwright-Cache. Braucht Postgres, Redis, SeaweedFS (S3) und LiveKit; die
  Specs werden bewusst klein gehalten.
- **E2E Volllauf** (`.github/workflows/e2e.yml`): unverändert nächtlich um
  03:00 UTC, inklusive Mobile-Projekt und aller Specs.
- **Secret Scan** (`.github/workflows/gitleaks.yml`): gitleaks auf Push und PR
  (volle Historie). Ein Fund blockiert den Workflow – Token/Passwort rotieren
  und den Fund bereinigen, nicht die Regel abschalten.
- **Dependabot** (`.github/dependabot.yml`): wöchentlich (montags ab 05:00
  Europe/Berlin) für npm/pnpm (Repo-Root), Cargo (beide Tauri-Apps),
  GitHub Actions und das Docker-Basisimage der API. Minor/Patch wird je
  Ökosystem in einem PR gebündelt (`chore(deps)`), Major-Updates erscheinen
  als einzelne PRs zur manuellen Prüfung.

Lokale Entsprechung des Smoke-Laufs:

```powershell
pnpm infra:up; pnpm infra:storage; pnpm infra:rtc
pnpm exec playwright test e2e/chat.spec.ts e2e/settings.spec.ts `
  e2e/dm-create-send.spec.ts e2e/call-panel.spec.ts --project=chromium
```

Hinweis: `scripts/e2e.mjs` (bzw. `pnpm test:e2e`) startet API/Web und führt
**alle** Specs aus; der Smoke-Lauf in CI startet API/Web separat, damit nur die
vier Specs laufen.

## 18. Restore aus dem Control Center und Wiederherstellungs-Kit

### Restore aus dem Control Center

Der Manager (Seite **Backups**) hat einen zweistufigen Restore-Assistenten:

1. **Prüfen** – validiert die Backup-ID gegen die Backup-Liste (Whitelist),
   prüft Manifest und SHA256 aller Dateien, zeigt den aktuellen Stack-Status und
   kündigt das automatische Pre-Restore-Backup an. Dieser Schritt verändert
   nichts.
2. **Jetzt einspielen** – stoppt den Stack, ruft
   `nexus-setup backup-restore --id <YYYYMMDDTHHMMSSZ>` auf, startet den Stack
   wieder und prüft `/readyz`. Der Fortschritt erscheint im Dialog.

Sicherheitsregeln:

- Die ID muss exakt in der Backup-Liste stehen und Status `OK` haben; fremde
  oder manipulierte IDs werden abgelehnt (keine freien Kommandos, keine Shell).
- Vor dem Einspielen entsteht automatisch ein Pre-Restore-Backup. Schlägt der
  Restore fehl, nennt die Meldung „Pre-Restore-Backup vorhanden“ – dieses
  Backup lässt sich über denselben Assistenten oder die CLI einspielen.
- Während des Laufs sind die Buttons gesperrt (kein Doppelklick). Bei Fehlern
  wird der Stack bestmöglich wieder gestartet.

Ablauf in der CLI (gleichwertig, ohne UI):

```powershell
$setup = "$env:LOCALAPPDATA\Aetos Control Center\nexus-setup.exe"
& $setup --dir C:\ProgramData\Nexus backup-list
& $setup --dir C:\ProgramData\Nexus backup-restore --id 20261203T080921Z
curl.exe -sk -o NUL -w "%{http_code}" https://<server-url>/readyz   # 200
```

### Wiederherstellungs-Kit

Unter **Über & Hilfe** (bzw. Einstellungen → Über Aetos Control Center) erzeugt
„Wiederherstellungs-Kit erstellen“ eine Textdatei:

`%ProgramData%\Nexus\manager\recovery-kit-<yyyyMMdd-HHmm>.txt`

Inhalt: Produkt-, App-, Server- und API-Version, Datum, Datenverzeichnis,
Server-URL, Modus/Netz/Ports, Installationspfade (Client, Manager, CLI),
Tasknamen, Backup- und Off-site-Pfade samt Aufbewahrung sowie Schritt-für-
Schritt-Anleitungen für:

- neuen PC (Tailscale, Client installieren, Server-URL),
- Backup zurückspielen,
- Schlüssel-Backup/QR,
- Zertifikat erneuern,
- Alarm testen.

## 19. Langzeitbetrieb: Retention, DB-Wartung, Speicher-Bericht

Vier Aufgaben halten den Betrieb über Jahre wartbar. Alle laufen über
`run-hidden.vbs` (kein Fenster) und schreiben ein eigenes Log; Fehler lösen
über `alert.ps1` einen Alarm aus (`-Key` `retention`, `db-maintenance`,
`storage-report`).

| Aufgabe | Task | Zeitplan | Log |
|---|---|---|---|
| Aufbewahrung | `Nexus Native Retention` | täglich 04:15 | `retention.log` |
| DB-Wartung | `Nexus Native DB Maintenance` | monatlich am 1., 04:30 | `db-maintenance.log` |
| Speicher-Bericht | `Nexus Native Storage Report` | wöchentlich (Mo), 06:00 | `storage-report.log` |
| Restore-Drill | `Nexus Native Restore Drill` | monatlich am 1., 05:00 (nur Quartalsmonate) | `restore-drill.log` |

### Retention (GFS)

`retention.ps1` behält lokale Backups nach **Grandfather-Father-Son**:

- **7 täglich**, **4 wöchentlich** (Montag als Wochenanfang), **12 monatlich**;
  pro Bucket bleibt immer die **neueste** Sicherung.
- Ist in `manager-settings.json` ein höherer `backupSchedule.keep` gesetzt, gilt
  dieser als Untergrenze für die tägliche Stufe.
- Derselbe GFS-Satz wird bereits beim täglichen Backup-Lauf
  (`--native-backup`) angewandt, damit der Zeitplan nicht vorher die
  Sicherungen löscht, die Retention behalten will. Beide Implementierungen
  (Rust `backup::gfs_selection`, PowerShell `Get-GfsPlan`) sind durch einen
  Paritätstest aneinander gebunden.
- Off-site-Archive: die bestehende `keep`-Logik (`offsite.json`) bleibt,
  **zusätzlich** bleibt je Monat das neueste Archiv (letzte 12 Monate).
- Datenbank: `audit_log` und abgeschlossene `calls` **älter als 12 Monate**
  werden gelöscht (offene Anrufe `ringing`/`active` nie). Die Zeilenanzahl steht
  im Log.
- `-DryRun` berichtet nur; **nichts wird ohne Logeintrag gelöscht**.
- Ein gestoppter Stack ist kein Fehler: die DB-Stufe wird übersprungen.

### DB-Wartung

`db-maintenance.ps1` führt `VACUUM (ANALYZE)` **online** aus (kein Restart,
kein erzwungenes Locking), danach Größe/Zeilen je Kerntabelle
(`users`, `conversations`, `messages`, `attachments`, `calls`, `audit_log`) und
einen Bloat-Hinweis aus `pg_stat_user_tables` (tote Tupel > 20 % und > 1000).
`VACUUM FULL` bleibt bewusst manuell. `-DryRun` überspringt das VACUUM.

### Speicher-Bericht

`storage-report.ps1` zählt Dateien/Größe unter `native\data\seaweed` (bzw. S3),
listet die Top-10 und Anhänge **ohne zugehörige Nachricht** (nur Bericht, löscht
nichts). Ergebnis als Text in `storage-report.txt` und in der Manager-Karte
„Wartung“.

### Manager-Karte „Wartung“

Dashboard → „Wartung“ zeigt letzte Läufe (Zeit + Kurzresultat), den
Speicher-Bericht, die **DR-Zeit** („letzter Restore-Drill dauerte X“, gemessen
aus `restore-drill.log`) sowie die Buttons „Jetzt ausführen“ für Retention,
DB-Wartung und Speicher-Bericht mit **Dry-Run-Schalter**.

Fehlen die Task-Skripte (`Skript nicht gefunden: …`), bietet die Karte
„Wartungs-Aufgaben anlegen“ an. Der Manager legt Tasks **niemals** von selbst
an – nur auf diesen Klick, und nur die drei Wartungs-Tasks; vorhandene Tasks
bleiben unverändert.

Manuell (jeweils ohne Löschen zum Prüfen):

```powershell
powershell -File C:\ProgramData\Nexus\retention.ps1 -DryRun
powershell -File C:\ProgramData\Nexus\db-maintenance.ps1 -DryRun
powershell -File C:\ProgramData\Nexus\storage-report.ps1 -DryRun
```

### Konfigurationskopie im Backup

`backup-create` legt zusätzlich `config-manifest/` im Backup-Ordner an: eine
versionierte Kopie von `manager.json`, `native/config/Caddyfile`,
`native/config/livekit.yaml`, `offsite.json`, `alert.json` und
`offsite-mirror.json` – **ohne Secrets** (Tokens, Passwörter, Passphrasen,
ntfy-Topic und Webhook-URLs sind `[redigiert]`). Fehlende Dateien erzeugen nur
eine Warnung, keinen Abbruch.

