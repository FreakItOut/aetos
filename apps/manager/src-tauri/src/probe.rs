use std::net::{TcpListener, UdpSocket};
use std::path::Path;
use std::time::{Duration, Instant};

use crate::compose;
use crate::model::{DockerInfo, EnvProbe, PortsFree, ServerInfo, WindowsInfo, WslInfo};

/// Gesamtbudget für `probe` (jeder Einzelaufruf zusätzlich auf 2 s begrenzt).
const PROBE_BUDGET: Duration = Duration::from_secs(4);

pub fn probe(data_dir: &Path) -> EnvProbe {
    let deadline = Instant::now() + PROBE_BUDGET;
    let windows = windows_info(deadline);
    let docker = docker_info(deadline);
    let wsl = wsl_info(deadline);
    let loaded = crate::config::load_manager_config(data_dir).ok();
    let ports = loaded
        .as_ref()
        .map(|config| config.ports.clone())
        .unwrap_or(crate::model::PortConfig {
            http: 80,
            https: 443,
        });
    let mut ports = ports_free(ports.http, ports.https, 7881, 3478);
    // TURN nur prüfen, wenn er im Modus aktiv ist (public).
    if !matches!(
        loaded.as_ref().map(|config| config.mode),
        Some(crate::model::Mode::Public)
    ) {
        ports.turn_udp = true;
    }
    let server = server_info(data_dir);
    EnvProbe {
        windows,
        docker,
        wsl,
        ports,
        server,
        tailscale: crate::tailscale::status_within(deadline),
    }
}

fn output(program: &str, args: &[&str], deadline: Instant) -> Option<String> {
    let output = crate::winproc::output_within(program, args, deadline)?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn windows_info(deadline: Instant) -> WindowsInfo {
    let version = output("cmd", &["/C", "ver"], deadline).unwrap_or_else(|| "Windows".into());
    let elevated = crate::winproc::status_within("net", &["session"], deadline)
        .map(|status| status.success())
        .unwrap_or(false);
    WindowsInfo {
        version,
        arch: std::env::consts::ARCH.to_string(),
        elevated,
    }
}

fn docker_info(deadline: Instant) -> DockerInfo {
    let version = output("docker", &["--version"], deadline);
    let installed = version.is_some();
    let running = installed
        && output(
            "docker",
            &["info", "--format", "{{.ServerVersion}}"],
            deadline,
        )
        .is_some();
    let compose = if installed {
        output("docker", &["compose", "version", "--short"], deadline)
            .or_else(|| output("docker", &["compose", "version"], deadline))
    } else {
        None
    };
    DockerInfo {
        installed,
        running,
        version,
        compose,
    }
}

fn wsl_info(deadline: Instant) -> WslInfo {
    let status = crate::winproc::output_within("wsl", &["--status"], deadline);
    let version = output("wsl", &["--version"], deadline).map(|text| {
        text.lines()
            .next()
            .unwrap_or_default()
            .replace('\0', "")
            .trim()
            .to_string()
    });
    let installed = matches!(&status, Some(result) if result.status.success()) || version.is_some();
    let virtualization_enabled = status.and_then(|result| {
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        )
        .to_lowercase();
        if text.contains("virtualisierung") || text.contains("virtualization") {
            if text.contains("deaktiviert") || text.contains("disabled") {
                Some(false)
            } else if text.contains("aktiviert") || text.contains("enabled") {
                Some(true)
            } else {
                None
            }
        } else {
            None
        }
    });
    WslInfo {
        installed,
        version,
        virtualization_enabled,
    }
}

pub fn ports_free(http: u16, https: u16, livekit_tcp: u16, turn_udp: u16) -> PortsFree {
    PortsFree {
        http: tcp_free(http),
        https: tcp_free(https),
        livekit_tcp: tcp_free(livekit_tcp),
        turn_udp: udp_free(turn_udp),
    }
}

fn tcp_free(port: u16) -> bool {
    TcpListener::bind(("0.0.0.0", port)).is_ok()
}

fn udp_free(port: u16) -> bool {
    UdpSocket::bind(("0.0.0.0", port)).is_ok()
}

fn server_info(data_dir: &Path) -> ServerInfo {
    let loaded = crate::config::load_manager_config(data_dir).ok();
    let native_env = data_dir
        .join("native")
        .join("config")
        .join("native.env")
        .is_file();
    let native_mode = loaded
        .as_ref()
        .map(|config| config.mode == crate::model::Mode::Native)
        .unwrap_or(false);
    if native_mode || native_env {
        let installed = data_dir.join("native").join("bin").is_dir();
        let running = loaded
            .as_ref()
            .map(crate::native::is_running)
            .unwrap_or(false);
        return ServerInfo {
            dir: data_dir.to_string_lossy().to_string(),
            installed,
            configured: true,
            running,
            mode: loaded
                .as_ref()
                .map(|config| config.mode)
                .or(Some(crate::model::Mode::Native)),
        };
    }
    let installed = compose::installed(data_dir);
    ServerInfo {
        dir: data_dir.to_string_lossy().to_string(),
        installed,
        configured: compose::configured(data_dir),
        running: installed && compose::running(data_dir),
        mode: loaded.map(|config| config.mode),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Mode, ServiceHealth, ServiceState};
    use std::fs;
    use std::path::PathBuf;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "nexus-probe-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn native_config(dir: &Path) -> crate::model::ServerConfig {
        crate::model::ServerConfig {
            mode: Mode::Native,
            domain: None,
            acme_email: None,
            lan_host: None,
            tailscale: None,
            native: Default::default(),
            ports: crate::model::PortConfig {
                http: 80,
                https: 443,
            },
            registration_open: true,
            livekit: crate::model::LivekitConfig { enabled: true },
            data_dir: dir.to_string_lossy().to_string(),
        }
    }

    #[test]
    fn probe_completes_within_budget_and_has_no_raw_commands() {
        let dir = temp_dir("probe-budget");
        let started = Instant::now();
        let _ = probe(&dir);
        let elapsed = started.elapsed();
        assert!(
            elapsed < Duration::from_secs(5),
            "probe dauerte {elapsed:?}"
        );
        let source = include_str!("probe.rs");
        let raw = ["Command::", "new"].concat();
        assert!(
            !source.contains(&raw),
            "probe.rs darf kein rohes Command nutzen"
        );
        assert!(source.contains("winproc"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn native_env_marks_server_configured() {
        let dir = temp_dir("native-env");
        fs::create_dir_all(dir.join("native/config")).unwrap();
        fs::write(dir.join("native/config/native.env"), "X=1\n").unwrap();

        let info = server_info(&dir);
        assert!(info.configured);
        assert_eq!(info.dir, dir.to_string_lossy());
        assert_eq!(info.mode, Some(Mode::Native));
        assert!(!info.running);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn native_manager_mode_marks_server_configured() {
        let dir = temp_dir("native-mode");
        crate::config::save_manager_config(&native_config(&dir)).unwrap();

        let info = server_info(&dir);
        assert!(info.configured);
        assert_eq!(info.mode, Some(Mode::Native));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn docker_env_stays_configured_without_native_mode() {
        let dir = temp_dir("docker-env");
        fs::write(dir.join(".env"), "X=1\n").unwrap();

        let info = server_info(&dir);
        assert!(info.configured);
        assert_eq!(info.mode, None);
        assert!(!info.running);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_compose_ps_json_array() {
        let raw = r#"[{"Service":"api","State":"running","Health":"healthy"},{"Service":"caddy","State":"exited","Health":""}]"#;
        let statuses = compose::parse_statuses(raw);
        assert_eq!(statuses.len(), 2);
        assert_eq!(statuses[0].name, "api");
        assert_eq!(statuses[0].state, ServiceState::Running);
        assert_eq!(statuses[0].health, ServiceHealth::Healthy);
        assert_eq!(statuses[1].state, ServiceState::Exited);
        assert_eq!(statuses[1].health, ServiceHealth::None);
    }

    #[test]
    fn parses_ndjson_compose_output() {
        let raw = "{\"Service\":\"api\",\"State\":\"running\",\"Health\":\"starting\"}\n{\"Service\":\"livekit\",\"State\":\"restarting\",\"Health\":\"\"}";
        let statuses = compose::parse_statuses(raw);
        assert_eq!(statuses.len(), 2);
        assert_eq!(statuses[0].health, ServiceHealth::Starting);
        assert_eq!(statuses[1].state, ServiceState::Starting);
    }
}
