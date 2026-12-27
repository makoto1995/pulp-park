use crate::state::{iso_now, ApiError, AppState};
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{get, patch, post},
    Json, Router,
};
use async_stream::stream;
use futures_core::Stream;
use park_net::Purpose;
use serde_json::{json, Value};
use std::{
    cmp::Ordering as CmpOrdering,
    convert::Infallible,
    fs,
    sync::{atomic::Ordering, Arc},
    time::Duration,
};
use tokio_util::sync::CancellationToken;
use url::Url;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/health", get(health))
        .route("/api/v1/session", get(get_session))
        .route("/api/v1/session/login", post(session_login))
        .route("/api/v1/session/logout", post(session_logout))
        .route("/api/v1/session/lock", post(session_lock))
        .route("/api/v1/session/unlock", post(session_unlock))
        .route("/api/v1/session/app-lock-pin", post(set_app_lock_pin))
        .route("/api/v1/session/activity", post(session_activity))
        .route("/api/v1/settings", get(get_settings).patch(patch_settings))
        .route("/api/v1/events", get(events_sse))
        .route("/api/v1/categories", get(list_categories).post(create_category))
        .route("/api/v1/categories/reorder", post(reorder_categories))
        .route("/api/v1/categories/{id}", patch(rename_category).delete(delete_category))
        .route("/api/v1/diagnostics", get(get_diagnostics))
        .route(
            "/api/v1/diagnostics/logs",
            get(get_diagnostics_logs).delete(clear_diagnostics_logs),
        )
        .route("/api/v1/diagnostics/export", get(export_diagnostics_report))
        .route("/api/v1/app/update-check", get(check_app_update))
        .route("/api/v1/app/open-url", post(open_external_url))
        .route("/api/v1/maintenance", get(get_maintenance))
        .route("/api/v1/maintenance/storage", get(get_storage))
        .route("/api/v1/maintenance/backups", get(list_auto_backups))
        .route(
            "/api/v1/maintenance/delete-read-downloads",
            post(delete_read_downloads),
        )
        .route("/api/v1/maintenance/clear-cache", post(clear_cache))
        .route("/api/v1/search/history/edit", post(edit_search_history))
}

async fn health(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "requestId": state.req_id(),
        "database": "ready",
        "worker": "ready",
        "runtime": "tauri-rust-native",
    }))
}

fn session_payload(state: &AppState) -> Value {
    json!({
        "sessionId": state.session_id,
        "mode": "local",
        "authenticated": true,
        "locked": state.locked.load(Ordering::Relaxed),
        "hasPin": state.has_pin(),
        "hasInstanceCredential": false,
        "csrfToken": state.csrf_token,
        "requestId": state.req_id(),
    })
}

fn with_csrf_cookie(state: &AppState, body: Value) -> Response {
    let mut res = Json(body).into_response();
    let cookie = format!("hp_csrf={}; Path=/; SameSite=Lax", state.csrf_token);
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        res.headers_mut().append(header::SET_COOKIE, val);
    }
    res
}

async fn get_session(State(state): State<Arc<AppState>>) -> Response {
    with_csrf_cookie(&state, session_payload(&state))
}

async fn session_login(State(state): State<Arc<AppState>>) -> Response {
    state.locked.store(false, Ordering::Relaxed);
    with_csrf_cookie(&state, session_payload(&state))
}

async fn session_logout(State(state): State<Arc<AppState>>) -> Response {
    with_csrf_cookie(&state, session_payload(&state))
}

async fn session_lock(State(state): State<Arc<AppState>>) -> Response {
    if state.has_pin() {
        state.locked.store(true, Ordering::Relaxed);
    }
    with_csrf_cookie(&state, session_payload(&state))
}

async fn session_unlock(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    if !state.has_pin() {
        state.locked.store(false, Ordering::Relaxed);
        return Ok(with_csrf_cookie(&state, session_payload(&state)));
    }
    let pin = body["pin"].as_str().unwrap_or("");
    let expected = fs::read_to_string(state.pin_path()).unwrap_or_default();
    if expected.trim() != state.pin_digest(pin) {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "INVALID_PIN"));
    }
    state.locked.store(false, Ordering::Relaxed);
    Ok(with_csrf_cookie(&state, session_payload(&state)))
}

async fn set_app_lock_pin(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    if state.has_pin() {
        let current = body["currentPin"].as_str().unwrap_or("");
        let expected = fs::read_to_string(state.pin_path()).unwrap_or_default();
        if expected.trim() != state.pin_digest(current) {
            return Err(ApiError::new(StatusCode::UNAUTHORIZED, "INVALID_PIN"));
        }
    }
    match body.get("pin").and_then(Value::as_str) {
        Some(pin) if !pin.is_empty() => {
            fs::write(state.pin_path(), state.pin_digest(pin))
                .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
            Ok(Json(json!({ "configured": true, "requestId": state.req_id() })))
        }
        _ => {
            let _ = fs::remove_file(state.pin_path());
            state.locked.store(false, Ordering::Relaxed);
            Ok(Json(json!({ "configured": false, "requestId": state.req_id() })))
        }
    }
}

async fn session_activity(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({ "ok": true, "requestId": state.req_id() }))
}

async fn get_settings(State(state): State<Arc<AppState>>) -> Json<Value> {
    let settings = state
        .settings
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| json!({}));
    let version = state.settings_version.load(Ordering::Relaxed);
    Json(json!({
        "settings": settings,
        "version": version,
        "requestId": state.req_id(),
    }))
}

async fn patch_settings(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let incoming = body.get("settings").unwrap_or(&body);
    let Some(patch_obj) = incoming.as_object() else {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    };
    let mut next = state
        .settings
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| json!({}));
    if let Some(obj) = next.as_object_mut() {
        for (k, v) in patch_obj {
            if matches!(k.as_str(), "requestKey" | "version" | "settings") {
                continue;
            }
            obj.insert(k.clone(), v.clone());
            if k == "ageConfirmed" {
                obj.insert("adultConfirmed".into(), v.clone());
            } else if k == "adultConfirmed" {
                obj.insert("ageConfirmed".into(), v.clone());
            }
        }
    }
    crate::state::sanitize_settings_value(&mut next);
    let block_changed = patch_obj.keys().any(|k| {
        matches!(
            k.as_str(),
            "blockedWords"
                | "blockedAuthors"
                | "blockedWorks"
                | "blockedTagAliases"
                | "blockPresets"
                | "blockedAuthorWorks"
                | "hidePreviews"
                | "filterSubscriptionsByBlockRules"
        )
    });
    let version = state
        .persist_settings(&next)
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
    let _ = state
        .store
        .save_preference("settings".into(), next.to_string());
    state.emit_event("account.updated", json!({ "settings": true }));
    if block_changed {
        state.emit_event("subscription.updated", json!({ "blockRules": true }));
    }
    Ok(Json(json!({
        "settings": next,
        "version": version,
        "requestId": state.req_id(),
    })))
}

async fn events_sse(
    State(state): State<Arc<AppState>>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let mut rx = state.events_tx.subscribe();
    let s = stream! {
        yield Ok::<Event, Infallible>(
            Event::default()
                .event("ready")
                .data(json!({ "at": iso_now() }).to_string()),
        );
        loop {
            match rx.recv().await {
                Ok(val) => {
                    let etype = val["eventType"]
                        .as_str()
                        .unwrap_or("sync.required")
                        .to_string();
                    let id = val["eventId"].as_str().unwrap_or("").to_string();
                    yield Ok(Event::default().id(id).event(etype).data(val.to_string()));
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    yield Ok(Event::default().event("sync.required").data("{}"));
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    };
    Sse::new(s).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(20))
            .text("ping"),
    )
}

async fn list_categories(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let rows = tokio::task::spawn_blocking(move || store.library_categories(None, None))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let items: Vec<Value> = rows
        .into_iter()
        .enumerate()
        .map(|(idx, c)| {
            json!({
                "id": c.id.to_string(),
                "name": c.name,
                "count": c.count,
                "sort": idx,
            })
        })
        .collect();
    Ok(Json(json!({
        "items": items,
        "requestId": state.req_id(),
    })))
}

async fn create_category(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let name = body["name"].as_str().unwrap_or("").trim().to_string();
    if name.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    }
    let store = state.store.clone();
    let name_clone = name.clone();
    let created = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        store.name_category(None, name_clone.clone())?;
        let cats = store.library_categories(None, None)?;
        let found = cats
            .into_iter()
            .rev()
            .find(|c| c.name == name_clone)
            .map(|c| json!({ "id": c.id.to_string(), "name": c.name, "count": c.count }))
            .unwrap_or_else(|| json!({ "id": "0", "name": name_clone, "count": 0 }));
        Ok(found)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_event("category.updated", created.clone());
    Ok(Json(created))
}

async fn rename_category(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let cid: i64 = id
        .parse()
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    let name = body["name"].as_str().unwrap_or("").trim().to_string();
    if name.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    }
    let store = state.store.clone();
    let name_clone = name.clone();
    tokio::task::spawn_blocking(move || store.name_category(Some(cid), name_clone))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_event("category.updated", json!({ "id": id, "name": name }));
    Ok(Json(json!({ "id": id, "name": name, "requestId": state.req_id() })))
}

async fn delete_category(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let cid: i64 = id
        .parse()
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || store.remove_category(cid))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_event("category.updated", json!({ "id": id, "deleted": true }));
    Ok(Json(json!({ "deleted": true, "requestId": state.req_id() })))
}

async fn reorder_categories(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let ids: Vec<i64> = body["ids"]
        .as_array()
        .or_else(|| body["ordered"].as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()))
                .collect()
        })
        .unwrap_or_default();
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || store.reorder_categories(ids))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "ok": true, "requestId": state.req_id() })))
}

async fn get_diagnostics(State(state): State<Arc<AppState>>) -> Json<Value> {
    let service = state.service.clone();
    let source_count = tokio::task::spawn_blocking(move || {
        service
            .plugin_registry(park_ffi::Request::new())
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v["sources"].as_array().map(|a| a.len()))
            .unwrap_or(0)
    })
    .await
    .unwrap_or(0);
    Json(json!({
        "app": "PulpPark",
        "version": env!("CARGO_PKG_VERSION"),
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "api": { "status": "ok" },
        "database": { "status": "ok", "engine": "park-storage-sqlite" },
        "worker": "ready",
        "sources": { "count": source_count },
        "downloads": { "pending": 0 },
        "logs": { "count": state.log_count() },
        "runtime": {
            "mode": "tauri-native-rust",
            "proxy": if state.proxy.is_empty() { "direct" } else { "configured" },
        },
        "sensitiveFieldsRedacted": true,
        "requestId": state.req_id(),
    }))
}

async fn get_diagnostics_logs(
    State(state): State<Arc<AppState>>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Json<Value> {
    let limit: usize = q
        .get("limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(500)
        .clamp(1, 2000);
    let items = state.snapshot_logs(limit);
    Json(json!({
        "items": items,
        "total": state.log_count(),
        "sensitiveFieldsRedacted": true,
        "requestId": state.req_id(),
    }))
}

async fn clear_diagnostics_logs(State(state): State<Arc<AppState>>) -> Json<Value> {
    state.clear_logs();
    Json(json!({ "cleared": true, "requestId": state.req_id() }))
}

async fn export_diagnostics_report(
    State(state): State<Arc<AppState>>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let format = match q.get("format").map(String::as_str) {
        Some("json") => "json",
        _ => "txt",
    };
    let strict = matches!(q.get("redactLevel").map(String::as_str), Some("strict"));
    let redact_level = if strict { "strict" } else { "standard" };

    let service = state.service.clone();
    let source_count = tokio::task::spawn_blocking(move || {
        service
            .plugin_registry(park_ffi::Request::new())
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v["sources"].as_array().map(|a| a.len()))
            .unwrap_or(0)
    })
    .await
    .unwrap_or(0);

    let mut entries = state.snapshot_logs(2000);
    if strict {
        for e in &mut entries {
            e.operation = None;
        }
    }

    let mut error_counts: std::collections::BTreeMap<(String, String), usize> =
        std::collections::BTreeMap::new();
    for e in &entries {
        if e.level == "error" || e.level == "warn" {
            let src = e.source.clone().unwrap_or_else(|| "app".into());
            let code = e.code.clone().unwrap_or_else(|| e.event.clone());
            *error_counts.entry((src, code)).or_insert(0) += 1;
        }
    }
    let error_summary: Vec<Value> = error_counts
        .iter()
        .map(|((src, code), cnt)| json!({ "source": src, "code": code, "count": cnt }))
        .collect();

    let exported_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string();
    let filename = format!("pulppark-diagnostics-{stamp}.{format}");

    let platform_val = if strict { "redacted" } else { std::env::consts::OS };
    let arch_val = if strict { "redacted" } else { std::env::consts::ARCH };
    let proxy_val = if state.proxy.is_empty() {
        "direct"
    } else {
        "configured"
    };

    let (content_type, body) = if format == "json" {
        let payload = json!({
            "schema": 1,
            "app": "PulpPark",
            "version": env!("CARGO_PKG_VERSION"),
            "runtime": "tauri-native-rust",
            "platform": platform_val,
            "arch": arch_val,
            "proxy": proxy_val,
            "sourcesCount": source_count,
            "exportedAt": exported_at,
            "redactLevel": redact_level,
            "sensitiveFieldsRedacted": true,
            "logCount": entries.len(),
            "errorSummary": error_summary,
            "logs": entries,
        });
        (
            "application/json; charset=utf-8",
            serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".into()),
        )
    } else {
        let mut out = String::with_capacity(4096);
        out.push_str("=== PulpPark Diagnostics Report ===\n");
        out.push_str(&format!("App: PulpPark v{}\n", env!("CARGO_PKG_VERSION")));
        out.push_str(&format!("Runtime: tauri-native-rust\n"));
        out.push_str(&format!("Platform: {platform_val} ({arch_val})\n"));
        out.push_str(&format!("Proxy: {proxy_val}\n"));
        out.push_str(&format!("Sources Installed: {source_count}\n"));
        out.push_str(&format!("Exported At (UTC): {exported_at}\n"));
        out.push_str(&format!("Redaction: {redact_level} (whitelist-only, no credentials/cookies/titles/paths)\n"));
        out.push_str(&format!("Entries: {}\n", entries.len()));
        if !error_counts.is_empty() {
            out.push_str("\n--- Error / Warning Summary ---\n");
            for ((src, code), cnt) in &error_counts {
                out.push_str(&format!("  {src} | {code}: {cnt}\n"));
            }
        }
        out.push_str("\n--- Runtime Events (newest first) ---\n");
        if entries.is_empty() {
            out.push_str("(no diagnostic events recorded yet)\n");
        } else {
            for e in &entries {
                out.push_str(&format!(
                    "[{}] [{}] {}",
                    e.at,
                    e.level.to_ascii_uppercase(),
                    e.event
                ));
                if let Some(src) = &e.source {
                    out.push_str(&format!(" source={src}"));
                }
                if let Some(code) = &e.code {
                    out.push_str(&format!(" code={code}"));
                }
                if let Some(st) = e.status {
                    out.push_str(&format!(" status={st}"));
                }
                if let Some(ms) = e.duration_ms {
                    out.push_str(&format!(" durationMs={ms}"));
                }
                if let Some(c) = e.count {
                    out.push_str(&format!(" count={c}"));
                }
                if let Some(op) = &e.operation {
                    out.push_str(&format!(" op=\"{op}\""));
                }
                out.push('\n');
            }
        }
        ("text/plain; charset=utf-8", out)
    };

    let mut resp = (StatusCode::OK, body).into_response();
    if let Ok(v) = HeaderValue::from_str(content_type) {
        resp.headers_mut().insert(header::CONTENT_TYPE, v);
    }
    if let Ok(v) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
        resp.headers_mut().insert(header::CONTENT_DISPOSITION, v);
    }
    if let Ok(v) = HeaderValue::from_str(&filename) {
        resp.headers_mut()
            .insert(header::HeaderName::from_static("x-export-filename"), v);
    }
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    resp
}

async fn get_maintenance(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({
        "backup": Value::Null,
        "library": Value::Null,
        "sources": Value::Null,
        "requestId": state.req_id(),
    }))
}

async fn get_storage(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let cache = state.cache_dir.to_string_lossy().into_owned();
    let backups = state
        .support_dir
        .join("automatic-backups")
        .to_string_lossy()
        .into_owned();
    let usage = tokio::task::spawn_blocking(move || store.storage_usage(cache, backups))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let dl_bytes: u64 = usage.downloads.values().sum();
    let backup_count = fs::read_dir(state.support_dir.join("automatic-backups"))
        .map(|it| it.count())
        .unwrap_or(0);
    Ok(Json(json!({
        "databaseBytes": usage.database,
        "downloadBytes": dl_bytes,
        "mediaCacheBytes": usage.media_cache + usage.home_cache,
        "backupBytes": usage.backups,
        "backupCount": backup_count,
        "requestId": state.req_id(),
    })))
}

async fn list_auto_backups(State(state): State<Arc<AppState>>) -> Json<Value> {
    let dir = state.support_dir.join("automatic-backups");
    let mut items: Vec<String> = fs::read_dir(dir)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    items.sort();
    items.reverse();
    Json(json!({ "items": items, "requestId": state.req_id() }))
}

async fn delete_read_downloads(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let count = tokio::task::spawn_blocking(move || store.delete_read_downloads())
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "count": count, "requestId": state.req_id() })))
}

async fn clear_cache(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let cache = state.cache_dir.to_string_lossy().into_owned();
    tokio::task::spawn_blocking(move || {
        let _ = store.clear_storage_cache(cache.clone(), true);
        let _ = store.clear_storage_cache(cache, false);
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
    Ok(Json(json!({ "cleared": true, "requestId": state.req_id() })))
}

async fn edit_search_history(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let action = body["action"].as_str().unwrap_or("");
    let keyword = body["keyword"].as_str().unwrap_or("").trim().to_string();
    let scope: Vec<String> = body["scope"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let store = state.store.clone();
    let edit = match action {
        "add" | "remember" if !keyword.is_empty() => {
            Some(park_ffi::KeywordHistoryEdit::Remember { term: keyword })
        }
        "remove" if !keyword.is_empty() => {
            Some(park_ffi::KeywordHistoryEdit::Remove { term: keyword })
        }
        "clear" => Some(park_ffi::KeywordHistoryEdit::Clear),
        _ => None,
    };
    if let Some(op) = edit {
        let _ = tokio::task::spawn_blocking(move || store.keyword_history(scope, op)).await;
    }
    Json(json!({ "ok": true, "requestId": state.req_id() }))
}

const OFFICIAL_REPO_SLUG: &str = "makoto1995/pulp-park";
const OFFICIAL_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/makoto1995/pulp-park/releases/latest";
const OFFICIAL_RELEASE_TAG_PREFIX: &str =
    "https://github.com/makoto1995/pulp-park/releases/tag/";
const OFFICIAL_DOWNLOAD_PREFIX: &str =
    "https://github.com/makoto1995/pulp-park/releases/download/";

#[derive(Debug, PartialEq, Eq)]
struct ParsedSemver {
    major: u64,
    minor: u64,
    patch: u64,
    pre: Option<String>,
}

fn parse_semver(raw: &str) -> Option<ParsedSemver> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let without_build = trimmed.split('+').next()?.trim();
    if without_build.is_empty() {
        return None;
    }
    let (core, pre) = match without_build.split_once('-') {
        Some((c, p)) if !p.is_empty() => (c, Some(p.to_ascii_lowercase())),
        _ => (without_build, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    let patch = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    if parts.next().is_some() {
        return None;
    }
    Some(ParsedSemver {
        major,
        minor,
        patch,
        pre,
    })
}

fn split_alnum_suffix(seg: &str) -> (&str, Option<u64>) {
    let idx = seg
        .rfind(|c: char| !c.is_ascii_digit())
        .map(|i| i + 1)
        .unwrap_or(0);
    if idx < seg.len() {
        if let Ok(n) = seg[idx..].parse::<u64>() {
            return (&seg[..idx], Some(n));
        }
    }
    (seg, None)
}

fn compare_prerelease(a: &str, b: &str) -> CmpOrdering {
    let mut it_a = a.split('.');
    let mut it_b = b.split('.');
    loop {
        match (it_a.next(), it_b.next()) {
            (None, None) => return CmpOrdering::Equal,
            (None, Some(_)) => return CmpOrdering::Less,
            (Some(_), None) => return CmpOrdering::Greater,
            (Some(sa), Some(sb)) => {
                let ord = match (sa.parse::<u64>(), sb.parse::<u64>()) {
                    (Ok(na), Ok(nb)) => na.cmp(&nb),
                    _ => {
                        let (pa, na) = split_alnum_suffix(sa);
                        let (pb, nb) = split_alnum_suffix(sb);
                        if pa == pb {
                            match (na, nb) {
                                (Some(x), Some(y)) => x.cmp(&y),
                                _ => sa.cmp(sb),
                            }
                        } else {
                            sa.cmp(sb)
                        }
                    }
                };
                if ord != CmpOrdering::Equal {
                    return ord;
                }
            }
        }
    }
}

fn compare_semver(current: &str, latest: &str) -> Option<CmpOrdering> {
    let a = parse_semver(current)?;
    let b = parse_semver(latest)?;
    let core_cmp = (a.major, a.minor, a.patch).cmp(&(b.major, b.minor, b.patch));
    if core_cmp != CmpOrdering::Equal {
        return Some(core_cmp);
    }
    Some(match (&a.pre, &b.pre) {
        (None, None) => CmpOrdering::Equal,
        (None, Some(_)) => CmpOrdering::Greater,
        (Some(_), None) => CmpOrdering::Less,
        (Some(pa), Some(pb)) => compare_prerelease(pa, pb),
    })
}

fn extract_release_notes(body: &str, prefer_zh: bool) -> String {
    let normalized = body.replace("\r\n", "\n");
    let mut zh_lines = Vec::new();
    let mut en_lines = Vec::new();
    let mut section: Option<&str> = None;
    for line in normalized.lines() {
        let t = line.trim();
        if t == "## 中文" {
            section = Some("zh");
            continue;
        }
        if t == "## English" {
            section = Some("en");
            continue;
        }
        if t.starts_with("## ") {
            section = None;
            continue;
        }
        match section {
            Some("zh") => zh_lines.push(line),
            Some("en") => en_lines.push(line),
            _ => {}
        }
    }
    let chosen = if prefer_zh && !zh_lines.is_empty() {
        zh_lines.join("\n").trim().to_string()
    } else if !en_lines.is_empty() {
        en_lines.join("\n").trim().to_string()
    } else if !zh_lines.is_empty() {
        zh_lines.join("\n").trim().to_string()
    } else {
        normalized.trim().to_string()
    };
    chosen.chars().take(4096).collect()
}

fn select_platform_asset(assets: &[Value], os: &str, arch: &str) -> Option<Value> {
    let valid: Vec<(&str, &str, u64)> = assets
        .iter()
        .filter_map(|a| {
            let name = a["name"].as_str()?;
            let url = a["browser_download_url"].as_str()?;
            if !url.starts_with(OFFICIAL_DOWNLOAD_PREFIX) {
                return None;
            }
            let size = a["size"].as_u64().unwrap_or(0);
            Some((name, url, size))
        })
        .collect();

    let find_by = |pred: &dyn Fn(&str) -> bool| -> Option<(&str, &str, u64)> {
        valid.iter().copied().find(|(name, _, _)| pred(name))
    };

    let chosen = match os {
        "windows" => find_by(&|n| n.ends_with("-windows-x64.exe"))
            .or_else(|| find_by(&|n| n.to_ascii_lowercase().ends_with(".exe"))),
        "linux" => find_by(&|n| n.ends_with("-linux-x86_64.AppImage"))
            .or_else(|| find_by(&|n| n.to_ascii_lowercase().ends_with(".appimage"))),
        "android" => {
            if arch == "aarch64" {
                find_by(&|n| n.ends_with("-android-arm64-v8a.apk"))
                    .or_else(|| find_by(&|n| n.ends_with("-android-universal.apk")))
                    .or_else(|| find_by(&|n| n.to_ascii_lowercase().ends_with(".apk")))
            } else {
                find_by(&|n| n.ends_with("-android-universal.apk"))
                    .or_else(|| find_by(&|n| n.to_ascii_lowercase().ends_with(".apk")))
            }
        }
        "ios" => find_by(&|n| n.ends_with("-ios-arm64-unsigned.ipa"))
            .or_else(|| find_by(&|n| n.to_ascii_lowercase().ends_with(".ipa"))),
        _ => None,
    }?;

    let sha_name = format!("{}.sha256", chosen.0);
    let sha_url = valid
        .iter()
        .find(|(n, _, _)| *n == sha_name)
        .map(|(_, u, _)| *u);

    Some(json!({
        "name": chosen.0,
        "size": chosen.2,
        "downloadUrl": chosen.1,
        "sha256Url": sha_url,
    }))
}

const UPDATE_CHECK_SUCCESS_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const UPDATE_CHECK_ERROR_BACKOFF: Duration = Duration::from_secs(30 * 60);

struct UpdateCheckCache {
    release: Option<(std::time::Instant, Value)>,
    last_error: Option<(std::time::Instant, StatusCode, &'static str)>,
}

fn update_check_cache() -> &'static std::sync::Mutex<UpdateCheckCache> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<UpdateCheckCache>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| {
        std::sync::Mutex::new(UpdateCheckCache {
            release: None,
            last_error: None,
        })
    })
}

fn build_update_response(
    state: &AppState,
    release: &Value,
    current_version: &str,
    prefer_zh: bool,
) -> Result<Value, ApiError> {
    let tag_name = release["tag_name"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_GATEWAY, "PARSE"))?;
    let html_url = release["html_url"]
        .as_str()
        .map(str::trim)
        .unwrap_or("");
    let expected_url = format!("{OFFICIAL_RELEASE_TAG_PREFIX}{tag_name}");
    if html_url != expected_url {
        return Err(ApiError::new(StatusCode::BAD_GATEWAY, "PARSE"));
    }

    let latest_version = tag_name.trim_start_matches(['v', 'V']).to_string();
    let cmp = compare_semver(current_version, &latest_version)
        .ok_or_else(|| ApiError::new(StatusCode::BAD_GATEWAY, "PARSE"))?;
    let (status_str, has_update, is_rollback) = match cmp {
        CmpOrdering::Less => ("update_available", true, false),
        CmpOrdering::Equal => ("up_to_date", false, false),
        CmpOrdering::Greater => ("rollback", true, true),
    };

    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    let assets = release["assets"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let asset = select_platform_asset(assets, os, arch);
    let body_text = release["body"].as_str().unwrap_or("");
    let notes = extract_release_notes(body_text, prefer_zh);
    let title = release["name"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("PulpPark {tag_name}"));

    Ok(json!({
        "repo": OFFICIAL_REPO_SLUG,
        "currentVersion": current_version,
        "latestVersion": latest_version,
        "tagName": tag_name,
        "title": title,
        "status": status_str,
        "hasUpdate": has_update,
        "isRollback": is_rollback,
        "publishedAt": release["published_at"].as_str(),
        "releaseUrl": html_url,
        "asset": asset,
        "notes": notes,
        "platform": os,
        "arch": arch,
        "checkedAt": iso_now(),
        "requestId": state.req_id(),
    }))
}

async fn check_app_update(
    State(state): State<Arc<AppState>>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let force = q
        .get("force")
        .or_else(|| q.get("manual"))
        .is_some_and(|v| matches!(v.as_str(), "1" | "true" | "yes"));
    let lang = q
        .get("lang")
        .cloned()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            state
                .settings
                .read()
                .ok()
                .and_then(|s| s["language"].as_str().filter(|v| !v.is_empty()).map(str::to_string))
        })
        .unwrap_or_else(|| "zh-Hans".to_string());
    let prefer_zh = lang.to_ascii_lowercase().starts_with("zh");

    if !force {
        let cached = update_check_cache().lock().ok().map(|guard| {
            let now = std::time::Instant::now();
            if let Some((at, ref rel)) = guard.release {
                if now.saturating_duration_since(at) < UPDATE_CHECK_SUCCESS_TTL {
                    return Some(Ok(rel.clone()));
                }
            }
            if let Some((at, status, code)) = guard.last_error {
                if now.saturating_duration_since(at) < UPDATE_CHECK_ERROR_BACKOFF {
                    return Some(Err((status, code)));
                }
            }
            None
        }).flatten();
        if let Some(hit) = cached {
            return match hit {
                Ok(rel) => Ok(Json(build_update_response(&state, &rel, &current_version, prefer_zh)?)),
                Err((status, code)) => Err(ApiError::new(status, code)),
            };
        }
    }

    let session = state
        .sessions
        .partition("__app_update__", Purpose::ExternalImage)
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
    let url = Url::parse(OFFICIAL_LATEST_RELEASE_API)
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;

    let mut headers = HeaderMap::new();
    headers.insert(
        header::ACCEPT,
        HeaderValue::from_static("application/vnd.github+json"),
    );
    if let Ok(ua) = HeaderValue::from_str(&format!("PulpPark/{current_version}")) {
        headers.insert(header::USER_AGENT, ua);
    }

    let req = park_net::Request {
        url,
        method: Method::GET,
        headers,
        body: None,
        connect_address: None,
        follow_redirects: true,
    };
    let cancel = CancellationToken::new();
    let resp = state
        .transport
        .execute(&session, &[], req, 512 * 1024, Duration::from_secs(12), &cancel)
        .await
        .map_err(|_| {
            if let Ok(mut cache) = update_check_cache().lock() {
                cache.last_error = Some((std::time::Instant::now(), StatusCode::BAD_GATEWAY, "NETWORK"));
            }
            state.log("warn", "app.update_check", None, Some("NETWORK"), None);
            ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK")
        })?;

    if !resp.status.is_success() {
        let status_code = resp.status.as_u16();
        let code = if status_code == 403 || status_code == 429 {
            "RATE_LIMITED"
        } else if status_code == 404 {
            "NOT_FOUND"
        } else {
            "UNAVAILABLE"
        };
        let http_status = if status_code == 403 || status_code == 429 {
            StatusCode::TOO_MANY_REQUESTS
        } else {
            StatusCode::BAD_GATEWAY
        };
        if let Ok(mut cache) = update_check_cache().lock() {
            cache.last_error = Some((std::time::Instant::now(), http_status, code));
        }
        state.log(
            "warn",
            "app.update_check",
            None,
            Some(code),
            Some(status_code),
        );
        return Err(ApiError::new(http_status, code));
    }

    let release: Value = serde_json::from_slice(&resp.body)
        .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "PARSE"))?;
    let payload = build_update_response(&state, &release, &current_version, prefer_zh)?;
    if let Ok(mut cache) = update_check_cache().lock() {
        cache.release = Some((std::time::Instant::now(), release));
        cache.last_error = None;
    }

    state.log("info", "app.update_check", None, None, Some(200));
    Ok(Json(payload))
}

fn is_allowed_external_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 8192 || trimmed.chars().any(char::is_control) {
        return false;
    }
    let Ok(parsed) = Url::parse(trimmed) else {
        return false;
    };
    if !matches!(parsed.scheme(), "https" | "http")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return false;
    }
    match parsed.host() {
        Some(url::Host::Domain(domain)) => {
            let lower = domain.trim_end_matches('.').to_ascii_lowercase();
            lower.contains('.')
                && !lower.eq("localhost")
                && !lower.ends_with(".localhost")
                && !lower.ends_with(".local")
        }
        Some(url::Host::Ipv4(ip)) => park_net::public_address(ip.into()),
        Some(url::Host::Ipv6(ip)) => park_net::public_address(ip.into()),
        None => false,
    }
}

#[cfg_attr(any(target_os = "android", target_os = "ios"), allow(dead_code))]
fn normalize_https_origin_referer(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.contains('\0')
        || trimmed.contains('\r')
        || trimmed.contains('\n')
        || !is_allowed_external_url(trimmed)
    {
        return None;
    }
    let parsed = Url::parse(trimmed).ok()?;
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let host = parsed.host_str()?;
    Some(match parsed.port() {
        Some(p) if p != 443 => format!("https://{host}:{p}/"),
        _ => format!("https://{host}/"),
    })
}

#[cfg(target_os = "windows")]
fn open_windows_external_webview_with_referer(
    state: &AppState,
    url: &str,
    referer: &str,
) -> bool {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment2, ICoreWebView2_2,
    };
    use windows_core::{Interface, HSTRING};

    let Some(app) = state.tauri_handle.read().ok().and_then(|g| g.clone()) else {
        return false;
    };
    let Ok(blank) = Url::parse("about:blank") else {
        return false;
    };
    let label = format!("ext-link-{}", &crate::state::random_hex(6));
    let title = Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| format!("PulpPark · {h}")))
        .unwrap_or_else(|| "PulpPark".to_string());
    let profile_dir = state.cache_dir.join("external-link-profile");
    let _ = fs::create_dir_all(&profile_dir);

    let Ok(win) = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(blank))
        .title(title)
        .inner_size(1120.0, 820.0)
        .center()
        .resizable(true)
        .focused(true)
        .data_directory(profile_dir)
        .on_new_window(|target, _features| {
            let scheme = target.scheme();
            if matches!(scheme, "https" | "http" | "about") || target.as_str().is_empty() {
                tauri::webview::NewWindowResponse::Allow
            } else {
                tauri::webview::NewWindowResponse::Deny
            }
        })
        .build()
    else {
        return false;
    };

    let url_s = url.to_string();
    let header_s = format!("Referer: {referer}\r\n");
    let nav_ok = win
        .with_webview(move |wv| unsafe {
            let ctrl = wv.controller();
            let env = wv.environment();
            let Ok(core) = ctrl.CoreWebView2() else {
                return;
            };
            let Ok(core2) = core.cast::<ICoreWebView2_2>() else {
                let _ = core.Navigate(&HSTRING::from(&url_s));
                return;
            };
            let Ok(env2) = env.cast::<ICoreWebView2Environment2>() else {
                let _ = core.Navigate(&HSTRING::from(&url_s));
                return;
            };
            let uri_h = HSTRING::from(&url_s);
            let method_h = HSTRING::from("GET");
            let headers_h = HSTRING::from(&header_s);
            if let Ok(req) = env2.CreateWebResourceRequest(&uri_h, &method_h, None, &headers_h) {
                let _ = core2.NavigateWithWebResourceRequest(&req);
            } else {
                let _ = core.Navigate(&uri_h);
            }
        })
        .is_ok();
    if !nav_ok {
        let _ = win.close();
    }
    nav_ok
}

async fn open_external_url(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let url = body["url"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.contains('\0') && is_allowed_external_url(s))
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_string();
    let referer = body["referer"]
        .as_str()
        .and_then(normalize_https_origin_referer);

    #[cfg(target_os = "windows")]
    {
        if let Some(ref ref_origin) = referer {
            if open_windows_external_webview_with_referer(&state, &url, ref_origin) {
                return Ok(Json(json!({ "opened": true, "requestId": state.req_id() })));
            }
        }
        use std::iter;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let verb: Vec<u16> = "open".encode_utf16().chain(iter::once(0)).collect();
        let target: Vec<u16> = url.encode_utf16().chain(iter::once(0)).collect();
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
        if rc <= 32 {
            return Err(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"));
        }
        Ok(Json(json!({ "opened": true, "requestId": state.req_id() })))
    }
    #[cfg(target_os = "linux")]
    {
        let _ = referer;
        std::process::Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
        Ok(Json(json!({ "opened": true, "requestId": state.req_id() })))
    }
    #[cfg(target_os = "macos")]
    {
        let _ = referer;
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
        Ok(Json(json!({ "opened": true, "requestId": state.req_id() })))
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (&state, &url, &referer);
        Err(ApiError::new(StatusCode::BAD_REQUEST, "UNSUPPORTED"))
    }
}

#[cfg(test)]
mod update_check_tests {
    use super::*;

    #[test]
    fn semver_ordering_handles_rc_and_stable() {
        assert_eq!(compare_semver("1.0.0-rc4", "1.0.0-rc5"), Some(CmpOrdering::Less));
        assert_eq!(compare_semver("1.0.0-rc5", "1.0.0"), Some(CmpOrdering::Less));
        assert_eq!(compare_semver("1.0.0+100006", "1.0.0"), Some(CmpOrdering::Equal));
        assert_eq!(compare_semver("1.0.1", "1.0.0"), Some(CmpOrdering::Greater));
        assert_eq!(compare_semver("1.0.0-rc2", "1.0.0-rc10"), Some(CmpOrdering::Less));
    }

    #[test]
    fn release_notes_split_by_language() {
        let body = "## 中文\n\n### 修复\n- 修好了\n\n## English\n\n### Fixes\n- Fixed it\n";
        assert!(extract_release_notes(body, true).contains("修好了"));
        assert!(!extract_release_notes(body, true).contains("Fixed it"));
        assert!(extract_release_notes(body, false).contains("Fixed it"));
        assert!(!extract_release_notes(body, false).contains("修好了"));
    }
}
