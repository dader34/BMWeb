//! Puts an icon on the program's Dock tile (macOS) or taskbar button
//! (Windows). Elsewhere the window icon set through the toolkit is all there is.
//!
//! - Call from the window's thread only.

/// Shows `rgba` (icon::SIZE square) as the program's Dock or taskbar icon.
#[allow(unused_variables)]
pub fn show(frame: &eframe::Frame, rgba: &[u8]) {
    #[cfg(target_os = "macos")]
    mac::show(rgba);
    #[cfg(windows)]
    windows::show(frame, rgba);
}

#[cfg(target_os = "macos")]
mod mac {
    use crate::icon::SIZE;
    use objc2::ClassType;
    use objc2_app_kit::{
        NSApplication, NSBitmapFormat, NSBitmapImageRep, NSDeviceRGBColorSpace, NSImage,
    };
    use objc2_foundation::{MainThreadMarker, NSSize};

    pub fn show(rgba: &[u8]) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let side = SIZE as isize;
        // SAFETY: AppKit owns the bitmap's buffer (no planes passed), and exactly
        // SIZE * SIZE * 4 bytes are copied into it, the size it was made with.
        unsafe {
            let Some(rep) = NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bitmapFormat_bytesPerRow_bitsPerPixel(
                NSBitmapImageRep::alloc(),
                std::ptr::null_mut(),
                side,
                side,
                8,
                4,
                true,
                false,
                NSDeviceRGBColorSpace,
                NSBitmapFormat::AlphaNonpremultiplied,
                side * 4,
                32,
            ) else {
                return;
            };
            let data = rep.bitmapData();
            if data.is_null() || rgba.len() != SIZE * SIZE * 4 {
                return;
            }
            std::ptr::copy_nonoverlapping(rgba.as_ptr(), data, rgba.len());
            let image =
                NSImage::initWithSize(NSImage::alloc(), NSSize::new(SIZE as f64, SIZE as f64));
            image.addRepresentation(&rep);
            NSApplication::sharedApplication(mtm).setApplicationIconImage(Some(&image));
        }
    }
}

#[cfg(windows)]
mod windows {
    use std::sync::atomic::{AtomicIsize, Ordering};

    use crate::icon::SIZE;
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateIconFromResourceEx, DestroyIcon, SendMessageW, ICON_BIG, LR_DEFAULTCOLOR, WM_SETICON,
    };

    /// The icon this module last set, to free when it is replaced.
    static LAST: AtomicIsize = AtomicIsize::new(0);

    /// The icon as PNG bytes, which Windows reads as an icon resource.
    fn png(rgba: &[u8]) -> Option<Vec<u8>> {
        let mut out = Vec::new();
        let mut enc = png::Encoder::new(&mut out, SIZE as u32, SIZE as u32);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.write_header().ok()?.write_image_data(rgba).ok()?;
        Some(out)
    }

    pub fn show(frame: &eframe::Frame, rgba: &[u8]) {
        let Ok(handle) = frame.window_handle() else {
            return;
        };
        let RawWindowHandle::Win32(h) = handle.as_raw() else {
            return;
        };
        let Some(bytes) = png(rgba) else { return };
        // SAFETY: the icon is made from bytes that live through the call; the
        // window handle is this window's own; only an icon made here is freed.
        unsafe {
            let icon = CreateIconFromResourceEx(
                bytes.as_ptr(),
                bytes.len() as u32,
                1,
                0x0003_0000,
                0,
                0,
                LR_DEFAULTCOLOR,
            );
            if icon.is_null() {
                return;
            }
            // the taskbar button shows the big icon
            SendMessageW(
                h.hwnd.get() as _,
                WM_SETICON,
                ICON_BIG as usize,
                icon as isize,
            );
            let old = LAST.swap(icon as isize, Ordering::SeqCst);
            if old != 0 {
                DestroyIcon(old as _);
            }
        }
    }
}
