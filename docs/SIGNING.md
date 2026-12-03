# Code-Signing ohne Budget – Optionen für Nexus

Ausgangslage: Die Installer sind **nicht signiert**. SmartScreen zeigt deshalb
„Unbekannter Herausgeber“, und Nutzer müssen „Weitere Informationen → Trotzdem
ausführen“ klicken. Der Tauri-Updater ist separat signiert (eigener Key unter
`%USERPROFILE%\.nexus\updater`), das schützt Updates, aber nicht den Erstinstaller.

## Option A – SignPath Foundation (kostenlos, für Open Source)

- Kostenloses Code-Signing für Open-Source-Projekte über SignPath.io.
- Voraussetzung: öffentliches Repository mit nachvollziehbarer Lizenz und
  Build-Prozess; Antrag wird manuell geprüft.
- Signaturtyp: meist Standard-Code-Signing (OV), teils EV über Partner.
- Ablauf: Antrag → Repo/CI-Anbindung → Build-Artefakt wird bei SignPath signiert.
- Aufwand: Antrag + CI-Job; laufende Kosten: 0 €.
- Haken: Projekt muss öffentlich sein. Falls Nexus privat bleiben soll, entfällt A.

## Option B – Azure Trusted Signing (günstig, privat möglich)

- Ca. 9,99 US$/Monat für Einzelpersonen (Stand 2026), keine Hardware nötig.
- Identitätsprüfung (Microsoft-Konto, Ausweis, ggf. Gewerbenachweis) erforderlich.
- Signatur in CI über `trusted-signing-cli` / Azure-Credentials.
- Vorteil: funktioniert auch für private Repos, kurze Laufzeit, kein USB-Token.
- Nachteil: laufende Kosten + Microsoft-Identitätsprüfung.

## Option C – OV/EV-Zertifikat klassisch

- OV ab ca. 200–400 €/Jahr, EV ab ca. 300–600 €/Jahr (Hardware-Token/HSM).
- EV hilft bei SmartScreen-Reputation schneller, ist aber teuer und wartungsintensiv.
- Für dieses Projekt (kein Vertrieb, kein öffentliches Deployment) überdimensioniert.

## Option D – Ohne Zertifikat: Vertrauen über Prüfsummen

Sofort umsetzbar und bereits teilweise vorhanden:

1. `SHA256SUMS.txt` im Release-Ordner (wird bei jedem Build neu erzeugt).
2. Zusätzlich eine **GPG-Detached-Signatur** über `SHA256SUMS.txt` veröffentlichen:

```powershell
gpg --armor --detach-sign --output SHA256SUMS.txt.asc SHA256SUMS.txt
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
```

3. Public Key auf einer separaten Seite/Repo veröffentlichen, Fingerprint im README.
4. Nutzer prüfen:

```powershell
Get-FileHash .\Nexus-Client-0.2.0-Setup.exe -Algorithm SHA256
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
```

Das ersetzt keine SmartScreen-Reputation, macht Manipulation aber erkennbar.

## Empfehlung

1. **Kurzfristig:** Option D (GPG über `SHA256SUMS.txt`) + Hash im README.
2. **Mittelfristig:** Option A prüfen, wenn das Repo öffentlich werden darf;
   sonst Option B, sobald 10 €/Monat akzeptabel sind.
3. **Nicht** nötig: EV-Zertifikat für den aktuellen self-hosted Einsatz.

## Wichtig beim Umstieg

- Signierte und unsignierte Builds nie mit gleicher Version veröffentlichen.
- Nach Einführung: Version bumpen (z. B. Client 0.2.0 → 0.2.1) und Changelog
  mit „signiert“ kennzeichnen.
- Der Tauri-Updater-Key bleibt unabhängig davon bestehen; sein Verlust bricht
  Auto-Updates für alle Clients.
