//! Persistierte Desktop-Einstellungen.
//!
//! Bewusst eine kleine JSON-Datei im App-Config-Verzeichnis statt einer
//! zusätzlichen Plugin-Dependency. Der Tray-Hinweis-Status liegt daneben,
//! wird aber nicht an die WebView ausgeliefert.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

pub const SETTINGS_FILE_NAME: &str = "desktop-settings.json";
pub const MINIMIZED_ARGUMENT: &str = "--minimized";

/// Einstellungen, die die WebView lesen und schreiben darf.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopSettings {
    /// Schließen (X/Alt+F4) blendet das Fenster in den Tray aus.
    pub close_to_tray: bool,
    /// Start ohne sichtbares Fenster (Tray bleibt aktiv).
    pub start_minimized: bool,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            close_to_tray: true,
            start_minimized: false,
        }
    }
}

/// Interne Persistenz: Einstellungen plus einmaliger Tray-Hinweis.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StoredSettings {
    pub close_to_tray: bool,
    pub start_minimized: bool,
    pub tray_hint_shown: bool,
}

impl Default for StoredSettings {
    fn default() -> Self {
        Self {
            close_to_tray: DesktopSettings::default().close_to_tray,
            start_minimized: DesktopSettings::default().start_minimized,
            tray_hint_shown: false,
        }
    }
}

impl StoredSettings {
    pub fn preferences(self) -> DesktopSettings {
        DesktopSettings {
            close_to_tray: self.close_to_tray,
            start_minimized: self.start_minimized,
        }
    }

    fn with_preferences(mut self, preferences: DesktopSettings) -> Self {
        self.close_to_tray = preferences.close_to_tray;
        self.start_minimized = preferences.start_minimized;
        self
    }
}

/// Pfad der Einstellungsdatei innerhalb des App-Config-Verzeichnisses.
pub fn settings_path(config_dir: &Path) -> PathBuf {
    config_dir.join(SETTINGS_FILE_NAME)
}

/// Defekte/fehlende Datei → Defaults (kein Startabbruch).
pub fn read_settings(path: &Path) -> Option<StoredSettings> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn write_settings(path: &Path, settings: &StoredSettings) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(io::Error::other)?;
    fs::write(path, json)
}

/// Prozessargument `--minimized` (Autostart mit „minimiert starten").
pub fn has_minimized_argument(args: &[String]) -> bool {
    args.iter()
        .any(|arg| arg.eq_ignore_ascii_case(MINIMIZED_ARGUMENT))
}

/// Fenster beim Start versteckt lassen?
pub fn should_start_hidden(start_minimized: bool, args: &[String]) -> bool {
    start_minimized || has_minimized_argument(args)
}

/// Gemeinsamer, thread-sicherer Zustand für Commands, Tray und Startlogik.
pub struct SettingsState {
    path: Option<PathBuf>,
    inner: Mutex<StoredSettings>,
}

impl SettingsState {
    pub fn new(path: Option<PathBuf>) -> Self {
        let stored = path.as_deref().and_then(read_settings).unwrap_or_default();
        Self {
            path,
            inner: Mutex::new(stored),
        }
    }

    pub fn get(&self) -> StoredSettings {
        self.inner
            .lock()
            .map(|settings| *settings)
            .unwrap_or_default()
    }

    pub fn set_preferences(&self, preferences: DesktopSettings) -> StoredSettings {
        let next = {
            let mut guard = self.inner.lock().unwrap_or_else(|error| error.into_inner());
            let next = guard.with_preferences(preferences);
            *guard = next;
            next
        };
        self.persist(&next);
        next
    }

    pub fn mark_tray_hint_shown(&self) -> StoredSettings {
        let next = {
            let mut guard = self.inner.lock().unwrap_or_else(|error| error.into_inner());
            guard.tray_hint_shown = true;
            *guard
        };
        self.persist(&next);
        next
    }

    fn persist(&self, settings: &StoredSettings) {
        if let Some(path) = &self.path {
            // Persistenz ist best effort: die Sitzung funktioniert auch ohne Schreibrecht.
            let _ = write_settings(path, settings);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static COUNTER: AtomicU32 = AtomicU32::new(0);

    fn temporary_dir() -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let id = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "aetos-desktop-settings-{}-{nanos}-{id}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("temp dir");
        dir
    }

    #[test]
    fn defaults_match_product_requirements() {
        let defaults = DesktopSettings::default();
        assert!(defaults.close_to_tray);
        assert!(!defaults.start_minimized);
        assert!(!StoredSettings::default().tray_hint_shown);
    }

    #[test]
    fn settings_path_lives_in_config_dir() {
        let path = settings_path(Path::new(r"C:\Users\me\AppData\Roaming\dev.nexus.chat"));
        assert!(path.ends_with(SETTINGS_FILE_NAME));
        assert_eq!(
            path.parent(),
            Some(Path::new(r"C:\Users\me\AppData\Roaming\dev.nexus.chat"))
        );
    }

    #[test]
    fn missing_file_uses_defaults() {
        let dir = temporary_dir();
        let state = SettingsState::new(Some(settings_path(&dir)));
        assert_eq!(state.get(), StoredSettings::default());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn invalid_json_uses_defaults() {
        let dir = temporary_dir();
        let path = settings_path(&dir);
        fs::write(&path, "{ kaputt").unwrap();
        let state = SettingsState::new(Some(path));
        assert_eq!(state.get(), StoredSettings::default());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn partial_file_keeps_defaults_for_missing_fields() {
        let parsed: StoredSettings = serde_json::from_str(r#"{"closeToTray":false}"#).unwrap();
        assert!(!parsed.close_to_tray);
        assert!(!parsed.start_minimized);
        assert!(!parsed.tray_hint_shown);
    }

    #[test]
    fn preferences_round_trip_and_keep_hint_flag() {
        let dir = temporary_dir();
        let path = settings_path(&dir);
        let state = SettingsState::new(Some(path.clone()));
        state.mark_tray_hint_shown();

        let saved = state.set_preferences(DesktopSettings {
            close_to_tray: false,
            start_minimized: true,
        });
        assert_eq!(
            saved,
            StoredSettings {
                close_to_tray: false,
                start_minimized: true,
                tray_hint_shown: true,
            }
        );

        let reloaded = SettingsState::new(Some(path));
        assert_eq!(reloaded.get(), saved);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn mark_hint_shown_is_idempotent_and_persisted() {
        let dir = temporary_dir();
        let path = settings_path(&dir);
        let state = SettingsState::new(Some(path.clone()));
        state.mark_tray_hint_shown();
        state.mark_tray_hint_shown();
        assert!(state.get().tray_hint_shown);
        assert!(read_settings(&path).unwrap().tray_hint_shown);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn minimized_argument_is_detected() {
        let args = vec!["aetos.exe".to_string(), "--minimized".to_string()];
        assert!(has_minimized_argument(&args));
        assert!(should_start_hidden(false, &args));
        assert!(!has_minimized_argument(&["aetos.exe".into()]));
        // Windows-Startup variiert die Groß-/Kleinschreibung nicht, aber ein
        // manuell angelegter Run-Wert könnte es.
        assert!(has_minimized_argument(&[
            "aetos.exe".into(),
            "--MINIMIZED".into()
        ]));
    }

    #[test]
    fn start_minimized_setting_hides_without_argument() {
        let args = vec!["aetos.exe".to_string()];
        assert!(should_start_hidden(true, &args));
        assert!(!should_start_hidden(false, &args));
    }
}
