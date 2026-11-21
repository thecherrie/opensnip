//! User settings and global hotkey registration.

use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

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
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            // "CommandOrControl" = Cmd on macOS, Ctrl on Windows.
            // Deliberately avoids Cmd+Shift+3/4/5 and PrintScreen.
            hotkey_region: "CommandOrControl+Shift+2".into(),
            hotkey_fullscreen: "CommandOrControl+Shift+1".into(),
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
    fn rejects_garbage_shortcut() {
        assert!(parse_shortcut("Cmd+Banana+").is_err());
    }

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        let s: Settings = serde_json::from_str(r#"{"hotkeyRegion":"Alt+Shift+S"}"#).unwrap();
        assert_eq!(s.hotkey_region, "Alt+Shift+S");
        assert_eq!(s.hotkey_fullscreen, Settings::default().hotkey_fullscreen);
    }
}
