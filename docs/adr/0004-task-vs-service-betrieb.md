# ADR 0004 — Task- vs. Dienst-Betrieb des lokalen Stacks

- **Status:** Accepted
- **Datum:** 2026-12-06
- **Betrifft:** `apps/manager` (Native-Steuerung), `docs/RUNBOOK.md`,
  `docs/NATIVE-LITE.md`

## Kontext

Der native Lite-Stack (Postgres, Garnet, SeaweedFS, LiveKit, API, Web/Proxy)
soll nach einem Windows-Update oder Stromausfall von selbst wieder laufen.
Zwei Betriebsformen sind möglich: **Windows-Aufgaben** (Task Scheduler, läuft im
angemeldeten Benutzerkontext) und ein **Windows-Dienst** (`LocalSystem`, läuft
ohne Anmeldung). Der Datenordner wird per ACL bewusst auf den aktuellen
Benutzer beschränkt.

## Entscheidung

1. **Default ist der Task-Betrieb.** Autostart und Watchdog laufen als
   Aufgaben (`Nexus Native Autostart`, `Nexus Native Watchdog`). Sie laufen im
   Benutzerkontext, haben Zugriff auf den gehärteten Datenordner und brauchen
   keinen UAC-Eingriff.
2. **Der Dienst ist optional und nie automatisch aktiv.** Installation
   ausschließlich über den Manager nach Bestätigung und genau einem
   UAC-Dialog; bei Erfolg werden die beiden Tasks deaktiviert, damit es keine
   doppelten Starts gibt.
3. **Dienst-Kommandozeile** ist `nexus-manager.exe --native-service`
   (`LocalSystem`, Start `auto`) mit sauberem Stop über
   `<dataDir>\native\service.stop` und PID-Datei
   `<dataDir>\native\service.pid`.
4. **ACL-Konflikt ist ein harter Fehler, kein stiller Defekt.** Kann
   `LocalSystem` den Datenordner nicht lesen/schreiben
   (`icacls … /findsid "*S-1-5-18"`), verweigert der Manager die Installation
   mit genau diesem Hinweis und rollt zurück (Dienst löschen, Tasks wieder
   aktivieren).
5. **Loop-Semantik:** Stack starten → auf Ende warten → bei Fehler mit Backoff
   `10 s → max. 120 s` neu starten. Ein Rollback-Fehler wird im Fehlertext
   genannt, nie verschluckt.

## Folgen

- **Positiv:** Ein Klick genügt im Normalfall; kein Dienst-Zwang, keine
  Rechteausweitung im Default.
- **Positiv:** Der Dienst kann echte „ohne Login"-Verfügbarkeit liefern, wenn
  ein Betreiber sie ausdrücklich will.
- **Negativ:** Zwei Betriebsformen bedeuten zwei Diagnosepfade (Tasks vs.
  `sc.exe query AetosServer`).
- **Negativ:** Wer den Dienst will, muss die ACL-Härtung bewusst schwächen —
  dokumentiert mit vorheriger Backup- und Risikoabwägung.
- **Risiko:** Ein halb installierter Dienst ohne Rollback würde den Stack
  doppelt starten; der Rollback ist deshalb Teil der Installation.

## Alternativen

- **Nur Dienst:** robusteste „ohne Login"-Variante, aber ACL-, Rechte- und
  UAC-Aufwand für jeden Nutzer. Verworfen als Default.
- **Nur Tasks:** einfachste Variante, startet aber erst nach Anmeldung.
  Bleibt Fallback, ist aber nicht „Server läuft immer".
- **NSSM/WinSW als Wrapper:** zusätzliche Fremdabhängigkeit und eigener
  Updatepfad. Verworfen; der Manager bringt den Loop selbst mit.
