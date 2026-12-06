//! Einzel-Dienststeuerung für die nativen Prozesse.
//!
//! Die API bietet keine Einzelsteuerung. Der Manager erlaubt deshalb nur eine
//! klar begrenzte Reparatur-Aktion auf den **eigenen** Prozessen:
//!
//! * Namen: feste Whitelist `postgres|garnet|seaweedfs|livekit|api`.
//! * Aktionen: feste IDs `start|stop|restart` (kein freier Befehl, keine
//!   Argumente, keine Shell).
//! * Nur Prozesse aus `native/state.json`, die unter `<dataDir>/native/bin/**`
//!   liegen, dürfen beendet werden (Reuse-Schutz wie im Stack-Stop).
//! * `start`/`restart` sind **Reparatur im laufenden Stack**: mindestens ein
//!   anderer nativer Dienst muss laufen, und der Stack darf nicht komplett
//!   gestoppt sein. Ein Einzelstart `api` ist nicht möglich, weil der
//!   API-Prozess Env/Token-Abhängigkeiten aus dem Stack-Start braucht
//!   (`native::api_env` ist bewusst privat); dort bleibt nur `stop`.
//!
//! Alles andere liefert `nicht unterstützt` mit Begründung.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// Feste Whitelist; jede andere Eingabe wird abgelehnt.
pub const SERVICES: [&str; 5] = ["postgres", "garnet", "seaweedfs", "livekit", "api"];

/// Wie lange auf das Ende eines Prozesses gewartet wird.
const STOP_BUDGET: Duration = Duration::from_secs(10);
/// Wie lange auf die Bereitschaft nach einem Einzelstart gewartet wird.
const START_TIMEOUT: Duration = Duration::from_secs(45);
const POLL: Duration = Duration::from_millis(300);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceAction {
    Start,
    Stop,
    Restart,
}

impl ServiceAction {
    /// Einzige erlaubte Eingabe aus dem Frontend: feste IDs, exakter Vergleich.
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "start" => Ok(Self::Start),
            "stop" => Ok(Self::Stop),
            "restart" => Ok(Self::Restart),
            _ => Err(format!(
                "Unbekannte Dienst-Aktion: {value} (start|stop|restart)"
            )),
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Stop => "stop",
            Self::Restart => "restart",
        }
    }
}

/// Fähigkeiten eines Whitelist-Dienstes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ServiceControl {
    /// Port, dessen Erreichbarkeit als "läuft" gilt; `None` = kein Einzelstart.
    pub probe_port: Option<u16>,
    /// Einzelstart möglich? (Nicht für `api`; siehe Modul-Doku.)
    pub start: bool,
}

/// Whitelist-Abbildung. Unbekannte Namen sind kein Fehler der UI, sondern der
/// Aufrufer (klare Meldung).
pub fn control_for(name: &str) -> Result<ServiceControl, String> {
    match name {
        "postgres" => Ok(ServiceControl {
            probe_port: Some(crate::native::POSTGRES_PORT),
            start: true,
        }),
        "garnet" => Ok(ServiceControl {
            probe_port: Some(crate::native::GARNET_PORT),
            start: true,
        }),
        "seaweedfs" => Ok(ServiceControl {
            probe_port: Some(crate::native::S3_PORT),
            start: true,
        }),
        "livekit" => Ok(ServiceControl {
            probe_port: Some(crate::native::LIVEKIT_PORT),
            start: true,
        }),
        "api" => Ok(ServiceControl {
            probe_port: None,
            start: false,
        }),
        other => Err(format!(
            "Dienststeuerung für '{other}' wird nicht unterstützt \
             (erlaubt: postgres, garnet, seaweedfs, livekit, api)."
        )),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServiceControlInfo {
    pub name: String,
    pub supported: bool,
    /// PID aus `state.json`, lebt und liegt unter `native/bin`.
    pub managed: bool,
    pub running: bool,
    pub pid: Option<u32>,
    pub actions: Vec<String>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServiceActionResult {
    pub name: String,
    pub action: String,
    pub ok: bool,
    pub pid: Option<u32>,
    pub message: String,
}

/// Nur-Lese-Abbildung für die UI (keine Prozesse, keine Schreibzugriffe).
pub fn statuses(config: &crate::model::ServerConfig, bundle_dir: &Path) -> Vec<ServiceControlInfo> {
    let data_dir = crate::ops::data_dir(config);
    let state = stack_status(config, bundle_dir);
    SERVICES
        .iter()
        .map(|name| {
            let control = control_for(name).ok();
            let tracked = tracked_pid(&data_dir, name);
            let managed = tracked
                .map(|pid| is_native_process(pid, &data_dir))
                .unwrap_or(false);
            let running = state
                .services
                .iter()
                .find(|service| service.name == *name)
                .map(|service| service.state == "running")
                .unwrap_or(false);
            let mut actions = Vec::new();
            let reason = match control {
                None => Some("Unbekannter Dienst.".to_string()),
                Some(control) => {
                    actions.push("stop".to_string());
                    if control.start {
                        actions.push("start".to_string());
                        actions.push("restart".to_string());
                        None
                    } else {
                        Some(
                            "Einzelstart nicht unterstützt: Der API-Prozess braucht Env/Tokens aus \
                             dem Stack-Start. Server neu starten (nativeRestart) oder den Stack starten."
                                .to_string(),
                        )
                    }
                }
            };
            ServiceControlInfo {
                name: name.to_string(),
                supported: control.is_some(),
                managed,
                running,
                pid: if managed { tracked } else { None },
                actions,
                reason,
            }
        })
        .collect()
}

/// Führt genau eine Aktion aus. Unbekannte Namen/Aktionen werden vor jedem
/// Prozesszugriff abgelehnt.
pub fn run(
    config: &crate::model::ServerConfig,
    bundle_dir: &Path,
    name: &str,
    action: &str,
) -> Result<ServiceActionResult, String> {
    let action = ServiceAction::parse(action)?;
    let control = control_for(name)?;
    if !cfg!(windows) {
        return Err("Die Dienststeuerung ist nur unter Windows verfügbar.".into());
    }
    let data_dir = crate::ops::data_dir(config);
    let status = stack_status(config, bundle_dir);
    let service_running = status
        .services
        .iter()
        .any(|service| service.name == name && service.state == "running");
    let others_running = status
        .services
        .iter()
        .any(|service| service.name != name && service.state == "running");

    match action {
        ServiceAction::Stop => {
            let pid = require_managed(name, &data_dir)?;
            stop_service(config, bundle_dir, name, pid);
            let stopped = wait_stopped(control.probe_port);
            Ok(ServiceActionResult {
                name: name.to_string(),
                action: action.id().into(),
                ok: stopped,
                pid: Some(pid),
                message: if stopped {
                    format!("{name} gestoppt (PID {pid}).")
                } else {
                    format!("{name}: Stop angefordert (PID {pid}), Prozess antwortet noch.")
                },
            })
        }
        ServiceAction::Start => {
            if !control.start {
                return Err(unsupported_start(name));
            }
            start_allowed(service_running, others_running)?;
            let pid = start_service(config, bundle_dir, name)?;
            let ready = wait_running(control.probe_port);
            Ok(ServiceActionResult {
                name: name.to_string(),
                action: action.id().into(),
                ok: ready,
                pid: Some(pid),
                message: if ready {
                    format!("{name} gestartet (PID {pid}).")
                } else {
                    format!(
                        "{name} gestartet (PID {pid}), ist aber nach {}s noch nicht bereit.",
                        START_TIMEOUT.as_secs()
                    )
                },
            })
        }
        ServiceAction::Restart => {
            if !control.start {
                return Err(unsupported_start(name));
            }
            let mut stopped_pid = None;
            if let Some(pid) =
                tracked_pid(&data_dir, name).filter(|pid| is_native_process(*pid, &data_dir))
            {
                if service_running {
                    stop_service(config, bundle_dir, name, pid);
                    let _ = wait_stopped(control.probe_port);
                    stopped_pid = Some(pid);
                }
            }
            start_allowed(false, others_running)?;
            let pid = start_service(config, bundle_dir, name)?;
            let ready = wait_running(control.probe_port);
            Ok(ServiceActionResult {
                name: name.to_string(),
                action: action.id().into(),
                ok: ready,
                pid: Some(pid),
                message: match stopped_pid {
                    Some(old) if ready => {
                        format!("{name} neu gestartet (PID {old} → {pid}).")
                    }
                    Some(old) => format!(
                        "{name} neu gestartet (PID {old} → {pid}), ist aber noch nicht bereit."
                    ),
                    None if ready => format!("{name} gestartet (PID {pid})."),
                    None => format!("{name} gestartet (PID {pid}), ist aber noch nicht bereit."),
                },
            })
        }
    }
}

/// `start` ist nur als Reparatur im laufenden Stack erlaubt.
pub fn start_allowed(service_running: bool, others_running: bool) -> Result<(), String> {
    if service_running {
        return Err(
            "Dienst läuft bereits. Für einen Neustart die Aktion 'restart' verwenden.".into(),
        );
    }
    if !others_running {
        return Err(
            "Der Native-Stack ist gestoppt. Einzelstart ist nur als Reparatur im laufenden Stack \
             möglich — bitte den Server starten (nativeStart)."
                .into(),
        );
    }
    Ok(())
}

fn unsupported_start(name: &str) -> String {
    format!(
        "Einzelstart für '{name}' wird nicht unterstützt: Der API-Prozess braucht Env/Tokens aus \
         dem Stack-Start. Server neu starten (nativeRestart) oder den Stack starten."
    )
}

// ── Prozess-/Statuszugriffe ──────────────────────────────────────────────

fn stack_status(
    config: &crate::model::ServerConfig,
    bundle_dir: &Path,
) -> crate::native::NativeStatus {
    crate::native::status(config, bundle_dir)
}

/// Teilmenge der Manager-Datei `native/state.json`. `started_at` wird beim
/// Zurückschreiben unverändert übernommen, damit Stack-Start/Stop sie weiter
/// findet.
#[derive(Debug, Default, Deserialize, serde::Serialize)]
struct StateFile {
    #[serde(default)]
    started_at: String,
    #[serde(default)]
    processes: BTreeMap<String, TrackedProcess>,
}

#[derive(Debug, Clone, Deserialize, serde::Serialize)]
struct TrackedProcess {
    pid: u32,
    #[serde(default)]
    exe: String,
}

fn state_path(data_dir: &Path) -> PathBuf {
    data_dir.join("native").join("state.json")
}

fn tracked_pid(data_dir: &Path, name: &str) -> Option<u32> {
    let text = std::fs::read_to_string(state_path(data_dir)).ok()?;
    let state: StateFile = serde_json::from_str(&text).ok()?;
    state.processes.get(name).map(|process| process.pid)
}

/// Schreibt die neue PID in `state.json`, damit ein späterer Stack-Stop den
/// reparierten Prozess kennt (sonst bliebe er als Waise zurück).
fn track_pid(data_dir: &Path, name: &str, pid: u32, exe: &str) {
    let path = state_path(data_dir);
    let mut state: StateFile = std::fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    state.processes.insert(
        name.to_string(),
        TrackedProcess {
            pid,
            exe: exe.to_string(),
        },
    );
    if let Ok(text) = serde_json::to_string_pretty(&state) {
        let _ = crate::secrets::write_private_text(&path, &text);
    }
}

/// Entfernt den Eintrag, damit ein späterer Stack-Stop ihn nicht mehr sucht.
/// Andere Dienste bleiben unverändert.
fn untrack_pid(data_dir: &Path, name: &str) {
    let path = state_path(data_dir);
    let Some(text) = std::fs::read_to_string(&path).ok() else {
        return;
    };
    let Ok(mut state) = serde_json::from_str::<StateFile>(&text) else {
        return;
    };
    if state.processes.remove(name).is_some() {
        if let Ok(text) = serde_json::to_string_pretty(&state) {
            let _ = crate::secrets::write_private_text(&path, &text);
        }
    }
}

fn require_managed(name: &str, data_dir: &Path) -> Result<u32, String> {
    let pid = tracked_pid(data_dir, name).ok_or_else(|| {
        format!(
            "{name} wird vom Manager nicht verwaltet (keine PID-Datei); Stop nicht unterstützt."
        )
    })?;
    if !is_native_process(pid, data_dir) {
        return Err(format!(
            "{name}: PID {pid} gehört nicht zum Manager (fremder Prozess); Stop nicht unterstützt."
        ));
    }
    Ok(pid)
}

/// Nur Prozesse unter `<dataDir>/native/bin/**` dürfen beendet werden.
fn normalize_image_path(path: &Path) -> String {
    path.to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn is_under_native_bin(path: &Path, data_dir: &Path) -> bool {
    let image = normalize_image_path(path);
    let root = normalize_image_path(&data_dir.join("native").join("bin"));
    image == root || image.starts_with(&format!("{root}\\"))
}

/// Lebt der PID und ist sein Image unter `native/bin`?
fn is_native_process(pid: u32, data_dir: &Path) -> bool {
    match crate::winproc::process_image_path(pid) {
        Some(path) => is_under_native_bin(&path, data_dir),
        None => false,
    }
}

fn kill_pid(pid: u32) {
    let mut command = Command::new("taskkill");
    command
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let _ = crate::winproc::status_timeout(command, STOP_BUDGET);
}

/// Beendet genau einen Whitelist-Dienst. PostgreSQL bekommt zuerst einen
/// kurzen, begrenzten `pg_ctl stop -m fast`, damit die Datenbank sauber
/// herunterfährt; danach (und für alle anderen) greift der Prozessbaum-Kill.
fn stop_service(config: &crate::model::ServerConfig, bundle_dir: &Path, name: &str, pid: u32) {
    if name == "postgres" {
        if let Ok(pg_ctl) =
            crate::native::component_binary(config, bundle_dir, "postgres", "pg_ctl")
        {
            let pgdata = crate::native::native_data_dir(&crate::ops::data_dir(config)).join("pg");
            let mut command = Command::new(&pg_ctl);
            command
                .args(["stop", "-m", "fast", "-w"])
                .arg("-D")
                .arg(&pgdata);
            let _ = crate::winproc::status_timeout(command, STOP_BUDGET);
            if !is_alive(pid) {
                untrack_pid(&crate::ops::data_dir(config), name);
                return;
            }
        }
    }
    kill_pid(pid);
    untrack_pid(&crate::ops::data_dir(config), name);
}

fn is_alive(pid: u32) -> bool {
    crate::winproc::process_image_path(pid).is_some()
}

fn tcp_open(port: u16) -> bool {
    let addr = std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, port));
    std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(400)).is_ok()
}

fn wait_stopped(port: Option<u16>) -> bool {
    let Some(port) = port else { return true };
    let deadline = Instant::now() + STOP_BUDGET;
    while Instant::now() < deadline {
        if !tcp_open(port) {
            return true;
        }
        std::thread::sleep(POLL);
    }
    !tcp_open(port)
}

fn wait_running(port: Option<u16>) -> bool {
    let Some(port) = port else { return true };
    let deadline = Instant::now() + START_TIMEOUT;
    while Instant::now() < deadline {
        if tcp_open(port) {
            return true;
        }
        std::thread::sleep(POLL);
    }
    tcp_open(port)
}

// ── Einzelstart ─────────────────────────────────────────────────────────

fn open_log(path: &Path) -> Result<std::fs::File, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|error| format!("{}: {error}", path.display()))
}

fn spawn(
    name: &str,
    exe: &Path,
    args: &[String],
    cwd: &Path,
    logs: &Path,
    env: Option<&BTreeMap<String, String>>,
) -> Result<u32, String> {
    let log = open_log(&logs.join(format!("{name}.log")))?;
    let log_err = log.try_clone().map_err(|error| error.to_string())?;
    let mut command = Command::new(exe);
    command
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err));
    if let Some(env) = env {
        command.envs(env);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let child = command
        .spawn()
        .map_err(|error| format!("{name} starten: {error}"))?;
    let pid = child.id();
    drop(child);
    Ok(pid)
}

/// Startet genau einen Whitelist-Dienst mit festen Argumenten.
fn start_service(
    config: &crate::model::ServerConfig,
    bundle_dir: &Path,
    name: &str,
) -> Result<u32, String> {
    let data_dir = crate::ops::data_dir(config);
    let logs = crate::native::native_logs_dir(&data_dir);
    let data = crate::native::native_data_dir(&data_dir);
    let configs = crate::native::native_config_dir(&data_dir);
    let pid = match name {
        "postgres" => {
            let pg_ctl = crate::native::component_binary(config, bundle_dir, "postgres", "pg_ctl")?;
            let pgdata = data.join("pg");
            let mut command = Command::new(&pg_ctl);
            command
                .args([
                    "start",
                    "-w",
                    "-l",
                    &logs.join("postgres.log").to_string_lossy(),
                ])
                .arg("-D")
                .arg(&pgdata);
            let output = crate::winproc::output_timeout(command, START_TIMEOUT)
                .ok_or("pg_ctl start: Zeitüberschreitung.")?;
            if !output.status.success() {
                return Err(format!(
                    "PostgreSQL startet nicht (native/logs/postgres.log): {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ));
            }
            // PID aus postmaster.pid; pg_ctl startet den Server als Kind.
            std::fs::read_to_string(pgdata.join("postmaster.pid"))
                .ok()
                .and_then(|text| {
                    text.lines()
                        .next()
                        .and_then(|line| line.trim().parse().ok())
                })
                .ok_or("PostgreSQL-PID fehlt (postmaster.pid).".to_string())
        }
        "garnet" => {
            let exe =
                crate::native::component_binary(config, bundle_dir, "garnet", "GarnetServer")?;
            spawn(
                name,
                &exe,
                &[
                    "--port".into(),
                    crate::native::GARNET_PORT.to_string(),
                    "--bind".into(),
                    "127.0.0.1".into(),
                    "--memory".into(),
                    "1g".into(),
                    "--lua".into(),
                    "--lua-transaction-mode".into(),
                    "--checkpointdir".into(),
                    data.join("garnet").to_string_lossy().to_string(),
                ],
                &data_dir,
                &logs,
                None,
            )
        }
        "seaweedfs" => {
            let exe = crate::native::component_binary(config, bundle_dir, "seaweedfs", "weed")?;
            spawn(
                name,
                &exe,
                &[
                    "server".into(),
                    format!("-dir={}", data.join("seaweed").to_string_lossy()),
                    "-ip=127.0.0.1".into(),
                    format!("-master.port={}", crate::native::SEAWEED_MASTER_PORT),
                    format!("-volume.port={}", crate::native::SEAWEED_VOLUME_PORT),
                    format!("-filer.port={}", crate::native::SEAWEED_FILER_PORT),
                    "-s3".into(),
                    format!("-s3.port={}", crate::native::S3_PORT),
                    format!("-s3.config={}", configs.join("s3.json").to_string_lossy()),
                ],
                &data_dir,
                &logs,
                None,
            )
        }
        "livekit" => {
            let exe =
                crate::native::component_binary(config, bundle_dir, "livekit", "livekit-server")?;
            spawn(
                name,
                &exe,
                &[
                    "--config".into(),
                    configs.join("livekit.yaml").to_string_lossy().to_string(),
                ],
                &data_dir,
                &logs,
                None,
            )
        }
        "api" => return Err(unsupported_start("api")),
        other => {
            return Err(format!(
                "Dienststeuerung für '{other}' wird nicht unterstützt."
            ))
        }
    }?;
    // Reparatur bleibt für einen späteren Stack-Stop auffindbar.
    track_pid(&data_dir, name, pid, name);
    Ok(pid)
}

/// Hilfsfunktion für Tests: ist `data_dir` ein plausibler Manager-Pfad?
#[cfg(test)]
fn fake_native_bin(data_dir: &Path) -> std::path::PathBuf {
    data_dir.join("native").join("bin")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{LivekitConfig, Mode, PortConfig, ServerConfig};
    use std::path::PathBuf;

    fn test_config() -> ServerConfig {
        ServerConfig {
            mode: Mode::Native,
            domain: None,
            acme_email: None,
            lan_host: None,
            tailscale: None,
            native: Default::default(),
            ports: PortConfig {
                http: 18080,
                https: 443,
            },
            registration_open: true,
            livekit: LivekitConfig { enabled: false },
            data_dir: std::env::temp_dir()
                .join(format!("nexus-native-actions-{}", std::process::id()))
                .to_string_lossy()
                .to_string(),
        }
    }

    #[test]
    fn rejects_unknown_services_and_actions() {
        for bad in ["", "caddy", "postgres ", "Postgres", "redis", "api; stop"] {
            assert!(control_for(bad).is_err(), "akzeptiert: {bad:?}");
        }
        for bad in [
            "",
            "kill",
            "START",
            "start ",
            "restart --all",
            "cmd /c whoami",
        ] {
            assert!(ServiceAction::parse(bad).is_err(), "akzeptiert: {bad:?}");
        }
        for good in ["postgres", "garnet", "seaweedfs", "livekit", "api"] {
            assert!(control_for(good).is_ok(), "abgelehnt: {good}");
        }
        for good in ["start", "stop", "restart"] {
            assert!(ServiceAction::parse(good).is_ok(), "abgelehnt: {good}");
        }
    }

    #[test]
    fn whitelist_maps_ports_and_api_has_no_single_start() {
        assert_eq!(
            control_for("postgres").unwrap().probe_port,
            Some(crate::native::POSTGRES_PORT)
        );
        assert_eq!(
            control_for("garnet").unwrap().probe_port,
            Some(crate::native::GARNET_PORT)
        );
        assert_eq!(
            control_for("seaweedfs").unwrap().probe_port,
            Some(crate::native::S3_PORT)
        );
        assert_eq!(
            control_for("livekit").unwrap().probe_port,
            Some(crate::native::LIVEKIT_PORT)
        );
        assert!(control_for("postgres").unwrap().start);
        assert!(control_for("garnet").unwrap().start);
        let api = control_for("api").unwrap();
        assert!(!api.start);
        assert_eq!(api.probe_port, None);
    }

    #[test]
    fn start_is_only_a_repair_inside_a_running_stack() {
        // Stack komplett aus: kein Einzelstart.
        let error = start_allowed(false, false).unwrap_err();
        assert!(error.contains("Native-Stack ist gestoppt"), "{error}");
        // Dienst läuft: erst restart.
        let error = start_allowed(true, true).unwrap_err();
        assert!(error.contains("läuft bereits"), "{error}");
        // Reparatur: andere Dienste laufen, dieser nicht.
        assert!(start_allowed(false, true).is_ok());
    }

    #[test]
    fn tracking_keeps_repair_visible_for_a_later_stack_stop() {
        let dir =
            std::env::temp_dir().join(format!("nexus-native-actions-track-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("native")).unwrap();
        let state = format!(
            r#"{{"started_at":"2026-12-06T01:00:00Z","processes":{{"garnet":{{"pid":4321,"exe":"garnetserver.exe"}}}}}}"#
        );
        std::fs::write(dir.join("native/state.json"), state).unwrap();
        assert_eq!(tracked_pid(&dir, "garnet"), Some(4321));

        // Reparatur setzt die neue PID; andere Einträge bleiben erhalten.
        track_pid(&dir, "livekit", 777, "livekit-server.exe");
        assert_eq!(tracked_pid(&dir, "garnet"), Some(4321));
        assert_eq!(tracked_pid(&dir, "livekit"), Some(777));
        // `started_at` darf nicht verloren gehen (Stack kennt sonst den Start nicht).
        let text = std::fs::read_to_string(dir.join("native/state.json")).unwrap();
        assert!(text.contains("2026-12-06T01:00:00Z"), "{text}");

        // Stop entfernt nur den eigenen Eintrag.
        untrack_pid(&dir, "garnet");
        assert_eq!(tracked_pid(&dir, "garnet"), None);
        assert_eq!(tracked_pid(&dir, "livekit"), Some(777));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unsupported_start_explains_env_dependency() {
        let message = unsupported_start("api");
        assert!(message.contains("nicht unterstützt"), "{message}");
        assert!(message.contains("nativeRestart"), "{message}");
    }

    #[test]
    fn action_ids_are_stable() {
        assert_eq!(ServiceAction::Start.id(), "start");
        assert_eq!(ServiceAction::Stop.id(), "stop");
        assert_eq!(ServiceAction::Restart.id(), "restart");
        for action in [
            ServiceAction::Start,
            ServiceAction::Stop,
            ServiceAction::Restart,
        ] {
            assert_eq!(ServiceAction::parse(action.id()).unwrap(), action);
        }
    }

    #[test]
    fn ownership_only_accepts_native_bin_paths() {
        let dir = PathBuf::from(r"C:\ProgramData\Nexus");
        let bin = fake_native_bin(&dir);
        assert!(is_under_native_bin(
            &bin.join("postgres/17.12/pgsql/bin/postgres.exe"),
            &dir
        ));
        assert!(!is_under_native_bin(
            Path::new(r"C:\Windows\System32\cmd.exe"),
            &dir
        ));
        assert!(!is_under_native_bin(
            Path::new(r"C:\ProgramData\Nexus\native\bin-evil\x.exe"),
            &dir
        ));
        // Case-insensitiv und mit `/`-Trennern (Windows-Pfade sind es auch).
        assert!(is_under_native_bin(
            Path::new(r"c:/programdata/nexus/native/bin/garnet/GarnetServer.exe"),
            &dir
        ));
    }

    #[test]
    fn status_without_state_is_unmanaged_on_windows() {
        let dir = std::env::temp_dir().join(format!("nexus-native-actions-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Kein state.json → keine PID → nicht verwaltet.
        assert_eq!(tracked_pid(&dir, "postgres"), None);
        let error = require_managed("postgres", &dir).unwrap_err();
        assert!(error.contains("nicht verwaltet"), "{error}");

        // Fremde PID (z. B. eigener Testprozess) darf nie als nativ gelten.
        let state = format!(
            r#"{{"started_at":"","processes":{{"postgres":{{"pid":{},"exe":"postgres.exe"}}}}}}"#,
            std::process::id()
        );
        std::fs::create_dir_all(dir.join("native")).unwrap();
        std::fs::write(dir.join("native/state.json"), state).unwrap();
        assert_eq!(tracked_pid(&dir, "postgres"), Some(std::process::id()));
        let error = require_managed("postgres", &dir).unwrap_err();
        assert!(error.contains("nicht unterstützt"), "{error}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn run_rejects_unknown_input_before_touching_processes() {
        let config = test_config();
        let bundle = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../server");
        let error = run(&config, &bundle, "caddy", "stop").unwrap_err();
        assert!(error.contains("nicht unterstützt"), "{error}");
        let error = run(&config, &bundle, "postgres", "rm -rf").unwrap_err();
        assert!(error.contains("Unbekannte Dienst-Aktion"), "{error}");
    }
}
