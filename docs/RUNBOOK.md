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
