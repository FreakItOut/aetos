pub mod config;
pub mod model;
pub mod ops;

mod admin;
mod audit;
pub mod backup;
mod bundle;
mod caddy;
pub mod cli;
mod compose;
mod compose_override;
mod elevation;
pub mod firewall;
pub mod health;
mod health_actions;
mod history;
mod http;
mod install;
mod livekit_config;
mod maintenance;
pub mod native;
mod native_actions;
mod pairing;
mod probe;
mod recovery;
mod restore;
mod secrets;
mod selftest;
mod service;
mod settings;
mod shell_open;
mod support;
pub mod tailscale;
pub mod tasks;
pub mod update;
mod winproc;

use std::path::PathBuf;
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager};

use health_actions::{ops_actions_status, run_ops_action};
use model::{
    CreateAdminResult, EnvProbe, Pairing, PrepareResult, ServerConfig, ServiceStatus,
    WriteConfigResult,
};

pub struct ManagerState {
    data_dir: Mutex<PathBuf>,
    /// Zuletzt ermittelter Selbsttest (beim Start einmal automatisch).
    self_test: Mutex<Option<selftest::SelfTestReport>>,
}

impl ManagerState {
    fn new() -> Self {
        Self {
            data_dir: Mutex::new(config::default_data_dir()),
            self_test: Mutex::new(None),
        }
    }

    fn data_dir(&self) -> PathBuf {
        self.data_dir.lock().expect("ManagerState").clone()
    }

    fn set_data_dir(&self, path: PathBuf) {
        *self.data_dir.lock().expect("ManagerState") = path;
    }

    fn cached_self_test(&self) -> Option<selftest::SelfTestReport> {
        self.self_test.lock().expect("ManagerState").clone()
    }

    fn store_self_test(&self, report: selftest::SelfTestReport) {
        *self.self_test.lock().expect("ManagerState") = Some(report);
    }
}

fn bundle_dir(app: &AppHandle) -> PathBuf {
    if let Ok(resource) = app.path().resource_dir() {
        for candidate in [resource.join("server"), resource.join("_up_/server")] {
            if candidate.join("infra/docker-compose.prod.yml").is_file() {
                return candidate;
            }
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../server")
}

fn current_config(state: &ManagerState) -> Result<ServerConfig, String> {
    ops::load_config(&state.data_dir())
}

fn emit_stack(app: &AppHandle, state: &ManagerState) {
    let statuses = ops::status(&state.data_dir());
    let _ = app.emit("stack:changed", statuses);
}

#[tauri::command(rename = "probe", rename_all = "camelCase")]
async fn probe(app: AppHandle) -> Result<EnvProbe, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        Ok(ops::probe(&state.data_dir()))
    })
    .await
    .map_err(|error| format!("probe: {error}"))?
}

#[tauri::command(rename = "prepareServer", rename_all = "camelCase")]
async fn prepare_server(app: AppHandle) -> Result<PrepareResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let target = state.data_dir();
        let dir = ops::prepare(&target, &bundle_dir(&app))?;
        Ok(PrepareResult { dir })
    })
    .await
    .map_err(|error| format!("prepareServer: {error}"))?
}

#[tauri::command(rename = "writeConfig", rename_all = "camelCase")]
async fn write_config(app: AppHandle, config: ServerConfig) -> Result<WriteConfigResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let result = ops::configure(&config, &bundle_dir(&app))?;
        let state = app.state::<ManagerState>();
        state.set_data_dir(PathBuf::from(config.data_dir.trim()));
        Ok(result)
    })
    .await
    .map_err(|error| format!("writeConfig: {error}"))?
}

#[tauri::command(rename = "startStack", rename_all = "camelCase")]
async fn start_stack(
    app: AppHandle,
    allow_without_firewall: Option<bool>,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        let result = ops::start(&config, allow_without_firewall.unwrap_or(false));
        emit_stack(&app, &state);
        result
    })
    .await
    .map_err(|error| format!("startStack: {error}"))?
}

#[tauri::command(rename = "stopStack", rename_all = "camelCase")]
fn stop_stack(app: AppHandle) -> Result<(), String> {
    let state = app.state::<ManagerState>();
    let config = current_config(&state)?;
    let result = ops::stop(&config);
    emit_stack(&app, &state);
    result
}

#[tauri::command(rename = "restartStack", rename_all = "camelCase")]
async fn restart_stack(app: AppHandle, allow_without_firewall: Option<bool>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        let result = ops::restart(&config, allow_without_firewall.unwrap_or(false));
        emit_stack(&app, &state);
        result
    })
    .await
    .map_err(|error| format!("restartStack: {error}"))?
}

#[tauri::command(rename = "stackStatus", rename_all = "camelCase")]
fn stack_status(app: AppHandle) -> Vec<ServiceStatus> {
    let state = app.state::<ManagerState>();
    ops::status(&state.data_dir())
}

#[tauri::command(rename = "readLogs", rename_all = "camelCase")]
fn read_logs(app: AppHandle, service: String, lines: u32) -> Result<Vec<String>, String> {
    let state = app.state::<ManagerState>();
    ops::logs(&state.data_dir(), &service, lines)
}

#[tauri::command(rename = "createAdmin", rename_all = "camelCase")]
async fn create_admin(
    app: AppHandle,
    handle: String,
    password: String,
) -> Result<CreateAdminResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        ops::create_admin(&config, &handle, &password)
    })
    .await
    .map_err(|error| format!("createAdmin: {error}"))?
}

#[tauri::command(rename = "pairing", rename_all = "camelCase")]
fn pairing(app: AppHandle) -> Result<Pairing, String> {
    let state = app.state::<ManagerState>();
    let config = current_config(&state)?;
    pairing::pairing(&config)
}

#[tauri::command(rename = "openExternal", rename_all = "camelCase")]
fn open_external(url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Nur http(s)-URLs erlaubt.".into());
    }
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("URL enthÃ¤lt unerlaubte Zeichen.".into());
    }
    shell_open::open_path(std::path::Path::new(&url))
}

#[tauri::command(rename = "exportCa", rename_all = "camelCase")]
async fn export_ca(app: AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        ops::export_ca(&config)
    })
    .await
    .map_err(|error| format!("exportCa: {error}"))?
}

#[tauri::command(rename = "openDataDir", rename_all = "camelCase")]
fn open_data_dir(app: AppHandle) -> Result<(), String> {
    let state = app.state::<ManagerState>();
    let dir = state.data_dir();
    if !dir.is_dir() {
        return Err("Datenverzeichnis existiert noch nicht (configure zuerst).".into());
    }
    shell_open::open_path(&dir)
}

#[tauri::command(rename = "openDocs", rename_all = "camelCase")]
fn open_docs(app: AppHandle) -> Result<(), String> {
    let path = bundle_dir(&app).join("docs/DEPLOYMENT.md");
    if !path.is_file() {
        return Err("Doku fehlt im Bundle (manager:bundle erneut ausfÃ¼hren).".into());
    }
    shell_open::open_path(&path)
}

#[tauri::command(rename = "adminStats", rename_all = "camelCase")]
async fn admin_stats(app: AppHandle) -> Result<admin::AdminStats, String> {
    run_admin(app, |config| admin::stats(config)).await
}

#[tauri::command(rename = "auditLog", rename_all = "camelCase")]
async fn audit_log(
    app: AppHandle,
    query: Option<audit::AuditQuery>,
) -> Result<audit::AuditPage, String> {
    run_admin(app, move |config| {
        audit::list(config, &query.unwrap_or_default())
    })
    .await
}

#[tauri::command(rename = "listUsers", rename_all = "camelCase")]
async fn list_users(
    app: AppHandle,
    query: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
) -> Result<admin::ListUsers, String> {
    run_admin(app, move |config| {
        admin::list_users(config, query.as_deref(), cursor.as_deref(), limit)
    })
    .await
}

#[tauri::command(rename = "createUser", rename_all = "camelCase")]
async fn create_user(
    app: AppHandle,
    handle: String,
    password: String,
    display_name: Option<String>,
    is_admin: Option<bool>,
) -> Result<admin::AdminUser, String> {
    run_admin(app, move |config| {
        admin::create_user(
            config,
            &admin::CreateUserInput {
                handle,
                password,
                display_name,
                is_admin,
            },
        )
    })
    .await
}

#[tauri::command(rename = "updateUser", rename_all = "camelCase")]
async fn update_user(
    app: AppHandle,
    id: String,
    display_name: Option<String>,
    is_admin: Option<bool>,
    is_disabled: Option<bool>,
) -> Result<admin::AdminUser, String> {
    run_admin(app, move |config| {
        admin::update_user(
            config,
            &id,
            &admin::UpdateUserInput {
                display_name,
                is_admin,
                is_disabled,
            },
        )
    })
    .await
}

#[tauri::command(rename = "resetUserPassword", rename_all = "camelCase")]
async fn reset_user_password(app: AppHandle, id: String, password: String) -> Result<(), String> {
    run_admin(app, move |config| {
        admin::reset_password(config, &id, &password)
    })
    .await
}

#[tauri::command(rename = "revokeUserSessions", rename_all = "camelCase")]
async fn revoke_user_sessions(app: AppHandle, id: String) -> Result<admin::Revoked, String> {
    run_admin(app, move |config| admin::revoke_sessions(config, &id)).await
}

#[tauri::command(rename = "getSettings", rename_all = "camelCase")]
async fn get_settings(app: AppHandle) -> Result<admin::AdminSettings, String> {
    run_admin(app, admin::get_settings).await
}

#[tauri::command(rename = "setRegistration", rename_all = "camelCase")]
async fn set_registration(app: AppHandle, open: bool) -> Result<admin::AdminSettings, String> {
    run_admin(app, move |config| admin::set_registration(config, open)).await
}

async fn run_admin<T, F>(app: AppHandle, action: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&ServerConfig) -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        action(&config)
    })
    .await
    .map_err(|error| format!("Admin-Aufruf: {error}"))?
}

#[tauri::command(rename = "createBackup", rename_all = "camelCase")]
async fn create_backup(app: AppHandle) -> Result<backup::BackupInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        emit_progress(
            &app,
            "backup:progress",
            "dump",
            "Backup wird erstelltâ€¦",
            10,
        )?;
        let info = backup::create(&config)?;
        if !info.warnings.is_empty() {
            emit_progress(
                &app,
                "backup:progress",
                "warning",
                &format!("ACL-Härtung übersprungen: {}", info.warnings.join("; ")),
                90,
            )?;
        }
        emit_progress(
            &app,
            "backup:progress",
            "done",
            "Backup abgeschlossen.",
            100,
        )?;
        Ok(info)
    })
    .await
    .map_err(|error| format!("createBackup: {error}"))?
}

#[tauri::command(rename = "listBackups", rename_all = "camelCase")]
fn list_backups(app: AppHandle) -> Vec<backup::BackupInfo> {
    let state = app.state::<ManagerState>();
    let data_dir = state.data_dir();
    match config::load_manager_config(&data_dir) {
        Ok(config) => backup::list(&config),
        Err(_) => Vec::new(),
    }
}

#[tauri::command(rename = "restoreBackup", rename_all = "camelCase")]
async fn restore_backup(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        let handle = app.clone();
        let result = restore::execute(&config, &id, &mut |step, message, percent| {
            let _ = emit_progress(&handle, "restore:progress", step, message, percent);
        });
        emit_stack(&app, &state);
        result
    })
    .await
    .map_err(|error| format!("restoreBackup: {error}"))?
}

#[tauri::command(rename = "deleteBackup", rename_all = "camelCase")]
fn delete_backup(app: AppHandle, id: String) -> Result<(), String> {
    let state = app.state::<ManagerState>();
    let data_dir = state.data_dir();
    let config = config::load_manager_config(&data_dir)?;
    backup::delete(&config, &id)
}

#[tauri::command(rename = "getBackupSchedule", rename_all = "camelCase")]
fn get_backup_schedule(app: AppHandle) -> settings::BackupSchedule {
    let state = app.state::<ManagerState>();
    settings::load(&state.data_dir()).backup_schedule
}

#[tauri::command(rename = "setBackupSchedule", rename_all = "camelCase")]
async fn set_backup_schedule(
    app: AppHandle,
    schedule: settings::BackupSchedule,
) -> Result<settings::BackupSchedule, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = config::load_manager_config(&state.data_dir())?;
        backup::set_schedule(&config, &schedule)?;
        Ok(schedule)
    })
    .await
    .map_err(|error| format!("setBackupSchedule: {error}"))?
}

#[tauri::command(rename = "nativeAutostartStatus", rename_all = "camelCase")]
fn native_autostart_status() -> tasks::TaskStatus {
    tasks::status(tasks::AUTOSTART_TASK)
}

#[tauri::command(rename = "setNativeAutostart", rename_all = "camelCase")]
async fn set_native_autostart(
    app: AppHandle,
    enabled: bool,
) -> Result<tasks::SetAutostartResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        if config.mode != model::Mode::Native {
            return Err("Autostart ist nur im Native-Modus verfügbar.".into());
        }
        // Kein doppelter Start: Bei installiertem Dienst übernimmt dieser
        // Autostart und Watchdog; die Tasks bleiben dann deaktiviert.
        if enabled && service::installed() {
            return Err(
                "Der Windows-Dienst 'AetosServer' ist installiert und startet den Server bereits. \
                 Erst den Dienst entfernen (Einstellungen > Windows-Dienst), dann den \
                 Autostart-Task wieder aktivieren."
                    .into(),
            );
        }
        let exe = std::env::current_exe().map_err(|error| format!("Exe-Pfad: {error}"))?;
        if enabled {
            tasks::create_autostart(&exe)?;
        } else {
            tasks::delete(tasks::AUTOSTART_TASK)?;
        }
        let status = tasks::status(tasks::AUTOSTART_TASK);
        Ok(tasks::SetAutostartResult {
            enabled: status.enabled,
        })
    })
    .await
    .map_err(|error| format!("setNativeAutostart: {error}"))?
}

#[tauri::command(rename = "repairTasks", rename_all = "camelCase")]
async fn repair_tasks(app: AppHandle) -> Result<tasks::EnsureReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let data_dir = state.data_dir();
        let exe = tasks::manager_exe();
        Ok(tasks::ensure_tasks(&data_dir, &exe))
    })
    .await
    .map_err(|error| format!("repairTasks: {error}"))?
}

/// Prüft die Nexus-Tasks (Soll/Ist) ohne zu ändern.
#[tauri::command(rename = "taskStatus", rename_all = "camelCase")]
async fn task_status(app: AppHandle) -> Result<tasks::EnsureReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let data_dir = state.data_dir();
        let exe = tasks::manager_exe();
        Ok(tasks::task_status(&data_dir, &exe))
    })
    .await
    .map_err(|error| format!("taskStatus: {error}"))?
}

/// Legt die fehlenden Wartungs-Tasks an (Retention/DB/Bericht). Vorhandene
/// Tasks bleiben unverändert.
#[tauri::command(rename = "ensureOpsTasks", rename_all = "camelCase")]
async fn ensure_ops_tasks(app: AppHandle) -> Result<tasks::OpsTaskCreateReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        Ok(tasks::ensure_ops_tasks(&state.data_dir()))
    })
    .await
    .map_err(|error| format!("ensureOpsTasks: {error}"))?
}

/// Wartungszustand (Retention/DB/Bericht/DR-Dauer) – rein lesend.
#[tauri::command(rename = "maintenanceReport", rename_all = "camelCase")]
async fn maintenance_report(app: AppHandle) -> Result<maintenance::MaintenanceReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        Ok(maintenance::report(&state.data_dir()))
    })
    .await
    .map_err(|error| format!("maintenanceReport: {error}"))?
}

/// Text des zuletzt geschriebenen Speicher-Berichts (oder `null`).
#[tauri::command(rename = "storageReportText", rename_all = "camelCase")]
async fn storage_report_text(app: AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        Ok(maintenance::storage_report_text(&state.data_dir()))
    })
    .await
    .map_err(|error| format!("storageReportText: {error}"))?
}

/// Führt den Selbsttest aus und cached das Ergebnis. `refresh = false` liefert
/// das Start-Ergebnis ohne erneute Prüfung.
#[tauri::command(rename = "selfTest", rename_all = "camelCase")]
async fn self_test(app: AppHandle, refresh: Option<bool>) -> Result<selftest::SelfTestReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        if refresh == Some(false) {
            if let Some(cached) = state.cached_self_test() {
                return Ok(cached);
            }
        }
        let data_dir = state.data_dir();
        let config = current_config(&state)?;
        let exe = tasks::manager_exe();
        let report = selftest::run_self_test(&config, &data_dir, &exe);
        state.store_self_test(report.clone());
        Ok(report)
    })
    .await
    .map_err(|error| format!("selfTest: {error}"))?
}

/// Führt den Selbsttest aus und repariert anschließend abweichende Tasks.
#[tauri::command(rename = "repairAndSelfTest", rename_all = "camelCase")]
async fn repair_and_self_test(app: AppHandle) -> Result<selftest::SelfTestReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let data_dir = state.data_dir();
        let config = current_config(&state)?;
        let exe = tasks::manager_exe();
        let _ = tasks::ensure_tasks(&data_dir, &exe);
        let report = selftest::run_self_test(&config, &data_dir, &exe);
        state.store_self_test(report.clone());
        Ok(report)
    })
    .await
    .map_err(|error| format!("repairAndSelfTest: {error}"))?
}

#[tauri::command(rename = "checkUpdate", rename_all = "camelCase")]
async fn check_update(app: AppHandle) -> Result<update::UpdateCheck, String> {
    run_update(app, update::check).await
}

#[tauri::command(rename = "applyUpdate", rename_all = "camelCase")]
async fn apply_update(app: AppHandle) -> Result<update::UpdateCheck, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        let handle = app.clone();
        update::apply(&config, move |step, message, percent| {
            let _ = emit_progress(&handle, "update:progress", step, message, percent);
        })
    })
    .await
    .map_err(|error| format!("applyUpdate: {error}"))?
}

#[tauri::command(rename = "rollbackUpdate", rename_all = "camelCase")]
async fn rollback_update(app: AppHandle) -> Result<update::UpdateCheck, String> {
    run_update(app, update::rollback).await
}

async fn run_update<T, F>(app: AppHandle, action: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&ServerConfig) -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        action(&config)
    })
    .await
    .map_err(|error| format!("Update-Aufruf: {error}"))?
}

#[tauri::command(rename = "firewallStatus", rename_all = "camelCase")]
async fn firewall_status(app: AppHandle) -> Result<firewall::FirewallStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        Ok(firewall::status(&config))
    })
    .await
    .map_err(|error| format!("firewallStatus: {error}"))?
}

#[tauri::command(rename = "applyFirewall", rename_all = "camelCase")]
async fn apply_firewall(app: AppHandle) -> Result<firewall::FirewallApplyResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        emit_progress(
            &app,
            "firewall:progress",
            "apply",
            "Firewall-Regeln setzen…",
            10,
        )?;
        let result = firewall::apply(&config)?;
        for warning in &result.warnings {
            emit_progress(&app, "firewall:progress", "warning", warning, 90)?;
        }
        emit_progress(
            &app,
            "firewall:progress",
            "done",
            "Firewall-Regeln aktiv.",
            100,
        )?;
        Ok(result)
    })
    .await
    .map_err(|error| format!("applyFirewall: {error}"))?
}

#[tauri::command(rename = "removeFirewall", rename_all = "camelCase")]
async fn remove_firewall(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        emit_progress(
            &app,
            "firewall:progress",
            "remove",
            "Firewall-Regeln entfernenâ€¦",
            10,
        )?;
        firewall::remove(&config)?;
        emit_progress(
            &app,
            "firewall:progress",
            "done",
            "Firewall-Regeln entfernt.",
            100,
        )?;
        Ok(())
    })
    .await
    .map_err(|error| format!("removeFirewall: {error}"))?
}

#[tauri::command(rename = "systemHealth", rename_all = "camelCase")]
async fn system_health(app: AppHandle) -> Result<health::SystemHealth, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        let snapshot = health::snapshot(&config);
        // Verlauf für die Sparklines; Fehler dürfen den Health-Status nie blockieren.
        let _ = history::append(&state.data_dir(), &snapshot);
        Ok(snapshot)
    })
    .await
    .map_err(|error| format!("systemHealth: {error}"))?
}

#[tauri::command(rename = "healthHistory", rename_all = "camelCase")]
fn health_history(app: AppHandle) -> Vec<history::HealthSample> {
    let state = app.state::<ManagerState>();
    history::load(&state.data_dir())
}

#[tauri::command(rename = "tailscaleStatus", rename_all = "camelCase")]
async fn tailscale_status() -> Result<model::TailscaleStatus, String> {
    tauri::async_runtime::spawn_blocking(tailscale::status)
        .await
        .map_err(|error| format!("tailscaleStatus: {error}"))
}

#[tauri::command(rename = "installTailscale", rename_all = "camelCase")]
async fn install_tailscale(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || install::install_tailscale(&app))
        .await
        .map_err(|error| format!("installTailscale: {error}"))?
}

#[tauri::command(rename = "tailscaleCert", rename_all = "camelCase")]
async fn tailscale_cert(app: AppHandle) -> Result<model::TailscaleCertResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        let result = tailscale::cert(&config);
        if result.ok {
            // Caddyfile neu rendern, damit `tls /certs/...` sofort greift.
            let _ = ops::refresh_caddy(&config, &bundle_dir(&app));
        }
        Ok(result)
    })
    .await
    .map_err(|error| format!("tailscaleCert: {error}"))?
}

#[tauri::command(rename = "nativePrepare", rename_all = "camelCase")]
async fn native_prepare(app: AppHandle) -> Result<native::NativePrepareResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let data_dir = state.data_dir();
        let config = current_config(&state)?;
        let bundle = bundle_dir(&app);
        if native::is_running(&config) {
            return Err("Native-Stack läuft; erst nativeStop ausführen.".into());
        }
        ops::prepare(&data_dir, &bundle)?;
        emit_progress(
            &app,
            "native:progress",
            "prepare",
            "Native-Komponenten prüfen …",
            1,
        )?;
        let handle = app.clone();
        let result = native::prepare(&config, &bundle, &move |step, message, percent| {
            let _ = emit_progress(&handle, "native:progress", step, message, percent);
        })?;
        emit_native_changed(&app, &config, &bundle);
        Ok(result)
    })
    .await
    .map_err(|error| format!("nativePrepare: {error}"))?
}

#[tauri::command(rename = "nativeStart", rename_all = "camelCase")]
async fn native_start(
    app: AppHandle,
    allow_without_firewall: Option<bool>,
) -> Result<native::NativeStartResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        let bundle = bundle_dir(&app);
        let handle = app.clone();
        let result = native::start_with(
            &config,
            &bundle,
            &move |step, message, percent| {
                let _ = emit_progress(&handle, "native:progress", step, message, percent);
            },
            allow_without_firewall.unwrap_or(false),
        );
        emit_native_changed(&app, &config, &bundle);
        result
    })
    .await
    .map_err(|error| format!("nativeStart: {error}"))?
}

#[tauri::command(rename = "nativeStop", rename_all = "camelCase")]
async fn native_stop(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        let bundle = bundle_dir(&app);
        let result = native::stop(&config, &bundle);
        // Kein Status-Check im Command-Pfad: Der Stop kehrt direkt nach dem
        // Beenden der Prozesse zurück. Das leichte `native:changed` folgt
        // asynchron; die UI lädt den vollen Status selbst per `nativeStatus`.
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = handle.emit("native:changed", native::stopped_status());
        });
        result
    })
    .await
    .map_err(|error| format!("nativeStop: {error}"))?
}

#[tauri::command(rename = "nativeRestart", rename_all = "camelCase")]
async fn native_restart(
    app: AppHandle,
    allow_without_firewall: Option<bool>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        let bundle = bundle_dir(&app);
        let handle = app.clone();
        let result = native::restart(
            &config,
            &bundle,
            &move |step, message, percent| {
                let _ = emit_progress(&handle, "native:progress", step, message, percent);
            },
            allow_without_firewall.unwrap_or(false),
        );
        emit_native_changed(&app, &config, &bundle);
        result
    })
    .await
    .map_err(|error| format!("nativeRestart: {error}"))?
}

#[tauri::command(rename = "nativeStatus", rename_all = "camelCase")]
async fn native_status(app: AppHandle) -> Result<native::NativeStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        Ok(native::status(&config, &bundle_dir(&app)))
    })
    .await
    .map_err(|error| format!("nativeStatus: {error}"))?
}

#[tauri::command(rename = "nativeProbe", rename_all = "camelCase")]
async fn native_probe(app: AppHandle) -> Result<native::NativeProbe, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        Ok(native::probe(&config, &bundle_dir(&app)))
    })
    .await
    .map_err(|error| format!("nativeProbe: {error}"))?
}

#[tauri::command(rename = "nativeLogs", rename_all = "camelCase")]
async fn native_logs(
    app: AppHandle,
    service: String,
    lines: Option<u32>,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        native::logs(&config, &service, lines.unwrap_or(200))
    })
    .await
    .map_err(|error| format!("nativeLogs: {error}"))?
}

#[tauri::command(rename = "getMode", rename_all = "camelCase")]
fn get_mode(app: AppHandle) -> Result<model::Mode, String> {
    let state = app.state::<ManagerState>();
    Ok(current_config(&state)?.mode)
}

// ── Windows-Dienst (optional, UAC) ───────────────────────────────────────

#[tauri::command(rename = "serviceStatus", rename_all = "camelCase")]
async fn service_status(app: AppHandle) -> Result<service::ServiceInstallStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let plan = service::ServicePlan::current_exe()?;
        Ok(service::status(
            &service::ElevatedBackend,
            &plan,
            &state.data_dir(),
        ))
    })
    .await
    .map_err(|error| format!("serviceStatus: {error}"))?
}

#[tauri::command(rename = "installService", rename_all = "camelCase")]
async fn install_service(app: AppHandle) -> Result<service::ServiceInstallStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let plan = service::ServicePlan::current_exe()?;
        service::install(&service::ElevatedBackend, &plan, &state.data_dir())
    })
    .await
    .map_err(|error| format!("installService: {error}"))?
}

#[tauri::command(rename = "uninstallService", rename_all = "camelCase")]
async fn uninstall_service(app: AppHandle) -> Result<service::ServiceInstallStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let plan = service::ServicePlan::current_exe()?;
        service::uninstall(&service::ElevatedBackend, &plan, &state.data_dir())
    })
    .await
    .map_err(|error| format!("uninstallService: {error}"))?
}

// ── Einzel-Dienststeuerung (Whitelist) ──────────────────────────────────

#[tauri::command(rename = "nativeServiceControls", rename_all = "camelCase")]
async fn native_service_controls(
    app: AppHandle,
) -> Result<Vec<native_actions::ServiceControlInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        Ok(native_actions::statuses(&config, &bundle_dir(&app)))
    })
    .await
    .map_err(|error| format!("nativeServiceControls: {error}"))?
}

#[tauri::command(rename = "nativeServiceAction", rename_all = "camelCase")]
async fn native_service_action(
    app: AppHandle,
    name: String,
    action: String,
) -> Result<native_actions::ServiceActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ManagerState>();
        let config = current_config(&state)?;
        let result = native_actions::run(&config, &bundle_dir(&app), &name, &action)?;
        emit_native_changed(&app, &config, &bundle_dir(&app));
        Ok(result)
    })
    .await
    .map_err(|error| format!("nativeServiceAction: {error}"))?
}

fn emit_native_changed(app: &AppHandle, config: &ServerConfig, bundle: &PathBuf) {
    let status = native::status(config, bundle);
    let _ = app.emit("native:changed", status);
}

fn emit_progress(
    app: &AppHandle,
    event: &str,
    step: &str,
    message: &str,
    percent: u8,
) -> Result<(), String> {
    app.emit(
        event,
        model::SetupProgress {
            step: step.to_string(),
            message: message.to_string(),
            percent,
        },
    )
    .map_err(|error| format!("Fortschritt senden: {error}"))
}

#[tauri::command(rename = "installDocker", rename_all = "camelCase")]
async fn install_docker(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || install::install(&app))
        .await
        .map_err(|error| format!("installDocker: {error}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // Zweite Instanz: bestehendes Fenster fokussieren, nicht doppelt starten.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .manage(ManagerState::new())
        .setup(|app| {
            // Nach dem Konfig-Load: Tasks gegen das Soll prüfen/heilen und den
            // Selbsttest einmal ausführen. Fehler dürfen den Start nie
            // verhindern; der Zustand ist später über die Commands abrufbar.
            let handle = app.handle().clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let state = handle.state::<ManagerState>();
                let data_dir = state.data_dir();
                let exe = tasks::manager_exe();
                let report = tasks::ensure_tasks(&data_dir, &exe);
                if report.problems > 0 {
                    eprintln!(
                        "[tasks] {} von {} Nexus-Tasks fehlerhaft ({} repariert)",
                        report.problems,
                        report.entries.len(),
                        report.repaired
                    );
                }
                if let Ok(config) = config::load_manager_config(&data_dir) {
                    let selftest = selftest::run_self_test(&config, &data_dir, &exe);
                    state.store_self_test(selftest.clone());
                    if !selftest.all_ok() {
                        eprintln!(
                            "[selftest] {} ({} Probleme, {} Warnungen)",
                            selftest.summary(),
                            selftest.problems,
                            selftest.warnings
                        );
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            probe,
            prepare_server,
            write_config,
            start_stack,
            stop_stack,
            restart_stack,
            stack_status,
            read_logs,
            create_admin,
            pairing,
            open_external,
            export_ca,
            open_data_dir,
            open_docs,
            install_docker,
            admin_stats,
            audit_log,
            list_users,
            create_user,
            update_user,
            reset_user_password,
            revoke_user_sessions,
            get_settings,
            set_registration,
            create_backup,
            list_backups,
            restore_backup,
            restore::check_restore,
            delete_backup,
            get_backup_schedule,
            set_backup_schedule,
            native_autostart_status,
            set_native_autostart,
            repair_tasks,
            task_status,
            self_test,
            repair_and_self_test,
            maintenance_report,
            storage_report_text,
            ensure_ops_tasks,
            check_update,
            apply_update,
            rollback_update,
            firewall_status,
            apply_firewall,
            remove_firewall,
            system_health,
            health_history,
            support::create_support_bundle,
            support::open_support_folder,
            support::effective_config_command,
            recovery::recovery_kit,
            recovery::open_recovery_folder,
            ops_actions_status,
            run_ops_action,
            tailscale_status,
            install_tailscale,
            tailscale_cert,
            native_prepare,
            native_start,
            native_stop,
            native_restart,
            native_status,
            native_probe,
            native_logs,
            native_service_controls,
            native_service_action,
            service_status,
            install_service,
            uninstall_service,
            get_mode
        ])
        .run(tauri::generate_context!())
        .expect("Nexus Server Control Center konnte nicht starten");
}
