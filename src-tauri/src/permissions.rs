//! Screen Recording permission (macOS). On other platforms capture needs no
//! permission, so these functions report "granted".

#[cfg(target_os = "macos")]
mod imp {
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }

    pub fn has_screen_capture_access() -> bool {
        // SAFETY: no arguments, no side effects; available since macOS 10.15.
        unsafe { CGPreflightScreenCaptureAccess() }
    }

    /// Shows the system prompt the first time; afterwards macOS only returns
    /// the current state and the user has to use System Settings.
    pub fn request_screen_capture_access() -> bool {
        // SAFETY: as above; may show a system dialog.
        unsafe { CGRequestScreenCaptureAccess() }
    }

    pub fn open_screen_capture_settings() -> Result<(), String> {
        std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    pub fn has_screen_capture_access() -> bool {
        true
    }
    pub fn request_screen_capture_access() -> bool {
        true
    }
    pub fn open_screen_capture_settings() -> Result<(), String> {
        Ok(())
    }
}

pub use imp::*;
