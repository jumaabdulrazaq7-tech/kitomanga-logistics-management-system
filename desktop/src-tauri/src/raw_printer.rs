//! Sends ready-made printer commands (ESC/POS bytes built by the web app)
//! straight to a Windows printer as a RAW print job, so label printing does
//! not go through the print dialog, page sizes or driver scaling.

#[cfg(windows)]
mod win {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};

    #[repr(C)]
    struct DocInfo1W {
        doc_name: *const u16,
        output_file: *const u16,
        datatype: *const u16,
    }

    #[repr(C)]
    struct PrinterInfo4W {
        printer_name: *const u16,
        server_name: *const u16,
        attributes: u32,
    }

    #[link(name = "winspool")]
    extern "system" {
        fn OpenPrinterW(name: *const u16, handle: *mut isize, defaults: *const c_void) -> i32;
        fn ClosePrinter(handle: isize) -> i32;
        fn StartDocPrinterW(handle: isize, level: u32, info: *const DocInfo1W) -> u32;
        fn EndDocPrinter(handle: isize) -> i32;
        fn StartPagePrinter(handle: isize) -> i32;
        fn EndPagePrinter(handle: isize) -> i32;
        fn WritePrinter(handle: isize, buf: *const c_void, len: u32, written: *mut u32) -> i32;
        fn EnumPrintersW(flags: u32, name: *const u16, level: u32, buf: *mut u8, size: u32, needed: *mut u32, returned: *mut u32) -> i32;
    }

    const PRINTER_ENUM_LOCAL: u32 = 0x2;
    const PRINTER_ENUM_CONNECTIONS: u32 = 0x4;

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn from_wide(ptr: *const u16) -> String {
        if ptr.is_null() {
            return String::new();
        }
        let mut len = 0;
        while *ptr.add(len) != 0 {
            len += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
    }

    fn last_error(step: &str) -> String {
        format!("{step} failed: {}", std::io::Error::last_os_error())
    }

    pub fn list() -> Result<Vec<String>, String> {
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let (mut needed, mut returned) = (0u32, 0u32);
        unsafe {
            EnumPrintersW(flags, null(), 4, null_mut(), 0, &mut needed, &mut returned);
            if needed == 0 {
                return Ok(Vec::new());
            }
            // u64 storage keeps the buffer aligned for PRINTER_INFO_4W.
            let mut buffer = vec![0u64; (needed as usize + 7) / 8];
            if EnumPrintersW(flags, null(), 4, buffer.as_mut_ptr() as *mut u8, needed, &mut needed, &mut returned) == 0 {
                return Err(last_error("Listing printers"));
            }
            let infos = std::slice::from_raw_parts(buffer.as_ptr() as *const PrinterInfo4W, returned as usize);
            let mut names: Vec<String> = infos.iter().map(|info| from_wide(info.printer_name)).filter(|name| !name.is_empty()).collect();
            names.sort();
            Ok(names)
        }
    }

    pub fn print(printer: &str, data: &[u8], job_name: &str) -> Result<(), String> {
        let printer_w = wide(printer);
        let doc_w = wide(job_name);
        let raw_w = wide("RAW");
        let mut handle: isize = 0;
        unsafe {
            if OpenPrinterW(printer_w.as_ptr(), &mut handle, null()) == 0 {
                return Err(last_error(&format!("Opening printer \"{printer}\"")));
            }
            let info = DocInfo1W { doc_name: doc_w.as_ptr(), output_file: null(), datatype: raw_w.as_ptr() };
            let result = (|| {
                if StartDocPrinterW(handle, 1, &info) == 0 {
                    return Err(last_error("Starting the print job"));
                }
                let page = if StartPagePrinter(handle) == 0 {
                    Err(last_error("Starting the page"))
                } else {
                    let mut offset = 0usize;
                    let mut outcome = Ok(());
                    while offset < data.len() {
                        let mut written = 0u32;
                        let chunk = &data[offset..];
                        if WritePrinter(handle, chunk.as_ptr() as *const c_void, chunk.len() as u32, &mut written) == 0 || written == 0 {
                            outcome = Err(last_error("Sending data to the printer"));
                            break;
                        }
                        offset += written as usize;
                    }
                    EndPagePrinter(handle);
                    outcome
                };
                EndDocPrinter(handle);
                page
            })();
            ClosePrinter(handle);
            result
        }
    }
}

#[tauri::command]
pub async fn list_printers() -> Result<Vec<String>, String> {
    #[cfg(windows)]
    return win::list();
    #[cfg(not(windows))]
    return Err("Direct printing is only available on Windows.".into());
}

#[tauri::command]
pub async fn print_raw(printer: String, data: Vec<u8>, job_name: Option<String>) -> Result<(), String> {
    if printer.trim().is_empty() {
        return Err("Choose a label printer first.".into());
    }
    if data.is_empty() || data.len() > 8 * 1024 * 1024 {
        return Err("Nothing valid to print.".into());
    }
    #[cfg(windows)]
    return win::print(&printer, &data, job_name.as_deref().unwrap_or("KITOMANGA labels"));
    #[cfg(not(windows))]
    {
        let _ = job_name;
        Err("Direct printing is only available on Windows.".into())
    }
}
