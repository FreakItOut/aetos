//! Windows-Aufgabenplanung (per-user, ohne Admin) für Native-Autostart und
//! Native-Backup-Zeitplan.
//!
//! Die Tasks laufen im Benutzerkontext (`schtasks` ohne `/RU`), damit weder
//! Admin-Rechte noch Dienstkonten nötig sind. Nach einem App-Umzug zeigen die
//! Tasks auf den alten Pfad und müssen neu gesetzt werden.

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};

pub const AUTOSTART_TASK: &str = "Nexus Native Autostart";
pub const BACKUP_TASK: &str = "Nexus Native Backup";
pub const AUTOSTART_FLAG: &str = "--native-autostart";
pub const BACKUP_FLAG: &str = "--native-backup";

const SCHTASKS_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskStatus {
    pub supported: bool,
    pub enabled: bool,
    pub task_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SetAutostartResult {
    pub enabled: bool,
}

fn schtasks(args: &[&str]) -> Result<std::process::Output, String> {
    if !cfg!(windows) {
        return Err("Aufgabenplanung ist nur unter Windows verfügbar.".into());
    }
    let mut command = Command::new("schtasks");
    command.args(args);
    crate::winproc::output_timeout(command, SCHTASKS_TIMEOUT)
        .ok_or_else(|| format!("schtasks {}: Zeitüberschreitung.", args.join(" ")))
}

fn stderr_of(output: &std::process::Output) -> String {
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    text.trim().to_string()
}

fn query_text(name: &str) -> Option<String> {
    let output = schtasks(&["/Query", "/TN", name, "/FO", "LIST", "/V"]).ok()?;
    if !output.status.success() {
        return None;
    }
    Some(stderr_of(&output))
}

fn looks_disabled(text: &str) -> bool {
    for line in text.lines() {
        let lower = line.to_lowercase();
        // Nur Zustandszeilen werten; Einstellungen wie „Leerlaufzeit:
        // Deaktiviert“ dürfen den Task nicht als deaktiviert markieren.
        let is_state = lower.starts_with("status:")
            || lower.contains("status der geplanten aufgabe")
            || lower.contains("scheduled task state");
        if is_state && (lower.contains("disabled") || lower.contains("deaktiviert")) {
            return true;
        }
    }
    false
}

/// Status eines Tasks: vorhanden und nicht deaktiviert.
pub fn status(name: &str) -> TaskStatus {
    let text = query_text(name);
    TaskStatus {
        supported: cfg!(windows),
        enabled: text
            .as_deref()
            .map(|text| !looks_disabled(text))
            .unwrap_or(false),
        task_name: name.to_string(),
    }
}

pub fn exists(name: &str) -> bool {
    query_text(name).is_some()
}

/// Rohausgabe von `schtasks /Query /V` (für Tests/Diagnose).
pub fn details(name: &str) -> Option<String> {
    query_text(name)
}

fn task_action(exe: &Path, args: &[&str]) -> String {
    let mut action = format!("\"{}\"", exe.display());
    for arg in args {
        action.push(' ');
        action.push_str(arg);
    }
    action
}

fn create_task(
    name: &str,
    exe: &Path,
    args: &[&str],
    schedule_args: &[&str],
    logon_fallback: bool,
) -> Result<(), String> {
    let action = task_action(exe, args);
    let mut full = vec!["/Create", "/F", "/TN", name, "/TR", &action];
    full.extend_from_slice(schedule_args);
    let output = schtasks(&full)?;
    if output.status.success() {
        return Ok(());
    }
    let error = stderr_of(&output);
    // `schtasks /SC ONLOGON` verlangt je nach Richtlinie Admin-Rechte. Die
    // Task-Scheduler-API legt denselben per-user Logon-Task ohne UAC an.
    if logon_fallback {
        return match create_logon_task_api(name, exe, args) {
            Ok(()) => Ok(()),
            Err(fallback_error) => Err(format!(
                "Task {name} konnte nicht angelegt werden: {error} (Fallback: {fallback_error})"
            )),
        };
    }
    Err(format!("Task {name} konnte nicht angelegt werden: {error}"))
}

/// Per-user Logon-Task über die Task-Scheduler-API (kein Admin nötig).
#[cfg(windows)]
fn create_logon_task_api(name: &str, exe: &Path, args: &[&str]) -> Result<(), String> {
    let principal = crate::secrets::current_principal()?;
    let argument = args.join(" ");
    let script = format!(
        "$ErrorActionPreference = 'Stop'\n\
$action = New-ScheduledTaskAction -Execute {} -Argument {}\n\
$trigger = New-ScheduledTaskTrigger -AtLogOn -User {}\n\
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable\n\
Register-ScheduledTask -TaskName {} -Action $action -Trigger $trigger -Settings $settings -Description {} -Force | Out-Null\n",
        crate::elevation::ps_quote(&exe.to_string_lossy()),
        crate::elevation::ps_quote(&argument),
        crate::elevation::ps_quote(&principal),
        crate::elevation::ps_quote(name),
        crate::elevation::ps_quote("Nexus Native-Stack beim Anmelden starten (ohne Fenster)."),
    );
    let path = std::env::temp_dir().join(format!(
        "nexus-task-{}-{}.ps1",
        std::process::id(),
        name.replace(' ', "-")
    ));
    std::fs::write(&path, script).map_err(|error| format!("Task-Skript: {error}"))?;
    let mut command = Command::new("powershell.exe");
    command.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        &path.to_string_lossy().to_string(),
    ]);
    let output = crate::winproc::output_timeout(command, SCHTASKS_TIMEOUT);
    let _ = std::fs::remove_file(&path);
    let output = output.ok_or("PowerShell-Task: Zeitüberschreitung.")?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "PowerShell-Task fehlgeschlagen: {}",
            stderr_of(&output)
        ))
    }
}

#[cfg(not(windows))]
fn create_logon_task_api(_name: &str, _exe: &Path, _args: &[&str]) -> Result<(), String> {
    Err("Aufgabenplanung ist nur unter Windows verfügbar.".into())
}

/// Legt den Autostart-Task an (bei jeder Anmeldung, aktueller Benutzer).
pub fn create_autostart(exe: &Path) -> Result<(), String> {
    create_task(
        AUTOSTART_TASK,
        exe,
        &[AUTOSTART_FLAG],
        &["/SC", "ONLOGON"],
        true,
    )
}

/// Legt den täglichen Backup-Task an (`HH:MM`, lokale Zeit).
pub fn create_daily_backup(exe: &Path, time: &str) -> Result<(), String> {
    create_task(
        BACKUP_TASK,
        exe,
        &[BACKUP_FLAG],
        &["/SC", "DAILY", "/ST", time],
        false,
    )
}

/// Löscht einen Task idempotent.
pub fn delete(name: &str) -> Result<(), String> {
    if !exists(name) {
        return Ok(());
    }
    let output = schtasks(&["/Delete", "/TN", name, "/F"])?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "Task {name} konnte nicht gelöscht werden: {}",
            stderr_of(&output)
        ))
    }
}

/// Startet einen Task sofort (für Tests/Diagnose).
pub fn run(name: &str) -> Result<(), String> {
    let output = schtasks(&["/Run", "/TN", name])?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "Task {name} konnte nicht gestartet werden: {}",
            stderr_of(&output)
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_action_quotes_exe_and_appends_flags() {
        let exe = Path::new(r"C:\Program Files\Nexus Server Control Center\nexus-manager.exe");
        assert_eq!(
            task_action(exe, &[AUTOSTART_FLAG]),
            r#""C:\Program Files\Nexus Server Control Center\nexus-manager.exe" --native-autostart"#
        );
        assert_eq!(
            task_action(exe, &[BACKUP_FLAG]),
            r#""C:\Program Files\Nexus Server Control Center\nexus-manager.exe" --native-backup"#
        );
    }

    #[test]
    fn detects_disabled_tasks_in_german_and_english() {
        assert!(looks_disabled(
            "Status:                            Disabled"
        ));
        assert!(looks_disabled(
            "Status:                            Deaktiviert"
        ));
        assert!(looks_disabled(
            "Status der geplanten Aufgabe:                Deaktiviert"
        ));
        assert!(looks_disabled(
            "Scheduled Task State:                         Disabled"
        ));
        assert!(!looks_disabled("Status:                            Ready"));
        assert!(!looks_disabled("Status:                            Bereit"));
        assert!(!looks_disabled(
            "Status:                            Running"
        ));
        assert!(!looks_disabled(
            "Status der geplanten Aufgabe:                Aktiviert"
        ));
        // Einstellungen sind kein Task-Status.
        assert!(!looks_disabled(
            "Leerlaufzeit:                        Deaktiviert"
        ));
        assert!(!looks_disabled(
            "Aufgabe löschen, falls nicht verlegt: Deaktiviert"
        ));
        assert!(!looks_disabled(
            "Scheduled Task State:                         Enabled"
        ));
    }

    #[test]
    fn task_names_are_stable() {
        assert_eq!(AUTOSTART_TASK, "Nexus Native Autostart");
        assert_eq!(BACKUP_TASK, "Nexus Native Backup");
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "real: braucht C:\\ProgramData\\Nexus (Native) und target/debug/nexus-manager.exe"]
    fn live_autostart_task_starts_native_stack() {
        use std::time::Instant;

        struct Cleanup;
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = delete(AUTOSTART_TASK);
            }
        }
        let _cleanup = Cleanup;

        let exe = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target/debug/nexus-manager.exe");
        assert!(exe.is_file(), "Manager-Exe fehlt: {}", exe.display());
        let _ = delete(AUTOSTART_TASK);
        create_autostart(&exe).unwrap();
        assert!(status(AUTOSTART_TASK).enabled, "Task nicht aktiv");
        let details = details(AUTOSTART_TASK).unwrap();
        assert!(
            details.contains("--native-autostart"),
            "Task-Aktion ohne Flag: {details}"
        );

        let started = Instant::now();
        run(AUTOSTART_TASK).unwrap();
        let deadline = Instant::now() + Duration::from_secs(240);
        loop {
            if crate::http::get_ok("http://127.0.0.1:18080/readyz", false).is_ok() {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "readyz nach {:?} nicht erreicht",
                started.elapsed()
            );
            std::thread::sleep(Duration::from_millis(500));
        }

        delete(AUTOSTART_TASK).unwrap();
        assert!(!exists(AUTOSTART_TASK), "Task blieb nach Delete bestehen");
    }
}
