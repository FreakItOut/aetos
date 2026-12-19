## [1.5.1] - 2026-12-19

### Behoben

- **Backup-Hinweis nach still abgeschlossenem Onboarding:** Ein frisch
  registrierter Nutzer mit bereits vorhandener Konversation sah keinen
  Backup-Hinweis mehr. Die kompakte Leiste bleibt jetzt sichtbar, solange das
  Backup offen ist (`backup: pending`), reagiert auf Onboarding-/Backup-Events
  und verschwindet dauerhaft nach Erledigen oder Überspringen.
- Dependabot-Commit-Präfix ohne doppelten Scope (`chore(deps): ...`).

## [1.5.0] - 2026-12-19

### Neu

- **Erststart-Onboarding (Web/Desktop):** dezenter Schritt-Stepper auf
  Anmelden/Registrieren (Server verbunden → Konto → Schlüssel-Backup),
  Backup-Hinweis nach der ersten Anmeldung/Registrierung und einmalige
  „Alles bereit“-Checkliste. Bestandsnutzer mit vorhandenen Chats sehen nichts.
- **App-Updates (signiert):** Das Control Center prüft beim Start den
  GitHub-Feed und zeigt ein Update-Banner; der Desktop-Client hat eine Karte
  „Nach Updates suchen“ in den Einstellungen (nur in der installierten
  Tauri-App). Installation immer erst nach Bestätigung mit Neustart.
  Der Release-Workflow erzeugt `latest.json` (Control Center) und
  `latest-client.json` (Client) inkl. Release-Notizen aus dem CHANGELOG.
- **TURN im Tailnet (optional):** Anleitung `docs/TURN-TAILNET.md` plus
  Beispielkonfiguration für Anrufe von Tailnet-Geräten ohne öffentliche
  Portfreigabe; im Runbook verlinkt.
- **Projektseite & Community:** statische Landingpage unter `site/`
  (GitHub Pages, Workflow `Website`), Screenshots in `docs/screenshots/` und
  README-Abschnitt „Eindrücke“; `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`,
  Issue-Formulare und PR-Vorlage.
- **Release-Werkzeuge:** `scripts/bump-version.mjs` setzt die Version in allen
  Komponenten und legt den CHANGELOG-Abschnitt an.

### Geändert (Sicherheit & Abhängigkeiten)

- **Dependabot:** `cross-spawn` 7.0.6 → 7.1.2, `minimatch` 11.0.9 → 11.0.18,
  `esbuild` (via drizzle-kit) 0.18.20 → 0.25.12 (enger Override in
  `pnpm-workspace.yaml`); `pnpm audit` ohne bekannte Schwachstellen.
  Die 2 `glib`-Alerts (Linux-only Tauri/GTK-Transitives) sind als `not_used`
  geschlossen.
- **Dependabot ersetzt Renovate:** nie aktivierte `renovate.json` entfernt,
  `.github/dependabot.yml` für npm, Cargo (beide Tauri-Apps), GitHub Actions
  und Docker eingerichtet.
- **cargo-deny** (`deny.toml`) im Workflow `Rust Audit`: Lizenzen, Bans,
  Quellen und Advisories für beide Tauri-Apps; `chrono`-Unmaintained-Hinweis
  dokumentiert.

### Behoben (Tests)

- Nächtliches E2E stabilisiert: `call-owner-leave` bestimmt den Owner vor dem
  Call (Key-Erzeuger = Owner, Leave-Rotation deterministisch), `visual` mobil
  wartet auf serverbestätigte Nachrichten statt auf das Remount-Rennen der
  optimistischen Nachricht, `search-filters` wartet auf die entschlüsselte
  Nachricht vor der Antwort. Hinweise in `docs/TESTING.md`.

### Bekannte Probleme

- Gleichzeitiges Senden beider Seiten in einer frischen DM kann durch eine
  nicht serialisierte Session-Initialisierung (Verschlüsseln vs. Entschlüsseln
  im SDK) zu „nicht entschlüsselbar“ führen. Die E2E-Suchefilter-Spezifikation
  umgeht das; der Fix in `packages/sdk` ist für das nächste Release vorgesehen.

## [1.4.1] - 2026-12-15

### Behoben (Sicherheit)

- **Control Center:** `zip` 2.6.1 → 9.9.0 (6 Advisories) und
  `ed25519-dalek` 2 → 3 mit `curve25519-dalek` 4.1.3 → 5.1.0
  (1 Advisory). Update-Signaturen und ZIP-Formate bleiben kompatibel.
- **Beide Apps:** `serde_json` 1.0.154 → 1.0.157 (3 Advisories).
- CI: neuer Workflow `Rust Audit` (`cargo audit` für beide Cargo.lock).
- Tests: `MaintenancePanel`-Test nutzt relative Zeitstempel statt fester
  Daten (war zeitabhängig fehlgeschlagen).

## [1.4.0] – 2026-12-07

### Geändert

- **Serverneutrale Releases:** Der Desktop-Client enthält keine eingebackene
  Server-Adresse mehr. Beim ersten Start fragt er die Adresse des eigenen
  Servers ab (nur lokal gespeichert); veröffentlichte Artefakte enthalten damit
  keine Infrastruktur-Angaben des Erstellers.
- Die Release-Workflows bauen ohne `VITE_API_URL`; die früheren Variablen
  `NEXUS_API_URL`/`VITE_API_URL` werden nicht mehr benötigt.

## [1.3.0] – 2026-12-06

### Hinzugefügt

- **Sicherheits-Dashboard** (Einstellungen → Sicherheit): E2EE-Status,
  Fingerprint, Geräte, Safety-Number-Status, Sicherungsalter, Rotation,
  Outbox, Auto-Lock – mit ehrlichem „Unbekannt", wo der Server nichts liefert.
- **Safety-Number per QR** vergleichen (anzeigen/scannen/einfügen), Bestätigung
  pro Kontakt+Fingerprint, automatischer Reset bei geändertem Fingerprint.
- **Schlüsselrotation** über „alle anderen Sitzungen abmelden" (Epoche +1) mit
  Erinnerung ab 60 Tagen; kein vorgetäuschter Rotations-Endpunkt.
- **Gruppenrollen** (Admin/Member, letzter Admin geschützt) und
  **Einladungslinks** (7 Tage, max. 5 offen, Code nur als Hash gespeichert).
- **Kontakte mit Spitznamen** (lokal), **Bearbeitungshistorie** (lokal),
  **Chat-Export** (Markdown/TXT, unverschlüsselt mit Warnung),
  **dauerhafter Ungelesen-Marker**.
- **Betrieb:** Retention (7/4/12 GFS, Audit/Anrufe 12 Monate), DB-Wartung
  (`VACUUM ANALYZE` + Bloat-Hinweis), Speicher-Bericht, Konfig-Backup ohne
  Secrets, gemessene Restore-Dauer im Manager.
- **Qualität:** ADRs (6), Performance-Budget in CI (Einstieg ≤ 700 kB),
  axe-A11y-Gate (Baseline leer), i18n-Vollständigkeitstest, lokales
  Fehlerprotokoll.

### Behoben

- Vier A11y-Befunde (aria-prohibited-attr, button-name, label-in-name).
## [1.2.1] – 2026-12-06

### Behoben

- **„Bild laden“ überlebt den Remount:** Wurde während der optimistischen
  Nachricht geklickt, ging der Wunsch beim Ersetzen durch die Serverkopie
  verloren. Der Anforderungszustand hängt jetzt an der Attachment-Referenz.
- **Sprachnachricht nach StrictMode-Remount:** Lifecycle-Refs wurden beim
  erneuten Mount nicht zurückgesetzt; der Recorder war danach blockiert.
## [1.2.0] – 2026-12-06

### Hinzugefügt

- **E2EE-Auto-Lock:** 5/15/30/60 Minuten oder nie; optional beim Verbergen
  (30 s Gnadenfrist); nie während eines aktiven Anrufs.
- **Neue-Gerät-Meldung:** In-App-Hinweis + Web Push an alle anderen Geräte,
  wenn sich ein neues Gerät anmeldet; abschaltbar.
- **Wiederherstellungs-Kit** im Control Center: Pfade, Tasks, Befehle und
  Ablauf für einen neuen PC – ohne Secrets.
- **Restore-Assistent:** Backup prüfen (Manifest/SHA, Stack-Status), dann mit
  Namensbestätigung einspielen, inkl. Pre-Restore-Backup und Healthcheck.
- **Tray & Autostart:** Schließen in den Tray, „mit Windows starten“,
  „minimiert starten“, Tray-Menü Öffnen/Beenden.
- **Release-Workflow:** Tag `v*` baut Client + Control Center, erzeugt
  `SHA256SUMS.txt` und veröffentlicht ein GitHub-Release.
- **Offsite-Spiegel:** Zielpfad korrigiert (E: existierte nicht), weiterhin
  standardmäßig deaktiviert.
## [1.1.2] – 2026-12-06

### Behoben

- **WS-Nachricht im falschen Thread:** Beim Wechsel der Konversation konnte die
  Serverkopie einer Nachricht aus der alten Konversation dauerhaft im neuen
  Thread erscheinen. Listener routet jetzt strikt nach aktiver Konversation,
  puffert fremde Events und dedupliziert; Regressionstest ergänzt.
## [1.1.1] – 2026-12-06

### Behoben

- **Offline-Outbox wurde nie abgearbeitet** (StrictMode-Ref blieb `false`) –
  „Jetzt senden", Reconnect und Socket-Open wirkten nicht.
- **Echtes Offline-Senden** landete nicht in der Warteschlange; die
  Geräteabfrage scheiterte vor der Verschlüsselung. Netz-/5xx-Fehler gelten
  jetzt als „wartet", 4xx weiterhin endgültig.
- **Send beim Konversationswechsel** konnte im falschen Thread erscheinen.
- **Lazy-Markdown offline**: Error Boundary zeigt Klartext statt Crash.
## [1.1.0] – 2026-12-06

### Behoben

- **Backup-Task zeigte nach der Umbenennung auf den alten Pfad** und lief zwei
  Tage nicht (0x80070002). Repariert; der Manager heilt solche Task-Pfade jetzt
  bei jedem Start selbst (live getestet).

### Hinzugefügt

- **Selbsttest beim Start** (Dashboard-Karte): DB, Migrationen, Tasks,
  Backup-Alter, Zertifikat, Disk, `readyz` – mit Ampel und Direktaktionen.
- **Alarm-Eskalation:** sofort → 30 Min → 3 h → 12 h → täglich, mit
  „erledigt"-Meldung beim Abklingen (kein 5-Minuten-Spam mehr).
- **Offline-Outbox:** Nachrichten werden als Ciphertext gepuffert und bei
  Verbindung/Entsperren automatisch in Reihenfolge nachgesendet.
- **Ungelesen-Badge:** Fenstertitel `(3) Aetos`, Favicon-Zahl, Windows-Overlay;
  abschaltbar.
- **Benachrichtigungs-Aktionen:** Öffnen/Stummschalten bei Nachrichten,
  Annehmen/Ablehnen bei Anrufen (wo der Browser Actions unterstützt).
- **Windows-Dienst (optional):** `AetosServer` mit Backoff, Rollback, ACL-Vorflug;
  Tasks werden dabei deaktiviert, ohne Dienst bleibt alles wie bisher.
- **Einzel-Dienststeuerung** im Manager (Whitelist, nur verwaltete Prozesse).
- **Zweite Off-site-Kopie** (`Nexus Native Offsite Mirror`, täglich 03:45) mit
  SHA256-Verifikation; **Restore-Drill** prüft jetzt auch echte Login-Daten.
# Changelog

Alle nennenswerten Änderungen an Nexus (Client, Manager, Server). Format nach
[Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionierung nach
[SemVer](https://semver.org/lang/de/).

## [0.7.1] – 2026-12-04

### Behoben

- Stummschalt- und Mehr-Menü im Chat-Header wurden von der Nachrichtenebene
  überlagert; beide rendern jetzt per Portal über allen Ebenen, mit
  Viewport-Kollision, Tastatur/Fokus und zuverlässigem Maus-/Touch-Klick.
- E2E-Settings-Spec an das neue Dauer-Menü angepasst (CI-Smoke).
## [0.7.0 / 0.8.0] – 2026-12-04

### Hinzugefügt

- **Helles Theme** inkl. „System" (folgt dem OS), zusätzlich zu Graphit,
  Mitternacht und Warm; alle Flächen auf semantische Tokens migriert.
- **Chat-Organisation:** Pins mit Pin-Liste und Sprung, Favoriten, Archiv
  (pro Nutzer), Erwähnungs-Badges und -Filter, Stummschaltung mit Dauer
  (1 h/8 h/1 Woche/immer), Suchfilter `von:`, `vor:`, `nach:`, `hat:datei`.
- **Avatare** mit deterministischen Farben und Initialen (Liste, Header,
  Mitglieder, Anrufe).
- **Sprachnachrichten** (Aufnahme, Pegel, Timer, max. 5 Min), Audio-/Video-
  Player, Lazy-Bilder mit Thumbnails.
- **Performance:** `content-visibility` für Nachrichtenzeilen.
- **A11y:** Fokusfalle im Touch-Sheet, Live-Ansagen, Shortcut-Hilfe („?").
- **Betrieb:** echter Restore-Drill in temporäre DB, Alarm-Schwellen
  (Disk/Backup/Zertifikat/Login-Fehler), unsichtbare Tasks, E2E-Smoke in CI,
  Renovate + Gitleaks.
- **Manager:** Support-Bundle (redigiert), Verlaufs-Sparklines,
  Read-only-Konfigurationsansicht.
## [0.6.1] – 2026-12-04

### Behoben

- **Mobile Einstellungen:** Sektionsauswahl bleibt beim Scrollen sticky
  (Safe-Area, Backdrop) – Bereichswechsel ohne Hochscrollen.
- **Mobiler Chat:** Backup-Hinweis kompakt (max. 2 Zeilen, kurze Aktion);
  Nachrichtenaktionen auf Touch über ein „…“-Aktionsmenü statt dauerhaft
  sichtbarer Icon-Spalte (Desktop-Hover unverändert).
- **Manager:** Versionsanzeige nutzt Build-Zeit-Konstanten statt generierter
  Server-Dateien (CI-Checkout ohne `apps/manager/server`).
## [0.6.0 / 0.7.1] – 2026-12-04

### Geändert

- **Design-Relaunch Client und Manager:** graphitbasierte Tokens, geschichtete
  Flächen, 16px-Karten/10px-Controls, ruhigere Typografie, einheitliche
  Inline-SVG-Icons, klarere Navigations- und Fokuszustände.
- **Einstellungen als Sektionen** (Konto, Darstellung, Benachrichtigungen, Chat,
  Anrufe, Datenschutz, Sicherheit, Daten, Über) statt einer langen Seite.

### Hinzugefügt

- **Darstellung:** Themes Graphit/Mitternacht/Warm, sechs Akzentfarben, Dichte,
  Schriftgröße, hoher Kontrast, reduzierte Bewegung – sofort wirksam.
- **Konto:** Anzeigename bearbeiten.
- **Benachrichtigungen:** Ton, Ruhezeiten, Chats stummschalten, Testhinweis.
- **Chat:** Lesebestätigungen senden, Tippen senden/anzeigen, Bilder erst auf
  Klick laden, Entwurfsverwaltung.
- **Anrufe:** Standard-Mikrofon/-Ausgabe, stumm starten, Rauschunterdrückung,
  Klingelton-Lautstärke.
- **Daten:** Cache leeren, Speicherbelegung, Entwürfe löschen.
- **Manager:** Auto-Refresh, Standard-Logzeilen, Bestätigung vor destruktiven
  Aktionen, Statuswechsel-Ton, Über-Seite mit Versionen.
## [0.5.1] – 2026-12-04

### Behoben

- **DM anlegen → sofort senden:** Text konnte im alten Composer landen bzw. beim
  Wechsel durch den neuen (leeren) Entwurf ersetzt werden; `useConversation`
  hielt kurzzeitig Nachrichten/Lesestände der alten Konversation.
  Der Hook liefert bei ID-Wechsel jetzt sofort leere Daten (`ready=false`),
  Senden/Laden/Tippen sind bis zur Initialisierung gesperrt, der Composer wird
  pro Konversation neu gemountet und ist während des Anlege-Dialogs deaktiviert.
  Regressionstest `e2e/dm-create-send.spec.ts` (Desktop + Mobile).
## [0.5.0 / 0.6.1] – 2026-12-04

### Hinzugefügt

- **Manager: Audit-Log** mit Filtern (Aktion/Prefix, Akteur, Ziel, Zeitraum),
  Cursor-Pagination, Detail-JSON und JSON/CSV-Export. Neuer Admin-Endpunkt
  `GET /api/v1/admin/audit`.
- **Chatübergreifende Suche** im Client: durchsucht die lokal entschlüsselten
  Verläufe (max. 50 Chats/2000 Nachrichten), gruppiert Treffer, springt zur
  Nachricht, mit Fortschritt und Abbruch.
- **i18n Deutsch/Englisch** (587 Schlüssel), Sprachumschalter in den
  Einstellungen, Persistenz, `<html lang>`; Standard bleibt Deutsch.

### Geändert

- **Performance:** Route-/Vendor-Splitting. Einstieg 706 kB → 572 kB,
  Haupt-Chunk 706 kB → 87 kB; Chat, Einstellungen, Markdown und LiveKit werden
  nur bei Bedarf geladen.
- **Client 0.5.0**, **Manager 0.6.1**; API mit Audit-Endpunkt.
## [0.4.0] – 2026-12-04

### Hinzugefügt

- **Gerätewechsel per QR/Code:** Die verschlüsselte Key-Sicherung wird über einen
  kurzlebigen Relay (10 Minuten, einmalig, max. 2 MiB) übertragen. Das
  Zufallsgeheimnis steckt nur im QR/Code, der Server sieht nur Ciphertext.
  Optionaler Kamera-Scan (BarcodeDetector), sonst Code einfügen.
- **Alle anderen Sitzungen abmelden:** beendet alle anderen Geräte sofort,
  inklusive Call-Cleanup und Key-Rotation; die aktuelle Sitzung bleibt.
## [0.3.1] – 2026-12-04

### Behoben

- Ausgehender Anruf: Der Anrufer erhielt kein `call.updated(active)`/`call.ended`
  und blieb auf „Klingelt …“. Der Initiator-Ausschluss gilt jetzt nur noch beim
  Invite.
- Gruppenanruf: „Verlassen“ beendet nicht mehr den gesamten Anruf. Der letzte
  Teilnehmer räumt serverseitig auf; der Initiator kann „Für alle beenden“.
- Presence-Integrationstest stabilisiert (längere Frist, gezieltes Wiederholen).
## [0.3.0 / 0.6.0] – 2026-12-03

### Hinzugefügt

- **Client 0.3.0**
  - Eingehende Anrufe klingeln (Karte, Countdown, Klingelton, Annehmen/Ablehnen/Besetzt).
  - Anrufhistorie mit Richtung, Status, Dauer und Zurückrufen.
  - Web Push für Anrufe und Nachrichten bei geschlossenem Tab/gesperrtem Handy.
  - Sprung zur zitierten Nachricht, Ungelesen-Trenner, „Zu neuen Nachrichten“.
  - Datei-/Bildvorschau, PDF/Text-Vorschau, Drag & Drop, Einfügen aus der Zwischenablage.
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
- **Manager 0.6.0**
  - Systemzustand-Panel: TLS-Restlaufzeit, Tailscale, Backup-Alter (lokal und
    off-site), Datenträger, Watchdog, `readyz`-Latenz.
  - HTTP/3-Firewallregel (`Nexus Native HTTPS UDP`, UDP 8443) für Tailnet, LAN
    und Public.
  - Korrekter MIME-Typ für `manifest.webmanifest` (PWA-Installation).
  - Wartungsaktionen im Systemzustand (Backup, Off-site, Restore-Drill, Alarmtest, Watchdog, Zertifikat).
  - Log-Suche, Level-Filter, Kopieren und Export.
- **Betrieb**
  - Wöchentliche Zertifikatserneuerung (nur bei < 25 Tagen Restlaufzeit).
  - Watchdog-Wiederholung korrigiert (unbegrenzt alle 5 Minuten).
  - Autostart-Wrapper wartet auf Tailscale, bevor der Stack startet.
  - Push-Alarmierung (ntfy/Webhook) für Watchdog, Zertifikat und Backup.
  - Verschlüsseltes Off-site-Backup (AES-256/PBKDF2) auf separates Laufwerk,
    inkl. Verifikation und Aufbewahrung.
  - Runbook, Tailscale-ACL-Empfehlung und Signing-Optionen dokumentiert.
  - Registrierung geschlossen; neue Konten nur über den Manager.
  - Push-Alarmierung (ntfy) aktiv, Restore-Drill automatisiert.
  - Git-Repository mit Remote und GitHub-CI.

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
