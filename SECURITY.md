# Sicherheitsrichtlinie

Aetos ist eine selbst gehostete, Ende-zu-Ende-verschlüsselte
Kommunikationsplattform. Sicherheitsmeldungen sind willkommen — je genauer die
Beschreibung, desto schneller der Fix.

## Schwachstelle melden

**Bitte nicht als öffentliches Issue oder Pull Request.** Nutze das private
Meldeverfahren von GitHub:

1. <https://github.com/FreakItOut/aetos/security/advisories/new>
   (oder: Repository → **Security** → **Advisories** → **Report a vulnerability**)
2. Beschreibe die Lücke so, dass sie ohne Rückfragen nachvollziehbar ist –
   siehe „Was in eine Meldung gehört".

Die Meldung ist für Dritte unsichtbar, bis ein Advisory veröffentlicht wird.
Eine E-Mail-Adresse ist bewusst nicht angegeben; der GitHub-Kanal ist der
offizielle Meldeweg.

## Was in eine Meldung gehört

- **Version** (z. B. `1.4.0`) und **Komponente**: Web-App, Desktop-Client
  (Tauri), API, Control Center, Installer/Updater.
- **Plattform** (Windows-Version, Browser, ob lokal/LAN/Tailnet).
- **Reproduktion**: Schritte, Endpoint oder Datei, ggf. minimales Beispiel.
- **Auswirkung**: Was kann ein Angreifer erreichen (Klartext lesen, Rechte
  ausweiten, Code ausführen, Daten löschen …)?
- **Logs/Screenshots** nur mit **entfernten Secrets** (Tokens, Cookies,
  Schlüssel, Passphrasen, reale Nutzerdaten).

## Unterstützte Versionen

| Version | Unterstützt |
|---|---|
| `1.4.x` (aktuelles Release) | ja |
| ältere Releases | nein — bitte zuerst aktualisieren |

Fixes erscheinen im nächsten Release; ältere Stände werden nicht separat
gepatcht.

## Geltungsbereich

**Im Rahmen:**

- Ende-zu-Ende-Verschlüsselung (`packages/crypto`), Schlüsselverteilung,
  Safety-Numbers, Key-Backup, Sender-Keys, SFrame-Media-Verschlüsselung.
- Authentifizierung/Sitzungen (JWT, Refresh-Rotation, Geräte-/Sitzungswiderruf,
  TOTP, Passkeys, Rate-Limits).
- API und WebSocket (Autorisierung, IDOR, Injection, Datei-Upload/-Download).
- Desktop-Client und Control Center (lokale Speicherung, Update-Verifikation,
  Rechteausweitung, Pfad-/Argument-Injection).
- Auslieferung: Installer, Update-Feed-Signatur, Integrität der Artefakte.

**Nicht im Rahmen** (bitte an den jeweiligen Hersteller):

- Tailscale, Windows, Docker, PostgreSQL, Redis, LiveKit, SeaweedFS, Caddy und
  andere Drittkomponenten.
- Fehlkonfiguration einer fremden Instanz (offene Ports, schwache Passwörter,
  deaktivierte Firewall, öffentlich erreichbare Admin-Oberfläche).
- Physischer Zugriff auf Server oder Geräte, Social Engineering, Diebstahl von
  Zugangsdaten außerhalb der App.
- Volumen-Angriffe (DoS/DDoS) und Spam.
- „Self-XSS", der eine bereits kompromittierte Sitzung voraussetzt.

Aetos wird selbst gehostet: Jede Instanz gehört ihrem Betreiber. Eine Lücke in
einer **fremden** Instanz gehört an deren Betreiber, nicht hierher.

## Ablauf

- Eingang wird bestätigt (in der Regel innerhalb von **3 Werktagen**).
- Wir prüfen, reproduzieren und ordnen die Schwere ein (CVSS, soweit sinnvoll).
- Fix im nächsten Release; bei kritischen Lücken auch als vorgezogenes Patch-
  Release.
- Auf Wunsch wird die Meldung im GitHub-Advisory genannt (Credit) oder anonym
  behandelt.
- Ein Bug-Bounty-Programm gibt es nicht.

## Fair-Play

Gutgläubige Sicherheitsforschung an einer **eigenen** Instanz ist ausdrücklich
erlaubt; es werden keine rechtlichen Schritte eingeleitet. Bedingungen:

- Keine Daten anderer Personen auslesen, verändern oder löschen.
- Keine Tests gegen fremde Instanzen ohne Zustimmung des Betreibers.
- Lücken nicht veröffentlichen, bevor ein Fix verfügbar ist.
- Keine Ausnutzung über das zur Demonstration nötige Maß hinaus.
