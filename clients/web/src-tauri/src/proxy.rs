use std::env;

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
fn parse_windows_proxy_server(val: &str) -> Option<String> {
    let val = val.trim();
    if val.is_empty() {
        return None;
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
        https_val.or(http_val).map(|found| normalize_proxy(&found))
    } else {
        Some(normalize_proxy(val))
    }
}

#[cfg(windows)]
fn read_windows_registry_proxy() -> Option<String> {
    use std::ffi::c_void;
    use std::iter;
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
    };

    let subkey: Vec<u16> = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings"
        .encode_utf16()
        .chain(iter::once(0))
        .collect();
    let enable_name: Vec<u16> = "ProxyEnable".encode_utf16().chain(iter::once(0)).collect();
    let mut enabled: u32 = 0;
    let mut enabled_len: u32 = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            enable_name.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&mut enabled as *mut u32).cast::<c_void>(),
            &mut enabled_len,
        )
    };
    if status != ERROR_SUCCESS || enabled == 0 {
        return None;
    }

    let server_name: Vec<u16> = "ProxyServer".encode_utf16().chain(iter::once(0)).collect();
    let mut byte_len: u32 = 0;
    let size_status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            server_name.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut byte_len,
        )
    };
    if size_status != ERROR_SUCCESS || byte_len < 2 || byte_len > 32_768 {
        return None;
    }
    let wide_len = (byte_len as usize).div_ceil(2);
    let mut buf = vec![0u16; wide_len];
    let read_status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            server_name.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buf.as_mut_ptr().cast::<c_void>(),
            &mut byte_len,
        )
    };
    if read_status != ERROR_SUCCESS {
        return None;
    }
    let nul_pos = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    let raw = String::from_utf16_lossy(&buf[..nul_pos]);
    parse_windows_proxy_server(&raw)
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

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn parses_windows_proxy_server_formats() {
        assert_eq!(
            parse_windows_proxy_server("127.0.0.1:4780").as_deref(),
            Some("http://127.0.0.1:4780")
        );
        assert_eq!(
            parse_windows_proxy_server("http=127.0.0.1:7890;https=127.0.0.1:7891").as_deref(),
            Some("http://127.0.0.1:7891")
        );
        assert_eq!(
            parse_windows_proxy_server("http=127.0.0.1:7890").as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(parse_windows_proxy_server("   "), None);
    }

    #[test]
    fn reads_windows_registry_proxy_without_spawning_reg_exe() {
        // Must not panic regardless of whether system proxy is currently enabled.
        let _ = read_windows_registry_proxy();
    }
}
