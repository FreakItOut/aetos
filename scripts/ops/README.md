# Ops-Skripte (Referenzkopien)

Diese Dateien sind die **versionierte Kopie** der Skripte, die unter
`C:\ProgramData\Nexus\` laufen. Bei Änderungen bitte beide Stellen synchron halten
(oder das Skript aus dem Repo nach `C:\ProgramData\Nexus` kopieren und Task neu starten).

| Datei | Zweck | Task |
|---|---|---|
| `autostart-wrapper.ps1` | wartet auf Tailscale, startet dann `--native-autostart` | `Nexus Native Autostart` |
| `watchdog.ps1` | prüft Tailscale/`readyz`, startet Stack bei Bedarf neu, Alarm bei Störung | `Nexus Native Watchdog` (5 min) |
| `alert.ps1` | Alarmierung (ntfy/Webhook/Lokales Log/Ereignisprotokoll) | von allen Skripten aufgerufen |
| `cert-renew.ps1` | erneuert TLS-Zertifikat bei < 25 Tagen Restlaufzeit | `Nexus Native Cert Renew` (wöchentlich) |
| `offsite-backup.ps1` | verschlüsseltes Off-site-Backup + Verifikation | `Nexus Native Offsite Backup` (täglich) |
| `restore-drill.ps1` | prüft/restauriert das neueste Off-site-Backup in eine temporäre DB | `Nexus Native Restore Drill` (monatlich, aktiv nur Jan/Apr/Jul/Okt) |
| `run-hidden.vbs` | startet PowerShell-Skripte ohne sichtbares Fenster | von allen Tasks genutzt |
| `hide-tasks.ps1` | stellt alle Nexus-Tasks auf den unsichtbaren Wrapper um (elevated) | einmalig/nach Installer-Updates |
| `fix-backup-task.ps1` | zeigt den Backup-Task auf den aktuellen Manager-Pfad und holt das Backup sofort nach (elevated) | nach Umbenennung/Installationswechsel |
| `offsite-mirror.ps1` | spiegelt das neueste verschlüsselte Backup auf ein zweites Ziel (USB/NAS/Cloud-Ordner) und verifiziert per SHA256 | `Nexus Native Offsite Mirror` (täglich 03:45) |

## Konfiguration

- `C:\ProgramData\Nexus\alert.json` – ntfy/Webhook, `enabled`, `throttleMinutes`.
- `C:\ProgramData\Nexus\offsite.json` – Ziel, `keep`, Passphrase-Datei.
- `C:\ProgramData\Nexus\offsite-passphrase.txt` – **offline verwahren**.

## Nach einem Windows-Update/Reboot prüfen

1. `tailscale status` → `Running`, eigene Tailnet-IP vorhanden.
2. `curl -sk https://chat.example.com:8443/readyz` → `200`.
3. `Get-ScheduledTaskInfo -TaskName 'Nexus Native Watchdog'` → `NextRunTime` gefüllt.
4. Manager → Dashboard → Systemzustand: Zertifikat, Backups, Disk grün.
