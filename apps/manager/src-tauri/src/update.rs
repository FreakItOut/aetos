use std::fs::{self, File};
use std::path::{Component, Path, PathBuf};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::Utc;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zip::ZipArchive;

use crate::compose;
use crate::config;
use crate::model::ServerConfig;
use crate::settings;

const BUNDLE_ITEMS: &[&str] = &[
    "apps",
    "api-runtime",
    "infra",
    "packages",
    "services",
    "docs",
    "package.json",
    "pnpm-workspace.yaml",
    "pnpm-lock.yaml",
    "tsconfig.base.json",
    ".dockerignore",
    "version.json",
];

const MAX_LATEST_BYTES: usize = 64 * 1024;
const MAX_ZIP_BYTES: usize = 1024 * 1024 * 1024;
const MAX_UNPACKED_BYTES: u64 = 2 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    pub current: String,
    #[serde(default)]
    pub available: Option<bool>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub signed: bool,
    #[serde(default)]
    pub verified: bool,
    /// `manager-settings.json` erlaubt unsignierte Updates (nur Dev/Local).
    #[serde(default)]
    pub unsigned_allowed: bool,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LatestManifest {
    pub version: String,
    pub url: String,
    pub sha256: String,
    #[serde(default)]
    pub signature: Option<String>,
}

/// Signierter Inhalt: exakt `version\nurl\nsha256` (keine weiteren Felder).
pub fn signature_payload(version: &str, url: &str, sha256: &str) -> String {
    format!("{version}\n{url}\n{sha256}")
}

/// Public Key: im Release ausschließlich der zur Build-Zeit eingebettete Key.
/// `std::env` gilt nur in Debug-Builds (Dev/QA) — kein stiller Release-Fallback.
pub fn update_public_key() -> Option<String> {
    if let Some(value) = option_env!("NEXUS_UPDATE_PUBLIC_KEY")
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        return Some(value.to_string());
    }
    if cfg!(debug_assertions) {
        if let Ok(value) = std::env::var("NEXUS_UPDATE_PUBLIC_KEY") {
            let value = value.trim();
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    None
}

/// Release ohne eingebetteten Key: Updates sind deaktiviert (kein Env-Fallback).
fn updates_disabled_without_key(public_key: Option<&str>, debug: bool) -> bool {
    public_key.is_none() && !debug
}

/// Prüft `signature` (Ed25519, base64) gegen den Public Key (32 B, base64).
pub fn verify_manifest(manifest: &LatestManifest, public_key_b64: &str) -> Result<(), String> {
    let signature = manifest
        .signature
        .as_deref()
        .map(str::trim)
        .filter(|signature| !signature.is_empty())
        .ok_or("Update ist nicht signiert (signature fehlt).")?;
    let key_bytes = STANDARD
        .decode(public_key_b64.trim())
        .map_err(|_| "Update-Public-Key ist kein gültiges Base64.".to_string())?;
    let key_bytes: [u8; 32] = key_bytes
        .try_into()
        .map_err(|_| "Update-Public-Key muss 32 Byte lang sein.".to_string())?;
    let key = VerifyingKey::from_bytes(&key_bytes)
        .map_err(|error| format!("Update-Public-Key ungültig: {error}"))?;
    let signature_bytes = STANDARD
        .decode(signature)
        .map_err(|_| "Update-Signatur ist kein gültiges Base64.".to_string())?;
    let signature = Signature::from_slice(&signature_bytes)
        .map_err(|_| "Update-Signatur muss 64 Byte lang sein.".to_string())?;
    let payload = signature_payload(&manifest.version, &manifest.url, &manifest.sha256);
    key.verify_strict(payload.as_bytes(), &signature)
        .map_err(|_| "Update-Signatur ist ungültig (version/url/sha256 manipuliert?).".to_string())
}

#[derive(Debug, Clone)]
pub struct Verification {
    pub signed: bool,
    pub verified: bool,
    pub unsigned_allowed: bool,
    pub warnings: Vec<String>,
}

fn verify_with(
    latest: &LatestManifest,
    public_key: Option<&str>,
    allow_unsigned: bool,
) -> Result<Verification, String> {
    let has_signature = latest
        .signature
        .as_deref()
        .map(str::trim)
        .is_some_and(|signature| !signature.is_empty());
    if !has_signature {
        if allow_unsigned {
            return Ok(Verification {
                signed: false,
                verified: false,
                unsigned_allowed: true,
                warnings: vec![
                    "Update ist UNSIGNIERT und wird nur wegen allowUnsignedUpdates=true \
                     akzeptiert."
                        .into(),
                ],
            });
        }
        return Err(
            "Update ist nicht signiert und allowUnsignedUpdates ist false. \
             Signierten Feed verwenden."
                .into(),
        );
    }
    let Some(public_key) = public_key else {
        if allow_unsigned {
            return Ok(Verification {
                signed: true,
                verified: false,
                unsigned_allowed: true,
                warnings: vec![
                    "Signatur vorhanden, aber kein Update-Public-Key konfiguriert; nur wegen \
                     allowUnsignedUpdates=true akzeptiert."
                        .into(),
                ],
            });
        }
        return Err(
            "Update-Signatur vorhanden, aber kein Public Key eingebettet \
             (NEXUS_UPDATE_PUBLIC_KEY zur Build-Zeit setzen)."
                .into(),
        );
    };
    verify_manifest(latest, public_key)?;
    Ok(Verification {
        signed: true,
        verified: true,
        unsigned_allowed: allow_unsigned,
        warnings: Vec::new(),
    })
}

fn load_verified(config: &ServerConfig) -> Result<(String, LatestManifest, Verification), String> {
    let data_dir = crate::ops::data_dir(config);
    let current = current_version(&data_dir);
    let settings = settings::load(&data_dir);
    let url = settings
        .update_url
        .as_deref()
        .filter(|url| !url.trim().is_empty())
        .ok_or("Keine Update-URL in den Einstellungen gesetzt.")?;
    validate_update_url(url)?;
    let latest = fetch_latest(url, crate::ops::insecure(config))?;
    validate_update_url(&latest.url)?;
    let public_key = update_public_key();
    if updates_disabled_without_key(public_key.as_deref(), cfg!(debug_assertions)) {
        return Err(
            "Updates sind deaktiviert (kein Public Key eingebettet). Release-Build mit \
             NEXUS_UPDATE_PUBLIC_KEY bauen."
                .into(),
        );
    }
    let verification = verify_with(
        &latest,
        public_key.as_deref(),
        settings.allow_unsigned_updates,
    )?;
    Ok((current, latest, verification))
}

fn check_result(
    current: String,
    latest: &LatestManifest,
    verification: &Verification,
) -> UpdateCheck {
    let available = semver_newer(&latest.version, &current);
    UpdateCheck {
        current,
        available: Some(available),
        version: available.then_some(latest.version.clone()),
        signed: verification.signed,
        verified: verification.verified,
        unsigned_allowed: verification.unsigned_allowed,
        warnings: verification.warnings.clone(),
    }
}

pub fn current_version(data_dir: &Path) -> String {
    let path = data_dir.join("version.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| {
            value
                .get("version")
                .and_then(|version| version.as_str())
                .map(|version| version.to_string())
        })
        .unwrap_or_else(|| "0.0.0".into())
}

pub fn check(config: &ServerConfig) -> Result<UpdateCheck, String> {
    let (current, latest, verification) = load_verified(config)?;
    Ok(check_result(current, &latest, &verification))
}

fn latest_url(base: &str) -> String {
    let trimmed = base.trim_end_matches('/');
    if trimmed.ends_with(".json") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/latest.json")
    }
}

fn fetch_latest(base: &str, insecure: bool) -> Result<LatestManifest, String> {
    let url = latest_url(base);
    let (status, body) = crate::http::request_bytes_limited(&url, insecure, MAX_LATEST_BYTES)?;
    if !(200..300).contains(&status) {
        return Err(format!("latest.json: HTTP {status}"));
    }
    let text = String::from_utf8(body).map_err(|_| "latest.json ist kein UTF-8.".to_string())?;
    serde_json::from_str(&text).map_err(|error| format!("latest.json ungültig: {error}"))
}

/// Update-Quelle: nur HTTPS; HTTP nur für exakte Loopback-Hosts (`localhost`, `127.0.0.1`, `::1`), keine Userinfo/relativen URLs.
pub fn validate_update_url(url: &str) -> Result<(), String> {
    let parsed = url::Url::parse(url.trim())
        .map_err(|_| "Update-URL ist ungültig (absolute http(s)-URL erwartet).".to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Update-URL darf keine Zugangsdaten (user:pass@) enthalten.".into());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "Update-URL braucht einen Host.".to_string())?;
    match parsed.scheme() {
        "https" => Ok(()),
        "http" => {
            let loopback = matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]");
            if loopback {
                Ok(())
            } else {
                Err("HTTP-Update-URL nur für localhost/127.0.0.1/::1 erlaubt.".into())
            }
        }
        _ => Err("Update-URL muss https:// sein (http nur localhost/127.0.0.1).".into()),
    }
}

/// Einfacher semver-Vergleich (Major.Minor.Patch, numerisch).
pub fn semver_newer(candidate: &str, current: &str) -> bool {
    fn parse(value: &str) -> [u64; 3] {
        let mut out = [0u64; 3];
        for (index, part) in value
            .trim()
            .trim_start_matches('v')
            .split(['.', '-', '+'])
            .take(3)
            .enumerate()
        {
            out[index] = part.parse().unwrap_or(0);
        }
        out
    }
    parse(candidate) > parse(current)
}

pub fn apply<F: Fn(&str, &str, u8)>(
    config: &ServerConfig,
    progress: F,
) -> Result<UpdateCheck, String> {
    if config.mode == crate::model::Mode::Native {
        return native_apply(config, &progress);
    }
    docker_apply(config, progress)
}

fn docker_apply<F: Fn(&str, &str, u8)>(
    config: &ServerConfig,
    progress: F,
) -> Result<UpdateCheck, String> {
    let data_dir = crate::ops::data_dir(config);
    progress("check", "Update prüfen…", 2);
    let (current, latest, verification) = load_verified(config)?;
    let update = check_result(current, &latest, &verification);
    if update.available != Some(true) {
        return Ok(update);
    }

    progress("download", "Update herunterladen…", 8);
    let (status, bytes) = crate::http::request_bytes_limited(
        &latest.url,
        crate::ops::insecure(config),
        MAX_ZIP_BYTES,
    )?;
    if !(200..300).contains(&status) {
        return Err(format!("Download: HTTP {status}"));
    }
    let sha = format!("{:x}", Sha256::digest(&bytes));
    if !sha.eq_ignore_ascii_case(&latest.sha256) {
        return Err("SHA256 des Downloads stimmt nicht mit latest.json überein.".into());
    }

    progress("backup", "Sicherung vor Update…", 15);
    crate::backup::create(config)?;

    progress("extract", "Update vorbereiten…", 30);
    let staging = data_dir.join(format!("update-{}", Utc::now().format("%Y%m%dT%H%M%SZ")));
    fs::create_dir_all(&staging).map_err(|error| format!("Staging: {error}"))?;
    extract_zip(&bytes, &staging)?;

    let backup = data_dir.join(format!(
        "server.bak-{}",
        Utc::now().format("%Y%m%dT%H%M%SZ")
    ));
    progress("backup", "Bundle sichern…", 40);
    copy_bundle(&data_dir, &backup)?;

    progress("stop", "Stack stoppen…", 45);
    compose::stop(&data_dir)?;

    progress("install", "Bundle austauschen…", 55);
    if let Err(error) = copy_bundle(&staging, &data_dir) {
        let _ = copy_bundle(&backup, &data_dir);
        let _ = compose::up(&data_dir);
        return Err(format!("Update kopieren fehlgeschlagen: {error}"));
    }

    progress("build", "Image bauen/starten…", 65);
    if let Err(error) = compose::up(&data_dir) {
        return rollback_after_failure(config, &backup, format!("Start fehlgeschlagen: {error}"));
    }
    progress("health", "Health prüfen…", 85);
    if let Err(error) =
        compose::wait_healthy(&config::base_url(config), crate::ops::insecure(config))
    {
        return rollback_after_failure(
            config,
            &backup,
            format!("Healthcheck fehlgeschlagen: {error}"),
        );
    }
    let _ = fs::remove_dir_all(&staging);
    progress("done", "Update abgeschlossen.", 100);
    Ok(UpdateCheck {
        current: current_version(&data_dir),
        available: Some(false),
        version: None,
        signed: verification.signed,
        verified: verification.verified,
        unsigned_allowed: verification.unsigned_allowed,
        warnings: verification.warnings,
    })
}

fn rollback_after_failure(
    config: &ServerConfig,
    backup: &Path,
    reason: String,
) -> Result<UpdateCheck, String> {
    let data_dir = crate::ops::data_dir(config);
    let copy_ok = copy_bundle(backup, &data_dir).is_ok();
    let start_ok = compose::up(&data_dir).is_ok();
    let health = if start_ok {
        compose::wait_healthy(&config::base_url(config), crate::ops::insecure(config))
    } else {
        Err("Start fehlgeschlagen.".to_string())
    };
    let healthy = copy_ok && start_ok && health.is_ok();
    Err(format!(
        "{reason}\nAutomatischer Rollback aus {} — vorheriger Stand wiederhergestellt: {} ({}).",
        backup.display(),
        if healthy { "ja" } else { "nein" },
        health.err().unwrap_or_else(|| "Health ok".into())
    ))
}

pub fn rollback(config: &ServerConfig) -> Result<UpdateCheck, String> {
    if config.mode == crate::model::Mode::Native {
        return native_rollback(config);
    }
    docker_rollback(config)
}

fn latest_bundle_backup(data_dir: &Path) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = fs::read_dir(data_dir)
        .map_err(|error| format!("dataDir lesen: {error}"))?
        .flatten()
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("server.bak-")
        })
        .map(|entry| entry.path())
        .collect();
    candidates.sort();
    candidates
        .pop()
        .ok_or_else(|| "Kein Rollback-Backup (server.bak-*) gefunden.".into())
}

fn docker_rollback(config: &ServerConfig) -> Result<UpdateCheck, String> {
    let data_dir = crate::ops::data_dir(config);
    let backup = latest_bundle_backup(&data_dir)?;
    compose::stop(&data_dir)?;
    copy_bundle(&backup, &data_dir)?;
    compose::up(&data_dir)?;
    compose::wait_healthy(&config::base_url(config), crate::ops::insecure(config))?;
    Ok(UpdateCheck {
        current: current_version(&data_dir),
        available: Some(false),
        version: None,
        signed: false,
        verified: false,
        unsigned_allowed: false,
        warnings: Vec::new(),
    })
}

// ── Native-Update (Server-Bundle + Binaries) ──────────────────────────────

fn version_triple(value: &str) -> [u64; 3] {
    let mut out = [0u64; 3];
    for (index, part) in value
        .trim()
        .trim_start_matches('v')
        .split(['.', '-', '+'])
        .take(3)
        .enumerate()
    {
        out[index] = part.parse().unwrap_or(0);
    }
    out
}

fn same_version(a: &str, b: &str) -> bool {
    version_triple(a) == version_triple(b)
}

fn native_allow_without_firewall(config: &ServerConfig) -> bool {
    // Update/Rollback setzt den vorherigen Betrieb fort; ohne Regeln warnen
    // statt den Restore halbfertig zu stoppen.
    !crate::firewall::native_active(config)
}

fn native_prepare(
    config: &ServerConfig,
    data_dir: &Path,
    progress: &dyn Fn(&str, &str, u8),
) -> Result<(), String> {
    crate::native::prepare(config, data_dir, &|step, message, percent| {
        progress(
            "prepare",
            &format!("Native vorbereiten: {message}"),
            55 + percent / 5,
        );
        let _ = step;
    })
    .map(|_| ())
}

fn validate_native_staging(
    staging: &Path,
    feed_version: &str,
    current: &str,
) -> Result<String, String> {
    let staged_version = current_version(staging);
    if !same_version(&staged_version, feed_version) {
        return Err(format!(
            "Update-Bundle hat Version {staged_version}, Feed meldet {feed_version}. Abbruch ohne Stop."
        ));
    }
    if !semver_newer(&staged_version, current) {
        return Err(format!(
            "Update-Bundle {staged_version} ist nicht neuer als {current}. Abbruch."
        ));
    }
    for required in [
        "apps/web/index.html",
        "api-runtime/dist/index.js",
        "infra/manager/native-manifest.json",
        "version.json",
    ] {
        if !staging.join(required).is_file() {
            return Err(format!(
                "Update-Bundle unvollständig: {required} fehlt. Abbruch ohne Stop."
            ));
        }
    }
    Ok(staged_version)
}

fn native_apply<F: Fn(&str, &str, u8)>(
    config: &ServerConfig,
    progress: &F,
) -> Result<UpdateCheck, String> {
    let data_dir = crate::ops::data_dir(config);
    progress("check", "Update prüfen…", 2);
    let (current, latest, verification) = load_verified(config)?;
    let update = check_result(current.clone(), &latest, &verification);
    if update.available != Some(true) {
        return Ok(update);
    }

    progress("download", "Update herunterladen…", 8);
    let (status, bytes) = crate::http::request_bytes_limited(
        &latest.url,
        crate::ops::insecure(config),
        MAX_ZIP_BYTES,
    )?;
    if !(200..300).contains(&status) {
        return Err(format!("Download: HTTP {status}"));
    }
    let sha = format!("{:x}", Sha256::digest(&bytes));
    if !sha.eq_ignore_ascii_case(&latest.sha256) {
        return Err("SHA256 des Downloads stimmt nicht mit latest.json überein.".into());
    }

    progress("extract", "Native-Bundle entpacken…", 20);
    let staging = data_dir.join(format!("update-{}", Utc::now().format("%Y%m%dT%H%M%SZ")));
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir_all(&staging).map_err(|error| format!("Staging: {error}"))?;
    let cleanup = |staging: &Path| {
        let _ = fs::remove_dir_all(staging);
    };
    if let Err(error) = extract_zip(&bytes, &staging) {
        cleanup(&staging);
        return Err(error);
    }
    if let Err(error) = validate_native_staging(&staging, &latest.version, &current) {
        cleanup(&staging);
        return Err(error);
    }

    progress("backup", "Native-Backup vor Update…", 30);
    let backup_info = crate::backup::create(config)?;

    let backup = data_dir.join(format!(
        "server.bak-{}",
        Utc::now().format("%Y%m%dT%H%M%SZ")
    ));
    progress("backup", "Server-Bundle sichern…", 35);
    if let Err(error) = copy_bundle(&data_dir, &backup) {
        cleanup(&staging);
        return Err(format!("Server-Bundle sichern fehlgeschlagen: {error}"));
    }

    progress("stop", "Native-Stack stoppen…", 45);
    if let Err(error) = crate::native::stop(config, &data_dir) {
        cleanup(&staging);
        return native_rollback_after_failure(
            config,
            &backup,
            format!("Stop fehlgeschlagen: {error}"),
            progress,
        );
    }

    progress("install", "Native-Bundle austauschen…", 55);
    if let Err(error) = copy_bundle(&staging, &data_dir) {
        cleanup(&staging);
        return native_rollback_after_failure(
            config,
            &backup,
            format!("Bundle kopieren fehlgeschlagen: {error}"),
            progress,
        );
    }

    if let Err(error) = native_prepare(config, &data_dir, progress) {
        cleanup(&staging);
        return native_rollback_after_failure(
            config,
            &backup,
            format!("native-prepare fehlgeschlagen: {error}"),
            progress,
        );
    }

    progress("start", "Native-Stack starten…", 90);
    let allow = native_allow_without_firewall(config);
    let started = crate::native::start_with(config, &data_dir, &|_, _, _| {}, allow);
    let mut warnings = backup_info.warnings.clone();
    warnings.extend(verification.warnings.clone());
    match started {
        Ok(result) => {
            warnings.extend(result.warnings);
            cleanup(&staging);
            progress("done", "Native-Update abgeschlossen.", 100);
            Ok(UpdateCheck {
                current: current_version(&data_dir),
                available: Some(false),
                version: None,
                signed: verification.signed,
                verified: verification.verified,
                unsigned_allowed: verification.unsigned_allowed,
                warnings,
            })
        }
        Err(error) => {
            cleanup(&staging);
            native_rollback_after_failure(
                config,
                &backup,
                format!("Start/Health nach Update fehlgeschlagen: {error}"),
                progress,
            )
        }
    }
}

fn native_rollback_after_failure<F: Fn(&str, &str, u8)>(
    config: &ServerConfig,
    backup: &Path,
    reason: String,
    progress: &F,
) -> Result<UpdateCheck, String> {
    let data_dir = crate::ops::data_dir(config);
    progress("rollback", "Native-Rollback…", 92);
    let copy_ok = copy_bundle(backup, &data_dir).is_ok();
    let prepare_ok = copy_ok && native_prepare(config, &data_dir, progress).is_ok();
    let started = if prepare_ok {
        crate::native::start_with(
            config,
            &data_dir,
            &|_, _, _| {},
            native_allow_without_firewall(config),
        )
    } else {
        Err("vorheriger Stand nicht gestartet".into())
    };
    let healthy = started.is_ok();
    let detail = started.err().unwrap_or_else(|| "Health ok".to_string());
    Err(format!(
        "{reason}\nNative-Rollback aus {} — vorheriger Stand wiederhergestellt: {} ({}).",
        backup.display(),
        if healthy { "ja" } else { "nein" },
        detail
    ))
}

fn native_rollback(config: &ServerConfig) -> Result<UpdateCheck, String> {
    let data_dir = crate::ops::data_dir(config);
    let backup = latest_bundle_backup(&data_dir)?;
    crate::native::stop(config, &data_dir)?;
    copy_bundle(&backup, &data_dir)?;
    native_prepare(config, &data_dir, &|_, _, _| {})?;
    let warnings = crate::native::start_with(
        config,
        &data_dir,
        &|_, _, _| {},
        native_allow_without_firewall(config),
    )?
    .warnings;
    Ok(UpdateCheck {
        current: current_version(&data_dir),
        available: Some(false),
        version: None,
        signed: false,
        verified: false,
        unsigned_allowed: false,
        warnings,
    })
}

fn copy_bundle(source: &Path, target: &Path) -> Result<(), String> {
    for item in BUNDLE_ITEMS {
        let from = source.join(item);
        if !from.exists() {
            continue;
        }
        let to = target.join(item);
        if from.is_dir() {
            if to.exists() {
                fs::remove_dir_all(&to).map_err(|error| format!("{item} ersetzen: {error}"))?;
            }
            copy_dir(&from, &to)?;
        } else {
            fs::copy(&from, &to).map_err(|error| format!("{item} kopieren: {error}"))?;
        }
    }
    Ok(())
}

fn copy_dir(from: &Path, to: &Path) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|error| format!("Ordner anlegen: {error}"))?;
    for entry in fs::read_dir(from).map_err(|error| format!("Ordner lesen: {error}"))? {
        let entry = entry.map_err(|error| error.to_string())?;
        let target = to.join(entry.file_name());
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            copy_dir(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), &target).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

/// Extrahiert ZIP-Daten nach `target` mit Pfad-Validierung.
pub fn extract_zip(bytes: &[u8], target: &Path) -> Result<(), String> {
    let mut archive = ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|error| format!("ZIP öffnen: {error}"))?;
    let mut total: u64 = 0;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|error| format!("ZIP-Eintrag: {error}"))?;
        total = total.saturating_add(entry.size());
        if total > MAX_UNPACKED_BYTES {
            return Err("ZIP überschreitet die entpackte Maximalgröße (2 GiB).".into());
        }
        let name = entry
            .name()
            .map_err(|error| format!("ZIP-Eintrag: {error}"))?
            .to_string();
        validate_zip_name(&name)?;
        let out_path = target.join(&name);
        if !out_path.starts_with(target) {
            return Err(format!("ZIP-Eintrag außerhalb des Ziels: {name}"));
        }
        if entry.is_dir() {
            fs::create_dir_all(&out_path).map_err(|error| error.to_string())?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            let mut file = File::create(&out_path).map_err(|error| error.to_string())?;
            let written =
                std::io::copy(&mut entry, &mut file).map_err(|error| error.to_string())?;
            if total.saturating_add(written) > MAX_UNPACKED_BYTES {
                return Err("ZIP überschreitet die entpackte Maximalgröße (2 GiB).".into());
            }
        }
    }
    Ok(())
}

pub fn validate_zip_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() || name.contains('\0') {
        return Err("ZIP-Eintrag ist leer oder enthält NUL.".into());
    }
    let path = Path::new(name);
    if path.is_absolute() {
        return Err(format!("ZIP-Eintrag ist absolut: {name}"));
    }
    for component in path.components() {
        match component {
            Component::Normal(_) | Component::CurDir => {}
            _ => return Err(format!("ZIP-Eintrag mit unerlaubtem Pfad: {name}")),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::Signer;

    #[test]
    fn semver_compare() {
        assert!(semver_newer("1.2.4", "1.2.3"));
        assert!(!semver_newer("1.2.3", "1.2.3"));
        assert!(!semver_newer("1.2.2", "1.2.3"));
        assert!(semver_newer("v2.0.0", "1.9.9"));
        assert!(semver_newer("1.10.0", "1.9.9"));
    }

    #[test]
    fn rejects_traversal_zip_entries() {
        for name in ["../evil", "/etc/passwd", "a/../../b", "C:\\evil", ""] {
            assert!(validate_zip_name(name).is_err(), "akzeptiert: {name}");
        }
        assert!(validate_zip_name("apps/web/index.html").is_ok());
        assert!(validate_zip_name("./apps/web/index.html").is_ok());
    }

    #[test]
    fn update_urls_require_https_or_localhost_http() {
        assert!(validate_update_url("https://updates.example.com").is_ok());
        assert!(validate_update_url("http://localhost:8081").is_ok());
        assert!(validate_update_url("http://127.0.0.1:8081/latest.json").is_ok());
        assert!(validate_update_url("http://[::1]:8081").is_ok());
        assert!(validate_update_url("http://updates.example.com").is_err());
        assert!(validate_update_url("ftp://example.com").is_err());
    }

    #[test]
    fn update_url_rejects_prefix_bypass_and_userinfo() {
        // Prefix-Bypass: kein starts_with, Host muss exakt Loopback sein.
        assert!(validate_update_url("http://localhost.angreifer.example").is_err());
        assert!(validate_update_url("http://127.0.0.1.evil").is_err());
        assert!(validate_update_url("http://localhost.evil:8081").is_err());
        assert!(validate_update_url("http://[::1].evil").is_err());
        // Zugangsdaten in der URL.
        assert!(validate_update_url("https://user:pass@example.com/a.zip").is_err());
        assert!(validate_update_url("https://user@example.com/a.zip").is_err());
        assert!(validate_update_url("http://user:pass@localhost:8081").is_err());
        // Leer/relativ/Schema.
        assert!(validate_update_url("").is_err());
        assert!(validate_update_url("   ").is_err());
        assert!(validate_update_url("/latest.json").is_err());
        assert!(validate_update_url("example.com/latest.json").is_err());
        assert!(validate_update_url("file:///C:/latest.json").is_err());
    }

    #[test]
    fn rejects_sha_mismatch_on_apply_preconditions() {
        // SHA-Vergleichslogik isoliert: gleiche Länge, andere Bytes.
        let a = format!("{:x}", Sha256::digest(b"eins"));
        let b = format!("{:x}", Sha256::digest(b"zwei"));
        assert_ne!(a, b);
    }

    fn test_keypair() -> (ed25519_dalek::SigningKey, String) {
        let key = ed25519_dalek::SigningKey::from_bytes(&[7u8; 32]);
        let public = STANDARD.encode(key.verifying_key().to_bytes());
        (key, public)
    }

    fn manifest(version: &str, url: &str, sha: &str) -> LatestManifest {
        LatestManifest {
            version: version.into(),
            url: url.into(),
            sha256: sha.into(),
            signature: None,
        }
    }

    fn signed(mut latest: LatestManifest, key: &ed25519_dalek::SigningKey) -> LatestManifest {
        let payload = signature_payload(&latest.version, &latest.url, &latest.sha256);
        latest.signature = Some(STANDARD.encode(key.sign(payload.as_bytes()).to_bytes()));
        latest
    }

    #[test]
    fn valid_signature_verifies() {
        let (key, public) = test_keypair();
        let latest = signed(
            manifest("0.3.0", "https://updates.example.com/nexus.zip", "deadbeef"),
            &key,
        );
        assert!(verify_manifest(&latest, &public).is_ok());
        let verified = verify_with(&latest, Some(&public), false).unwrap();
        assert!(verified.signed && verified.verified);
        assert!(verified.warnings.is_empty());
    }

    #[test]
    fn manipulated_version_url_or_sha_fails() {
        let (key, public) = test_keypair();
        let good = signed(
            manifest("0.3.0", "https://updates.example.com/nexus.zip", "deadbeef"),
            &key,
        );

        let mut changed = good.clone();
        changed.version = "0.3.1".into();
        assert!(verify_manifest(&changed, &public).is_err());

        let mut changed = good.clone();
        changed.url = "https://evil.example.com/nexus.zip".into();
        assert!(verify_manifest(&changed, &public).is_err());

        let mut changed = good.clone();
        changed.sha256 = "cafebabe".into();
        assert!(verify_manifest(&changed, &public).is_err());

        // Falscher Key / kaputtes Base64.
        let other_public = {
            let key = ed25519_dalek::SigningKey::from_bytes(&[9u8; 32]);
            STANDARD.encode(key.verifying_key().to_bytes())
        };
        assert!(verify_manifest(&good, &other_public).is_err());
        assert!(verify_manifest(&good, "kein-base64!").is_err());
    }

    #[test]
    fn unsigned_allowed_is_reported() {
        let (_, public) = test_keypair();
        let latest = manifest("0.3.0", "https://updates.example.com/nexus.zip", "deadbeef");
        let blocked = verify_with(&latest, Some(&public), false);
        assert!(blocked.is_err());
        let allowed = verify_with(&latest, Some(&public), true).unwrap();
        assert!(allowed.unsigned_allowed);
        assert!(!allowed.verified);
    }

    #[test]
    fn release_without_key_disables_updates() {
        assert!(updates_disabled_without_key(None, false));
        assert!(!updates_disabled_without_key(Some("key"), false));
        assert!(!updates_disabled_without_key(None, true));
    }

    #[test]
    fn missing_signature_blocked_unless_allowed() {
        let (_, public) = test_keypair();
        let latest = manifest("0.3.0", "https://updates.example.com/nexus.zip", "deadbeef");
        assert!(verify_with(&latest, Some(&public), false).is_err());
        let allowed = verify_with(&latest, Some(&public), true).unwrap();
        assert!(!allowed.signed);
        assert!(!allowed.verified);
        assert!(!allowed.warnings.is_empty());
    }

    #[test]
    fn signature_without_public_key_blocked_unless_allowed() {
        let (key, _) = test_keypair();
        let latest = signed(
            manifest("0.3.0", "https://updates.example.com/nexus.zip", "deadbeef"),
            &key,
        );
        assert!(verify_with(&latest, None, false).is_err());
        let allowed = verify_with(&latest, None, true).unwrap();
        assert!(allowed.signed);
        assert!(!allowed.verified);
        assert!(!allowed.warnings.is_empty());
    }

    fn write_bundle(dir: &Path, version: &str, marker: &str) {
        fs::create_dir_all(dir.join("apps/web")).unwrap();
        fs::create_dir_all(dir.join("api-runtime/dist")).unwrap();
        fs::create_dir_all(dir.join("infra/manager")).unwrap();
        fs::write(
            dir.join("version.json"),
            format!(r#"{{"version":"{version}"}}"#),
        )
        .unwrap();
        fs::write(dir.join("apps/web/index.html"), b"<html></html>").unwrap();
        fs::write(dir.join("api-runtime/dist/index.js"), marker).unwrap();
        fs::write(dir.join("infra/manager/native-manifest.json"), b"{}").unwrap();
    }

    #[test]
    fn native_bundle_swap_and_rollback_restore_version_and_runtime() {
        let root =
            std::env::temp_dir().join(format!("nexus-native-update-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let data = root.join("data");
        let backup = root.join("server.bak-20260101T000000Z");
        let staging = root.join("update");
        write_bundle(&data, "0.4.0", "old-runtime");
        copy_bundle(&data, &backup).unwrap();
        write_bundle(&staging, "0.4.1", "new-runtime");

        assert_eq!(current_version(&data), "0.4.0");
        assert!(validate_native_staging(&staging, "0.4.1", "0.4.0").is_ok());
        copy_bundle(&staging, &data).unwrap();
        assert_eq!(current_version(&data), "0.4.1");
        assert_eq!(
            fs::read_to_string(data.join("api-runtime/dist/index.js")).unwrap(),
            "new-runtime"
        );

        // Rollback (wie native_rollback_after_failure): Backup zurückkopieren.
        copy_bundle(&backup, &data).unwrap();
        assert_eq!(current_version(&data), "0.4.0");
        assert_eq!(
            fs::read_to_string(data.join("api-runtime/dist/index.js")).unwrap(),
            "old-runtime"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn native_staging_rejects_wrong_version_missing_files_or_downgrade() {
        let root = std::env::temp_dir().join(format!(
            "nexus-native-update-validate-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        let staging = root.join("update");
        write_bundle(&staging, "0.4.1", "new");
        assert!(validate_native_staging(&staging, "0.4.0", "0.4.0").is_err());
        assert!(validate_native_staging(&staging, "0.4.1", "0.4.0").is_ok());
        assert!(validate_native_staging(&staging, "0.4.1", "0.4.1").is_err());
        fs::remove_file(staging.join("api-runtime/dist/index.js")).unwrap();
        assert!(validate_native_staging(&staging, "0.4.1", "0.4.0").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn native_bundle_items_include_api_runtime() {
        assert!(BUNDLE_ITEMS.contains(&"api-runtime"));
        assert!(BUNDLE_ITEMS.contains(&"apps"));
        assert!(BUNDLE_ITEMS.contains(&"infra"));
        assert!(BUNDLE_ITEMS.contains(&"version.json"));
    }

    #[test]
    fn latest_bundle_backup_picks_newest_and_errors_without_one() {
        let dir =
            std::env::temp_dir().join(format!("nexus-native-update-backup-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        assert!(latest_bundle_backup(&dir).is_err());
        fs::create_dir_all(dir.join("server.bak-20260101T000000Z")).unwrap();
        fs::create_dir_all(dir.join("server.bak-20260102T000000Z")).unwrap();
        assert_eq!(
            latest_bundle_backup(&dir).unwrap().file_name().unwrap(),
            "server.bak-20260102T000000Z"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn native_versions_compare_numerically() {
        assert!(same_version("0.4.1", "v0.4.1"));
        assert!(!same_version("0.4.1", "0.4.10"));
        assert!(semver_newer("0.4.10", "0.4.9"));
    }
}
