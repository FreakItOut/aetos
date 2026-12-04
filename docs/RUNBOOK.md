# Nexus – Betriebs-Runbook

Kurzreferenz für den self-hosted Windows-Server. Alle Pfade beziehen sich auf
`C:\ProgramData\Nexus`, die CLI auf
`%LOCALAPPDATA%\Nexus Server Control Center\nexus-setup.exe` (im Folgenden `nexus-setup`).

## 1. Tägliche Checks

| Was | Wie |
|---|---|
| Erreichbarkeit | `curl.exe -sk -o NUL -w "%{http_code}" https://chat.example.com:8443/readyz` → `200` |
| Manager | Startmenü → „Nexus Server Control Center“ → Dashboard/Systemzustand |
| Logs | `native\logs\api.log`, `caddy.log`, `livekit.log`, `watchdog.log` |
| Desktop-Flag | Existiert `Nexus-Server-Status.txt` auf dem Desktop, liegt eine Störung vor |

## 2. Start / Stopp / Neustart

```powershell
$setup = "$env:LOCALAPPDATA\Nexus Server Control Center\nexus-setup.exe"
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
- Handy-Anrufe funktionieren **nur im WLAN** (Android-WebRTC erreicht das Tailnet
  nicht). Fern-Anrufe über den Windows-Client.

## 4. TLS-Zertifikat

- Task `Nexus Native Cert Renew` läuft **wöchentlich (Mo 04:10)** und erneuert nur,
  wenn weniger als 25 Tage Restlaufzeit bestehen (kein unnötiger Neustart).
- Manuell:

```powershell
& "$env:LOCALAPPDATA\Nexus Server Control Center\nexus-setup.exe" --dir C:\ProgramData\Nexus tailscale-cert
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
`seaweed.tar.gz`, `manifest.json`.

### Off-site (täglich 03:30, verschlüsselt)

Task `Nexus Native Offsite Backup` → `offsite-backup.ps1`:

1. neuestes lokales Backup als `tar.gz` packen,
2. mit AES-256-CBC/PBKDF2 (200k Iterationen) verschlüsseln,
3. entschlüsseln und Archiv testen,
4. als `nexus-<stamp>.tar.gz.enc` + `.sha256` nach `D:\Nexus-Backups` legen,
5. alte Archive gemäß `keep` (Default 14) löschen.

Konfiguration: `offsite.json`. Passwort: `offsite-passphrase.txt` – **ausdrucken
oder offline verwahren**. Ohne dieses Passwort ist das Off-site-Backup wertlos.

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
zuletzt erfolgreich am 03.12.2026.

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

- Task alle 5 Minuten, Log `watchdog.log`, Neustart-Drossel 10 Minuten.
- Prüft Tailscale-Status, `readyz`, Autostart-Lauf; startet den Stack bei Bedarf neu.
- Schreibt/entfernt das Desktop-Flag und löst Alarme aus.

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

Kein öffentlicher Update-Feed, kein Code-Signing: Updates werden manuell aus
`Desktop\Nexus-Apps` installiert. Immer `SHA256SUMS.txt` prüfen:

```powershell
Get-FileHash .\Nexus-Client-0.2.0-Setup.exe -Algorithm SHA256
```

## 10. Häufige Störungen

| Symptom | Ursache / Lösung |
|---|---|
| Seite lädt nicht, `readyz` timeout | Tailscale nicht `Running` → `tailscale up`, dann Autostart-Task starten |
| `ERR_CONNECTION_ABORTED` beim Laden | UDP 8443 fehlt (HTTP/3) oder Zertifikat abgelaufen |
| Handy-Anruf scheitert | Handy nicht im WLAN, oder Tailnet-ACL blockt 51000–51100/50101–50200 |
| Neues Gerät sieht alten Verlauf nicht | E2EE: Backup auf altem Gerät erstellen und auf neuem einspielen |
| `Passphrase falsch` und kein Zugang | Auf dem Unlock-Screen „Lokale E2EE-Daten zurücksetzen“ (Verlauf bleibt nur als Ciphertext) |

## 11. Restore-Drill

Task `Nexus Native Restore Drill` läuft monatlich am 1. um 05:00 und arbeitet nur
in Quartalsmonaten (Jan/Apr/Jul/Okt). Er prüft das neueste Off-site-Backup:

1. SHA256 gegen `.sha256`,
2. Entschlüsselung mit `offsite-passphrase.txt`,
3. Archivstruktur (`config.tar.gz`, `db.dump`, `manifest.json`),
4. `pg_restore --list` auf dem Dump (nur Inhaltsverzeichnis, kein Schreiben in die DB).

Manuell: `powershell -File C:\ProgramData\Nexus\restore-drill.ps1 -Force`.
Log: `restore-drill.log`; Fehler lösen einen Alarm aus.

## 12. Neustart-Test (nach Windows-Update oder Stromausfall)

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

## 13. Alarmierung

`alert.json` ist aktiv mit einem ntfy-Topic. Das Topic ist ein Geheimnis
(Bearer-Capability) und steht nur lokal in der Config, nicht im Repository.
Handy: ntfy-App installieren und `https://ntfy.sh/<topic>` abonnieren.
Test: `powershell -File C:\ProgramData\Nexus\alert.ps1 -Title Test -Message Hallo -Level info`.
## 14. Öffentliches TURN – bewusst nicht aktiviert (Entscheidung 04.12.2026)

Geprüft und verworfen, um die Heim-IP nicht zu exponieren:

- Öffentliche IPv4 vorhanden (kein CGNAT), **keine** öffentliche IPv6.
- Eingehend 443/3478 von drei externen Knoten: **Timeout** → keine Portfreigabe.
- UPnP/SSDP nicht verfügbar; Router-Freigaben nur manuell.
- TURN/TLS nutzt das `ts.net`-Zertifikat; der Name löst bei aktiver Tailscale-App
  auf die 100.x-Adresse auf und ist für Android-WebRTC unerreichbar. Öffentliches
  TURN bräuchte DDNS + eigenes Let's-Encrypt-Zertifikat + Relay-Ports.

Entscheidung: **keine öffentliche Freigabe.** Handy-Anrufe nur im WLAN,
Fern-Anrufe über den Windows-Client. Bei Bedarf später:
- Option A: Router-Freigaben 3478/UDP, 443/TCP, 50101–50200/UDP + DuckDNS + DNS-01.
- Option B: kleiner TURN-VPS (statische IP, kein Heim-Risiko), empfohlen falls
  sich die Anforderung ändert.