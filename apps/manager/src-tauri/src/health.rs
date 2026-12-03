//! Systemzustand für das Manager-Dashboard.
//!
//! Alle Funktionen lesen ausschließlich (Zertifikat, Logs, Backups, Datenträger,
//! HTTP-Probe). Es werden keine Secrets, Schlüssel oder Zertifikatsinhalte
//! zurückgegeben oder geloggt. Schwellen und die Bewertung liegen bewusst in
//! der UI (`src/lib/health.ts`); dieses Modul liefert nur Messwerte.

use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::{DateTime, Local, NaiveDateTime, TimeZone, Utc};
use serde::Serialize;
use serde_json::Value;

use crate::config;
use crate::model::ServerConfig;

/// Ablage des verschlüsselten Off-site-Backups laut Runbook.
pub const OFFSITE_TARGET: &str = r"D:\Nexus-Backups";
const OFFSITE_LOG: &str = "offsite-backup.log";
const WATCHDOG_LOG: &str = "watchdog.log";
const WATCHDOG_RESTART: &str = "watchdog-last-restart.txt";
const DESKTOP_FLAG: &str = "Nexus-Server-Status.txt";
const OPENSSL_DEFAULT: &str = r"C:\Program Files\FireDaemon OpenSSL 3\bin\openssl.exe";
const BACKUP_PREFIX: &str = "native/backups";
const CERTS_SUBDIR: &str = "certs";
const READ_LIMIT: u64 = 512 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SystemHealth {
    pub checked_at: String,
    pub cert: CertHealth,
    pub tailscale: TailscaleHealth,
    pub local_backup: LocalBackupHealth,
    pub offsite_backup: OffsiteBackupHealth,
    pub disks: Vec<DiskHealth>,
    pub watchdog: WatchdogHealth,
    pub server: ServerHealth,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CertHealth {
    pub path: String,
    pub present: bool,
    pub days_remaining: Option<f64>,
    pub not_after: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleHealth {
    pub installed: bool,
    pub backend_state: Option<String>,
    pub ip: Option<String>,
    pub hostname: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalBackupHealth {
    pub root: String,
    pub present: bool,
    pub id: Option<String>,
    pub age_hours: Option<f64>,
    pub modified_at: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OffsiteBackupHealth {
    pub log_path: String,
    pub target: String,
    pub present: bool,
    pub file: Option<String>,
    pub ran_at: Option<String>,
    pub age_hours: Option<f64>,
    pub file_exists: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiskHealth {
    pub name: String,
    pub total_bytes: u64,
    pub free_bytes: u64,
    pub free_percent: f64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatchdogHealth {
    pub log_path: String,
    pub last_line: Option<String>,
    pub last_restart: Option<String>,
    pub desktop_flag: bool,
    pub flag_path: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ServerHealth {
    pub url: String,
    pub reachable: bool,
    pub status_code: Option<u16>,
    pub latency_ms: Option<u64>,
    pub error: Option<String>,
}

/// Liest den kompletten Systemzustand (nur lesend, ohne Admin).
pub fn snapshot(config: &ServerConfig) -> SystemHealth {
    let data_dir = crate::ops::data_dir(config);
    SystemHealth {
        checked_at: Utc::now().to_rfc3339(),
        cert: cert_health(&data_dir.join(CERTS_SUBDIR).join("cert.pem")),
        tailscale: tailscale_health(),
        local_backup: local_backup_health(&data_dir.join(BACKUP_PREFIX)),
        offsite_backup: offsite_health(&data_dir.join(OFFSITE_LOG), Path::new(OFFSITE_TARGET)),
        disks: vec![disk_health("C"), disk_health("D")],
        watchdog: watchdog_health(&data_dir),
        server: server_health(config),
    }
}

// ── TLS-Zertifikat ────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct CertExpiry {
    pub not_after: DateTime<Utc>,
    pub days_remaining: f64,
}

pub fn cert_health(path: &Path) -> CertHealth {
    let path_text = path.display().to_string();
    if !path.is_file() {
        return CertHealth {
            path: path_text,
            present: false,
            days_remaining: None,
            not_after: None,
            error: None,
        };
    }
    match read_cert_expiry(path, Utc::now()) {
        Ok(expiry) => CertHealth {
            path: path_text,
            present: true,
            days_remaining: Some(expiry.days_remaining),
            not_after: Some(expiry.not_after.to_rfc3339()),
            error: None,
        },
        Err(error) => CertHealth {
            path: path_text,
            present: true,
            days_remaining: None,
            not_after: None,
            error: Some(error),
        },
    }
}

/// PEM/DER zuerst in Rust; nur bei Fehlern `openssl.exe`, dann `certutil`.
fn read_cert_expiry(path: &Path, now: DateTime<Utc>) -> Result<CertExpiry, String> {
    let mut reasons = Vec::new();
    match fs::read_to_string(path) {
        Ok(text) => match parse_pem_expiry(&text, now) {
            Some(expiry) => return Ok(expiry),
            None => reasons.push("PEM/DER nicht lesbar".to_string()),
        },
        Err(error) => reasons.push(format!("Datei lesen: {error}")),
    }
    if let Some(expiry) = openssl_expiry(path, now) {
        return Ok(expiry);
    }
    reasons.push("openssl nicht verfügbar/fehlgeschlagen".to_string());
    if let Some(expiry) = certutil_expiry(path, now) {
        return Ok(expiry);
    }
    reasons.push("certutil nicht verfügbar/fehlgeschlagen".to_string());
    Err(format!(
        "Ablaufdatum konnte nicht ermittelt werden ({})",
        reasons.join("; ")
    ))
}

/// Parst das erste Zertifikat aus PEM-Text und liefert die Restlaufzeit.
pub fn parse_pem_expiry(text: &str, now: DateTime<Utc>) -> Option<CertExpiry> {
    let begin_marker = "-----BEGIN CERTIFICATE-----";
    let end_marker = "-----END CERTIFICATE-----";
    let begin = text.find(begin_marker)? + begin_marker.len();
    let body = &text[begin..];
    let end = body.find(end_marker)?;
    let encoded: String = body[..end].chars().filter(|c| !c.is_whitespace()).collect();
    let der = STANDARD.decode(encoded.as_bytes()).ok()?;
    parse_der_expiry(&der, now)
}

/// Minimaler X.509-Parser: findet `validity.notAfter` (keine neue Dependency).
pub fn parse_der_expiry(der: &[u8], now: DateTime<Utc>) -> Option<CertExpiry> {
    let (tag, certificate, _) = read_tlv(der, 0)?;
    if tag != 0x30 {
        return None;
    }
    let (tag, tbs, _) = read_tlv(certificate, 0)?;
    if tag != 0x30 {
        return None;
    }

    // TBSCertificate: optional [0] version, serialNumber, signature, issuer, validity.
    let (mut tag, _, mut pos) = read_tlv(tbs, 0)?;
    if tag == 0xA0 {
        let (next_tag, _, next_pos) = read_tlv(tbs, pos)?;
        tag = next_tag;
        pos = next_pos;
    }
    // serialNumber wurde bereits gelesen; jetzt signature und issuer überspringen.
    if tag != 0x02 {
        return None;
    }
    for _ in 0..2 {
        let (_, _, next) = read_tlv(tbs, pos)?;
        pos = next;
    }
    let (tag, validity, _) = read_tlv(tbs, pos)?;
    if tag != 0x30 {
        return None;
    }
    let (tag, not_before, next) = read_tlv(validity, 0)?;
    let _ = parse_asn1_time(tag, not_before)?;
    let (tag, not_after, _) = read_tlv(validity, next)?;
    let not_after = parse_asn1_time(tag, not_after)?;
    Some(CertExpiry {
        not_after,
        days_remaining: days_between(now, not_after),
    })
}

fn read_tlv(data: &[u8], pos: usize) -> Option<(u8, &[u8], usize)> {
    let tag = *data.get(pos)?;
    let first = *data.get(pos + 1)? as usize;
    let (length, header) = if first < 0x80 {
        (first, 2)
    } else {
        let count = first & 0x7f;
        if count == 0 || count > 4 {
            return None;
        }
        let mut length = 0usize;
        for index in 0..count {
            length = (length << 8) | *data.get(pos + 2 + index)? as usize;
        }
        (length, 2 + count)
    };
    let start = pos + header;
    let end = start.checked_add(length)?;
    let content = data.get(start..end)?;
    Some((tag, content, end))
}

fn parse_asn1_time(tag: u8, bytes: &[u8]) -> Option<DateTime<Utc>> {
    let text = std::str::from_utf8(bytes).ok()?.trim();
    let text = text.strip_suffix('Z').unwrap_or(text);
    let text = text.split('.').next().unwrap_or(text);
    match tag {
        0x17 => parse_utc_time(text),
        0x18 => parse_generalized_time(text),
        _ => None,
    }
}

fn parse_utc_time(text: &str) -> Option<DateTime<Utc>> {
    if text.len() < 10 || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let year: i32 = text[0..2].parse().ok()?;
    let year = if year >= 50 { 1900 + year } else { 2000 + year };
    let month: u32 = text[2..4].parse().ok()?;
    let day: u32 = text[4..6].parse().ok()?;
    let hour: u32 = text[6..8].parse().ok()?;
    let minute: u32 = text[8..10].parse().ok()?;
    let second: u32 = text.get(10..12).and_then(|v| v.parse().ok()).unwrap_or(0);
    naive_utc(year, month, day, hour, minute, second)
}

fn parse_generalized_time(text: &str) -> Option<DateTime<Utc>> {
    if text.len() < 12 || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let year: i32 = text[0..4].parse().ok()?;
    let month: u32 = text[4..6].parse().ok()?;
    let day: u32 = text[6..8].parse().ok()?;
    let hour: u32 = text[8..10].parse().ok()?;
    let minute: u32 = text[10..12].parse().ok()?;
    let second: u32 = text.get(12..14).and_then(|v| v.parse().ok()).unwrap_or(0);
    naive_utc(year, month, day, hour, minute, second)
}

fn naive_utc(
    year: i32,
    month: u32,
    day: u32,
    hour: u32,
    minute: u32,
    second: u32,
) -> Option<DateTime<Utc>> {
    let naive =
        chrono::NaiveDate::from_ymd_opt(year, month, day)?.and_hms_opt(hour, minute, second)?;
    Some(Utc.from_utc_datetime(&naive))
}

fn days_between(now: DateTime<Utc>, then: DateTime<Utc>) -> f64 {
    (then.timestamp() - now.timestamp()) as f64 / 86_400.0
}

fn openssl_executable() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("NEXUS_OPENSSL_EXE") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }
    let default = PathBuf::from(OPENSSL_DEFAULT);
    if default.is_file() {
        return Some(default);
    }
    let output = crate::winproc::output_within(
        "where",
        &["openssl"],
        Instant::now() + Duration::from_secs(2),
    )?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(PathBuf::from)
        .find(|path| path.is_file())
}

fn openssl_expiry(path: &Path, now: DateTime<Utc>) -> Option<CertExpiry> {
    let exe = openssl_executable()?;
    let path_text = path.to_string_lossy().to_string();
    let output = crate::winproc::output_path_within(
        &exe,
        &["x509", "-in", &path_text, "-noout", "-enddate"],
        Instant::now() + Duration::from_secs(3),
    )?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let value = text
        .lines()
        .find_map(|line| line.trim().strip_prefix("notAfter="))
        .unwrap_or("")
        .trim();
    let not_after = parse_openssl_date(value)?;
    Some(CertExpiry {
        not_after,
        days_remaining: days_between(now, not_after),
    })
}

fn parse_openssl_date(value: &str) -> Option<DateTime<Utc>> {
    let value = value.trim().trim_end_matches(" GMT").trim();
    let normalized = value.split_whitespace().collect::<Vec<_>>().join(" ");
    for format in ["%b %e %H:%M:%S %Y", "%b %d %H:%M:%S %Y"] {
        if let Ok(naive) = NaiveDateTime::parse_from_str(&normalized, format) {
            return Some(Utc.from_utc_datetime(&naive));
        }
    }
    None
}

fn certutil_expiry(path: &Path, now: DateTime<Utc>) -> Option<CertExpiry> {
    let path_text = path.to_string_lossy().to_string();
    let output = crate::winproc::output_within(
        "certutil",
        &["-dump", &path_text],
        Instant::now() + Duration::from_secs(3),
    )?;
    if !output.status.success() {
        return None;
    }
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    for line in text.lines() {
        let lower = line.to_lowercase();
        if !(lower.contains("notafter") || lower.contains("nicht nach")) {
            continue;
        }
        let value = line.split_once(':')?.1.trim();
        for format in [
            "%d.%m.%Y %H:%M:%S",
            "%d.%m.%Y %H:%M",
            "%m/%d/%Y %H:%M:%S",
            "%m/%d/%Y %H:%M",
            "%Y-%m-%d %H:%M:%S",
        ] {
            if let Ok(naive) = NaiveDateTime::parse_from_str(value, format) {
                let not_after = Utc.from_utc_datetime(&naive);
                return Some(CertExpiry {
                    not_after,
                    days_remaining: days_between(now, not_after),
                });
            }
        }
    }
    None
}

// ── Tailscale ─────────────────────────────────────────────────────────────

pub fn tailscale_health() -> TailscaleHealth {
    let Some(exe) = crate::tailscale::executable() else {
        return TailscaleHealth {
            installed: false,
            backend_state: None,
            ip: None,
            hostname: None,
            error: None,
        };
    };
    let output = crate::winproc::output_path_within(
        &exe,
        &["status", "--json"],
        Instant::now() + Duration::from_secs(3),
    );
    match output {
        Some(output) if output.status.success() => {
            parse_tailscale_json(&String::from_utf8_lossy(&output.stdout))
        }
        Some(_) => TailscaleHealth {
            installed: true,
            backend_state: None,
            ip: None,
            hostname: None,
            error: Some("tailscale status meldet einen Fehler (Anmeldung abgelaufen?)".into()),
        },
        None => TailscaleHealth {
            installed: true,
            backend_state: None,
            ip: None,
            hostname: None,
            error: Some("tailscale status antwortet nicht.".into()),
        },
    }
}

pub fn parse_tailscale_json(text: &str) -> TailscaleHealth {
    let value: Value = match serde_json::from_str(text) {
        Ok(value) => value,
        Err(_) => {
            return TailscaleHealth {
                installed: true,
                backend_state: None,
                ip: None,
                hostname: None,
                error: Some("Tailscale-Status ist nicht lesbar.".into()),
            }
        }
    };
    let backend_state = value
        .get("BackendState")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|state| !state.is_empty())
        .map(str::to_string);
    let me = value.get("Self");
    let hostname = me
        .and_then(|me| me.get("DNSName"))
        .and_then(Value::as_str)
        .map(|name| name.trim().trim_end_matches('.').to_string())
        .filter(|name| !name.is_empty());
    let ip = me
        .and_then(|me| me.get("TailscaleIPs"))
        .and_then(Value::as_array)
        .and_then(|ips| {
            ips.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .find(|ip| !ip.contains(':') && ip.parse::<std::net::Ipv4Addr>().is_ok())
                .map(str::to_string)
        });
    TailscaleHealth {
        installed: true,
        backend_state,
        ip,
        hostname,
        error: None,
    }
}

// ── Lokales Backup ────────────────────────────────────────────────────────

pub fn local_backup_health(root: &Path) -> LocalBackupHealth {
    let root_text = root.display().to_string();
    if !root.is_dir() {
        return LocalBackupHealth {
            root: root_text,
            present: false,
            id: None,
            age_hours: None,
            modified_at: None,
            error: None,
        };
    }
    let entries = match backup_entries(root) {
        Ok(entries) => entries,
        Err(error) => {
            return LocalBackupHealth {
                root: root_text,
                present: false,
                id: None,
                age_hours: None,
                modified_at: None,
                error: Some(error),
            }
        }
    };
    let Some((id, modified)) = newest_backup(entries) else {
        return LocalBackupHealth {
            root: root_text,
            present: false,
            id: None,
            age_hours: None,
            modified_at: None,
            error: None,
        };
    };
    let modified_at: DateTime<Utc> = modified.into();
    LocalBackupHealth {
        root: root_text,
        present: true,
        id: Some(id),
        age_hours: Some(hours_since(Utc::now(), modified_at)),
        modified_at: Some(modified_at.to_rfc3339()),
        error: None,
    }
}

fn backup_entries(root: &Path) -> Result<Vec<(String, SystemTime)>, String> {
    let reader = fs::read_dir(root).map_err(|error| format!("Backup-Ordner lesen: {error}"))?;
    let mut entries = Vec::new();
    for entry in reader.flatten() {
        if !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let modified = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        entries.push((name, modified));
    }
    Ok(entries)
}

/// Wählt den neuesten Ordner; bei gleicher Zeit gewinnt der größere Name
/// (Backup-IDs sind UTC-Zeitstempel und damit sortierbar).
pub fn newest_backup(entries: Vec<(String, SystemTime)>) -> Option<(String, SystemTime)> {
    entries
        .into_iter()
        .max_by(|(left_id, left_time), (right_id, right_time)| {
            left_time
                .cmp(right_time)
                .then_with(|| left_id.cmp(right_id))
        })
}

pub fn hours_since(now: DateTime<Utc>, then: DateTime<Utc>) -> f64 {
    ((now.timestamp() - then.timestamp()) as f64 / 3_600.0).max(0.0)
}

// ── Off-site-Backup ───────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OffsiteEntry {
    pub ran_at: String,
    pub file: String,
}

pub fn offsite_health(log_path: &Path, target: &Path) -> OffsiteBackupHealth {
    let log_text = log_path.display().to_string();
    let target_text = target.display().to_string();
    let mut health = OffsiteBackupHealth {
        log_path: log_text,
        target: target_text,
        present: false,
        file: None,
        ran_at: None,
        age_hours: None,
        file_exists: false,
        error: None,
    };
    if !log_path.is_file() {
        return health;
    }
    let text = match read_tail(log_path, READ_LIMIT) {
        Ok(text) => text,
        Err(error) => {
            health.error = Some(format!("Off-site-Log lesen: {error}"));
            return health;
        }
    };
    let Some(entry) = parse_offsite_log(&text) else {
        return health;
    };
    health.present = true;
    health.file = Some(entry.file.clone());
    health.ran_at = Some(entry.ran_at.clone());
    health.file_exists = Path::new(&entry.file).is_file();
    if let Some(ran_at) = parse_log_time(&entry.ran_at) {
        let now = Local::now().naive_local();
        health.age_hours = Some(((now - ran_at).num_seconds() as f64 / 3_600.0).max(0.0));
    }
    health
}

/// Sucht die letzte erfolgreiche Zeile (`...] OK: <datei> (...)`).
pub fn parse_offsite_log(text: &str) -> Option<OffsiteEntry> {
    for line in text.lines().rev() {
        let line = line.trim();
        let Some(close) = line.find(']') else {
            continue;
        };
        if !line.starts_with('[') {
            continue;
        }
        let ran_at = line[1..close].trim();
        if parse_log_time(ran_at).is_none() {
            continue;
        }
        let rest = line[close + 1..].trim();
        let Some(payload) = rest.strip_prefix("OK:") else {
            continue;
        };
        let payload = payload.trim();
        if payload.is_empty() {
            continue;
        }
        let file = payload.split(" (").next().unwrap_or(payload).trim();
        if file.is_empty() {
            continue;
        }
        return Some(OffsiteEntry {
            ran_at: ran_at.to_string(),
            file: file.to_string(),
        });
    }
    None
}

fn parse_log_time(value: &str) -> Option<NaiveDateTime> {
    NaiveDateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S").ok()
}

// ── Datenträger ───────────────────────────────────────────────────────────

pub fn disk_health(name: &str) -> DiskHealth {
    match disk_usage(name) {
        Ok((free, total)) => DiskHealth {
            name: name.to_string(),
            total_bytes: total,
            free_bytes: free,
            free_percent: free_percent(free, total),
            error: None,
        },
        Err(error) => DiskHealth {
            name: name.to_string(),
            total_bytes: 0,
            free_bytes: 0,
            free_percent: 0.0,
            error: Some(error),
        },
    }
}

pub fn free_percent(free: u64, total: u64) -> f64 {
    if total == 0 {
        return 0.0;
    }
    (free as f64 / total as f64 * 100.0).clamp(0.0, 100.0)
}

#[cfg(windows)]
fn disk_usage(name: &str) -> Result<(u64, u64), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    let root = format!("{name}:\\");
    let wide: Vec<u16> = OsStr::new(&root)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut free = 0u64;
    let mut total = 0u64;
    let mut total_free = 0u64;
    // SAFETY: `wide` ist nullterminiert und die Zeiger sind gültig.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, &mut total, &mut total_free) };
    if ok == 0 {
        return Err(format!("Laufwerk {root} nicht verfügbar"));
    }
    Ok((free, total))
}

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn GetDiskFreeSpaceExW(
        directory_name: *const u16,
        free_bytes_available: *mut u64,
        total_bytes: *mut u64,
        total_free_bytes: *mut u64,
    ) -> i32;
}

#[cfg(not(windows))]
fn disk_usage(name: &str) -> Result<(u64, u64), String> {
    Err(format!("Laufwerk {name}: wird nur unter Windows geprüft"))
}

// ── Watchdog ──────────────────────────────────────────────────────────────

pub fn watchdog_health(data_dir: &Path) -> WatchdogHealth {
    let log_path = data_dir.join(WATCHDOG_LOG);
    let mut health = WatchdogHealth {
        log_path: log_path.display().to_string(),
        last_line: None,
        last_restart: None,
        desktop_flag: false,
        flag_path: desktop_flag_candidates()
            .first()
            .map(|path| path.display().to_string())
            .unwrap_or_default(),
        error: None,
    };
    if log_path.is_file() {
        match read_tail(&log_path, READ_LIMIT) {
            Ok(text) => {
                health.last_line = text
                    .lines()
                    .rev()
                    .map(str::trim)
                    .find(|line| !line.is_empty())
                    .map(str::to_string);
            }
            Err(error) => health.error = Some(format!("Watchdog-Log lesen: {error}")),
        }
    }
    let restart_path = data_dir.join(WATCHDOG_RESTART);
    if let Ok(text) = fs::read_to_string(&restart_path) {
        let text = text.trim();
        if !text.is_empty() {
            health.last_restart = Some(text.to_string());
        }
    }
    for candidate in desktop_flag_candidates() {
        if candidate.is_file() {
            health.desktop_flag = true;
            health.flag_path = candidate.display().to_string();
            break;
        }
    }
    health
}

fn desktop_flag_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let profile = PathBuf::from(profile);
        candidates.push(profile.join("Desktop").join(DESKTOP_FLAG));
        candidates.push(profile.join("OneDrive").join("Desktop").join(DESKTOP_FLAG));
    }
    if let Some(public) = std::env::var_os("PUBLIC") {
        candidates.push(PathBuf::from(public).join("Desktop").join(DESKTOP_FLAG));
    }
    candidates
}

/// Liest die letzten `max_bytes` einer Textdatei (auch bei gewachsener Logdatei).
fn read_tail(path: &Path, max_bytes: u64) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let length = file.metadata().map(|meta| meta.len()).unwrap_or(0);
    let start = length.saturating_sub(max_bytes);
    file.seek(SeekFrom::Start(start))
        .map_err(|error| error.to_string())?;
    let mut buffer = Vec::new();
    file.take(max_bytes)
        .read_to_end(&mut buffer)
        .map_err(|error| error.to_string())?;
    // Ein angeschnittenes UTF-8-Zeichen am Anfang wird verlustfrei ersetzt.
    Ok(String::from_utf8_lossy(&buffer).to_string())
}

// ── Server-Health (`/readyz`) ─────────────────────────────────────────────

pub fn server_health(config: &ServerConfig) -> ServerHealth {
    let url = format!("{}/readyz", config::base_url(config).trim_end_matches('/'));
    let mut health = ServerHealth {
        url: url.clone(),
        reachable: false,
        status_code: None,
        latency_ms: None,
        error: None,
    };
    let client = match reqwest::blocking::Client::builder()
        .danger_accept_invalid_certs(crate::ops::insecure(config))
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            health.error = Some(format!("HTTP-Client: {error}"));
            return health;
        }
    };
    let started = Instant::now();
    match client.get(&url).send() {
        Ok(response) => {
            health.status_code = Some(response.status().as_u16());
            health.reachable = response.status() == reqwest::StatusCode::OK;
            health.latency_ms =
                Some(u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX));
            if !health.reachable {
                health.error = Some(format!("HTTP {}", response.status()));
            }
        }
        Err(error) => {
            health.error = Some(format!("readyz nicht erreichbar: {error}"));
        }
    }
    health
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    fn utc(year: i32, month: u32, day: u32, hour: u32, minute: u32, second: u32) -> DateTime<Utc> {
        Utc.from_utc_datetime(
            &chrono::NaiveDate::from_ymd_opt(year, month, day)
                .unwrap()
                .and_hms_opt(hour, minute, second)
                .unwrap(),
        )
    }

    fn tlv(tag: u8, content: &[u8]) -> Vec<u8> {
        let mut out = vec![tag];
        let length = content.len();
        if length < 0x80 {
            out.push(length as u8);
        } else {
            let bytes = (length as u32).to_be_bytes();
            let first = bytes.iter().position(|byte| *byte != 0).unwrap();
            let count = 4 - first;
            out.push(0x80 | count as u8);
            out.extend_from_slice(&bytes[first..]);
        }
        out.extend_from_slice(content);
        out
    }

    fn sequence(items: &[Vec<u8>]) -> Vec<u8> {
        tlv(0x30, &items.concat())
    }

    fn cert_der(not_before: &str, not_after: &str) -> Vec<u8> {
        let validity = sequence(&[
            tlv(0x17, not_before.as_bytes()),
            tlv(0x17, not_after.as_bytes()),
        ]);
        let tbs = sequence(&[tlv(0x02, &[0x01]), sequence(&[]), sequence(&[]), validity]);
        sequence(&[tbs, sequence(&[])])
    }

    #[test]
    fn parses_der_and_pem_expiry() {
        let der = cert_der("260101000000Z", "270228133023Z");
        let now = utc(2026, 12, 3, 0, 0, 0);
        let expiry = parse_der_expiry(&der, now).unwrap();
        assert_eq!(expiry.not_after, utc(2027, 2, 28, 13, 30, 23));
        assert!(expiry.days_remaining > 80.0);

        let pem = format!(
            "-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n",
            STANDARD.encode(&der)
        );
        let from_pem = parse_pem_expiry(&pem, now).unwrap();
        assert_eq!(from_pem.not_after, expiry.not_after);
    }

    #[test]
    fn utc_time_uses_1950_rule() {
        let y49 = parse_asn1_time(0x17, b"491231235959Z").unwrap();
        let y50 = parse_asn1_time(0x17, b"500101000000Z").unwrap();
        assert_eq!(y49, utc(2049, 12, 31, 23, 59, 59));
        assert_eq!(y50, utc(1950, 1, 1, 0, 0, 0));
        let generalized = parse_asn1_time(0x18, b"20270228133023Z").unwrap();
        assert_eq!(generalized, utc(2027, 2, 28, 13, 30, 23));
    }

    #[test]
    fn rejects_broken_pem_and_der() {
        assert!(parse_pem_expiry("kein pem", utc(2026, 1, 1, 0, 0, 0)).is_none());
        assert!(parse_der_expiry(&[0x30, 0x01, 0x00], utc(2026, 1, 1, 0, 0, 0)).is_none());
    }

    #[test]
    fn parses_last_successful_offsite_line() {
        let text = "[2026-12-02 03:30:01] Starte Off-site-Backup\n\
                    [2026-12-02 03:31:00] FEHLER: Verschlüsselung\n\
                    [2026-12-03 22:41:34] Starte Off-site-Backup\n\
                    [2026-12-03 22:41:47] OK: D:\\Nexus-Backups\\nexus-20261203T080921Z.tar.gz.enc (420.1 MiB) sha256=abc\n";
        let entry = parse_offsite_log(text).unwrap();
        assert_eq!(entry.ran_at, "2026-12-03 22:41:47");
        assert_eq!(
            entry.file,
            r"D:\Nexus-Backups\nexus-20261203T080921Z.tar.gz.enc"
        );
    }

    #[test]
    fn ignores_log_without_success() {
        assert!(parse_offsite_log("").is_none());
        assert!(parse_offsite_log("[2026-12-03 22:41:34] FEHLER: kaputt").is_none());
        assert!(parse_offsite_log("[kein datum] OK: D:\\x").is_none());
    }

    #[test]
    fn picks_newest_backup_and_clamps_age() {
        let entries = vec![
            (
                "20261201T020001Z".to_string(),
                UNIX_EPOCH + Duration::from_secs(100),
            ),
            (
                "20261203T020001Z".to_string(),
                UNIX_EPOCH + Duration::from_secs(300),
            ),
            (
                "20261202T020001Z".to_string(),
                UNIX_EPOCH + Duration::from_secs(200),
            ),
        ];
        let (id, _) = newest_backup(entries).unwrap();
        assert_eq!(id, "20261203T020001Z");
        assert_eq!(newest_backup(Vec::new()), None);
        assert_eq!(
            hours_since(utc(2026, 12, 3, 12, 0, 0), utc(2026, 12, 3, 10, 0, 0)),
            2.0
        );
        assert_eq!(
            hours_since(utc(2026, 12, 3, 9, 0, 0), utc(2026, 12, 3, 10, 0, 0)),
            0.0
        );
    }

    #[test]
    fn parses_tailscale_states() {
        let running = parse_tailscale_json(
            r#"{"BackendState":"Running","Self":{"DNSName":"nexus.ts.net.","TailscaleIPs":["100.64.0.9","fd7a::1"]}}"#,
        );
        assert!(running.installed);
        assert_eq!(running.backend_state.as_deref(), Some("Running"));
        assert_eq!(running.ip.as_deref(), Some("100.64.0.9"));
        assert_eq!(running.hostname.as_deref(), Some("nexus.ts.net"));
        assert!(running.error.is_none());

        let offline = parse_tailscale_json(r#"{"BackendState":"NeedsLogin"}"#);
        assert_eq!(offline.backend_state.as_deref(), Some("NeedsLogin"));
        assert_eq!(offline.ip, None);

        let broken = parse_tailscale_json("kein json");
        assert!(broken.error.is_some());
    }

    #[test]
    fn free_percent_math_is_bounded() {
        assert_eq!(free_percent(50, 100), 50.0);
        assert_eq!(free_percent(0, 0), 0.0);
        assert_eq!(free_percent(200, 100), 100.0);
        assert!((free_percent(1, 3) - 33.333_333).abs() < 0.001);
    }

    #[test]
    fn cert_health_marks_missing_file_without_error() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-health-cert-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let status = cert_health(&dir.join("cert.pem"));
        assert!(!status.present);
        assert!(status.error.is_none());
        assert_eq!(status.days_remaining, None);
    }

    /// Live-Prüfung nur auf Anforderung (`NEXUS_LIVE_HEALTH_TEST=1`), damit die
    /// normalen Tests unabhängig von der Serverinstallation bleiben.
    #[test]
    fn parses_live_cert_if_requested() {
        if std::env::var_os("NEXUS_LIVE_HEALTH_TEST").is_none() {
            return;
        }
        let path = PathBuf::from(r"C:\ProgramData\Nexus\certs\cert.pem");
        if !path.is_file() {
            return;
        }
        let expiry = read_cert_expiry(&path, Utc::now()).expect("Zertifikat lesbar");
        assert!(expiry.not_after.timestamp() > 0);
    }

    #[test]
    fn reads_live_disk_if_requested() {
        if std::env::var_os("NEXUS_LIVE_HEALTH_TEST").is_none() {
            return;
        }
        let disk = disk_health("C");
        assert!(disk.error.is_none(), "Datenträger: {:?}", disk.error);
        assert!(disk.total_bytes > 0);
        assert!(disk.free_percent > 0.0);
    }

    #[test]
    fn local_backup_health_reports_missing_root() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-health-backup-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let status = local_backup_health(&dir);
        assert!(!status.present);
        assert!(status.error.is_none());
    }
}
