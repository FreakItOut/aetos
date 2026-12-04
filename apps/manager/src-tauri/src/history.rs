//! Lokaler Verlauf der Health-Snapshots für die Sparklines im Systemzustand.
//!
//! Ablage: `<dataDir>/manager/health-history.jsonl` (eine JSON-Zeile pro
//! Messung). Es wird höchstens einmal pro Minute geschrieben und auf die
//! letzten 24 Stunden begrenzt. Die Datei enthält keine Secrets, nur
//! Messwerte (Datenträger, `readyz`-Latenz, Backup-Alter).

use std::fs;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};

use crate::health::SystemHealth;

pub const HISTORY_DIR: &str = "manager";
pub const HISTORY_FILE: &str = "health-history.jsonl";
/// Aufbewahrung des Verlaufs.
pub const MAX_AGE_HOURS: i64 = 24;
/// 24 h im 1-Minuten-Takt plus etwas Reserve.
pub const MAX_SAMPLES: usize = (MAX_AGE_HOURS as usize) * 60 + 10;
/// Mindestabstand zwischen zwei gespeicherten Messungen.
pub const MIN_INTERVAL_SECS: i64 = 60;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HealthSample {
    /// RFC 3339 (UTC) der Messung.
    pub at: String,
    /// Freier Platz auf Laufwerk C: in Prozent (None = nicht verfügbar).
    pub disk_c_free_percent: Option<f64>,
    /// Latenz von `GET /readyz` in Millisekunden.
    pub readyz_latency_ms: Option<u64>,
    /// Alter des neuesten lokalen Backups in Stunden.
    pub backup_age_hours: Option<f64>,
    /// Alter des letzten erfolgreichen Off-site-Backups in Stunden.
    pub offsite_age_hours: Option<f64>,
}

pub fn history_path(data_dir: &Path) -> PathBuf {
    data_dir.join(HISTORY_DIR).join(HISTORY_FILE)
}

/// Baut eine kompakte Messung aus dem vollständigen Health-Snapshot.
pub fn sample(snapshot: &SystemHealth, now: DateTime<Utc>) -> HealthSample {
    HealthSample {
        at: now.to_rfc3339(),
        disk_c_free_percent: snapshot
            .disks
            .iter()
            .find(|disk| disk.name.eq_ignore_ascii_case("C") && disk.error.is_none())
            .map(|disk| disk.free_percent),
        readyz_latency_ms: snapshot.server.latency_ms,
        backup_age_hours: snapshot.local_backup.age_hours,
        offsite_age_hours: snapshot.offsite_backup.age_hours,
    }
}

/// Liest alle gültigen Zeilen; kaputte Zeilen werden übersprungen.
pub fn load(data_dir: &Path) -> Vec<HealthSample> {
    let Ok(text) = fs::read_to_string(history_path(data_dir)) else {
        return Vec::new();
    };
    text.lines()
        .filter_map(|line| serde_json::from_str::<HealthSample>(line.trim()).ok())
        .collect()
}

/// Entfernt Einträge älter als 24 h und begrenzt die Anzahl (älteste zuerst).
pub fn rotate(entries: Vec<HealthSample>, now: DateTime<Utc>) -> Vec<HealthSample> {
    let cutoff = now - Duration::hours(MAX_AGE_HOURS);
    let mut kept: Vec<HealthSample> = entries
        .into_iter()
        .filter(|entry| match parse_at(&entry.at) {
            Some(at) => at >= cutoff && at <= now + Duration::minutes(5),
            None => false,
        })
        .collect();
    if kept.len() > MAX_SAMPLES {
        kept.drain(0..kept.len() - MAX_SAMPLES);
    }
    kept
}

/// Liest den Verlauf, rotiert und hängt – höchstens einmal pro Minute – eine
/// neue Messung an. Fehler werden vom Aufrufer ignoriert (Health bleibt nutzbar).
pub fn append(data_dir: &Path, snapshot: &SystemHealth) -> Result<(), String> {
    let now = Utc::now();
    let existing = load(data_dir);
    let mut entries = rotate(existing.clone(), now);
    let recent = entries
        .last()
        .and_then(|entry| parse_at(&entry.at))
        .map(|at| (now - at).num_seconds() < MIN_INTERVAL_SECS)
        .unwrap_or(false);
    if !recent {
        entries.push(sample(snapshot, now));
    }
    if entries == existing {
        return Ok(());
    }
    write(data_dir, &entries)
}

fn write(data_dir: &Path, entries: &[HealthSample]) -> Result<(), String> {
    let path = history_path(data_dir);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Verlauf-Ordner: {error}"))?;
    }
    let mut text = String::with_capacity(entries.len() * 120);
    for entry in entries {
        let line =
            serde_json::to_string(entry).map_err(|error| format!("Verlauf serialisieren: {error}"))?;
        text.push_str(&line);
        text.push('\n');
    }
    fs::write(&path, text).map_err(|error| format!("Verlauf schreiben: {error}"))
}

pub fn parse_at(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|at| at.with_timezone(&Utc))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::health::{
        CertHealth, DiskHealth, LocalBackupHealth, OffsiteBackupHealth, ServerHealth,
        TailscaleHealth, WatchdogHealth,
    };
    use chrono::TimeZone;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn utc(year: i32, month: u32, day: u32, hour: u32, minute: u32) -> DateTime<Utc> {
        Utc.from_utc_datetime(
            &chrono::NaiveDate::from_ymd_opt(year, month, day)
                .unwrap()
                .and_hms_opt(hour, minute, 0)
                .unwrap(),
        )
    }

    fn entry(at: DateTime<Utc>) -> HealthSample {
        HealthSample {
            at: at.to_rfc3339(),
            disk_c_free_percent: Some(42.0),
            readyz_latency_ms: Some(12),
            backup_age_hours: Some(3.5),
            offsite_age_hours: None,
        }
    }

    fn snapshot() -> SystemHealth {
        SystemHealth {
            checked_at: utc(2026, 12, 4, 10, 0).to_rfc3339(),
            cert: CertHealth {
                path: String::new(),
                present: false,
                days_remaining: None,
                not_after: None,
                error: None,
            },
            tailscale: TailscaleHealth {
                installed: false,
                backend_state: None,
                ip: None,
                hostname: None,
                error: None,
            },
            local_backup: LocalBackupHealth {
                root: String::new(),
                present: true,
                id: None,
                age_hours: Some(8.0),
                modified_at: None,
                error: None,
            },
            offsite_backup: OffsiteBackupHealth {
                log_path: String::new(),
                target: String::new(),
                present: true,
                file: None,
                ran_at: None,
                age_hours: Some(7.0),
                file_exists: true,
                error: None,
            },
            disks: vec![
                DiskHealth {
                    name: "C".into(),
                    total_bytes: 100,
                    free_bytes: 25,
                    free_percent: 25.0,
                    error: None,
                },
                DiskHealth {
                    name: "D".into(),
                    total_bytes: 100,
                    free_bytes: 90,
                    free_percent: 90.0,
                    error: None,
                },
            ],
            watchdog: WatchdogHealth {
                log_path: String::new(),
                last_line: None,
                last_restart: None,
                desktop_flag: false,
                flag_path: String::new(),
                error: None,
            },
            server: ServerHealth {
                url: String::new(),
                reachable: true,
                status_code: Some(200),
                latency_ms: Some(12),
                error: None,
            },
        }
    }

    #[test]
    fn sample_extracts_disk_c_latency_and_backup_age() {
        let value = sample(&snapshot(), utc(2026, 12, 4, 10, 0));
        assert_eq!(value.disk_c_free_percent, Some(25.0));
        assert_eq!(value.readyz_latency_ms, Some(12));
        assert_eq!(value.backup_age_hours, Some(8.0));
        assert_eq!(value.offsite_age_hours, Some(7.0));
        assert_eq!(value.at, utc(2026, 12, 4, 10, 0).to_rfc3339());
    }

    #[test]
    fn sample_ignores_missing_or_broken_disk_c() {
        let mut health = snapshot();
        health.disks.clear();
        let value = sample(&health, utc(2026, 12, 4, 10, 0));
        assert_eq!(value.disk_c_free_percent, None);

        let mut health = snapshot();
        health.disks[0].error = Some("nicht verfügbar".into());
        let value = sample(&health, utc(2026, 12, 4, 10, 0));
        assert_eq!(value.disk_c_free_percent, None);
    }

    #[test]
    fn rotate_drops_older_than_24h_and_caps_count() {
        let now = utc(2026, 12, 4, 12, 0);
        let entries = vec![
            entry(now - Duration::hours(25)),
            entry(now - Duration::hours(24)),
            entry(now - Duration::hours(2)),
            entry(now),
        ];
        let kept = rotate(entries, now);
        assert_eq!(kept.len(), 3);
        assert_eq!(kept.first().unwrap().at, (now - Duration::hours(24)).to_rfc3339());

        let many: Vec<HealthSample> = (0..(MAX_SAMPLES + 25))
            .map(|index| entry(now - Duration::seconds(index as i64)))
            .collect();
        assert_eq!(rotate(many, now).len(), MAX_SAMPLES);
    }

    #[test]
    fn rotate_skips_invalid_timestamps_and_future_jumps() {
        let now = utc(2026, 12, 4, 12, 0);
        let mut broken = entry(now);
        broken.at = "kein datum".into();
        let mut future = entry(now + Duration::hours(2));
        future.at = (now + Duration::hours(2)).to_rfc3339();
        let kept = rotate(vec![broken, future, entry(now)], now);
        assert_eq!(kept.len(), 1);
    }

    #[test]
    fn append_writes_one_line_and_respects_one_minute_cadence() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-history-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);

        let health = snapshot();
        append(&dir, &health).unwrap();
        let first = load(&dir);
        assert_eq!(first.len(), 1);
        assert!(history_path(&dir).is_file());

        // Direkt danach: kein zweiter Eintrag.
        append(&dir, &health).unwrap();
        assert_eq!(load(&dir).len(), 1);

        // Alten Eintrag simulieren, damit der nächste Lauf schreibt.
        let mut old = first;
        old[0].at = (Utc::now() - Duration::minutes(5)).to_rfc3339();
        write(&dir, &old).unwrap();
        append(&dir, &health).unwrap();
        assert_eq!(load(&dir).len(), 2);

        let text = fs::read_to_string(history_path(&dir)).unwrap();
        assert!(text.ends_with('\n'));
        assert!(!text.contains("password"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn append_skips_recent_but_still_rotates_old_entries() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-history-rotate-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        let now = Utc::now();
        let mut recent = entry(now - Duration::seconds(10));
        recent.disk_c_free_percent = Some(99.0);
        let old = entry(now - Duration::hours(30));
        write(&dir, &[old, recent]).unwrap();

        append(&dir, &snapshot()).unwrap();
        let entries = load(&dir);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].disk_c_free_percent, Some(99.0));
        let _ = fs::remove_dir_all(&dir);
    }
}
