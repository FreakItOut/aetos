use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Read;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::compose;
use crate::config;
use crate::model::{Mode, ServerConfig};
use crate::native;
use crate::secrets;
use crate::tasks;

const BACKUP_VERSION: &str = "1";
const BACKUP_DIR: &str = "backups";
/// Version der Konfigurationskopie im Backup (`config-manifest/`).
pub const CONFIG_MANIFEST_VERSION: &str = "1";
pub const CONFIG_MANIFEST_DIR: &str = "config-manifest";

/// Konfigurationsdateien, die zusätzlich zum Datenstand gesichert werden.
/// Reihenfolge = Anzeige/Index; fehlende Dateien werden übersprungen.
pub const CONFIG_MANIFEST_FILES: [&str; 6] = [
    "manager.json",
    "native/config/Caddyfile",
    "native/config/livekit.yaml",
    "offsite.json",
    "alert.json",
    "offsite-mirror.json",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupFile {
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub version: String,
    pub created_at: String,
    pub project: String,
    pub files: BTreeMap<String, BackupFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub id: String,
    pub created_at: String,
    pub size_bytes: u64,
    pub verified: bool,
    pub status: String,
    /// Nicht blockierende Hinweise (z. B. ACL-Härtung übersprungen).
    #[serde(default)]
    pub warnings: Vec<String>,
}

pub fn backups_root(data_dir: &Path) -> PathBuf {
    data_dir.join(BACKUP_DIR)
}

pub fn new_id() -> String {
    Utc::now().format("%Y%m%dT%H%M%SZ").to_string()
}

/// Nur Zeitstempel-IDs, keine Pfadtrenner/`..`.
pub fn validate_id(id: &str) -> Result<(), String> {
    let bytes = id.as_bytes();
    let valid = bytes.len() == 16
        && bytes[8] == b'T'
        && bytes[15] == b'Z'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 8 || index == 15 || byte.is_ascii_digit());
    if !valid {
        return Err("UngÃ¼ltige Backup-ID (erwartet YYYYMMDDTHHMMSSZ).".into());
    }
    Ok(())
}

pub fn backup_dir(data_dir: &Path, id: &str) -> Result<PathBuf, String> {
    validate_id(id)?;
    let root = backups_root(data_dir);
    fs::create_dir_all(&root).map_err(|error| format!("Backup-Ordner: {error}"))?;
    let canonical_root = root
        .canonicalize()
        .map_err(|error| format!("Backup-Ordner: {error}"))?;
    let target = canonical_root.join(id);
    if !target.starts_with(&canonical_root) {
        return Err("Backup-Pfad auÃŸerhalb des Backup-Ordners.".into());
    }
    Ok(target)
}

/// Erstellt db.dump + Volumes + manifest.json (Docker-Modus).
fn docker_create(config: &ServerConfig) -> Result<BackupInfo, String> {
    let data_dir = crate::ops::data_dir(config);
    let project = compose::project_name(&data_dir);
    let id = new_id();
    let dir = backup_dir(&data_dir, &id)?;
    fs::create_dir_all(&dir).map_err(|error| format!("Backup-Ordner: {error}"))?;
    let mut warnings = Vec::new();
    if let Some(warning) = secrets::restrict_acl_best_effort(&dir) {
        warnings.push(format!("Backup-Ordner: {warning}"));
    }

    // PostgreSQL-Dump (Binary, -Fc).
    let db_dump = dir.join("db.dump");
    let database = File::create(&db_dump).map_err(|error| format!("db.dump anlegen: {error}"))?;
    let status = {
        let _guard = compose::lock_compose();
        compose::command(&data_dir)
            .args([
                "exec", "-T", "postgres", "pg_dump", "-U", "nexus", "-Fc", "nexus",
            ])
            .stdout(Stdio::from(database))
            .stderr(Stdio::piped())
            .status()
            .map_err(|error| format!("pg_dump starten: {error}"))?
    };
    if !status.success() {
        let _ = fs::remove_dir_all(&dir);
        return Err("pg_dump fehlgeschlagen (lÃ¤uft Postgres?)".into());
    }
    let _ = secrets::restrict_acl_best_effort(&db_dump);

    let volumes = [
        (format!("{project}_seaweeddata"), "seaweeddata.tar.gz"),
        (format!("{project}_caddydata"), "caddydata.tar.gz"),
        (format!("{project}_caddyconfig"), "caddyconfig.tar.gz"),
    ];
    for (volume, file) in volumes {
        if !volume_exists(&volume) {
            continue;
        }
        tar_volume(&volume, &dir, file)?;
        if let Some(warning) = secrets::restrict_acl_best_effort(&dir.join(file)) {
            warnings.push(format!("{file}: {warning}"));
        }
    }

    let mut config_warnings = write_config_manifest(&data_dir, &dir)?;
    let manifest = build_manifest(&dir, &project)?;
    let manifest_path = dir.join("manifest.json");
    fs::write(
        &manifest_path,
        serde_json::to_string_pretty(&manifest).map_err(|error| format!("Manifest: {error}"))?,
    )
    .map_err(|error| format!("manifest.json schreiben: {error}"))?;
    if let Some(warning) = secrets::restrict_acl_best_effort(&manifest_path) {
        warnings.push(format!("manifest.json: {warning}"));
    }
    if let Some(warning) = secrets::restrict_acl_best_effort(&dir) {
        warnings.push(format!("Backup-Ordner: {warning}"));
    }
    warnings.append(&mut config_warnings);
    let mut info = info_from_manifest(&id, &dir, &manifest)?;
    info.warnings = warnings;
    Ok(info)
}

// ── Konfigurationskopie (`config-manifest/`) ──────────────────────────────

/// Alte bzw. unlesbare Konfiguration wird bewusst durch `[redigiert]` ersetzt,
/// damit niemals Secrets im Backup landen. Diese Funktion ist bewusst
/// defensiv: ein unbekanntes Format wird nicht durchgereicht.
fn redact_known_secret_lines(kind: &str, text: &str) -> String {
    match kind {
        // LiveKit: `keys:\n  "key": "secret"` – Secret ist der Wert.
        "livekit" => text
            .lines()
            .map(|line| {
                let trimmed = line.trim_start();
                if trimmed.starts_with('"') || trimmed.starts_with('\'') {
                    if let Some((key, _)) = trimmed.split_once(':') {
                        let indent = &line[..line.len() - line.trim_start().len()];
                        return format!("{indent}{key}: \"[redigiert]\"");
                    }
                }
                line.to_string()
            })
            .collect::<Vec<_>>()
            .join("\n"),
        // Caddyfile enthält keine Secrets; unverändert übernehmen.
        _ => text.to_string(),
    }
}

/// Schlüssel, deren Wert nie in der Konfigurationskopie landen darf.
const CONFIG_SECRET_KEYS: [&str; 15] = [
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
    "ntfytopic",
    "topic",
    "webhookurl",
];

fn normalized_key(key: &str) -> String {
    key.chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase()
}

fn is_config_secret(key: &str) -> bool {
    let normalized = normalized_key(key);
    CONFIG_SECRET_KEYS
        .iter()
        .any(|part| normalized.contains(part))
}

fn redact_config_value(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::Object(map) => {
            for (key, entry) in map.iter_mut() {
                if is_config_secret(key) {
                    *entry = serde_json::json!("[redigiert]");
                    continue;
                }
                redact_config_value(entry);
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                redact_config_value(item);
            }
        }
        _ => {}
    }
}

/// Redigiert eine JSON-Konfiguration für `config-manifest/`. Ungültiges JSON
/// wird bewusst nicht durchgereicht (keine Secrets in einer Fehlermeldung).
fn sanitize_config_json(raw: &str) -> String {
    let mut value: serde_json::Value = match serde_json::from_str(raw) {
        Ok(value) => value,
        Err(_) => {
            return "{\n  \"error\": \"Datei ist kein gültiges JSON und wurde nicht übernommen.\"\n}"
                .to_string()
        }
    };
    redact_config_value(&mut value);
    serde_json::to_string_pretty(&value).unwrap_or_else(|_| "{}".to_string())
}

/// Datei (ohne Secrets) für die Konfigurationskopie. Native-Ablage zuerst,
/// danach die Docker-Ablage am Datenordner-Wurzelverzeichnis.
fn config_copy_source(data_dir: &Path, relative: &str) -> Option<PathBuf> {
    let candidates: Vec<&str> = match relative {
        "native/config/Caddyfile" => vec!["native/config/Caddyfile", "Caddyfile"],
        "native/config/livekit.yaml" => vec!["native/config/livekit.yaml", "livekit.yaml"],
        other => vec![other],
    };
    candidates
        .into_iter()
        .map(|candidate| data_dir.join(candidate.replace('/', "\\")))
        .find(|path| path.is_file())
}

/// Legt `config-manifest/` im Backup-Ordner an: eine versionierte Kopie der
/// Konfiguration **ohne** Secrets. Rückgabe sind nicht blockierende Warnungen.
pub fn write_config_manifest(data_dir: &Path, dir: &Path) -> Result<Vec<String>, String> {
    let mut warnings = Vec::new();
    let manifest_dir = dir.join(CONFIG_MANIFEST_DIR);
    fs::create_dir_all(&manifest_dir)
        .map_err(|error| format!("config-manifest anlegen: {error}"))?;
    let mut index = Vec::new();
    for relative in CONFIG_MANIFEST_FILES {
        let Some(source) = config_copy_source(data_dir, relative) else {
            warnings.push(format!("config-manifest: {relative} fehlt"));
            continue;
        };
        let file_name = relative.replace('/', "-");
        let target = manifest_dir.join(&file_name);
        let kind = if relative.ends_with("livekit.yaml") {
            "livekit"
        } else {
            "plain"
        };
        // manager.json/offsite*.json/alert.json sind reine JSON-Konfiguration;
        // Caddyfile/livekit.yaml sind Text mit möglichen Schlüsseln.
        let content = if relative.ends_with(".json") {
            match fs::read_to_string(&source) {
                Ok(raw) => sanitize_config_json(&raw),
                Err(error) => {
                    warnings.push(format!("config-manifest: {relative} nicht lesbar: {error}"));
                    continue;
                }
            }
        } else {
            match fs::read_to_string(&source) {
                Ok(raw) => redact_known_secret_lines(kind, &raw),
                Err(error) => {
                    warnings.push(format!("config-manifest: {relative} nicht lesbar: {error}"));
                    continue;
                }
            }
        };
        fs::write(&target, content)
            .map_err(|error| format!("config-manifest/{file_name} schreiben: {error}"))?;
        let _ = secrets::restrict_acl_best_effort(&target);
        index.push(format!("{file_name} <- {relative}"));
    }
    let readme = format!(
        "Nexus Konfigurationskopie\n\
         ========================\n\
         Version: {CONFIG_MANIFEST_VERSION}\n\
         Erstellt: {}\n\
         Datenordner: {}\n\
         \n\
         Enthaltene Dateien (ohne Secrets):\n{}\n\
         \n\
         Hinweise:\n\
         - JSON-Dateien sind redigiert (Tokens/Passwoerter/Passphrasen = \"[redigiert]\").\n\
         - Die Caddyfile enthaelt keine Secrets und ist unveraendert.\n\
         - livekit.yaml: API-Secret ist durch \"[redigiert]\" ersetzt.\n\
         - Diese Kopie dient der Dokumentation/Nachvollziehbarkeit, nicht als\n\
           alleinige Wiederherstellungsquelle. Vollstaendig ist das Backup nur mit\n\
           db.dump und den Datenarchiven.\n",
        Utc::now().to_rfc3339(),
        data_dir.display(),
        index
            .iter()
            .map(|line| format!("  - {line}"))
            .collect::<Vec<_>>()
            .join("\n")
    );
    fs::write(manifest_dir.join("README.txt"), readme)
        .map_err(|error| format!("config-manifest/README.txt: {error}"))?;
    Ok(warnings)
}

fn volume_exists(volume: &str) -> bool {
    Command::new("docker")
        .args(["volume", "inspect", volume])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

fn docker_host_path(dir: &Path) -> String {
    let raw = dir.to_string_lossy().to_string();
    raw.strip_prefix("\\\\?\\").unwrap_or(&raw).to_string()
}

fn tar_volume(volume: &str, dir: &Path, name: &str) -> Result<(), String> {
    let host_dir = docker_host_path(dir);
    let _guard = compose::lock_compose();
    let status = Command::new("docker")
        .args([
            "run",
            "--rm",
            "-v",
            &format!("{volume}:/data:ro"),
            "-v",
            &format!("{host_dir}:/backup"),
            "alpine:3.20",
            "tar",
            "czf",
            &format!("/backup/{name}"),
            "-C",
            "/data",
            ".",
        ])
        .stdout(Stdio::null())
        .status()
        .map_err(|error| format!("Volume-Backup {volume}: {error}"))?;
    if !status.success() {
        return Err(format!("Volume-Backup {volume} fehlgeschlagen."));
    }
    Ok(())
}

fn build_manifest(dir: &Path, project: &str) -> Result<BackupManifest, String> {
    let mut files = BTreeMap::new();
    for (name, path) in manifest_files(dir)? {
        let size = path.metadata().map(|meta| meta.len()).unwrap_or(0);
        files.insert(
            name,
            BackupFile {
                size,
                sha256: sha256_file(&path)?,
            },
        );
    }
    if !files.contains_key("db.dump") {
        return Err("db.dump fehlt im Backup.".into());
    }
    Ok(BackupManifest {
        version: BACKUP_VERSION.into(),
        created_at: Utc::now().to_rfc3339(),
        project: project.into(),
        files,
    })
}

/// Alle Dateien, die ins Manifest gehören: flache Dateien plus Dateien aus
/// Unterordnern relativ zum Backup-Ordner (`config-manifest/manager.json` →
/// `config-manifest\manager.json`). `manifest.json` selbst bleibt aus.
fn manifest_files(dir: &Path) -> Result<Vec<(String, PathBuf)>, String> {
    let mut files = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let entries = fs::read_dir(&current)
            .map_err(|error| format!("Backup lesen ({}): {error}", current.display()))?;
        for entry in entries {
            let entry = entry.map_err(|error| format!("Backup-Eintrag: {error}"))?;
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name == "manifest.json" {
                continue;
            }
            let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
            if is_dir {
                stack.push(path);
                continue;
            }
            if !entry
                .file_type()
                .map(|kind| kind.is_file())
                .unwrap_or(false)
            {
                continue;
            }
            let relative = path
                .strip_prefix(dir)
                .map(|value| value.to_string_lossy().replace('\\', "/"))
                .unwrap_or(name);
            files.push((relative, path));
        }
    }
    files.sort_by(|left, right| left.0.cmp(&right.0));
    Ok(files)
}

fn info_from_manifest(
    id: &str,
    dir: &Path,
    manifest: &BackupManifest,
) -> Result<BackupInfo, String> {
    let mut verified = true;
    let mut size = 0u64;
    for (name, file) in &manifest.files {
        size += file.size;
        let path = dir.join(name);
        if !path.is_file() || sha256_file(&path)? != file.sha256 {
            verified = false;
        }
    }
    Ok(BackupInfo {
        id: id.to_string(),
        created_at: manifest.created_at.clone(),
        size_bytes: size,
        verified,
        status: if verified { "ok" } else { "corrupt" }.into(),
        warnings: Vec::new(),
    })
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| format!("{}: {error}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn list_root(root: &Path) -> Vec<BackupInfo> {
    let mut infos = Vec::new();
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                continue;
            }
            let id = entry.file_name().to_string_lossy().to_string();
            if validate_id(&id).is_err() {
                continue;
            }
            let dir = entry.path();
            let manifest = read_manifest(&dir).ok();
            match manifest {
                Some(manifest) => {
                    if let Ok(info) = info_from_manifest(&id, &dir, &manifest) {
                        infos.push(info);
                    }
                }
                None => infos.push(BackupInfo {
                    id,
                    created_at: String::new(),
                    size_bytes: 0,
                    verified: false,
                    status: "missing_manifest".into(),
                    warnings: Vec::new(),
                }),
            }
        }
    }
    infos.sort_by(|a, b| b.id.cmp(&a.id));
    infos
}

fn docker_list(data_dir: &Path) -> Vec<BackupInfo> {
    list_root(&backups_root(data_dir))
}

fn docker_delete(data_dir: &Path, id: &str) -> Result<(), String> {
    delete_in_root(&backups_root(data_dir), id)
}

fn delete_in_root(root: &Path, id: &str) -> Result<(), String> {
    validate_id(id)?;
    let dir = root.join(id);
    if !dir.is_dir() {
        return Err("Backup nicht gefunden.".into());
    }
    fs::remove_dir_all(&dir).map_err(|error| format!("Backup löschen: {error}"))
}

/// Behält die neuesten `keep` Backups in `root`, löscht ältere.
fn prune_in_root(root: &Path, keep: u32) -> Result<u32, String> {
    let infos = list_root(root);
    let keep = keep.max(1) as usize;
    let mut deleted = 0;
    for info in infos.iter().skip(keep) {
        if delete_in_root(root, &info.id).is_ok() {
            deleted += 1;
        }
    }
    Ok(deleted)
}

// ── GFS-Aufbewahrung (Grandfather-Father-Son) ─────────────────────────────

/// Aufbewahrungsregeln für lokale Backups. Muss zu `scripts/ops/retention.ps1`
/// passen: 7 täglich / 4 wöchentlich / 12 monatlich, pro Bucket das neueste.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GfsKeep {
    pub daily: usize,
    pub weekly: usize,
    pub monthly: usize,
}

impl Default for GfsKeep {
    fn default() -> Self {
        Self {
            daily: 7,
            weekly: 4,
            monthly: 12,
        }
    }
}

impl GfsKeep {
    /// Die tägliche Stufe wird nie unter den eingestellten `keep`-Wert fallen,
    /// damit eine höhere Nutzer-Aufbewahrung respektiert bleibt.
    pub fn with_minimum_daily(self, minimum: u32) -> Self {
        Self {
            daily: self.daily.max(minimum.max(1) as usize),
            ..self
        }
    }
}

/// Montag der ISO-Woche als Sortierschlüssel (`YYYY-MM-DD`).
pub fn week_key(date: chrono::NaiveDateTime) -> String {
    use chrono::Datelike;
    let offset = date.weekday().num_days_from_monday() as i64;
    let monday = date.date() - chrono::Duration::days(offset);
    format!(
        "{:04}-{:02}-{:02}",
        monday.year(),
        monday.month(),
        monday.day()
    )
}

/// Zerlegt eine Backup-ID (`YYYYMMDDTHHMMSSZ`) in die UTC-Zeit.
pub fn parse_backup_id(id: &str) -> Option<chrono::NaiveDateTime> {
    chrono::NaiveDateTime::parse_from_str(id, "%Y%m%dT%H%M%SZ").ok()
}

fn day_key(date: chrono::NaiveDateTime) -> String {
    use chrono::Datelike;
    format!("{:04}-{:02}-{:02}", date.year(), date.month(), date.day())
}

fn month_key(date: chrono::NaiveDateTime) -> String {
    use chrono::Datelike;
    format!("{:04}-{:02}", date.year(), date.month())
}

/// Reine Auswahl: welche Backup-IDs bleiben? `ids` sind die vorhandenen
/// Zeitstempel (beliebige Reihenfolge). Namen ohne gültigen Zeitstempel
/// werden ignoriert – sie sind keine Nexus-Backups und werden nie gelöscht.
pub fn gfs_selection(ids: &[String], keep: GfsKeep) -> (Vec<String>, Vec<String>) {
    let mut dated: Vec<(String, chrono::NaiveDateTime)> = ids
        .iter()
        .filter_map(|id| parse_backup_id(id).map(|stamp| (id.clone(), stamp)))
        .collect();
    dated.sort_by(|left, right| right.1.cmp(&left.1));

    // (Bucket-Schlüssel, Anzahl) in Prioritätsreihenfolge; pro Bucket gewinnt
    // die neueste Sicherung, jede ID höchstens einmal.
    let mut keep_ids: Vec<String> = Vec::new();
    let mut seen: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    let stages: [(&dyn Fn(chrono::NaiveDateTime) -> String, usize); 3] = [
        (&day_key, keep.daily),
        (&week_key, keep.weekly),
        (&month_key, keep.monthly),
    ];
    for (key_of, count) in stages {
        if count == 0 {
            continue;
        }
        let mut used: Vec<String> = Vec::new();
        for (id, stamp) in &dated {
            if used.len() >= count {
                break;
            }
            let key = key_of(*stamp);
            if used.iter().any(|value| value == &key) {
                continue;
            }
            used.push(key);
            if seen.insert(id.clone()) {
                keep_ids.push(id.clone());
            }
        }
    }

    let delete_ids: Vec<String> = dated
        .iter()
        .map(|(id, _)| id.clone())
        .filter(|id| !seen.contains(id))
        .collect();
    (keep_ids, delete_ids)
}

/// Löscht lokale Backups gemäß GFS und liefert die Anzahl gelöschter Ordner.
fn gfs_prune_in_root(root: &Path, keep: GfsKeep) -> Result<u32, String> {
    let ids: Vec<String> = list_root(root).into_iter().map(|info| info.id).collect();
    let (_, delete_ids) = gfs_selection(&ids, keep);
    let mut deleted = 0;
    for id in &delete_ids {
        if delete_in_root(root, id).is_ok() {
            deleted += 1;
        }
    }
    Ok(deleted)
}

fn docker_prune(data_dir: &Path, keep: u32) -> Result<u32, String> {
    prune_in_root(&backups_root(data_dir), keep)
}

fn docker_run_scheduled(config: &ServerConfig) -> Result<BackupInfo, String> {
    let info = docker_create(config)?;
    let data_dir = crate::ops::data_dir(config);
    let schedule = crate::settings::load(&data_dir).backup_schedule;
    // GFS statt fixem `keep`: sonst löscht der Zeitplan vor jedem
    // Retention-Lauf genau die Sicherungen, die GFS behalten will.
    let keep = GfsKeep::default().with_minimum_daily(schedule.keep);
    let _ = gfs_prune_in_root(&backups_root(&data_dir), keep);
    Ok(info)
}

/// Erstellt/aktualisiert den Windows-Task (erhöht) bzw. löscht ihn (Docker).
fn docker_set_schedule(
    data_dir: &Path,
    schedule: &crate::settings::BackupSchedule,
) -> Result<(), String> {
    crate::settings::validate_schedule(schedule)?;
    let mut settings = crate::settings::load(data_dir);
    settings.backup_schedule = schedule.clone();
    crate::settings::save(data_dir, &settings)?;

    if !schedule.enabled {
        let script = "$ErrorActionPreference = \"SilentlyContinue\"\nschtasks /Delete /TN \"Nexus Backup\" /F *> $null\nexit 0\n";
        let _ = crate::elevation::run_elevated_script("nexus-manager-schedule-remove", script);
        return Ok(());
    }

    let exe = std::env::current_exe().map_err(|error| format!("Exe-Pfad: {error}"))?;
    let task_action = format!("\"{}\" --backup", exe.display());
    let create = format!(
        "schtasks /Create /SC DAILY /TN \"Nexus Backup\" /TR '{}' /ST {} /F",
        task_action.replace('\'', "''"),
        schedule.time
    );
    let script = format!(
        "$ErrorActionPreference = \"Stop\"\ntry {{\n  {create}\n  exit 0\n}} catch {{\n  $_ | Out-String | Add-Content -Path \"__LOG__\"\n  exit 1\n}}\n"
    );
    crate::elevation::run_elevated_script("nexus-manager-schedule-add", &script)
}

fn docker_restore(config: &ServerConfig, id: &str) -> Result<Vec<String>, String> {
    let data_dir = crate::ops::data_dir(config);
    let dir = backup_dir(&data_dir, id)?;
    let manifest = read_manifest(&dir)?;
    verify_manifest(&dir, &manifest)?;

    // Sicherheitsnetz: Pre-Restore-Backup.
    let pre = docker_create(config)?;
    let pre_dir = backup_dir(&data_dir, &pre.id)?;
    let pre_manifest = read_manifest(&pre_dir)?;

    match docker_restore_inner(config, &dir, &manifest) {
        Ok(()) => Ok(pre.warnings),
        Err(error) => {
            let rollback = docker_restore_inner(config, &pre_dir, &pre_manifest);
            match rollback {
                Ok(()) => Err(format!(
                    "Restore fehlgeschlagen, vorheriger Stand wiederhergestellt: ja. Ursache: {error}"
                )),
                Err(rollback_error) => Err(format!(
                    "Restore fehlgeschlagen, vorheriger Stand wiederhergestellt: nein. Ursache: {error}; Rollback-Fehler: {rollback_error}. Pre-Restore-Backup: {} — manuell wiederherstellen mit: nexus-setup --dir <dataDir> backup-restore --id {}",
                    pre_dir.display(),
                    pre.id
                )),
            }
        }
    }
}

fn docker_restore_inner(
    config: &ServerConfig,
    dir: &Path,
    manifest: &BackupManifest,
) -> Result<(), String> {
    let data_dir = crate::ops::data_dir(config);
    let current_project = compose::project_name(&data_dir);
    // Volumes gehören zu dem Stack, der das Backup erzeugt hat; existieren sie
    // hier nicht (Restore in anderes dataDir), gilt das aktuelle Projekt.
    let project = if !manifest.project.is_empty()
        && volume_exists(&format!("{}_seaweeddata", manifest.project))
    {
        manifest.project.clone()
    } else {
        current_project
    };
    compose::stop_services(&data_dir, &["api", "caddy", "seaweedfs"])?;

    let db_dump = dir.join("db.dump");
    let file = File::open(&db_dump).map_err(|error| format!("db.dump: {error}"))?;
    let status = {
        let _guard = compose::lock_compose();
        compose::command(&data_dir)
            .args([
                "exec",
                "-T",
                "postgres",
                "pg_restore",
                "--clean",
                "--if-exists",
                "--no-owner",
                "-U",
                "nexus",
                "-d",
                "nexus",
            ])
            .stdin(Stdio::from(file))
            .stderr(Stdio::piped())
            .status()
            .map_err(|error| format!("pg_restore starten: {error}"))?
    };
    if !status.success() {
        return Err(
            "pg_restore fehlgeschlagen (DB unverÃ¤ndert? Pre-Restore-Backup nutzen).".into(),
        );
    }

    for (name, _) in &manifest.files {
        let volume = match name.as_str() {
            "seaweeddata.tar.gz" => format!("{project}_seaweeddata"),
            "caddydata.tar.gz" => format!("{project}_caddydata"),
            "caddyconfig.tar.gz" => format!("{project}_caddyconfig"),
            _ => continue,
        };
        untar_volume(&volume, dir, name)?;
    }

    compose::up(&data_dir)?;
    compose::wait_healthy(&config::base_url(config), crate::ops::insecure(config))
}

fn untar_volume(volume: &str, dir: &Path, name: &str) -> Result<(), String> {
    if !volume_exists(volume) {
        return Err(format!("Volume {volume} fehlt."));
    }
    let script = format!("find /data -mindepth 1 -delete && tar xzf /backup/{name} -C /data");
    let host_dir = docker_host_path(dir);
    let _guard = compose::lock_compose();
    let status = Command::new("docker")
        .args([
            "run",
            "--rm",
            "-v",
            &format!("{volume}:/data"),
            "-v",
            &format!("{host_dir}:/backup:ro"),
            "alpine:3.20",
            "sh",
            "-c",
            &script,
        ])
        .status()
        .map_err(|error| format!("Volume-Restore {volume}: {error}"))?;
    if !status.success() {
        return Err(format!("Volume-Restore {volume} fehlgeschlagen."));
    }
    Ok(())
}

fn read_manifest(dir: &Path) -> Result<BackupManifest, String> {
    let text = fs::read_to_string(dir.join("manifest.json"))
        .map_err(|error| format!("Manifest fehlt: {error}"))?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    serde_json::from_str::<BackupManifest>(text)
        .map_err(|error| format!("Manifest ungültig: {error}"))
}

fn verify_manifest(dir: &Path, manifest: &BackupManifest) -> Result<(), String> {
    for (name, file) in &manifest.files {
        let path = dir.join(name);
        if !path.is_file() || sha256_file(&path)? != file.sha256 {
            return Err(format!("Backup ist beschädigt ({name} SHA256)."));
        }
    }
    Ok(())
}

// ── Native-Modus (ohne Docker) ────────────────────────────────────────────

/// Wurzel der Native-Backups: `<dataDir>/native/backups/<id>/`.
pub fn native_backups_root(data_dir: &Path) -> PathBuf {
    data_dir.join("native").join(BACKUP_DIR)
}

fn native_backup_dir(data_dir: &Path, id: &str) -> Result<PathBuf, String> {
    validate_id(id)?;
    let root = native_backups_root(data_dir);
    fs::create_dir_all(&root).map_err(|error| format!("Backup-Ordner: {error}"))?;
    let canonical_root = root
        .canonicalize()
        .map_err(|error| format!("Backup-Ordner: {error}"))?;
    let target = canonical_root.join(id);
    if !target.starts_with(&canonical_root) {
        return Err("Backup-Pfad außerhalb des Backup-Ordners.".into());
    }
    Ok(target)
}

fn native_bundle_dir(data_dir: &Path) -> PathBuf {
    // Die vorbereitete dataDir enthält das Server-Bundle (infra/, native/bin,
    // api-runtime). Damit funktionieren stop/start auch ohne AppHandle.
    data_dir.to_path_buf()
}

fn pg_open() -> bool {
    TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], native::POSTGRES_PORT)),
        Duration::from_millis(400),
    )
    .is_ok()
}

fn wait_pg(timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if pg_open() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    false
}

/// Startet PostgreSQL nur für Dump/Restore, falls der Stack gestoppt ist.
struct PostgresSession {
    pg_ctl: PathBuf,
    pgdata: PathBuf,
    started: bool,
}

impl PostgresSession {
    fn ensure(config: &ServerConfig) -> Result<Self, String> {
        let data_dir = crate::ops::data_dir(config);
        let bundle = native_bundle_dir(&data_dir);
        let pg_ctl = native::component_binary(config, &bundle, "postgres", "pg_ctl")?;
        let pgdata = native::native_data_dir(&data_dir).join("pg");
        if pg_open() {
            return Ok(Self {
                pg_ctl,
                pgdata,
                started: false,
            });
        }
        if !pgdata.join("PG_VERSION").is_file() {
            return Err("PostgreSQL ist nicht initialisiert (native-prepare).".into());
        }
        let log = native::native_logs_dir(&data_dir).join("postgres.log");
        if let Some(parent) = log.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("Log-Ordner: {error}"))?;
        }
        let mut command = Command::new(&pg_ctl);
        command
            .args(["start", "-w", "-l", &log.to_string_lossy().to_string()])
            .arg("-D")
            .arg(&pgdata);
        let status = crate::winproc::status_timeout(command, Duration::from_secs(60))
            .ok_or("pg_ctl start: Zeitüberschreitung.")?;
        if !status.success() || !wait_pg(Duration::from_secs(30)) {
            return Err("PostgreSQL startet nicht (native/logs/postgres.log).".into());
        }
        Ok(Self {
            pg_ctl,
            pgdata,
            started: true,
        })
    }

    fn stop(&mut self) {
        if !self.started {
            return;
        }
        self.started = false;
        let mut command = Command::new(&self.pg_ctl);
        command
            .args(["stop", "-m", "fast", "-w"])
            .arg("-D")
            .arg(&self.pgdata);
        let _ = crate::winproc::status_timeout(command, Duration::from_secs(30));
    }
}

impl Drop for PostgresSession {
    fn drop(&mut self) {
        self.stop();
    }
}

fn pg_dump(config: &ServerConfig, target: &Path) -> Result<(), String> {
    let data_dir = crate::ops::data_dir(config);
    let bundle = native_bundle_dir(&data_dir);
    let pg_dump = native::component_binary(config, &bundle, "postgres", "pg_dump")?;
    let password = native::env_values(&data_dir)?
        .get(secrets::POSTGRES_PASSWORD)
        .cloned()
        .ok_or("POSTGRES_PASSWORD fehlt in native.env.")?;
    let mut command = Command::new(pg_dump);
    command
        .args([
            "-h",
            "127.0.0.1",
            "-p",
            &native::POSTGRES_PORT.to_string(),
            "-U",
            "nexus",
            "-Fc",
            "-f",
            &target.to_string_lossy().to_string(),
            "nexus",
        ])
        .env("PGPASSWORD", password);
    let output = crate::winproc::output_timeout(command, Duration::from_secs(900))
        .ok_or("pg_dump: Zeitüberschreitung.")?;
    if !output.status.success() {
        return Err(format!(
            "pg_dump fehlgeschlagen: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

fn pg_restore(config: &ServerConfig, dump: &Path) -> Result<(), String> {
    let data_dir = crate::ops::data_dir(config);
    let bundle = native_bundle_dir(&data_dir);
    let pg_restore = native::component_binary(config, &bundle, "postgres", "pg_restore")?;
    let password = native::env_values(&data_dir)?
        .get(secrets::POSTGRES_PASSWORD)
        .cloned()
        .ok_or("POSTGRES_PASSWORD fehlt in native.env.")?;
    let mut command = Command::new(pg_restore);
    command
        .args([
            "--clean",
            "--if-exists",
            "--no-owner",
            "-h",
            "127.0.0.1",
            "-p",
            &native::POSTGRES_PORT.to_string(),
            "-U",
            "nexus",
            "-d",
            "nexus",
            &dump.to_string_lossy().to_string(),
        ])
        .env("PGPASSWORD", password);
    let output = crate::winproc::output_timeout(command, Duration::from_secs(900))
        .ok_or("pg_restore: Zeitüberschreitung.")?;
    if !output.status.success() {
        return Err(format!(
            "pg_restore fehlgeschlagen: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

fn tar_dir(source: &Path, archive: &Path) -> Result<(), String> {
    if !source.is_dir() {
        return Err(format!("{} fehlt für das Backup.", source.display()));
    }
    let mut command = Command::new("tar");
    command.args([
        "-czf",
        &archive.to_string_lossy().to_string(),
        "-C",
        &source.to_string_lossy().to_string(),
        ".",
    ]);
    let output = crate::winproc::output_timeout(command, Duration::from_secs(1800))
        .ok_or("tar: Zeitüberschreitung.")?;
    if !output.status.success() {
        return Err(format!(
            "tar {} fehlgeschlagen: {}",
            source.display(),
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

/// Prüft einen Tar-Eintrag gegen Pfad-Traversal/absolute Pfade.
pub fn validate_archive_name(name: &str) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Tar-Eintrag ist leer.".into());
    }
    let normalized = trimmed.strip_prefix("./").unwrap_or(trimmed);
    if normalized.is_empty() {
        return Ok(());
    }
    crate::update::validate_zip_name(normalized)
        .map_err(|error| format!("Tar-Eintrag unsicher: {error}"))
}

fn validate_archive(archive: &Path) -> Result<(), String> {
    let mut command = Command::new("tar");
    command.args(["-tzf", &archive.to_string_lossy().to_string()]);
    let output = crate::winproc::output_timeout(command, Duration::from_secs(120))
        .ok_or("tar -t: Zeitüberschreitung.")?;
    if !output.status.success() {
        return Err(format!("Tar-Archiv {} ist unlesbar.", archive.display()));
    }
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        validate_archive_name(line)?;
    }
    Ok(())
}

fn extract_tar(archive: &Path, target: &Path) -> Result<(), String> {
    validate_archive(archive)?;
    let mut command = Command::new("tar");
    command.args([
        "-xzf",
        &archive.to_string_lossy().to_string(),
        "-C",
        &target.to_string_lossy().to_string(),
    ]);
    let output = crate::winproc::output_timeout(command, Duration::from_secs(1800))
        .ok_or("tar -x: Zeitüberschreitung.")?;
    if !output.status.success() {
        return Err(format!(
            "Tar-Entpacken {} fehlgeschlagen: {}",
            archive.display(),
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

/// Entpackt in einen Staging-Ordner und ersetzt `target` erst nach Erfolg.
fn replace_dir_from_archive(archive: &Path, target: &Path) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("Zielpfad ohne Ordner: {}", target.display()))?;
    fs::create_dir_all(parent).map_err(|error| format!("Zielordner: {error}"))?;
    let name = target
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "restore".into());
    let staging = parent.join(format!(".restore-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir_all(&staging).map_err(|error| format!("Staging: {error}"))?;
    let result = (|| -> Result<(), String> {
        extract_tar(archive, &staging)?;
        if target.exists() {
            fs::remove_dir_all(target).map_err(|error| format!("{}: {error}", target.display()))?;
        }
        fs::rename(&staging, target).map_err(|error| {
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
    }
    result
}

fn native_create(config: &ServerConfig) -> Result<BackupInfo, String> {
    let data_dir = crate::ops::data_dir(config);
    let id = new_id();
    let dir = native_backup_dir(&data_dir, &id)?;
    fs::create_dir_all(&dir).map_err(|error| format!("Backup-Ordner: {error}"))?;
    let mut warnings = Vec::new();
    if let Some(warning) = secrets::restrict_acl_own_best_effort(&dir) {
        warnings.push(format!("Backup-Ordner: {warning}"));
    }

    let result = (|| -> Result<(), String> {
        let db_dump = dir.join("db.dump");
        {
            let mut postgres = PostgresSession::ensure(config)?;
            pg_dump(config, &db_dump)?;
            postgres.stop();
        }
        if let Some(warning) = secrets::restrict_acl_best_effort(&db_dump) {
            warnings.push(format!("db.dump: {warning}"));
        }

        let native_root = data_dir.join("native");
        let archives = [
            (native_root.join("data/seaweed"), "seaweed.tar.gz"),
            (native::native_config_dir(&data_dir), "config.tar.gz"),
        ];
        for (source, name) in archives {
            if !source.is_dir() {
                continue;
            }
            tar_dir(&source, &dir.join(name))?;
            if let Some(warning) = secrets::restrict_acl_best_effort(&dir.join(name)) {
                warnings.push(format!("{name}: {warning}"));
            }
        }
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_dir_all(&dir);
        return Err(error);
    }

    let mut config_warnings = write_config_manifest(&data_dir, &dir)?;
    let manifest = build_manifest(&dir, "native")?;
    let manifest_path = dir.join("manifest.json");
    fs::write(
        &manifest_path,
        serde_json::to_string_pretty(&manifest).map_err(|error| format!("Manifest: {error}"))?,
    )
    .map_err(|error| format!("manifest.json schreiben: {error}"))?;
    if let Some(warning) = secrets::restrict_acl_best_effort(&dir) {
        warnings.push(format!("Backup-Ordner: {warning}"));
    }
    warnings.append(&mut config_warnings);
    let mut info = info_from_manifest(&id, &dir, &manifest)?;
    info.warnings = warnings;
    Ok(info)
}

fn native_list(data_dir: &Path) -> Vec<BackupInfo> {
    list_root(&native_backups_root(data_dir))
}

fn native_delete(data_dir: &Path, id: &str) -> Result<(), String> {
    delete_in_root(&native_backups_root(data_dir), id)
}

fn native_prune(data_dir: &Path, keep: u32) -> Result<u32, String> {
    prune_in_root(&native_backups_root(data_dir), keep)
}

fn native_restore(config: &ServerConfig, id: &str) -> Result<Vec<String>, String> {
    let data_dir = crate::ops::data_dir(config);
    let dir = native_backup_dir(&data_dir, id)?;
    let manifest = read_manifest(&dir)?;
    verify_manifest(&dir, &manifest)?;

    let pre = native_create(config)?;
    let pre_dir = native_backup_dir(&data_dir, &pre.id)?;
    let pre_manifest = read_manifest(&pre_dir)?;
    let mut warnings = pre.warnings.clone();

    match native_restore_inner(config, &dir, &manifest) {
        Ok(start_warnings) => {
            warnings.extend(start_warnings);
            Ok(warnings)
        }
        Err(error) => {
            let rollback = native_restore_inner(config, &pre_dir, &pre_manifest);
            match rollback {
                Ok(_) => Err(format!(
                    "Restore fehlgeschlagen, vorheriger Stand wiederhergestellt: ja. Ursache: {error}"
                )),
                Err(rollback_error) => Err(format!(
                    "Restore fehlgeschlagen, vorheriger Stand wiederhergestellt: nein. Ursache: {error}; Rollback-Fehler: {rollback_error}. Pre-Restore-Backup: {} — manuell wiederherstellen mit: nexus-setup --dir <dataDir> backup-restore --id {}",
                    pre_dir.display(),
                    pre.id
                )),
            }
        }
    }
}

fn native_restore_inner(
    config: &ServerConfig,
    dir: &Path,
    manifest: &BackupManifest,
) -> Result<Vec<String>, String> {
    let data_dir = crate::ops::data_dir(config);
    let bundle = native_bundle_dir(&data_dir);
    // Stack stoppen; PostgreSQL wird für pg_restore kurzzeitig separat gestartet.
    native::stop(config, &bundle)?;
    {
        let mut postgres = PostgresSession::ensure(config)?;
        pg_restore(config, &dir.join("db.dump"))?;
        postgres.stop();
    }

    let native_root = data_dir.join("native");
    for (name, _) in &manifest.files {
        let target = match name.as_str() {
            "seaweed.tar.gz" => native_root.join("data/seaweed"),
            "config.tar.gz" => native::native_config_dir(&data_dir),
            _ => continue,
        };
        replace_dir_from_archive(&dir.join(name), &target)?;
    }

    let result = native::start_with(
        config,
        &bundle,
        &|_, _, _| {},
        // Restore setzt den vorherigen Lauf fort; ohne Regeln warnen statt
        // halbfertig zu stoppen (die Warnung geht an die UI).
        true,
    )?;
    Ok(result.warnings)
}

fn native_run_scheduled(config: &ServerConfig) -> Result<BackupInfo, String> {
    let info = native_create(config)?;
    let data_dir = crate::ops::data_dir(config);
    let schedule = crate::settings::load(&data_dir).backup_schedule;
    // GFS statt fixem `keep` (siehe docker_run_scheduled).
    let keep = GfsKeep::default().with_minimum_daily(schedule.keep);
    let _ = gfs_prune_in_root(&native_backups_root(&data_dir), keep);
    Ok(info)
}

fn native_set_schedule(
    data_dir: &Path,
    schedule: &crate::settings::BackupSchedule,
) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|error| format!("Exe-Pfad: {error}"))?;
    native_set_schedule_with_exe(data_dir, schedule, &exe)
}

fn native_set_schedule_with_exe(
    data_dir: &Path,
    schedule: &crate::settings::BackupSchedule,
    exe: &Path,
) -> Result<(), String> {
    crate::settings::validate_schedule(schedule)?;
    let mut settings = crate::settings::load(data_dir);
    settings.backup_schedule = schedule.clone();
    if schedule.enabled {
        tasks::create_daily_backup(exe, &schedule.time)?;
    } else {
        tasks::delete(tasks::BACKUP_TASK)?;
    }
    crate::settings::save(data_dir, &settings)
}

// ── Prüfung für den Restore-Assistenten ───────────────────────────────────

/// Rein lesendes Prüfergebnis für den Restore-Assistenten.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupInspection {
    pub id: String,
    pub created_at: String,
    pub size_bytes: u64,
    pub project: String,
    pub files: Vec<String>,
}

/// Validiert ID, Manifest und SHA256 aller Dateien, ohne etwas zu verändern.
pub fn inspect(config: &ServerConfig, id: &str) -> Result<BackupInspection, String> {
    validate_id(id)?;
    let data_dir = crate::ops::data_dir(config);
    let dir = match config.mode {
        Mode::Native => native_backup_dir(&data_dir, id)?,
        _ => backup_dir(&data_dir, id)?,
    };
    if !dir.is_dir() {
        return Err(format!("Backup {id} wurde nicht gefunden."));
    }
    let manifest = read_manifest(&dir)?;
    verify_manifest(&dir, &manifest)?;
    let files: Vec<String> = manifest.files.keys().cloned().collect();
    Ok(BackupInspection {
        id: id.to_string(),
        created_at: manifest.created_at.clone(),
        size_bytes: manifest.files.values().map(|file| file.size).sum(),
        project: manifest.project.clone(),
        files,
    })
}

// ── Dispatcher (Docker unverändert, Native neu) ───────────────────────────

pub fn create(config: &ServerConfig) -> Result<BackupInfo, String> {
    match config.mode {
        Mode::Native => native_create(config),
        _ => docker_create(config),
    }
}

pub fn list(config: &ServerConfig) -> Vec<BackupInfo> {
    let data_dir = crate::ops::data_dir(config);
    match config.mode {
        Mode::Native => native_list(&data_dir),
        _ => docker_list(&data_dir),
    }
}

pub fn delete(config: &ServerConfig, id: &str) -> Result<(), String> {
    let data_dir = crate::ops::data_dir(config);
    match config.mode {
        Mode::Native => native_delete(&data_dir, id),
        _ => docker_delete(&data_dir, id),
    }
}

pub fn prune(config: &ServerConfig, keep: u32) -> Result<u32, String> {
    let data_dir = crate::ops::data_dir(config);
    match config.mode {
        Mode::Native => native_prune(&data_dir, keep),
        _ => docker_prune(&data_dir, keep),
    }
}

pub fn run_scheduled(config: &ServerConfig) -> Result<BackupInfo, String> {
    match config.mode {
        Mode::Native => native_run_scheduled(config),
        _ => docker_run_scheduled(config),
    }
}

pub fn restore(config: &ServerConfig, id: &str) -> Result<Vec<String>, String> {
    match config.mode {
        Mode::Native => native_restore(config, id),
        _ => docker_restore(config, id),
    }
}

pub fn set_schedule(
    config: &ServerConfig,
    schedule: &crate::settings::BackupSchedule,
) -> Result<(), String> {
    let data_dir = crate::ops::data_dir(config);
    match config.mode {
        Mode::Native => native_set_schedule(&data_dir, schedule),
        _ => docker_set_schedule(&data_dir, schedule),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{LivekitConfig, Mode, PortConfig};

    fn config() -> ServerConfig {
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
            data_dir: std::env::temp_dir()
                .join(format!("nexus-backup-test-{}", std::process::id()))
                .to_string_lossy()
                .to_string(),
        }
    }

    #[test]
    fn rejects_path_traversal_ids() {
        for id in ["..", "../x", "a/b", "a\\b", "", "a b"] {
            assert!(validate_id(id).is_err(), "akzeptiert: {id}");
        }
        assert!(validate_id("20260101T020000Z").is_ok());
    }

    #[test]
    fn manifest_roundtrip_and_sha() {
        let dir = std::env::temp_dir().join(format!("nexus-backup-sha-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("db.dump"), b"hallo").unwrap();
        let manifest = build_manifest(&dir, "nexus-test").unwrap();
        let file = manifest.files.get("db.dump").unwrap();
        assert_eq!(file.size, 5);
        assert_eq!(sha256_file(&dir.join("db.dump")).unwrap(), file.sha256);
        let text = serde_json::to_string(&manifest).unwrap();
        let parsed: BackupManifest = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed, manifest);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prune_keeps_newest_and_ignores_foreign_dirs() {
        let data_dir = PathBuf::from(&config().data_dir);
        let root = backups_root(&data_dir);
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        for id in ["20260101T000000Z", "20260102T000000Z", "20260103T000000Z"] {
            let dir = root.join(id);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("db.dump"), b"x").unwrap();
            let manifest = build_manifest(&dir, "nexus-test").unwrap();
            fs::write(
                dir.join("manifest.json"),
                serde_json::to_string(&manifest).unwrap(),
            )
            .unwrap();
        }
        fs::create_dir_all(root.join("not-a-backup")).unwrap();
        assert_eq!(docker_prune(&data_dir, 2).unwrap(), 1);
        let remaining = docker_list(&data_dir);
        assert_eq!(remaining.len(), 2);
        assert!(remaining[0].id > remaining[1].id);
        let _ = fs::remove_dir_all(&data_dir);
    }

    #[test]
    fn native_ids_cannot_escape_backup_root() {
        let data_dir =
            std::env::temp_dir().join(format!("nexus-native-backup-{}", std::process::id()));
        for id in ["..", "../x", r"a\b", "20260101T000000Z/../x"] {
            assert!(
                native_backup_dir(&data_dir, id).is_err(),
                "akzeptiert: {id}"
            );
        }
        let dir = native_backup_dir(&data_dir, "20260101T000000Z").unwrap();
        assert!(dir.starts_with(native_backups_root(&data_dir).canonicalize().unwrap()));
        let _ = fs::remove_dir_all(&data_dir);
    }

    #[test]
    fn archive_names_reject_traversal_and_absolute_paths() {
        assert!(validate_archive_name("./db.dump").is_ok());
        assert!(validate_archive_name("seaweed/blatt.bin").is_ok());
        for bad in ["../x", "../../x", "a/../b", "/abs/x", r"C:\x", r"..\x"] {
            assert!(validate_archive_name(bad).is_err(), "akzeptiert: {bad}");
        }
    }

    #[test]
    fn tar_roundtrip_restores_directory_contents() {
        let root = std::env::temp_dir().join(format!("nexus-native-tar-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let source = root.join("source");
        fs::create_dir_all(source.join("sub")).unwrap();
        fs::write(source.join("sub/file.bin"), b"hallo").unwrap();
        let archive = root.join("data.tar.gz");
        tar_dir(&source, &archive).unwrap();
        validate_archive(&archive).unwrap();
        let target = root.join("target");
        replace_dir_from_archive(&archive, &target).unwrap();
        assert_eq!(
            fs::read_to_string(target.join("sub/file.bin")).unwrap(),
            "hallo"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn native_prune_keeps_newest() {
        let data_dir =
            std::env::temp_dir().join(format!("nexus-native-prune-{}", std::process::id()));
        let root = native_backups_root(&data_dir);
        let _ = fs::remove_dir_all(&data_dir);
        fs::create_dir_all(&root).unwrap();
        for id in ["20260101T000000Z", "20260102T000000Z", "20260103T000000Z"] {
            let dir = root.join(id);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("db.dump"), b"x").unwrap();
            let manifest = build_manifest(&dir, "native").unwrap();
            fs::write(
                dir.join("manifest.json"),
                serde_json::to_string(&manifest).unwrap(),
            )
            .unwrap();
        }
        assert_eq!(native_prune(&data_dir, 2).unwrap(), 1);
        assert_eq!(native_list(&data_dir).len(), 2);
        let _ = fs::remove_dir_all(&data_dir);
    }

    #[test]
    fn native_manifest_includes_db_dump_and_config() {
        let dir =
            std::env::temp_dir().join(format!("nexus-native-manifest-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("db.dump"), b"dump").unwrap();
        fs::write(dir.join("seaweed.tar.gz"), b"tar").unwrap();
        fs::write(dir.join("config.tar.gz"), b"cfg").unwrap();
        let manifest = build_manifest(&dir, "native").unwrap();
        assert_eq!(manifest.version, BACKUP_VERSION);
        assert_eq!(manifest.project, "native");
        assert!(manifest.files.contains_key("db.dump"));
        assert!(manifest.files.contains_key("seaweed.tar.gz"));
        assert!(manifest.files.contains_key("config.tar.gz"));
        verify_manifest(&dir, &manifest).unwrap();
        fs::write(dir.join("db.dump"), b"manipuliert").unwrap();
        assert!(verify_manifest(&dir, &manifest).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    fn write_config_fixture(data_dir: &Path) {
        fs::create_dir_all(data_dir.join("native/config")).unwrap();
        fs::write(
            data_dir.join("manager.json"),
            r#"{"mode":"native","dataDir":"C:\\x","token":"geheim","ports":{"http":1,"https":2}}"#,
        )
        .unwrap();
        fs::write(
            data_dir.join("offsite.json"),
            r#"{"enabled":true,"destination":"D:\\x","passphraseFile":"C:\\p.txt"}"#,
        )
        .unwrap();
        fs::write(
            data_dir.join("alert.json"),
            r#"{"enabled":true,"ntfyUrl":"https://ntfy.sh","ntfyTopic":"geheim"}"#,
        )
        .unwrap();
        fs::write(
            data_dir.join("native/config/Caddyfile"),
            "http://127.0.0.1:18080 {\n\tbind 127.0.0.1\n}\n",
        )
        .unwrap();
        fs::write(
            data_dir.join("native/config/livekit.yaml"),
            "port: 17880\nkeys:\n  \"api-key\": \"super-secret\"\n",
        )
        .unwrap();
    }

    #[test]
    fn config_manifest_is_versioned_and_free_of_secrets() {
        let root =
            std::env::temp_dir().join(format!("nexus-config-manifest-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let data_dir = root.join("data");
        let dir = root.join("backup");
        fs::create_dir_all(&dir).unwrap();
        write_config_fixture(&data_dir);
        // offsite-mirror.json bewusst nicht vorhanden -> Warnung, kein Fehler.

        let warnings = write_config_manifest(&data_dir, &dir).unwrap();
        assert!(warnings.iter().any(|w| w.contains("offsite-mirror.json")));

        let manifest_dir = dir.join(CONFIG_MANIFEST_DIR);
        assert!(manifest_dir.join("README.txt").is_file());
        assert!(manifest_dir.join("manager.json").is_file());
        assert!(manifest_dir.join("native-config-Caddyfile").is_file());
        assert!(manifest_dir.join("native-config-livekit.yaml").is_file());

        let manager = fs::read_to_string(manifest_dir.join("manager.json")).unwrap();
        assert!(manager.contains("[redigiert]"), "{manager}");
        assert!(!manager.contains("geheim"), "{manager}");

        let alert = fs::read_to_string(manifest_dir.join("alert.json")).unwrap();
        assert!(!alert.contains("geheim"), "{alert}");

        let livekit = fs::read_to_string(manifest_dir.join("native-config-livekit.yaml")).unwrap();
        assert!(!livekit.contains("super-secret"), "{livekit}");
        assert!(livekit.contains("[redigiert]"), "{livekit}");

        let caddy = fs::read_to_string(manifest_dir.join("native-config-Caddyfile")).unwrap();
        assert!(caddy.contains("127.0.0.1:18080"), "{caddy}");

        let readme = fs::read_to_string(manifest_dir.join("README.txt")).unwrap();
        assert!(readme.contains(CONFIG_MANIFEST_VERSION), "{readme}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn manifest_covers_config_manifest_files() {
        let root = std::env::temp_dir().join(format!("nexus-config-inc-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let data_dir = root.join("data");
        let dir = root.join("backup");
        fs::create_dir_all(&dir).unwrap();
        write_config_fixture(&data_dir);
        fs::write(dir.join("db.dump"), b"dump").unwrap();
        write_config_manifest(&data_dir, &dir).unwrap();

        let manifest = build_manifest(&dir, "native").unwrap();
        assert!(manifest
            .files
            .keys()
            .any(|name| name == "config-manifest/manager.json"));
        assert!(manifest
            .files
            .keys()
            .any(|name| name.starts_with("config-manifest/")));
        // Manifest selbst ist nie Teil des Manifests.
        assert!(!manifest.files.contains_key("manifest.json"));
        verify_manifest(&dir, &manifest).unwrap();

        // Manipulation in einem Unterordner wird erkannt.
        fs::write(
            dir.join(CONFIG_MANIFEST_DIR).join("manager.json"),
            b"manipuliert",
        )
        .unwrap();
        assert!(verify_manifest(&dir, &manifest).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn config_manifest_tolerates_missing_configuration() {
        let root = std::env::temp_dir().join(format!("nexus-config-empty-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let dir = root.join("backup");
        fs::create_dir_all(&dir).unwrap();
        // Frischer Rechner: keine Konfiguration vorhanden.
        let warnings = write_config_manifest(&root.join("missing-data"), &dir).unwrap();
        assert_eq!(warnings.len(), CONFIG_MANIFEST_FILES.len());
        assert!(dir.join(CONFIG_MANIFEST_DIR).join("README.txt").is_file());
        let _ = fs::remove_dir_all(&root);
    }

    fn daily_ids(count: i64, last_day: chrono::NaiveDate) -> Vec<String> {
        (0..count)
            .rev()
            .map(|offset| {
                let day = last_day - chrono::Duration::days(offset);
                format!("{}T020000Z", day.format("%Y%m%d"))
            })
            .collect()
    }

    #[test]
    fn gfs_selection_keeps_seven_four_twelve_buckets() {
        // 20 tägliche Sicherungen im Juni 2026.
        let ids = daily_ids(20, chrono::NaiveDate::from_ymd_opt(2026, 6, 20).unwrap());
        let (keep, delete) = gfs_selection(&ids, GfsKeep::default());
        // Keine ID doppelt, vollständige Partition.
        let mut all: Vec<&String> = keep.iter().chain(delete.iter()).collect();
        all.sort();
        let mut expected: Vec<&String> = ids.iter().collect();
        expected.sort();
        assert_eq!(all, expected);
        // Neueste immer behalten.
        assert!(keep.contains(&"20260620T020000Z".to_string()));
        // Bucket-Logik: 7 Tage + 4 Wochen + 12 Monate deckt 8 ab.
        assert_eq!(keep.len(), 8);
        assert_eq!(delete.len(), 12);
        // Alle vier Wochen-Montage sind vertreten.
        assert!(keep.contains(&"20260607T020000Z".to_string()));
    }

    #[test]
    fn gfs_selection_picks_newest_per_day() {
        let ids = vec![
            "20260601T020000Z".to_string(),
            "20260601T120000Z".to_string(),
            "20260601T220000Z".to_string(),
        ];
        let keep = GfsKeep {
            daily: 1,
            weekly: 1,
            monthly: 1,
        };
        let (selected, deleted) = gfs_selection(&ids, keep);
        assert_eq!(selected, vec!["20260601T220000Z".to_string()]);
        assert_eq!(deleted.len(), 2);
        assert!(deleted.contains(&"20260601T020000Z".to_string()));
        assert!(deleted.contains(&"20260601T120000Z".to_string()));
    }

    #[test]
    fn gfs_selection_ignores_foreign_names_and_handles_empty() {
        let ids = vec![
            "not-a-backup".to_string(),
            "20260101T000000Z".to_string(),
            "..".to_string(),
        ];
        let (keep, delete) = gfs_selection(&ids, GfsKeep::default());
        assert_eq!(keep, vec!["20260101T000000Z".to_string()]);
        assert!(delete.is_empty());
        let (keep, delete) = gfs_selection(&[], GfsKeep::default());
        assert!(keep.is_empty() && delete.is_empty());
    }

    #[test]
    fn gfs_selection_keep_zero_deletes_all() {
        let ids = daily_ids(3, chrono::NaiveDate::from_ymd_opt(2026, 6, 20).unwrap());
        let keep = GfsKeep {
            daily: 0,
            weekly: 0,
            monthly: 0,
        };
        let (selected, deleted) = gfs_selection(&ids, keep);
        assert!(selected.is_empty());
        assert_eq!(deleted.len(), 3);
    }

    #[test]
    fn gfs_daily_never_below_configured_keep() {
        let keep = GfsKeep::default().with_minimum_daily(20);
        assert_eq!(keep.daily, 20);
        assert_eq!(keep.weekly, 4);
        assert_eq!(keep.monthly, 12);
        assert_eq!(GfsKeep::default().with_minimum_daily(0).daily, 7);
    }

    #[test]
    fn week_key_uses_monday() {
        let monday = chrono::NaiveDate::from_ymd_opt(2026, 6, 1)
            .unwrap()
            .and_hms_opt(10, 0, 0)
            .unwrap();
        let sunday = chrono::NaiveDate::from_ymd_opt(2026, 6, 7)
            .unwrap()
            .and_hms_opt(10, 0, 0)
            .unwrap();
        assert_eq!(week_key(monday), "2026-06-01");
        assert_eq!(week_key(sunday), "2026-06-01");
    }

    #[test]
    fn gfs_prune_deletes_only_foreign_safe_entries() {
        let data_dir =
            std::env::temp_dir().join(format!("nexus-gfs-prune-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data_dir);
        let root = native_backups_root(&data_dir);
        fs::create_dir_all(&root).unwrap();
        let ids = daily_ids(20, chrono::NaiveDate::from_ymd_opt(2026, 6, 20).unwrap());
        for id in &ids {
            let dir = root.join(id);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("db.dump"), b"x").unwrap();
            let manifest = build_manifest(&dir, "native").unwrap();
            fs::write(
                dir.join("manifest.json"),
                serde_json::to_string(&manifest).unwrap(),
            )
            .unwrap();
        }
        // Fremder Ordner bleibt unangetastet.
        fs::create_dir_all(root.join("not-a-backup")).unwrap();

        let deleted = gfs_prune_in_root(&root, GfsKeep::default()).unwrap();
        assert_eq!(deleted, 12);
        assert_eq!(native_list(&data_dir).len(), 8);
        assert!(root.join("not-a-backup").is_dir());
        assert!(root.join("20260620T020000Z").is_dir());
        let _ = fs::remove_dir_all(&data_dir);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "real: legt den Task 'Nexus Native Backup' an/entfernt ihn (per-user)"]
    fn live_native_backup_schedule_task_roundtrip() {
        struct Cleanup;
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = tasks::delete(tasks::BACKUP_TASK);
            }
        }
        let _cleanup = Cleanup;

        let data_dir =
            std::env::temp_dir().join(format!("nexus-schedule-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data_dir);
        fs::create_dir_all(&data_dir).unwrap();
        let exe = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target/debug/nexus-manager.exe");
        assert!(exe.is_file(), "Manager-Exe fehlt: {}", exe.display());
        let _ = tasks::delete(tasks::BACKUP_TASK);

        let enabled = crate::settings::BackupSchedule {
            enabled: true,
            time: "02:30".into(),
            keep: 3,
        };
        native_set_schedule_with_exe(&data_dir, &enabled, &exe).unwrap();
        assert!(tasks::exists(tasks::BACKUP_TASK), "Backup-Task fehlt");
        let details = tasks::details(tasks::BACKUP_TASK).unwrap();
        assert!(
            details.contains("--native-backup"),
            "Task-Aktion ohne Flag: {details}"
        );

        let disabled = crate::settings::BackupSchedule {
            enabled: false,
            ..enabled
        };
        native_set_schedule_with_exe(&data_dir, &disabled, &exe).unwrap();
        assert!(
            !tasks::exists(tasks::BACKUP_TASK),
            "Backup-Task blieb nach Disable bestehen"
        );
        let saved = crate::settings::load(&data_dir);
        assert!(!saved.backup_schedule.enabled);
        assert_eq!(saved.backup_schedule.keep, 3);
        let _ = fs::remove_dir_all(&data_dir);
    }
}
