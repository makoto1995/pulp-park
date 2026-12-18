use axum::{
    http::{header, HeaderValue, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use park_ffi::BundledScripts;

include!(concat!(env!("OUT_DIR"), "/embedded_assets.rs"));

pub struct EmbeddedBundledScripts;

impl BundledScripts for EmbeddedBundledScripts {
    fn asset(&self, name: String) -> Option<Vec<u8>> {
        BUNDLED_SOURCES
            .iter()
            .find(|(file, _)| *file == name)
            .map(|(_, bytes)| bytes.to_vec())
    }
}

pub fn content_type_for(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "webmanifest" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn find_asset(rel: &str) -> Option<&'static [u8]> {
    WEB_DIST
        .iter()
        .find(|(name, _)| *name == rel)
        .map(|(_, bytes)| *bytes)
}

pub async fn serve_spa(uri: Uri) -> Response {
    let raw = uri.path().trim_start_matches('/');
    if !raw.is_empty() && !raw.starts_with("api/") {
        if let Some(bytes) = find_asset(raw) {
            let mut res = (StatusCode::OK, bytes).into_response();
            res.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static(content_type_for(raw)),
            );
            let cache = if raw.starts_with("assets/") {
                "public, max-age=31536000, immutable"
            } else if raw == "index.html" || raw == "sw.js" {
                "no-store, no-cache, must-revalidate"
            } else {
                "no-cache"
            };
            res.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
            return res;
        }
        // Never fall back to index.html for missing versioned JS/CSS/media assets.
        if raw.starts_with("assets/") {
            return (StatusCode::NOT_FOUND, "Asset not found").into_response();
        }
    }
    if raw.starts_with("api/") {
        return (
            StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": { "code": "NOT_FOUND" } })),
        )
            .into_response();
    }
    if let Some(index) = find_asset("index.html") {
        let mut res = (StatusCode::OK, index).into_response();
        res.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        );
        res.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store, no-cache, must-revalidate"),
        );
        return res;
    }
    (StatusCode::NOT_FOUND, "Frontend dist not embedded").into_response()
}
