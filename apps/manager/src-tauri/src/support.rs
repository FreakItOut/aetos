//! Support-Bundle für die Diagnose (ZIP) und die effektive Server-Konfiguration.
//!
//! Sicherheitsgrenze: Das Bundle enthält ausschließlich Logs, einen
//! Health-Snapshot, Systeminformationen und **redigierte** Manager-Dateien.
//! Secrets (Token, Schlüssel, Passwörter, Passphrasen) werden vor dem
//! Schreiben entfernt; `.env` und Zertifikate sind bewusst nicht enthalten.

use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::model::{Mode, ServerConfig, SetupProgress};

/// Maximale Logmenge je Datei (die letzten 2 MB).
pub const LOG_TAIL_BYTES: u64 = 2 * 1024 * 1024;
pub const SUPPORT_DIR: &str = "manager/support";

/// Nexus-Aufgaben der Windows-Aufgabenplanung (nur Status, kein Start).
pub const NEXUS_TASKS: [&str; 9] = [
    "Nexus Native Autostart",
    "Nexus Native Backup",
    "Nexus Native Watchdog",
    "Nexus Native Cert Renew",
    "Nexus Native Offsite Backup",
    "Nexus Native Restore Drill",
    "Nexus Native Retention",
    "Nexus Native DB Maintenance",
    "Nexus Native Storage Report",
];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SupportBundle {
    pub path: String,
    pub size_bytes: u64,
    pub files: Vec<String>,
    pub created_at: String,
}

/// Effektive Server-Konfiguration für die Read-only-Ansicht (redigiert).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveConfig {
    pub mode: String,
    pub network: String,
    pub listen_host: Option<String>,
    pub base_url: String,
    pub http_port: u16,
    pub https_port: u16,
    pub livekit_enabled: bool,
    pub tailscale_host: Option<String>,
    pub data_dir: String,
    pub registration_open: bool,
    pub domain: Option<String>,
    pub acme_email: Option<String>,
    pub warnings: Vec<String>,
}

// ── Support-Bundle ────────────────────────────────────────────────────────

pub fn support_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(SUPPORT_DIR)
}

/// Schreibt das ZIP. `progress(step, message, percent)` wird für die UI aufgerufen.
pub fn create<F: FnMut(&str, &str, u8)>(
    config: &ServerConfig,
    data_dir: &Path,
    progress: &mut F,
) -> Result<SupportBundle, String> {
    progress("logs", "Logs und Systemzustand sammeln …", 10);
    let snapshot = crate::health::snapshot(config);
    // Der Verlauf profitiert auch von manuell erzeugten Bundles.
    let _ = crate::history::append(data_dir, &snapshot);
    let health_json = serde_json::to_string_pretty(&snapshot)
        .map_err(|error| format!("Health-Snapshot serialisieren: {error}"))?;

    progress("system", "Systeminformationen und Aufgabenstatus lesen …", 35);
    let info = system_info(config, data_dir);

    let entries = collect_entries(config, data_dir, &health_json, &info);
    let folder = support_dir(data_dir);
    fs::create_dir_all(&folder).map_err(|error| format!("Support-Ordner anlegen: {error}"))?;
    let file_name = format!(
        "nexus-support-{}.zip",
        chrono::Utc::now().format("%Y%m%dT%H%M%SZ")
    );
    let path = folder.join(file_name);

    progress("zip", "ZIP schreiben …", 75);
    let size_bytes = write_zip(&path, &entries)?;
    let _ = crate::secrets::restrict_acl_own_best_effort(&path);

    progress("done", "Support-Bundle erstellt.", 100);
    Ok(SupportBundle {
        path: path.to_string_lossy().to_string(),
        size_bytes,
        files: entries.into_iter().map(|(name, _)| name).collect(),
        created_at: chrono::Utc::now().to_rfc3339(),
    })
}

/// Sammelt alle Dateien des Bundles als `(Name im ZIP, Inhalt)`.
///
/// `health_json` und `system_info` werden übergeben, damit die Funktion ohne
/// Netzwerk-/Prozesszugriffe testbar bleibt.
pub fn collect_entries(
    _config: &ServerConfig,
    data_dir: &Path,
    health_json: &str,
    system_info: &str,
) -> Vec<(String, Vec<u8>)> {
    let mut entries = Vec::new();
    for (name, path) in log_candidates(data_dir) {
        if let Some(bytes) = read_tail(&path, LOG_TAIL_BYTES) {
            entries.push((name.to_string(), bytes));
        }
    }
    entries.push(("health.json".into(), health_json.as_bytes().to_vec()));
    if let Some(text) = redacted_config_file(&data_dir.join(crate::config::MANAGER_CONFIG_FILE)) {
        entries.push(("manager.json".into(), text.into_bytes()));
    }
    if let Some(text) = redacted_config_file(&data_dir.join(crate::settings::SETTINGS_FILE)) {
        entries.push(("manager-settings.json".into(), text.into_bytes()));
    }
    entries.push(("system-info.txt".into(), system_info.as_bytes().to_vec()));
    entries
}

/// Feste Log-Reihenfolge; fehlende Dateien werden übersprungen.
fn log_candidates(data_dir: &Path) -> Vec<(&'static str, PathBuf)> {
    vec![
        ("api.log", data_dir.join("native/logs/api.log")),
        ("caddy.log", data_dir.join("native/logs/caddy.log")),
        ("livekit.log", data_dir.join("native/logs/livekit.log")),
        ("watchdog.log", data_dir.join("watchdog.log")),
        ("alert.log", data_dir.join("alert.log")),
        ("cert-renew.log", data_dir.join("cert-renew.log")),
        ("offsite-backup.log", data_dir.join("offsite-backup.log")),
        ("restore-drill.log", data_dir.join("restore-drill.log")),
    ]
}

/// Liest die letzten `max_bytes`; `None`, wenn die Datei fehlt/nicht lesbar ist.
fn read_tail(path: &Path, max_bytes: u64) -> Option<Vec<u8>> {
    let mut file = fs::File::open(path).ok()?;
    let length = file.metadata().ok()?.len();
    let start = length.saturating_sub(max_bytes);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buffer = Vec::new();
    file.take(max_bytes).read_to_end(&mut buffer).ok()?;
    Some(buffer)
}

pub fn write_zip(path: &Path, entries: &[(String, Vec<u8>)]) -> Result<u64, String> {
    let file = fs::File::create(path).map_err(|error| format!("ZIP anlegen: {error}"))?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default();
    for (name, bytes) in entries {
        zip.start_file(name.as_str(), options)
            .map_err(|error| format!("ZIP-Eintrag {name}: {error}"))?;
        zip.write_all(bytes)
            .map_err(|error| format!("ZIP schreiben {name}: {error}"))?;
    }
    zip.finish().map_err(|error| format!("ZIP abschließen: {error}"))?;
    fs::metadata(path)
        .map(|meta| meta.len())
        .map_err(|error| format!("ZIP-Stat: {error}"))
}

// ── Redaktion ─────────────────────────────────────────────────────────────

/// Redigiert eine JSON-Konfigurationsdatei. Ungültiges JSON wird nicht
/// durchgereicht, damit keine Secrets in einer Fehlermeldung landen.
pub fn redact_json_text(raw: &str) -> String {
    let mut value: Value = match serde_json::from_str(raw) {
        Ok(value) => value,
        Err(_) => {
            return serde_json::to_string_pretty(&json!({
                "error": "Datei ist kein gültiges JSON und wurde nicht übernommen."
            }))
            .unwrap_or_else(|_| "{\"error\":\"nicht lesbar\"}".into())
        }
    };
    redact_value(&mut value);
    serde_json::to_string_pretty(&value).unwrap_or_else(|_| "{}".into())
}

fn redacted_config_file(path: &Path) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .map(|raw| redact_json_text(&raw))
}

fn redact_value(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (key, entry) in map.iter_mut() {
                let normalized = normalized_key(key);
                if normalized == "acmeemail" || normalized == "email" {
                    if let Some(text) = entry.as_str() {
                        *entry = json!(redact_email(text));
                        continue;
                    }
                }
                if is_sensitive_key(&normalized) {
                    *entry = json!("[redigiert]");
                    continue;
                }
                redact_value(entry);
                if let Some(text) = entry.as_str() {
                    let safe = redact_url_credentials(text);
                    if safe != text {
                        *entry = json!(safe);
                    }
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                redact_value(item);
            }
        }
        _ => {}
    }
}

fn normalized_key(key: &str) -> String {
    key.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase()
}

fn is_sensitive_key(normalized: &str) -> bool {
    const PARTS: [&str; 12] = [
        "token",
        "secret",
        "password",
        "passphrase",
        "apikey",
        "privatekey",
        "credential",
        "authorization",
        "cookie",
        "jwt",
        "encryptionkey",
        "signingkey",
    ];
    normalized.contains("key") || PARTS.iter().any(|part| normalized.contains(part))
}

/// Zeigt nur das erste Zeichen der lokalen Adresse.
pub fn redact_email(value: &str) -> String {
    match value.split_once('@') {
        Some((local, domain)) => {
            let first = local.chars().next().unwrap_or('*');
            format!("{first}***@{domain}")
        }
        None => "***".into(),
    }
}

/// Entfernt `user:pass@` aus URLs (z. B. Webhook-/Update-URLs).
pub fn redact_url_credentials(value: &str) -> String {
    let Some(scheme_end) = value.find("://") else {
        return value.to_string();
    };
    let rest = &value[scheme_end + 3..];
    let authority_end = rest
        .find(['/', '?', '#'])
        .unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let Some(at) = authority.rfind('@') else {
        return value.to_string();
    };
    format!(
        "{}[redigiert]{}",
        &value[..scheme_end + 3],
        &rest[at..]
    )
}

// ── Systeminformationen ───────────────────────────────────────────────────

pub fn system_info(config: &ServerConfig, data_dir: &Path) -> String {
    let tasks: Vec<(String, String)> = NEXUS_TASKS
        .iter()
        .map(|name| {
            let status = crate::tasks::status(name);
            let state = if !status.supported {
                "nicht unterstützt"
            } else if status.enabled {
                "aktiv"
            } else {
                "inaktiv oder nicht vorhanden"
            };
            ((*name).to_string(), state.to_string())
        })
        .collect();
    system_info_text(config, data_dir, &tasks)
}

/// Reiner Textbaustein (ohne `schtasks`/`cmd`), damit er testbar ist.
pub fn system_info_text(
    config: &ServerConfig,
    data_dir: &Path,
    tasks: &[(String, String)],
) -> String {
    let server_version = crate::update::current_version(data_dir);
    let mut text = String::new();
    text.push_str("Nexus Server Control Center – Systeminformationen\n");
    text.push_str("=================================================\n");
    text.push_str(&format!(
        "Erstellt:          {}\n",
        chrono::Utc::now().to_rfc3339()
    ));
    text.push_str(&format!("Windows:           {}\n", windows_version()));
    text.push_str(&format!(
        "Architektur:       {} ({})\n",
        std::env::consts::ARCH,
        std::env::consts::OS
    ));
    text.push_str(&format!(
        "App-Version:       {}\n",
        env!("CARGO_PKG_VERSION")
    ));
    text.push_str(&format!("Server-Version:    {server_version}\n"));
    text.push_str(&format!("API-Version:       {server_version}\n"));
    text.push_str(&format!(
        "Datenverzeichnis:  {}\n",
        data_dir.to_string_lossy()
    ));
    text.push_str(&format!("Modus:             {}\n", mode_name(config.mode)));
    text.push_str(&format!(
        "Netzwerk:          {}\n",
        effective_network(config)
    ));
    let ports = config.effective_ports();
    text.push_str(&format!("Ports:             HTTP {} / HTTPS {}\n", ports.http, ports.https));
    text.push_str(&format!(
        "LiveKit:           {}\n",
        if config.livekit.enabled { "aktiv" } else { "aus" }
    ));
    text.push_str("\nAufgabenplanung (nur Status):\n");
    if tasks.is_empty() {
        text.push_str("  (keine Angaben)\n");
    } else {
        for (name, state) in tasks {
            text.push_str(&format!("  {name}: {state}\n"));
        }
    }
    text
}

fn windows_version() -> String {
    if let Some(output) = crate::winproc::output_within(
        "cmd",
        &["/c", "ver"],
        Instant::now() + Duration::from_secs(2),
    ) {
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !text.is_empty() {
                return text;
            }
        }
    }
    "unbekannt".into()
}

fn mode_name(mode: Mode) -> &'static str {
    match mode {
        Mode::Local => "local",
        Mode::Lan => "lan",
        Mode::Public => "public",
        Mode::Tailscale => "tailscale",
        Mode::Native => "native",
    }
}

fn network_name(network: crate::model::NativeNetwork) -> &'static str {
    match network {
        crate::model::NativeNetwork::Local => "local",
        crate::model::NativeNetwork::Lan => "lan",
        crate::model::NativeNetwork::Tailscale => "tailscale",
        crate::model::NativeNetwork::Public => "public",
    }
}

/// Netzwerkprofil der effektiven Konfiguration (Docker-Modi haben kein
/// eigenes `native.network`, daher wird der Modus gespiegelt).
fn effective_network(config: &ServerConfig) -> &'static str {
    if config.mode == Mode::Native {
        network_name(config.native_network())
    } else {
        match config.mode {
            Mode::Local => "local",
            Mode::Lan => "lan",
            Mode::Public => "public",
            Mode::Tailscale => "tailscale",
            Mode::Native => "local",
        }
    }
}

/// Host, an dem der Server effektiv lauscht (nur Anzeige).
fn effective_listen_host(config: &ServerConfig) -> Option<String> {
    match config.mode {
        Mode::Local => Some("localhost".into()),
        Mode::Lan => config.effective_lan_host().map(str::to_string),
        Mode::Public => config.effective_domain().map(str::to_string),
        Mode::Tailscale => crate::tailscale::host(config),
        Mode::Native => config.native_host(),
    }
}

// ── Effektive Konfiguration (read-only) ───────────────────────────────────

pub fn effective_config(config: &ServerConfig) -> EffectiveConfig {
    let ports = config.effective_ports();
    EffectiveConfig {
        mode: mode_name(config.mode).into(),
        network: effective_network(config).into(),
        listen_host: effective_listen_host(config),
        base_url: crate::config::base_url(config),
        http_port: ports.http,
        https_port: ports.https,
        livekit_enabled: config.livekit.enabled,
        tailscale_host: config
            .effective_tailscale()
            .and_then(|tailscale| tailscale.host.clone()),
        data_dir: config.data_dir.trim().to_string(),
        registration_open: config.registration_open,
        domain: config.effective_domain().map(str::to_string),
        acme_email: config
            .effective_acme_email()
            .map(redact_email),
        warnings: crate::config::warnings(config),
    }
}

// ── Tauri-Commands ────────────────────────────────────────────────────────

#[tauri::command(rename = "createSupportBundle", rename_all = "camelCase")]
pub async fn create_support_bundle(app: AppHandle) -> Result<SupportBundle, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<crate::ManagerState>();
        let data_dir = state.data_dir();
        let config = crate::ops::load_config(&data_dir)?;
        let handle = app.clone();
        crate::support::create(&config, &data_dir, &mut |step, message, percent| {
            let _ = handle.emit(
                "support:progress",
                SetupProgress {
                    step: step.to_string(),
                    message: message.to_string(),
                    percent,
                },
            );
        })
    })
    .await
    .map_err(|error| format!("createSupportBundle: {error}"))?
}

#[tauri::command(rename = "openSupportFolder", rename_all = "camelCase")]
pub fn open_support_folder(app: AppHandle) -> Result<(), String> {
    let state = app.state::<crate::ManagerState>();
    let folder = support_dir(&state.data_dir());
    fs::create_dir_all(&folder).map_err(|error| format!("Support-Ordner anlegen: {error}"))?;
    crate::shell_open::open_path(&folder)
}

#[tauri::command(rename = "effectiveConfig", rename_all = "camelCase")]
pub fn effective_config_command(app: AppHandle) -> Result<EffectiveConfig, String> {
    let state = app.state::<crate::ManagerState>();
    let config = crate::ops::load_config(&state.data_dir())?;
    Ok(effective_config(&config))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{LivekitConfig, Mode, NativeNetwork, PortConfig, TailscaleConfig};
    use std::io::Read;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "nexus-support-{label}-{}-{}",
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
                http: 8080,
                https: 8443,
            },
            registration_open: false,
            livekit: LivekitConfig { enabled: true },
            data_dir: data_dir.to_string_lossy().to_string(),
        }
    }

    #[test]
    fn redacts_secret_keys_recursively_but_keeps_normal_values() {
        let raw = r#"{
            "mode": "local",
            "apiToken": "tok-123",
            "database": { "password": "super-geheim", "name": "nexus" },
            "livekit": { "enabled": true, "apiKey": "key-abc" },
            "nested": [{ "clientSecret": "shh" }],
            "webhookUrl": "https://user:pass@example.com/hook",
            "safe": "sichtbar"
        }"#;
        let text = redact_json_text(raw);
        assert!(!text.contains("tok-123"));
        assert!(!text.contains("super-geheim"));
        assert!(!text.contains("key-abc"));
        assert!(!text.contains("shh"));
        assert!(!text.contains("user:pass"));
        assert!(text.contains("https://[redigiert]@example.com/hook"));
        assert!(text.contains("[redigiert]"));
        assert!(text.contains("\"safe\": \"sichtbar\""));
        assert!(text.contains("\"enabled\": true"));
    }

    #[test]
    fn invalid_config_json_is_not_passed_through() {
        let text = redact_json_text("{ kaputt: supersecret }");
        assert!(!text.contains("supersecret"));
        assert!(text.contains("kein gültiges JSON"));
    }

    #[test]
    fn emails_are_partially_redacted() {
        assert_eq!(redact_email("admin@example.com"), "a***@example.com");
        assert_eq!(redact_email("x@y.z"), "x***@y.z");
        assert_eq!(redact_email("ohne-at"), "***");
    }

    #[test]
    fn bundle_entries_contain_logs_health_and_redacted_config_without_secrets() {
        let dir = temp_dir("zip");
        fs::create_dir_all(dir.join("native/logs")).unwrap();
        fs::write(dir.join("native/logs/api.log"), "INFO api ready\n").unwrap();
        fs::write(dir.join("native/logs/caddy.log"), "caddy läuft\n").unwrap();
        fs::write(
            dir.join(crate::config::MANAGER_CONFIG_FILE),
            r#"{"mode":"local","apiToken":"tok-123","acmeEmail":"admin@example.com","ports":{"http":80,"https":443}}"#,
        )
        .unwrap();
        fs::write(
            dir.join(crate::settings::SETTINGS_FILE),
            r#"{"updateUrl":"https://example.com/latest.json","allowUnsignedUpdates":false,"smtpPassword":"pw-123"}"#,
        )
        .unwrap();
        fs::write(dir.join("watchdog.log"), "letzter Lauf ok\n").unwrap();

        let effective = config(&dir);
        let entries = collect_entries(
            &effective,
            &dir,
            r#"{"checkedAt":"2026-12-04T10:00:00Z"}"#,
            "Systeminfo Test\n",
        );
        let names: Vec<&str> = entries.iter().map(|(name, _)| name.as_str()).collect();
        assert!(names.contains(&"api.log"));
        assert!(names.contains(&"caddy.log"));
        assert!(names.contains(&"watchdog.log"));
        assert!(names.contains(&"health.json"));
        assert!(names.contains(&"manager.json"));
        assert!(names.contains(&"manager-settings.json"));
        assert!(names.contains(&"system-info.txt"));
        // Fehlende Logs werden sauber übersprungen.
        assert!(!names.contains(&"livekit.log"));

        let zip_path = dir.join("bundle.zip");
        let size = write_zip(&zip_path, &entries).unwrap();
        assert!(size > 0);

        let mut archive = zip::ZipArchive::new(fs::File::open(&zip_path).unwrap()).unwrap();
        let mut manager = String::new();
        archive
            .by_name("manager.json")
            .unwrap()
            .read_to_string(&mut manager)
            .unwrap();
        assert!(manager.contains("[redigiert]"));
        assert!(!manager.contains("tok-123"));
        assert!(!manager.contains("admin@example.com"));
        assert!(manager.contains("a***@example.com"));

        let mut settings = String::new();
        archive
            .by_name("manager-settings.json")
            .unwrap()
            .read_to_string(&mut settings)
            .unwrap();
        assert!(!settings.contains("pw-123"));
        assert!(settings.contains("[redigiert]"));

        let mut api = String::new();
        archive
            .by_name("api.log")
            .unwrap()
            .read_to_string(&mut api)
            .unwrap();
        assert_eq!(api, "INFO api ready\n");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bundle_tail_keeps_last_bytes_only() {
        let dir = temp_dir("tail");
        fs::create_dir_all(dir.join("native/logs")).unwrap();
        let path = dir.join("native/logs/api.log");
        let mut content = vec![b'x'; (LOG_TAIL_BYTES as usize) + 500];
        content.extend_from_slice(b"ENDE");
        fs::write(&path, content).unwrap();
        let bytes = read_tail(&path, LOG_TAIL_BYTES).unwrap();
        assert_eq!(bytes.len(), LOG_TAIL_BYTES as usize);
        assert!(bytes.ends_with(b"ENDE"));
        assert!(read_tail(&dir.join("fehlt.log"), LOG_TAIL_BYTES).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn system_info_text_lists_versions_paths_and_tasks() {
        let dir = temp_dir("sysinfo");
        fs::write(
            dir.join("version.json"),
            r#"{"version":"1.2.3"}"#,
        )
        .unwrap();
        let effective = config(&dir);
        let tasks = vec![
            ("Nexus Native Autostart".to_string(), "aktiv".to_string()),
            ("Nexus Native Watchdog".to_string(), "inaktiv oder nicht vorhanden".to_string()),
        ];
        let text = system_info_text(&effective, &dir, &tasks);
        assert!(text.contains("App-Version:"));
        assert!(text.contains("Server-Version:    1.2.3"));
        assert!(text.contains("API-Version:       1.2.3"));
        assert!(text.contains(&dir.to_string_lossy().to_string()));
        assert!(text.contains("Modus:             local"));
        assert!(text.contains("Nexus Native Autostart: aktiv"));
        assert!(text.contains("Nexus Native Watchdog: inaktiv oder nicht vorhanden"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn effective_config_reflects_docker_lan_values() {
        let mut cfg = config(Path::new(r"C:\ProgramData\Nexus"));
        cfg.mode = Mode::Lan;
        cfg.lan_host = Some("192.168.1.10".into());
        let effective = effective_config(&cfg);
        assert_eq!(effective.mode, "lan");
        assert_eq!(effective.network, "lan");
        assert_eq!(effective.listen_host.as_deref(), Some("192.168.1.10"));
        assert_eq!(effective.base_url, "https://192.168.1.10:8443");
        assert_eq!(effective.tailscale_host, None);
    }

    #[test]
    fn effective_config_uses_native_values_and_redacts_email() {
        let mut cfg = config(Path::new(r"C:\ProgramData\Nexus"));
        cfg.mode = Mode::Native;
        cfg.native.network = NativeNetwork::Tailscale;
        cfg.native.ports = Some(PortConfig {
            http: 8080,
            https: 8443,
        });
        cfg.native.tailscale = Some(TailscaleConfig {
            host: Some("nexus.tailnet.ts.net".into()),
            ip: Some("100.64.0.5".into()),
            use_cert: Some(true),
            allow_non_tailscale_ip: false,
        });
        cfg.acme_email = Some("admin@example.com".into());
        cfg.registration_open = true;
        cfg.livekit = LivekitConfig { enabled: true };

        let effective = effective_config(&cfg);
        assert_eq!(effective.mode, "native");
        assert_eq!(effective.network, "tailscale");
        assert_eq!(effective.http_port, 8080);
        assert_eq!(effective.https_port, 8443);
        assert_eq!(
            effective.tailscale_host.as_deref(),
            Some("nexus.tailnet.ts.net")
        );
        assert_eq!(effective.listen_host.as_deref(), Some("nexus.tailnet.ts.net"));
        assert!(effective.livekit_enabled);
        assert!(effective.registration_open);
        assert_eq!(effective.acme_email.as_deref(), Some("a***@example.com"));
        assert!(!effective.acme_email.as_deref().unwrap().contains("admin"));
        assert_eq!(effective.data_dir, r"C:\ProgramData\Nexus");
        assert!(effective.base_url.starts_with("https://nexus.tailnet.ts.net"));
    }
}
