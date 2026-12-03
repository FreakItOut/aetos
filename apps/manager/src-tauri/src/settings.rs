use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::secrets;

pub const SETTINGS_FILE: &str = "manager-settings.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupSchedule {
    pub enabled: bool,
    /// "HH:MM" (24h).
    pub time: String,
    pub keep: u32,
}

impl Default for BackupSchedule {
    fn default() -> Self {
        Self {
            enabled: false,
            time: "02:00".into(),
            keep: 7,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ManagerSettings {
    pub update_url: Option<String>,
    /// Nur Dev/Local: erlaubt Updates ohne Signatur (Default false).
    #[serde(default)]
    pub allow_unsigned_updates: bool,
    #[serde(default)]
    pub backup_schedule: BackupSchedule,
}

pub fn path(data_dir: &Path) -> PathBuf {
    data_dir.join(SETTINGS_FILE)
}

pub fn load(data_dir: &Path) -> ManagerSettings {
    fs::read_to_string(path(data_dir))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn save(data_dir: &Path, settings: &ManagerSettings) -> Result<(), String> {
    validate(settings)?;
    let text = serde_json::to_string_pretty(settings)
        .map_err(|error| format!("Settings serialisieren: {error}"))?;
    secrets::write_private_text(&path(data_dir), &text)
}

pub fn validate(settings: &ManagerSettings) -> Result<(), String> {
    if let Some(url) = settings.update_url.as_deref() {
        if !url.trim().is_empty() {
            if url.chars().any(char::is_whitespace) {
                return Err("updateUrl enthält Leerzeichen.".into());
            }
            crate::update::validate_update_url(url)?;
        }
    }
    validate_schedule(&settings.backup_schedule)
}

pub fn validate_schedule(schedule: &BackupSchedule) -> Result<(), String> {
    validate_time(&schedule.time)?;
    if schedule.keep < 1 || schedule.keep > 90 {
        return Err("Backup-Aufbewahrung muss zwischen 1 und 90 liegen.".into());
    }
    Ok(())
}

pub fn validate_time(value: &str) -> Result<(), String> {
    let (hour, minute) = value.split_once(':').ok_or("Uhrzeit muss HH:MM sein.")?;
    if hour.len() != 2 || minute.len() != 2 {
        return Err("Uhrzeit muss HH:MM sein.".into());
    }
    let hour: u8 = hour.parse().map_err(|_| "Ungültige Stunde.")?;
    let minute: u8 = minute.parse().map_err(|_| "Ungültige Minute.")?;
    if hour > 23 || minute > 59 {
        return Err("Uhrzeit liegt außerhalb 00:00–23:59.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_time_and_schedule() {
        assert!(validate_time("02:30").is_ok());
        assert!(validate_time("24:00").is_err());
        assert!(validate_time("2:30").is_err());
        let mut schedule = BackupSchedule::default();
        assert!(validate_schedule(&schedule).is_ok());
        schedule.keep = 0;
        assert!(validate_schedule(&schedule).is_err());
        schedule.keep = 200;
        assert!(validate_schedule(&schedule).is_err());
    }

    #[test]
    fn unsigned_updates_are_off_by_default() {
        let settings = ManagerSettings::default();
        assert!(!settings.allow_unsigned_updates);
        let parsed: ManagerSettings =
            serde_json::from_str(r#"{"updateUrl":null,"allowUnsignedUpdates":true}"#).unwrap();
        assert!(parsed.allow_unsigned_updates);
        let parsed: ManagerSettings = serde_json::from_str(r#"{}"#).unwrap();
        assert!(!parsed.allow_unsigned_updates);
    }

    #[test]
    fn requires_https_update_url() {
        let mut settings = ManagerSettings::default();
        settings.update_url = Some("http://example.com".into());
        assert!(validate(&settings).is_err());
        settings.update_url = Some("https://example.com/latest.json".into());
        assert!(validate(&settings).is_ok());
        settings.update_url = Some("http://localhost:8081".into());
        assert!(validate(&settings).is_ok());
    }
}
