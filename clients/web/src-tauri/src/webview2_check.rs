//! Windows Microsoft Edge WebView2 runtime pre-flight check and native error dialog.
//!
//! Uses only native Win32 APIs (`windows-sys`) and `webview2-com` / `tauri::webview_version()`
//! without spawning any shell or LOLBin utilities.

use std::{env, fs, iter, path::Path};

use windows_core::{PCWSTR, PWSTR};
use windows_sys::Win32::{
    Globalization::GetUserDefaultUILanguage,
    System::Com::CoTaskMemFree,
    UI::{
        Shell::ShellExecuteW,
        WindowsAndMessaging::{
            MessageBoxW, IDYES, MB_ICONERROR, MB_ICONWARNING, MB_OK, MB_SETFOREGROUND, MB_YESNO,
            SW_SHOWNORMAL,
        },
    },
};

/// Official Microsoft Evergreen WebView2 Runtime Bootstrapper permalink.
pub const WEBVIEW2_DOWNLOAD_URL: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebView2Error {
    Missing,
    InitFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UiLang {
    ZhHans,
    ZhHant,
    Ja,
    Ko,
    En,
    Es,
    Ru,
    Ar,
}

struct NoticeCopy {
    title: &'static str,
    missing_body: &'static str,
    init_failed_body: &'static str,
    open_failed_body: &'static str,
}

fn copy_for(lang: UiLang) -> NoticeCopy {
    match lang {
        UiLang::ZhHans => NoticeCopy {
            title: "PulpPark - 缺少 Microsoft Edge WebView2",
            missing_body: "电脑缺少 Microsoft Edge WebView2 运行时组件，PulpPark 窗口无法启动。\n\n是否立即打开微软官方下载页面获取 WebView2 安装程序？\n安装完成后重新打开 PulpPark 即可。",
            init_failed_body: "Microsoft Edge WebView2 组件启动失败，PulpPark 窗口无法打开。\n\n请尝试重启电脑后再试；也可以点击「是」打开微软官方页面重新下载并修复 WebView2 运行时。",
            open_failed_body: "无法自动打开浏览器，请手动访问以下地址下载并安装 Microsoft Edge WebView2：\n\nhttps://go.microsoft.com/fwlink/p/?LinkId=2124703",
        },
        UiLang::ZhHant => NoticeCopy {
            title: "PulpPark - 缺少 Microsoft Edge WebView2",
            missing_body: "電腦缺少 Microsoft Edge WebView2 執行階段元件，PulpPark 視窗無法啟動。\n\n是否立即開啟微軟官方下載頁面取得 WebView2 安裝程式？\n安裝完成後重新開啟 PulpPark 即可。",
            init_failed_body: "Microsoft Edge WebView2 元件啟動失敗，PulpPark 視窗無法開啟。\n\n請嘗試重新啟動電腦後再試；也可點選「是」開啟微軟官方頁面重新下載並修復 WebView2 執行階段。",
            open_failed_body: "無法自動開啟瀏覽器，請手動前往以下網址下載並安裝 Microsoft Edge WebView2：\n\nhttps://go.microsoft.com/fwlink/p/?LinkId=2124703",
        },
        UiLang::Ja => NoticeCopy {
            title: "PulpPark - Microsoft Edge WebView2 が見つかりません",
            missing_body: "Microsoft Edge WebView2 ランタイムがインストールされていないため、PulpPark を起動できません。\n\nMicrosoft 公式のダウンロードページを開きますか？\nインストール後に PulpPark をもう一度起動してください。",
            init_failed_body: "Microsoft Edge WebView2 の起動に失敗したため、PulpPark を開けません。\n\nPC を再起動してからお試しください。「はい」を押すと Microsoft 公式の WebView2 ダウンロードページを開きます。",
            open_failed_body: "ブラウザーを自動で開けませんでした。次の URL から Microsoft Edge WebView2 をダウンロードしてください：\n\nhttps://go.microsoft.com/fwlink/p/?LinkId=2124703",
        },
        UiLang::Ko => NoticeCopy {
            title: "PulpPark - Microsoft Edge WebView2 필요",
            missing_body: "Microsoft Edge WebView2 런타임이 설치되어 있지 않아 PulpPark 창을 열 수 없습니다.\n\n지금 Microsoft 공식 다운로드 페이지를 여시겠습니까?\n설치 후 PulpPark를 다시 실행하세요.",
            init_failed_body: "Microsoft Edge WebView2를 시작하지 못해 PulpPark 창을 열 수 없습니다.\n\nPC를 다시 시작한 뒤 시도하거나 '예'를 눌러 Microsoft 공식 페이지에서 WebView2를 다시 설치하세요.",
            open_failed_body: "브라우저를 자동으로 열 수 없습니다. 아래 주소에서 Microsoft Edge WebView2를 다운로드해 설치하세요:\n\nhttps://go.microsoft.com/fwlink/p/?LinkId=2124703",
        },
        UiLang::Es => NoticeCopy {
            title: "PulpPark - Falta Microsoft Edge WebView2",
            missing_body: "Microsoft Edge WebView2 Runtime no está instalado, por lo que PulpPark no puede abrir su ventana.\n\n¿Deseas abrir la página oficial de descarga de Microsoft ahora?\nTras instalarlo, vuelve a abrir PulpPark.",
            init_failed_body: "No se pudo iniciar Microsoft Edge WebView2 y PulpPark no puede abrir su ventana.\n\nReinicia el equipo e inténtalo de nuevo, o pulsa Sí para descargar y reparar WebView2 desde Microsoft.",
            open_failed_body: "No se pudo abrir el navegador automáticamente. Descarga Microsoft Edge WebView2 desde:\n\nhttps://go.microsoft.com/fwlink/p/?LinkId=2124703",
        },
        UiLang::Ru => NoticeCopy {
            title: "PulpPark - Требуется Microsoft Edge WebView2",
            missing_body: "Компонент Microsoft Edge WebView2 не установлен, поэтому окно PulpPark не может открыться.\n\nОткрыть официальную страницу загрузки Microsoft сейчас?\nПосле установки запустите PulpPark снова.",
            init_failed_body: "Не удалось запустить Microsoft Edge WebView2, поэтому окно PulpPark не может открыться.\n\nПерезагрузите компьютер и попробуйте снова, либо нажмите «Да», чтобы скачать и переустановить WebView2.",
            open_failed_body: "Не удалось автоматически открыть браузер. Скачайте Microsoft Edge WebView2 вручную по адресу:\n\nhttps://go.microsoft.com/fwlink/p/?LinkId=2124703",
        },
        UiLang::Ar => NoticeCopy {
            title: "PulpPark - مكوّن Microsoft Edge WebView2 غير مثبّت",
            missing_body: "مكوّن Microsoft Edge WebView2 غير مثبّت على هذا الجهاز، لذا تعذّر فتح نافذة PulpPark.\n\nهل تريد فتح صفحة التنزيل الرسمية من Microsoft الآن؟\nبعد التثبيت أعد تشغيل PulpPark.",
            init_failed_body: "تعذّر تشغيل Microsoft Edge WebView2، لذا لم تتمكن نافذة PulpPark من الفتح.\n\nأعد تشغيل الكمبيوتر وحاول مجدداً، أو اضغط «نعم» لتنزيل WebView2 وإصلاحه من موقع Microsoft الرسمي.",
            open_failed_body: "تعذّر فتح المتصفح تلقائياً. يرجى تنزيل Microsoft Edge WebView2 يدوياً من الرابط التالي:\n\nhttps://go.microsoft.com/fwlink/p/?LinkId=2124703",
        },
        UiLang::En => NoticeCopy {
            title: "PulpPark - Microsoft Edge WebView2 Required",
            missing_body: "Microsoft Edge WebView2 Runtime is not installed, so PulpPark cannot open its window.\n\nOpen the official Microsoft download page now?\nRestart PulpPark after installation completes.",
            init_failed_body: "Microsoft Edge WebView2 failed to start, so PulpPark cannot open its window.\n\nTry restarting your PC, or select Yes to download and repair WebView2 from Microsoft.",
            open_failed_body: "Could not open your browser automatically. Please download Microsoft Edge WebView2 from:\n\nhttps://go.microsoft.com/fwlink/p/?LinkId=2124703",
        },
    }
}

fn parse_lang_tag(raw: &str) -> Option<UiLang> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }
    if lower == "zh-hant" || lower.starts_with("zh-tw") || lower.starts_with("zh-hk") || lower.starts_with("zh-mo") {
        Some(UiLang::ZhHant)
    } else if lower.starts_with("zh") {
        Some(UiLang::ZhHans)
    } else if lower.starts_with("ja") {
        Some(UiLang::Ja)
    } else if lower.starts_with("ko") {
        Some(UiLang::Ko)
    } else if lower.starts_with("es") {
        Some(UiLang::Es)
    } else if lower.starts_with("ru") {
        Some(UiLang::Ru)
    } else if lower.starts_with("ar") {
        Some(UiLang::Ar)
    } else if lower.starts_with("en") {
        Some(UiLang::En)
    } else {
        None
    }
}

fn system_ui_lang() -> UiLang {
    let lang_id = unsafe { GetUserDefaultUILanguage() };
    let primary = lang_id & 0x03FF;
    let sub = (lang_id >> 10) & 0x003F;
    match primary {
        0x04 => match sub {
            // Traditional Chinese: Taiwan (0x01), Hong Kong (0x03), Macao (0x05)
            0x01 | 0x03 | 0x05 => UiLang::ZhHant,
            _ => UiLang::ZhHans,
        },
        0x11 => UiLang::Ja,
        0x12 => UiLang::Ko,
        0x0A => UiLang::Es,
        0x19 => UiLang::Ru,
        0x01 => UiLang::Ar,
        _ => UiLang::En,
    }
}

pub fn resolve_ui_language(support_dir: &Path) -> UiLang {
    let settings_file = support_dir.join("park").join("settings.json");
    if let Ok(raw) = fs::read_to_string(&settings_file) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(tag) = val.get("language").and_then(serde_json::Value::as_str) {
                if let Some(lang) = parse_lang_tag(tag) {
                    return lang;
                }
            }
        }
    }
    system_ui_lang()
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(iter::once(0)).collect()
}

/// Checks whether a usable Microsoft Edge WebView2 runtime is available.
///
/// Honors `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` if set (so missing-runtime scenarios can be
/// simulated identically to the WebView2 loader itself).
pub fn check_runtime() -> Result<String, WebView2Error> {
    if let Ok(custom_folder) = env::var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER") {
        let trimmed = custom_folder.trim();
        if !trimmed.is_empty() {
            return query_webview2_version(Some(trimmed));
        }
    }
    query_webview2_version(None)
}

fn query_webview2_version(browser_executable_folder: Option<&str>) -> Result<String, WebView2Error> {
    let folder_wide = browser_executable_folder.map(to_wide);
    let folder_ptr = folder_wide
        .as_ref()
        .map(|w| PCWSTR(w.as_ptr()))
        .unwrap_or_else(PCWSTR::null);

    let mut version_ptr = PWSTR::null();
    let hr = unsafe {
        webview2_com::Microsoft::Web::WebView2::Win32::GetAvailableCoreWebView2BrowserVersionString(
            folder_ptr,
            &mut version_ptr,
        )
    };

    if hr.is_err() || version_ptr.is_null() {
        return Err(WebView2Error::Missing);
    }

    let version = unsafe {
        let parsed = version_ptr.to_string().unwrap_or_default();
        CoTaskMemFree(version_ptr.as_ptr() as *const core::ffi::c_void);
        parsed
    };

    if version.trim().is_empty() {
        Err(WebView2Error::Missing)
    } else {
        Ok(version)
    }
}

fn open_download_url() -> bool {
    let verb = to_wide("open");
    let target = to_wide(WEBVIEW2_DOWNLOAD_URL);
    let rc = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    } as isize;
    rc > 32
}

/// Shows a native Win32 dialog explaining why PulpPark cannot open and optionally launches the
/// official Microsoft Edge WebView2 Evergreen Bootstrapper download URL.
pub fn notify_missing_or_failed(support_dir: &Path, kind: WebView2Error) {
    let copy = copy_for(resolve_ui_language(support_dir));
    let title = to_wide(copy.title);
    let (body_str, icon) = match kind {
        WebView2Error::Missing => (copy.missing_body, MB_ICONWARNING),
        WebView2Error::InitFailed => (copy.init_failed_body, MB_ICONERROR),
    };
    let body = to_wide(body_str);

    let choice = unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            body.as_ptr(),
            title.as_ptr(),
            icon | MB_YESNO | MB_SETFOREGROUND,
        )
    };

    if choice == IDYES && !open_download_url() {
        let fallback = to_wide(copy.open_failed_body);
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                fallback.as_ptr(),
                title.as_ptr(),
                MB_ICONERROR | MB_OK | MB_SETFOREGROUND,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_all_eight_languages() {
        assert_eq!(parse_lang_tag("zh-Hans"), Some(UiLang::ZhHans));
        assert_eq!(parse_lang_tag("zh-Hant"), Some(UiLang::ZhHant));
        assert_eq!(parse_lang_tag("zh-TW"), Some(UiLang::ZhHant));
        assert_eq!(parse_lang_tag("ja"), Some(UiLang::Ja));
        assert_eq!(parse_lang_tag("ko"), Some(UiLang::Ko));
        assert_eq!(parse_lang_tag("en"), Some(UiLang::En));
        assert_eq!(parse_lang_tag("es"), Some(UiLang::Es));
        assert_eq!(parse_lang_tag("ru"), Some(UiLang::Ru));
        assert_eq!(parse_lang_tag("ar"), Some(UiLang::Ar));
        assert_eq!(parse_lang_tag(""), None);
    }

    #[test]
    fn all_copies_mention_webview2_and_download_url() {
        for lang in [
            UiLang::ZhHans,
            UiLang::ZhHant,
            UiLang::Ja,
            UiLang::Ko,
            UiLang::En,
            UiLang::Es,
            UiLang::Ru,
            UiLang::Ar,
        ] {
            let copy = copy_for(lang);
            assert!(copy.title.contains("WebView2"));
            assert!(copy.missing_body.contains("WebView2"));
            assert!(copy.init_failed_body.contains("WebView2"));
            assert!(copy.open_failed_body.contains(WEBVIEW2_DOWNLOAD_URL));
        }
    }

    #[test]
    fn missing_custom_folder_reports_missing() {
        let result = query_webview2_version(Some(r"C:\__nonexistent_webview2_dir_for_test__"));
        assert_eq!(result, Err(WebView2Error::Missing));
    }

    #[test]
    fn default_runtime_query_returns_version_or_missing() {
        // On developer Windows machines with WebView2 installed this returns a version string;
        // on stripped images it cleanly returns Err(WebView2Error::Missing) without panicking.
        match query_webview2_version(None) {
            Ok(ver) => assert!(!ver.trim().is_empty()),
            Err(err) => assert_eq!(err, WebView2Error::Missing),
        }
    }

    #[test]
    fn resolve_language_prefers_saved_settings() {
        let dir = tempfile::tempdir().unwrap();
        let park_dir = dir.path().join("park");
        fs::create_dir_all(&park_dir).unwrap();
        fs::write(park_dir.join("settings.json"), r#"{"language":"ja"}"#).unwrap();
        assert_eq!(resolve_ui_language(dir.path()), UiLang::Ja);
    }
}
