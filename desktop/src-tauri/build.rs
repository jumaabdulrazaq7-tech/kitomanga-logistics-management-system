fn main() {
    // Declaring the app commands generates the `allow-list-printers` and
    // `allow-print-raw` permissions used by capabilities/label-printing.json.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["list_printers", "print_raw"])),
    )
    .expect("failed to run tauri build script");
}
