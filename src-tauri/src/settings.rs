//! User settings: persistence, global hotkey registration and the Settings
//! window (`?view=settings`).

use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_store::StoreExt;

const WINDOW_LABEL: &str = "settings";
const STORE_FILE: &str = "settings.json";
const STORE_KEY: &str = "settings";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HotkeyAction {
    CaptureRegion,
    CaptureFullscreen,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub hotkey_region: String,
    pub hotkey_fullscreen: String,
    /// Look for sensitive info in new screenshots and offer to redact it.
    pub sensitive_detection: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            // "CommandOrControl" = Cmd on macOS, Ctrl on Windows.
            // Deliberately avoids Cmd+Shift+3/4/5 and PrintScreen.
            hotkey_region: "CommandOrControl+Shift+2".into(),
            hotkey_fullscreen: "CommandOrControl+Shift+1".into(),
            sensitive_detection: true,
        }
    }
}

/// Currently registered shortcuts, keyed by shortcut id, so the global handler
/// can dispatch and a failed re-registration can roll back.
#[derive(Default)]
pub struct HotkeyMap(pub Mutex<HashMap<u32, (Shortcut, HotkeyAction)>>);

pub fn parse_shortcut(s: &str) -> Result<Shortcut, String> {
    Shortcut::from_str(s).map_err(|e| format!("invalid shortcut \"{s}\": {e}"))
}

/// (Re)register both hotkeys. On failure nothing stays half-registered: the
/// previous registrations are restored and the error is returned.
pub fn apply_hotkeys(app: &AppHandle, s: &Settings) -> Result<(), String> {
    let wanted = [
        (
            parse_shortcut(&s.hotkey_region)?,
            HotkeyAction::CaptureRegion,
        ),
        (
            parse_shortcut(&s.hotkey_fullscreen)?,
            HotkeyAction::CaptureFullscreen,
        ),
    ];
    if wanted[0].0.id() == wanted[1].0.id() {
        return Err("region and fullscreen hotkeys must differ".into());
    }

    let gs = app.global_shortcut();
    let state = app.state::<HotkeyMap>();
    let mut map = state.0.lock().unwrap();
    let previous: Vec<Shortcut> = map.values().map(|(sc, _)| *sc).collect();
    let _ = gs.unregister_all();

    for (sc, _) in &wanted {
        if let Err(e) = gs.register(*sc) {
            let _ = gs.unregister_all();
            for p in &previous {
                let _ = gs.register(*p);
            }
            return Err(format!(
                "couldn't register {sc}: {e}. It may be in use by another app."
            ));
        }
    }
    *map = wanted.iter().map(|(sc, a)| (sc.id(), (*sc, *a))).collect();
    Ok(())
}

/// The saved settings, or the defaults if nothing usable has been saved.
pub fn load(app: &AppHandle) -> Settings {
    let saved = match app.store(STORE_FILE) {
        Ok(store) => store.get(STORE_KEY),
        Err(e) => {
            log::error!("couldn't open {STORE_FILE}: {e}");
            None
        }
    };
    match saved.map(serde_json::from_value::<Settings>) {
        Some(Ok(s)) => s,
        Some(Err(e)) => {
            log::error!("ignoring unreadable saved settings: {e}");
            Settings::default()
        }
        None => Settings::default(),
    }
}

fn persist(app: &AppHandle, s: &Settings) -> Result<(), String> {
    let store = app.store(STORE_FILE).map_err(|e| e.to_string())?;
    let value = serde_json::to_value(s).map_err(|e| e.to_string())?;
    store.set(STORE_KEY, value);
    store.save().map_err(|e| e.to_string())
}

/// A hotkey the user picks must not swallow ordinary typing, so it needs
/// Cmd, Ctrl or Alt (Shift alone isn't enough) unless it is a function key.
fn check_user_shortcut(s: &str) -> Result<(), String> {
    let shortcut = parse_shortcut(s)?;
    let has_modifier = shortcut
        .mods
        .intersects(Modifiers::SUPER | Modifiers::CONTROL | Modifiers::ALT);
    let key = shortcut.key.to_string();
    let is_function_key = key
        .strip_prefix('F')
        .is_some_and(|n| n.parse::<u8>().is_ok());
    if has_modifier || is_function_key {
        Ok(())
    } else {
        Err(format!("\"{s}\" needs Cmd, Ctrl or Alt"))
    }
}

/// Unregister every hotkey without forgetting them (see [`resume_hotkeys`]),
/// so the Settings window can receive the key presses it is recording.
fn suspend_hotkeys(app: &AppHandle) -> Result<(), String> {
    app.global_shortcut()
        .unregister_all()
        .map_err(|e| e.to_string())
}

/// Register the remembered hotkeys again. Safe to call when not suspended.
fn resume_hotkeys(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<HotkeyMap>();
    let map = state.0.lock().unwrap();
    let gs = app.global_shortcut();
    gs.unregister_all().map_err(|e| e.to_string())?;
    for (shortcut, _) in map.values() {
        gs.register(*shortcut)
            .map_err(|e| format!("couldn't register {shortcut}: {e}"))?;
    }
    Ok(())
}

/// Open the Settings window, or focus it if it is already open.
pub fn open_window(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        return focus(&window);
    }
    let url = WebviewUrl::App("index.html?view=settings".into());
    let window = WebviewWindowBuilder::new(app, WINDOW_LABEL, url)
        .title("OpenSnip Settings")
        .inner_size(440.0, 340.0)
        .resizable(false)
        .maximizable(false)
        .center()
        .build()
        .map_err(|e| e.to_string())?;

    // Closing the window mid-recording must not leave the hotkeys off.
    let app2 = app.clone();
    window.on_window_event(move |e| {
        if let WindowEvent::Destroyed = e
            && let Err(e) = resume_hotkeys(&app2)
        {
            log::error!("hotkey registration failed: {e}");
        }
    });
    focus(&window)
}

fn focus(window: &WebviewWindow) -> Result<(), String> {
    window.unminimize().map_err(|e| e.to_string())?;
    window.show().map_err(|e| e.to_string())?;
    // A menu-bar app has to activate itself to come to the front.
    #[cfg(target_os = "macos")]
    crate::overlay::macos::activate_app(window)?;
    window.set_focus().map_err(|e| e.to_string())
}

fn ensure_settings(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == WINDOW_LABEL {
        Ok(())
    } else {
        Err(format!("{} is not the settings window", window.label()))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    settings: Settings,
    defaults: Settings,
    /// False if the hotkeys couldn't be registered (e.g. at startup).
    hotkeys_active: bool,
}

// The commands below are deliberately not `async`: they run on the main
// thread, where hotkey registration can't deadlock against the key handler.

#[tauri::command]
pub fn settings_get(app: AppHandle, window: WebviewWindow) -> Result<SettingsView, String> {
    ensure_settings(&window)?;
    let hotkeys_active = !app.state::<HotkeyMap>().0.lock().unwrap().is_empty();
    Ok(SettingsView {
        settings: load(&app),
        defaults: Settings::default(),
        hotkeys_active,
    })
}

/// Apply and save new settings. On failure the previous ones stay in effect.
#[tauri::command]
pub fn settings_set(
    app: AppHandle,
    window: WebviewWindow,
    settings: Settings,
) -> Result<(), String> {
    ensure_settings(&window)?;
    check_user_shortcut(&settings.hotkey_region)?;
    check_user_shortcut(&settings.hotkey_fullscreen)?;
    let previous = load(&app);
    apply_hotkeys(&app, &settings)?;
    if let Err(e) = persist(&app, &settings) {
        if let Err(restore) = apply_hotkeys(&app, &previous) {
            log::error!("couldn't restore hotkeys: {restore}");
        }
        return Err(format!("couldn't save settings: {e}"));
    }
    Ok(())
}

/// Saved on its own, so a hotkey that can't be registered doesn't block it.
#[tauri::command]
pub fn settings_set_detection(
    app: AppHandle,
    window: WebviewWindow,
    enabled: bool,
) -> Result<(), String> {
    ensure_settings(&window)?;
    let settings = Settings {
        sensitive_detection: enabled,
        ..load(&app)
    };
    persist(&app, &settings).map_err(|e| format!("couldn't save settings: {e}"))
}

/// Turn hotkeys off while the user is recording a new one, then back on.
#[tauri::command]
pub fn settings_recording(
    app: AppHandle,
    window: WebviewWindow,
    recording: bool,
) -> Result<(), String> {
    ensure_settings(&window)?;
    if recording {
        suspend_hotkeys(&app)
    } else {
        resume_hotkeys(&app)
    }
}

pub fn shortcut_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            let action = app
                .state::<HotkeyMap>()
                .0
                .lock()
                .unwrap()
                .get(&shortcut.id())
                .map(|(_, a)| *a);
            if let Some(action) = action {
                crate::dispatch(app, action);
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_hotkeys_parse_and_differ() {
        let s = Settings::default();
        let a = parse_shortcut(&s.hotkey_region).unwrap();
        let b = parse_shortcut(&s.hotkey_fullscreen).unwrap();
        assert_ne!(a.id(), b.id());
    }

    #[test]
    fn user_shortcuts_need_a_real_modifier_or_a_function_key() {
        for ok in [
            "CommandOrControl+Shift+KeyS",
            "Alt+Digit4",
            "F6",
            "Shift+F13",
        ] {
            assert!(check_user_shortcut(ok).is_ok(), "{ok}");
        }
        for bad in ["KeyS", "Shift+KeyS", "Space", "Shift+Digit2"] {
            assert!(check_user_shortcut(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn rejects_garbage_shortcut() {
        assert!(parse_shortcut("Cmd+Banana+").is_err());
    }

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        let s: Settings = serde_json::from_str(r#"{"hotkeyRegion":"Alt+Shift+S"}"#).unwrap();
        assert_eq!(s.hotkey_region, "Alt+Shift+S");
        assert_eq!(s.hotkey_fullscreen, Settings::default().hotkey_fullscreen);
        // Settings saved before the switch existed keep detection on.
        assert!(s.sensitive_detection);
    }
}
