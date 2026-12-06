# Ops-Skripte (Referenzkopien)

Diese Dateien sind die **versionierte Kopie** der Skripte, die unter
`C:\ProgramData\Nexus\` laufen. Bei Änderungen bitte beide Stellen synchron halten
(oder das Skript aus dem Repo nach `C:\ProgramData\Nexus` kopieren und Task neu starten).

| Datei | Zweck | Task |
|---|---|---|
| `autostart-wrapper.ps1` | wartet auf Tailscale, startet dann `--native-autostart` | `Nexus Native Autostart` |
| `watchdog.ps1` | prüft Tailscale/`readyz`, startet Stack bei Bedarf neu, Alarm bei Störung | `Nexus Native Watchdog` (5 min) |
| `alert.ps1` | Alarmierung mit Eskalation (ntfy/Webhook/Lokales Log/Ereignisprotokoll) | von allen Skripten aufgerufen |
| `cert-renew.ps1` | erneuert TLS-Zertifikat bei < 25 Tagen Restlaufzeit | `Nexus Native Cert Renew` (wöchentlich) |
| `offsite-backup.ps1` | verschlüsseltes Off-site-Backup + Verifikation | `Nexus Native Offsite Backup` (täglich) |
| `offsite-mirror.ps1` | zweite Kopie des Off-site-Archivs | `Nexus Native Offsite Mirror` (täglich, optional) |
| `restore-drill.ps1` | prüft/restauriert das neueste Off-site-Backup in eine temporäre DB | `Nexus Native Restore Drill` (monatlich, aktiv nur Jan/Apr/Jul/Okt) |
| `retention.ps1` | GFS-Aufbewahrung (7 täglich / 4 wöchentlich / 12 monatlich), Off-site-Monatsarchiv, DB-Retention (audit_log + calls > 12 Monate); `-DryRun` | `Nexus Native Retention` (täglich 04:15) |
| `db-maintenance.ps1` | `VACUUM (ANALYZE)`, Größe/Zeilen je Kerntabelle, Bloat-Hinweis; kein Restart; `-DryRun` | `Nexus Native DB Maintenance` (monatlich 04:30) |
| `storage-report.ps1` | Dateispeicher-Bericht: Objekte/Größe, Top-10, Anhänge ohne Nachricht – nur Bericht; `-DryRun` | `Nexus Native Storage Report` (wöchentlich 06:00) |
| `run-hidden.vbs` | startet PowerShell-Skripte ohne sichtbares Fenster | von allen Tasks genutzt |
| `hide-tasks.ps1` | stellt alle Nexus-Tasks auf den unsichtbaren Wrapper um (elevated) | einmalig/nach Installer-Updates |
| `fix-backup-task.ps1` | zeigt den Backup-Task auf den aktuellen Manager-Pfad und holt das Backup sofort nach (elevated) | nach Umbenennung/Installationswechsel |
| `service-status.ps1` | Diagnose des optionalen Windows-Dienstes `AetosServer`; `-Remove` = Notfall-Entfernung (elevated) | kein Task (nur bei Bedarf) |

> **Task-Selbstheilung:** Der Manager prüft beim Start alle Nexus-Tasks gegen ein
> zentrales Soll (`apps/manager/src-tauri/src/tasks.rs`) und setzt abweichende
> Aktionen (alter Pfad, falsche Argumente, sichtbarer Task) selbst neu, ohne
> Trigger/Settings zu verlieren. Fehlende Tasks werden nicht erfunden, sondern im
> Dashboard („Selbsttest“) gemeldet. Manuell: `repairTasks`-Command bzw. Button
> „Tasks reparieren“.

## Alarm-Eskalation

`alert.ps1` eskaliert **pro Störung** statt alle 5 Minuten dieselbe Meldung zu
senden. Der State liegt in `C:\ProgramData\Nexus\alert-state.json`:

```
sofort → 30 Min → 3 h → 12 h → danach 1×/Tag
```

- Die Stufe steht im Titel, z. B. `[3h] Nexus: Backup zu alt`.
- Ein stabiler `-Key` (z. B. `backup-age`, `cert-expiry`, `disk`,
  `login-failures`, `readyz`, `tailscale`) identifiziert die Störung. Ohne `-Key`
  wird `Tag|Titel` verwendet.
- Die Eskalation **übersteuert** die Drossel: eine fällige Stufe wird auch dann
  gesendet, wenn dieselbe Meldung kurz zuvor schon rausging. Innerhalb einer
  Stufe bleibt die Drossel (`throttleMinutes`, Default 30) aktiv.
- Bei Behebung meldet das aufrufende Skript `-Level info -Message 'erledigt: …'`.
  `alert.ps1` löscht dann den State und sendet **genau einmal** „erledigt“.
- „Wieder ok“-Meldungen ohne offene Störung bleiben still (kein Log-Spam).

Die gleiche Logik gilt für Backup-Alter, Zertifikat, Speicherplatz,
Login-Fehler sowie `readyz`/Tailscale. Test:
`pnpm --filter @nexus/manager test` (`test/escalation.test.ts`).

## Konfiguration

- `C:\ProgramData\Nexus\alert.json` – ntfy/Webhook, `enabled`, `throttleMinutes`.
- `C:\ProgramData\Nexus\offsite.json` – Ziel, `keep`, Passphrase-Datei.
- `C:\ProgramData\Nexus\offsite-passphrase.txt` – **offline verwahren**.

## Nach einem Windows-Update/Reboot prüfen

1. `tailscale status` → `Running`, eigene Tailnet-IP vorhanden.
2. `curl -sk https://chat.example.com:8443/readyz` → `200`.
3. `Get-ScheduledTaskInfo -TaskName 'Nexus Native Watchdog'` → `NextRunTime` gefüllt.
4. Manager → Dashboard → Selbsttest/Systemzustand: Tasks, Zertifikat, Backups, Disk grün.
