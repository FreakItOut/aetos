# Changelog

Alle nennenswerten Änderungen an Nexus (Client, Manager, Server). Format nach
[Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionierung nach
[SemVer](https://semver.org/lang/de/).

## [Unreleased]

### Hinzugefügt

- **Client 0.2.0**
  - Sprachchat als angedocktes Panel (Desktop rechts, mobil unten, einklappbar);
    Chat und Composer bleiben während eines Anrufs bedienbar.
  - Suche in der Konversationsliste und im Nachrichtenverlauf (Trefferzähler,
    Springen zwischen Treffern).
  - Entwürfe pro Konversation (lokal gespeichert, Wiederherstellung beim Wechsel).
  - Web-Benachrichtigungen für Nachrichten und eingehende Anrufe, standardmäßig
    ohne Nachrichtentext; pro Konversation gedrosselt.
  - Installierbare PWA (Manifest, Icons, Service Worker mit Network-First;
    API/WebSocket/Medien werden nie gecacht).
  - Call-Hinweis „Handy-Anrufe nur im WLAN“ und Verbindungsdiagnose im Panel.
  - Klarere Onboarding-Hinweise zu Backup/Import und Gerätewechsel.
- **Manager 0.5.2**
  - Systemzustand-Panel: TLS-Restlaufzeit, Tailscale, Backup-Alter (lokal und
    off-site), Datenträger, Watchdog, `readyz`-Latenz.
  - HTTP/3-Firewallregel (`Nexus Native HTTPS UDP`, UDP 8443) für Tailnet, LAN
    und Public.
  - Korrekter MIME-Typ für `manifest.webmanifest` (PWA-Installation).
- **Betrieb**
  - Wöchentliche Zertifikatserneuerung (nur bei < 25 Tagen Restlaufzeit).
  - Watchdog-Wiederholung korrigiert (unbegrenzt alle 5 Minuten).
  - Autostart-Wrapper wartet auf Tailscale, bevor der Stack startet.
  - Push-Alarmierung (ntfy/Webhook) für Watchdog, Zertifikat und Backup.
  - Verschlüsseltes Off-site-Backup (AES-256/PBKDF2) auf separates Laufwerk,
    inkl. Verifikation und Aufbewahrung.
  - Runbook, Tailscale-ACL-Empfehlung und Signing-Optionen dokumentiert.

### Geändert

- Client-UI: Sidebar (mobil als Drawer), Konversationen, Nachrichten, Composer,
  Login/Home, Fokus-/Hover-Zustände, Scrollbars, Typografie.
- Manager-UI: Design-Tokens, Sidebar, Dashboard, Users/Backups/Updates/Settings/
  About/Wizard, konsistente Buttons/Inputs/Badges.
- Escape beendet keinen Call mehr; Verlassen nur über den Button.

### Sicherheit

- E2EE-Reset direkt auf dem Unlock-Screen möglich.
- Geräteverwaltung (Umbenennen/Widerrufen) mit letztem Zugriff.
- Firewall-Regeln für Medienports auf Tailnet/LAN begrenzt.

## [0.1.0] – 2026-12-03

- Erster self-hosted Release: Chat, Dateien, Anrufe; Web + Windows-Client,
  Manager, Tailscale/LAN-Hybrid, Backups und Watchdog.
