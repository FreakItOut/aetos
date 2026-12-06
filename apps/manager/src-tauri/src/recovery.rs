//! Wiederherstellungs-Kit für den Katastrophenfall.
//!
//! Das Kit ist eine reine Textdatei mit Versionen, Pfaden, Tasknamen und
//! Befehlen. Es enthält bewusst **keine** Passphrasen, Tokens, Schlüssel oder
//! Passwörter: Es wird ausschließlich aus öffentlichen Konfigurationswerten
//! (Modus, Ports, URL, Pfade) und festen Runbook-Schritten erzeugt. Dateien wie
//! `offsite-passphrase.txt`, `.env` oder Zertifikate werden nie gelesen.
//!
//! Ablage: `<dataDir>\manager\recovery-kit-<yyyyMMdd-HHmm>.txt`.

use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::model::{Mode, NativeNetwork, ServerConfig};

/// Unterordner im Datenverzeichnis (`%ProgramData%\Nexus\manager`).
pub const RECOVERY_SUBDIR: &str = "manager";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryKit {
    pub path: String,
    pub size_bytes: u64,
    pub created_at: String,
}

pub fn recovery_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(RECOVERY_SUBDIR)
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

fn network_name(network: NativeNetwork) -> &'static str {
    match network {
        NativeNetwork::Local => "local",
        NativeNetwork::Lan => "lan",
        NativeNetwork::Tailscale => "tailscale",
        NativeNetwork::Public => "public",
    }
}

fn effective_network(config: &ServerConfig) -> &'static str {
    if config.mode == Mode::Native {
        network_name(config.native_network())
    } else {
        mode_name(config.mode)
    }
}

fn local_backup_path(config: &ServerConfig, data_dir: &Path) -> PathBuf {
    match config.mode {
        Mode::Native => data_dir.join("native").join("backups"),
        _ => data_dir.join("backups"),
    }
}

/// Reiner Textbaustein (ohne Datei-/Prozesszugriffe außer Settings-Lesen),
/// damit der Inhalt in Tests direkt geprüft werden kann.
pub fn kit_text(config: &ServerConfig, data_dir: &Path) -> String {
    let server_version = crate::update::current_version(data_dir);
    let ports = config.effective_ports();
    let keep = crate::settings::load(data_dir).backup_schedule.keep;
    let base_url = crate::config::base_url(config);
    let data_dir_text = data_dir.to_string_lossy();

    let mut text = String::new();
    text.push_str("Nexus - Wiederherstellungs-Kit\n");
    text.push_str("==============================\n\n");
    text.push_str("Dieses Kit enthaelt nur Versionen, Pfade, Tasknamen und Befehle.\n");
    text.push_str("Es enthaelt KEINE Passphrasen, Tokens, Schluessel oder Passwoerter.\n\n");

    text.push_str("Stand\n");
    text.push_str("-----\n");
    text.push_str(&format!("Erstellt:          {}\n", Utc::now().to_rfc3339()));
    text.push_str("Produkt:           Aetos Control Center\n");
    text.push_str(&format!("App-Version:       {}\n", env!("CARGO_PKG_VERSION")));
    text.push_str(&format!("Server-Version:    {server_version}\n"));
    text.push_str(&format!("API-Version:       {server_version}\n"));
    text.push_str(&format!("Datenverzeichnis:  {}\n", data_dir_text));
    text.push_str(&format!("Server-URL:        {base_url}\n"));
    text.push_str(&format!("Modus:             {}\n", mode_name(config.mode)));
    text.push_str(&format!("Netzwerk:          {}\n", effective_network(config)));
    text.push_str(&format!(
        "Ports:             HTTP {} / HTTPS {}\n",
        ports.http, ports.https
    ));
    text.push_str(&format!(
        "LiveKit:           {}\n",
        if config.livekit.enabled { "aktiv" } else { "aus" }
    ));
    if let Some(host) = config.effective_tailscale().and_then(|t| t.host.as_deref()) {
        text.push_str(&format!("Tailscale-Host:    {host}\n"));
    }

    text.push_str("\nInstallationspfade\n");
    text.push_str("------------------\n");
    text.push_str("Client:            %LOCALAPPDATA%\\Aetos\\Aetos.exe\n");
    text.push_str(
        "Manager:           %LOCALAPPDATA%\\Aetos Control Center\\nexus-manager.exe\n",
    );
    text.push_str("CLI:               %LOCALAPPDATA%\\Aetos Control Center\\nexus-setup.exe\n");
    text.push_str("Installer-Ablage:  %USERPROFILE%\\Desktop\\Nexus-Apps\n");

    text.push_str("\nAufgabenplanung (Windows)\n");
    text.push_str("-------------------------\n");
    for task in crate::tasks::TASK_NAMES {
        text.push_str(&format!("  - {task}\n"));
    }
    text.push_str("  - Nexus Native Offsite Mirror (optional, offsite-mirror.json)\n");

    text.push_str("\nBackups\n");
    text.push_str("-------\n");
    text.push_str(&format!(
        "Lokale Backups:    {}\n",
        local_backup_path(config, data_dir).display()
    ));
    text.push_str(&format!("Aufbewahrung:      {keep} Sicherungen (manager-settings.json)\n"));
    text.push_str(&format!("Off-site-Backups:  {}\n", crate::health::OFFSITE_TARGET));
    text.push_str("Aufbewahrung:      14 Archive (offsite.json, Default)\n");
    text.push_str(&format!(
        "Off-site-Passphrase: {}\\offsite-passphrase.txt\n",
        data_dir_text
    ));
    text.push_str("  (Inhalt absichtlich nicht Teil dieses Kits - offline verwahren.)\n");

    text.push_str("\nSchritt fuer Schritt: neuer PC\n");
    text.push_str("------------------------------\n");
    text.push_str("1. Tailscale installieren und im gleichen Tailnet anmelden:\n");
    text.push_str("   winget install --id Tailscale.Tailscale\n");
    text.push_str("2. Client installieren (Installer aus Nexus-Apps), SHA256 pruefen:\n");
    text.push_str("   Get-FileHash .\\Nexus-Client-Setup.exe -Algorithm SHA256\n");
    text.push_str(&format!(
        "3. Server-URL im Client eintragen: {base_url}\n"
    ));
    text.push_str("4. Anmelden; E2EE-Schluessel-Backup vom alten Geraet einspielen.\n");
    text.push_str("5. Server-Daten gemaess Abschnitt \"Backup zurueckspielen\" herstellen.\n");

    text.push_str("\nBackup zurueckspielen\n");
    text.push_str("---------------------\n");
    text.push_str("1. Backup-Ordner (lokal oder off-site) auf den Server-PC kopieren.\n");
    text.push_str("2. Verfuegbare Backups anzeigen:\n");
    text.push_str(&format!(
        "   & \"$env:LOCALAPPDATA\\Aetos Control Center\\nexus-setup.exe\" --dir \"{data_dir_text}\" backup-list\n"
    ));
    text.push_str("3. Backup einspielen (vorher entsteht automatisch ein Pre-Restore-Backup):\n");
    text.push_str(&format!(
        "   & \"$env:LOCALAPPDATA\\Aetos Control Center\\nexus-setup.exe\" --dir \"{data_dir_text}\" backup-restore --id <YYYYMMDDTHHMMSSZ>\n"
    ));
    text.push_str("   Alternativ im Control Center: Backups -> Wiederherstellen.\n");
    text.push_str("4. Health pruefen:\n");
    text.push_str(&format!(
        "   curl.exe -sk -o NUL -w \"%{{http_code}}\" {base_url}/readyz\n"
    ));

    text.push_str("\nSchluessel-Backup / QR\n");
    text.push_str("----------------------\n");
    text.push_str("1. Auf dem alten Geraet ein E2EE-Schluessel-Backup erstellen und\n");
    text.push_str("   die Passphrase offline (Papier/Passwortmanager) verwahren.\n");
    text.push_str("2. Auf dem neuen Geraet das Backup einspielen (Unlock-Screen).\n");
    text.push_str("3. Kopplungs-QR im Manager unter Dashboard > Kopplung erzeugen\n");
    text.push_str("   oder per CLI: nexus-setup --dir \"<dataDir>\" pairing\n");

    text.push_str("\nZertifikat erneuern\n");
    text.push_str("-------------------\n");
    text.push_str("1. Task \"Nexus Native Cert Renew\" pruefen/ausfuehren:\n");
    text.push_str("   Get-ScheduledTaskInfo -TaskName 'Nexus Native Cert Renew'\n");
    text.push_str("2. Manuell:\n");
    text.push_str(&format!(
        "   & \"$env:LOCALAPPDATA\\Aetos Control Center\\nexus-setup.exe\" --dir \"{data_dir_text}\" tailscale-cert\n"
    ));
    text.push_str("3. Stack neu starten und readyz pruefen (siehe oben).\n");

    text.push_str("\nAlarm testen\n");
    text.push_str("------------\n");
    text.push_str(&format!(
        "powershell -File \"{data_dir_text}\\alert.ps1\" -Title \"Test\" -Message \"Wiederherstellungs-Kit\" -Level info\n"
    ));
    text.push_str("Erwartet: Eintrag in alert.log, Desktop-Flag/ntfy je Konfiguration.\n");

    text
}

/// Erzeugt das Kit im Manager-Ordner und liefert Pfad/Größe zurück.
pub fn create(config: &ServerConfig, data_dir: &Path) -> Result<RecoveryKit, String> {
    let folder = recovery_dir(data_dir);
    fs::create_dir_all(&folder).map_err(|error| format!("Kit-Ordner anlegen: {error}"))?;
    let file_name = format!(
        "recovery-kit-{}.txt",
        Utc::now().format("%Y%m%d-%H%M")
    );
    let path = folder.join(file_name);
    fs::write(&path, kit_text(config, data_dir))
        .map_err(|error| format!("Wiederherstellungs-Kit schreiben: {error}"))?;
    // Keine Secrets, aber der Ordner bleibt benutzergehärtet.
    let _ = crate::secrets::restrict_acl_own_best_effort(&path);
    let size_bytes = fs::metadata(&path)
        .map(|meta| meta.len())
        .map_err(|error| format!("Kit-Stat: {error}"))?;
    Ok(RecoveryKit {
        path: path.to_string_lossy().to_string(),
        size_bytes,
        created_at: Utc::now().to_rfc3339(),
    })
}

// ── Tauri-Commands ────────────────────────────────────────────────────────

#[tauri::command(rename = "recoveryKit", rename_all = "camelCase")]
pub async fn recovery_kit(app: AppHandle) -> Result<RecoveryKit, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<crate::ManagerState>();
        let data_dir = state.data_dir();
        let config = crate::ops::load_config(&data_dir)?;
        create(&config, &data_dir)
    })
    .await
    .map_err(|error| format!("recoveryKit: {error}"))?
}

#[tauri::command(rename = "openRecoveryFolder", rename_all = "camelCase")]
pub fn open_recovery_folder(app: AppHandle) -> Result<(), String> {
    let state = app.state::<crate::ManagerState>();
    let folder = recovery_dir(&state.data_dir());
    fs::create_dir_all(&folder).map_err(|error| format!("Kit-Ordner anlegen: {error}"))?;
    crate::shell_open::open_path(&folder)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{LivekitConfig, Mode, PortConfig};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "nexus-recovery-{label}-{}-{}",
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
            mode: Mode::Native,
            domain: None,
            acme_email: Some("admin@example.com".into()),
            lan_host: None,
            tailscale: None,
            native: Default::default(),
            ports: PortConfig {
                http: 18080,
                https: 8443,
            },
            registration_open: true,
            livekit: LivekitConfig { enabled: true },
            data_dir: data_dir.to_string_lossy().to_string(),
        }
    }

    #[test]
    fn kit_contains_versions_paths_commands_and_tasks() {
        let dir = temp_dir("content");
        let effective = config(&dir);
        let text = kit_text(&effective, &dir);

        assert!(text.contains("Nexus - Wiederherstellungs-Kit"));
        assert!(text.contains(&format!("App-Version:       {}", env!("CARGO_PKG_VERSION"))));
        assert!(text.contains("Server-Version:"));
        assert!(text.contains("API-Version:"));
        assert!(text.contains(&dir.to_string_lossy().to_string()));
        assert!(text.contains("Modus:             native"));
        assert!(text.contains("Netzwerk:          local"));
        assert!(text.contains("Ports:             HTTP 18080 / HTTPS 8443"));
        assert!(text.contains("%LOCALAPPDATA%\\Aetos\\Aetos.exe"));
        assert!(text.contains("%LOCALAPPDATA%\\Aetos Control Center\\nexus-manager.exe"));
        assert!(text.contains("%LOCALAPPDATA%\\Aetos Control Center\\nexus-setup.exe"));
        for task in crate::tasks::TASK_NAMES {
            assert!(text.contains(task), "Task fehlt im Kit: {task}");
        }
        assert!(text.contains("native\\backups"));
        assert!(text.contains("D:\\Nexus-Backups"));
        assert!(text.contains("backup-restore --id"));
        assert!(text.contains("tailscale-cert"));
        assert!(text.contains("alert.ps1"));
        assert!(text.contains("Schluessel-Backup"));
        assert!(text.contains("/readyz"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn kit_never_contains_secrets_or_passphrases() {
        let dir = temp_dir("secrets");
        // Diese Dateien dürfen niemals in das Kit einfließen.
        fs::write(dir.join("offsite-passphrase.txt"), "GEHEIME-OFFSITE-PASSPHRASE").unwrap();
        fs::write(dir.join(".env"), "API_TOKEN=GEHEIMER-TOKEN\n").unwrap();
        fs::write(
            dir.join("manager.json"),
            r#"{"mode":"native","apiToken":"TOKEN-123","acmeEmail":"admin@example.com"}"#,
        )
        .unwrap();

        let effective = config(&dir);
        let kit = create(&effective, &dir).unwrap();
        let text = fs::read_to_string(&kit.path).unwrap();

        assert!(text.contains("Wiederherstellungs-Kit"));
        for secret in [
            "GEHEIME-OFFSITE-PASSPHRASE",
            "GEHEIMER-TOKEN",
            "TOKEN-123",
            "admin@example.com",
            "API_TOKEN=",
        ] {
            assert!(!text.contains(secret), "Kit enthält Geheimnis: {secret}");
        }
        // Nur der Pfad zur Passphrase, nie ihr Inhalt.
        assert!(text.contains("offsite-passphrase.txt"));
        assert!(kit.size_bytes > 0);
        assert!(kit.path.ends_with(".txt"));
        let name = Path::new(&kit.path)
            .file_name()
            .unwrap()
            .to_string_lossy()
            .to_string();
        assert!(name.starts_with("recovery-kit-"), "{name}");
        assert!(kit.path.contains("manager"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn kit_is_written_as_utf8_in_manager_folder() {
        let dir = temp_dir("utf8");
        let effective = config(&dir);
        let kit = create(&effective, &dir).unwrap();
        let bytes = fs::read(&kit.path).unwrap();
        let text = String::from_utf8(bytes).expect("Kit ist kein gültiges UTF-8");
        assert!(text.contains("Schluessel"));
        assert_eq!(recovery_dir(&dir), dir.join("manager"));
        let _ = fs::remove_dir_all(&dir);
    }
}
