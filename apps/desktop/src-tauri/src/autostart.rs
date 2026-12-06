//! Windows-Autostart über `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`.
//!
//! Kein Adminrecht nötig, kein Dienst. Der Wert enthält den absoluten Pfad der
//! laufenden EXE (mit Anführungszeichen) und optional `--minimized`.
//!
//! Die eigentliche Registry-Schicht ist hinter [`AutostartStore`] gekapselt,
//! damit Pfad/Argumente/Idempotenz ohne echte Registry testbar sind.

use std::path::Path;

use crate::settings::MINIMIZED_ARGUMENT;

pub const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
pub const VALUE_NAME: &str = "Aetos";

/// Minimaler Registry-Zugriff (Wert lesen/schreiben/löschen).
pub trait AutostartStore {
    fn read(&self) -> Result<Option<String>, String>;
    fn write(&self, command: &str) -> Result<(), String>;
    fn remove(&self) -> Result<(), String>;
}

/// Befehlszeile für den Run-Wert: `"C:\…\Aetos.exe" [--minimized]`.
///
/// `Path::display` liefert unter Windows den nativen Pfad; Anführungszeichen
/// sind nötig, weil Installationspfade Leerzeichen enthalten dürfen.
pub fn autostart_command(executable: &Path, minimized: bool) -> String {
    let quoted = format!("\"{}\"", executable.display());
    if minimized {
        format!("{quoted} {MINIMIZED_ARGUMENT}")
    } else {
        quoted
    }
}

/// Ist der Autostart aktuell aktiv? (Wert vorhanden, egal welcher Inhalt.)
pub fn is_enabled(store: &dyn AutostartStore) -> Result<bool, String> {
    Ok(store.read()?.is_some())
}

/// Setzt/entfernt den Run-Wert. Idempotent: gleicher Wert wird nicht erneut
/// geschrieben, ein bereits fehlender Wert beim Deaktivieren ist Erfolg.
pub fn set_enabled(
    store: &dyn AutostartStore,
    executable: &Path,
    minimized: bool,
    enabled: bool,
) -> Result<bool, String> {
    if enabled {
        let desired = autostart_command(executable, minimized);
        match store.read()? {
            Some(current) if current == desired => {}
            _ => store.write(&desired)?,
        }
        Ok(true)
    } else {
        if store.read()?.is_some() {
            store.remove()?;
        }
        Ok(false)
    }
}

#[cfg(windows)]
mod platform {
    use std::io;

    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
    use winreg::RegKey;

    use super::{AutostartStore, RUN_KEY, VALUE_NAME};

    pub struct WindowsAutostart;

    fn map_error(error: io::Error) -> String {
        format!("Registry-Zugriff fehlgeschlagen: {error}")
    }

    fn is_missing(error: &io::Error) -> bool {
        error.kind() == io::ErrorKind::NotFound
    }

    impl AutostartStore for WindowsAutostart {
        fn read(&self) -> Result<Option<String>, String> {
            let key =
                match RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(RUN_KEY, KEY_READ) {
                    Ok(key) => key,
                    Err(error) if is_missing(&error) => return Ok(None),
                    Err(error) => return Err(map_error(error)),
                };

            match key.get_value::<String, _>(VALUE_NAME) {
                Ok(value) => Ok(Some(value)),
                Err(error) if is_missing(&error) => Ok(None),
                Err(error) => Err(map_error(error)),
            }
        }

        fn write(&self, command: &str) -> Result<(), String> {
            let root = RegKey::predef(HKEY_CURRENT_USER);
            let (key, _) = root.create_subkey(RUN_KEY).map_err(map_error)?;
            key.set_value(VALUE_NAME, &command.to_string())
                .map_err(map_error)
        }

        fn remove(&self) -> Result<(), String> {
            let key = match RegKey::predef(HKEY_CURRENT_USER)
                .open_subkey_with_flags(RUN_KEY, KEY_READ | KEY_WRITE)
            {
                Ok(key) => key,
                Err(error) if is_missing(&error) => return Ok(()),
                Err(error) => return Err(map_error(error)),
            };

            match key.delete_value(VALUE_NAME) {
                Ok(()) => Ok(()),
                Err(error) if is_missing(&error) => Ok(()),
                Err(error) => Err(map_error(error)),
            }
        }
    }

    pub fn store() -> WindowsAutostart {
        WindowsAutostart
    }
}

#[cfg(not(windows))]
mod platform {
    use super::AutostartStore;

    pub struct UnsupportedAutostart;

    impl AutostartStore for UnsupportedAutostart {
        fn read(&self) -> Result<Option<String>, String> {
            Ok(None)
        }

        fn write(&self, _command: &str) -> Result<(), String> {
            Err("Client-Autostart wird nur unter Windows unterstützt.".to_string())
        }

        fn remove(&self) -> Result<(), String> {
            Err("Client-Autostart wird nur unter Windows unterstützt.".to_string())
        }
    }

    pub fn store() -> UnsupportedAutostart {
        UnsupportedAutostart
    }
}

/// Autostart-Status auf dieser Plattform.
pub fn current_enabled() -> Result<bool, String> {
    is_enabled(&platform::store())
}

/// Autostart auf dieser Plattform setzen/entfernen.
pub fn set_current(executable: &Path, minimized: bool, enabled: bool) -> Result<bool, String> {
    set_enabled(&platform::store(), executable, minimized, enabled)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::Mutex;

    #[derive(Default)]
    struct MockStore {
        value: Mutex<Option<String>>,
        writes: Mutex<u32>,
        removes: Mutex<u32>,
        fail_read: bool,
    }

    impl MockStore {
        fn with_value(value: Option<&str>) -> Self {
            Self {
                value: Mutex::new(value.map(str::to_string)),
                ..Self::default()
            }
        }

        fn value(&self) -> Option<String> {
            self.value.lock().unwrap().clone()
        }

        fn write_count(&self) -> u32 {
            *self.writes.lock().unwrap()
        }

        fn remove_count(&self) -> u32 {
            *self.removes.lock().unwrap()
        }
    }

    impl AutostartStore for MockStore {
        fn read(&self) -> Result<Option<String>, String> {
            if self.fail_read {
                return Err("kaputt".to_string());
            }
            Ok(self.value())
        }

        fn write(&self, command: &str) -> Result<(), String> {
            *self.writes.lock().unwrap() += 1;
            *self.value.lock().unwrap() = Some(command.to_string());
            Ok(())
        }

        fn remove(&self) -> Result<(), String> {
            *self.removes.lock().unwrap() += 1;
            *self.value.lock().unwrap() = None;
            Ok(())
        }
    }

    fn exe() -> PathBuf {
        PathBuf::from(r"C:\Program Files\Aetos\Aetos.exe")
    }

    #[test]
    fn registry_location_is_hkcu_run() {
        assert_eq!(RUN_KEY, r"Software\Microsoft\Windows\CurrentVersion\Run");
        assert_eq!(VALUE_NAME, "Aetos");
    }

    #[test]
    fn command_quotes_path_and_appends_minimized() {
        assert_eq!(
            autostart_command(&exe(), false),
            r#""C:\Program Files\Aetos\Aetos.exe""#
        );
        assert_eq!(
            autostart_command(&exe(), true),
            r#""C:\Program Files\Aetos\Aetos.exe" --minimized"#
        );
    }

    #[test]
    fn enabling_writes_command() {
        let store = MockStore::default();
        assert!(set_enabled(&store, &exe(), true, true).unwrap());
        assert_eq!(
            store.value().as_deref(),
            Some(r#""C:\Program Files\Aetos\Aetos.exe" --minimized"#)
        );
        assert_eq!(store.write_count(), 1);
    }

    #[test]
    fn enabling_is_idempotent() {
        let store = MockStore::default();
        set_enabled(&store, &exe(), false, true).unwrap();
        set_enabled(&store, &exe(), false, true).unwrap();
        assert_eq!(store.write_count(), 1);
    }

    #[test]
    fn changed_minimized_flag_rewrites_value() {
        let store = MockStore::default();
        set_enabled(&store, &exe(), false, true).unwrap();
        set_enabled(&store, &exe(), true, true).unwrap();
        assert_eq!(store.write_count(), 2);
        assert!(store.value().unwrap().ends_with("--minimized"));
    }

    #[test]
    fn disabling_removes_value_once() {
        let store = MockStore::with_value(Some(r#""C:\Aetos.exe""#));
        assert!(!set_enabled(&store, &exe(), false, false).unwrap());
        assert!(!set_enabled(&store, &exe(), false, false).unwrap());
        assert_eq!(store.value(), None);
        assert_eq!(store.remove_count(), 1);
    }

    #[test]
    fn disabling_without_value_is_a_noop() {
        let store = MockStore::default();
        assert!(!set_enabled(&store, &exe(), false, false).unwrap());
        assert_eq!(store.remove_count(), 0);
    }

    #[test]
    fn is_enabled_uses_value_presence() {
        assert!(!is_enabled(&MockStore::default()).unwrap());
        assert!(is_enabled(&MockStore::with_value(Some("x"))).unwrap());
    }

    #[test]
    fn read_errors_are_propagated() {
        let store = MockStore {
            fail_read: true,
            ..MockStore::default()
        };
        assert!(is_enabled(&store).is_err());
        assert!(set_enabled(&store, &exe(), false, true).is_err());
    }
}
