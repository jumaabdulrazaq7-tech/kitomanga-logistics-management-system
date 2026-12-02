// Windows shell for the KITOMANGA LOGISTICS Management System.
//
// The window opens the live web app (see tauri.conf.json), so every website
// deploy reaches installed PCs automatically. Only changes to this shell need
// a new installer; the web app shows a banner when one is available.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("failed to start KITOMANGA desktop app");
}
