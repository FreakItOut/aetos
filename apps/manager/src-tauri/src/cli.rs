//! Headless-CLI des Manager-Binaries für Aufgabenplanung.
//!
//! Wird in `main` **vor** dem Tauri-Start ausgewertet, damit der Task Scheduler
//! den Manager ohne Fenster starten kann (`windows_subsystem` in Release).

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

use chrono::Utc;

use crate::config;

pub const EXIT_OK: i32 = 0;
pub const EXIT_FAILURE: i32 = 2;

const AUTOSTART_FLAG: &str = crate::tasks::AUTOSTART_FLAG;
const BACKUP_FLAG: &str = crate::tasks::BACKUP_FLAG;

/// `Some(Exit-Code)`, wenn ein Headless-Flag gesetzt ist; sonst `None`
/// (normale GUI).
pub fn run(args: &[String]) -> Option<i32> {
    if args.iter().any(|arg| arg == crate::service::SERVICE_FLAG) {
        return Some(run_service(args));
    }
    let autostart = args.iter().any(|arg| arg == AUTOSTART_FLAG);
    let backup = args.iter().any(|arg| arg == BACKUP_FLAG);
    if !autostart && !backup {
        return None;
    }
    Some(execute(args, autostart, backup))
}

/// Dienst-Modus: keine UI, Logging nach `<dataDir>\service.log`.
fn run_service(args: &[String]) -> i32 {
    let data_dir = data_dir_from(args);
    let log = crate::service::log_path(&data_dir);
    let config = match config::load_manager_config(&data_dir) {
        Ok(config) => config,
        Err(error) => {
            log_line(
                &log,
                &format!(
                    "Abbruch: manager.json in {} nicht lesbar: {error}",
                    data_dir.display()
                ),
            );
            return EXIT_FAILURE;
        }
    };
    crate::service::run_loop(&config, &data_dir)
}

fn data_dir_from(args: &[String]) -> PathBuf {
    let mut index = 0;
    while index < args.len() {
        if args[index] == "--dir" || args[index] == "--data-dir" {
            if let Some(value) = args.get(index + 1) {
                return PathBuf::from(value);
            }
        }
        index += 1;
    }
    config::default_data_dir()
}

fn log_line(path: &Path, message: &str) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "[{}] {message}", Utc::now().to_rfc3339());
    }
    // Nur die Logdatei selbst härten; der Ordner wurde bereits gehärtet.
    let _ = crate::secrets::restrict_acl_own_best_effort(path);
}

fn execute(args: &[String], autostart: bool, backup: bool) -> i32 {
    let data_dir = data_dir_from(args);
    let log_path = if autostart {
        crate::native::native_logs_dir(&data_dir).join("autostart.log")
    } else {
        crate::native::native_logs_dir(&data_dir).join("backup.log")
    };
    let log = |message: &str| log_line(&log_path, message);

    let config = match config::load_manager_config(&data_dir) {
        Ok(config) => config,
        Err(error) => {
            log(&format!(
                "Abbruch: manager.json in {} nicht lesbar: {error}",
                data_dir.display()
            ));
            return EXIT_FAILURE;
        }
    };
    if config.mode != crate::model::Mode::Native {
        log(&format!(
            "Abbruch: Modus {:?} ist nicht native.",
            config.mode
        ));
        return EXIT_FAILURE;
    }

    if autostart {
        if crate::native::is_running(&config) {
            log("Native-Stack läuft bereits.");
            return EXIT_OK;
        }
        log("Native-Stack startet (Autostart).");
        let bundle = data_dir.clone();
        let result = crate::native::start_with(
            &config,
            &bundle,
            &|step, message, percent| {
                log(&format!("[{step} {percent}%] {message}"));
            },
            // Autostart niemals stillschweigend am Firewall-Gate vorbei.
            false,
        );
        match result {
            Ok(started) => {
                for warning in &started.warnings {
                    log(&format!("Warnung: {warning}"));
                }
                log("Native-Stack ist bereit.");
                EXIT_OK
            }
            Err(error) => {
                log(&format!("Start fehlgeschlagen: {error}"));
                EXIT_FAILURE
            }
        }
    } else {
        debug_assert!(backup);
        log("Native-Backup startet.");
        match crate::backup::run_scheduled(&config) {
            Ok(info) => {
                log(&format!(
                    "Backup {} erstellt ({} Bytes, Status {}).",
                    info.id, info.size_bytes, info.status
                ));
                for warning in &info.warnings {
                    log(&format!("Warnung: {warning}"));
                }
                // run_scheduled protokolliert Fehler des Aufräumens nicht.
                log("Backup abgeschlossen.");
                EXIT_OK
            }
            Err(error) => {
                log(&format!("Backup fehlgeschlagen: {error}"));
                EXIT_FAILURE
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flags_select_headless_mode() {
        assert_eq!(run(&[]), None);
        assert_eq!(run(&["--other".into()]), None);
    }

    #[test]
    fn service_flag_is_recognized_before_tasks() {
        // `--native-service` wählt den Dienst-Loop, nicht die GUI und nicht die
        // Autostart-/Backup-Pfade. Abbrechbar über ein ungültiges Datenverzeichnis.
        let dir = std::env::temp_dir().join(format!("nexus-cli-service-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let code = run(&[
            "--native-service".into(),
            "--dir".into(),
            dir.to_string_lossy().to_string(),
        ]);
        assert_eq!(code, Some(EXIT_FAILURE));
        // Log wurde geschrieben (dienst-Modus protokolliert vor dem Start).
        let log = crate::service::log_path(&dir);
        assert!(log.is_file(), "service.log fehlt: {}", log.display());
        let text = std::fs::read_to_string(&log).unwrap();
        assert!(text.contains("manager.json"), "{text}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dir_argument_is_optional_and_explicit() {
        assert_eq!(
            data_dir_from(&["--native-backup".into()]),
            config::default_data_dir()
        );
        assert_eq!(
            data_dir_from(&["--dir".into(), r"C:\Nexus".into()]),
            PathBuf::from(r"C:\Nexus")
        );
        assert_eq!(
            data_dir_from(&[
                "--native-autostart".into(),
                "--data-dir".into(),
                "D:\\x".into()
            ]),
            PathBuf::from(r"D:\x")
        );
    }
}
