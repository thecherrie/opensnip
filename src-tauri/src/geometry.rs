//! Pure geometry helpers: no OS calls, fully unit tested.
//!
//! Coordinate spaces used in this app:
//! - **Desktop space**: what the OS uses to place monitors. On macOS this is
//!   points (logical) with the origin at the top-left of the primary display;
//!   on Windows it is physical pixels of the virtual screen.
//! - **Image space**: physical pixels of one monitor's captured frame, origin
//!   at that frame's top-left.
//! - **CSS space**: CSS pixels inside an overlay window that covers exactly one
//!   monitor.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rect<T> {
    pub x: T,
    pub y: T,
    pub width: T,
    pub height: T,
}

pub type RectI = Rect<i32>;
pub type RectF = Rect<f64>;

/// Pixel-exact crop rectangle inside a captured frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CropRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl RectI {
    pub fn contains(&self, px: f64, py: f64) -> bool {
        px >= self.x as f64
            && py >= self.y as f64
            && px < (self.x + self.width) as f64
            && py < (self.y + self.height) as f64
    }

    /// Squared distance from a point to the rectangle (0 when inside).
    fn dist2(&self, px: f64, py: f64) -> f64 {
        let cx = px.clamp(self.x as f64, (self.x + self.width) as f64);
        let cy = py.clamp(self.y as f64, (self.y + self.height) as f64);
        (px - cx).powi(2) + (py - cy).powi(2)
    }
}

/// Index of the monitor containing `point`, or the nearest monitor when the
/// point lies in a gap between monitors (possible with mismatched sizes).
pub fn monitor_index_at(monitors: &[RectI], px: f64, py: f64) -> Option<usize> {
    if let Some(i) = monitors.iter().position(|m| m.contains(px, py)) {
        return Some(i);
    }
    monitors
        .iter()
        .enumerate()
        .min_by(|a, b| a.1.dist2(px, py).total_cmp(&b.1.dist2(px, py)))
        .map(|(i, _)| i)
}

/// Convert a selection made in CSS pixels of an overlay window into a
/// pixel-exact crop of that monitor's frame.
///
/// The scale is derived from the actual frame size divided by the window's CSS
/// size, not from the OS-reported scale factor, so it stays correct with
/// fractional scaling (125%/150%) and mixed-DPI setups. The selection is
/// rounded *outward* so nothing the user saw inside the marquee is lost, then
/// clamped to the frame. Returns `None` for an empty selection.
pub fn css_selection_to_crop(
    sel: RectF,
    css_width: f64,
    css_height: f64,
    image_width: u32,
    image_height: u32,
) -> Option<CropRect> {
    if css_width <= 0.0 || css_height <= 0.0 || image_width == 0 || image_height == 0 {
        return None;
    }
    // Normalise negative width/height (drag up/left).
    let (x0, x1) = order(sel.x, sel.x + sel.width);
    let (y0, y1) = order(sel.y, sel.y + sel.height);

    let sx = image_width as f64 / css_width;
    let sy = image_height as f64 / css_height;

    // Small epsilon so float noise like 99.999999 doesn't round outward a whole pixel.
    const EPS: f64 = 1e-6;
    let px0 = ((x0 * sx) + EPS).floor().clamp(0.0, image_width as f64);
    let py0 = ((y0 * sy) + EPS).floor().clamp(0.0, image_height as f64);
    let px1 = ((x1 * sx) - EPS).ceil().clamp(0.0, image_width as f64);
    let py1 = ((y1 * sy) - EPS).ceil().clamp(0.0, image_height as f64);

    let w = px1 - px0;
    let h = py1 - py0;
    if w < 1.0 || h < 1.0 {
        return None;
    }
    Some(CropRect {
        x: px0 as u32,
        y: py0 as u32,
        width: w as u32,
        height: h as u32,
    })
}

/// Clamp an arbitrary crop request to the frame bounds.
#[allow(dead_code)] // kept for the editor (later phase)
pub fn clamp_crop(c: CropRect, image_width: u32, image_height: u32) -> Option<CropRect> {
    let x = c.x.min(image_width);
    let y = c.y.min(image_height);
    let width = c.width.min(image_width - x);
    let height = c.height.min(image_height - y);
    (width > 0 && height > 0).then_some(CropRect {
        x,
        y,
        width,
        height,
    })
}

/// Space the editor window needs around the image: toolbar plus padding.
pub const EDITOR_CHROME_W: f64 = 48.0;
pub const EDITOR_CHROME_H: f64 = 52.0 + 48.0;
/// Wide enough for the whole editor toolbar (about 1040 CSS px) with some slack.
pub const EDITOR_MIN_W: f64 = 1060.0;
pub const EDITOR_MIN_H: f64 = 360.0;
/// The editor never covers more than this fraction of its monitor.
const EDITOR_MAX_FRACTION: f64 = 0.85;

/// Logical (point) size for the editor window: big enough to show the image
/// at 1:1 when it fits, capped to most of the monitor, and never smaller than
/// what the toolbar needs. `scale` is the image's pixels per point.
pub fn editor_window_size(
    image_width: u32,
    image_height: u32,
    scale: f64,
    monitor_width: f64,
    monitor_height: f64,
) -> (f64, f64) {
    let scale = if scale > 0.0 { scale } else { 1.0 };
    let want_w = image_width as f64 / scale + EDITOR_CHROME_W;
    let want_h = image_height as f64 / scale + EDITOR_CHROME_H;
    let max_w = (monitor_width * EDITOR_MAX_FRACTION).max(EDITOR_MIN_W);
    let max_h = (monitor_height * EDITOR_MAX_FRACTION).max(EDITOR_MIN_H);
    (
        want_w.clamp(EDITOR_MIN_W, max_w).round(),
        want_h.clamp(EDITOR_MIN_H, max_h).round(),
    )
}

fn order(a: f64, b: f64) -> (f64, f64) {
    if a <= b { (a, b) } else { (b, a) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(x: i32, y: i32, w: i32, h: i32) -> RectI {
        Rect {
            x,
            y,
            width: w,
            height: h,
        }
    }
    fn rf(x: f64, y: f64, w: f64, h: f64) -> RectF {
        Rect {
            x,
            y,
            width: w,
            height: h,
        }
    }

    #[test]
    fn finds_monitor_containing_point() {
        // macOS-style points: 1512x982 laptop, 1920x1080 external to the right, raised.
        let mons = [r(0, 0, 1512, 982), r(1512, -200, 1920, 1080)];
        assert_eq!(monitor_index_at(&mons, 10.0, 10.0), Some(0));
        assert_eq!(monitor_index_at(&mons, 1600.0, -100.0), Some(1));
        // right edge is exclusive
        assert_eq!(monitor_index_at(&mons, 1512.0, 10.0), Some(1));
    }

    #[test]
    fn falls_back_to_nearest_monitor_in_gap() {
        let mons = [r(0, 0, 1512, 982), r(1512, -200, 1920, 1080)];
        // below the laptop's bottom edge but left of the external screen
        assert_eq!(monitor_index_at(&mons, 100.0, 1000.0), Some(0));
        assert_eq!(monitor_index_at(&[], 0.0, 0.0), None);
    }

    #[test]
    fn retina_2x_selection_maps_to_double_pixels() {
        let c = css_selection_to_crop(rf(10.0, 20.0, 100.0, 50.0), 1512.0, 982.0, 3024, 1964);
        assert_eq!(
            c,
            Some(CropRect {
                x: 20,
                y: 40,
                width: 200,
                height: 100
            })
        );
    }

    #[test]
    fn one_x_selection_is_identity() {
        let c = css_selection_to_crop(rf(10.0, 20.0, 100.0, 50.0), 1920.0, 1080.0, 1920, 1080);
        assert_eq!(
            c,
            Some(CropRect {
                x: 10,
                y: 20,
                width: 100,
                height: 50
            })
        );
    }

    #[test]
    fn fractional_125_percent_rounds_outward() {
        // Windows 125%: 2560x1440 physical, 2048x1152 CSS
        let c = css_selection_to_crop(rf(1.0, 1.0, 3.0, 3.0), 2048.0, 1152.0, 2560, 1440).unwrap();
        // 1.25 -> floor 1, 5.0 -> ceil 5
        assert_eq!((c.x, c.y, c.width, c.height), (1, 1, 4, 4));
    }

    #[test]
    fn float_noise_does_not_grow_crop() {
        let c = css_selection_to_crop(
            rf(10.000000001, 10.0, 99.99999999, 10.0),
            1000.0,
            1000.0,
            2000,
            2000,
        )
        .unwrap();
        assert_eq!((c.x, c.width), (20, 200));
    }

    #[test]
    fn negative_drag_is_normalised_and_clamped() {
        let c =
            css_selection_to_crop(rf(50.0, 50.0, -80.0, -80.0), 100.0, 100.0, 200, 200).unwrap();
        assert_eq!((c.x, c.y, c.width, c.height), (0, 0, 100, 100));
        let c = css_selection_to_crop(rf(90.0, 90.0, 50.0, 50.0), 100.0, 100.0, 200, 200).unwrap();
        assert_eq!((c.x, c.y, c.width, c.height), (180, 180, 20, 20));
    }

    #[test]
    fn empty_selection_is_none() {
        assert_eq!(
            css_selection_to_crop(rf(5.0, 5.0, 0.0, 10.0), 100.0, 100.0, 100, 100),
            None
        );
        assert_eq!(
            css_selection_to_crop(rf(5.0, 5.0, 1.0, 1.0), 0.0, 100.0, 100, 100),
            None
        );
    }

    #[test]
    fn editor_fits_small_image_at_one_to_one() {
        // 400x300 points of a 2x capture: shown 1:1, toolbar too narrow -> min width.
        let (w, h) = editor_window_size(800, 600, 2.0, 1512.0, 982.0);
        assert_eq!((w, h), (EDITOR_MIN_W.max(400.0 + EDITOR_CHROME_W), 300.0 + EDITOR_CHROME_H));
    }

    #[test]
    fn editor_caps_fullscreen_capture_to_monitor() {
        let (w, h) = editor_window_size(3024, 1964, 2.0, 1512.0, 982.0);
        assert_eq!((w, h), ((1512.0f64 * 0.85).round(), (982.0f64 * 0.85).round()));
    }

    #[test]
    fn editor_tolerates_zero_scale() {
        let (w, _) = editor_window_size(1200, 10, 0.0, 1920.0, 1080.0);
        assert_eq!(w, 1200.0 + EDITOR_CHROME_W);
    }

    #[test]
    fn clamp_crop_limits_to_frame() {
        let c = CropRect {
            x: 90,
            y: 0,
            width: 50,
            height: 500,
        };
        assert_eq!(
            clamp_crop(c, 100, 100),
            Some(CropRect {
                x: 90,
                y: 0,
                width: 10,
                height: 100
            })
        );
        assert_eq!(
            clamp_crop(
                CropRect {
                    x: 100,
                    y: 0,
                    width: 5,
                    height: 5
                },
                100,
                100
            ),
            None
        );
    }
}
