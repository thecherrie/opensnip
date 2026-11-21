//! Screen capture via `xcap`.
//!
//! `xcap` reports monitor bounds in the OS desktop space: points on macOS,
//! physical pixels on Windows. Captured frames are always physical pixels.

use std::time::Instant;

use image::RgbaImage;
use serde::Serialize;
use xcap::Monitor;

use crate::geometry::{self, RectI};

/// Desktop-space description of a monitor, plus its id.
#[derive(Debug, Clone, Serialize)]
pub struct MonitorInfo {
    pub id: u32,
    pub bounds: RectI,
    pub scale_factor: f32,
}

pub struct MonitorShot {
    pub monitor: MonitorInfo,
    pub image: RgbaImage,
}

impl MonitorShot {
    pub fn pixels_per_point(&self) -> f64 {
        pixels_per_point(self.image.width(), &self.monitor)
    }
}

/// Captured pixels per point (logical pixel) for a full frame of `monitor`.
///
/// On macOS xcap's bounds are points, so the ratio of frame width to bounds
/// width is exact for any display scaling; elsewhere bounds are already
/// pixels, so use the OS scale factor.
pub fn pixels_per_point(frame_width: u32, monitor: &MonitorInfo) -> f64 {
    let s = if cfg!(target_os = "macos") && monitor.bounds.width > 0 {
        frame_width as f64 / monitor.bounds.width as f64
    } else {
        monitor.scale_factor as f64
    };
    if s.is_finite() && s > 0.0 { s } else { 1.0 }
}

fn info(m: &Monitor) -> Result<MonitorInfo, String> {
    let e = |e: xcap::XCapError| e.to_string();
    Ok(MonitorInfo {
        id: m.id().map_err(e)?,
        bounds: RectI {
            x: m.x().map_err(e)?,
            y: m.y().map_err(e)?,
            width: m.width().map_err(e)? as i32,
            height: m.height().map_err(e)? as i32,
        },
        scale_factor: m.scale_factor().map_err(e)?,
    })
}

pub fn list_monitors() -> Result<Vec<MonitorInfo>, String> {
    Monitor::all()
        .map_err(|e| e.to_string())?
        .iter()
        .map(info)
        .collect()
}

/// Capture a single monitor, by id.
fn capture_by_id(id: u32) -> Result<MonitorShot, String> {
    let monitors = Monitor::all().map_err(|e| e.to_string())?;
    let m = monitors
        .iter()
        .find(|m| m.id().ok() == Some(id))
        .ok_or_else(|| format!("monitor {id} disappeared"))?;
    let monitor = info(m)?;
    let image = m.capture_image().map_err(|e| e.to_string())?;
    Ok(MonitorShot { monitor, image })
}

/// Capture every monitor in parallel (one thread each).
///
/// `xcap::Monitor` handles aren't `Send` on every platform, so each thread
/// looks its monitor up again by id; that lookup is cheap next to the capture.
pub fn capture_all() -> Result<Vec<MonitorShot>, String> {
    let t0 = Instant::now();
    let ids: Vec<u32> = list_monitors()?.into_iter().map(|m| m.id).collect();
    let results: Vec<Result<MonitorShot, String>> = std::thread::scope(|s| {
        let handles: Vec<_> = ids
            .iter()
            .map(|&id| s.spawn(move || capture_by_id(id)))
            .collect();
        handles
            .into_iter()
            .map(|h| {
                h.join()
                    .unwrap_or_else(|_| Err("capture thread panicked".into()))
            })
            .collect()
    });
    log::debug!(
        "capture_all: {} monitor(s) in {:?}",
        ids.len(),
        t0.elapsed()
    );
    results.into_iter().collect()
}

/// Capture the monitor under the mouse cursor.
pub fn capture_monitor_under_cursor(app: &tauri::AppHandle) -> Result<MonitorShot, String> {
    let t0 = Instant::now();
    let monitors = list_monitors()?;
    let (px, py) = cursor_desktop_position(app)?;
    let rects: Vec<RectI> = monitors.iter().map(|m| m.bounds).collect();
    let idx = geometry::monitor_index_at(&rects, px, py).ok_or("no monitors found")?;
    let shot = capture_by_id(monitors[idx].id)?;
    log::debug!(
        "capture_monitor_under_cursor: {}x{} in {:?}",
        shot.image.width(),
        shot.image.height(),
        t0.elapsed()
    );
    Ok(shot)
}

/// Cursor position in the same desktop space `xcap` uses.
#[cfg(target_os = "macos")]
pub fn cursor_desktop_position(_app: &tauri::AppHandle) -> Result<(f64, f64), String> {
    // CGEventGetLocation returns global display coordinates in points with a
    // top-left origin on the primary display — exactly CGDisplayBounds' space,
    // which is what xcap reports on macOS. Tauri's cursor_position() returns
    // "physical" values scaled by a single factor, which is wrong with mixed DPI.
    #[repr(C)]
    struct CGPoint {
        x: f64,
        y: f64,
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventCreate(source: *const std::ffi::c_void) -> *mut std::ffi::c_void;
        fn CGEventGetLocation(event: *mut std::ffi::c_void) -> CGPoint;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(cf: *const std::ffi::c_void);
    }
    // SAFETY: CGEventCreate(NULL) returns a new owned event (or NULL), which we
    // release after reading its location.
    unsafe {
        let ev = CGEventCreate(std::ptr::null());
        if ev.is_null() {
            return Err("CGEventCreate failed".into());
        }
        let p = CGEventGetLocation(ev);
        CFRelease(ev);
        Ok((p.x, p.y))
    }
}

/// Cursor position in the same desktop space `xcap` uses.
#[cfg(not(target_os = "macos"))]
pub fn cursor_desktop_position(app: &tauri::AppHandle) -> Result<(f64, f64), String> {
    // On Windows Tauri is per-monitor-DPI aware, so this is physical virtual-screen
    // coordinates, matching xcap's DEVMODE-based monitor bounds.
    let p = app.cursor_position().map_err(|e| e.to_string())?;
    Ok((p.x, p.y))
}
