mod capture;
mod geometry;
mod overlay;
#[allow(dead_code)] // TODO(phase e): onboarding uses open_screen_capture_settings
mod permissions;
mod settings;
mod tray;

use tauri::{AppHandle, RunEvent};
use tauri_plugin_clipboard_manager::ClipboardExt;

use settings::{HotkeyAction, HotkeyMap, Settings};

/// Entry point for every capture trigger (hotkey or tray). Never blocks the
/// caller: capture work runs on a background thread.
pub(crate) fn dispatch(app: &AppHandle, action: HotkeyAction) {
    if !permissions::has_screen_capture_access() {
        // Never hand the user a black screenshot. Phase (e) replaces this with
        // the onboarding window.
        log::warn!("screen recording permission missing; requesting");
        permissions::request_screen_capture_access();
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let result = match action {
            HotkeyAction::CaptureRegion => overlay::start(&app),
            HotkeyAction::CaptureFullscreen => capture_fullscreen_to_clipboard(&app),
        };
        if let Err(e) = result {
            log::error!("capture failed: {e}");
        }
    });
}

fn capture_fullscreen_to_clipboard(app: &AppHandle) -> Result<(), String> {
    let shot = capture::capture_monitor_under_cursor(app)?;
    let (w, h) = shot.image.dimensions();
    let img = tauri::image::Image::new_owned(shot.image.into_raw(), w, h);
    app.clipboard()
        .write_image(&img)
        .map_err(|e| e.to_string())?;
    log::info!("copied {w}x{h} screenshot to clipboard");
    Ok(())
}

pub(crate) fn open_settings(_app: &AppHandle) {
    // TODO(phase e): settings window.
    log::info!("settings window not implemented yet");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or(
        if cfg!(debug_assertions) {
            "screenshotter_app_lib=debug"
        } else {
            "screenshotter_app_lib=info"
        },
    ))
    .init();

    let app = tauri::Builder::default()
        .plugin(settings::shortcut_plugin())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(HotkeyMap::default())
        .manage(overlay::Session::default())
        .register_asynchronous_uri_scheme_protocol("shot", |ctx, req, responder| {
            overlay::serve_frame(ctx.app_handle(), req, responder)
        })
        .invoke_handler(tauri::generate_handler![
            overlay::overlay_ready,
            overlay::overlay_commit,
            overlay::overlay_cancel,
        ])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            tray::create(app.handle())?;

            let s = Settings::default();
            if let Err(e) = settings::apply_hotkeys(app.handle(), &s) {
                log::error!("hotkey registration failed: {e}");
            }
            if !permissions::has_screen_capture_access() {
                log::warn!("screen recording permission not granted yet");
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_app, event| {
        // Tray app: closing the last window must not quit. `app.exit(0)` from
        // the tray menu passes an explicit code and still exits.
        if let RunEvent::ExitRequested { api, code, .. } = event
            && code.is_none()
        {
            api.prevent_exit();
        }
    });
}
