use std::env;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
use std::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Detects an explicit `WEB_HTTP_PROXY` env var or the active Windows system HTTP proxy from Registry.
pub fn detect_system_http_proxy() -> String {
    if let Ok(explicit) = env::var("WEB_HTTP_PROXY") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return normalize_proxy(trimmed);
        }
    }
    if env::var("WEB_USE_SYSTEM_PROXY")
        .map(|v| v.eq_ignore_ascii_case("false") || v == "0")
        .unwrap_or(false)
    {
        return String::new();
    }
    #[cfg(windows)]
    {
        if let Some(proxy) = read_windows_registry_proxy() {
            return proxy;
        }
    }
    for key in [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
    ] {
        if let Ok(env_proxy) = env::var(key) {
            let trimmed = env_proxy.trim();
            if !trimmed.is_empty() {
                return normalize_proxy(trimmed);
            }
        }
    }
    String::new()
}

fn normalize_proxy(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.contains("://") {
        return trimmed.to_string();
    }
    format!("http://{trimmed}")
}

#[cfg(windows)]
fn read_windows_registry_proxy() -> Option<String> {
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    let enable_out = Command::new("reg")
        .args(["query", key, "/v", "ProxyEnable"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !enable_out.status.success() {
        return None;
    }
    let enable_txt = String::from_utf8_lossy(&enable_out.stdout);
    let enabled = enable_txt.contains("0x1") || enable_txt.trim_end().ends_with(" 1");
    if !enabled {
        return None;
    }
    let server_out = Command::new("reg")
        .args(["query", key, "/v", "ProxyServer"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !server_out.status.success() {
        return None;
    }
    let server_txt = String::from_utf8_lossy(&server_out.stdout);
    for line in server_txt.lines() {
        if let Some(idx) = line.find("REG_SZ") {
            let val = line[idx + 6..].trim();
            if val.is_empty() {
                continue;
            }
            if val.contains('=') {
                let mut https_val = None;
                let mut http_val = None;
                for part in val.split(';') {
                    if let Some((scheme, addr)) = part.split_once('=') {
                        let s = scheme.trim().to_ascii_lowercase();
                        let a = addr.trim();
                        if a.is_empty() {
                            continue;
                        }
                        if s == "https" {
                            https_val = Some(a.to_string());
                        } else if s == "http" {
                            http_val = Some(a.to_string());
                        }
                    }
                }
                if let Some(found) = https_val.or(http_val) {
                    return Some(normalize_proxy(&found));
                }
            } else {
                return Some(normalize_proxy(val));
            }
        }
    }
    None
}

/// Loads X.509 DER root certificates from the Windows system `ROOT` certificate store.
#[cfg(windows)]
pub fn load_system_root_certs() -> Vec<Vec<u8>> {
    use std::ffi::c_void;

    #[repr(C)]
    struct CertContext {
        dw_cert_encoding_type: u32,
        pb_cert_encoded: *const u8,
        cb_cert_encoded: u32,
        p_cert_info: *const c_void,
        h_cert_store: *mut c_void,
    }

    #[link(name = "crypt32")]
    extern "system" {
        fn CertOpenSystemStoreW(h_prov: usize, sz_subsystem_protocol: *const u16) -> *mut c_void;
        fn CertEnumCertificatesInStore(
            h_cert_store: *mut c_void,
            p_prev_cert_context: *const CertContext,
        ) -> *const CertContext;
        fn CertCloseStore(h_cert_store: *mut c_void, dw_flags: u32) -> i32;
    }

    let mut certs = Vec::new();
    let store_name: Vec<u16> = "ROOT\0".encode_utf16().collect();
    unsafe {
        let store = CertOpenSystemStoreW(0, store_name.as_ptr());
        if store.is_null() {
            return certs;
        }
        let mut ctx: *const CertContext = std::ptr::null();
        loop {
            ctx = CertEnumCertificatesInStore(store, ctx);
            if ctx.is_null() {
                break;
            }
            let c = &*ctx;
            if (c.dw_cert_encoding_type & 1) != 0
                && !c.pb_cert_encoded.is_null()
                && c.cb_cert_encoded > 0
                && c.cb_cert_encoded <= 65_536
            {
                let slice =
                    std::slice::from_raw_parts(c.pb_cert_encoded, c.cb_cert_encoded as usize);
                certs.push(slice.to_vec());
            }
        }
        CertCloseStore(store, 0);
    }
    certs
}

#[cfg(target_os = "android")]
pub fn load_system_root_certs() -> Vec<Vec<u8>> {
    use base64::Engine;
    use std::fs;
    use std::path::Path;

    let mut certs = Vec::new();
    let dirs = [
        "/apex/com.android.conscrypt/cacerts",
        "/system/etc/security/cacerts",
        "/data/misc/user/0/cacerts-added",
    ];
    for dir in dirs {
        let Ok(entries) = fs::read_dir(Path::new(dir)) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Ok(raw) = fs::read(&path) else {
                continue;
            };
            if raw.is_empty() || raw.len() > 262_144 {
                continue;
            }
            if let Ok(text) = std::str::from_utf8(&raw) {
                if text.contains("-----BEGIN CERTIFICATE-----") {
                    let mut inside = false;
                    let mut b64 = String::new();
                    for line in text.lines() {
                        let t = line.trim();
                        if t == "-----BEGIN CERTIFICATE-----" {
                            inside = true;
                            b64.clear();
                        } else if t == "-----END CERTIFICATE-----" {
                            if inside && !b64.is_empty() {
                                if let Ok(der) = base64::engine::general_purpose::STANDARD.decode(&b64) {
                                    certs.push(der);
                                }
                            }
                            inside = false;
                            b64.clear();
                        } else if inside {
                            b64.push_str(t);
                        }
                    }
                    continue;
                }
            }
            // Fallback for binary DER certificate files
            if raw.first() == Some(&0x30) {
                certs.push(raw);
            }
        }
    }
    certs
}

#[cfg(all(not(windows), not(target_os = "android")))]
pub fn load_system_root_certs() -> Vec<Vec<u8>> {
    Vec::new()
}
