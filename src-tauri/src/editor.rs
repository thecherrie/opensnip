//! Annotation editor: every capture opens in its own editor window, where the
//! user can draw arrows and shapes, then copy the result or save it as PNG.
//!
//! Flow:
//! 1. [`open`] stores the captured image under the new window's label and
//!    opens a hidden window (`?view=editor`).
//! 2. The editor fetches the raw RGBA frame from `shot://localhost/<label>`
//!    (see [`frame_bytes`]), paints it and calls [`editor_ready`].
//! 3. For the redact tool it calls [`editor_ocr`] to find the text in the frame.
//! 4. The frontend flattens image + annotations and sends the RGBA pixels as a
//!    raw IPC body to [`editor_copy`] or [`editor_save`].
//!
//! On macOS the app normally has no Dock icon. While any editor is open it
//! gets one (and a Cmd-Tab entry), so an editor the user clicked away from can
//! always be found again; see [`set_dock_icon`] and [`focus_latest`].

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use image::{ExtendedColorType, ImageFormat, RgbaImage};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;

use crate::geometry::{self, RectI};
use crate::ocr::{self, OcrLine};

const LABEL_PREFIX: &str = "editor-";
/// Show the window anyway if the frontend never reports ready.
const READY_FALLBACK: Duration = Duration::from_millis(1500);
/// Time for a hidden editor to leave the screen before it is captured.
const HIDE_DELAY: Duration = Duration::from_millis(250);

#[derive(Default)]
pub struct Editors {
    next_id: AtomicU32,
    /// Captured frames, keyed by editor window label, until the window closes.
    frames: Mutex<HashMap<String, RgbaImage>>,
    /// Editors hidden while the user takes a new capture from them.
    hidden_for_capture: Mutex<Vec<String>>,
    /// Folder of the last successful save, offered again next time.
    last_dir: Mutex<Option<PathBuf>>,
}

pub fn is_editor_path(path: &str) -> bool {
    path.starts_with(LABEL_PREFIX)
}

/// Raw RGBA bytes of an editor's frame, for the `shot://` protocol.
pub fn frame_bytes(app: &AppHandle, label: &str) -> Option<Vec<u8>> {
    let state = app.state::<Editors>();
    let frames = state.frames.lock().unwrap();
    frames.get(label).map(|img| img.as_raw().clone())
}

/// Open an editor for `image`, centred on the monitor it was captured from.
/// `monitor` is in desktop space (points on macOS, pixels on Windows) and
/// `scale` is the capture's pixels per point (see [`capture::pixels_per_point`]).
///
/// [`capture::pixels_per_point`]: crate::capture::pixels_per_point
pub fn open(app: &AppHandle, image: RgbaImage, monitor: RectI, scale: f64) -> Result<(), String> {
    let state = app.state::<Editors>();
    let label = format!(
        "{LABEL_PREFIX}{}",
        state.next_id.fetch_add(1, Ordering::Relaxed)
    );
    let (img_w, img_h) = image.dimensions();
    state.frames.lock().unwrap().insert(label.clone(), image);

    // The window is sized in points; monitor bounds are pixels off macOS.
    #[cfg(target_os = "macos")]
    let (mon_w, mon_h) = (monitor.width as f64, monitor.height as f64);
    #[cfg(not(target_os = "macos"))]
    let (mon_w, mon_h) = (monitor.width as f64 / scale, monitor.height as f64 / scale);
    let (win_w, win_h) = geometry::editor_window_size(img_w, img_h, scale, mon_w, mon_h);

    // Read once per editor: changing the setting applies to the next screenshot.
    let detect = u8::from(crate::settings::load(app).sensitive_detection);
    let url = format!(
        "index.html?view=editor&id={label}&w={img_w}&h={img_h}&scale={scale}&detect={detect}"
    );
    let result = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title(format!("Screenshot — {img_w} × {img_h}"))
        .visible(false)
        .resizable(true)
        .min_inner_size(geometry::EDITOR_MIN_W, geometry::EDITOR_MIN_H)
        .build()
        .map_err(|e| e.to_string())
        .and_then(|w| place(&w, monitor, scale, win_w, win_h).map(|_| w));
    let window = match result {
        Ok(w) => w,
        Err(e) => {
            let mut frames = state.frames.lock().unwrap();
            frames.remove(&label);
            if frames.is_empty() {
                set_dock_icon(app, false);
            }
            return Err(e);
        }
    };
    set_dock_icon(app, true);

    let app2 = app.clone();
    let label2 = label.clone();
    window.on_window_event(move |e| {
        if let WindowEvent::Destroyed = e {
            let state = app2.state::<Editors>();
            let mut frames = state.frames.lock().unwrap();
            frames.remove(&label2);
            if frames.is_empty() {
                set_dock_icon(&app2, false);
            }
        }
    });

    let w2 = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(READY_FALLBACK);
        if !w2.is_visible().unwrap_or(true) {
            log::warn!("{} never reported ready; showing it anyway", w2.label());
            let _ = show_and_focus(&w2);
        }
    });
    log::info!("opened {label} for a {img_w}x{img_h} capture");
    Ok(())
}

/// Size the window and centre it on `monitor`.
#[allow(unused_variables)] // `scale` is only needed off macOS
fn place(window: &WebviewWindow, monitor: RectI, scale: f64, w: f64, h: f64) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use tauri::{LogicalPosition, LogicalSize};
        let x = monitor.x as f64 + (monitor.width as f64 - w) / 2.0;
        let y = monitor.y as f64 + (monitor.height as f64 - h) / 2.0;
        // Size first; macOS positions by the current height (see overlay.rs).
        window
            .set_size(LogicalSize::new(w, h))
            .and_then(|_| window.set_position(LogicalPosition::new(x, y)))
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        use tauri::{PhysicalPosition, PhysicalSize};
        let (pw, ph) = ((w * scale).round(), (h * scale).round());
        let x = monitor.x as f64 + (monitor.width as f64 - pw) / 2.0;
        let y = monitor.y as f64 + (monitor.height as f64 - ph) / 2.0;
        // Position first so the window adopts the target monitor's DPI.
        window
            .set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32))
            .and_then(|_| window.set_size(PhysicalSize::new(pw as u32, ph as u32)))
            .map_err(|e| e.to_string())
    }
}

/// macOS: show the Dock icon (regular app) while editors are open, and go
/// back to a menu-bar-only accessory app when the last one closes.
#[allow(unused_variables)]
fn set_dock_icon(app: &AppHandle, visible: bool) {
    #[cfg(target_os = "macos")]
    {
        use tauri::ActivationPolicy;
        let policy = if visible {
            ActivationPolicy::Regular
        } else {
            ActivationPolicy::Accessory
        };
        if let Err(e) = app.set_activation_policy(policy) {
            log::warn!("couldn't change activation policy: {e}");
        }
    }
}

/// Bring the most recently opened editor to the front (Dock icon click).
pub fn focus_latest(app: &AppHandle) {
    let latest = app
        .webview_windows()
        .into_iter()
        .filter_map(|(label, w)| {
            let n: u32 = label.strip_prefix(LABEL_PREFIX)?.parse().ok()?;
            Some((n, w))
        })
        .max_by_key(|(n, _)| *n);
    if let Some((_, w)) = latest {
        if w.is_minimized().unwrap_or(false) {
            let _ = w.unminimize();
        }
        if let Err(e) = show_and_focus(&w) {
            log::warn!("couldn't focus {}: {e}", w.label());
        }
    }
}

fn show_and_focus(window: &WebviewWindow) -> Result<(), String> {
    window.show().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    crate::overlay::macos::activate_app(window)?;
    window.set_focus().map_err(|e| e.to_string())
}

fn ensure_editor(window: &WebviewWindow) -> Result<(), String> {
    if window.label().starts_with(LABEL_PREFIX) {
        Ok(())
    } else {
        Err(format!("{} is not an editor window", window.label()))
    }
}

/// Flattened RGBA pixels sent by the editor, with `x-width`/`x-height` headers.
struct Flattened {
    rgba: Vec<u8>,
    width: u32,
    height: u32,
}

fn flattened(request: &Request<'_>) -> Result<Flattened, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected a raw image body".into());
    };
    let header = |name: &str| -> Result<u32, String> {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| format!("missing or invalid {name} header"))
    };
    let (width, height) = (header("x-width")?, header("x-height")?);
    if width == 0 || height == 0 || bytes.len() as u64 != width as u64 * height as u64 * 4 {
        return Err(format!(
            "image body is {} bytes, expected {width}x{height} RGBA",
            bytes.len()
        ));
    }
    Ok(Flattened {
        rgba: bytes.clone(),
        width,
        height,
    })
}

fn default_file_name() -> String {
    chrono::Local::now()
        .format("Screenshot %Y-%m-%d at %H.%M.%S.png")
        .to_string()
}

#[tauri::command]
pub async fn editor_ready(window: WebviewWindow) -> Result<(), String> {
    ensure_editor(&window)?;
    show_and_focus(&window)
}

/// Recognise the text in this editor's original frame (not the annotated
/// one), for click-to-redact. Runs off the main thread.
#[tauri::command]
pub async fn editor_ocr(app: AppHandle, window: WebviewWindow) -> Result<Vec<OcrLine>, String> {
    ensure_editor(&window)?;
    let image = {
        let state = app.state::<Editors>();
        let frames = state.frames.lock().unwrap();
        frames.get(window.label()).cloned().ok_or("this editor's frame is gone")?
    };
    tauri::async_runtime::spawn_blocking(move || ocr::recognize(&image))
        .await
        .map_err(|e| e.to_string())?
}

/// Copy the flattened image to the clipboard. The editor stays open.
#[tauri::command]
pub async fn editor_copy(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<(), String> {
    ensure_editor(&window)?;
    let img = flattened(&request)?;
    let (w, h) = (img.width, img.height);
    app.clipboard()
        .write_image(&tauri::image::Image::new_owned(img.rgba, w, h))
        .map_err(|e| e.to_string())?;
    log::info!("copied {w}x{h} annotated screenshot to clipboard");
    Ok(())
}

/// Ask where to save, write a PNG there and close the editor. Returns `false`
/// if the user cancelled the dialog (the editor stays open).
#[tauri::command]
pub async fn editor_save(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<bool, String> {
    ensure_editor(&window)?;
    let img = flattened(&request)?;

    let dir = app
        .state::<Editors>()
        .last_dir
        .lock()
        .unwrap()
        .clone()
        .or_else(|| app.path().desktop_dir().ok());
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Save Screenshot")
        .set_file_name(default_file_name())
        .add_filter("PNG image", &["png"])
        .set_parent(&window);
    if let Some(dir) = dir {
        dialog = dialog.set_directory(dir);
    }

    let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_save_file())
        .await
        .map_err(|e| e.to_string())?;
    let Some(picked) = picked else {
        return Ok(false);
    };
    let mut path = picked.into_path().map_err(|e| e.to_string())?;
    if path.extension().is_none() {
        path.set_extension("png");
    }

    let (w, h) = (img.width, img.height);
    let target = path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        image::save_buffer_with_format(
            &target,
            &img.rgba,
            w,
            h,
            ExtendedColorType::Rgba8,
            ImageFormat::Png,
        )
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("couldn't save {}: {e}", path.display()))?;

    *app.state::<Editors>().last_dir.lock().unwrap() = path.parent().map(PathBuf::from);
    log::info!("saved {w}x{h} screenshot to {}", path.display());
    window.destroy().map_err(|e| e.to_string())?;
    Ok(true)
}

/// Start a new region capture from an editor. The editor hides so it stays out
/// of the shot, and comes back with its annotations when the capture ends.
#[tauri::command]
pub async fn editor_new_capture(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    ensure_editor(&window)?;
    if !crate::permissions::has_screen_capture_access() {
        crate::permissions::request_screen_capture_access();
        return Err("Screen recording permission is needed".into());
    }
    window.hide().map_err(|e| e.to_string())?;
    app.state::<Editors>()
        .hidden_for_capture
        .lock()
        .unwrap()
        .push(window.label().to_string());
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(HIDE_DELAY);
        // On failure, `start` ends the capture, which restores the editor.
        crate::overlay::start(&app)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Show the editors hidden by [`editor_new_capture`]. Called when a region
/// capture ends: committed, cancelled or failed.
pub fn restore_after_capture(app: &AppHandle) {
    let hidden = std::mem::take(&mut *app.state::<Editors>().hidden_for_capture.lock().unwrap());
    for label in hidden {
        if let Some(w) = app.get_webview_window(&label) {
            if let Err(e) = show_and_focus(&w) {
                log::warn!("couldn't restore {label}: {e}");
            }
        }
    }
}

/// Close the editor without keeping the capture.
#[tauri::command]
pub async fn editor_close(window: WebviewWindow) -> Result<(), String> {
    ensure_editor(&window)?;
    window.destroy().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_file_name_is_a_png_without_slashes() {
        let n = default_file_name();
        assert!(n.starts_with("Screenshot ") && n.ends_with(".png"));
        assert!(!n.contains('/') && !n.contains(':'));
    }

    #[test]
    fn editor_paths_are_recognised() {
        assert!(is_editor_path("editor-3"));
        assert!(!is_editor_path("12345"));
    }
}
