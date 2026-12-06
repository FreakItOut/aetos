//! Wartungszustand für das Dashboard: liest die Logs der Ops-Skripte
//! (Retention, DB-Wartung, Speicher-Bericht) und die Dauer des letzten
//! Restore-Drills. Rein lesend, keine Prozess-/Schreibzugriffe.
//!
//! Die Protokolle sind einfache Textzeilen `[YYYY-MM-DD HH:MM:SS] Text`.
//! `parse_*`-Funktionen sind absichtlich von der Datei-/Pfadlogik getrennt,
//! damit sie ohne Dateisystem testbar sind.

use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use chrono::{Local, NaiveDateTime, TimeZone};
use serde::Serialize;

/// Maximale Logmenge, die rückwärts gelesen wird (die letzten 256 KiB).
const READ_LIMIT: u64 = 256 * 1024;

pub const RETENTION_LOG: &str = "retention.log";
pub const DB_MAINTENANCE_LOG: &str = "db-maintenance.log";
pub const STORAGE_REPORT_LOG: &str = "storage-report.log";
pub const STORAGE_REPORT_FILE: &str = "storage-report.txt";
pub const RESTORE_DRILL_LOG: &str = "restore-drill.log";

/// Ergebnis eines Wartungs-Logs: wann zuletzt gelaufen, mit welchem Resultat.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceEntry {
    /// Skript-ID (`retention`, `dbMaintenance`, `storageReport`).
    pub id: String,
    pub log_path: String,
    pub present: bool,
    /// Zeit des letzten `START …`-Eintrags (lokale Zeit, ISO).
    pub last_run_at: Option<String>,
    /// Zeit des letzten `ERGEBNIS: …`-Eintrags (lokale Zeit, ISO).
    pub last_finished_at: Option<String>,
    /// "ok" | "dry-run" | "fehler" | "unbekannt".
    pub outcome: Option<String>,
    /// Kurzresultat (die letzte Ergebniszeile ohne Zeitstempel).
    pub summary: Option<String>,
    /// Fehler beim lesen (fehlende Datei ist kein Fehler).
    pub error: Option<String>,
}

/// Archiv-/Laufzeit-Info des letzten Restore-Drills.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreDrillEntry {
    pub log_path: String,
    pub present: bool,
    /// Zeit der letzten ERFOLGREICH-Zeile (ISO).
    pub last_success_at: Option<String>,
    /// Dauer in Sekunden zwischen dem ersten und letzten Log-Eintrag des Laufs.
    pub duration_seconds: Option<u64>,
    /// Dieselbe Dauer menschenlesbar (z. B. "3 Min. 45 s").
    pub duration_label: Option<String>,
    /// Archiv, das zuletzt erfolgreich geprüft wurde.
    pub archive: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceReport {
    pub checked_at: String,
    pub retention: MaintenanceEntry,
    pub db_maintenance: MaintenanceEntry,
    pub storage_report: MaintenanceEntry,
    pub restore_drill: RestoreDrillEntry,
}

fn strip_bom(text: &str) -> &str {
    text.strip_prefix('\u{feff}').unwrap_or(text)
}

/// Zerlegt eine Logzeile in `(Zeit, Text)`; `None`, wenn kein Zeitstempel.
pub fn split_log_line(line: &str) -> Option<(NaiveDateTime, String)> {
    let line = line.trim();
    if !line.starts_with('[') {
        return None;
    }
    let close = line.find(']')?;
    let stamp = line[1..close].trim();
    let parsed = NaiveDateTime::parse_from_str(stamp, "%Y-%m-%d %H:%M:%S").ok()?;
    Some((parsed, line[close + 1..].trim().to_string()))
}

/// Alle `(Zeit, Text)`-Einträge in Dateireihenfolge.
pub fn parse_log_lines(text: &str) -> Vec<(NaiveDateTime, String)> {
    strip_bom(text).lines().filter_map(split_log_line).collect()
}

fn naive_to_iso(value: NaiveDateTime) -> String {
    Local
        .from_local_datetime(&value)
        .single()
        .map(|local| local.to_rfc3339())
        .unwrap_or_else(|| value.format("%Y-%m-%dT%H:%M:%S").to_string())
}

/// Parst das Ergebnis aus den Logzeilen. Die letzte `START`-/`ERGEBNIS`-Zeile
/// gewinnt; ein fehlendes `ERGEBNIS` heißt "unbekannt" (z. B. Abbruch).
pub fn summarize_log(
    text: &str,
) -> (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
) {
    let entries = parse_log_lines(text);
    let mut started: Option<NaiveDateTime> = None;
    let mut finished: Option<NaiveDateTime> = None;
    let mut outcome: Option<String> = None;
    let mut summary: Option<String> = None;
    for (stamp, message) in entries {
        if message.starts_with("START ") || message.starts_with("START:") {
            started = Some(stamp);
            finished = None;
            outcome = None;
            summary = None;
        } else if let Some(rest) = message.strip_prefix("ERGEBNIS:") {
            finished = Some(stamp);
            let rest = rest.trim();
            let (kind, detail) = match rest.split_once(" - ") {
                Some((kind, detail)) => (kind.trim(), detail.trim()),
                None => (rest, ""),
            };
            outcome = Some(kind.to_string());
            summary = Some(if detail.is_empty() {
                rest.to_string()
            } else {
                detail.to_string()
            });
        }
    }
    (
        started.map(naive_to_iso),
        finished.map(naive_to_iso),
        outcome,
        summary,
    )
}

fn read_tail(path: &Path, max_bytes: u64) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let length = file.metadata().map(|meta| meta.len()).unwrap_or(0);
    let start = length.saturating_sub(max_bytes);
    file.seek(SeekFrom::Start(start))
        .map_err(|error| error.to_string())?;
    let mut buffer = Vec::new();
    file.take(max_bytes)
        .read_to_end(&mut buffer)
        .map_err(|error| error.to_string())?;
    Ok(String::from_utf8_lossy(&buffer).to_string())
}

/// Liest einen Wartungs-Log. Fehlt die Datei, ist das kein Fehler.
pub fn maintenance_entry(id: &str, log_path: &Path) -> MaintenanceEntry {
    let mut entry = MaintenanceEntry {
        id: id.to_string(),
        log_path: log_path.display().to_string(),
        present: false,
        last_run_at: None,
        last_finished_at: None,
        outcome: None,
        summary: None,
        error: None,
    };
    if !log_path.is_file() {
        return entry;
    }
    entry.present = true;
    match read_tail(log_path, READ_LIMIT) {
        Ok(text) => {
            let (started, finished, outcome, summary) = summarize_log(&text);
            entry.last_run_at = started;
            entry.last_finished_at = finished;
            entry.outcome = outcome;
            entry.summary = summary;
        }
        Err(error) => entry.error = Some(format!("Log lesen: {error}")),
    }
    entry
}

/// Dauer eines Restore-Drills aus den Logzeilen.
///
/// Der Drill schreibt keine explizite Dauer; gemessen wird zwischen der
/// letzten `ERFOLGREICH`/`FEHLER`-(Abschluss-)Zeile und der ersten Zeile des
/// Laufs (`Pruefe …`). Liegt kein erfolgreicher Lauf vor, bleibt die Dauer
/// leer.
pub fn parse_restore_drill(text: &str) -> RestoreDrillEntry {
    let entries = parse_log_lines(text);
    let mut current_start: Option<NaiveDateTime> = None;
    let mut success_at: Option<NaiveDateTime> = None;
    let mut success_archive: Option<String> = None;
    let mut duration: Option<u64> = None;

    for (stamp, message) in entries {
        if message.starts_with("Pruefe ") {
            current_start = Some(stamp);
            continue;
        }
        if let Some(rest) = message.strip_prefix("ERFOLGREICH:") {
            success_at = Some(stamp);
            success_archive = rest
                .trim()
                .split_whitespace()
                .next()
                .map(str::to_string)
                .filter(|value| !value.is_empty());
            if let Some(start) = current_start {
                let seconds = (stamp - start).num_seconds();
                if seconds >= 0 {
                    duration = Some(seconds as u64);
                }
            }
            current_start = None;
        }
    }

    RestoreDrillEntry {
        log_path: String::new(),
        present: false,
        last_success_at: success_at.map(naive_to_iso),
        duration_seconds: duration,
        duration_label: duration.map(format_duration),
        archive: success_archive,
        error: None,
    }
}

/// Liest den Restore-Drill-Log.
pub fn restore_drill_entry(log_path: &Path) -> RestoreDrillEntry {
    let mut entry = RestoreDrillEntry {
        log_path: log_path.display().to_string(),
        present: false,
        last_success_at: None,
        duration_seconds: None,
        duration_label: None,
        archive: None,
        error: None,
    };
    if !log_path.is_file() {
        return entry;
    }
    entry.present = true;
    match read_tail(log_path, READ_LIMIT) {
        Ok(text) => {
            let parsed = parse_restore_drill(&text);
            entry.last_success_at = parsed.last_success_at;
            entry.duration_seconds = parsed.duration_seconds;
            entry.duration_label = parsed.duration_label;
            entry.archive = parsed.archive;
        }
        Err(error) => entry.error = Some(format!("Log lesen: {error}")),
    }
    entry
}

/// Gesamter Wartungszustand für das Dashboard (nur lesend).
pub fn report(data_dir: &Path) -> MaintenanceReport {
    MaintenanceReport {
        checked_at: chrono::Utc::now().to_rfc3339(),
        retention: maintenance_entry("retention", &data_dir.join(RETENTION_LOG)),
        db_maintenance: maintenance_entry("dbMaintenance", &data_dir.join(DB_MAINTENANCE_LOG)),
        storage_report: maintenance_entry("storageReport", &data_dir.join(STORAGE_REPORT_LOG)),
        restore_drill: restore_drill_entry(&data_dir.join(RESTORE_DRILL_LOG)),
    }
}

/// Pfad des zuletzt geschriebenen Speicher-Berichts (Text, für die UI).
pub fn storage_report_path(data_dir: &Path) -> PathBuf {
    data_dir.join(STORAGE_REPORT_FILE)
}

/// Liest den zuletzt geschriebenen Speicher-Bericht (max. 128 KiB).
pub fn storage_report_text(data_dir: &Path) -> Option<String> {
    let path = storage_report_path(data_dir);
    if !path.is_file() {
        return None;
    }
    read_tail(&path, 128 * 1024).ok()
}

/// Dauer menschenlesbar formatieren ("2 Min. 5 s", "45 s", "1 Std. 3 Min.").
pub fn format_duration(seconds: u64) -> String {
    if seconds < 60 {
        return format!("{seconds} s");
    }
    let minutes = seconds / 60;
    if minutes < 60 {
        let rest = seconds % 60;
        if rest == 0 {
            return format!("{minutes} Min.");
        }
        return format!("{minutes} Min. {rest} s");
    }
    let hours = minutes / 60;
    let rest = minutes % 60;
    if rest == 0 {
        return format!("{hours} Std.");
    }
    format!("{hours} Std. {rest} Min.")
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOG: &str = "\u{feff}[2026-11-01 04:15:00] START Retention (DryRun=False)\n\
[2026-11-01 04:15:02] Lokale Backups: 2 gefunden, 1 behalten, 1 loeschen\n\
[2026-11-01 04:15:03] ERGEBNIS: ok - lokal:1/2; audit:3 geloescht\n";

    #[test]
    fn parses_log_line_and_bom() {
        let entries = parse_log_lines(LOG);
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].1, "START Retention (DryRun=False)");
        assert!(split_log_line("kein Zeitstempel").is_none());
        assert!(split_log_line("[2026-13-01 00:00:00] kaputt").is_none());
    }

    #[test]
    fn summarizes_last_start_and_result() {
        let (started, finished, outcome, summary) = summarize_log(LOG);
        assert!(started.is_some());
        assert!(finished.is_some());
        assert_eq!(outcome.as_deref(), Some("ok"));
        assert_eq!(summary.as_deref(), Some("lokal:1/2; audit:3 geloescht"));
    }

    #[test]
    fn latest_run_wins_and_unfinished_run_is_unknown() {
        let text = "[2026-11-01 04:15:00] START Retention\n\
[2026-11-01 04:15:03] ERGEBNIS: ok - alt\n\
[2026-11-02 04:15:00] START Retention\n";
        let (started, finished, outcome, _) = summarize_log(text);
        assert_eq!(
            started.as_deref().map(|value| &value[..10]),
            Some("2026-11-02")
        );
        // Das neue START setzt das Ergebnis zurück: der Lauf ist offen.
        assert!(finished.is_none());
        assert!(outcome.is_none());
    }

    #[test]
    fn detects_failure_and_dry_run_outcomes() {
        let failure = "[2026-11-01 04:15:00] START Retention\n\
[2026-11-01 04:15:03] ERGEBNIS: fehler - DB weg\n";
        let (_, _, outcome, summary) = summarize_log(failure);
        assert_eq!(outcome.as_deref(), Some("fehler"));
        assert_eq!(summary.as_deref(), Some("DB weg"));

        let dry = "[2026-11-01 04:15:00] START Retention (DryRun=True)\n\
[2026-11-01 04:15:03] ERGEBNIS: dry-run - lokal:1/2\n";
        let (_, _, outcome, _) = summarize_log(dry);
        assert_eq!(outcome.as_deref(), Some("dry-run"));
    }

    #[test]
    fn measures_restore_drill_duration_between_first_and_last_line() {
        let text = "[2026-12-03 05:00:00] Pruefe nexus-20261203T020001Z.tar.gz.enc\n\
[2026-12-03 05:00:02] SHA256 ok\n\
[2026-12-03 05:03:40] Kernpruefung ok: users=3 conversations=2 messages=40\n\
[2026-12-03 05:03:45] ERFOLGREICH: nexus-20261203T020001Z.tar.gz.enc (531 MiB) in nexus_restore_drill_x restauriert und geprueft\n\
[2026-12-03 05:03:46] Temp-Datenbank entfernt: nexus_restore_drill_x\n";
        let parsed = parse_restore_drill(text);
        assert_eq!(parsed.duration_seconds, Some(225));
        assert_eq!(parsed.duration_label.as_deref(), Some("3 Min. 45 s"));
        assert_eq!(
            parsed.archive.as_deref(),
            Some("nexus-20261203T020001Z.tar.gz.enc")
        );
        assert!(parsed.last_success_at.is_some());
    }

    #[test]
    fn missing_or_failed_drill_has_no_duration() {
        let parsed = parse_restore_drill(
            "[2026-12-03 05:00:00] Pruefe x\n[2026-12-03 05:00:09] FEHLER: kaputt\n",
        );
        assert!(parsed.duration_seconds.is_none());
        assert!(parsed.duration_label.is_none());
        assert!(parsed.last_success_at.is_none());
    }

    #[test]
    fn formats_durations() {
        assert_eq!(format_duration(9), "9 s");
        assert_eq!(format_duration(125), "2 Min. 5 s");
        assert_eq!(format_duration(180), "3 Min.");
        assert_eq!(format_duration(3_900), "1 Std. 5 Min.");
        assert_eq!(format_duration(7_200), "2 Std.");
    }

    #[test]
    fn missing_logs_are_reported_without_error() {
        let dir = std::env::temp_dir().join(format!("nexus-maint-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let report = report(&dir);
        assert!(!report.retention.present);
        assert!(report.retention.error.is_none());
        assert!(!report.restore_drill.present);
        assert!(storage_report_text(&dir).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_logs_from_disk() {
        let dir = std::env::temp_dir().join(format!("nexus-maint-read-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(RETENTION_LOG), LOG).unwrap();
        fs::write(dir.join(STORAGE_REPORT_FILE), "Bericht\n").unwrap();
        let report = report(&dir);
        assert!(report.retention.present);
        assert_eq!(report.retention.outcome.as_deref(), Some("ok"));
        assert_eq!(storage_report_text(&dir).as_deref(), Some("Bericht\n"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_restore_drill_matches_the_real_log_shape() {
        // Zeilen wie im echten `restore-drill.log` (Ablauf 01.12.2026).
        let text = "[2026-12-06 01:13:34] Pruefe nexus-20261204T020001Z.tar.gz.enc\n\
[2026-12-06 01:13:36] SHA256 ok\n\
[2026-12-06 01:13:36] Entschluesselung ok\n\
[2026-12-06 01:13:36] Archivstruktur ok\n\
[2026-12-06 01:13:36] pg_restore --list ok\n\
[2026-12-06 01:13:38] Temp-Datenbank angelegt: nexus_restore_drill_20261206011336\n\
[2026-12-06 01:13:38] Restore in Temp-DB ok\n\
[2026-12-06 01:13:38] Kernpruefung ok: users=6 conversations=3 messages=43 audit_log=vorhanden\n\
[2026-12-06 01:13:38] Login-Daten ok: 6 Benutzer mit Passwort, Sessions-Datensaetze=51\n\
[2026-12-06 01:13:38] ERFOLGREICH: nexus-20261204T020001Z.tar.gz.enc (530.7 MiB) in nexus_restore_drill_x restauriert und geprueft\n\
[2026-12-06 01:13:39] Temp-Datenbank entfernt: nexus_restore_drill_x\n";
        let parsed = parse_restore_drill(text);
        assert_eq!(parsed.duration_seconds, Some(4));
        assert_eq!(parsed.duration_label.as_deref(), Some("4 s"));
        assert_eq!(
            parsed.archive.as_deref(),
            Some("nexus-20261204T020001Z.tar.gz.enc")
        );
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "real: liest die echten Ops-Logs unter C:\\ProgramData\\Nexus"]
    fn live_maintenance_report_reads_real_logs() {
        let data_dir = Path::new(r"C:\ProgramData\Nexus");
        if !data_dir.is_dir() {
            return;
        }
        let report = report(data_dir);
        // Der Speicher-Bericht muss lesbar sein, wenn er existiert.
        if report.storage_report.present {
            assert!(report.storage_report.error.is_none());
        }
        if report.restore_drill.present {
            let entry = restore_drill_entry(&data_dir.join(RESTORE_DRILL_LOG));
            assert!(entry.error.is_none() || entry.last_success_at.is_none());
        }
        // Ein vorhandener Log mit Abschluss muss ein Resultat liefern.
        for item in [&report.retention, &report.db_maintenance] {
            if item.present && item.last_finished_at.is_some() {
                assert!(item.outcome.is_some(), "{} ohne Ergebnis", item.id);
            }
        }
    }
}
