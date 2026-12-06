//! Startup-Selbsttest des Managers.
//!
//! Fasst die vorhandenen Prüfmechanismen (Health-Snapshot, Aufgabenplanung,
//! `readyz`) zu einer kurzen Ampel-Liste zusammen. Es wird ausschließlich
//! gelesen; Reparaturen bleiben explizite Aktionen (`repairTasks`, Backup,
//! Zertifikat) und werden nur als Link (`action`) angeboten.
//!
//! Alle Schwellen liegen zentral in den Konstanten dieses Moduls, damit die
//! Bewertung ohne Serverumgebung testbar ist.

use std::path::Path;
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::health::SystemHealth;
use crate::model::ServerConfig;
use crate::tasks::{EnsureReport, TaskHealth};

/// Lokales Backup: < 30 h ok, < 54 h Warnung, sonst kritisch.
pub const LOCAL_BACKUP_OK_HOURS: f64 = 30.0;
pub const LOCAL_BACKUP_WARN_HOURS: f64 = 54.0;
/// Off-site-Backup: < 54 h ok, < 96 h Warnung, sonst kritisch.
pub const OFFSITE_BACKUP_OK_HOURS: f64 = 54.0;
pub const OFFSITE_BACKUP_WARN_HOURS: f64 = 96.0;
/// TLS-Zertifikat: > 20 Tage ok, > 7 Tage Warnung, sonst kritisch.
pub const CERT_OK_DAYS: f64 = 20.0;
pub const CERT_WARN_DAYS: f64 = 7.0;
/// Freier Speicher C:: >= 10 GB ok, >= 5 GB Warnung, sonst kritisch.
pub const DISK_OK_BYTES: u64 = 10 * 1024 * 1024 * 1024;
pub const DISK_WARN_BYTES: u64 = 5 * 1024 * 1024 * 1024;
/// Zusätzlich muss etwas Platz frei bleiben (< 8 % ist kritisch).
pub const DISK_BAD_PERCENT: f64 = 8.0;

const READYZ_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SelfTestLevel {
    Ok,
    Warn,
    Bad,
}

impl SelfTestLevel {
    pub fn worst(self, other: Self) -> Self {
        match (self, other) {
            (Self::Bad, _) | (_, Self::Bad) => Self::Bad,
            (Self::Warn, _) | (_, Self::Warn) => Self::Warn,
            _ => Self::Ok,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SelfTestItem {
    pub id: String,
    pub level: SelfTestLevel,
    pub title: String,
    pub detail: String,
    /// Passende Wartungsaktion für die UI (`backupNow`, `certRenew`,
    /// `repairTasks`, `offsiteBackup`, `watchdog`, …), nur bei Problemen.
    pub action: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SelfTestReport {
    pub checked_at: String,
    pub level: SelfTestLevel,
    /// Anzahl der Einträge mit Level `bad`.
    pub problems: usize,
    /// Anzahl der Einträge mit Level `warn`.
    pub warnings: usize,
    pub items: Vec<SelfTestItem>,
}

impl SelfTestReport {
    pub fn from_items(items: Vec<SelfTestItem>) -> Self {
        let mut level = SelfTestLevel::Ok;
        for item in &items {
            level = level.worst(item.level);
        }
        let problems = items
            .iter()
            .filter(|item| item.level == SelfTestLevel::Bad)
            .count();
        let warnings = items
            .iter()
            .filter(|item| item.level == SelfTestLevel::Warn)
            .count();
        Self {
            checked_at: Utc::now().to_rfc3339(),
            level,
            problems,
            warnings,
            items,
        }
    }

    /// Kurzfassung für Dashboard-Karte: „Alles ok“ / „3 Probleme“.
    pub fn summary(&self) -> String {
        if self.problems > 0 {
            return format!(
                "{} Problem{}",
                self.problems,
                if self.problems == 1 { "" } else { "e" }
            );
        }
        if self.warnings > 0 {
            return format!(
                "{} Warnung{}",
                self.warnings,
                if self.warnings == 1 { "" } else { "en" }
            );
        }
        "Alles ok".to_string()
    }

    pub fn all_ok(&self) -> bool {
        self.level == SelfTestLevel::Ok
    }
}

fn item(
    id: &str,
    level: SelfTestLevel,
    title: &str,
    detail: String,
    action: Option<&str>,
) -> SelfTestItem {
    SelfTestItem {
        id: id.into(),
        level,
        title: title.into(),
        detail,
        action: action.map(str::to_string),
    }
}

fn problem(item: SelfTestItem) -> SelfTestItem {
    if item.level == SelfTestLevel::Ok {
        SelfTestItem {
            action: None,
            ..item
        }
    } else {
        item
    }
}

// ── Reine Bewertungen (testbar) ─────────────────────────────────────────

pub fn evaluate_local_backup(age_hours: Option<f64>, present: bool) -> (SelfTestLevel, String) {
    if !present {
        return (
            SelfTestLevel::Bad,
            "Noch kein lokales Backup gefunden (Backup-Task prüfen).".into(),
        );
    }
    let Some(age) = age_hours.filter(|value| value.is_finite()) else {
        return (
            SelfTestLevel::Warn,
            "Alter des lokalen Backups ist nicht lesbar.".into(),
        );
    };
    if age < LOCAL_BACKUP_OK_HOURS {
        (
            SelfTestLevel::Ok,
            format!("Letztes lokales Backup {age:.1} h alt."),
        )
    } else if age < LOCAL_BACKUP_WARN_HOURS {
        (
            SelfTestLevel::Warn,
            format!(
                "Letztes lokales Backup {age:.1} h alt (Ziel: < {LOCAL_BACKUP_OK_HOURS:.0} h)."
            ),
        )
    } else {
        (
            SelfTestLevel::Bad,
            format!(
                "Letztes lokales Backup {age:.1} h alt (Grenze: {LOCAL_BACKUP_WARN_HOURS:.0} h)."
            ),
        )
    }
}

pub fn evaluate_offsite_backup(
    age_hours: Option<f64>,
    present: bool,
    file_exists: bool,
) -> (SelfTestLevel, String) {
    if !present {
        return (
            SelfTestLevel::Bad,
            "Noch kein erfolgreicher Off-site-Lauf protokolliert.".into(),
        );
    }
    if !file_exists {
        return (
            SelfTestLevel::Bad,
            "Off-site-Archiv fehlt am Ziel (Laufwerk/NAS prüfen).".into(),
        );
    }
    let Some(age) = age_hours.filter(|value| value.is_finite()) else {
        return (
            SelfTestLevel::Warn,
            "Alter des Off-site-Backups ist nicht lesbar.".into(),
        );
    };
    if age < OFFSITE_BACKUP_OK_HOURS {
        (
            SelfTestLevel::Ok,
            format!("Off-site-Backup {age:.1} h alt."),
        )
    } else if age < OFFSITE_BACKUP_WARN_HOURS {
        (
            SelfTestLevel::Warn,
            format!("Off-site-Backup {age:.1} h alt (Ziel: < {OFFSITE_BACKUP_OK_HOURS:.0} h)."),
        )
    } else {
        (
            SelfTestLevel::Bad,
            format!("Off-site-Backup {age:.1} h alt (Grenze: {OFFSITE_BACKUP_WARN_HOURS:.0} h)."),
        )
    }
}

pub fn evaluate_cert(
    days_remaining: Option<f64>,
    present: bool,
    required: bool,
) -> (SelfTestLevel, String) {
    if !present {
        return if required {
            (
                SelfTestLevel::Bad,
                "TLS-Zertifikat fehlt, wird im aktiven Modus aber benötigt.".into(),
            )
        } else {
            (
                SelfTestLevel::Ok,
                "Kein TLS-Zertifikat vorhanden (im aktiven Modus nicht nötig).".into(),
            )
        };
    }
    let Some(days) = days_remaining.filter(|value| value.is_finite()) else {
        return (
            SelfTestLevel::Warn,
            "Restlaufzeit des Zertifikats ist nicht lesbar.".into(),
        );
    };
    if days > CERT_OK_DAYS {
        (
            SelfTestLevel::Ok,
            format!("Zertifikat noch {days:.1} Tage gültig."),
        )
    } else if days > CERT_WARN_DAYS {
        (
            SelfTestLevel::Warn,
            format!("Zertifikat nur noch {days:.1} Tage gültig (Ziel: > {CERT_OK_DAYS:.0})."),
        )
    } else {
        (
            SelfTestLevel::Bad,
            format!("Zertifikat läuft in {days:.1} Tagen ab (Grenze: {CERT_WARN_DAYS:.0} Tage)."),
        )
    }
}

pub fn evaluate_disk(free_bytes: u64, free_percent: f64) -> (SelfTestLevel, String) {
    let free_gb = free_bytes as f64 / 1024.0 / 1024.0 / 1024.0;
    if free_percent < DISK_BAD_PERCENT {
        return (
            SelfTestLevel::Bad,
            format!("Nur {free_gb:.1} GB ({free_percent:.1} %) auf C: frei (Grenze: 8 %)."),
        );
    }
    if free_bytes >= DISK_OK_BYTES {
        (SelfTestLevel::Ok, format!("{free_gb:.1} GB auf C: frei."))
    } else if free_bytes >= DISK_WARN_BYTES {
        (
            SelfTestLevel::Warn,
            format!("Nur {free_gb:.1} GB auf C: frei (Ziel: > 10 GB)."),
        )
    } else {
        (
            SelfTestLevel::Bad,
            format!("Nur {free_gb:.1} GB auf C: frei (Grenze: 5 GB)."),
        )
    }
}

pub fn evaluate_readyz(
    status_code: Option<u16>,
    latency_ms: Option<u64>,
    stack_running: bool,
) -> (SelfTestLevel, String) {
    let timing = latency_ms
        .map(|ms| format!(" · {ms} ms"))
        .unwrap_or_default();
    match status_code {
        Some(200) => (SelfTestLevel::Ok, format!("readyz=200{timing}")),
        Some(code) if !stack_running => (
            SelfTestLevel::Warn,
            format!("readyz={code} · der Stack läuft nicht (kein Fehler, nur gestoppt)."),
        ),
        Some(code) => (
            SelfTestLevel::Bad,
            format!("readyz={code} statt 200{timing}"),
        ),
        None if !stack_running => (
            SelfTestLevel::Warn,
            "Stack ist gestoppt; readyz deshalb nicht erreichbar.".into(),
        ),
        None => (SelfTestLevel::Bad, "readyz nicht erreichbar.".into()),
    }
}

pub fn evaluate_database(reachable: bool, via_readyz: bool) -> (SelfTestLevel, String) {
    if reachable {
        let source = if via_readyz {
            "readyz bestätigt PostgreSQL"
        } else {
            "PostgreSQL-Port erreichbar"
        };
        (SelfTestLevel::Ok, source.into())
    } else {
        (
            SelfTestLevel::Bad,
            "Datenbank nicht erreichbar (native/logs/postgres.log prüfen).".into(),
        )
    }
}

/// Migrationsprotokoll (nur Native schreibt es). Keine Info = kein Problem,
/// solange die API keinen Schema-Check meldet.
pub fn evaluate_schema(
    log_text: Option<&str>,
    api_schema_ok: Option<bool>,
) -> (SelfTestLevel, String) {
    if let Some(ok) = api_schema_ok {
        return if ok {
            (
                SelfTestLevel::Ok,
                "API-Schema-Check meldet vollständig.".into(),
            )
        } else {
            (
                SelfTestLevel::Bad,
                "API-Schema-Check meldet fehlende Tabellen/Spalten (Migrationen ausführen).".into(),
            )
        };
    }
    let Some(text) = log_text.map(str::trim).filter(|text| !text.is_empty()) else {
        return (
            SelfTestLevel::Ok,
            "Kein Migrationsprotokoll vorhanden (Schema-Check nicht verfügbar).".into(),
        );
    };
    let last = text
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    let lower = last.to_lowercase();
    if lower.contains("fehlgeschlagen") || lower.contains("error") || lower.contains("failed") {
        (
            SelfTestLevel::Bad,
            format!("Letzte Migration fehlgeschlagen: {last}"),
        )
    } else if lower.contains("fertig") || lower.contains("erfolgreich") || lower.contains("ok") {
        (
            SelfTestLevel::Ok,
            format!("Migrationen zuletzt erfolgreich: {last}"),
        )
    } else {
        (
            SelfTestLevel::Warn,
            format!("Migrationsstatus unklar: {last}"),
        )
    }
}

pub fn evaluate_tasks(report: &EnsureReport) -> (SelfTestLevel, String) {
    if !report.supported {
        return (
            SelfTestLevel::Ok,
            "Aufgabenplanung nur unter Windows verfügbar.".into(),
        );
    }
    let broken: Vec<&str> = report
        .entries
        .iter()
        .filter(|entry| {
            matches!(
                entry.status,
                TaskHealth::Missing | TaskHealth::Mismatch | TaskHealth::Error
            )
        })
        .map(|entry| entry.name.as_str())
        .collect();
    if broken.is_empty() {
        return (
            SelfTestLevel::Ok,
            format!("{} Tasks vorhanden und korrekt.", report.entries.len()),
        );
    }
    let level = SelfTestLevel::Bad;
    (
        level,
        format!(
            "{} von {} Tasks fehlerhaft: {}",
            broken.len(),
            report.entries.len(),
            broken.join(", ")
        ),
    )
}

// ── readyz-Probe (Status + optionale Checks) ──────────────────────────

#[derive(Debug, Clone, Default)]
pub struct ReadyzProbe {
    pub status_code: Option<u16>,
    pub latency_ms: Option<u64>,
    /// `checks` aus der API-Antwort (`postgres`, `redis`, optional `schema`).
    pub checks: Option<Value>,
    pub error: Option<String>,
}

pub fn probe_readyz(config: &ServerConfig) -> ReadyzProbe {
    let url = format!(
        "{}/readyz",
        crate::config::base_url(config).trim_end_matches('/')
    );
    let client = match reqwest::blocking::Client::builder()
        .danger_accept_invalid_certs(crate::ops::insecure(config))
        .no_proxy()
        .timeout(READYZ_TIMEOUT)
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            return ReadyzProbe {
                error: Some(format!("HTTP-Client: {error}")),
                ..Default::default()
            };
        }
    };
    let started = std::time::Instant::now();
    match client.get(&url).send() {
        Ok(response) => {
            let status_code = Some(response.status().as_u16());
            let latency_ms = Some(u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX));
            let text = response.text().unwrap_or_default();
            let checks = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|value| value.get("checks").cloned());
            ReadyzProbe {
                status_code,
                latency_ms,
                checks,
                error: None,
            }
        }
        Err(error) => ReadyzProbe {
            error: Some(format!("readyz nicht erreichbar: {error}")),
            ..Default::default()
        },
    }
}

fn check_flag(checks: Option<&Value>, name: &str) -> Option<bool> {
    checks
        .and_then(|checks| checks.get(name))
        .and_then(|entry| entry.get("ok"))
        .and_then(Value::as_bool)
}

// ── Gesamtlauf ─────────────────────────────────────────────────────────

fn migrate_log(data_dir: &Path) -> Option<String> {
    let path = data_dir.join("native").join("logs").join("migrate.log");
    std::fs::read_to_string(path).ok()
}

/// Wertet einen bereits gelesenen Health-Snapshot aus (testbar, ohne I/O).
pub fn evaluate_snapshot(
    snapshot: &SystemHealth,
    readyz: &ReadyzProbe,
    tasks_report: &EnsureReport,
    cert_required: bool,
    schema_log: Option<&str>,
    stack_running: bool,
) -> SelfTestReport {
    let mut items = Vec::new();

    let postgres_ok = check_flag(readyz.checks.as_ref(), "postgres");
    let via_readyz = postgres_ok.is_some();
    let db_reachable = postgres_ok.unwrap_or(readyz.status_code == Some(200));
    let (level, detail) = evaluate_database(db_reachable, via_readyz);
    items.push(problem(item(
        "database",
        level,
        "Datenbank erreichbar",
        detail,
        if level == SelfTestLevel::Ok {
            None
        } else {
            Some("watchdog")
        },
    )));

    let (level, detail) = evaluate_schema(schema_log, check_flag(readyz.checks.as_ref(), "schema"));
    items.push(problem(item(
        "schema",
        level,
        "Schema / Migrationen",
        detail,
        if level == SelfTestLevel::Ok {
            None
        } else {
            Some("restoreDrill")
        },
    )));

    let (level, detail) = evaluate_tasks(tasks_report);
    items.push(problem(item(
        "tasks",
        level,
        "Aufgabenplanung",
        detail,
        if level == SelfTestLevel::Ok {
            None
        } else {
            Some("repairTasks")
        },
    )));

    let (level, detail) = evaluate_local_backup(
        snapshot.local_backup.age_hours,
        snapshot.local_backup.present,
    );
    items.push(problem(item(
        "local-backup",
        level,
        "Lokales Backup",
        detail,
        if level == SelfTestLevel::Ok {
            None
        } else {
            Some("backupNow")
        },
    )));

    let (level, detail) = evaluate_offsite_backup(
        snapshot.offsite_backup.age_hours,
        snapshot.offsite_backup.present,
        snapshot.offsite_backup.file_exists,
    );
    items.push(problem(item(
        "offsite-backup",
        level,
        "Off-site-Backup",
        detail,
        if level == SelfTestLevel::Ok {
            None
        } else {
            Some("offsiteBackup")
        },
    )));

    let (level, detail) = evaluate_cert(
        snapshot.cert.days_remaining,
        snapshot.cert.present,
        cert_required,
    );
    items.push(problem(item(
        "cert",
        level,
        "TLS-Zertifikat",
        detail,
        if level == SelfTestLevel::Ok {
            None
        } else {
            Some("certRenew")
        },
    )));

    let disk_c = snapshot
        .disks
        .iter()
        .find(|disk| disk.name.eq_ignore_ascii_case("c"));
    let (level, detail) = match disk_c {
        Some(disk) if disk.error.is_none() => evaluate_disk(disk.free_bytes, disk.free_percent),
        Some(disk) => (
            SelfTestLevel::Warn,
            disk.error
                .clone()
                .unwrap_or_else(|| "Laufwerk C: nicht lesbar.".into()),
        ),
        None => (SelfTestLevel::Warn, "Laufwerk C: fehlt im Snapshot.".into()),
    };
    items.push(problem(item(
        "disk",
        level,
        "Freier Speicher C:",
        detail,
        if level == SelfTestLevel::Ok {
            None
        } else {
            Some("watchdog")
        },
    )));

    let (level, detail) = evaluate_readyz(readyz.status_code, readyz.latency_ms, stack_running);
    items.push(problem(item(
        "readyz",
        level,
        "Server erreichbar (readyz)",
        match (&detail, &readyz.error) {
            (detail, Some(error)) => format!("{detail} ({error})"),
            (detail, None) => detail.clone(),
        },
        if level == SelfTestLevel::Ok {
            None
        } else {
            Some("restartStack")
        },
    )));

    SelfTestReport::from_items(items)
}

/// Führt den kompletten Selbsttest aus (lesend, ohne Reparatur).
pub fn run_self_test(config: &ServerConfig, data_dir: &Path, manager_exe: &Path) -> SelfTestReport {
    let snapshot = crate::health::snapshot(config);
    let readyz = probe_readyz(config);
    let tasks_report = crate::tasks::task_status(data_dir, manager_exe);
    // Zertifikat ist im aktiven Netz nur nötig, wenn TLS erzwungen wird.
    let cert_required = !crate::ops::insecure(config);
    let log = migrate_log(data_dir);
    evaluate_snapshot(
        &snapshot,
        &readyz,
        &tasks_report,
        cert_required,
        log.as_deref(),
        stack_running(config),
    )
}

fn stack_running(config: &ServerConfig) -> bool {
    match config.mode {
        crate::model::Mode::Native => crate::native::is_running(config),
        _ => crate::compose::running(&crate::ops::data_dir(config)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::health::{
        CertHealth, DiskHealth, LocalBackupHealth, OffsiteBackupHealth, ServerHealth,
        TailscaleHealth, WatchdogHealth,
    };
    use crate::tasks::TaskReport;

    fn task_report(name: &str, status: TaskHealth) -> TaskReport {
        TaskReport {
            name: name.into(),
            status,
            detail: String::new(),
            expected_action: String::new(),
            actual_action: None,
            hidden: None,
            problems: Vec::new(),
            repaired: false,
        }
    }

    fn report_with(statuses: &[(&str, TaskHealth)]) -> EnsureReport {
        let entries = statuses
            .iter()
            .map(|(name, status)| task_report(name, *status))
            .collect::<Vec<_>>();
        let healthy = entries
            .iter()
            .filter(|entry| matches!(entry.status, TaskHealth::Ok | TaskHealth::Repaired))
            .count();
        EnsureReport {
            supported: true,
            checked_at: "2026-12-06T00:00:00Z".into(),
            repaired: 0,
            healthy,
            problems: entries.len() - healthy,
            entries,
        }
    }

    fn healthy_snapshot() -> SystemHealth {
        SystemHealth {
            checked_at: "2026-12-06T00:00:00Z".into(),
            cert: CertHealth {
                path: r"C:\ProgramData\Nexus\certs\cert.pem".into(),
                present: true,
                days_remaining: Some(80.0),
                not_after: Some("2027-02-28T13:30:23Z".into()),
                error: None,
            },
            tailscale: TailscaleHealth {
                installed: true,
                backend_state: Some("Running".into()),
                ip: Some("100.64.0.9".into()),
                hostname: Some("nexus.ts.net".into()),
                error: None,
            },
            local_backup: LocalBackupHealth {
                root: r"C:\ProgramData\Nexus\native\backups".into(),
                present: true,
                id: Some("20261206T000925Z".into()),
                age_hours: Some(3.0),
                modified_at: Some("2026-12-06T00:09:25Z".into()),
                error: None,
            },
            offsite_backup: OffsiteBackupHealth {
                log_path: r"C:\ProgramData\Nexus\offsite-backup.log".into(),
                target: r"D:\Nexus-Backups".into(),
                present: true,
                file: Some(r"D:\Nexus-Backups\nexus-20261206T001016Z.tar.gz.enc".into()),
                ran_at: Some("2026-12-06 01:10:16".into()),
                age_hours: Some(4.0),
                file_exists: true,
                error: None,
            },
            disks: vec![DiskHealth {
                name: "C".into(),
                total_bytes: 500 * 1024 * 1024 * 1024,
                free_bytes: 120 * 1024 * 1024 * 1024,
                free_percent: 24.0,
                error: None,
            }],
            watchdog: WatchdogHealth {
                log_path: r"C:\ProgramData\Nexus\watchdog.log".into(),
                last_line: None,
                last_restart: None,
                desktop_flag: false,
                flag_path: String::new(),
                error: None,
            },
            server: ServerHealth {
                url: "http://127.0.0.1:18080/readyz".into(),
                reachable: true,
                status_code: Some(200),
                latency_ms: Some(12),
                error: None,
            },
        }
    }

    fn ready() -> ReadyzProbe {
        ReadyzProbe {
            status_code: Some(200),
            latency_ms: Some(12),
            checks: Some(serde_json::json!({
                "postgres": { "ok": true, "latencyMs": 3 },
                "redis": { "ok": true, "latencyMs": 1 }
            })),
            error: None,
        }
    }

    #[test]
    fn all_green_snapshot_reports_alles_ok() {
        let report = evaluate_snapshot(
            &healthy_snapshot(),
            &ready(),
            &report_with(&[
                (crate::tasks::AUTOSTART_TASK, TaskHealth::Ok),
                (crate::tasks::BACKUP_TASK, TaskHealth::Ok),
            ]),
            true,
            Some("[db:migrate] fertig."),
            true,
        );
        assert_eq!(report.level, SelfTestLevel::Ok, "{:?}", report.items);
        assert_eq!(report.problems, 0);
        assert_eq!(report.summary(), "Alles ok");
    }

    #[test]
    fn counts_problems_for_the_summary() {
        let mut snapshot = healthy_snapshot();
        snapshot.local_backup.age_hours = Some(70.0);
        snapshot.cert.days_remaining = Some(3.0);
        snapshot.disks[0].free_bytes = 1024 * 1024 * 1024;
        snapshot.disks[0].free_percent = 0.2;
        let report = evaluate_snapshot(
            &snapshot,
            &ready(),
            &report_with(&[(crate::tasks::BACKUP_TASK, TaskHealth::Mismatch)]),
            true,
            None,
            true,
        );
        assert_eq!(report.level, SelfTestLevel::Bad);
        assert_eq!(report.problems, 4, "{:?}", report.items);
        assert_eq!(report.summary(), "4 Probleme");
        // Probleme tragen eine Aktion für die UI.
        for item in report
            .items
            .iter()
            .filter(|item| item.level != SelfTestLevel::Ok)
        {
            assert!(item.action.is_some(), "{} ohne Aktion", item.id);
        }
    }

    #[test]
    fn local_backup_thresholds() {
        assert_eq!(evaluate_local_backup(Some(3.0), true).0, SelfTestLevel::Ok);
        assert_eq!(
            evaluate_local_backup(Some(40.0), true).0,
            SelfTestLevel::Warn
        );
        assert_eq!(
            evaluate_local_backup(Some(70.0), true).0,
            SelfTestLevel::Bad
        );
        assert_eq!(evaluate_local_backup(None, false).0, SelfTestLevel::Bad);
        assert_eq!(evaluate_local_backup(None, true).0, SelfTestLevel::Warn);
    }

    #[test]
    fn offsite_backup_thresholds() {
        assert_eq!(
            evaluate_offsite_backup(Some(4.0), true, true).0,
            SelfTestLevel::Ok
        );
        assert_eq!(
            evaluate_offsite_backup(Some(60.0), true, true).0,
            SelfTestLevel::Warn
        );
        assert_eq!(
            evaluate_offsite_backup(Some(120.0), true, true).0,
            SelfTestLevel::Bad
        );
        assert_eq!(
            evaluate_offsite_backup(Some(4.0), true, false).0,
            SelfTestLevel::Bad
        );
    }

    #[test]
    fn cert_thresholds_respect_mode() {
        assert_eq!(evaluate_cert(Some(80.0), true, true).0, SelfTestLevel::Ok);
        assert_eq!(evaluate_cert(Some(12.0), true, true).0, SelfTestLevel::Warn);
        assert_eq!(evaluate_cert(Some(3.0), true, true).0, SelfTestLevel::Bad);
        assert_eq!(evaluate_cert(None, false, true).0, SelfTestLevel::Bad);
        assert_eq!(evaluate_cert(None, false, false).0, SelfTestLevel::Ok);
    }

    #[test]
    fn disk_thresholds_use_bytes_and_percent() {
        assert_eq!(evaluate_disk(120 << 30, 24.0).0, SelfTestLevel::Ok);
        assert_eq!(evaluate_disk(7 << 30, 12.0).0, SelfTestLevel::Warn);
        assert_eq!(evaluate_disk(2 << 30, 12.0).0, SelfTestLevel::Bad);
        assert_eq!(evaluate_disk(100 << 30, 5.0).0, SelfTestLevel::Bad);
    }

    #[test]
    fn readyz_is_warn_only_when_the_stack_is_stopped() {
        assert_eq!(
            evaluate_readyz(Some(200), Some(9), true).0,
            SelfTestLevel::Ok
        );
        assert_eq!(
            evaluate_readyz(Some(503), Some(9), true).0,
            SelfTestLevel::Bad
        );
        assert_eq!(
            evaluate_readyz(Some(503), Some(9), false).0,
            SelfTestLevel::Warn
        );
        assert_eq!(evaluate_readyz(None, None, false).0, SelfTestLevel::Warn);
        assert_eq!(evaluate_readyz(None, None, true).0, SelfTestLevel::Bad);
    }

    #[test]
    fn schema_uses_api_check_then_migration_log() {
        assert_eq!(evaluate_schema(None, Some(true)).0, SelfTestLevel::Ok);
        assert_eq!(evaluate_schema(None, Some(false)).0, SelfTestLevel::Bad);
        assert_eq!(
            evaluate_schema(Some("[db:migrate] fertig."), None).0,
            SelfTestLevel::Ok
        );
        assert_eq!(
            evaluate_schema(Some("Migrationen fehlgeschlagen (Exit 1)."), None).0,
            SelfTestLevel::Bad
        );
        assert_eq!(
            evaluate_schema(Some("[db:migrate] ..."), None).0,
            SelfTestLevel::Warn
        );
        assert_eq!(evaluate_schema(None, None).0, SelfTestLevel::Ok);
    }

    #[test]
    fn tasks_check_reports_names_of_broken_tasks() {
        let (level, detail) = evaluate_tasks(&report_with(&[
            (crate::tasks::AUTOSTART_TASK, TaskHealth::Ok),
            (crate::tasks::BACKUP_TASK, TaskHealth::Mismatch),
        ]));
        assert_eq!(level, SelfTestLevel::Bad);
        assert!(detail.contains("Nexus Native Backup"));
        assert!(!detail.contains("Nexus Native Autostart,"));

        let (level, _) =
            evaluate_tasks(&report_with(&[(crate::tasks::BACKUP_TASK, TaskHealth::Ok)]));
        assert_eq!(level, SelfTestLevel::Ok);
    }

    #[test]
    fn worst_level_and_summary() {
        assert_eq!(
            SelfTestLevel::Ok.worst(SelfTestLevel::Warn),
            SelfTestLevel::Warn
        );
        assert_eq!(
            SelfTestLevel::Warn.worst(SelfTestLevel::Bad),
            SelfTestLevel::Bad
        );
        let report = SelfTestReport::from_items(vec![item(
            "a",
            SelfTestLevel::Warn,
            "A",
            "x".into(),
            Some("watchdog"),
        )]);
        assert_eq!(report.summary(), "1 Warnung");
        assert_eq!(report.problems, 0);
        assert_eq!(report.warnings, 1);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "real: liest den echten Systemzustand (keine Änderung)"]
    fn live_self_test_produces_a_report() {
        let data_dir = crate::config::default_data_dir();
        let config = match crate::config::load_manager_config(&data_dir) {
            Ok(config) => config,
            Err(_) => return, // nicht konfiguriert: nichts zu prüfen
        };
        let exe = crate::tasks::installed_manager_exe().unwrap_or_else(crate::tasks::manager_exe);
        let report = run_self_test(&config, &data_dir, &exe);
        assert_eq!(report.items.len(), 8);
        // Der Selbsttest darf nie panisch werden; die Werte selbst sind
        // umgebungsabhängig, aber die IDs müssen stabil sein.
        let ids: Vec<&str> = report.items.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "database",
                "schema",
                "tasks",
                "local-backup",
                "offsite-backup",
                "cert",
                "disk",
                "readyz"
            ]
        );
        let _ = report.summary();
    }
}
