//! Region capture: freeze every monitor, show one borderless overlay window
//! per monitor displaying its frozen frame, let the user drag a marquee, then
//! crop that frame and open it in the annotation editor.
//!
//! Flow:
//! 1. [`start`] captures all monitors and stores the frames in [`Session`].
//! 2. It opens a hidden overlay window per monitor (`?view=overlay`).
//! 3. Each overlay fetches its raw RGBA frame from the `shot://` protocol,
//!    paints it, and calls [`overlay_ready`], which shows the window.
//! 4. The user drags a selection; the overlay calls [`overlay_commit`] with
//!    the selection in CSS pixels, or [`overlay_cancel`] on Esc.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use image::RgbaImage;
use serde::Deserialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::capture::{self, MonitorShot};
use crate::geometry::{self, RectF, RectI};

const LABEL_PREFIX: &str = "overlay-";
/// If an overlay's frontend never reports ready (e.g. a JS error), show it
/// anyway after this long so the user can still press Esc.
const READY_FALLBACK: Duration = Duration::from_millis(1500);

struct Frame {
    image: RgbaImage,
    bounds: RectI,
    pixels_per_point: f64,
}

/// The in-progress region capture, if any. Frames are keyed by monitor id.
#[derive(Default)]
pub struct Session(Mutex<Option<HashMap<u32, Frame>>>);

fn label(monitor_id: u32) -> String {
    format!("{LABEL_PREFIX}{monitor_id}")
}

fn monitor_id_of(window: &WebviewWindow) -> Result<u32, String> {
    window
        .label()
        .strip_prefix(LABEL_PREFIX)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| format!("{} is not an overlay window", window.label()))
}

/// Begin a region capture. Must be called off the main thread.
pub fn start(app: &AppHandle) -> Result<(), String> {
    let session = app.state::<Session>();
    {
        let mut s = session.0.lock().unwrap();
        if s.is_some() {
            log::debug!("region capture already in progress");
            return Ok(());
        }
        // Claim the session before capturing so a second hotkey press is ignored.
        *s = Some(HashMap::new());
    }

    let shots = match capture::capture_all() {
        Ok(shots) if !shots.is_empty() => shots,
        Ok(_) => return fail(app, "no monitors found".into()),
        Err(e) => return fail(app, e),
    };
    let focus_id = cursor_monitor_id(app, &shots);

    let metas: Vec<(u32, RectI, u32, u32)> = shots
        .iter()
        .map(|s| {
            (
                s.monitor.id,
                s.monitor.bounds,
                s.image.width(),
                s.image.height(),
            )
        })
        .collect();
    *session.0.lock().unwrap() = Some(
        shots
            .into_iter()
            .map(|shot| {
                let pixels_per_point = shot.pixels_per_point();
                let MonitorShot { monitor, image } = shot;
                (
                    monitor.id,
                    Frame {
                        image,
                        bounds: monitor.bounds,
                        pixels_per_point,
                    },
                )
            })
            .collect(),
    );

    for (id, bounds, w, h) in metas {
        if let Err(e) = open_window(app, id, bounds, w, h, Some(id) == focus_id) {
            log::error!("overlay window for monitor {id} failed: {e}");
            close_all(app);
            return Err(e);
        }
    }

    let app2 = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(READY_FALLBACK);
        for (label, w) in app2.webview_windows() {
            if label.starts_with(LABEL_PREFIX) && !w.is_visible().unwrap_or(true) {
                log::warn!("{label} never reported ready; showing it anyway");
                let _ = w.show();
            }
        }
    });
    Ok(())
}

fn fail(app: &AppHandle, e: String) -> Result<(), String> {
    *app.state::<Session>().0.lock().unwrap() = None;
    crate::editor::restore_after_capture(app);
    Err(e)
}

fn cursor_monitor_id(app: &AppHandle, shots: &[MonitorShot]) -> Option<u32> {
    let (px, py) = capture::cursor_desktop_position(app).ok()?;
    let rects: Vec<RectI> = shots.iter().map(|s| s.monitor.bounds).collect();
    geometry::monitor_index_at(&rects, px, py).map(|i| shots[i].monitor.id)
}

fn open_window(
    app: &AppHandle,
    id: u32,
    b: RectI,
    img_w: u32,
    img_h: u32,
    focus: bool,
) -> Result<(), String> {
    let url = format!("index.html?view=overlay&monitor={id}&w={img_w}&h={img_h}&focus={focus}");
    let window = WebviewWindowBuilder::new(app, label(id), WebviewUrl::App(url.into()))
        .title("OpenSnip Overlay")
        .visible(false)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .focused(false)
        .visible_on_all_workspaces(true)
        .build()
        .map_err(|e| e.to_string())?;

    // Desktop space is points on macOS and physical pixels on Windows; see capture.rs.
    #[cfg(target_os = "macos")]
    {
        use tauri::{LogicalPosition, LogicalSize};
        // Size first: macOS places a window by its top-left using the window's
        // *current* height, so positioning before resizing leaves it offset.
        window
            .set_size(LogicalSize::new(b.width, b.height))
            .and_then(|_| window.set_position(LogicalPosition::new(b.x, b.y)))
            .map_err(|e| e.to_string())?;
        macos::raise_above_menu_bar(&window)?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        use tauri::{PhysicalPosition, PhysicalSize};
        // Position first so the window is on the target monitor (and picks up
        // its DPI) before we size it in that monitor's physical pixels.
        window
            .set_position(PhysicalPosition::new(b.x, b.y))
            .and_then(|_| window.set_size(PhysicalSize::new(b.width as u32, b.height as u32)))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Destroy every overlay window and drop the frozen frames.
fn close_all(app: &AppHandle) {
    for (label, w) in app.webview_windows() {
        if label.starts_with(LABEL_PREFIX) {
            let _ = w.destroy();
        }
    }
    *app.state::<Session>().0.lock().unwrap() = None;
    crate::editor::restore_after_capture(app);
}

/// Raw RGBA bytes of the frozen frame for `shot://localhost/<monitor id>`.
/// Raw pixels skip a PNG encode of a 5K frame.
pub fn frame_bytes(app: &AppHandle, path: &str) -> Option<Vec<u8>> {
    let id: u32 = path.parse().ok()?;
    let s = app.state::<Session>();
    let guard = s.0.lock().unwrap();
    guard
        .as_ref()
        .and_then(|m| m.get(&id))
        .map(|f| f.image.as_raw().clone())
}

/// Called by an overlay once its frame is painted.
#[tauri::command]
pub async fn overlay_ready(window: WebviewWindow, focus: bool) -> Result<(), String> {
    window.show().map_err(|e| e.to_string())?;
    if focus {
        #[cfg(target_os = "macos")]
        macos::activate_app(&window)?;
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    rect: RectF,
    css_width: f64,
    css_height: f64,
}

/// Crop the overlay's frame to the selection and open it in the editor.
#[tauri::command]
pub async fn overlay_commit(
    app: AppHandle,
    window: WebviewWindow,
    selection: Selection,
) -> Result<(), String> {
    let id = monitor_id_of(&window)?;
    let frame = app
        .state::<Session>()
        .0
        .lock()
        .unwrap()
        .as_mut()
        .and_then(|m| m.remove(&id));
    // Hide the overlays straight away; the crop and editor follow.
    close_all(&app);
    let frame = frame.ok_or("no frame for this overlay")?;

    let crop = geometry::css_selection_to_crop(
        selection.rect,
        selection.css_width,
        selection.css_height,
        frame.image.width(),
        frame.image.height(),
    )
    .ok_or("empty selection")?;
    let cropped =
        image::imageops::crop_imm(&frame.image, crop.x, crop.y, crop.width, crop.height).to_image();
    log::info!(
        "captured {}x{} region from monitor {id} at {:?}",
        crop.width,
        crop.height,
        frame.bounds
    );
    crate::editor::open(&app, cropped, frame.bounds, frame.pixels_per_point)
}

#[tauri::command]
pub async fn overlay_cancel(app: AppHandle) {
    close_all(&app);
}

#[cfg(target_os = "macos")]
pub(crate) mod macos {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSScreenSaverWindowLevel, NSWindow, NSWindowCollectionBehavior};
    use tauri::WebviewWindow;

    /// Put the overlay above the menu bar and Dock, and let it appear over
    /// full-screen apps. Tauri's always_on_top level sits below the menu bar.
    pub fn raise_above_menu_bar(window: &WebviewWindow) -> Result<(), String> {
        let ptr = window.ns_window().map_err(|e| e.to_string())? as usize;
        window
            .run_on_main_thread(move || {
                // SAFETY: ptr is the live NSWindow of this webview window, and we
                // are on the main thread as AppKit requires.
                let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
                ns.setLevel(NSScreenSaverWindowLevel);
                ns.setCollectionBehavior(
                    NSWindowCollectionBehavior::CanJoinAllSpaces
                        | NSWindowCollectionBehavior::FullScreenAuxiliary
                        | NSWindowCollectionBehavior::Stationary,
                );
            })
            .map_err(|e| e.to_string())
    }

    /// The app runs as an Accessory (no Dock icon), so it isn't active when a
    /// hotkey fires; activate it so the overlay receives key events (Esc).
    pub fn activate_app(window: &WebviewWindow) -> Result<(), String> {
        window
            .run_on_main_thread(|| {
                let mtm = MainThreadMarker::new().expect("on main thread");
                #[allow(deprecated)]
                NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
            })
            .map_err(|e| e.to_string())
    }
}
