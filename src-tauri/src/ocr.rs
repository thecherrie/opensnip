//! Text recognition for the editor's redact tool.
//!
//! [`recognize`] finds the text in a captured frame and returns each line with
//! its words, boxed in image pixels (origin top-left), so the editor can turn
//! a click on a word straight into a redaction block.
//!
//! macOS uses the Vision framework, on the device. Other platforms report that
//! OCR is unavailable; the editor's redact tool still works by dragging.

use image::RgbaImage;
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Serialize)]
pub struct OcrWord {
    pub text: String,
    #[serde(flatten)]
    pub rect: Rect,
}

#[derive(Debug, Serialize)]
pub struct OcrLine {
    pub text: String,
    #[serde(flatten)]
    pub rect: Rect,
    pub words: Vec<OcrWord>,
}

/// Convert a Vision box (normalised to 0–1, origin bottom-left) to image
/// pixels with the origin top-left, clamped to the image.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn to_image_rect(x: f64, y: f64, w: f64, h: f64, img_w: u32, img_h: u32) -> Rect {
    let (iw, ih) = (img_w as f64, img_h as f64);
    let left = (x * iw).clamp(0.0, iw);
    let right = ((x + w) * iw).clamp(0.0, iw);
    let top = ((1.0 - y - h) * ih).clamp(0.0, ih);
    let bottom = ((1.0 - y) * ih).clamp(0.0, ih);
    Rect { x: left, y: top, w: right - left, h: bottom - top }
}

/// Whitespace-separated words of `s` with their UTF-16 offset and length,
/// which is how `NSString` (and so Vision) indexes characters.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn utf16_words(s: &str) -> Vec<(&str, usize, usize)> {
    let mut out = Vec::new();
    let mut offset = 0; // UTF-16 units before the current char
    let mut start: Option<(usize, usize)> = None; // (byte index, utf16 offset)
    for (i, c) in s.char_indices() {
        if c.is_whitespace() {
            if let Some((b, u)) = start.take() {
                out.push((&s[b..i], u, offset - u));
            }
        } else if start.is_none() {
            start = Some((i, offset));
        }
        offset += c.len_utf16();
    }
    if let Some((b, u)) = start {
        out.push((&s[b..], u, offset - u));
    }
    out
}

#[cfg(target_os = "macos")]
pub fn recognize(image: &RgbaImage) -> Result<Vec<OcrLine>, String> {
    objc2::rc::autoreleasepool(|_| macos::recognize(image))
}

#[cfg(not(target_os = "macos"))]
pub fn recognize(_image: &RgbaImage) -> Result<Vec<OcrLine>, String> {
    Err("Text recognition isn't available on this platform yet".into())
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use objc2::AnyThread;
    use objc2_core_foundation::CFData;
    use objc2_core_graphics::{
        CGBitmapInfo, CGColorRenderingIntent, CGColorSpace, CGDataProvider, CGImage,
        CGImageAlphaInfo,
    };
    use objc2_foundation::{NSArray, NSDictionary, NSRange};
    use objc2_vision::{
        VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel,
    };

    pub fn recognize(image: &RgbaImage) -> Result<Vec<OcrLine>, String> {
        let (w, h) = image.dimensions();
        let cg = cg_image(image)?;

        let request = VNRecognizeTextRequest::new();
        request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
        // Language correction "fixes" tokens, emails and IDs into words, which
        // is exactly the text people want to redact.
        request.setUsesLanguageCorrection(false);

        let handler = unsafe {
            VNImageRequestHandler::initWithCGImage_options(
                VNImageRequestHandler::alloc(),
                &cg,
                &NSDictionary::new(),
            )
        };
        let as_request: &VNRequest = &request;
        handler
            .performRequests_error(&NSArray::from_slice(&[as_request]))
            .map_err(|e| format!("text recognition failed: {}", e.localizedDescription()))?;

        let Some(results) = request.results() else {
            return Ok(Vec::new());
        };
        let mut lines = Vec::with_capacity(results.len());
        for obs in results.iter() {
            let Some(top) = obs.topCandidates(1).firstObject() else { continue };
            let text = top.string().to_string();
            let b = unsafe { obs.boundingBox() };
            let rect = to_image_rect(b.origin.x, b.origin.y, b.size.width, b.size.height, w, h);
            let words = utf16_words(&text)
                .into_iter()
                .map(|(word, start, len)| {
                    let range = NSRange::new(start, len);
                    // Fall back to the line box if Vision can't box the range.
                    let rect = unsafe { top.boundingBoxForRange_error(range) }
                        .map(|r| {
                            let b = unsafe { r.boundingBox() };
                            to_image_rect(b.origin.x, b.origin.y, b.size.width, b.size.height, w, h)
                        })
                        .unwrap_or(rect);
                    OcrWord { text: word.to_owned(), rect }
                })
                .collect();
            lines.push(OcrLine { text, rect, words });
        }
        log::info!("recognised {} lines of text in a {w}x{h} frame", lines.len());
        Ok(lines)
    }

    fn cg_image(image: &RgbaImage) -> Result<objc2_core_foundation::CFRetained<CGImage>, String> {
        let (w, h) = image.dimensions();
        let data = CFData::from_bytes(image.as_raw());
        let provider = CGDataProvider::with_cf_data(Some(&data)).ok_or("CGDataProvider failed")?;
        let space = CGColorSpace::new_device_rgb().ok_or("CGColorSpace failed")?;
        unsafe {
            CGImage::new(
                w as usize,
                h as usize,
                8,
                32,
                w as usize * 4,
                Some(&space),
                // Captures are opaque; ignore the alpha byte.
                CGBitmapInfo(CGImageAlphaInfo::NoneSkipLast.0),
                Some(&provider),
                std::ptr::null(),
                false,
                CGColorRenderingIntent::RenderingIntentDefault,
            )
        }
        .ok_or_else(|| "CGImageCreate failed".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vision_boxes_flip_to_top_left_pixels() {
        let r = to_image_rect(0.25, 0.5, 0.5, 0.25, 200, 100);
        assert_eq!(r, Rect { x: 50.0, y: 25.0, w: 100.0, h: 25.0 });
    }

    #[test]
    fn vision_boxes_are_clamped_to_the_image() {
        let r = to_image_rect(-0.1, -0.1, 1.2, 0.3, 100, 100);
        assert_eq!(r, Rect { x: 0.0, y: 80.0, w: 100.0, h: 20.0 });
    }

    #[test]
    fn words_carry_utf16_ranges() {
        assert_eq!(
            utf16_words("  hi 😀x  café "),
            vec![("hi", 2, 2), ("😀x", 5, 3), ("café", 10, 4)]
        );
        assert!(utf16_words("   ").is_empty());
    }
}
