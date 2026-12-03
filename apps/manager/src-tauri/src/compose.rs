use std::path::Path;
use std::process::{Command, Output};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::model::{ServiceHealth, ServiceState, ServiceStatus};

pub const PROD_COMPOSE: &str = "infra/docker-compose.prod.yml";
pub const MANAGER_COMPOSE: &str = "infra/manager/docker-compose.manager.yml";

fn compose_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// Serialisiert alle Compose-Operationen dieses Prozesses.
pub fn lock_compose() -> std::sync::MutexGuard<'static, ()> {
    compose_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Deterministischer Compose-Projektname pro dataDir.
pub fn project_name(data_dir: &Path) -> String {
    let canonical = data_dir
        .canonicalize()
        .unwrap_or_else(|_| data_dir.to_path_buf());
    let normalized = normalize_project_path(&canonical.to_string_lossy());
    let digest = format!("{:x}", Sha256::digest(normalized.as_bytes()));
    format!("nexus-{}", &digest[..8])
}

/// Vereinheitlicht Pfade für die Projektnamen-Ableitung (Windows-Verbatim-Prefix,
/// Trenner, Groß-/Kleinschreibung, abschließende Trenner).
fn normalize_project_path(raw: &str) -> String {
    let mut value = raw.replace('\\', "/");
    if let Some(rest) = value.strip_prefix("//?/UNC/") {
        value = format!("//{rest}");
    } else if let Some(rest) = value.strip_prefix("//?/") {
        value = rest.to_string();
    }
    value.trim_end_matches('/').to_lowercase()
}

pub fn installed(data_dir: &Path) -> bool {
    data_dir.join(PROD_COMPOSE).is_file() && data_dir.join(MANAGER_COMPOSE).is_file()
}

pub fn configured(data_dir: &Path) -> bool {
    data_dir.join(".env").is_file()
}

fn compose_args(data_dir: &Path) -> Vec<String> {
    vec![
        "-p".into(),
        project_name(data_dir),
        "--env-file".into(),
        data_dir.join(".env").to_string_lossy().to_string(),
        "-f".into(),
        data_dir.join(PROD_COMPOSE).to_string_lossy().to_string(),
        "-f".into(),
        data_dir.join(MANAGER_COMPOSE).to_string_lossy().to_string(),
        "-f".into(),
        data_dir
            .join("docker-compose.runtime.yml")
            .to_string_lossy()
            .to_string(),
    ]
}

pub fn run_compose(data_dir: &Path, extra: &[&str]) -> Result<Output, String> {
    let _guard = lock_compose();
    let attempt = || {
        command(data_dir)
            .args(extra)
            .output()
            .map_err(|error| format!("docker compose konnte nicht gestartet werden: {error}"))
    };
    let first = attempt()?;
    if first.status.success() {
        return Ok(first);
    }
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&first.stdout),
        String::from_utf8_lossy(&first.stderr)
    )
    .to_lowercase();
    if text.contains("already in progress") || text.contains("no such container") {
        std::thread::sleep(Duration::from_millis(750));
        return attempt();
    }
    Ok(first)
}

/// Konfigurierter `docker compose`-Command (Projekt-Dateien + env).
pub fn command(data_dir: &Path) -> Command {
    let mut command = Command::new("docker");
    command
        .arg("compose")
        .args(compose_args(data_dir))
        .current_dir(data_dir);
    command
}

pub fn stop_services(data_dir: &Path, services: &[&str]) -> Result<(), String> {
    let mut args: Vec<&str> = vec!["stop"];
    args.extend_from_slice(services);
    let output = run_compose(data_dir, &args)?;
    ensure_success(output, "docker compose stop").map(|_| ())
}

fn ensure_success(output: Output, action: &str) -> Result<String, String> {
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Err(format!(
            "{action} fehlgeschlagen (Exit {:?}): {}",
            output.status.code(),
            if stderr.is_empty() { stdout } else { stderr }
        ))
    }
}

pub fn up(data_dir: &Path) -> Result<(), String> {
    let output = run_compose(data_dir, &["up", "-d", "--build"])?;
    ensure_success(output, "docker compose up").map(|_| ())
}

pub fn stop(data_dir: &Path) -> Result<(), String> {
    // `down` entfernt Container/Netzwerk (Volumes bleiben); Ports sind frei.
    let output = run_compose(data_dir, &["down"])?;
    ensure_success(output, "docker compose down").map(|_| ())
}

pub fn restart(data_dir: &Path) -> Result<(), String> {
    let output = run_compose(data_dir, &["restart"])?;
    ensure_success(output, "docker compose restart").map(|_| ())
}

pub fn logs(data_dir: &Path, service: &str, lines: u32) -> Result<Vec<String>, String> {
    if !is_safe_name(service) {
        return Err("Ungültiger Service-Name.".into());
    }
    let tail = lines.clamp(1, 5_000).to_string();
    let output = run_compose(
        data_dir,
        &["logs", "--no-color", "--tail", tail.as_str(), service],
    )?;
    let mut text = String::from_utf8_lossy(&output.stdout).to_string();
    text.push_str(&String::from_utf8_lossy(&output.stderr));
    Ok(text.lines().map(|line| line.to_string()).collect())
}

fn is_safe_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// `docker compose cp <service>:<container_path> <host_path>`.
pub fn copy_from(
    data_dir: &Path,
    service: &str,
    container_path: &str,
    host_path: &Path,
) -> Result<(), String> {
    if !is_safe_name(service) || !container_path.starts_with('/') {
        return Err("Ungültiger Service/Container-Pfad.".into());
    }
    let source = format!("{service}:{container_path}");
    let output = run_compose(
        data_dir,
        &["cp", &source, &host_path.to_string_lossy().to_string()],
    )?;
    ensure_success(output, "docker compose cp").map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn project_name_is_stable_and_data_dir_specific() {
        let a = PathBuf::from(r"C:\Nexus\A");
        let a2 = PathBuf::from(r"C:\Nexus\A");
        let b = PathBuf::from(r"C:\Nexus\B");
        let name = project_name(&a);
        assert!(name.starts_with("nexus-"));
        assert_eq!(name.len(), "nexus-".len() + 8);
        assert_eq!(name, project_name(&a2));
        assert_ne!(name, project_name(&b));
        assert_eq!(
            project_name(Path::new(r"C:\Nexus\A")),
            project_name(Path::new(r"C:\Nexus\A\"))
        );
    }

    #[test]
    fn project_path_normalization_is_stable() {
        assert_eq!(
            normalize_project_path(r"\\?\C:\Nexus\A\"),
            normalize_project_path(r"C:\Nexus\A")
        );
        assert_eq!(
            normalize_project_path(r"\\?\UNC\server\share\Nexus"),
            normalize_project_path(r"\\server\share\Nexus")
        );
        assert_eq!(normalize_project_path(r"C:\Nexus\A"), "c:/nexus/a");
    }
}

pub fn statuses(data_dir: &Path) -> Vec<ServiceStatus> {
    if !installed(data_dir) {
        return Vec::new();
    }
    // Read-only-Abfrage: kein Compose-Lock, damit ein laufendes `up` den
    // Dashboard-Status nicht blockiert; versteckt + hart auf 2 s begrenzt.
    let mut command = command(data_dir);
    command.args(["ps", "--format", "json"]);
    let Some(output) = crate::winproc::output_timeout(command, Duration::from_secs(2)) else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    parse_statuses(&String::from_utf8_lossy(&output.stdout))
}

pub fn running(data_dir: &Path) -> bool {
    statuses(data_dir)
        .iter()
        .any(|service| service.state == ServiceState::Running)
}

pub fn parse_statuses(raw: &str) -> Vec<ServiceStatus> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let values: Vec<Value> = if trimmed.starts_with('[') {
        serde_json::from_str(trimmed).unwrap_or_default()
    } else {
        trimmed
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .collect()
    };

    values
        .into_iter()
        .filter_map(|value| {
            let name = value
                .get("Service")
                .or_else(|| value.get("Name"))
                .and_then(|field| field.as_str())?
                .to_string();
            let state_raw = value
                .get("State")
                .and_then(|field| field.as_str())
                .unwrap_or("");
            let health_raw = value
                .get("Health")
                .and_then(|field| field.as_str())
                .unwrap_or("");
            Some(ServiceStatus {
                name,
                state: match state_raw {
                    "running" => ServiceState::Running,
                    "exited" | "dead" => ServiceState::Exited,
                    "created" | "restarting" | "starting" => ServiceState::Starting,
                    _ => ServiceState::Unknown,
                },
                health: match health_raw {
                    "healthy" => ServiceHealth::Healthy,
                    "unhealthy" => ServiceHealth::Unhealthy,
                    "starting" => ServiceHealth::Starting,
                    _ => ServiceHealth::None,
                },
            })
        })
        .collect()
}

/// Wartet bis `GET <base>/healthz` 2xx liefert (max. 120 s).
/// `insecure` nur fÃ¼r LAN (self-signed `tls internal`); public strikt.
pub fn wait_healthy(base_url: &str, insecure: bool) -> Result<(), String> {
    let url = format!("{}/healthz", base_url.trim_end_matches('/'));
    let mut last = String::new();
    for _ in 0..60 {
        match crate::http::get_ok(&url, insecure) {
            Ok(()) => return Ok(()),
            Err(error) => last = error,
        }
        std::thread::sleep(std::time::Duration::from_secs(2));
    }
    Err(format!(
        "Server-Healthcheck unter {url} nicht erreichbar nach 120 s. {last}"
    ))
}
