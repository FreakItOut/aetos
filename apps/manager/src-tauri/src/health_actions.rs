//! Wartungsaktionen für das Dashboard.
//!
//! Sicherheitsgrenze: Das Frontend übergibt nur eine feste Aktions-ID. Es gibt
//! weder freie Kommandos noch Shell-Strings aus der UI. Jede Aktion ist einer
//! festen Whitelist und (falls nötig) einem festen Skriptpfad zugeordnet.
//! Prozesse laufen ohne Shell über `powershell.exe -File` mit einem harten
//! Timeout von 15 Minuten; die Ausgabe wird gekürzt zurückgegeben.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::model::ServerConfig;

/// Harte Obergrenze für externe Skripte (15 Minuten).
const ACTION_TIMEOUT: Duration = Duration::from_secs(15 * 60);

/// Maximale Ausgabegröße in Bytes; ältere Zeilen werden abgeschnitten, damit
/// Fehler am Ende sichtbar bleiben.
const MAX_OUTPUT_BYTES: usize = 8_000;

const FORCE: &[&str] = &["-Force"];

/// Fest verdrahteter Testalarm. Titel/Text kommen nicht aus dem Frontend.
const ALERT_ARGS: &[&str] = &[
    "-Title",
    "Nexus Alarmtest",
    "-Message",
    "Testalarm aus dem Nexus Manager. Bitte ignorieren.",
    "-Level",
    "info",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpsAction {
    BackupNow,
    OffsiteBackup,
    RestoreDrill,
    TestAlert,
    Watchdog,
    CertRenew,
    Retention,
    DbMaintenance,
    StorageReport,
}

impl OpsAction {
    pub const ALL: [OpsAction; 9] = [
        OpsAction::BackupNow,
        OpsAction::OffsiteBackup,
        OpsAction::RestoreDrill,
        OpsAction::TestAlert,
        OpsAction::Watchdog,
        OpsAction::CertRenew,
        OpsAction::Retention,
        OpsAction::DbMaintenance,
        OpsAction::StorageReport,
    ];

    /// Einzige erlaubte Eingabe aus dem Frontend: feste IDs, exakter Vergleich.
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "backupNow" => Ok(Self::BackupNow),
            "offsiteBackup" => Ok(Self::OffsiteBackup),
            "restoreDrill" => Ok(Self::RestoreDrill),
            "testAlert" => Ok(Self::TestAlert),
            "watchdog" => Ok(Self::Watchdog),
            "certRenew" => Ok(Self::CertRenew),
            "retention" => Ok(Self::Retention),
            "dbMaintenance" => Ok(Self::DbMaintenance),
            "storageReport" => Ok(Self::StorageReport),
            _ => Err(format!("Unbekannte Wartungsaktion: {value}")),
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::BackupNow => "backupNow",
            Self::OffsiteBackup => "offsiteBackup",
            Self::RestoreDrill => "restoreDrill",
            Self::TestAlert => "testAlert",
            Self::Watchdog => "watchdog",
            Self::CertRenew => "certRenew",
            Self::Retention => "retention",
            Self::DbMaintenance => "dbMaintenance",
            Self::StorageReport => "storageReport",
        }
    }

    /// Fester Skriptname im Datenordner; `None` für Aktionen ohne Skript.
    fn script(self) -> Option<&'static str> {
        match self {
            Self::BackupNow => None,
            Self::OffsiteBackup => Some("offsite-backup.ps1"),
            Self::RestoreDrill => Some("restore-drill.ps1"),
            Self::TestAlert => Some("alert.ps1"),
            Self::Watchdog => Some("watchdog.ps1"),
            Self::CertRenew => Some("cert-renew.ps1"),
            Self::Retention => Some("retention.ps1"),
            Self::DbMaintenance => Some("db-maintenance.ps1"),
            Self::StorageReport => Some("storage-report.ps1"),
        }
    }

    /// Darf die Aktion im Dry-Run-Modus laufen? Nur die Ops-Skripte, die
    /// eigengeschriebene Daten ändern (Retention) bzw. nur Berichte erzeugen.
    pub fn supports_dry_run(self) -> bool {
        matches!(
            self,
            Self::Retention | Self::DbMaintenance | Self::StorageReport
        )
    }

    /// Feste Argumente; niemals aus der UI übernommen.
    fn extra_args(self, dry_run: bool) -> Vec<&'static str> {
        let mut args: Vec<&'static str> = match self {
            Self::OffsiteBackup | Self::RestoreDrill | Self::CertRenew => FORCE.to_vec(),
            Self::TestAlert => ALERT_ARGS.to_vec(),
            Self::BackupNow | Self::Watchdog => Vec::new(),
            Self::Retention | Self::DbMaintenance | Self::StorageReport => Vec::new(),
        };
        if dry_run && self.supports_dry_run() {
            args.push("-DryRun");
        }
        args
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpsActionResult {
    pub action: String,
    pub ok: bool,
    pub exit_code: Option<i32>,
    pub output: String,
    pub timed_out: bool,
    pub duration_ms: u64,
    /// `true`, wenn der Lauf nur berichtet hat (kein Löschen/Schreiben).
    #[serde(default)]
    pub dry_run: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpsActionStatus {
    pub action: String,
    pub available: bool,
    pub reason: Option<String>,
}

/// Liefert die Verfügbarkeit aller Aktionen für das Dashboard.
///
/// `bases` sind die Kandidaten für Skriptablagen (Datenordner und
/// `%ProgramData%\Nexus`); der erste Treffer gewinnt.
pub fn status(bases: &[PathBuf]) -> Vec<OpsActionStatus> {
    OpsAction::ALL
        .iter()
        .map(|action| {
            let Some(script) = action.script() else {
                return OpsActionStatus {
                    action: action.id().into(),
                    available: true,
                    reason: None,
                };
            };
            match resolve_script(script, bases) {
                Ok(path) => {
                    let reason = missing_prerequisite(*action, &path);
                    OpsActionStatus {
                        action: action.id().into(),
                        available: reason.is_none(),
                        reason,
                    }
                }
                Err(reason) => OpsActionStatus {
                    action: action.id().into(),
                    available: false,
                    reason: Some(reason),
                },
            }
        })
        .collect()
}

/// Führt eine Aktion aus. Unbekannte IDs werden vor jedem Datei- oder
/// Prozesszugriff abgelehnt. `dry_run` wird nur an Skripte weitergereicht, die
/// ihn unterstützen (`supports_dry_run`); alles andere ignoriert das Flag.
pub fn run(
    config: &ServerConfig,
    action: &str,
    bases: &[PathBuf],
    dry_run: bool,
) -> Result<OpsActionResult, String> {
    let action = OpsAction::parse(action)?;
    if action == OpsAction::BackupNow {
        if dry_run {
            return Err("Backup jetzt kennt keinen Dry-Run (erzeugt immer eine Sicherung).".into());
        }
        return run_backup(config);
    }

    let script_name = action
        .script()
        .ok_or_else(|| format!("Aktion ohne Skript: {}", action.id()))?;
    let script = resolve_script(script_name, bases)?;
    if let Some(reason) = missing_prerequisite(action, &script) {
        return Err(reason);
    }
    run_script(action, &script, dry_run && action.supports_dry_run())
}

fn resolve_script(script: &str, bases: &[PathBuf]) -> Result<PathBuf, String> {
    for base in bases {
        let candidate = base.join(script);
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err(format!("Skript nicht gefunden: {script}"))
}

/// Zusätzliche, klar benannte Voraussetzungen (nur Lesen von Existenz).
fn missing_prerequisite(action: OpsAction, script: &Path) -> Option<String> {
    let base = script.parent()?;
    match action {
        OpsAction::OffsiteBackup => {
            let config = base.join("offsite.json");
            (!config.is_file()).then(|| {
                format!(
                    "offsite.json fehlt (Off-site-Backup nicht eingerichtet): {}",
                    config.display()
                )
            })
        }
        OpsAction::RestoreDrill => {
            let passphrase = base.join("offsite-passphrase.txt");
            (!passphrase.is_file()).then(|| {
                format!(
                    "offsite-passphrase.txt fehlt (Restore-Drill nicht möglich): {}",
                    passphrase.display()
                )
            })
        }
        _ => None,
    }
}

fn run_backup(config: &ServerConfig) -> Result<OpsActionResult, String> {
    let started = Instant::now();
    let info = crate::backup::create(config)?;
    Ok(OpsActionResult {
        action: OpsAction::BackupNow.id().into(),
        ok: info.status == "ok",
        exit_code: None,
        output: format!(
            "Backup {} erstellt ({} Bytes, Status {}).",
            info.id, info.size_bytes, info.status
        ),
        timed_out: false,
        duration_ms: elapsed_ms(started),
        dry_run: false,
    })
}

/// Bevorzugt den festen System-PowerShell-Pfad statt PATH-Auflösung.
fn powershell_exe() -> PathBuf {
    if let Some(root) = std::env::var_os("SystemRoot") {
        let candidate = PathBuf::from(root)
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        if candidate.is_file() {
            return candidate;
        }
    }
    PathBuf::from("powershell.exe")
}

fn run_script(action: OpsAction, script: &Path, dry_run: bool) -> Result<OpsActionResult, String> {
    let started = Instant::now();
    let mut command = Command::new(powershell_exe());
    command
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(script)
        .args(action.extra_args(dry_run));

    match crate::winproc::output_timeout(command, ACTION_TIMEOUT) {
        Some(output) => Ok(result_from_output(action, output, started, dry_run)),
        None => Ok(OpsActionResult {
            action: action.id().into(),
            ok: false,
            exit_code: None,
            output: "PowerShell wurde nach 15 Minuten beendet (Zeitüberschreitung) \
                     oder konnte nicht gestartet werden."
                .into(),
            timed_out: true,
            duration_ms: elapsed_ms(started),
            dry_run,
        }),
    }
}

fn result_from_output(
    action: OpsAction,
    output: Output,
    started: Instant,
    dry_run: bool,
) -> OpsActionResult {
    let (text, _truncated) = truncate_output(&combined_output(&output));
    OpsActionResult {
        action: action.id().into(),
        ok: output.status.success(),
        exit_code: output.status.code(),
        output: text,
        timed_out: false,
        duration_ms: elapsed_ms(started),
        dry_run,
    }
}

fn combined_output(output: &Output) -> String {
    let mut text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !stderr.is_empty() {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&stderr);
    }
    if text.is_empty() {
        text = "Keine Ausgabe.".into();
    }
    text
}

/// Kürzt auf die letzten `MAX_OUTPUT_BYTES` Bytes und markiert die Kürzung.
/// Es wird an einer UTF-8-Zeichengrenze geschnitten.
pub fn truncate_output(text: &str) -> (String, bool) {
    if text.len() <= MAX_OUTPUT_BYTES {
        return (text.to_string(), false);
    }
    let mut start = text.len() - MAX_OUTPUT_BYTES;
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    let removed = text.len() - start;
    let tail = &text[start..];
    (
        format!("… Ausgabe gekürzt ({removed} Bytes am Anfang entfernt) …\n{tail}"),
        true,
    )
}

fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// Skriptablagen: zuerst der konfigurierte Datenordner, dann der feste
/// ProgramData-Pfad (Installationsort der Ops-Skripte).
fn script_bases(data_dir: &Path) -> Vec<PathBuf> {
    let default = crate::config::default_data_dir();
    let mut bases = Vec::with_capacity(2);
    bases.push(default.clone());
    if data_dir != default {
        bases.push(data_dir.to_path_buf());
    }
    bases
}

/// Liefert nur die Verfügbarkeit – ohne Skripte auszuführen.
#[tauri::command(rename = "opsActionsStatus", rename_all = "camelCase")]
pub fn ops_actions_status(app: AppHandle) -> Vec<OpsActionStatus> {
    let state = app.state::<crate::ManagerState>();
    status(&script_bases(&state.data_dir()))
}

/// Führt genau eine freigegebene Aktion aus.
#[tauri::command(rename = "runOpsAction", rename_all = "camelCase")]
pub async fn run_ops_action(
    app: AppHandle,
    action: String,
    dry_run: Option<bool>,
) -> Result<OpsActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<crate::ManagerState>();
        let data_dir = state.data_dir();
        let config = crate::ops::load_config(&data_dir)?;
        run(
            &config,
            &action,
            &script_bases(&data_dir),
            dry_run.unwrap_or(false),
        )
    })
    .await
    .map_err(|error| format!("runOpsAction: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{LivekitConfig, Mode, PortConfig};

    fn test_config() -> ServerConfig {
        ServerConfig {
            mode: Mode::Local,
            domain: None,
            acme_email: None,
            lan_host: None,
            tailscale: None,
            native: Default::default(),
            ports: PortConfig {
                http: 80,
                https: 443,
            },
            registration_open: true,
            livekit: LivekitConfig { enabled: false },
            data_dir: std::env::temp_dir()
                .join(format!(
                    "nexus-health-actions-config-{}",
                    std::process::id()
                ))
                .to_string_lossy()
                .to_string(),
        }
    }

    #[test]
    fn run_rejects_unknown_action_before_any_execution() {
        let config = test_config();
        let dir =
            std::env::temp_dir().join(format!("nexus-health-actions-run-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Ein vorhandenes Skript darf für unbekannte IDs niemals erreicht werden.
        std::fs::write(dir.join("evil.ps1"), "Write-Output 'darf nicht laufen'").unwrap();

        let error = run(&config, "cmd /c whoami", std::slice::from_ref(&dir), false).unwrap_err();
        // `run` parst zuerst; ein unbekannter String erreicht weder Skriptsuche
        // noch Prozessstart. Der Test dokumentiert diese Reihenfolge.
        assert!(error.contains("Unbekannte Wartungsaktion"), "{error}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_unknown_actions_and_shell_strings() {
        for bad in [
            "",
            "rm -rf /",
            "cmd /c whoami",
            "powershell -File evil.ps1",
            "offsite-backup.ps1",
            "BackupNow",
            "backupnow",
            "backupNow ",
            "retention.ps1",
            "dryRun",
        ] {
            assert!(OpsAction::parse(bad).is_err(), "akzeptiert: {bad:?}");
        }
    }

    #[test]
    fn accepts_only_fixed_ids() {
        let ids: Vec<&str> = OpsAction::ALL.iter().map(|action| action.id()).collect();
        assert_eq!(
            ids,
            vec![
                "backupNow",
                "offsiteBackup",
                "restoreDrill",
                "testAlert",
                "watchdog",
                "certRenew",
                "retention",
                "dbMaintenance",
                "storageReport"
            ]
        );
        for action in OpsAction::ALL {
            assert_eq!(OpsAction::parse(action.id()).unwrap(), action);
        }
    }

    #[test]
    fn dry_run_only_reaches_scripts_that_support_it() {
        for action in OpsAction::ALL {
            let supports = matches!(
                action,
                OpsAction::Retention | OpsAction::DbMaintenance | OpsAction::StorageReport
            );
            assert_eq!(action.supports_dry_run(), supports, "{}", action.id());
            let args = action.extra_args(true);
            if supports {
                assert!(
                    args.contains(&"-DryRun"),
                    "{} muss -DryRun übergeben",
                    action.id()
                );
            } else {
                assert!(
                    !args.contains(&"-DryRun"),
                    "{} darf kein -DryRun bekommen",
                    action.id()
                );
            }
        }
    }

    #[test]
    fn script_actions_use_fixed_filenames() {
        assert_eq!(OpsAction::BackupNow.script(), None);
        assert_eq!(
            OpsAction::OffsiteBackup.script(),
            Some("offsite-backup.ps1")
        );
        assert_eq!(OpsAction::RestoreDrill.script(), Some("restore-drill.ps1"));
        assert_eq!(OpsAction::TestAlert.script(), Some("alert.ps1"));
        assert_eq!(OpsAction::Watchdog.script(), Some("watchdog.ps1"));
        assert_eq!(OpsAction::CertRenew.script(), Some("cert-renew.ps1"));
        assert_eq!(OpsAction::Retention.script(), Some("retention.ps1"));
        assert_eq!(
            OpsAction::DbMaintenance.script(),
            Some("db-maintenance.ps1")
        );
        assert_eq!(
            OpsAction::StorageReport.script(),
            Some("storage-report.ps1")
        );
    }

    #[test]
    fn status_marks_missing_scripts_unavailable() {
        let dir = std::env::temp_dir().join(format!("nexus-health-actions-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("offsite-backup.ps1"), "").unwrap();
        std::fs::write(dir.join("watchdog.ps1"), "").unwrap();
        std::fs::write(dir.join("retention.ps1"), "").unwrap();
        std::fs::write(dir.join("db-maintenance.ps1"), "").unwrap();
        std::fs::write(dir.join("storage-report.ps1"), "").unwrap();

        let status = status(std::slice::from_ref(&dir));
        let by_id = |id: &str| status.iter().find(|entry| entry.action == id).unwrap();
        assert!(by_id("backupNow").available);
        assert!(!by_id("restoreDrill").available);
        assert!(by_id("restoreDrill")
            .reason
            .as_deref()
            .unwrap_or("")
            .contains("restore-drill.ps1"));
        // Skript vorhanden, aber offsite.json fehlt.
        assert!(!by_id("offsiteBackup").available);
        assert!(by_id("offsiteBackup")
            .reason
            .as_deref()
            .unwrap_or("")
            .contains("offsite.json"));
        assert!(by_id("watchdog").available);
        assert!(by_id("retention").available);
        assert!(by_id("dbMaintenance").available);
        assert!(by_id("storageReport").available);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn truncates_long_output_and_keeps_tail() {
        let text = format!("{}ENDE", "x".repeat(MAX_OUTPUT_BYTES + 100));
        let (short, truncated) = truncate_output(&text);
        assert!(truncated);
        assert!(short.ends_with("ENDE"));
        assert!(short.contains("gekürzt"));
        assert!(short.len() < text.len() + 100);

        let (same, not_truncated) = truncate_output("kurz");
        assert_eq!(same, "kurz");
        assert!(!not_truncated);
    }
}
