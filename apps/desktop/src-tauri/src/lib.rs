//! Nexus Desktop — Tauri-2-Shell.
//!
//! Die App lädt denselben Web-Build wie die Browser-SPA
//! (siehe `tauri.conf.json`: frontendDist → apps/web/dist).
//!
//! Deep-Links: `nexus://server?url=<encoded>` erlaubt den Wechsel auf einen
//! selbst gehosteten Nexus-Server. Die Shell parst/validiert die URL und sendet
//! sie als Event `nexus:server-url` an die WebView; zusätzlich liegt sie als
//! Pending-URL für den Kaltstart bereit.

use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_deep_link::DeepLinkExt;
use url::Url;

mod autostart;
mod settings;
mod tray;

use settings::{DesktopSettings, SettingsState};

/// Beim Start empfangene Server-URL, bis die WebView sie abholt.
#[derive(Default)]
struct PendingServerUrl(Mutex<Option<String>>);

fn is_local_host(host: &str) -> bool {
    matches!(host.to_ascii_lowercase().as_str(), "localhost" | "127.0.0.1" | "[::1]" | "::1")
}

/// Validiert eine http(s)-URL und normalisiert sie auf `…/api/v1`.
/// `http` ist ausschließlich für Loopback-Hosts erlaubt.
fn normalize_http_url(raw: &str) -> Option<String> {
    let mut parsed = Url::parse(raw.trim()).ok()?;

    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let host = parsed.host_str()?.to_string();
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    if parsed.scheme() == "http" && !is_local_host(&host) {
        return None;
    }

    parsed.set_query(None);
    parsed.set_fragment(None);

    let path = parsed.path().trim_end_matches('/').to_string();
    let base_path = if path.is_empty() {
        "/api/v1".to_string()
    } else if path == "/api/v1" || path.ends_with("/api/v1") {
        path
    } else {
        format!("{path}/api/v1")
    };
    parsed.set_path(&base_path);

    let mut normalized = parsed.to_string();
    while normalized.ends_with('/') {
        normalized.pop();
    }
    Some(normalized)
}

/// `nexus://server?url=…` → normalisierte API-URL.
fn server_url_from_deep_link(raw: &str) -> Option<String> {
    let parsed = Url::parse(raw).ok()?;
    if parsed.scheme() != "nexus" {
        return None;
    }

    let action = match parsed.host_str() {
        Some(host) if !host.is_empty() => host.to_string(),
        _ => parsed.path().trim_start_matches('/').to_string(),
    };
    if action != "server" {
        return None;
    }

    let target = parsed
        .query_pairs()
        .find(|(key, _)| key == "url")
        .map(|(_, value)| value.into_owned())?;
    normalize_http_url(&target)
}

fn server_url_from_args(args: &[String]) -> Option<String> {
    args.iter().find_map(|arg| server_url_from_deep_link(arg))
}

/// Event an die WebView senden, Pending-URL setzen und Fenster fokussieren.
fn emit_server_url(app: &AppHandle, url: &str) {
    if let Some(state) = app.try_state::<PendingServerUrl>() {
        if let Ok(mut pending) = state.0.lock() {
            *pending = Some(url.to_string());
        }
    }

    let _ = app.emit("nexus:server-url", url.to_string());
    tray::show_main(app);
}

/// WebView holt die Start-URL ab, falls das Event vor dem Listener kam.
#[tauri::command]
fn take_pending_server_url(state: State<'_, PendingServerUrl>) -> Option<String> {
    state.0.lock().ok().and_then(|mut pending| pending.take())
}

/// Desktop-Einstellungen lesen (Tray-Verhalten, minimiert starten).
#[tauri::command]
fn get_desktop_settings(state: State<'_, SettingsState>) -> DesktopSettings {
    state.get().preferences()
}

/// Desktop-Einstellungen speichern; gibt den persistierten Stand zurück.
///
/// Ändert sich „minimiert starten" und ist der Autostart aktiv, wird die
/// Run-Registry sofort mit/ohne `--minimized` neu geschrieben.
#[tauri::command]
fn set_desktop_settings(
    state: State<'_, SettingsState>,
    settings: DesktopSettings,
) -> DesktopSettings {
    let previous = state.get();
    let saved = state.set_preferences(settings);

    if previous.start_minimized != saved.start_minimized {
        if let Ok(true) = autostart::current_enabled() {
            if let Ok(executable) = std::env::current_exe() {
                let _ = autostart::set_current(&executable, saved.start_minimized, true);
            }
        }
    }

    saved.preferences()
}

/// Ist der Client für den Windows-Login-Autostart eingetragen?
#[tauri::command]
fn get_client_autostart() -> Result<bool, String> {
    autostart::current_enabled()
}

/// Welche Desktop-Features unterstützt diese Plattform?
///
/// Die WebView blendet den Autostart-Schalter auf Nicht-Windows aus, statt ihn
/// mit einer Fehlermeldung anzubieten.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopCapabilities {
    autostart: bool,
}

#[tauri::command]
fn get_desktop_capabilities() -> DesktopCapabilities {
    DesktopCapabilities {
        autostart: cfg!(windows),
    }
}

/// Autostart ein-/ausschalten (HKCU Run-Wert `Aetos`).
#[tauri::command]
fn set_client_autostart(state: State<'_, SettingsState>, enabled: bool) -> Result<bool, String> {
    if !enabled {
        // Deaktivieren braucht keinen EXE-Pfad und muss auch dann klappen,
        // wenn `current_exe` (z. B. unter WSL/Portable) fehlschlägt.
        return autostart::set_current(std::path::Path::new(""), false, false);
    }

    let executable = std::env::current_exe()
        .map_err(|error| format!("Pfad der laufenden EXE nicht ermittelbar: {error}"))?;
    let start_minimized = state.get().start_minimized;
    autostart::set_current(&executable, start_minimized, true)
}

/// Ungelesen-Badge im nativen Fenster.
///
/// Setzt den Fenstertitel (`(3) Aetos`) und – wo die Plattform es ohne
/// Zusatz-Dependency erlaubt – ein Taskleisten-Badge. Windows kennt keinen
/// Zähler, dort wird bei `count > 0` ein rotes Overlay-Icon gesetzt; macOS/
/// Linux nutzen `set_badge_count`. Fehlende Rechte/Plattform-Support werden
/// still ignoriert, der Titel bleibt in jedem Fall korrekt.
#[tauri::command]
fn set_window_unread_badge(app: AppHandle, count: i64, title: String) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Fenster 'main' nicht gefunden".to_string())?;

    window
        .set_title(&title)
        .map_err(|error| error.to_string())?;

    let safe_count = count.max(0);

    #[cfg(target_os = "windows")]
    {
        let overlay = if safe_count > 0 {
            Some(badge_overlay_image())
        } else {
            None
        };
        // Best effort: fehlende Windows-Features blockieren den Titel nicht.
        let _ = window.set_overlay_icon(overlay);
    }

    #[cfg(not(target_os = "windows"))]
    {
        let value = if safe_count > 0 {
            Some(safe_count)
        } else {
            None
        };
        let _ = window.set_badge_count(value);
    }

    Ok(())
}

/// 32×32-RGBA eines gefüllten roten Kreises für das Windows-Overlay.
#[cfg(target_os = "windows")]
fn badge_overlay_image() -> tauri::image::Image<'static> {
    const SIZE: u32 = 32;
    let mut rgba = vec![0u8; (SIZE * SIZE * 4) as usize];
    let center = (SIZE as f32 - 1.0) / 2.0;
    let radius = SIZE as f32 / 2.0 - 1.0;
    for y in 0..SIZE {
        for x in 0..SIZE {
            let dx = x as f32 - center;
            let dy = y as f32 - center;
            if (dx * dx + dy * dy).sqrt() > radius {
                continue;
            }
            let offset = ((y * SIZE + x) * 4) as usize;
            rgba[offset] = 0xef;
            rgba[offset + 1] = 0x1b;
            rgba[offset + 2] = 0x2c;
            rgba[offset + 3] = 0xff;
        }
    }
    tauri::image::Image::new_owned(rgba, SIZE, SIZE)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Muss vor allen anderen Plugins registriert werden: leitet einen
        // zweiten Start (z. B. Deep-Link-Klick) an die laufende Instanz.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(url) = server_url_from_args(&argv) {
                emit_server_url(app, &url);
            } else if !settings::has_minimized_argument(&argv) {
                tray::show_main(app);
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(PendingServerUrl::default())
        .invoke_handler(tauri::generate_handler![
            take_pending_server_url,
            set_window_unread_badge,
            get_desktop_settings,
            set_desktop_settings,
            get_desktop_capabilities,
            get_client_autostart,
            set_client_autostart
        ])
        .setup(|app| {
            // Kaltstart: `nexus://…` steht in den Prozess-Argumenten.
            let args: Vec<String> = std::env::args().collect();

            // Desktop-Einstellungen früh laden: Tray/Startlogik brauchen sie.
            let config_dir = app.path().app_config_dir().ok();
            let settings_path = config_dir.map(|dir| settings::settings_path(&dir));
            let settings_state = SettingsState::new(settings_path);
            let start_hidden =
                settings::should_start_hidden(settings_state.get().start_minimized, &args);
            app.manage(settings_state);

            if let Err(error) = tray::setup_tray(app.handle()) {
                eprintln!("Tray-Icon konnte nicht erstellt werden: {error}");
            }
            tray::setup_close_handler(app.handle());

            if let Some(url) = server_url_from_args(&args) {
                emit_server_url(app.handle(), &url);
            } else if !start_hidden || !tray::tray_available() {
                // Ohne Tray wäre ein versteckter Start unbedienbar.
                tray::show_main(app.handle());
            }

            // Laufzeit-Events (macOS/Linux sowie weitere Aufrufe).
            let handle = app.handle().clone();
            let _ = app.deep_link().on_open_url(move |event| {
                for raw in event.urls() {
                    if let Some(url) = server_url_from_deep_link(raw.as_str()) {
                        emit_server_url(&handle, &url);
                        break;
                    }
                }
            });

            // In Dev/portable muss das Scheme registriert werden; der
            // NSIS-Installer erledigt das für Release-Builds.
            #[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
            {
                let _ = app.deep_link().register_all();
            }

            #[cfg(debug_assertions)]
            {
                if let Some(window) = app.get_webview_window("main") {
                    window.open_devtools();
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Fehler beim Starten von Nexus Desktop");
}
