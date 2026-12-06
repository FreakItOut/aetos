//! Tray-Icon, Schließen-in-den-Tray und der einmalige Hintergrund-Hinweis.
//!
//! Verhalten:
//! - Linksklick auf das Tray-Icon: Fenster zeigen/fokussieren.
//! - Tray-Menü „Öffnen": dasselbe.
//! - Tray-Menü „Beenden": Prozess beenden (einziger regulärer Weg).
//! - X bzw. Alt+F4: je nach Einstellung in den Tray ausblenden. Beim ersten
//!   Mal erscheint kurz ein In-App-Hinweis, danach wird direkt ausgeblendet.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, CloseRequestApi, Manager, WindowEvent};

use crate::settings::SettingsState;

pub const TRAY_ID: &str = "main-tray";
pub const MENU_OPEN_ID: &str = "tray-open";
pub const MENU_QUIT_ID: &str = "tray-quit";
pub const MAIN_WINDOW_LABEL: &str = "main";

/// Tray-Menüaktion, getrennt von der Tauri-API für Unit-Tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayMenuAction {
    Open,
    Quit,
}

/// Menü-ID → Aktion (unbekannte IDs ignorieren).
pub fn tray_menu_action(id: &str) -> Option<TrayMenuAction> {
    match id {
        MENU_OPEN_ID => Some(TrayMenuAction::Open),
        MENU_QUIT_ID => Some(TrayMenuAction::Quit),
        _ => None,
    }
}

/// Läuft gerade ein bewusstes Beenden? Dann darf CloseRequested nicht blocken.
static QUITTING: AtomicBool = AtomicBool::new(false);
/// Tray-Icon erfolgreich erstellt? Ohne Tray darf das Fenster nie verschwinden,
/// sonst wäre die App unbedienbar (z. B. Linux ohne libayatana-appindicator).
static TRAY_AVAILABLE: AtomicBool = AtomicBool::new(false);
/// Entwertet einen noch laufenden „Hinweis anzeigen, dann ausblenden"-Timer,
/// wenn das Fenster zwischenzeitlich wieder geöffnet wurde.
static VISIBILITY_GENERATION: AtomicU64 = AtomicU64::new(0);

const HINT_VISIBLE_MS: u64 = 2600;

/// Statisches, in die bereits geladene WebView injiziertes Toast.
fn tray_hint_script() -> &'static str {
    r#"
(() => {
  const id = 'aetos-tray-hint';
  document.getElementById(id)?.remove();
  const el = document.createElement('div');
  el.id = id;
  el.setAttribute('role', 'status');
  el.textContent = 'Aetos läuft im Hintergrund – über das Tray-Symbol wieder öffnen.';
  Object.assign(el.style, {
    position: 'fixed',
    left: '50%',
    bottom: '28px',
    transform: 'translateX(-50%)',
    zIndex: '2147483647',
    maxWidth: 'min(92vw, 460px)',
    padding: '12px 18px',
    borderRadius: '12px',
    background: '#14161c',
    color: '#f5f6f8',
    border: '1px solid #2a2e38',
    boxShadow: '0 10px 30px rgba(0, 0, 0, .45)',
    font: '13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif',
    textAlign: 'center',
    pointerEvents: 'none'
  });
  document.body.appendChild(el);
})();
"#
}

fn remove_tray_hint_script() -> &'static str {
    r#"document.getElementById('aetos-tray-hint')?.remove();"#
}

/// Fenster aus dem Tray holen.
pub fn show_main(app: &AppHandle) {
    VISIBILITY_GENERATION.fetch_add(1, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.eval(remove_tray_hint_script());
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Beenden aus dem Tray-Menü (oder programmatisch).
pub fn quit(app: &AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// Angeklicktes Tray-Objekt → Aktion. Getrennt von Tauri, damit die
/// Entscheidung ohne laufende GUI testbar bleibt.
pub fn tray_event_action(event: &TrayIconEvent) -> Option<TrayMenuAction> {
    match event {
        TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        }
        | TrayIconEvent::DoubleClick {
            button: MouseButton::Left,
            ..
        } => Some(TrayMenuAction::Open),
        _ => None,
    }
}

/// Tray-Icon inklusive Menü erzeugen. Icon = eingebettetes App-Icon.
pub fn setup_tray(app: &AppHandle) -> Result<(), String> {
    let open = MenuItem::with_id(app, MENU_OPEN_ID, "Öffnen", true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT_ID, "Beenden", true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let menu = Menu::with_items(app, &[&open, &quit_item]).map_err(|error| error.to_string())?;

    // Ohne Icon wäre das Tray-Symbol unsichtbar und damit unerreichbar.
    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| "Kein App-Icon eingebettet (icons/icon.ico|png prüfen)".to_string())?;

    let handle = app.clone();
    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .icon(icon)
        .tooltip("Aetos")
        .show_menu_on_left_click(false)
        .on_menu_event(
            move |app, event| match tray_menu_action(event.id().as_ref()) {
                Some(TrayMenuAction::Open) => show_main(app),
                Some(TrayMenuAction::Quit) => quit(app),
                None => {}
            },
        )
        .on_tray_icon_event(move |_tray, event| {
            if tray_event_action(&event) == Some(TrayMenuAction::Open) {
                show_main(&handle);
            }
        });

    builder.build(app).map_err(|error| error.to_string())?;
    TRAY_AVAILABLE.store(true, Ordering::SeqCst);
    Ok(())
}

/// Ist ein Tray-Icon vorhanden? Nur dann darf Schließen ausblenden.
pub fn tray_available() -> bool {
    TRAY_AVAILABLE.load(Ordering::SeqCst)
}

/// CloseRequested des Hauptfensters an die Tray-Logik hängen.
pub fn setup_close_handler(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };
    let handle = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            handle_close_request(&handle, api);
        }
    });
}

fn handle_close_request(app: &AppHandle, api: &CloseRequestApi) {
    if QUITTING.load(Ordering::SeqCst) {
        return;
    }

    let Some(state) = app.try_state::<SettingsState>() else {
        return;
    };
    let stored = state.get();
    if !stored.close_to_tray {
        // Normales Schließen: letztes Fenster zu ⇒ Tauri beendet den Prozess.
        return;
    }

    if !tray_available() {
        // Kein Tray (z. B. Linux ohne AppIndicator): Schließen würde das
        // Fenster unerreichbar machen. Dann normal beenden.
        return;
    }

    api.prevent_close();

    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };

    if !stored.tray_hint_shown {
        state.mark_tray_hint_shown();
        let _ = window.eval(tray_hint_script());
        schedule_hide_after_hint(app.clone());
        return;
    }

    let _ = window.hide();
}

/// Erster Schließen-Vorgang: Hinweis kurz sichtbar lassen, dann ausblenden.
fn schedule_hide_after_hint(app: AppHandle) {
    let generation = VISIBILITY_GENERATION.load(Ordering::SeqCst);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(HINT_VISIBLE_MS));
        if VISIBILITY_GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
            let _ = window.eval(remove_tray_hint_script());
            let _ = window.hide();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_ids_map_to_actions() {
        assert_eq!(tray_menu_action(MENU_OPEN_ID), Some(TrayMenuAction::Open));
        assert_eq!(tray_menu_action(MENU_QUIT_ID), Some(TrayMenuAction::Quit));
        assert_eq!(tray_menu_action("unbekannt"), None);
    }

    #[test]
    fn hint_script_contains_expected_message() {
        let script = tray_hint_script();
        assert!(script.contains("Aetos läuft im Hintergrund"));
        assert!(script.contains("aetos-tray-hint"));
    }

    #[test]
    fn remove_script_targets_hint_only() {
        let script = remove_tray_hint_script();
        assert!(script.contains("aetos-tray-hint"));
        assert!(script.contains("remove"));
    }

    fn click(button: MouseButton, button_state: MouseButtonState) -> TrayIconEvent {
        use tauri::tray::TrayIconId;
        use tauri::{PhysicalPosition, Rect};

        TrayIconEvent::Click {
            id: TrayIconId::new(TRAY_ID),
            position: PhysicalPosition::new(0.0, 0.0),
            rect: Rect {
                position: PhysicalPosition::new(0, 0).into(),
                size: tauri::PhysicalSize::new(1, 1).into(),
            },
            button,
            button_state,
        }
    }

    #[test]
    fn left_click_opens_and_other_buttons_do_not() {
        assert_eq!(
            tray_event_action(&click(MouseButton::Left, MouseButtonState::Up)),
            Some(TrayMenuAction::Open)
        );
        assert_eq!(
            tray_event_action(&click(MouseButton::Right, MouseButtonState::Up)),
            None
        );
        assert_eq!(
            tray_event_action(&click(MouseButton::Left, MouseButtonState::Down)),
            None
        );
    }
}
