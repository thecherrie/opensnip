mod capture;
mod editor;
mod geometry;
mod ocr;
mod overlay;
#[allow(dead_code)] // TODO(phase e): onboarding uses open_screen_capture_settings
mod permissions;
mod settings;
mod tray;

use tauri::http::{Request, Response, StatusCode, header};
use tauri::{AppHandle, RunEvent, UriSchemeResponder};

use settings::{HotkeyAction, HotkeyMap};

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
            HotkeyAction::CaptureFullscreen => capture_fullscreen(&app),
        };
        if let Err(e) = result {
            log::error!("capture failed: {e}");
        }
    });
}

fn capture_fullscreen(app: &AppHandle) -> Result<(), String> {
    let shot = capture::capture_monitor_under_cursor(app)?;
    let scale = shot.pixels_per_point();
    editor::open(app, shot.image, shot.monitor.bounds, scale)
}

/// Serves captured frames as raw RGBA: `shot://localhost/<monitor id>` for
/// region overlays and `shot://localhost/editor-<n>` for editor windows.
fn serve_frame(app: &AppHandle, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let app = app.clone();
    std::thread::spawn(move || {
        let path = req.uri().path().trim_start_matches('/');
        let bytes = if editor::is_editor_path(path) {
            editor::frame_bytes(&app, path)
        } else {
            overlay::frame_bytes(&app, path)
        };
        let res = Response::builder()
            // Windows serves this from http://shot.localhost, a different
            // origin from the page.
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
        let res = match bytes {
            Some(b) => res
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(b),
            None => res.status(StatusCode::NOT_FOUND).body(Vec::new()),
        };
        responder.respond(res.unwrap());
    });
}

pub(crate) fn open_settings(app: &AppHandle) {
    // Built off the main thread: creating a window inside a menu event
    // handler can deadlock on Windows.
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = settings::open_window(&app) {
            log::error!("couldn't open settings: {e}");
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or(
        if cfg!(debug_assertions) {
            "opensnip_app_lib=debug"
        } else {
            "opensnip_app_lib=info"
        },
    ))
    .init();

    let app = tauri::Builder::default()
        .plugin(settings::shortcut_plugin())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .manage(HotkeyMap::default())
        .manage(overlay::Session::default())
        .manage(editor::Editors::default())
        .register_asynchronous_uri_scheme_protocol("shot", |ctx, req, responder| {
            serve_frame(ctx.app_handle(), req, responder)
        })
        .invoke_handler(tauri::generate_handler![
            overlay::overlay_ready,
            overlay::overlay_commit,
            overlay::overlay_cancel,
            editor::editor_ready,
            editor::editor_ocr,
            editor::editor_copy,
            editor::editor_save,
            editor::editor_new_capture,
            editor::editor_close,
            settings::settings_get,
            settings::settings_set,
            settings::settings_set_detection,
            settings::settings_recording,
        ])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            tray::create(app.handle())?;

            let s = settings::load(app.handle());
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

    app.run(|app, event| match event {
        // Tray app: closing the last window must not quit. `app.exit(0)` from
        // the tray menu passes an explicit code and still exits.
        RunEvent::ExitRequested { api, code, .. } if code.is_none() => api.prevent_exit(),
        // Dock icon clicked (it is only shown while an editor is open).
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => editor::focus_latest(app),
        _ => {}
    });
}
