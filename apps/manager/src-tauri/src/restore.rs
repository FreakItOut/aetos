//! Restore-Assistent des Managers.
//!
//! Zweistufig:
//! 1. `pruefen` (`preflight`): Backup-ID gegen die Backup-Liste (Whitelist)
//!    prüfen, Manifest/SHA256 und Pflichtdateien verifizieren, Stack-Status
//!    lesen und das automatische Pre-Restore-Backup ankündigen. Rein lesend.
//! 2. `ausführen` (`execute`): Stack stoppen, `nexus-setup backup-restore
//!    --id <id>` direkt (ohne Shell) ausführen, Stack starten und `readyz`
//!    prüfen. Fortschritt geht über den übergebenen Emitter an die UI.
//!
//! Sicherheitsgrenze: Es gibt keine freien Kommandos und keine Shell-Strings.
//! Die ID muss exakt im Backup-Ordner existieren und den Status `ok` haben.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::backup::{self, BackupInfo};
use crate::model::{Mode, ServerConfig, ServiceState};

/// Timeout für das Einspielen durch die CLI (große Datenbanken brauchen Zeit).
const CLI_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// Erscheint in jeder Fehlermeldung nach dem Start der Wiederherstellung.
pub const PRE_RESTORE_NOTE: &str = "Pre-Restore-Backup vorhanden (die CLI legt es automatisch vor dem Einspielen an).";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestorePreflight {
    pub id: String,
    pub created_at: String,
    pub size_bytes: u64,
    pub files: Vec<String>,
    pub data_dir: String,
    pub cli: String,
    /// true, wenn aktuell mindestens ein Dienst läuft.
    pub stack_running: bool,
    /// Kurzfassung für die UI, z. B. „3/5 Dienste laufen“.
    pub stack_summary: String,
    /// Die CLI erstellt vor dem Einspielen automatisch ein Backup.
    pub pre_restore_backup: bool,
    pub warnings: Vec<String>,
}

/// Prüft die ID gegen die Backup-Liste (Whitelist) und den Status.
///
/// Reiner Funktionsteil, damit fremde/ungültige IDs ohne Dateizugriff getestet
/// werden können. Liefert eine Kopie des Listeneintrags.
pub fn validate_restore_target(infos: &[BackupInfo], id: &str) -> Result<BackupInfo, String> {
    backup::validate_id(id)?;
    let info = infos.iter().find(|entry| entry.id == id).ok_or_else(|| {
        format!(
            "Backup {id} ist nicht in der Backup-Liste (Whitelist). Es wird nichts verändert."
        )
    })?;
    if info.status != "ok" {
        return Err(format!(
            "Backup {id} ist nicht verwendbar (Status: {}). Es wird nichts verändert.",
            info.status
        ));
    }
    Ok(info.clone())
}

/// Pfad zur installierten `nexus-setup.exe` (neben dem Manager).
pub fn cli_path() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join("nexus-setup.exe");
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    if let Some(manager) = crate::tasks::installed_manager_exe() {
        if let Some(dir) = manager.parent() {
            let candidate = dir.join("nexus-setup.exe");
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    PathBuf::from("nexus-setup.exe")
}

/// Feste Argumentliste ohne Shell: `--dir <dataDir> backup-restore --id <id>`.
pub fn cli_args(data_dir: &Path, id: &str) -> Vec<String> {
    vec![
        "--dir".to_string(),
        data_dir.to_string_lossy().to_string(),
        "backup-restore".to_string(),
        "--id".to_string(),
        id.to_string(),
    ]
}

fn stack_status(config: &ServerConfig) -> (bool, String) {
    let services = crate::ops::status(&crate::ops::data_dir(config));
    if services.is_empty() {
        return (false, "Stack-Status unbekannt (keine Dienste)".into());
    }
    let running = services
        .iter()
        .filter(|service| service.state == ServiceState::Running)
        .count();
    (
        running > 0,
        format!("{running}/{} Dienste laufen", services.len()),
    )
}

/// Schritt „Prüfen“: rein lesend.
pub fn preflight(config: &ServerConfig, id: &str) -> Result<RestorePreflight, String> {
    let infos = backup::list(config);
    let listed = validate_restore_target(&infos, id)?;
    let inspection = backup::inspect(config, id)?;
    if !inspection.files.iter().any(|name| name == "db.dump") {
        return Err(format!(
            "Backup {id} enthält keine Datenbank-Sicherung (db.dump). Es wird nichts verändert."
        ));
    }
    let data_dir = crate::ops::data_dir(config);
    let (running, summary) = stack_status(config);
    Ok(RestorePreflight {
        id: listed.id,
        created_at: inspection.created_at,
        size_bytes: inspection.size_bytes,
        files: inspection.files,
        data_dir: data_dir.to_string_lossy().to_string(),
        cli: cli_path().to_string_lossy().to_string(),
        stack_running: running,
        stack_summary: summary,
        pre_restore_backup: true,
        warnings: listed.warnings,
    })
}

fn stop_before_restore(config: &ServerConfig) -> Result<(), String> {
    match config.mode {
        Mode::Native => crate::ops::stop(config),
        // Die Docker-CLI restauriert über `compose exec postgres`; PostgreSQL
        // muss dafür laufen. Gestoppt werden die öffentlichen Dienste.
        _ => crate::compose::stop_services(
            &crate::ops::data_dir(config),
            &["api", "caddy", "seaweedfs"],
        ),
    }
}

fn is_running(config: &ServerConfig) -> bool {
    if config.mode == Mode::Native {
        return crate::native::is_running(config);
    }
    stack_status(config).0
}

/// Startet den Stack nur, wenn er nicht bereits läuft.
fn ensure_running(config: &ServerConfig) -> Result<(), String> {
    if is_running(config) {
        return Ok(());
    }
    crate::ops::start(config, true).map(|_| ())
}

fn run_cli(config: &ServerConfig, id: &str) -> Result<(), String> {
    let data_dir = crate::ops::data_dir(config);
    let mut command = Command::new(cli_path());
    command.args(cli_args(&data_dir, id));
    let output = crate::winproc::output_timeout(command, CLI_TIMEOUT).ok_or_else(|| {
        "nexus-setup backup-restore: Zeitüberschreitung oder Startfehler.".to_string()
    })?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let detail = if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        format!("Exit-Code {:?}", output.status.code())
    };
    let detail: String = detail.chars().take(600).collect();
    Err(detail)
}

/// Schritt „Ausführen“: stoppen → CLI → starten → Health prüfen.
///
/// `emit(step, message, percent)` meldet den Fortschritt an die UI.
/// Bei einem Fehler wird der Stack bestmöglich wieder gestartet; die Meldung
/// nennt immer das automatische Pre-Restore-Backup.
pub fn execute<F: FnMut(&str, &str, u8)>(
    config: &ServerConfig,
    id: &str,
    emit: &mut F,
) -> Result<(), String> {
    // Whitelist und Integrität erneut prüfen (die UI kann nicht vertraut werden).
    let infos = backup::list(config);
    validate_restore_target(&infos, id)?;
    let inspection = backup::inspect(config, id)?;
    if !inspection.files.iter().any(|name| name == "db.dump") {
        return Err(format!(
            "Backup {id} enthält keine Datenbank-Sicherung (db.dump). Es wird nichts verändert."
        ));
    }

    emit("stop", "Stack wird gestoppt …", 10);
    if let Err(error) = stop_before_restore(config) {
        return Err(format!(
            "Restore abgebrochen: Stack konnte nicht gestoppt werden ({error}). Es wurde nichts verändert."
        ));
    }

    emit(
        "restore",
        "Backup wird eingespielt (Pre-Restore-Backup läuft automatisch) …",
        30,
    );
    if let Err(error) = run_cli(config, id) {
        let restart = ensure_running(config);
        let restart_note = match restart {
            Ok(()) => "Der Stack wurde wieder gestartet.".to_string(),
            Err(restart_error) => format!("Stack-Neustart fehlgeschlagen: {restart_error}"),
        };
        return Err(format!(
            "Restore fehlgeschlagen: {error} {restart_note} {PRE_RESTORE_NOTE}"
        ));
    }

    emit("start", "Stack wird gestartet …", 75);
    if let Err(error) = ensure_running(config) {
        return Err(format!(
            "Backup wurde eingespielt, aber der Stack startet nicht: {error} {PRE_RESTORE_NOTE}"
        ));
    }

    emit("health", "Health (readyz) wird geprüft …", 90);
    if let Err(error) = crate::compose::wait_healthy(
        &crate::config::base_url(config),
        crate::ops::insecure(config),
    ) {
        return Err(format!(
            "Backup wurde eingespielt, aber der Healthcheck ist fehlgeschlagen: {error} {PRE_RESTORE_NOTE}"
        ));
    }

    emit("done", "Wiederherstellung abgeschlossen.", 100);
    Ok(())
}

// ── Tauri-Commands ────────────────────────────────────────────────────────

#[tauri::command(rename = "checkRestore", rename_all = "camelCase")]
pub async fn check_restore(app: AppHandle, id: String) -> Result<RestorePreflight, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<crate::ManagerState>();
        let config = crate::ops::load_config(&state.data_dir())?;
        preflight(&config, &id)
    })
    .await
    .map_err(|error| format!("checkRestore: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup::{BackupManifest, BackupFile};
    use crate::model::{LivekitConfig, Mode, PortConfig};
    use std::collections::BTreeMap;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "nexus-restore-{label}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn config(data_dir: &Path) -> ServerConfig {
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
            livekit: LivekitConfig { enabled: true },
            data_dir: data_dir.to_string_lossy().to_string(),
        }
    }

    fn info(id: &str, status: &str) -> BackupInfo {
        BackupInfo {
            id: id.into(),
            created_at: "2026-12-01T02:00:00Z".into(),
            size_bytes: 42,
            verified: status == "ok",
            status: status.into(),
            warnings: Vec::new(),
        }
    }

    fn write_backup(data_dir: &Path, id: &str) -> PathBuf {
        let dir = data_dir.join("backups").join(id);
        fs::create_dir_all(&dir).unwrap();
        let dump = dir.join("db.dump");
        fs::write(&dump, b"dump").unwrap();
        let mut files = BTreeMap::new();
        files.insert(
            "db.dump".to_string(),
            BackupFile {
                size: 4,
                sha256: backup::sha256_file(&dump).unwrap(),
            },
        );
        let manifest = BackupManifest {
            version: "1".into(),
            created_at: "2026-12-01T02:00:00Z".into(),
            project: "nexus-test".into(),
            files,
        };
        fs::write(
            dir.join("manifest.json"),
            serde_json::to_string(&manifest).unwrap(),
        )
        .unwrap();
        dir
    }

    #[test]
    fn rejects_foreign_and_invalid_ids() {
        let list = vec![info("20260101T000000Z", "ok")];
        // Fremde, aber formal gültige ID.
        let error = validate_restore_target(&list, "20260102T000000Z").unwrap_err();
        assert!(error.contains("Whitelist"), "{error}");
        // Ungültiges Format / Pfad-Traversal.
        for id in ["../x", "2026010", "20260101T000000", "", r"a\b"] {
            assert!(
                validate_restore_target(&list, id).is_err(),
                "akzeptiert: {id}"
            );
        }
        // Beschädigtes Backup.
        assert!(validate_restore_target(&[info("20260101T000000Z", "corrupt")], "20260101T000000Z").is_err());
        // Gültig.
        assert_eq!(
            validate_restore_target(&list, "20260101T000000Z").unwrap().id,
            "20260101T000000Z"
        );
    }

    #[test]
    fn preflight_rejects_unknown_id_without_touching_files() {
        let dir = temp_dir("preflight-unknown");
        let effective = config(&dir);
        let error = preflight(&effective, "20260101T000000Z").unwrap_err();
        assert!(error.contains("Whitelist"), "{error}");
        assert!(!dir.join("backups").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn preflight_accepts_verified_backup_and_announces_pre_restore_backup() {
        let dir = temp_dir("preflight-ok");
        let id = "20260101T000000Z";
        write_backup(&dir, id);
        let effective = config(&dir);
        let result = preflight(&effective, id).unwrap();
        assert_eq!(result.id, id);
        assert_eq!(result.size_bytes, 4);
        assert_eq!(result.files, vec!["db.dump".to_string()]);
        assert!(result.pre_restore_backup);
        assert!(result.data_dir.contains("nexus-restore-preflight-ok"));
        assert!(result.cli.ends_with("nexus-setup.exe"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn preflight_rejects_backup_without_db_dump() {
        let dir = temp_dir("preflight-nodb");
        let id = "20260101T000000Z";
        let folder = dir.join("backups").join(id);
        fs::create_dir_all(&folder).unwrap();
        let other = folder.join("config.tar.gz");
        fs::write(&other, b"x").unwrap();
        let mut files = BTreeMap::new();
        files.insert(
            "config.tar.gz".to_string(),
            BackupFile {
                size: 1,
                sha256: backup::sha256_file(&other).unwrap(),
            },
        );
        let manifest = BackupManifest {
            version: "1".into(),
            created_at: "2026-12-01T02:00:00Z".into(),
            project: "nexus-test".into(),
            files,
        };
        fs::write(
            folder.join("manifest.json"),
            serde_json::to_string(&manifest).unwrap(),
        )
        .unwrap();
        let effective = config(&dir);
        let error = preflight(&effective, id).unwrap_err();
        assert!(error.contains("db.dump"), "{error}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cli_arguments_are_fixed_and_never_a_shell_string() {
        let args = cli_args(Path::new(r"C:\ProgramData\Nexus"), "20260101T000000Z");
        assert_eq!(
            args,
            vec![
                "--dir".to_string(),
                r"C:\ProgramData\Nexus".to_string(),
                "backup-restore".to_string(),
                "--id".to_string(),
                "20260101T000000Z".to_string(),
            ]
        );
        assert!(!args.iter().any(|arg| arg.contains('&') || arg.contains('|')));
    }
}
