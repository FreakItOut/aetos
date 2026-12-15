//! Native-Lite-Modus: Windows-Binaries herunterladen, Dienste starten/stoppen.
//!
//! Nur lokal (127.0.0.1, HTTP). Kein Docker, keine Windows-Dienste/Autostart.
//! Prozesse werden über eine PID-Datei verfolgt und beim Stoppen als Baum beendet.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256, Sha512};

use crate::model::{NativeNetwork, ServerConfig};
use crate::secrets;

pub const HTTP_PORT: u16 = 18080;
pub const API_PORT: u16 = 18082;
pub const POSTGRES_PORT: u16 = 55432;
pub const GARNET_PORT: u16 = 56479;
pub const S3_PORT: u16 = 19000;
pub const SEAWEED_MASTER_PORT: u16 = 19333;
pub const SEAWEED_VOLUME_PORT: u16 = 18081;
pub const SEAWEED_FILER_PORT: u16 = 18888;
pub const LIVEKIT_PORT: u16 = 17880;
pub const LIVEKIT_TCP_PORT: u16 = 17881;
pub const LIVEKIT_UDP_START: u16 = 51000;
pub const LIVEKIT_UDP_END: u16 = 51100;
/// Eingebettetes LiveKit-TURN (nur Native-Tailscale): Android-Chrome bietet
/// keinen Tailnet-Kandidaten an und braucht deshalb ein Relay.
pub const LIVEKIT_TURN_UDP_PORT: u16 = 3478;
/// TURN/TLS lauscht auf 443: LiveKit v1.13.11 hardcodet im Join-Response
/// `turns:<domain>:443?transport=tcp` (pkg/service/roommanager.go,
/// `iceServersForParticipant`). `tls_port` ist nur der Listen-Port; ein anderer
/// Wert lässt Clients gegen den hartkodierten 443er-Port laufen.
pub const LIVEKIT_TURN_TLS_PORT: u16 = 443;
pub const LIVEKIT_TURN_RELAY_START: u16 = 50101;
pub const LIVEKIT_TURN_RELAY_END: u16 = 50200;

/// Start: PostgreSQL → Garnet → SeaweedFS → LiveKit → API → Caddy.
pub const START_ORDER: &[&str] = &["postgres", "garnet", "seaweedfs", "livekit", "api", "caddy"];
/// Stop: umgekehrte Reihenfolge (PostgreSQL zuletzt per pg_ctl).
pub const STOP_ORDER: &[&str] = &["caddy", "api", "livekit", "seaweedfs", "garnet", "postgres"];

const MAX_ARCHIVE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_UNPACKED_BYTES: u64 = 3 * 1024 * 1024 * 1024;
const READY_TIMEOUT: Duration = Duration::from_secs(120);
const SERVICE_TIMEOUT: Duration = Duration::from_secs(60);
const PG_CTL_TIMEOUT: Duration = Duration::from_secs(10);
/// `pg_ctl stop -m immediate` darf den Stop-Pfad höchstens 3 s aufhalten.
const PG_STOP_TIMEOUT: Duration = Duration::from_secs(3);
const KILL_TIMEOUT: Duration = Duration::from_secs(3);
const HEALTH_TIMEOUT: Duration = Duration::from_secs(2);
/// Gesamtbudget für `nativeStop` (Command-Pfad ohne Status-Ermittlung).
const STOP_BUDGET: Duration = Duration::from_secs(5);

pub const FIREWALL_GATE_MESSAGE: &str =
    "Firewall-Regeln zuerst anwenden (UAC) oder bewusst ohne Firewall starten.";

/// Start-Gate: ohne aktive Native-Firewall nur mit expliziter Freigabe starten.
pub fn firewall_gate(firewall_active: bool, allow_without_firewall: bool) -> Result<(), String> {
    if firewall_active || allow_without_firewall {
        Ok(())
    } else {
        Err(FIREWALL_GATE_MESSAGE.into())
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NativeManifest {
    pub version: u32,
    pub components: Vec<NativeComponent>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NativeComponent {
    pub name: String,
    pub version: String,
    pub url: String,
    #[serde(default = "default_archive")]
    pub archive: String,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub sha512: Option<String>,
    #[serde(default)]
    pub executables: BTreeMap<String, String>,
    #[serde(default)]
    pub remove: Vec<String>,
}

fn default_archive() -> String {
    "zip".into()
}

impl NativeComponent {
    pub fn expected_hash(&self) -> Option<&str> {
        self.sha512.as_deref().or(self.sha256.as_deref())
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativeComponentStatus {
    pub name: String,
    pub version: String,
    pub installed: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativePrepareResult {
    pub ok: bool,
    pub components: Vec<NativeComponentStatus>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativeServiceStatus {
    pub name: String,
    pub state: String,
    pub health: String,
    pub pid: Option<u32>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativeStatus {
    pub running: bool,
    pub services: Vec<NativeServiceStatus>,
    pub firewall_active: bool,
    /// Basis-URL des aktiven Netzes (local: http://127.0.0.1:18080).
    #[serde(default)]
    pub web_url: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativeProbe {
    pub supported: bool,
    pub binaries_installed: bool,
    pub running: bool,
    pub ports: BTreeMap<String, u16>,
    pub firewall_active: bool,
    pub components: Vec<NativeComponentStatus>,
    /// Basis-URL des aktiven Netzes (für Health/Ready).
    #[serde(default)]
    pub web_url: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NativeStartResult {
    pub warnings: Vec<String>,
}

pub const RTC_FIREWALL_WARNING: &str =
    "RTC-Port 17881/TCP ist ohne Firewall im LAN erreichbar — Regeln anwenden (UAC).";

pub fn start_warnings(firewall_active: bool) -> Vec<String> {
    if firewall_active {
        Vec::new()
    } else {
        vec![RTC_FIREWALL_WARNING.to_string()]
    }
}

#[derive(Debug, Clone)]
struct Dirs {
    root: PathBuf,
    bin: PathBuf,
    data: PathBuf,
    logs: PathBuf,
    config: PathBuf,
    downloads: PathBuf,
}

fn dirs(data_dir: &Path) -> Dirs {
    let root = data_dir.join("native");
    Dirs {
        bin: root.join("bin"),
        data: root.join("data"),
        logs: root.join("logs"),
        config: root.join("config"),
        downloads: root.join("downloads"),
        root,
    }
}

/// Für Backup/Restore/CLI: belegte Native-Unterordner.
pub fn native_data_dir(data_dir: &Path) -> PathBuf {
    dirs(data_dir).data
}

pub fn native_logs_dir(data_dir: &Path) -> PathBuf {
    dirs(data_dir).logs
}

pub fn native_config_dir(data_dir: &Path) -> PathBuf {
    dirs(data_dir).config
}

/// Werte aus `native/config/native.env` (nur lesen, legt nichts an).
pub fn env_values(data_dir: &Path) -> Result<BTreeMap<String, String>, String> {
    let path = dirs(data_dir).config.join("native.env");
    let text = fs::read_to_string(&path).map_err(|error| {
        format!(
            "native.env fehlt ({}): {error} — native-prepare ausführen.",
            path.display()
        )
    })?;
    Ok(secrets::parse_env(&text))
}

/// Pfad eines installierten Native-Binaries (z. B. pg_dump/pg_ctl).
pub fn component_binary(
    config: &ServerConfig,
    bundle_dir: &Path,
    component: &str,
    exe: &str,
) -> Result<PathBuf, String> {
    let data_dir = crate::ops::data_dir(config);
    let manifest = load_manifest(bundle_dir, &data_dir)?;
    component_exe(&dirs(&data_dir).bin, &manifest, component, exe)
}

/// Ist der native PostgreSQL-Port erreichbar?
pub fn postgres_open() -> bool {
    tcp_open(POSTGRES_PORT)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ProcessInfo {
    pid: u32,
    exe: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct StateFile {
    #[serde(default)]
    started_at: String,
    #[serde(default)]
    processes: BTreeMap<String, ProcessInfo>,
}

fn state_path(data_dir: &Path) -> PathBuf {
    dirs(data_dir).root.join("state.json")
}

fn read_state(data_dir: &Path) -> StateFile {
    fs::read_to_string(state_path(data_dir))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_state(data_dir: &Path, state: &StateFile) -> Result<(), String> {
    let text = serde_json::to_string_pretty(state).map_err(|error| format!("Status: {error}"))?;
    secrets::write_private_text(&state_path(data_dir), &text)
}

fn manifest_path(bundle_dir: &Path, data_dir: &Path) -> PathBuf {
    for candidate in [
        bundle_dir.join("infra/manager/native-manifest.json"),
        data_dir.join("infra/manager/native-manifest.json"),
    ] {
        if candidate.is_file() {
            return candidate;
        }
    }
    bundle_dir.join("infra/manager/native-manifest.json")
}

pub fn load_manifest(bundle_dir: &Path, data_dir: &Path) -> Result<NativeManifest, String> {
    let path = manifest_path(bundle_dir, data_dir);
    let text = fs::read_to_string(&path).map_err(|error| {
        format!(
            "native-manifest.json fehlt ({}): {error} (manager:bundle ausführen)",
            path.display()
        )
    })?;
    let manifest: NativeManifest =
        serde_json::from_str(&text).map_err(|error| format!("native-manifest.json: {error}"))?;
    validate_manifest(&manifest)?;
    Ok(manifest)
}

pub fn validate_manifest(manifest: &NativeManifest) -> Result<(), String> {
    if manifest.version != 1 || manifest.components.is_empty() {
        return Err("native-manifest.json: version=1 und Komponenten erwartet.".into());
    }
    for component in &manifest.components {
        if !is_safe_name(&component.name) || !is_safe_version(&component.version) {
            return Err(format!(
                "native-manifest: ungültiger Name/Version: {} {}",
                component.name, component.version
            ));
        }
        for relative in &component.remove {
            crate::update::validate_zip_name(relative)
                .map_err(|error| format!("native-manifest: remove-Pfad: {error}"))?;
        }
        if !component.url.starts_with("https://") {
            return Err(format!(
                "native-manifest: {} braucht eine HTTPS-URL.",
                component.name
            ));
        }
        let hash = component.expected_hash().ok_or_else(|| {
            format!(
                "native-manifest: {} hat keinen SHA256/SHA512.",
                component.name
            )
        })?;
        let valid = match (component.sha512.is_some(), hash.len()) {
            (true, 128) => hash.chars().all(|c| c.is_ascii_hexdigit()),
            (false, 64) => hash.chars().all(|c| c.is_ascii_hexdigit()),
            _ => false,
        };
        if !valid {
            return Err(format!(
                "native-manifest: {} hat einen ungültigen Hash (Länge {}).",
                component.name,
                hash.len()
            ));
        }
        for path in component.executables.values() {
            crate::update::validate_zip_name(path)
                .map_err(|error| format!("native-manifest: {error}"))?;
        }
    }
    Ok(())
}

fn is_safe_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
}

fn is_safe_version(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value != ".."
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
}

fn component_dir(base: &Path, component: &NativeComponent) -> PathBuf {
    base.join(&component.name).join(&component.version)
}

fn marker_path(target: &Path) -> PathBuf {
    target.join(".installed")
}

fn marker_hash(component: &NativeComponent) -> &str {
    component.expected_hash().unwrap_or_default()
}

pub fn component_installed(base: &Path, component: &NativeComponent) -> bool {
    let target = component_dir(base, component);
    let marker = marker_path(&target);
    let marker_ok = fs::read_to_string(marker)
        .map(|value| value.trim().eq_ignore_ascii_case(marker_hash(component)))
        .unwrap_or(false);
    marker_ok
        && component
            .executables
            .values()
            .all(|relative| target.join(relative).is_file())
}

fn component_exe(
    base: &Path,
    manifest: &NativeManifest,
    name: &str,
    exe: &str,
) -> Result<PathBuf, String> {
    let component = manifest
        .components
        .iter()
        .find(|component| component.name == name)
        .ok_or_else(|| format!("native-manifest: Komponente {name} fehlt."))?;
    let relative = component
        .executables
        .get(exe)
        .ok_or_else(|| format!("native-manifest: {name}.{exe} fehlt."))?;
    let path = component_dir(base, component).join(relative);
    if !path.is_file() {
        return Err(format!(
            "Native-Binary fehlt: {} (native-prepare).",
            path.display()
        ));
    }
    Ok(path)
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| format!("{}: {error}", path.display()))?;
    let mut hasher = Sha256::new();
    copy_hash(&mut file, &mut hasher)?;
    Ok(format!("{:x}", hasher.finalize()))
}

fn sha512_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| format!("{}: {error}", path.display()))?;
    let mut hasher = Sha512::new();
    copy_hash(&mut file, &mut hasher)?;
    Ok(format!("{:x}", hasher.finalize()))
}

fn copy_hash(file: &mut File, hasher: &mut impl Digest) -> Result<(), String> {
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(())
}

/// Prüft SHA256 oder SHA512 je nach Manifestfeld.
pub fn verify_file(path: &Path, component: &NativeComponent) -> Result<(), String> {
    if let Some(expected) = component.sha512.as_deref() {
        let actual = sha512_file(path)?;
        if !actual.eq_ignore_ascii_case(expected.trim()) {
            return Err(format!(
                "SHA512 stimmt nicht: {} (erwartet {}, erhalten {}).",
                component.name,
                expected.trim(),
                actual
            ));
        }
        return Ok(());
    }
    let expected = component.sha256.as_deref().unwrap_or_default();
    let actual = sha256_file(path)?;
    if !actual.eq_ignore_ascii_case(expected.trim()) {
        return Err(format!(
            "SHA256 stimmt nicht: {} (erwartet {}, erhalten {}).",
            component.name,
            expected.trim(),
            actual
        ));
    }
    Ok(())
}

fn archive_filename(component: &NativeComponent) -> String {
    let name = component
        .url
        .rsplit('/')
        .next()
        .unwrap_or("download.zip")
        .split('?')
        .next()
        .unwrap_or("download.zip");
    format!("{}-{}", component.name, name)
}

fn download_component(
    component: &NativeComponent,
    dirs: &Dirs,
    progress: &dyn Fn(&str, &str, u8),
) -> Result<PathBuf, String> {
    fs::create_dir_all(&dirs.downloads).map_err(|error| format!("Downloads: {error}"))?;
    let target = dirs.downloads.join(archive_filename(component));
    if target.is_file() && verify_file(&target, component).is_ok() {
        progress(
            "download",
            &format!(
                "{} {} bereits vorhanden.",
                component.name, component.version
            ),
            10,
        );
        return Ok(target);
    }
    let _ = fs::remove_file(&target);
    progress(
        "download",
        &format!("Lade {} {} …", component.name, component.version),
        5,
    );
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(3600))
        .build()
        .map_err(|error| format!("Download-Client: {error}"))?;
    let mut response = client
        .get(&component.url)
        .send()
        .map_err(|error| format!("GET {}: {error:?}", component.url))?;
    if !response.status().is_success() {
        return Err(format!(
            "Download {}: HTTP {}",
            component.name,
            response.status()
        ));
    }
    let total = response.content_length().unwrap_or(0);
    if total > MAX_ARCHIVE_BYTES {
        return Err(format!(
            "Download {} ist zu groß ({total} Byte).",
            component.name
        ));
    }
    let mut file =
        File::create(&target).map_err(|error| format!("{}: {error}", target.display()))?;
    let mut written = 0u64;
    let mut buffer = [0u8; 128 * 1024];
    loop {
        let read = response
            .read(&mut buffer)
            .map_err(|error| format!("Download {}: {error}", component.name))?;
        if read == 0 {
            break;
        }
        written += read as u64;
        if written > MAX_ARCHIVE_BYTES {
            let _ = fs::remove_file(&target);
            return Err(format!(
                "Download {} überschreitet das Limit.",
                component.name
            ));
        }
        file.write_all(&buffer[..read])
            .map_err(|error| format!("Download schreiben: {error}"))?;
        if total > 0 && written % (8 * 1024 * 1024) < 128 * 1024 {
            let percent = ((written as f64 / total as f64) * 45.0) as u8 + 5;
            progress(
                "download",
                &format!(
                    "{} {}: {:.0} MB / {:.0} MB",
                    component.name,
                    component.version,
                    written as f64 / 1_048_576.0,
                    total as f64 / 1_048_576.0
                ),
                percent.min(50),
            );
        }
    }
    file.flush().map_err(|error| error.to_string())?;
    drop(file);
    if let Err(error) = verify_file(&target, component) {
        let _ = fs::remove_file(&target);
        return Err(error);
    }
    Ok(target)
}

fn install_component(
    component: &NativeComponent,
    dirs: &Dirs,
    progress: &dyn Fn(&str, &str, u8),
) -> Result<(), String> {
    let target = component_dir(&dirs.bin, component);
    if component_installed(&dirs.bin, component) {
        return Ok(());
    }
    let archive = download_component(component, dirs, progress)?;
    progress(
        "extract",
        &format!("Entpacke {} {} …", component.name, component.version),
        55,
    );
    if target.exists() {
        fs::remove_dir_all(&target)
            .map_err(|error| format!("{} entfernen: {error}", target.display()))?;
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Bin-Ordner: {error}"))?;
    }
    let staging = target.with_file_name(format!(".{}-{}-tmp", component.name, std::process::id()));
    if staging.exists() {
        fs::remove_dir_all(&staging).map_err(|error| error.to_string())?;
    }
    fs::create_dir_all(&staging).map_err(|error| format!("Staging: {error}"))?;
    let result = (|| -> Result<(), String> {
        extract_zip(&archive, &staging)?;
        for relative in &component.remove {
            let path = staging.join(relative);
            if path.exists() {
                fs::remove_dir_all(&path)
                    .map_err(|error| format!("{} entfernen: {error}", path.display()))?;
            }
        }
        for relative in component.executables.values() {
            if !staging.join(relative).is_file() {
                return Err(format!(
                    "{}: erwartete Datei fehlt nach dem Entpacken: {}",
                    component.name, relative
                ));
            }
        }
        fs::rename(&staging, &target).map_err(|error| {
            format!(
                "{} nach {} verschieben: {error}",
                staging.display(),
                target.display()
            )
        })?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
        return result;
    }
    fs::write(
        marker_path(&target),
        format!("{}\n", marker_hash(component)),
    )
    .map_err(|error| format!("Marker schreiben: {error}"))?;
    progress(
        "extract",
        &format!("{} {} installiert.", component.name, component.version),
        70,
    );
    Ok(())
}

/// Extrahiert ein ZIP ohne Pfad-Traversal/Symlinks in `target`.
pub fn extract_zip(archive: &Path, target: &Path) -> Result<(), String> {
    let file = File::open(archive).map_err(|error| format!("{}: {error}", archive.display()))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|error| format!("ZIP öffnen: {error}"))?;
    let mut total = 0u64;
    for index in 0..zip.len() {
        let mut entry = zip
            .by_index(index)
            .map_err(|error| format!("ZIP-Eintrag: {error}"))?;
        let name = entry
            .name()
            .map_err(|error| format!("ZIP-Eintrag: {error}"))?
            .to_string();
        crate::update::validate_zip_name(&name)?;
        if entry
            .unix_mode()
            .map(|mode| mode & 0o170000 == 0o120000)
            .unwrap_or(false)
        {
            return Err(format!("ZIP-Eintrag ist ein Symlink: {name}"));
        }
        total = total.saturating_add(entry.size());
        if total > MAX_UNPACKED_BYTES {
            return Err("ZIP überschreitet die entpackte Maximalgröße.".into());
        }
        let path = target.join(&name);
        if !path.starts_with(target) {
            return Err(format!("ZIP-Eintrag außerhalb des Ziels: {name}"));
        }
        if entry.is_dir() {
            fs::create_dir_all(&path).map_err(|error| error.to_string())?;
        } else {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            let mut out = File::create(&path).map_err(|error| error.to_string())?;
            std::io::copy(&mut entry, &mut out).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

fn native_env_path(dirs: &Dirs) -> PathBuf {
    dirs.config.join("native.env")
}

fn load_or_create_env(dirs: &Dirs) -> Result<BTreeMap<String, String>, String> {
    let path = native_env_path(dirs);
    let mut values = fs::read_to_string(&path)
        .map(|text| secrets::parse_env(&text))
        .unwrap_or_default();
    let before = values.clone();
    secrets::ensure_secrets(&mut values);
    // Zusätzliche native-only Werte (stabil über Neustarts).
    values
        .entry("S3_BUCKET".into())
        .or_insert_with(|| "nexus-files".into());
    values
        .entry("S3_REGION".into())
        .or_insert_with(|| "us-east-1".into());
    if before != values || !path.is_file() {
        secrets::write_private_text(&path, &secrets::env_text(&values))?;
    }
    Ok(values)
}

fn fwd_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn https_with_port(host: &str, port: u16) -> String {
    if port == 443 {
        format!("https://{host}")
    } else {
        format!("https://{host}:{port}")
    }
}

fn security_headers(hsts: bool) -> String {
    let mut text = String::from(
        "\theader {\n\
         \t\tX-Content-Type-Options \"nosniff\"\n\
         \t\tReferrer-Policy \"strict-origin-when-cross-origin\"\n\
         \t\tCross-Origin-Opener-Policy \"same-origin\"\n\
         \t\tCross-Origin-Embedder-Policy \"require-corp\"\n\
         \t\tPermissions-Policy \"camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=()\"\n\
         \t\tContent-Security-Policy \"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss: http://127.0.0.1:19000; frame-ancestors 'none'\"\n\
         \t\t-Server\n",
    );
    if hsts {
        text.push_str("\t\tStrict-Transport-Security \"max-age=63072000; includeSubDomains\"\n");
    }
    text.push_str("\t}\n\n");
    // PWA-Manifest: korrekter MIME-Typ, sonst liefert Caddy text/plain.
    text.push_str("\theader /manifest.webmanifest Content-Type \"application/manifest+json\"\n\n");
    text
}

/// Rendert die native Caddyfile für das aktive Netz (Local/LAN/Tailscale/Public).
fn render_caddyfile(config: &ServerConfig, data_dir: &Path) -> Result<String, String> {
    use crate::model::NativeNetwork;
    let network = config.native_network();
    let ports = config.effective_ports();
    let storage = fwd_path(&data_dir.join("native/data/caddy"));
    let web = fwd_path(&data_dir.join("apps/web"));
    let api = format!("127.0.0.1:{API_PORT}");
    let livekit = format!("127.0.0.1:{LIVEKIT_PORT}");
    let s3 = format!("127.0.0.1:{S3_PORT}");

    let (global, address, bind, tls, hsts) = match network {
        NativeNetwork::Local => (
            format!(
                "{{\n\tauto_https off\n\tadmin off\n\tstorage file_system \"{storage}\"\n}}\n\n"
            ),
            format!("http://127.0.0.1:{HTTP_PORT}"),
            "127.0.0.1".to_string(),
            String::new(),
            false,
        ),
        NativeNetwork::Lan => {
            let host = config
                .effective_lan_host()
                .ok_or("lanHost fehlt für Native-LAN.")?;
            (
                format!(
                    "{{\n\tadmin off\n\tstorage file_system \"{storage}\"\n\tauto_https disable_redirects\n}}\n\n"
                ),
                https_with_port(host, ports.https),
                "0.0.0.0".to_string(),
                "\ttls internal\n".to_string(),
                true,
            )
        }
        NativeNetwork::Tailscale => {
            let host = crate::tailscale::host(config)
                .ok_or("Tailscale-Host fehlt für Native-Tailscale.")?;
            let bind = crate::tailscale::tailnet_ip(config).ok_or(
                "Tailscale-IPv4 (100.64.0.0/10) nicht ermittelbar — tailscale.ip setzen oder \
                 --allow-non-tailscale-ip (nur Dev).",
            )?;
            let tls = if crate::tailscale::cert_ready(config) {
                let (cert, key) = crate::tailscale::cert_paths(&crate::ops::data_dir(config));
                format!("\ttls {} {}\n", fwd_path(&cert), fwd_path(&key))
            } else {
                "\ttls internal\n".to_string()
            };
            (
                format!(
                    "{{\n\tadmin off\n\tstorage file_system \"{storage}\"\n\tauto_https disable_redirects\n}}\n\n"
                ),
                https_with_port(&host, ports.https),
                bind,
                tls,
                true,
            )
        }
        NativeNetwork::Public => {
            let domain = config
                .effective_domain()
                .ok_or("domain fehlt für Native-Public.")?;
            let email = config
                .effective_acme_email()
                .ok_or("acmeEmail fehlt für Native-Public.")?;
            (
                format!(
                    "{{\n\temail {email}\n\tadmin off\n\tstorage file_system \"{storage}\"\n\thttp_port {}\n}}\n\n",
                    ports.http
                ),
                https_with_port(domain, ports.https),
                "0.0.0.0".to_string(),
                String::new(),
                true,
            )
        }
    };

    Ok(format!(
        "# Nexus Native ({}) – generiert.\n\
{global}\
{address} {{\n\
\tbind {bind}\n\
{tls}\
\tencode zstd gzip\n\n\
{}\n\
\thandle /api/* {{\n\t\treverse_proxy {api}\n\t}}\n\
\thandle /ws* {{\n\t\treverse_proxy {api}\n\t}}\n\
\thandle /healthz* {{\n\t\treverse_proxy {api}\n\t}}\n\
\thandle /readyz* {{\n\t\treverse_proxy {api}\n\t}}\n\
\thandle /rtc* {{\n\t\treverse_proxy {livekit}\n\t}}\n\
\thandle /twirp/* {{\n\t\treverse_proxy {livekit}\n\t}}\n\
\thandle /nexus-files/* {{\n\t\treverse_proxy {s3}\n\t}}\n\n\
\thandle /package.json {{\n\t\trespond 404\n\t}}\n\
\t@maps path *.map\n\
\thandle @maps {{\n\t\trespond 404\n\t}}\n\n\
\thandle {{\n\t\troot * \"{web}\"\n\t\ttry_files {{path}} /index.html\n\t\tfile_server\n\t}}\n\
}}\n",
        match network {
            NativeNetwork::Local => "local",
            NativeNetwork::Lan => "lan",
            NativeNetwork::Tailscale => "tailscale",
            NativeNetwork::Public => "public",
        },
        security_headers(hsts),
    ))
}

/// LAN-IPv4 für den LiveKit-Renderer: bevorzugt `effective_lan_host()` (nur wenn
/// als IPv4 parsebar), dann die echte private LAN-IPv4 ohne virtuelle Adapter
/// (`firewall::real_lan_ipv4`, WSL/Hyper-V werden aussortiert), zuletzt der alte
/// breite Fallback `detect_lan_ipv4` (kann virtuellen Adaptern wie dem
/// Hyper-V-Default-Switch folgen).
fn livekit_lan_ipv4(config: &ServerConfig) -> Option<String> {
    if let Some(ip) = config
        .effective_lan_host()
        .map(str::trim)
        .filter(|host| !host.is_empty())
        .and_then(|host| host.parse::<std::net::Ipv4Addr>().ok())
    {
        return Some(ip.to_string());
    }
    crate::firewall::real_lan_ipv4().or_else(crate::livekit_config::detect_lan_ipv4)
}

fn render_livekit(
    config: &ServerConfig,
    values: &BTreeMap<String, String>,
) -> Result<String, String> {
    render_livekit_with_lan(config, values, livekit_lan_ipv4(config).as_deref())
}

/// Wie `render_livekit`, aber mit expliziter LAN-IPv4 (Tests/Injektion).
///
/// Im Tailscale-Modus wird die LAN-IPv4 zusätzlich als ICE-Kandidat angeboten,
/// damit das Handy im WLAN direkt verbinden kann. Sobald Tailnet **und** LAN
/// bekannt sind, entfällt `node_ip`: LiveKit bindet die RTC-Sockets dann auf
/// allen Interfaces statt nur auf der Tailnet-IP.
fn render_livekit_with_lan(
    config: &ServerConfig,
    values: &BTreeMap<String, String>,
    lan_ipv4: Option<&str>,
) -> Result<String, String> {
    use crate::model::NativeNetwork;
    let key = values
        .get(secrets::LIVEKIT_KEY)
        .ok_or("LIVEKIT_API_KEY fehlt im native.env.")?;
    let secret = values
        .get(secrets::LIVEKIT_SECRET)
        .ok_or("LIVEKIT_API_SECRET fehlt im native.env.")?;
    let network = config.native_network();
    let (use_external, node_ip, includes, loopback) = match network {
        NativeNetwork::Local => (
            false,
            Some("127.0.0.1".to_string()),
            vec!["127.0.0.1/32".to_string()],
            true,
        ),
        NativeNetwork::Lan => {
            let ip = crate::livekit_config::node_ip(config)
                .ok_or("LAN-IPv4 für LiveKit nicht ermittelbar — lanHost als IPv4 setzen.")?;
            let include = format!("{ip}/32");
            (false, Some(ip), vec![include], true)
        }
        NativeNetwork::Tailscale => {
            let ip = crate::tailscale::tailnet_ip(config)
                .ok_or("Tailscale-IPv4 fehlt für LiveKit (tailscale.ip setzen).")?;
            let tailnet_include = format!("{ip}/32");
            match lan_ipv4.map(str::trim).filter(|lan| !lan.is_empty()) {
                // Kein node_ip: RTC-Sockets auf allen Interfaces, Kandidaten für
                // Tailnet (PC/Laptop) und LAN (Handy im WLAN).
                Some(lan) => (
                    false,
                    None,
                    vec![tailnet_include, format!("{lan}/32")],
                    true,
                ),
                // Ohne LAN wie bisher: nur Tailnet-IP binden.
                None => (false, Some(ip), vec![tailnet_include], true),
            }
        }
        NativeNetwork::Public => (true, None, Vec::new(), false),
    };
    let node_line = node_ip
        .map(|ip| format!("  node_ip: {ip}\n"))
        .unwrap_or_default();
    let ips_block = if includes.is_empty() {
        String::new()
    } else {
        let mut block = String::from("  ips:\n    includes:\n");
        for include in &includes {
            block.push_str(&format!("      - {include}\n"));
        }
        block
    };
    let loopback_line = if loopback {
        "  enable_loopback_candidate: true\n"
    } else {
        ""
    };
    // Eingebettetes TURN nur im Tailnet: Android-Clients erhalten die
    // ICE-Server im Join-Response und relayen über TURN/UDP bzw. TURN/TLS.
    // LAN/Local/Public bleiben unverändert (Public nutzt die Docker-Config).
    // Hinweis: Der UDP-TURN-URL nutzt LiveKits NodeIP; ohne `node_ip` (Tailnet
    // + LAN) kann er entfallen, TURN/TLS 443 bleibt. LAN und PC/Laptop im
    // Tailnet verbinden ohnehin direkt.
    let turn_block = match network {
        NativeNetwork::Tailscale => render_turn(config)?,
        _ => String::new(),
    };
    Ok(format!(
        "port: {LIVEKIT_PORT}\n\
bind_addresses:\n  - 127.0.0.1\n\
rtc:\n  tcp_port: {LIVEKIT_TCP_PORT}\n  port_range_start: {LIVEKIT_UDP_START}\n  port_range_end: {LIVEKIT_UDP_END}\n  use_external_ip: {use_external}\n{node_line}{ips_block}{loopback_line}\
{turn_block}\
keys:\n  \"{key}\": \"{secret}\"\n\
logging:\n  level: info\n"
    ))
}

/// TURN-Block für `livekit.yaml` (nur Native-Tailscale).
///
/// Der Hostname ist Pflicht: ohne ihn fehlt den Clients der Relay und Android
/// könnte erneut nicht verbinden. Ein Fehler ist hier konsistent mit der
/// Caddyfile (`Tailscale-Host fehlt für Native-Tailscale.`), statt TURN still
/// wegzulassen. TLS/TURN wird nur mit vorhandenem Tailscale-Zertifikat
/// gerendert; sonst bleibt es bei UDP/TURN.
fn render_turn(config: &ServerConfig) -> Result<String, String> {
    let host = crate::tailscale::host(config)
        .ok_or("Tailscale-Host fehlt für LiveKit-TURN (tailscale.host setzen).")?;
    let mut block = format!(
        "turn:\n  enabled: true\n  domain: {host}\n  udp_port: {LIVEKIT_TURN_UDP_PORT}\n  \
         relay_range_start: {LIVEKIT_TURN_RELAY_START}\n  \
         relay_range_end: {LIVEKIT_TURN_RELAY_END}\n  ttl_seconds: 300\n"
    );
    if crate::tailscale::cert_ready(config) {
        let (cert, key) = crate::tailscale::cert_paths(&crate::ops::data_dir(config));
        block.push_str(&format!(
            "  tls_port: {LIVEKIT_TURN_TLS_PORT}\n  cert_file: {}\n  key_file: {}\n",
            fwd_path(&cert),
            fwd_path(&key)
        ));
    }
    Ok(block)
}

fn render_s3(values: &BTreeMap<String, String>) -> Result<String, String> {
    let access = values
        .get(secrets::S3_ACCESS_KEY)
        .ok_or("S3_ACCESS_KEY fehlt im native.env.")?;
    let secret = values
        .get(secrets::S3_SECRET_KEY)
        .ok_or("S3_SECRET_KEY fehlt im native.env.")?;
    serde_json::to_string_pretty(&serde_json::json!({
        "identities": [{
            "name": "nexus",
            "credentials": [{ "accessKey": access, "secretKey": secret }],
            "actions": ["Admin", "Read", "Write", "List", "Tagging"]
        }]
    }))
    .map_err(|error| format!("s3.json: {error}"))
}

fn write_configs(
    config: &ServerConfig,
    dirs: &Dirs,
    values: &BTreeMap<String, String>,
) -> Result<(), String> {
    let data_dir = crate::ops::data_dir(config);
    secrets::write_private_text(
        &dirs.config.join("Caddyfile"),
        &render_caddyfile(config, &data_dir)?,
    )?;
    secrets::write_private_text(
        &dirs.config.join("livekit.yaml"),
        &render_livekit(config, values)?,
    )?;
    secrets::write_private_text(&dirs.config.join("s3.json"), &render_s3(values)?)?;
    Ok(())
}

/// Legt Verzeichnisse/Secrets/Konfiguration an (idempotent, ohne Downloads).
pub fn ensure_layout(config: &ServerConfig, _bundle_dir: &Path) -> Result<(), String> {
    let data_dir = crate::ops::data_dir(config);
    let dirs = dirs(&data_dir);
    for path in [
        &dirs.root,
        &dirs.bin,
        &dirs.data,
        &dirs.logs,
        &dirs.config,
        &dirs.downloads,
    ] {
        fs::create_dir_all(path).map_err(|error| format!("{}: {error}", path.display()))?;
    }
    fs::create_dir_all(dirs.data.join("pg")).map_err(|error| error.to_string())?;
    fs::create_dir_all(dirs.data.join("garnet")).map_err(|error| error.to_string())?;
    fs::create_dir_all(dirs.data.join("seaweed")).map_err(|error| error.to_string())?;
    let _ = secrets::restrict_acl_own_best_effort(&dirs.root);
    // data/logs einmalig mit vererbbarer ACL härten (Rekursion nur beim
    // ersten Lauf; der Marker verhindert die teure Härtung bei jedem
    // Start/Configure). Neue Dateien erben die ACL des Ordners.
    let _ = secrets::harden_tree_once_best_effort(&dirs.data);
    let _ = secrets::harden_tree_once_best_effort(&dirs.logs);
    let values = load_or_create_env(&dirs)?;
    write_configs(config, &dirs, &values)?;
    Ok(())
}

fn append_pg_config(pgdata: &Path) -> Result<(), String> {
    let conf = pgdata.join("postgresql.conf");
    let mut text =
        fs::read_to_string(&conf).map_err(|error| format!("postgresql.conf: {error}"))?;
    if !text.contains("port = 55432") {
        text.push_str(&format!(
            "\n# Nexus Native-Lite\nport = {POSTGRES_PORT}\nlisten_addresses = '127.0.0.1'\n"
        ));
        fs::write(&conf, text).map_err(|error| format!("postgresql.conf: {error}"))?;
    }
    Ok(())
}

fn init_postgres(
    manifest: &NativeManifest,
    dirs: &Dirs,
    values: &BTreeMap<String, String>,
    progress: &dyn Fn(&str, &str, u8),
) -> Result<(), String> {
    let pgdata = dirs.data.join("pg");
    if pgdata.join("PG_VERSION").is_file() {
        return Ok(());
    }
    progress("init", "Initialisiere PostgreSQL …", 75);
    let initdb = component_exe(&dirs.bin, manifest, "postgres", "initdb")?;
    let password = values
        .get(secrets::POSTGRES_PASSWORD)
        .ok_or("POSTGRES_PASSWORD fehlt im native.env.")?;
    let pwfile = dirs.config.join("pg-pw.txt");
    secrets::write_private_text(&pwfile, password)?;
    let mut command = Command::new(&initdb);
    command.args([
        "-D",
        &pgdata.to_string_lossy(),
        "-U",
        "nexus",
        "-A",
        "scram-sha-256",
        "--pwfile",
        &pwfile.to_string_lossy(),
        "-E",
        "UTF8",
    ]);
    let output = crate::winproc::output_timeout(command, Duration::from_secs(120))
        .ok_or("initdb Zeitüberschreitung.")?;
    let _ = fs::remove_file(&pwfile);
    if !output.status.success() {
        let _ = fs::write(
            dirs.logs.join("postgres-init.log"),
            format!(
                "{}{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            ),
        );
        return Err("initdb fehlgeschlagen (siehe native/logs/postgres-init.log).".into());
    }
    append_pg_config(&pgdata)?;
    // initdb legt viele Dateien an: vererbbare Härtung erneut erzwingen und
    // den Marker erneuern (danach überspringen Start/Configure die Rekursion).
    let _ = secrets::harden_tree_force(&dirs.data);
    let _ = secrets::harden_tree_force(&dirs.logs);
    Ok(())
}

/// Lädt/verifiziert/entpackt alle Komponenten und initialisiert PostgreSQL.
pub fn prepare(
    config: &ServerConfig,
    bundle_dir: &Path,
    progress: &dyn Fn(&str, &str, u8),
) -> Result<NativePrepareResult, String> {
    let data_dir = crate::ops::data_dir(config);
    ensure_layout(config, bundle_dir)?;
    if stack_ports_open(config) {
        return Err("Native-Stack läuft; erst native-stop ausführen.".into());
    }
    let ports = config.effective_ports();
    let mut native_ports = vec![
        POSTGRES_PORT,
        GARNET_PORT,
        S3_PORT,
        LIVEKIT_PORT,
        LIVEKIT_TCP_PORT,
        API_PORT,
    ];
    if config.native_is_local() {
        native_ports.push(HTTP_PORT);
    } else {
        native_ports.push(ports.http);
        native_ports.push(ports.https);
    }
    native_ports.sort_unstable();
    native_ports.dedup();
    let occupied: Vec<u16> = native_ports
        .into_iter()
        .filter(|port| tcp_open(*port))
        .collect();
    if !occupied.is_empty() {
        return Err(format!(
            "Native-Ports belegt: {:?}. Bitte den blockierenden Prozess beenden.",
            occupied
        ));
    }
    let dirs = dirs(&data_dir);
    let manifest = load_manifest(bundle_dir, &data_dir)?;
    let values = load_or_create_env(&dirs)?;

    let runtime = data_dir.join("api-runtime/dist/index.js");
    if !runtime.is_file() {
        return Err(
            "api-runtime fehlt im Server-Bundle (scripts/manager-bundle.mjs ausführen).".into(),
        );
    }
    if !data_dir.join("apps/web/index.html").is_file() {
        return Err("apps/web fehlt im Bundle (manager:bundle ausführen).".into());
    }

    let count = manifest.components.len().max(1);
    for (index, component) in manifest.components.iter().enumerate() {
        if component_installed(&dirs.bin, component) {
            progress(
                "download",
                &format!(
                    "{} {} ist bereits installiert.",
                    component.name, component.version
                ),
                5 + ((index + 1) * 65 / count) as u8,
            );
            continue;
        }
        install_component(component, &dirs, progress)?;
    }
    init_postgres(&manifest, &dirs, &values, progress)?;
    progress("done", "Native-Komponenten bereit.", 100);
    Ok(NativePrepareResult {
        ok: true,
        components: component_statuses(&dirs.bin, &manifest),
    })
}

pub fn component_statuses(base: &Path, manifest: &NativeManifest) -> Vec<NativeComponentStatus> {
    manifest
        .components
        .iter()
        .map(|component| NativeComponentStatus {
            name: component.name.clone(),
            version: component.version.clone(),
            installed: component_installed(base, component),
        })
        .collect()
}

fn api_env(
    config: &ServerConfig,
    data_dir: &Path,
    values: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, String>, String> {
    let password = values
        .get(secrets::POSTGRES_PASSWORD)
        .ok_or("POSTGRES_PASSWORD fehlt.")?;
    let native_local = config.native_is_local();
    let base = crate::config::base_url(config);
    let host = config.native_host().unwrap_or_else(|| "127.0.0.1".into());
    let mut env = BTreeMap::new();
    env.insert(
        "NODE_ENV".into(),
        if native_local {
            "development"
        } else {
            "production"
        }
        .into(),
    );
    env.insert("HOST".into(), "127.0.0.1".into());
    env.insert("PORT".into(), API_PORT.to_string());
    env.insert("TRUST_PROXY".into(), (!native_local).to_string());
    env.insert(
        "DATABASE_URL".into(),
        format!("postgres://nexus:{password}@127.0.0.1:{POSTGRES_PORT}/nexus"),
    );
    env.insert(
        "REDIS_URL".into(),
        format!("redis://127.0.0.1:{GARNET_PORT}"),
    );
    env.insert("S3_ENDPOINT".into(), format!("http://127.0.0.1:{S3_PORT}"));
    env.insert(
        "S3_REGION".into(),
        values
            .get("S3_REGION")
            .cloned()
            .unwrap_or_else(|| "us-east-1".into()),
    );
    env.insert(
        "S3_BUCKET".into(),
        values
            .get("S3_BUCKET")
            .cloned()
            .unwrap_or_else(|| "nexus-files".into()),
    );
    env.insert(
        "S3_ACCESS_KEY".into(),
        values
            .get(secrets::S3_ACCESS_KEY)
            .cloned()
            .unwrap_or_default(),
    );
    env.insert(
        "S3_SECRET_KEY".into(),
        values
            .get(secrets::S3_SECRET_KEY)
            .cloned()
            .unwrap_or_default(),
    );
    env.insert("S3_FORCE_PATH_STYLE".into(), "true".into());
    if !native_local {
        // Presigned URLs für Clients: same-origin über Caddy (/nexus-files/*).
        // Local bleibt der direkte S3-Zugriff auf 127.0.0.1:19000.
        env.insert("S3_PUBLIC_ENDPOINT".into(), base.clone());
    }
    env.insert(
        "LIVEKIT_URL".into(),
        if native_local {
            format!("ws://127.0.0.1:{LIVEKIT_PORT}")
        } else {
            format!("wss://{}", base.trim_start_matches("https://"))
        },
    );
    env.insert(
        "LIVEKIT_API_KEY".into(),
        values
            .get(secrets::LIVEKIT_KEY)
            .cloned()
            .unwrap_or_default(),
    );
    env.insert(
        "LIVEKIT_API_SECRET".into(),
        values
            .get(secrets::LIVEKIT_SECRET)
            .cloned()
            .unwrap_or_default(),
    );
    env.insert(
        "JWT_PRIVATE_KEY_JWK".into(),
        values
            .get(secrets::JWT_PRIVATE_KEY)
            .cloned()
            .unwrap_or_default(),
    );
    env.insert(
        "JWT_PUBLIC_KEY_JWK".into(),
        values
            .get(secrets::JWT_PUBLIC_KEY)
            .cloned()
            .unwrap_or_default(),
    );
    env.insert(
        "SECRETS_ENCRYPTION_KEY".into(),
        values
            .get(secrets::SECRETS_KEY)
            .cloned()
            .unwrap_or_default(),
    );
    // Admin-/Settings-API: nur NEXUS_MANAGER_TOKEN (nie MANAGER_TOKEN), nur im
    // Kindprozess-Env; der Wert kommt aus dem ACL-geschützten native.env.
    env.insert(
        "NEXUS_MANAGER_TOKEN".into(),
        values
            .get(secrets::MANAGER_TOKEN)
            .cloned()
            .ok_or("NEXUS_MANAGER_TOKEN fehlt.")?,
    );
    env.insert("PUBLIC_API_URL".into(), base.clone());
    env.insert(
        "WEB_ORIGINS".into(),
        format!("{base},tauri://localhost,http://tauri.localhost"),
    );
    env.insert(
        "WEBAUTHN_RP_ID".into(),
        if native_local {
            "127.0.0.1".into()
        } else {
            host.clone()
        },
    );
    env.insert("WEBAUTHN_ORIGINS".into(), base.clone());
    env.insert(
        "SESSION_COOKIE_NAME".into(),
        if native_local {
            "nexus_refresh"
        } else {
            "__Host-nexus_refresh"
        }
        .into(),
    );
    env.insert("SESSION_COOKIE_INSECURE".into(), native_local.to_string());
    env.insert(
        "NODE_PATH".into(),
        data_dir
            .join("api-runtime/node_modules")
            .to_string_lossy()
            .to_string(),
    );
    Ok(env)
}

fn open_log(path: &Path) -> Result<File, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|error| format!("{}: {error}", path.display()))
}

fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
}

fn spawn_service(
    data_dir: &Path,
    name: &str,
    exe: &Path,
    args: &[String],
    cwd: &Path,
    env: Option<&BTreeMap<String, String>>,
    state: &mut StateFile,
) -> Result<u32, String> {
    let log = open_log(&dirs(data_dir).logs.join(format!("{name}.log")))?;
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
    hide_console(&mut command);
    let child = command
        .spawn()
        .map_err(|error| format!("{name} starten: {error}"))?;
    let pid = child.id();
    drop(child);
    let info = ProcessInfo {
        pid,
        exe: exe
            .file_name()
            .map(|value| value.to_string_lossy().to_lowercase())
            .unwrap_or_default(),
    };
    state.processes.insert(name.to_string(), info);
    if let Err(error) = write_state(data_dir, state) {
        // Kein Orphan, wenn der State nicht geschrieben werden kann.
        if let Some(info) = state.processes.get(name) {
            kill_process_tree(info);
        }
        return Err(format!("Status schreiben: {error}"));
    }
    Ok(pid)
}

fn tcp_open_at(addr: SocketAddr) -> bool {
    std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(400)).is_ok()
}

fn tcp_open(port: u16) -> bool {
    tcp_open_at(SocketAddr::from((Ipv4Addr::LOCALHOST, port)))
}

fn wait_tcp_at(addr: SocketAddr, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if tcp_open_at(addr) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    false
}

fn wait_tcp(port: u16, timeout: Duration) -> bool {
    wait_tcp_at(SocketAddr::from((Ipv4Addr::LOCALHOST, port)), timeout)
}

fn wait_http(url: &str, insecure: bool, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if crate::http::get_ok(url, insecure).is_ok() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    false
}

/// Port, auf dem Caddy im aktiven Native-Netz lauscht.
fn caddy_port(config: &ServerConfig) -> u16 {
    if config.native_is_local() {
        HTTP_PORT
    } else {
        config.effective_ports().https
    }
}

/// Adresse, an die Caddy im aktiven Native-Netz tatsächlich bindet.
///
/// Im Tailscale-Modus bindet Caddy ausschließlich an die Tailnet-IPv4 (siehe
/// `render_caddyfile`), daher wird hier dieselbe Auflösung wie für den
/// Caddyfile-`bind` verwendet. Ist keine IPv4 ermittelbar, bleibt der bisherige
/// Loopback-Pfad erhalten (der Start scheitert dann wie zuvor). Local/LAN/Public
/// prüfen weiterhin 127.0.0.1 (Caddy bindet dort 127.0.0.1 bzw. 0.0.0.0).
fn caddy_probe_addr(config: &ServerConfig) -> SocketAddr {
    caddy_probe_addr_with(config, || crate::tailscale::tailnet_ip(config))
}

/// Wie [`caddy_probe_addr`], aber mit injizierbarer Tailnet-IPv4-Auflösung
/// (Tests ohne echten `tailscale status`-Aufruf).
fn caddy_probe_addr_with(
    config: &ServerConfig,
    tailnet_ip: impl FnOnce() -> Option<String>,
) -> SocketAddr {
    let ip = match config.native_network() {
        NativeNetwork::Tailscale => tailnet_ip()
            .as_deref()
            .and_then(|ip| ip.trim().parse::<Ipv4Addr>().ok())
            .unwrap_or(Ipv4Addr::LOCALHOST),
        NativeNetwork::Local | NativeNetwork::Lan | NativeNetwork::Public => Ipv4Addr::LOCALHOST,
    };
    SocketAddr::from((ip, caddy_port(config)))
}

/// Läuft der Native-Stack? API ist immer 127.0.0.1:18082; Caddy je Netz.
fn stack_ports_open(config: &ServerConfig) -> bool {
    if tcp_open(API_PORT) {
        return true;
    }
    if config.native_is_local() {
        tcp_open(HTTP_PORT)
    } else {
        let ports = config.effective_ports();
        tcp_open(ports.https) || tcp_open(ports.http)
    }
}

/// Basis-URL des aktiven Netzes (local 127.0.0.1:18080, LAN/Tailscale/Public
/// über die jeweilige Site-Adresse). Wird von Start, Status, Probe und CLI
/// gemeinsam genutzt.
pub fn web_url(config: &ServerConfig) -> String {
    crate::config::base_url(config)
}

pub fn health_url(config: &ServerConfig, path: &str) -> String {
    format!("{}{path}", web_url(config))
}

fn pg_ctl(exe: &Path, pgdata: &Path, args: &[&str]) -> Result<(), String> {
    pg_ctl_timeout(exe, pgdata, args, PG_CTL_TIMEOUT)
}

fn pg_ctl_timeout(
    exe: &Path,
    pgdata: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<(), String> {
    let mut command = Command::new(exe);
    command.args(args).arg("-D").arg(pgdata);
    let status = crate::winproc::status_timeout(command, timeout).ok_or_else(|| {
        format!(
            "pg_ctl {:?} Zeitüberschreitung nach {}s; siehe native/logs/postgres.log.",
            args,
            timeout.as_secs()
        )
    })?;
    if !status.success() {
        return Err(format!(
            "pg_ctl {:?} fehlgeschlagen (Exit {:?}); siehe native/logs/postgres.log.",
            args,
            status.code()
        ));
    }
    Ok(())
}

/// PID aus dem PostgreSQL-`postmaster.pid` (Fallback ohne state.json).
fn postmaster_pid(data_dir: &Path) -> Option<u32> {
    fs::read_to_string(dirs(data_dir).data.join("pg/postmaster.pid"))
        .ok()?
        .lines()
        .next()?
        .trim()
        .parse()
        .ok()
}

const NATIVE_PORTS: [u16; 7] = [
    POSTGRES_PORT,
    GARNET_PORT,
    S3_PORT,
    LIVEKIT_PORT,
    LIVEKIT_TCP_PORT,
    API_PORT,
    HTTP_PORT,
];

/// Native-Ports inkl. der im Netz konfigurierten HTTP/HTTPS-Ports.
fn native_port_list(config: &ServerConfig) -> Vec<u16> {
    let mut ports = NATIVE_PORTS.to_vec();
    if !config.native_is_local() {
        let configured = config.effective_ports();
        ports.push(configured.http);
        ports.push(configured.https);
    }
    ports.sort_unstable();
    ports.dedup();
    ports
}

/// (Port, PID) aller Listener auf Native-Ports (Fallback, wenn state.json fehlt).
fn native_listeners(config: &ServerConfig) -> Vec<(u16, u32)> {
    let ports = native_port_list(config);
    tcp_listeners()
        .into_iter()
        .filter(|(port, _)| ports.contains(port))
        .collect()
}

/// Eine `netstat`-Abfrage für alle TCP-Listener (Port, PID).
fn tcp_listeners() -> Vec<(u16, u32)> {
    let mut command = Command::new("netstat");
    command.args(["-ano", "-p", "tcp"]);
    let Some(output) = crate::winproc::output_timeout(command, Duration::from_secs(2)) else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let mut listeners = Vec::new();
    for line in text.lines() {
        let columns: Vec<&str> = line.split_whitespace().collect();
        if columns.len() < 4 || !columns[0].eq_ignore_ascii_case("tcp") {
            continue;
        }
        let Some(port) = columns[1]
            .rsplit(':')
            .next()
            .and_then(|value| value.parse::<u16>().ok())
        else {
            continue;
        };
        if let Ok(pid) = columns[columns.len() - 1].parse::<u32>() {
            if pid > 0 {
                listeners.push((port, pid));
            }
        }
    }
    listeners
}

fn listening_ports() -> BTreeSet<u16> {
    tcp_listeners().into_iter().map(|(port, _)| port).collect()
}

#[derive(Debug)]
enum PidOwner {
    Native,
    Foreign(PathBuf),
    Gone,
}

/// Image-Pfad normalisieren (Windows: case-insensitive, `\`-Trenner).
fn normalize_image_path(path: &Path) -> String {
    path.to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

/// Nur Prozesse unter `<dataDir>/native/bin/**` dürfen beendet werden.
fn is_under_native_bin(path: &Path, data_dir: &Path) -> bool {
    let image = normalize_image_path(path);
    let root = normalize_image_path(&data_dir.join("native").join("bin"));
    image == root || image.starts_with(&format!("{root}\\"))
}

fn pid_owner(pid: u32, data_dir: &Path) -> PidOwner {
    match crate::winproc::process_image_path(pid) {
        Some(path) if is_under_native_bin(&path, data_dir) => PidOwner::Native,
        Some(path) => PidOwner::Foreign(path),
        None => PidOwner::Gone,
    }
}

/// Fremde Listener auf Native-Ports melden, ohne sie zu beenden.
fn foreign_listener_errors(config: &ServerConfig) -> Vec<String> {
    let data_dir = crate::ops::data_dir(config);
    let mut errors = Vec::new();
    for (port, pid) in native_listeners(config) {
        if let PidOwner::Foreign(path) = pid_owner(pid, &data_dir) {
            errors.push(format!(
                "Port {port} belegt durch {}; nicht beendet.",
                path.display()
            ));
        }
    }
    errors
}

fn ensure_no_foreign_native_listeners(config: &ServerConfig) -> Result<(), String> {
    let errors = foreign_listener_errors(config);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join(" "))
    }
}

fn stop_native_listeners(config: &ServerConfig, deadline: &Instant) -> Result<(), String> {
    let data_dir = crate::ops::data_dir(config);
    let mut errors = Vec::new();
    let mut handled = BTreeSet::new();
    for (port, pid) in native_listeners(config) {
        if !handled.insert(pid) {
            continue;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match pid_owner(pid, &data_dir) {
            PidOwner::Native => kill_pid_tree(pid, remaining.min(KILL_TIMEOUT)),
            PidOwner::Foreign(path) => errors.push(format!(
                "Port {port} belegt durch {}; nicht beendet.",
                path.display()
            )),
            PidOwner::Gone => {}
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join(" "))
    }
}

fn ensure_database(
    manifest: &NativeManifest,
    dirs: &Dirs,
    values: &BTreeMap<String, String>,
) -> Result<(), String> {
    let psql = component_exe(&dirs.bin, manifest, "postgres", "psql")?;
    let password = values
        .get(secrets::POSTGRES_PASSWORD)
        .cloned()
        .unwrap_or_default();
    let mut check_command = Command::new(&psql);
    check_command
        .args([
            "-h",
            "127.0.0.1",
            "-p",
            &POSTGRES_PORT.to_string(),
            "-U",
            "nexus",
            "-d",
            "postgres",
            "-tAc",
            "select 1 from pg_database where datname='nexus'",
        ])
        .env("PGPASSWORD", &password);
    let check = crate::winproc::output_timeout(check_command, Duration::from_secs(30))
        .ok_or("psql Zeitüberschreitung.")?;
    if String::from_utf8_lossy(&check.stdout).trim() == "1" {
        return Ok(());
    }
    let createdb = component_exe(&dirs.bin, manifest, "postgres", "createdb")?;
    let mut createdb_command = Command::new(&createdb);
    createdb_command
        .args([
            "-h",
            "127.0.0.1",
            "-p",
            &POSTGRES_PORT.to_string(),
            "-U",
            "nexus",
            "nexus",
        ])
        .env("PGPASSWORD", &password);
    let output = crate::winproc::output_timeout(createdb_command, Duration::from_secs(30))
        .ok_or("createdb Zeitüberschreitung.")?;
    if !output.status.success()
        && !String::from_utf8_lossy(&output.stderr)
            .to_lowercase()
            .contains("already exists")
    {
        return Err(format!(
            "Datenbank anlegen fehlgeschlagen: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

fn run_migrations(
    manifest: &NativeManifest,
    dirs: &Dirs,
    env: &BTreeMap<String, String>,
    data_dir: &Path,
) -> Result<(), String> {
    let node = component_exe(&dirs.bin, manifest, "node", "node")?;
    let runtime = data_dir.join("api-runtime");
    let mut command = Command::new(node);
    command
        .arg("dist/migrate.js")
        .current_dir(&runtime)
        .envs(env);
    let output = crate::winproc::output_timeout(command, Duration::from_secs(300))
        .ok_or("Migrationen Zeitüberschreitung.")?;
    let _ = fs::write(
        dirs.logs.join("migrate.log"),
        format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        ),
    );
    if !output.status.success() {
        return Err("Migrationen fehlgeschlagen (native/logs/migrate.log).".into());
    }
    Ok(())
}

fn create_bucket(values: &BTreeMap<String, String>) -> Result<(), String> {
    let bucket = values
        .get("S3_BUCKET")
        .cloned()
        .unwrap_or_else(|| "nexus-files".into());
    let access = values
        .get(secrets::S3_ACCESS_KEY)
        .ok_or("S3_ACCESS_KEY fehlt.")?;
    let secret = values
        .get(secrets::S3_SECRET_KEY)
        .ok_or("S3_SECRET_KEY fehlt.")?;
    let region = values
        .get("S3_REGION")
        .cloned()
        .unwrap_or_else(|| "us-east-1".into());

    // Bucket per S3-API (SigV4) anlegen; `weed shell` blockierte im GUI ohne
    // Konsole und hinterließ keinen Bucket.
    let host = format!("127.0.0.1:{S3_PORT}");
    let now = chrono::Utc::now();
    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date = now.format("%Y%m%d").to_string();
    let payload_hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    let canonical_request = format!(
        "PUT\n/{bucket}\n\nhost:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n\nhost;x-amz-content-sha256;x-amz-date\n{payload_hash}"
    );
    let scope = format!("{date}/{region}/s3/aws4_request");
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
        sha256_hex(canonical_request.as_bytes())
    );
    let mut key = hmac_sha256(format!("AWS4{secret}").as_bytes(), date.as_bytes());
    key = hmac_sha256(&key, region.as_bytes());
    key = hmac_sha256(&key, b"s3");
    key = hmac_sha256(&key, b"aws4_request");
    let signature = hex(&hmac_sha256(&key, string_to_sign.as_bytes()));
    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={access}/{scope}, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature={signature}"
    );

    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|error| format!("S3-Client: {error}"))?;
    // SeaweedFS braucht nach dem TCP-Start einige Sekunden für die
    // Master-Wahl; PutBucket kann anfangs mit "context canceled" scheitern.
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let result = client
            .put(format!("http://{host}/{bucket}"))
            .header("x-amz-date", &amz_date)
            .header("x-amz-content-sha256", payload_hash)
            .header("Authorization", &authorization)
            .body("")
            .send();
        let failure = match result {
            Ok(response) if response.status().is_success() || response.status().as_u16() == 409 => {
                return Ok(());
            }
            Ok(response) => format!("HTTP {}", response.status()),
            Err(error) => error.to_string(),
        };
        if Instant::now() >= deadline {
            return Err(format!(
                "S3-Bucket {bucket} anlegen fehlgeschlagen ({failure})."
            ));
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex(&Sha256::digest(bytes))
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    const BLOCK: usize = 64;
    let mut block = [0u8; BLOCK];
    if key.len() > BLOCK {
        block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let mut inner = Sha256::new();
    let mut outer = Sha256::new();
    for byte in &block {
        inner.update([byte ^ 0x36]);
        outer.update([byte ^ 0x5c]);
    }
    inner.update(data);
    let inner_hash = inner.finalize();
    outer.update(inner_hash);
    let digest = outer.finalize();
    let mut result = [0u8; 32];
    result.copy_from_slice(&digest);
    result
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn service_alive(process: &ProcessInfo) -> bool {
    process_name(process.pid)
        .map(|name| name.to_lowercase() == process.exe.to_lowercase())
        .unwrap_or(false)
}

fn process_name(pid: u32) -> Option<String> {
    let output = crate::winproc::output_within(
        "tasklist",
        &["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"],
        Instant::now() + Duration::from_secs(2),
    )?;
    let text = String::from_utf8_lossy(&output.stdout);
    let line = text.lines().next()?.trim();
    let first = line.split(',').next()?.trim_matches('"');
    if first.is_empty() || first.starts_with("INFO:") {
        None
    } else {
        Some(first.to_string())
    }
}

fn kill_process_tree(process: &ProcessInfo) {
    if !service_alive(process) {
        return;
    }
    kill_pid_tree(process.pid, KILL_TIMEOUT);
    if service_alive(process) {
        kill_pid_tree(process.pid, Duration::from_secs(2));
    }
}

fn kill_pid_tree(pid: u32, timeout: Duration) {
    let mut command = Command::new("taskkill");
    command.args(["/PID", &pid.to_string(), "/T", "/F"]);
    let _ = crate::winproc::status_timeout(command, timeout);
}

fn spawn_kill_tree(pid: u32) -> Option<std::process::Child> {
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
    command.spawn().ok()
}

fn wait_kills(mut children: Vec<std::process::Child>, deadline: &Instant) {
    for child in &mut children {
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if Instant::now() < *deadline => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
            }
        }
    }
}

fn read_tail(path: &Path, lines: usize) -> Vec<String> {
    let text = fs::read_to_string(path).unwrap_or_default();
    let mut all: Vec<&str> = text.lines().collect();
    if all.len() > lines {
        all = all.split_off(all.len() - lines);
    }
    all.into_iter().map(str::to_string).collect()
}

fn log_tail(data_dir: &Path, name: &str, lines: usize) -> String {
    read_tail(&dirs(data_dir).logs.join(format!("{name}.log")), lines).join("\n")
}

fn stop_internal(config: &ServerConfig, manifest: Option<&NativeManifest>) -> Result<(), String> {
    let data_dir = crate::ops::data_dir(config);
    let mut state = read_state(&data_dir);
    let deadline = Instant::now() + STOP_BUDGET;
    let mut kills: Vec<std::process::Child> = Vec::new();
    let mut tracked = 0usize;
    let mut spawned = 0usize;
    for name in STOP_ORDER {
        if *name == "postgres" {
            let pid = state
                .processes
                .get("postgres")
                .map(|process| process.pid)
                .or_else(|| postmaster_pid(&data_dir));
            if let Some(pid) = pid {
                // Reuse-Schutz: nur Prozesse aus dem Native-Bin beenden.
                if !matches!(pid_owner(pid, &data_dir), PidOwner::Native) {
                    continue;
                }
                tracked += 1;
                // Primär beenden per Prozessbaum-Kill. `pg_ctl stop -m immediate`
                // bleibt ein kurzer, strikt begrenzter sauberer Versuch davor.
                if let Some(manifest) = manifest {
                    if let Ok(pg_ctl_exe) =
                        component_exe(&dirs(&data_dir).bin, manifest, "postgres", "pg_ctl")
                    {
                        let remaining = deadline
                            .saturating_duration_since(Instant::now())
                            .min(PG_STOP_TIMEOUT);
                        if !remaining.is_zero() {
                            let _ = pg_ctl_timeout(
                                &pg_ctl_exe,
                                &dirs(&data_dir).data.join("pg"),
                                &["stop", "-m", "immediate", "-w"],
                                remaining,
                            );
                        }
                    }
                }
                if let Some(child) = spawn_kill_tree(pid) {
                    spawned += 1;
                    kills.push(child);
                }
            }
            continue;
        }
        if let Some(process) = state.processes.get(*name) {
            // Reuse-Schutz: eine wiederverwendete PID gehört nicht uns.
            if !matches!(pid_owner(process.pid, &data_dir), PidOwner::Native) {
                continue;
            }
            tracked += 1;
            // Kill in Start-Reihenfolge anstoßen, aber nicht sequenziell warten:
            // `taskkill` braucht auf Windows teils >1 s pro Aufruf.
            if let Some(child) = spawn_kill_tree(process.pid) {
                spawned += 1;
                kills.push(child);
            }
        }
    }
    wait_kills(kills, &deadline);
    // Nur Fallback, wenn kein Prozess aus state.json beendet werden konnte:
    // die netstat-Suche kostet bis zu 2 s und würde den Stop verlangsamen.
    let mut foreign_error = None;
    if (tracked == 0 || spawned == 0) && Instant::now() < deadline {
        if let Err(error) = stop_native_listeners(config, &deadline) {
            foreign_error = Some(error);
        }
    }
    state.processes.clear();
    let _ = write_state(&data_dir, &state);
    match foreign_error {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

/// Leichter Status für die asynchrone `native:changed`-Benachrichtigung nach
/// dem Stop: kein netstat, kein HTTP, kein `pg_isready`. Die UI lädt den
/// vollständigen Status selbst per `nativeStatus`.
pub fn stopped_status() -> NativeStatus {
    NativeStatus {
        running: false,
        services: Vec::new(),
        // Bewusst ohne Firewall-Abfrage (netsh); die UI holt den echten Wert.
        firewall_active: false,
        web_url: String::new(),
    }
}

pub fn start(
    config: &ServerConfig,
    bundle_dir: &Path,
    progress: &dyn Fn(&str, &str, u8),
) -> Result<NativeStartResult, String> {
    start_with(config, bundle_dir, progress, false)
}

pub fn start_with(
    config: &ServerConfig,
    bundle_dir: &Path,
    progress: &dyn Fn(&str, &str, u8),
    allow_without_firewall: bool,
) -> Result<NativeStartResult, String> {
    let data_dir = crate::ops::data_dir(config);
    let dirs = dirs(&data_dir);
    let manifest = load_manifest(bundle_dir, &data_dir)?;
    if !manifest
        .components
        .iter()
        .all(|component| component_installed(&dirs.bin, component))
    {
        return Err("Native-Komponenten fehlen (native-prepare ausführen).".into());
    }
    // Fremde Prozesse auf Native-Ports nie beenden: klar abbrechen.
    ensure_no_foreign_native_listeners(config)?;
    if stack_ports_open(config) {
        return Err("Native-Stack läuft bereits (native-stop zuerst).".into());
    }
    let firewall_active = crate::firewall::native_active(config);
    firewall_gate(firewall_active, allow_without_firewall)?;
    ensure_layout(config, bundle_dir)?;
    let values = load_or_create_env(&dirs)?;
    let env = api_env(config, &data_dir, &values)?;
    let mut state = StateFile {
        started_at: chrono::Utc::now().to_rfc3339(),
        processes: BTreeMap::new(),
    };
    stop_internal(config, Some(&manifest))?;

    let result = (|| -> Result<(), String> {
        progress("postgres", "Starte PostgreSQL …", 10);
        let pg_ctl_exe = component_exe(&dirs.bin, &manifest, "postgres", "pg_ctl")?;
        pg_ctl(
            &pg_ctl_exe,
            &dirs.data.join("pg"),
            &[
                "start",
                "-w",
                "-l",
                &dirs.logs.join("postgres.log").to_string_lossy(),
            ],
        )?;
        if !wait_tcp(POSTGRES_PORT, SERVICE_TIMEOUT) {
            return Err("PostgreSQL startet nicht (native/logs/postgres.log).".into());
        }
        let postgres_pid = fs::read_to_string(dirs.data.join("pg/postmaster.pid"))
            .ok()
            .and_then(|text| {
                text.lines()
                    .next()
                    .and_then(|line| line.trim().parse().ok())
            })
            .unwrap_or(0);
        if postgres_pid > 0 {
            state.processes.insert(
                "postgres".into(),
                ProcessInfo {
                    pid: postgres_pid,
                    exe: "postgres.exe".into(),
                },
            );
            write_state(&data_dir, &state)?;
        }
        ensure_database(&manifest, &dirs, &values)?;
        progress("migrate", "Wende Datenbank-Migrationen an …", 25);
        run_migrations(&manifest, &dirs, &env, &data_dir)?;

        progress("garnet", "Starte Garnet …", 35);
        let garnet = component_exe(&dirs.bin, &manifest, "garnet", "GarnetServer")?;
        spawn_service(
            &data_dir,
            "garnet",
            &garnet,
            &[
                "--port".into(),
                GARNET_PORT.to_string(),
                "--bind".into(),
                "127.0.0.1".into(),
                "--memory".into(),
                "1g".into(),
                "--lua".into(),
                "--lua-transaction-mode".into(),
                "--checkpointdir".into(),
                dirs.data.join("garnet").to_string_lossy().to_string(),
            ],
            &data_dir,
            None,
            &mut state,
        )?;
        if !wait_tcp(GARNET_PORT, SERVICE_TIMEOUT) {
            return Err("Garnet startet nicht (native/logs/garnet.log).".into());
        }

        progress("seaweedfs", "Starte SeaweedFS …", 50);
        let weed = component_exe(&dirs.bin, &manifest, "seaweedfs", "weed")?;
        spawn_service(
            &data_dir,
            "seaweedfs",
            &weed,
            &[
                "server".into(),
                format!("-dir={}", dirs.data.join("seaweed").to_string_lossy()),
                "-ip=127.0.0.1".into(),
                format!("-master.port={SEAWEED_MASTER_PORT}"),
                format!("-volume.port={SEAWEED_VOLUME_PORT}"),
                format!("-filer.port={SEAWEED_FILER_PORT}"),
                "-s3".into(),
                format!("-s3.port={S3_PORT}"),
                format!(
                    "-s3.config={}",
                    dirs.config.join("s3.json").to_string_lossy()
                ),
            ],
            &data_dir,
            None,
            &mut state,
        )?;
        if !wait_tcp(S3_PORT, SERVICE_TIMEOUT) {
            return Err("SeaweedFS-S3 startet nicht (native/logs/seaweedfs.log).".into());
        }
        create_bucket(&values)?;

        progress("livekit", "Starte LiveKit …", 65);
        let livekit = component_exe(&dirs.bin, &manifest, "livekit", "livekit-server")?;
        spawn_service(
            &data_dir,
            "livekit",
            &livekit,
            &[
                "--config".into(),
                dirs.config
                    .join("livekit.yaml")
                    .to_string_lossy()
                    .to_string(),
            ],
            &data_dir,
            None,
            &mut state,
        )?;
        if !wait_tcp(LIVEKIT_PORT, SERVICE_TIMEOUT) {
            return Err("LiveKit startet nicht (native/logs/livekit.log).".into());
        }

        progress("api", "Starte API …", 75);
        let node = component_exe(&dirs.bin, &manifest, "node", "node")?;
        let runtime = data_dir.join("api-runtime");
        spawn_service(
            &data_dir,
            "api",
            &node,
            &["dist/index.js".into()],
            &runtime,
            Some(&env),
            &mut state,
        )?;
        if !wait_http(
            &format!("http://127.0.0.1:{API_PORT}/healthz"),
            false,
            READY_TIMEOUT,
        ) {
            return Err("API wird nicht bereit (native/logs/api.log).".into());
        }

        progress("caddy", "Starte Caddy …", 90);
        let caddy = component_exe(&dirs.bin, &manifest, "caddy", "caddy")?;
        spawn_service(
            &data_dir,
            "caddy",
            &caddy,
            &[
                "run".into(),
                "--config".into(),
                dirs.config.join("Caddyfile").to_string_lossy().to_string(),
            ],
            &data_dir,
            None,
            &mut state,
        )?;
        if !wait_tcp_at(caddy_probe_addr(config), SERVICE_TIMEOUT) {
            return Err("Caddy startet nicht (native/logs/caddy.log).".into());
        }
        let ready_url = health_url(config, "/readyz");
        if !wait_http(&ready_url, crate::ops::insecure(config), READY_TIMEOUT) {
            let last_log = log_tail(&data_dir, "caddy", 1);
            return Err(format!(
                "Healthcheck {ready_url} fehlgeschlagen nach {}s (letzte Caddy-Logzeile: {}).",
                READY_TIMEOUT.as_secs(),
                if last_log.trim().is_empty() {
                    "keine Ausgabe"
                } else {
                    last_log.trim()
                }
            ));
        }
        progress("done", "Native-Stack ist bereit.", 100);
        Ok(())
    })();

    if let Err(error) = result {
        let logs = ["api", "caddy", "livekit", "seaweedfs", "garnet", "postgres"]
            .iter()
            .map(|name| format!("--- {name} ---\n{}", log_tail(&data_dir, name, 15)))
            .collect::<Vec<_>>()
            .join("\n");
        let _ = stop_internal(config, Some(&manifest));
        return Err(format!("{error}\n{logs}"));
    }
    Ok(NativeStartResult {
        warnings: start_warnings(firewall_active),
    })
}

pub fn stop(config: &ServerConfig, bundle_dir: &Path) -> Result<(), String> {
    let data_dir = crate::ops::data_dir(config);
    let manifest = load_manifest(bundle_dir, &data_dir).ok();
    stop_internal(config, manifest.as_ref())
}

pub fn restart(
    config: &ServerConfig,
    bundle_dir: &Path,
    progress: &dyn Fn(&str, &str, u8),
    allow_without_firewall: bool,
) -> Result<(), String> {
    stop(config, bundle_dir)?;
    start_with(config, bundle_dir, progress, allow_without_firewall).map(|_| ())
}

fn http_ok(url: &str, insecure: bool) -> bool {
    crate::http::get_ok_timeout(url, insecure, HEALTH_TIMEOUT).is_ok()
}

/// Test-Spy: zählt vollständige Status-Ermittlungen (netstat/HTTP/psql), damit
/// ein Test beweisen kann, dass der Stop-Pfad keinen Status auslöst.
#[cfg(test)]
pub(crate) static STATUS_CALLS: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);

pub fn status(config: &ServerConfig, bundle_dir: &Path) -> NativeStatus {
    #[cfg(test)]
    STATUS_CALLS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let data_dir = crate::ops::data_dir(config);
    let state = read_state(&data_dir);
    let manifest = load_manifest(bundle_dir, &data_dir).ok();
    let listening = listening_ports();
    let pg_ready = listening.contains(&POSTGRES_PORT)
        && manifest
            .as_ref()
            .and_then(|manifest| {
                component_exe(&dirs(&data_dir).bin, manifest, "postgres", "pg_isready").ok()
            })
            .map(|pg_isready| {
                let mut command = Command::new(pg_isready);
                command.args(["-h", "127.0.0.1", "-p", &POSTGRES_PORT.to_string()]);
                crate::winproc::status_timeout(command, HEALTH_TIMEOUT)
                    .map(|status| status.success())
                    .unwrap_or(false)
            })
            .unwrap_or(false);

    let api_health = listening.contains(&API_PORT)
        && http_ok(&format!("http://127.0.0.1:{API_PORT}/healthz"), false);
    let caddy_health = listening.contains(&caddy_port(config))
        && http_ok(
            &health_url(config, "/healthz"),
            crate::ops::insecure(config),
        );
    let specs: [(&str, bool); 6] = [
        ("postgres", pg_ready),
        ("garnet", listening.contains(&GARNET_PORT)),
        ("seaweedfs", listening.contains(&S3_PORT)),
        ("livekit", listening.contains(&LIVEKIT_PORT)),
        ("api", api_health),
        ("caddy", caddy_health),
    ];
    let mut services = Vec::new();
    for (name, healthy) in specs {
        let process = state.processes.get(name);
        let running = healthy;
        services.push(NativeServiceStatus {
            name: name.into(),
            state: if running { "running" } else { "exited" }.into(),
            health: if healthy {
                "healthy"
            } else if running {
                "starting"
            } else {
                "none"
            }
            .into(),
            pid: process.map(|process| process.pid),
        });
    }
    NativeStatus {
        running: services.iter().all(|service| service.state == "running"),
        services,
        firewall_active: crate::firewall::native_active(config),
        web_url: web_url(config),
    }
}

pub fn is_running(config: &ServerConfig) -> bool {
    stack_ports_open(config)
}

pub fn probe(config: &ServerConfig, bundle_dir: &Path) -> NativeProbe {
    let data_dir = crate::ops::data_dir(config);
    let manifest = load_manifest(bundle_dir, &data_dir).ok();
    let dirs = dirs(&data_dir);
    let binaries_installed = manifest
        .as_ref()
        .map(|manifest| {
            manifest
                .components
                .iter()
                .all(|component| component_installed(&dirs.bin, component))
        })
        .unwrap_or(false);
    let components = manifest
        .as_ref()
        .map(|manifest| component_statuses(&dirs.bin, manifest))
        .unwrap_or_default();
    let running = is_running(config);
    let ports = config.effective_ports();
    let (http_label, http_port) = if config.native_is_local() {
        ("http", HTTP_PORT)
    } else {
        ("https", ports.https)
    };
    NativeProbe {
        supported: cfg!(windows) && cfg!(target_arch = "x86_64"),
        binaries_installed,
        running,
        firewall_active: crate::firewall::native_active(config),
        components,
        web_url: web_url(config),
        ports: [
            (http_label, http_port),
            ("api", API_PORT),
            ("postgres", POSTGRES_PORT),
            ("garnet", GARNET_PORT),
            ("seaweedfsS3", S3_PORT),
            ("livekit", LIVEKIT_PORT),
        ]
        .into_iter()
        .map(|(name, port)| (name.to_string(), port))
        .collect(),
    }
}

pub fn logs(config: &ServerConfig, service: &str, lines: u32) -> Result<Vec<String>, String> {
    let data_dir = crate::ops::data_dir(config);
    if ![
        "postgres",
        "garnet",
        "seaweedfs",
        "livekit",
        "api",
        "caddy",
        "web",
        "migrate",
    ]
    .contains(&service)
    {
        return Err("Unbekannter Native-Service.".into());
    }
    let file = match service {
        "postgres" => dirs(&data_dir).logs.join("postgres.log"),
        "web" => dirs(&data_dir).logs.join("caddy.log"),
        other => dirs(&data_dir).logs.join(format!("{other}.log")),
    };
    if !file.is_file() {
        return Ok(Vec::new());
    }
    Ok(read_tail(&file, lines.clamp(1, 2_000) as usize))
}

pub fn status_services(
    config: &ServerConfig,
    bundle_dir: &Path,
) -> Vec<crate::model::ServiceStatus> {
    let status = status(config, bundle_dir);
    status
        .services
        .into_iter()
        .map(|service| crate::model::ServiceStatus {
            name: service.name,
            state: match service.state.as_str() {
                "running" => crate::model::ServiceState::Running,
                "starting" => crate::model::ServiceState::Starting,
                "exited" => crate::model::ServiceState::Exited,
                _ => crate::model::ServiceState::Unknown,
            },
            health: match service.health.as_str() {
                "healthy" => crate::model::ServiceHealth::Healthy,
                "unhealthy" => crate::model::ServiceHealth::Unhealthy,
                "starting" => crate::model::ServiceHealth::Starting,
                _ => crate::model::ServiceHealth::None,
            },
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MANIFEST: &str = include_str!("../../../../infra/manager/native-manifest.json");

    fn component(name: &str) -> NativeComponent {
        let manifest: NativeManifest = serde_json::from_str(MANIFEST).unwrap();
        manifest
            .components
            .into_iter()
            .find(|component| component.name == name)
            .unwrap()
    }

    #[test]
    fn hmac_matches_rfc4231_vector() {
        let digest = hmac_sha256(&[0x0b; 20], b"Hi There");
        assert_eq!(
            hex(&digest),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn start_warns_only_without_firewall_rules() {
        assert_eq!(start_warnings(true), Vec::<String>::new());
        let warnings = start_warnings(false);
        assert_eq!(warnings, vec![RTC_FIREWALL_WARNING.to_string()]);
        assert!(warnings[0].contains("17881/TCP"));
        assert!(warnings[0].contains("UAC"));
    }

    #[test]
    fn firewall_state_is_serialized_camel_case() {
        let probe = NativeProbe {
            supported: true,
            binaries_installed: true,
            running: false,
            ports: BTreeMap::new(),
            firewall_active: false,
            components: Vec::new(),
            web_url: "http://127.0.0.1:18080".into(),
        };
        let value = serde_json::to_value(&probe).unwrap();
        assert_eq!(value.get("firewallActive"), Some(&serde_json::json!(false)));
        let status = NativeStatus {
            running: false,
            services: Vec::new(),
            firewall_active: true,
            web_url: "http://127.0.0.1:18080".into(),
        };
        let value = serde_json::to_value(&status).unwrap();
        assert_eq!(value.get("firewallActive"), Some(&serde_json::json!(true)));
        let result = NativeStartResult {
            warnings: start_warnings(false),
        };
        assert_eq!(
            serde_json::to_value(&result).unwrap().get("warnings"),
            Some(&serde_json::json!([RTC_FIREWALL_WARNING]))
        );
    }

    #[test]
    fn probe_components_report_installed_and_versions() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-components-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let manifest: NativeManifest = serde_json::from_str(MANIFEST).unwrap();
        let node = component("node");
        let target = component_dir(&dir, &node);
        std::fs::create_dir_all(&target).unwrap();
        for relative in node.executables.values() {
            let path = target.join(relative);
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
            std::fs::write(path, b"x").unwrap();
        }
        std::fs::write(marker_path(&target), marker_hash(&node)).unwrap();

        let statuses = component_statuses(&dir, &manifest);
        assert_eq!(statuses.len(), 6);
        let status = statuses
            .iter()
            .find(|status| status.name == "node")
            .unwrap();
        assert!(status.installed);
        assert_eq!(status.version, node.version);
        assert!(statuses
            .iter()
            .filter(|status| status.name != "node")
            .all(|status| !status.installed));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn api_env_sets_only_nexus_manager_token() {
        let cfg = ServerConfig {
            mode: crate::model::Mode::Native,
            domain: None,
            acme_email: None,
            lan_host: None,
            tailscale: None,
            native: Default::default(),
            ports: crate::model::PortConfig {
                http: HTTP_PORT,
                https: 18443,
            },
            registration_open: true,
            livekit: crate::model::LivekitConfig { enabled: true },
            data_dir: r"C:\Nexus".into(),
        };
        let mut values = BTreeMap::new();
        values.insert(secrets::POSTGRES_PASSWORD.into(), "pg".into());
        values.insert(secrets::MANAGER_TOKEN.into(), "token-123".into());
        let env = api_env(&cfg, Path::new(r"C:\Nexus"), &values).unwrap();
        assert_eq!(
            env.get("NEXUS_MANAGER_TOKEN").map(String::as_str),
            Some("token-123")
        );
        assert!(!env.contains_key("MANAGER_TOKEN"));
        assert!(!env.contains_key("S3_PUBLIC_ENDPOINT"));

        let mut missing = BTreeMap::new();
        missing.insert(secrets::POSTGRES_PASSWORD.into(), "pg".into());
        assert!(api_env(&cfg, Path::new(r"C:\Nexus"), &missing).is_err());
    }

    #[test]
    fn restart_uses_passed_firewall_permission() {
        // Signatur-Check: Restart reicht den übergebenen Wert an den Start
        // weiter (statt ihn wie zuvor hart auf `true` zu setzen).
        let restart: fn(&ServerConfig, &Path, &dyn Fn(&str, &str, u8), bool) -> Result<(), String> =
            restart;
        let _ = restart;
    }

    #[cfg(windows)]
    #[test]
    fn ensure_layout_hardens_data_and_logs_once() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-acl-layout-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(dir.join("native/data/sub")).unwrap();
        std::fs::write(dir.join("native/data/sub/probe.txt"), b"secret").unwrap();
        let config = ServerConfig {
            mode: crate::model::Mode::Native,
            domain: None,
            acme_email: None,
            lan_host: None,
            tailscale: None,
            native: Default::default(),
            ports: crate::model::PortConfig {
                http: HTTP_PORT,
                https: 18443,
            },
            registration_open: true,
            livekit: crate::model::LivekitConfig { enabled: true },
            data_dir: dir.to_string_lossy().to_string(),
        };
        let bundle = dir.join("bundle");
        ensure_layout(&config, &bundle).unwrap();

        let data_marker = dir.join("native/data").join(secrets::ACL_MARKER_FILE);
        let logs_marker = dir.join("native/logs").join(secrets::ACL_MARKER_FILE);
        assert!(data_marker.is_file(), "data-Marker fehlt");
        assert!(logs_marker.is_file(), "logs-Marker fehlt");
        let data_time = std::fs::metadata(&data_marker).unwrap().modified().unwrap();
        let logs_time = std::fs::metadata(&logs_marker).unwrap().modified().unwrap();

        // Zweiter Lauf (Start/Configure): keine erneute Rekursion, Dateien lesbar.
        ensure_layout(&config, &bundle).unwrap();
        assert_eq!(
            data_time,
            std::fs::metadata(&data_marker).unwrap().modified().unwrap(),
            "zweiter Lauf hat data erneut gehärtet"
        );
        assert_eq!(
            logs_time,
            std::fs::metadata(&logs_marker).unwrap().modified().unwrap(),
            "zweiter Lauf hat logs erneut gehärtet"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("native/data/sub/probe.txt")).unwrap(),
            "secret"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn firewall_gate_requires_rules_or_explicit_permission() {
        assert!(firewall_gate(false, false).is_err());
        assert_eq!(
            firewall_gate(false, false).unwrap_err(),
            FIREWALL_GATE_MESSAGE
        );
        assert!(firewall_gate(false, true).is_ok());
        assert!(firewall_gate(true, false).is_ok());
        assert!(firewall_gate(true, true).is_ok());
    }

    #[test]
    fn stop_is_bounded_and_probe_status_stay_fast() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-stop-harness-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(dir.join("native")).unwrap();
        // Der Dummy muss aus `<dataDir>/native/bin/**` laufen; nur solche
        // Prozesse darf `nativeStop` beenden (Reuse-Schutz für fremde PIDs).
        let bin = dir.join("native/bin/test");
        std::fs::create_dir_all(&bin).unwrap();
        let ping = bin.join("ping.exe");
        let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        std::fs::copy(
            std::path::Path::new(&system_root).join("System32/ping.exe"),
            &ping,
        )
        .unwrap();
        let mut child = Command::new(&ping)
            .args(["-n", "60", "127.0.0.1"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut state = StateFile::default();
        state.processes.insert(
            "caddy".into(),
            ProcessInfo {
                pid: child.id(),
                exe: "ping.exe".into(),
            },
        );
        write_state(&dir, &state).unwrap();

        let config = ServerConfig {
            mode: crate::model::Mode::Native,
            domain: None,
            acme_email: None,
            lan_host: None,
            tailscale: None,
            native: Default::default(),
            ports: crate::model::PortConfig {
                http: 18080,
                https: 18443,
            },
            registration_open: true,
            livekit: crate::model::LivekitConfig { enabled: true },
            data_dir: dir.to_string_lossy().to_string(),
        };
        let bundle = dir.join("bundle");

        let status_calls_before = STATUS_CALLS.load(std::sync::atomic::Ordering::SeqCst);
        let started = Instant::now();
        stop(&config, &bundle).unwrap();
        let stop_time = started.elapsed();
        let status_calls_after = STATUS_CALLS.load(std::sync::atomic::Ordering::SeqCst);
        assert!(
            stop_time < Duration::from_secs(5),
            "Stop dauerte {stop_time:?}"
        );
        // Spy: der Stop-Pfad darf den teuren Status (netstat/HTTP/psql) nicht
        // ermitteln; das passiert nur asynchron bzw. auf Wunsch der UI.
        assert_eq!(
            status_calls_before, status_calls_after,
            "nativeStop hat den vollen Status ausgelöst"
        );
        assert!(
            child.try_wait().unwrap().is_some(),
            "Dummy-Prozess lebt noch"
        );

        let started = Instant::now();
        let _ = probe(&config, &bundle);
        let probe_time = started.elapsed();
        assert!(
            probe_time < Duration::from_secs(2),
            "probe dauerte {probe_time:?} (inkl. netsh-Programmregel-Scan)"
        );

        let started = Instant::now();
        let status = status(&config, &bundle);
        let status_time = started.elapsed();
        assert!(
            status_time < Duration::from_secs(2),
            "status dauerte {status_time:?} (inkl. netsh-Programmregel-Scan)"
        );
        assert!(!status.running);
        eprintln!("stop={stop_time:?} probe={probe_time:?} status={status_time:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stopped_event_payload_is_light() {
        let status_calls_before = STATUS_CALLS.load(std::sync::atomic::Ordering::SeqCst);
        let started = Instant::now();
        let status = stopped_status();
        let elapsed = started.elapsed();
        assert_eq!(
            status_calls_before,
            STATUS_CALLS.load(std::sync::atomic::Ordering::SeqCst),
            "stopped_status hat den vollen Status ausgelöst"
        );
        assert!(!status.running);
        assert!(status.services.is_empty());
        assert!(
            elapsed < Duration::from_millis(100),
            "stopped_status dauerte {elapsed:?}"
        );
        let value = serde_json::to_value(&status).unwrap();
        assert_eq!(value.get("running"), Some(&serde_json::json!(false)));
        assert_eq!(value.get("services"), Some(&serde_json::json!([])));
        assert!(
            value.to_string().len() < 120,
            "Event-Payload zu groß: {value}"
        );
    }

    #[test]
    fn bundled_manifest_is_valid_and_caddy_uses_sha512() {
        let manifest: NativeManifest = serde_json::from_str(MANIFEST).unwrap();
        validate_manifest(&manifest).unwrap();
        assert_eq!(manifest.components.len(), 6);
        let caddy = component("caddy");
        assert_eq!(caddy.sha512.as_deref().map(str::len), Some(128));
        assert!(caddy.sha256.is_none());
        for name in ["node", "postgres", "seaweedfs", "livekit", "garnet"] {
            assert_eq!(
                component(name).sha256.as_deref().map(str::len),
                Some(64),
                "{name}"
            );
        }
    }

    #[test]
    fn wrong_or_missing_hash_is_rejected() {
        let mut manifest: NativeManifest = serde_json::from_str(MANIFEST).unwrap();
        manifest.components[0].sha256 = Some("abc".into());
        assert!(validate_manifest(&manifest).is_err());
        manifest.components[0].sha256 = None;
        assert!(validate_manifest(&manifest).is_err());
    }

    #[test]
    fn manifest_rejects_unsafe_version_and_remove_paths() {
        let mut manifest: NativeManifest = serde_json::from_str(MANIFEST).unwrap();
        manifest.components[0].version = "../evil".into();
        assert!(validate_manifest(&manifest).is_err());
        manifest.components[0].version = "22.23.5".into();
        manifest.components[0].remove = vec!["../evil".into()];
        assert!(validate_manifest(&manifest).is_err());
        manifest.components[0].remove = vec!["C:/evil".into()];
        assert!(validate_manifest(&manifest).is_err());
        manifest.components[0].remove = vec!["pgsql/pgAdmin 4".into()];
        assert!(validate_manifest(&manifest).is_ok());
    }

    #[test]
    fn verify_file_checks_sha256_and_sha512() {
        let dir = std::env::temp_dir().join(format!("nexus-native-hash-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("payload.bin");
        fs::write(&path, b"native-spike").unwrap();

        let mut sha256 = component("node");
        sha256.sha256 = Some(sha256_file(&path).unwrap());
        verify_file(&path, &sha256).unwrap();
        sha256.sha256 = Some("0".repeat(64));
        assert!(verify_file(&path, &sha256).is_err());

        let mut sha512 = component("caddy");
        sha512.sha512 = Some(sha512_file(&path).unwrap());
        verify_file(&path, &sha512).unwrap();
        sha512.sha512 = Some("0".repeat(128));
        assert!(verify_file(&path, &sha512).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn zip_traversal_is_rejected() {
        let dir = std::env::temp_dir().join(format!("nexus-native-zip-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let archive = dir.join("evil.zip");
        {
            let file = File::create(&archive).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            let options = zip::write::SimpleFileOptions::default();
            zip.start_file("../evil.txt", options).unwrap();
            zip.write_all(b"evil").unwrap();
            zip.finish().unwrap();
        }
        let target = dir.join("out");
        fs::create_dir_all(&target).unwrap();
        assert!(extract_zip(&archive, &target).is_err());
        assert!(!dir.join("evil.txt").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn health_urls_follow_the_native_network() {
        use crate::model::NativeNetwork;
        let local = native_cfg(NativeNetwork::Local);
        assert_eq!(
            health_url(&local, "/readyz"),
            "http://127.0.0.1:18080/readyz"
        );

        let mut lan = native_cfg(NativeNetwork::Lan);
        lan.native.lan_host = Some("192.168.1.10".into());
        lan.native.ports = Some(crate::model::PortConfig {
            http: 8080,
            https: 8443,
        });
        assert_eq!(
            health_url(&lan, "/healthz"),
            "https://192.168.1.10:8443/healthz"
        );
        assert!(!health_url(&lan, "/readyz").contains("127.0.0.1"));

        let mut tailscale = native_cfg(NativeNetwork::Tailscale);
        tailscale.native.tailscale = Some(crate::model::TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.64.0.5".into()),
            use_cert: Some(false),
            allow_non_tailscale_ip: false,
        });
        assert_eq!(
            health_url(&tailscale, "/readyz"),
            "https://server.tailnet.ts.net/readyz"
        );

        let mut public = native_cfg(NativeNetwork::Public);
        public.native.domain = Some("chat.example.com".into());
        public.native.acme_email = Some("admin@example.com".into());
        assert_eq!(
            health_url(&public, "/healthz"),
            "https://chat.example.com/healthz"
        );
    }

    #[test]
    fn caddy_probe_checks_configured_tailnet_ip() {
        use crate::model::{NativeNetwork, TailscaleConfig};
        let mut cfg = native_cfg(NativeNetwork::Tailscale);
        cfg.native.tailscale = Some(TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.64.0.10".into()),
            use_cert: Some(false),
            allow_non_tailscale_ip: false,
        });
        cfg.native.ports = Some(crate::model::PortConfig {
            http: 8080,
            https: 8443,
        });
        // Caddy bindet im Tailscale-Modus nur an die Tailnet-IPv4 (siehe
        // render_caddyfile) — genau diese Adresse muss der Probe prüfen.
        assert_eq!(caddy_probe_addr(&cfg).to_string(), "100.64.0.10:8443");
    }

    #[test]
    fn caddy_probe_checks_loopback_for_lan() {
        use crate::model::NativeNetwork;
        let mut cfg = native_cfg(NativeNetwork::Lan);
        cfg.native.lan_host = Some("192.168.1.10".into());
        cfg.native.ports = Some(crate::model::PortConfig {
            http: 8080,
            https: 8443,
        });
        // Caddy bindet 0.0.0.0; 127.0.0.1 erreicht den Listener weiterhin.
        assert_eq!(caddy_probe_addr(&cfg).to_string(), "127.0.0.1:8443");
    }

    #[test]
    fn caddy_probe_checks_http_port_for_local() {
        use crate::model::NativeNetwork;
        let cfg = native_cfg(NativeNetwork::Local);
        assert_eq!(
            caddy_probe_addr(&cfg).to_string(),
            format!("127.0.0.1:{HTTP_PORT}")
        );
        assert_eq!(caddy_probe_addr(&cfg).to_string(), "127.0.0.1:18080");
    }

    #[test]
    fn caddy_probe_falls_back_to_loopback_without_tailnet_ip() {
        use crate::model::{NativeNetwork, TailscaleConfig};
        let mut cfg = native_cfg(NativeNetwork::Tailscale);
        cfg.native.tailscale = Some(TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: None,
            use_cert: Some(false),
            allow_non_tailscale_ip: false,
        });
        cfg.native.ports = Some(crate::model::PortConfig {
            http: 8080,
            https: 8443,
        });
        // Ohne ermittelbare IPv4 bleibt der bisherige Loopback-Pfad; die
        // Auflösung wird injiziert, damit der Test unabhängig von einem auf dem
        // Build-Rechner laufenden Tailscale ist.
        assert_eq!(
            caddy_probe_addr_with(&cfg, || None).to_string(),
            "127.0.0.1:8443"
        );
        // Ermittelte (nicht konfigurierte) IPv4 wird ebenfalls genutzt.
        assert_eq!(
            caddy_probe_addr_with(&cfg, || Some("100.64.0.10".into())).to_string(),
            "100.64.0.10:8443"
        );
    }

    #[test]
    fn native_config_files_use_loopback_and_fixed_ports() {
        let cfg = ServerConfig {
            mode: crate::model::Mode::Native,
            domain: None,
            acme_email: None,
            lan_host: None,
            tailscale: None,
            native: Default::default(),
            ports: crate::model::PortConfig {
                http: HTTP_PORT,
                https: 18443,
            },
            registration_open: true,
            livekit: crate::model::LivekitConfig { enabled: true },
            data_dir: r"C:\Nexus".into(),
        };
        let caddy = render_caddyfile(&cfg, Path::new(r"C:\Nexus")).unwrap();
        assert!(caddy.contains("http://127.0.0.1:18080"));
        assert!(caddy.contains("bind 127.0.0.1"));
        assert!(caddy.contains("reverse_proxy 127.0.0.1:18082"));
        assert!(caddy.contains("reverse_proxy 127.0.0.1:17880"));
        assert!(caddy.contains("handle /nexus-files/*"));
        assert!(caddy.contains("reverse_proxy 127.0.0.1:19000"));
        assert!(caddy.contains("auto_https off"));
        assert!(caddy.contains("Content-Security-Policy"));
        assert!(caddy.contains("connect-src 'self' ws: wss: http://127.0.0.1:19000"));
        assert!(caddy.contains(r#"root * "C:/Nexus/apps/web""#));
        assert!(!caddy.contains("0.0.0.0"));

        let mut values = BTreeMap::new();
        values.insert(secrets::LIVEKIT_KEY.into(), "key".into());
        values.insert(secrets::LIVEKIT_SECRET.into(), "secret".into());
        values.insert(secrets::S3_ACCESS_KEY.into(), "access".into());
        values.insert(secrets::S3_SECRET_KEY.into(), "s3secret".into());
        let livekit = render_livekit(&cfg, &values).unwrap();
        assert!(livekit.contains("port: 17880"));
        assert!(livekit.contains("bind_addresses:"));
        assert!(livekit.contains("- 127.0.0.1/32"));
        assert!(livekit.contains("tcp_port: 17881"));
        assert!(livekit.contains("node_ip: 127.0.0.1"));
        assert!(livekit.contains("enable_loopback_candidate: true"));
        assert!(livekit.contains("ips:"));
        assert!(livekit.contains("51000"));
        assert!(livekit.contains("\"key\": \"secret\""));
        // Local bleibt ohne TURN (nur Tailscale braucht das Relay).
        assert!(!livekit.contains("turn:"));
        let s3 = render_s3(&values).unwrap();
        assert!(s3.contains("\"accessKey\": \"access\""));
        assert!(s3.contains("\"secretKey\": \"s3secret\""));
    }

    fn native_cfg(network: crate::model::NativeNetwork) -> ServerConfig {
        let mut cfg = ServerConfig {
            mode: crate::model::Mode::Native,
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
            data_dir: r"C:\Nexus".into(),
        };
        cfg.native.network = network;
        cfg
    }

    fn livekit_values() -> BTreeMap<String, String> {
        let mut values = BTreeMap::new();
        values.insert(secrets::LIVEKIT_KEY.into(), "key".into());
        values.insert(secrets::LIVEKIT_SECRET.into(), "secret".into());
        values
    }

    #[test]
    fn lan_renders_https_all_interfaces_and_lan_node_ip() {
        use crate::model::NativeNetwork;
        let mut cfg = native_cfg(NativeNetwork::Lan);
        cfg.native.lan_host = Some("192.168.1.10".into());
        cfg.native.ports = Some(crate::model::PortConfig {
            http: 8080,
            https: 8443,
        });
        let caddy = render_caddyfile(&cfg, Path::new(r"C:\Nexus")).unwrap();
        assert!(caddy.contains("https://192.168.1.10:8443 {"));
        assert!(caddy.contains("bind 0.0.0.0"));
        assert!(caddy.contains("tls internal"));
        assert!(caddy.contains("Strict-Transport-Security"));
        assert!(caddy.contains("auto_https disable_redirects"));
        assert!(!caddy.contains("auto_https off"));
        assert!(!caddy.contains("http://127.0.0.1:18080"));
        let livekit = render_livekit(&cfg, &livekit_values()).unwrap();
        assert!(livekit.contains("node_ip: 192.168.1.10"));
        assert!(livekit.contains("use_external_ip: false"));
        assert!(livekit.contains("- 192.168.1.10/32"));
        assert!(!livekit.contains("turn:"));
    }

    #[test]
    fn caddyfile_sets_manifest_content_type_once_for_all_native_networks() {
        use crate::model::{NativeNetwork, TailscaleConfig};
        let expected = "header /manifest.webmanifest Content-Type \"application/manifest+json\"";

        let mut configs = vec![native_cfg(NativeNetwork::Local)];

        let mut lan = native_cfg(NativeNetwork::Lan);
        lan.native.lan_host = Some("192.168.1.10".into());
        configs.push(lan);

        let mut tailscale = native_cfg(NativeNetwork::Tailscale);
        tailscale.native.tailscale = Some(TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.64.0.5".into()),
            use_cert: Some(false),
            allow_non_tailscale_ip: false,
        });
        configs.push(tailscale);

        let mut public = native_cfg(NativeNetwork::Public);
        public.native.domain = Some("chat.example.com".into());
        public.native.acme_email = Some("admin@example.com".into());
        configs.push(public);

        for cfg in configs {
            let caddy = render_caddyfile(&cfg, Path::new(r"C:\Nexus")).unwrap();
            assert_eq!(
                caddy.matches(expected).count(),
                1,
                "Netz {:?}",
                cfg.native_network()
            );
        }
    }

    #[test]
    fn tailscale_renders_tailnet_bind_and_node_ip_without_lan() {
        use crate::model::{NativeNetwork, TailscaleConfig};
        let mut cfg = native_cfg(NativeNetwork::Tailscale);
        cfg.native.tailscale = Some(TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.64.0.5".into()),
            use_cert: Some(false),
            allow_non_tailscale_ip: false,
        });
        let caddy = render_caddyfile(&cfg, Path::new(r"C:\Nexus")).unwrap();
        assert!(caddy.contains("https://server.tailnet.ts.net {"));
        assert!(caddy.contains("bind 100.64.0.5"));
        assert!(caddy.contains("tls internal"));
        // Ohne LAN bleibt das bisherige Verhalten: node_ip = Tailnet.
        let livekit = render_livekit_with_lan(&cfg, &livekit_values(), None).unwrap();
        assert!(livekit.contains("node_ip: 100.64.0.5"));
        assert!(livekit.contains("- 100.64.0.5/32"));
        assert!(livekit.contains("use_external_ip: false"));
        // Tailnet bekommt das eingebettete TURN (UDP; ohne Cert kein TLS).
        assert!(livekit.contains("turn:\n  enabled: true\n"));
        assert!(livekit.contains("  domain: server.tailnet.ts.net\n"));
        assert!(livekit.contains("  udp_port: 3478\n"));
        assert!(!livekit.contains("tls_port:"));
        assert!(!caddy.contains("0.0.0.0"));
    }

    #[test]
    fn livekit_lan_ipv4_prefers_parseable_lan_host() {
        use crate::model::NativeNetwork;
        let mut cfg = native_cfg(NativeNetwork::Tailscale);
        cfg.native.lan_host = Some(" 192.168.1.10 ".into());
        assert_eq!(livekit_lan_ipv4(&cfg).as_deref(), Some("192.168.1.10"));
        // Kein parsebares IPv4-lanHost: Host-Erkennung greift
        // (real_lan_ipv4, dann detect_lan_ipv4) - nie der Hostname selbst.
        cfg.native.lan_host = Some("localhost".into());
        assert_ne!(livekit_lan_ipv4(&cfg).as_deref(), Some("localhost"));
    }

    #[test]
    fn tailscale_with_lan_offers_both_candidates_without_node_ip() {
        use crate::model::{NativeNetwork, TailscaleConfig};
        let mut cfg = native_cfg(NativeNetwork::Tailscale);
        cfg.native.tailscale = Some(TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.64.0.10".into()),
            use_cert: Some(false),
            allow_non_tailscale_ip: false,
        });
        let livekit =
            render_livekit_with_lan(&cfg, &livekit_values(), Some("192.168.1.163")).unwrap();
        // Kein node_ip, damit LiveKit auf allen Interfaces bindet.
        assert!(!livekit.contains("node_ip:"));
        assert!(livekit.contains("  ips:\n    includes:\n"));
        assert!(livekit.contains("      - 100.64.0.10/32\n"));
        assert!(livekit.contains("      - 192.168.1.163/32\n"));
        assert!(livekit.contains("use_external_ip: false"));
        assert!(livekit.contains("enable_loopback_candidate: true"));
        // TURN bleibt für Tailnet-Clients aktiv.
        assert!(livekit.contains("turn:\n  enabled: true\n"));
        assert!(livekit.contains("  domain: server.tailnet.ts.net\n"));
        assert!(livekit.contains("  udp_port: 3478\n"));
    }

    #[test]
    fn tailscale_renders_turn_relay_without_cert() {
        use crate::model::{NativeNetwork, TailscaleConfig};
        let dir =
            std::env::temp_dir().join(format!("nexus-native-turn-plain-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let mut cfg = native_cfg(NativeNetwork::Tailscale);
        cfg.data_dir = dir.to_string_lossy().to_string();
        cfg.native.tailscale = Some(TailscaleConfig {
            host: Some("chat.example.com".into()),
            ip: Some("100.64.0.10".into()),
            use_cert: Some(true),
            allow_non_tailscale_ip: false,
        });
        let livekit = render_livekit(&cfg, &livekit_values()).unwrap();
        assert!(livekit.contains("turn:\n  enabled: true\n"));
        assert!(livekit.contains("  domain: chat.example.com\n"));
        assert!(livekit.contains("  udp_port: 3478\n"));
        assert!(livekit.contains("  relay_range_start: 50101\n  relay_range_end: 50200\n"));
        assert!(livekit.contains("  ttl_seconds: 300\n"));
        // Ohne Zertifikatsdateien nur UDP-TURN, kein TURN/TLS.
        assert!(!livekit.contains("tls_port:"));
        assert!(!livekit.contains("cert_file:"));
        assert!(!livekit.contains("key_file:"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tailscale_renders_turn_tls_with_cert() {
        use crate::model::{NativeNetwork, TailscaleConfig};
        let dir =
            std::env::temp_dir().join(format!("nexus-native-turn-cert-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let certs = dir.join("certs");
        fs::create_dir_all(&certs).unwrap();
        fs::write(certs.join("cert.pem"), "cert").unwrap();
        fs::write(certs.join("key.pem"), "key").unwrap();
        let mut cfg = native_cfg(NativeNetwork::Tailscale);
        cfg.data_dir = dir.to_string_lossy().to_string();
        cfg.native.tailscale = Some(TailscaleConfig {
            host: Some("chat.example.com".into()),
            ip: Some("100.64.0.10".into()),
            use_cert: Some(true),
            allow_non_tailscale_ip: false,
        });
        let livekit = render_livekit(&cfg, &livekit_values()).unwrap();
        assert!(livekit.contains("turn:\n  enabled: true\n"));
        assert!(livekit.contains("  udp_port: 3478\n"));
        assert!(livekit.contains("  tls_port: 443\n"));
        assert_eq!(LIVEKIT_TURN_TLS_PORT, 443);
        let root = dir.to_string_lossy().replace('\\', "/");
        assert!(livekit.contains(&format!("  cert_file: {root}/certs/cert.pem\n")));
        assert!(livekit.contains(&format!("  key_file: {root}/certs/key.pem\n")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn public_renders_acme_and_external_ip() {
        use crate::model::NativeNetwork;
        let mut cfg = native_cfg(NativeNetwork::Public);
        cfg.native.domain = Some("chat.example.com".into());
        cfg.native.acme_email = Some("admin@example.com".into());
        let caddy = render_caddyfile(&cfg, Path::new(r"C:\Nexus")).unwrap();
        assert!(caddy.contains("https://chat.example.com {"));
        assert!(caddy.contains("email admin@example.com"));
        assert!(caddy.contains("bind 0.0.0.0"));
        assert!(!caddy.contains("tls internal"));
        assert!(!caddy.contains("auto_https off"));
        let livekit = render_livekit(&cfg, &livekit_values()).unwrap();
        assert!(livekit.contains("use_external_ip: true"));
        assert!(!livekit.contains("node_ip:"));
        assert!(!livekit.contains("includes:"));
        // Public nutzt die Docker-Config; kein TURN im nativen Render.
        assert!(!livekit.contains("turn:"));
    }

    #[test]
    fn native_api_env_uses_https_cookie_and_trust_proxy() {
        use crate::model::NativeNetwork;
        let mut cfg = native_cfg(NativeNetwork::Lan);
        cfg.native.lan_host = Some("192.168.1.10".into());
        cfg.native.ports = Some(crate::model::PortConfig {
            http: 8080,
            https: 8443,
        });
        let mut values = BTreeMap::new();
        values.insert(secrets::POSTGRES_PASSWORD.into(), "pg".into());
        values.insert(secrets::MANAGER_TOKEN.into(), "token".into());
        let env = api_env(&cfg, Path::new(r"C:\Nexus"), &values).unwrap();
        assert_eq!(
            env.get("PUBLIC_API_URL").map(String::as_str),
            Some("https://192.168.1.10:8443")
        );
        assert_eq!(
            env.get("SESSION_COOKIE_NAME").map(String::as_str),
            Some("__Host-nexus_refresh")
        );
        assert_eq!(
            env.get("SESSION_COOKIE_INSECURE").map(String::as_str),
            Some("false")
        );
        assert_eq!(env.get("TRUST_PROXY").map(String::as_str), Some("true"));
        assert_eq!(
            env.get("WEBAUTHN_RP_ID").map(String::as_str),
            Some("192.168.1.10")
        );
        assert_eq!(
            env.get("LIVEKIT_URL").map(String::as_str),
            Some("wss://192.168.1.10:8443")
        );
        assert_eq!(
            env.get("S3_PUBLIC_ENDPOINT").map(String::as_str),
            Some("https://192.168.1.10:8443")
        );
        assert_eq!(env.get("NODE_ENV").map(String::as_str), Some("production"));
    }

    #[test]
    fn start_and_stop_orders_are_exact_reverse() {
        let mut reversed = START_ORDER.to_vec();
        reversed.reverse();
        assert_eq!(
            START_ORDER,
            ["postgres", "garnet", "seaweedfs", "livekit", "api", "caddy"]
        );
        assert_eq!(STOP_ORDER, reversed);
    }

    #[test]
    fn component_installed_requires_marker_and_executable() {
        let base =
            std::env::temp_dir().join(format!("nexus-native-installed-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let component = component("node");
        let target = component_dir(&base, &component);
        fs::create_dir_all(target.join("node-v22.23.5-win-x64")).unwrap();
        assert!(!component_installed(&base, &component));
        fs::write(target.join("node-v22.23.5-win-x64/node.exe"), b"exe").unwrap();
        assert!(!component_installed(&base, &component));
        fs::write(marker_path(&target), marker_hash(&component)).unwrap();
        assert!(component_installed(&base, &component));
        fs::write(marker_path(&target), "falsch").unwrap();
        assert!(!component_installed(&base, &component));
        let _ = fs::remove_dir_all(&base);
    }
}
