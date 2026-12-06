// Windows shell for the KITOMANGA LOGISTICS Management System.
//
// The window first shows a branded start screen (native/desktop/index.html)
// that checks the connection and then opens the live web app, so every
// website deploy reaches installed PCs automatically. Only changes to this
// shell need a new installer; the web app shows a banner when one is ready.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;

mod raw_printer;

fn main() {
    tauri::Builder::default()
        // Label printing straight to the office's thermal printer (no print
        // dialog); the live web app calls these only from the main window.
        .invoke_handler(tauri::generate_handler![raw_printer::list_printers, raw_printer::print_raw])
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(windows)]
                if let Ok(hwnd) = window.hwnd() {
                    title_bar::apply_brand(hwnd.0 as isize);
                }
                #[cfg(not(windows))]
                let _ = window;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to start KITOMANGA desktop app");
}

/// Paints the Windows title bar in the brand navy with white text, in the
/// dark style of modern desktop apps. Windows 11 honours the colours;
/// Windows 10 falls back to its dark title bar. Errors are ignored: the
/// window simply keeps the default title bar.
#[cfg(windows)]
mod title_bar {
    use std::ffi::c_void;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(hwnd: isize, attribute: u32, value: *const c_void, size: u32) -> i32;
    }

    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_TEXT_COLOR: u32 = 36;

    /// COLORREF is 0x00BBGGRR.
    const fn colorref(r: u32, g: u32, b: u32) -> u32 {
        (b << 16) | (g << 8) | r
    }

    fn set(hwnd: isize, attribute: u32, value: u32) {
        unsafe {
            DwmSetWindowAttribute(hwnd, attribute, &value as *const u32 as *const c_void, 4);
        }
    }

    pub fn apply_brand(hwnd: isize) {
        set(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, 1);
        set(hwnd, DWMWA_CAPTION_COLOR, colorref(0x02, 0x2b, 0x6f)); // brand navy #022B6F
        set(hwnd, DWMWA_TEXT_COLOR, colorref(0xff, 0xff, 0xff));
    }
}
