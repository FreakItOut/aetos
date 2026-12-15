use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::process::Command;

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use ed25519_dalek::SigningKey;
use rand::rngs::OsRng;
use rand::RngCore;

use crate::config::base_url;
use crate::model::{Mode, ServerConfig};

pub const JWT_PRIVATE_KEY: &str = "JWT_PRIVATE_KEY_JWK";
pub const JWT_PUBLIC_KEY: &str = "JWT_PUBLIC_KEY_JWK";
pub const SECRETS_KEY: &str = "SECRETS_ENCRYPTION_KEY";
pub const POSTGRES_PASSWORD: &str = "POSTGRES_PASSWORD";
pub const REDIS_PASSWORD: &str = "REDIS_PASSWORD";
pub const LIVEKIT_KEY: &str = "LIVEKIT_API_KEY";
pub const LIVEKIT_SECRET: &str = "LIVEKIT_API_SECRET";
pub const S3_ACCESS_KEY: &str = "S3_ACCESS_KEY";
pub const S3_SECRET_KEY: &str = "S3_SECRET_KEY";
pub const MANAGER_TOKEN: &str = "NEXUS_MANAGER_TOKEN";

pub fn parse_env(text: &str) -> BTreeMap<String, String> {
    let mut values = BTreeMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((key, value)) = line.split_once('=') {
            values.insert(key.trim().to_string(), unquote_env_value(value.trim()));
        }
    }
    values
}

fn unquote_env_value(value: &str) -> String {
    if value.len() < 2 || !value.starts_with('"') || !value.ends_with('"') {
        return value.to_string();
    }
    let inner = &value[1..value.len() - 1];
    let mut out = String::new();
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('"') => out.push('"'),
            Some('\\') => out.push('\\'),
            Some('n') => out.push('\n'),
            Some(other) => {
                out.push('\\');
                out.push(other);
            }
            None => out.push('\\'),
        }
    }
    out
}

pub fn env_text(values: &BTreeMap<String, String>) -> String {
    let mut out = String::new();
    for (key, value) in values {
        out.push_str(key);
        out.push('=');
        out.push_str(&quote_env_value(value));
        out.push('\n');
    }
    out
}

fn quote_env_value(value: &str) -> String {
    let escaped = value.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

/// Füllt fehlende Secrets, vorhandene bleiben unangetastet (idempotent).
pub fn ensure_secrets(values: &mut BTreeMap<String, String>) {
    // JWT-Paar immer konsistent halten: privater Key bestimmt die öffentliche x.
    let private = values
        .get(JWT_PRIVATE_KEY)
        .filter(|value| public_jwk(value.as_str()).is_some())
        .cloned();
    match private {
        Some(private) => {
            values.insert(
                JWT_PUBLIC_KEY.to_string(),
                public_jwk(&private).expect("geprüft"),
            );
        }
        None => {
            let private = generate_private_jwk();
            values.insert(
                JWT_PUBLIC_KEY.to_string(),
                public_jwk(&private).expect("eigener JWK"),
            );
            values.insert(JWT_PRIVATE_KEY.to_string(), private);
        }
    }
    fill(values, SECRETS_KEY, || STANDARD.encode(random_bytes(32)));
    fill(values, POSTGRES_PASSWORD, || random_hex(24));
    fill(values, REDIS_PASSWORD, || random_hex(24));
    fill(values, LIVEKIT_KEY, || format!("nexus_{}", random_hex(6)));
    fill(values, LIVEKIT_SECRET, || random_hex(32));
    fill(values, S3_ACCESS_KEY, || format!("nexus_{}", random_hex(6)));
    fill(values, S3_SECRET_KEY, || random_hex(24));
    fill(values, MANAGER_TOKEN, || STANDARD.encode(random_bytes(32)));
}

fn fill<F: FnOnce() -> String>(values: &mut BTreeMap<String, String>, key: &str, generate: F) {
    let missing = values
        .get(key)
        .map_or(true, |value| value.trim().is_empty());
    if missing {
        values.insert(key.to_string(), generate());
    }
}

/// Baut alle Compose-/Caddy-relevanten Variablen (Secrets werden ergänzt).
pub fn build_env(
    config: &ServerConfig,
    existing: &BTreeMap<String, String>,
) -> BTreeMap<String, String> {
    let mut values = existing.clone();
    ensure_secrets(&mut values);

    let base = base_url(config);
    let host = match config.mode {
        Mode::Local => "localhost".to_string(),
        Mode::Lan => config
            .lan_host
            .clone()
            .unwrap_or_else(|| "localhost".into()),
        Mode::Public => config.domain.clone().unwrap_or_else(|| "localhost".into()),
        Mode::Tailscale => crate::tailscale::host(config).unwrap_or_else(|| "localhost".into()),
        Mode::Native => "127.0.0.1".to_string(),
    };
    let https_suffix = if config.ports.https != 443 {
        format!(":{}", config.ports.https)
    } else {
        String::new()
    };
    let livekit_url = match config.mode {
        Mode::Local => "ws://localhost:7880".to_string(),
        Mode::Lan => format!("wss://{host}{https_suffix}"),
        Mode::Public => format!("wss://rtc.{host}{https_suffix}"),
        Mode::Tailscale => format!("wss://{host}{https_suffix}"),
        Mode::Native => format!("ws://127.0.0.1:{}", crate::native::LIVEKIT_PORT),
    };
    let cookie_name = if config.mode == Mode::Local {
        "nexus_refresh"
    } else {
        "__Host-nexus_refresh"
    };

    values.insert(
        "NODE_ENV".into(),
        if config.mode == Mode::Local {
            "development"
        } else {
            "production"
        }
        .into(),
    );
    values.insert(
        "NEXUS_NODE_ENV".into(),
        if config.mode == Mode::Local {
            "development"
        } else {
            "production"
        }
        .into(),
    );
    values.insert(
        "NEXUS_DOMAIN".into(),
        if matches!(config.mode, Mode::Public | Mode::Tailscale) {
            host.clone()
        } else {
            "localhost".into()
        },
    );
    values.insert(
        "ACME_EMAIL".into(),
        config
            .acme_email
            .clone()
            .unwrap_or_else(|| "admin@localhost".into()),
    );
    values.insert("NEXUS_PUBLIC_URL".into(), base.clone());
    values.insert(
        "NEXUS_WEB_ORIGINS".into(),
        format!("{base},tauri://localhost,http://tauri.localhost"),
    );
    values.insert("NEXUS_RP_ID".into(), host);
    values.insert("NEXUS_LIVEKIT_URL".into(), livekit_url);
    values.insert(
        "NEXUS_LIVEKIT_REPLICAS".into(),
        if config.livekit.enabled { "1" } else { "0" }.into(),
    );
    values.insert(
        "NEXUS_TURN_ENABLED".into(),
        if config.mode == Mode::Public {
            "true"
        } else {
            "false"
        }
        .into(),
    );
    values.insert(
        "NEXUS_NODE_IP".into(),
        crate::livekit_config::node_ip(config).unwrap_or_default(),
    );
    values.insert("NEXUS_COOKIE_NAME".into(), cookie_name.into());
    values.insert(
        "NEXUS_COOKIE_INSECURE".into(),
        if config.mode == Mode::Local {
            "true"
        } else {
            "false"
        }
        .into(),
    );
    // Presigned Datei-URLs: same-origin über Caddy; local bleibt S3 direkt.
    if config.mode == Mode::Local {
        values.remove("NEXUS_S3_PUBLIC_ENDPOINT");
    } else {
        values.insert("NEXUS_S3_PUBLIC_ENDPOINT".into(), base.clone());
    }
    values.insert("NEXUS_HTTP_PORT".into(), config.ports.http.to_string());
    values.insert("NEXUS_HTTPS_PORT".into(), config.ports.https.to_string());
    values.insert("NEXUS_DATA_DIR".into(), normalize_path(&config.data_dir));
    values.insert(
        "NEXUS_REGISTRATION_OPEN".into(),
        if config.registration_open {
            "true"
        } else {
            "false"
        }
        .into(),
    );
    values
}

pub fn write_env(path: &Path, values: &BTreeMap<String, String>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("dataDir anlegen: {error}"))?;
    }
    write_private_text(path, &env_text(values))
}

/// Schreibt eine Datei und härtet sie best-effort (ACL blockiert nie).
pub fn write_private_text(path: &Path, text: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Ordner anlegen: {error}"))?;
    }
    fs::write(path, text).map_err(|error| format!("Datei schreiben: {error}"))?;
    let _ = restrict_acl_best_effort(path);
    Ok(())
}

/// ACL-Härtung als Best-Effort (nie blockierend); gibt eine Warnung zurück.
pub fn restrict_acl_best_effort(path: &Path) -> Option<String> {
    match restrict_acl(path) {
        Ok(()) => None,
        Err(error) => {
            eprintln!("[acl] WARNUNG: {error} (Härtung übersprungen)");
            Some(error)
        }
    }
}

/// Wie `restrict_acl_best_effort`, aber ohne Rekursion (nur das Objekt selbst).
pub fn restrict_acl_own_best_effort(path: &Path) -> Option<String> {
    match restrict_acl_own(path) {
        Ok(()) => None,
        Err(error) => {
            eprintln!("[acl] WARNUNG: {error} (Härtung übersprungen)");
            Some(error)
        }
    }
}

/// Marker einer einmaligen, vererbbaren ACL-Härtung (`<root>/.acl-hardened`).
pub const ACL_MARKER_FILE: &str = ".acl-hardened";
#[cfg(windows)]
const ACL_MARKER_VERSION: &str = "v1";

/// Härtet `root` einmalig rekursiv mit einer **vererbbaren** ACL (nur der
/// aktuelle Benutzer; Ordner `(OI)(CI)F`, Dateien `F`). Ein Marker verhindert
/// die teure Rekursion bei jedem Start/Configure; Junctions/Reparse-Points
/// werden nicht verfolgt. Rückgabe `Ok(true)` = gehärtet, `Ok(false)` = Marker
/// war aktuell (übersprungen).
pub fn harden_tree_once(root: &Path) -> Result<bool, String> {
    if !root.is_dir() {
        return Err(format!(
            "ACL: {} ist kein Verzeichnis (Härtung übersprungen).",
            root.display()
        ));
    }
    let principal = current_principal()?;
    let marker = root.join(ACL_MARKER_FILE);
    if acl_marker_matches(&marker, &principal) {
        return Ok(false);
    }
    harden_tree(root, &principal)?;
    write_acl_marker(&marker, &principal)?;
    Ok(true)
}

/// Best-Effort-Variante von `harden_tree_once` (blockiert nie).
pub fn harden_tree_once_best_effort(root: &Path) -> Option<String> {
    match harden_tree_once(root) {
        Ok(_) => None,
        Err(error) => {
            eprintln!("[acl] WARNUNG: {error} (Härtung übersprungen)");
            Some(error)
        }
    }
}

/// Erzwingt die Härtung unabhängig vom Marker (z. B. nach `initdb`, das viele
/// Dateien anlegt) und erneuert den Marker.
pub fn harden_tree_force(root: &Path) -> Result<(), String> {
    if !root.is_dir() {
        return Err(format!(
            "ACL: {} ist kein Verzeichnis (Härtung übersprungen).",
            root.display()
        ));
    }
    let principal = current_principal()?;
    harden_tree(root, &principal)?;
    write_acl_marker(&root.join(ACL_MARKER_FILE), &principal)
}

#[cfg(windows)]
fn acl_marker_text(principal: &str) -> String {
    format!("{ACL_MARKER_VERSION}\n{principal}\n")
}

#[cfg(windows)]
fn acl_marker_matches(marker: &Path, principal: &str) -> bool {
    std::fs::read_to_string(marker)
        .map(|text| text == acl_marker_text(principal))
        .unwrap_or(false)
}

#[cfg(windows)]
fn write_acl_marker(marker: &Path, principal: &str) -> Result<(), String> {
    std::fs::write(marker, acl_marker_text(principal))
        .map_err(|error| format!("ACL-Marker schreiben: {error}"))?;
    // Der Marker selbst soll ebenfalls nur dem Benutzer gehören.
    apply_acl_one(marker, principal)
}

/// Rekursion ohne Reparse-Points: jeder Knoten bekommt die ACL gesetzt,
/// Junction-/Symlink-Ziele werden nicht betreten.
#[cfg(windows)]
fn harden_tree(root: &Path, principal: &str) -> Result<(), String> {
    let mut pending = vec![root.to_path_buf()];
    while let Some(path) = pending.pop() {
        apply_acl_one(&path, principal)?;
        let metadata = std::fs::symlink_metadata(&path)
            .map_err(|error| format!("ACL: {} lesen: {error}", path.display()))?;
        if !metadata.is_dir() || is_reparse_point(&metadata) {
            continue;
        }
        let entries = std::fs::read_dir(&path)
            .map_err(|error| format!("ACL: {} lesen: {error}", path.display()))?;
        for entry in entries {
            let entry = entry.map_err(|error| format!("ACL-Eintrag: {error}"))?;
            pending.push(entry.path());
        }
    }
    Ok(())
}

#[cfg(windows)]
fn is_reparse_point(metadata: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    metadata.file_attributes() & 0x400 != 0
}

#[cfg(windows)]
pub fn current_principal() -> Result<String, String> {
    crate::winproc::output_within(
        "whoami",
        &[],
        std::time::Instant::now() + std::time::Duration::from_secs(2),
    )
    .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
    .filter(|value| !value.is_empty())
    .or_else(|| std::env::var("USERNAME").ok())
    .ok_or_else(|| "Benutzerkonto konnte nicht ermittelt werden.".to_string())
}

#[cfg(windows)]
pub fn restrict_acl(path: &Path) -> Result<(), String> {
    let principal = current_principal()?;
    apply_acl(path, &principal)
}

/// Nur das Verzeichnis/Objekt selbst härten (Kinder behalten ihre Rechte).
#[cfg(windows)]
pub fn restrict_acl_own(path: &Path) -> Result<(), String> {
    let principal = current_principal()?;
    apply_acl_inner(path, &principal, false)
}

/// Setzt die ACL rekursiv auf einen expliziten Principal (DOMAIN\user); testbar.
#[cfg(windows)]
pub fn apply_acl(path: &Path, principal: &str) -> Result<(), String> {
    apply_acl_inner(path, principal, true)
}

#[cfg(windows)]
fn apply_acl_inner(path: &Path, principal: &str, recursive: bool) -> Result<(), String> {
    apply_acl_one(path, principal)?;
    if recursive && path.is_dir() {
        let entries =
            std::fs::read_dir(path).map_err(|error| format!("ACL: {path:?} lesen: {error}"))?;
        for entry in entries {
            let entry = entry.map_err(|error| format!("ACL-Eintrag: {error}"))?;
            apply_acl_inner(&entry.path(), principal, true)?;
        }
    }
    Ok(())
}

/// Ein Objekt härten: Vererbung entfernen, Benutzer freigeben, Systemkonten entfernen.
/// Verzeichnisse bekommen `(OI)(CI)F`, Dateien `F` (kein `/T`: das würde Dateien
/// mit leerer DACL zurücklassen).
#[cfg(windows)]
fn apply_acl_one(path: &Path, principal: &str) -> Result<(), String> {
    let permissions = if path.is_dir() { "(OI)(CI)F" } else { "F" };
    let grant = format!("{principal}:{permissions}");
    let mut command = Command::new("icacls");
    command
        .arg(path)
        .arg("/inheritance:r")
        .arg("/grant:r")
        .arg(grant)
        .arg("/Q")
        .arg("/remove:g")
        .args(["*S-1-5-18", "*S-1-5-19", "*S-1-5-20", "*S-1-5-32-544"]);
    let status = crate::winproc::status_timeout(command, std::time::Duration::from_secs(5))
        .ok_or_else(|| "icacls Zeitüberschreitung (ACL-Härtung übersprungen).".to_string())?;
    if !status.success() {
        return Err(format!(
            "ACL konnte nicht auf den aktuellen Benutzer beschränkt werden (icacls Exit {:?}).",
            status.code()
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn restrict_acl(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
pub fn restrict_acl_own(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
pub fn harden_tree_once(_root: &Path) -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(windows))]
pub fn harden_tree_force(_root: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
fn write_acl_marker(_marker: &Path, _principal: &str) -> Result<(), String> {
    Ok(())
}

fn normalize_path(value: &str) -> String {
    value.replace('\\', "/").trim_end_matches('/').to_string()
}

fn random_bytes(length: usize) -> Vec<u8> {
    let mut bytes = vec![0u8; length];
    OsRng.fill_bytes(&mut bytes);
    bytes
}

fn random_hex(length: usize) -> String {
    random_bytes(length)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn generate_private_jwk() -> String {
    // 32 zufällige Bytes vom OS (Ed25519-Seed), dann identisch zu SigningKey::generate.
    let mut seed = [0u8; 32];
    OsRng.fill_bytes(&mut seed);
    let signing = SigningKey::from_bytes(&seed);
    let public = signing.verifying_key().to_bytes();
    let private = signing.to_bytes();
    format!(
        r#"{{"kty":"OKP","crv":"Ed25519","x":"{}","d":"{}"}}"#,
        URL_SAFE_NO_PAD.encode(public),
        URL_SAFE_NO_PAD.encode(private)
    )
}

fn public_jwk(private_jwk: &str) -> Option<String> {
    let parsed: serde_json::Value = serde_json::from_str(private_jwk).ok()?;
    if parsed.get("kty")?.as_str()? != "OKP" || parsed.get("crv")?.as_str()? != "Ed25519" {
        return None;
    }
    let x = parsed.get("x")?.as_str()?;
    if URL_SAFE_NO_PAD.decode(x).ok()?.len() != 32 {
        return None;
    }
    let d = parsed.get("d")?.as_str()?;
    if URL_SAFE_NO_PAD.decode(d).ok()?.len() != 32 {
        return None;
    }
    Some(format!(r#"{{"kty":"OKP","crv":"Ed25519","x":"{x}"}}"#))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{LivekitConfig, PortConfig};
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;

    fn config() -> ServerConfig {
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
            registration_open: true,
            livekit: LivekitConfig { enabled: true },
            data_dir: if cfg!(windows) {
                r"C:\ProgramData\Nexus".into()
            } else {
                "/tmp/nexus".into()
            },
        }
    }

    #[test]
    fn generated_secrets_have_expected_formats() {
        let mut values = BTreeMap::new();
        ensure_secrets(&mut values);

        let private: serde_json::Value =
            serde_json::from_str(values.get(JWT_PRIVATE_KEY).unwrap()).unwrap();
        let public: serde_json::Value =
            serde_json::from_str(values.get(JWT_PUBLIC_KEY).unwrap()).unwrap();
        assert_eq!(private["kty"], "OKP");
        assert_eq!(private["crv"], "Ed25519");
        assert_eq!(public["crv"], "Ed25519");
        assert_eq!(private["x"], public["x"]);
        let x = private["x"].as_str().unwrap();
        let d = private["d"].as_str().unwrap();
        assert_eq!(URL_SAFE_NO_PAD.decode(x).unwrap().len(), 32);
        assert_eq!(URL_SAFE_NO_PAD.decode(d).unwrap().len(), 32);

        let secrets = values.get(SECRETS_KEY).unwrap();
        assert_eq!(STANDARD.decode(secrets).unwrap().len(), 32);
        for key in [POSTGRES_PASSWORD, REDIS_PASSWORD] {
            let password = values.get(key).unwrap();
            assert!(password.len() >= 24);
            assert!(password.chars().all(|c| c.is_ascii_alphanumeric()));
        }
        assert!(values.get(LIVEKIT_SECRET).unwrap().len() >= 32);
    }

    #[test]
    fn existing_secrets_are_preserved() {
        let mut values = BTreeMap::new();
        values.insert(
            POSTGRES_PASSWORD.into(),
            "vorhandenes-passwort-123456".into(),
        );
        ensure_secrets(&mut values);
        assert_eq!(
            values.get(POSTGRES_PASSWORD).unwrap(),
            "vorhandenes-passwort-123456"
        );
        assert!(values.contains_key(JWT_PRIVATE_KEY));
    }

    #[test]
    fn env_builder_sets_mode_specific_values() {
        let values = build_env(&config(), &BTreeMap::new());
        assert_eq!(
            values.get("NEXUS_PUBLIC_URL").unwrap(),
            "http://localhost:8080"
        );
        assert_eq!(
            values.get("NEXUS_LIVEKIT_URL").unwrap(),
            "ws://localhost:7880"
        );
        assert_eq!(values.get("NEXUS_COOKIE_NAME").unwrap(), "nexus_refresh");
        assert_eq!(values.get("NEXUS_COOKIE_INSECURE").unwrap(), "true");
        assert!(!values.contains_key("NEXUS_S3_PUBLIC_ENDPOINT"));
    }

    #[test]
    fn docker_env_sets_public_s3_endpoint_for_lan_and_tailscale() {
        let mut lan = config();
        lan.mode = Mode::Lan;
        lan.lan_host = Some("192.168.1.10".into());
        let values = build_env(&lan, &BTreeMap::new());
        assert_eq!(
            values.get("NEXUS_S3_PUBLIC_ENDPOINT").map(String::as_str),
            Some("https://192.168.1.10:8443")
        );

        let mut tailscale = config();
        tailscale.mode = Mode::Tailscale;
        tailscale.tailscale = Some(crate::model::TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.64.0.5".into()),
            use_cert: Some(false),
            allow_non_tailscale_ip: false,
        });
        let values = build_env(&tailscale, &BTreeMap::new());
        assert_eq!(
            values.get("NEXUS_S3_PUBLIC_ENDPOINT").map(String::as_str),
            Some("https://server.tailnet.ts.net:8443")
        );
    }

    #[test]
    fn env_file_roundtrip() {
        let mut values = BTreeMap::new();
        values.insert("A".into(), "1".into());
        values.insert("B".into(), "x=y".into());
        let text = env_text(&values);
        assert_eq!(parse_env(&text), values);
    }

    #[test]
    fn tailscale_env_uses_https_host_and_tailnet_ip() {
        let mut cfg = config();
        cfg.mode = Mode::Tailscale;
        cfg.ports.https = 8443;
        cfg.tailscale = Some(crate::model::TailscaleConfig {
            host: Some("nexus.tailnet.ts.net".into()),
            ip: Some("100.64.0.5".into()),
            use_cert: Some(true),
            allow_non_tailscale_ip: false,
        });
        let values = build_env(&cfg, &BTreeMap::new());
        assert_eq!(
            values.get("NEXUS_PUBLIC_URL").unwrap(),
            "https://nexus.tailnet.ts.net:8443"
        );
        assert_eq!(
            values.get("NEXUS_LIVEKIT_URL").unwrap(),
            "wss://nexus.tailnet.ts.net:8443"
        );
        assert_eq!(values.get("NEXUS_NODE_IP").unwrap(), "100.64.0.5");
        assert_eq!(values.get("NEXUS_TURN_ENABLED").unwrap(), "false");
        assert_eq!(values.get("NODE_ENV").unwrap(), "production");
        assert_eq!(values.get("NEXUS_RP_ID").unwrap(), "nexus.tailnet.ts.net");
    }

    #[cfg(windows)]
    #[test]
    fn restrict_acl_grants_current_user_only() {
        let path = std::env::temp_dir().join(format!(
            "nexus-acl-test-{}-{}.txt",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::write(&path, b"secret").unwrap();
        restrict_acl(&path).unwrap();
        let output = std::process::Command::new("icacls")
            .arg(&path)
            .output()
            .unwrap();
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        let user = std::env::var("USERNAME").unwrap();
        assert!(text.contains(&user), "icacls: {text}");
        assert!(!text.to_lowercase().contains("system"), "icacls: {text}");
        assert!(!text.to_lowercase().contains("jeder"), "icacls: {text}");
        let _ = std::fs::remove_file(&path);
    }

    #[cfg(windows)]
    #[test]
    fn acl_failure_is_best_effort_warning() {
        let missing = std::env::temp_dir().join("nexus-acl-missing-dir-does-not-exist");
        let _ = std::fs::remove_dir_all(&missing);
        let warning = restrict_acl_best_effort(&missing);
        assert!(warning.is_some());
    }

    #[cfg(windows)]
    #[test]
    fn recursive_acl_keeps_files_readable() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-acl-tree-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("sub/file.txt"), b"secret").unwrap();
        restrict_acl(&dir).unwrap();
        // Dateien dürfen keine leere DACL bekommen (icacls /T + (OI)(CI) ist tabu).
        assert_eq!(
            std::fs::read_to_string(dir.join("sub/file.txt")).unwrap(),
            "secret"
        );
        let output = std::process::Command::new("icacls")
            .arg(dir.join("sub/file.txt"))
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&output.stdout).to_string();
        let user = std::env::var("USERNAME").unwrap();
        assert!(text.contains(&user), "icacls: {text}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn harden_tree_once_skips_second_run_and_keeps_files_readable() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-acl-once-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("sub/file.txt"), b"secret").unwrap();

        assert!(harden_tree_once(&dir).unwrap(), "erste Härtung erwartet");
        let marker = dir.join(ACL_MARKER_FILE);
        assert!(marker.is_file());
        let first = std::fs::metadata(&marker).unwrap().modified().unwrap();

        assert!(
            !harden_tree_once(&dir).unwrap(),
            "zweiter Lauf darf nicht erneut rekursiv härten"
        );
        let second = std::fs::metadata(&marker).unwrap().modified().unwrap();
        assert_eq!(
            first, second,
            "Marker wurde beim zweiten Lauf neu geschrieben"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("sub/file.txt")).unwrap(),
            "secret",
            "Dateien müssen lesbar bleiben"
        );

        // Nach initdb: erzwungene Härtung schreibt den Marker neu.
        harden_tree_force(&dir).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join("sub/file.txt")).unwrap(),
            "secret"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn acl_marker_is_principal_bound() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-acl-marker-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let marker = dir.join(ACL_MARKER_FILE);
        std::fs::write(&marker, acl_marker_text("OTHER\\user")).unwrap();
        // Fremder Marker → Härtung läuft erneut.
        assert!(harden_tree_once(&dir).unwrap());
        assert!(!harden_tree_once(&dir).unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn invalid_principal_fails_but_never_panics() {
        let path = std::env::temp_dir().join(format!(
            "nexus-acl-invalid-{}-{}.txt",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::write(&path, b"secret").unwrap();
        let error = apply_acl(&path, r"NEXUS_NO_SUCH_DOMAIN\no_such_user").unwrap_err();
        assert!(error.contains("ACL"), "unerwartet: {error}");
        // Datei bleibt lesbar, Fehler blockiert nichts.
        assert!(std::fs::read_to_string(&path).is_ok());
        let _ = std::fs::remove_file(&path);
    }
}
