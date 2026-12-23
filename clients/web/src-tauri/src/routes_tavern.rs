use crate::state::{ms_to_iso, ApiError, AppState};
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{
        sse::{Event, Sse},
        IntoResponse, Response,
    },
    routing::{delete, get, post},
    Json, Router,
};
use base64::Engine as _;
use futures_core::Stream;
use park_ffi::{Request, TavernOutput};
use serde_json::{json, Value};
use std::{collections::HashMap, convert::Infallible, sync::Arc};
use tokio::sync::mpsc;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/v1/tavern/assets", get(list_tavern_assets))
        .route(
            "/api/v1/tavern/assets/{assetId}",
            get(get_tavern_asset)
                .post(update_tavern_asset)
                .delete(delete_tavern_asset),
        )
        .route(
            "/api/v1/tavern/assets/{assetId}/download",
            get(download_tavern_asset),
        )
        .route(
            "/api/v1/tavern/assets/{assetId}/revisions",
            get(get_tavern_revisions),
        )
        .route(
            "/api/v1/tavern/assets/{assetId}/conversations",
            get(list_tavern_conversations).post(save_tavern_conversation),
        )
        .route(
            "/api/v1/tavern/assets/{assetId}/conversations/{conversationId}",
            delete(delete_tavern_conversation),
        )
        .route(
            "/api/v1/tavern/source/{source}/{workId}",
            get(acquire_tavern_source).post(save_tavern_source),
        )
        .route(
            "/api/v1/tavern/source/{source}/{workId}/download",
            get(download_tavern_source),
        )
        .route("/api/v1/tavern/import", post(import_tavern))
        .route("/api/v1/tavern/connections/models", post(tavern_models))
        .route("/api/v1/tavern/generate", post(tavern_generate))
        .route("/api/v1/tavern/preview-lore", post(tavern_preview_lore))
        .route("/api/v1/game-downloads", get(list_game_downloads))
        .route("/api/v1/game-downloads/{id}/cancel", post(cancel_game_download))
        .route("/api/v1/game-downloads/{id}", delete(delete_game_download))
        .route("/api/v1/author-playlists/collect", post(author_playlists_stub))
        .route("/api/v1/author-playlists/select", post(author_playlists_stub))
        .route("/api/v1/author-playlists", get(author_playlists_list))
}

fn sanitize_filename(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

fn ascii_fallback_name(raw: &str, ext: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '_' || c == '.');
    if trimmed.is_empty() {
        format!("character-card.{ext}")
    } else {
        format!("{trimmed}.{ext}")
    }
}

fn percent_encode_filename(name: &str) -> String {
    let mut out = String::with_capacity(name.len() * 2);
    for b in name.as_bytes() {
        let ok = b.is_ascii_alphanumeric() || matches!(*b, b'-' | b'_' | b'.' | b'~');
        if ok {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn extract_card_name(data: &Value, fallback: &str) -> String {
    data.get("data")
        .and_then(|v| v.get("name"))
        .and_then(Value::as_str)
        .or_else(|| data.get("name").and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback)
        .to_string()
}

fn extract_character_book(data: &Value) -> Option<&Value> {
    let card = data.get("data").filter(|v| v.is_object()).unwrap_or(data);
    card.get("character_book").filter(|v| v.is_object())
}

fn build_download_response(
    kind: &str,
    orig_format: &str,
    data: &Value,
    original_bytes: &[u8],
    requested_format: Option<&str>,
    fallback_name: &str,
) -> Result<Response, ApiError> {
    let req_fmt = requested_format.unwrap_or("").trim().to_ascii_lowercase();
    let (bytes, mime, ext, stem_suffix) = if req_fmt == "lorebook" {
        let book = if kind == "lorebook" {
            data
        } else {
            extract_character_book(data)
                .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?
        };
        let pretty = serde_json::to_vec_pretty(book)
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
        (pretty, "application/json; charset=utf-8", "json", "-lorebook")
    } else if req_fmt == "json" || orig_format != "png" || original_bytes.is_empty() {
        let pretty = serde_json::to_vec_pretty(data)
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
        (pretty, "application/json; charset=utf-8", "json", "")
    } else {
        (original_bytes.to_vec(), "image/png", "png", "")
    };

    let base_name = sanitize_filename(&extract_card_name(data, fallback_name), fallback_name);
    let full_name = format!("{base_name}{stem_suffix}.{ext}");
    let ascii_name = ascii_fallback_name(&format!("{base_name}{stem_suffix}"), ext);
    let encoded_name = percent_encode_filename(&full_name);

    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    if let Ok(cd) = HeaderValue::from_str(&format!(
        "attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{encoded_name}"
    )) {
        headers.insert(header::CONTENT_DISPOSITION, cd);
    }
    Ok((StatusCode::OK, headers, bytes).into_response())
}

async fn list_tavern_assets(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let entries = tokio::task::spawn_blocking(move || store.tavern_catalog())
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let items: Vec<Value> = entries
        .into_iter()
        .map(|e| {
            json!({
                "assetId": e.id,
                "id": e.id,
                "kind": e.kind,
                "title": e.title,
                "name": e.title,
                "pinned": e.pinned,
                "updatedAt": ms_to_iso(e.updated_ms),
                "parentId": e.parent_id,
                "version": 1,
            })
        })
        .collect();
    Ok(Json(json!({ "items": items, "requestId": state.req_id() })))
}

async fn get_tavern_asset(
    State(state): State<Arc<AppState>>,
    Path(asset_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let aid = asset_id.clone();
    let saved = tokio::task::spawn_blocking(move || store.export_saved_tavern_asset(&aid))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    if let Some((kind, format, card_json, original_bytes)) = saved {
        let data: Value = serde_json::from_str(&card_json).unwrap_or_else(|_| json!({}));
        let original_png = if format == "png" && !original_bytes.is_empty() {
            Some(base64::engine::general_purpose::STANDARD.encode(&original_bytes))
        } else {
            None
        };
        let portrait = original_png
            .as_ref()
            .map(|b64| format!("data:image/png;base64,{b64}"));
        let mut out = json!({
            "assetId": asset_id,
            "id": asset_id,
            "kind": kind,
            "format": format,
            "data": data,
            "content": data,
            "portrait": portrait,
            "version": 1,
            "requestId": state.req_id(),
        });
        if let Some(png) = original_png {
            out["originalPng"] = json!(png);
        }
        return Ok(Json(out));
    }
    let store = state.store.clone();
    let aid = asset_id.clone();
    let editor = tokio::task::spawn_blocking(move || {
        store.tavern_editor(Some(aid), "card".into(), false)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let content: Value = serde_json::from_str(&editor.content).unwrap_or_else(|_| json!({}));
    let original_png = editor
        .portrait
        .map(|b| base64::engine::general_purpose::STANDARD.encode(b));
    let portrait = original_png
        .as_ref()
        .map(|b64| format!("data:image/png;base64,{b64}"));
    let mut out = json!({
        "assetId": asset_id,
        "id": asset_id,
        "kind": "character",
        "format": if original_png.is_some() { "png" } else { "json" },
        "data": content,
        "content": content,
        "portrait": portrait,
        "version": 1,
        "requestId": state.req_id(),
    });
    if let Some(png) = original_png {
        out["originalPng"] = json!(png);
    }
    Ok(Json(out))
}

async fn download_tavern_asset(
    State(state): State<Arc<AppState>>,
    Path(asset_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let store = state.store.clone();
    let aid = asset_id.clone();
    let saved = tokio::task::spawn_blocking(move || store.export_saved_tavern_asset(&aid))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
    let (kind, format, card_json, original_bytes) = saved;
    let data: Value = serde_json::from_str(&card_json).unwrap_or_else(|_| json!({}));
    build_download_response(
        &kind,
        &format,
        &data,
        &original_bytes,
        query.get("format").map(String::as_str),
        &asset_id,
    )
}

async fn get_tavern_revisions(
    State(state): State<Arc<AppState>>,
    Path(asset_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let revs = tokio::task::spawn_blocking(move || store.tavern_text_revisions(asset_id))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let items: Vec<Value> = revs
        .into_iter()
        .map(|r| {
            json!({
                "savedAt": ms_to_iso(r.saved_at),
                "content": serde_json::from_str::<Value>(&r.content).unwrap_or_else(|_| json!(r.content)),
            })
        })
        .collect();
    Ok(Json(json!({ "items": items, "requestId": state.req_id() })))
}

async fn update_tavern_asset(
    State(state): State<Arc<AppState>>,
    Path(asset_id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let aid = asset_id.clone();
    if let Some(pinned) = body.get("pinned").and_then(Value::as_bool) {
        tokio::task::spawn_blocking(move || store.pin_tavern_resource(aid, pinned))
            .await
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    } else if let Some(content) = body.get("content") {
        let text = content.to_string();
        tokio::task::spawn_blocking(move || {
            store.save_tavern_card(Some(aid.clone()), "card".into(), aid, text, false)
        })
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    }
    Ok(Json(json!({
        "assetId": asset_id,
        "saved": true,
        "version": 2,
        "requestId": state.req_id(),
    })))
}

async fn delete_tavern_asset(
    State(state): State<Arc<AppState>>,
    Path(asset_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || store.delete_tavern_resource(asset_id))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "deleted": true, "requestId": state.req_id() })))
}

async fn acquire_tavern_source(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let summary = st
            .get_cached_work(&source, &work_id)
            .unwrap_or_else(|| json!({ "id": work_id, "title": work_id }))
            .to_string();
        let res = st
            .service
            .tavern_resource(st.store.clone(), source.clone(), work_id.clone(), summary, Request::new())
            .map_err(ApiError::from)?;
        let data = serde_json::from_str::<Value>(&res.content()).unwrap_or_else(|_| json!({}));
        let format = res.format();
        let orig_bytes = res.original_bytes();
        let mut payload = json!({
            "source": source,
            "workId": work_id,
            "kind": res.kind(),
            "format": format,
            "saved": res.saved(),
            "data": data,
            "content": data,
            "summary": serde_json::from_str::<Value>(&res.summary()).unwrap_or_else(|_| json!({})),
            "requestId": st.req_id(),
        });
        if format == "png" && !orig_bytes.is_empty() {
            payload["originalPng"] =
                json!(base64::engine::general_purpose::STANDARD.encode(orig_bytes));
        }
        Ok(payload)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn download_tavern_source(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let st = state.clone();
    let wid = work_id.clone();
    let req_fmt = query.get("format").cloned();
    tokio::task::spawn_blocking(move || -> Result<Response, ApiError> {
        let summary = st
            .get_cached_work(&source, &wid)
            .unwrap_or_else(|| json!({ "id": wid, "title": wid }))
            .to_string();
        let res = st
            .service
            .tavern_resource(st.store.clone(), source, wid.clone(), summary, Request::new())
            .map_err(ApiError::from)?;
        let data = serde_json::from_str::<Value>(&res.content()).unwrap_or_else(|_| json!({}));
        build_download_response(
            &res.kind(),
            &res.format(),
            &data,
            res.original_bytes(),
            req_fmt.as_deref(),
            &wid,
        )
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?
}

async fn save_tavern_source(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let summary = st
            .get_cached_work(&source, &work_id)
            .unwrap_or_else(|| json!({ "id": work_id, "title": work_id }))
            .to_string();
        let res = st
            .service
            .tavern_resource(st.store.clone(), source, work_id, summary, Request::new())
            .map_err(ApiError::from)?;
        let id = res.save(st.store.clone())?;
        Ok(json!({
            "assetId": id,
            "saved": true,
            "kind": res.kind(),
            "format": res.format(),
            "content": serde_json::from_str::<Value>(&res.content()).unwrap_or_else(|_| json!({})),
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn import_tavern(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let raw_bytes = if let Some(b64) = body["bytesBase64"]
        .as_str()
        .or_else(|| body["dataBase64"].as_str())
    {
        base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
    } else if let Some(content) = body.get("content") {
        content.to_string().into_bytes()
    } else {
        body.to_string().into_bytes()
    };
    let kind = body["kind"].as_str().unwrap_or("card").to_string();
    let store = state.store.clone();
    let asset_id = tokio::task::spawn_blocking(move || -> Result<String, ApiError> {
        if kind == "worldbook" || kind == "lorebook" {
            Ok(store.import_tavern_book(raw_bytes)?)
        } else {
            Ok(store.import_tavern_card(raw_bytes)?)
        }
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({
        "assetId": asset_id,
        "id": asset_id,
        "imported": true,
        "requestId": state.req_id(),
    })))
}

async fn list_tavern_conversations(
    State(state): State<Arc<AppState>>,
    Path(_asset_id): Path<String>,
) -> Json<Value> {
    Json(json!({ "items": [], "requestId": state.req_id() }))
}

async fn save_tavern_conversation(
    State(state): State<Arc<AppState>>,
    Path(asset_id): Path<String>,
    Json(body): Json<Value>,
) -> Json<Value> {
    Json(json!({
        "assetId": asset_id,
        "conversationId": body["conversationId"].as_str().unwrap_or("default"),
        "saved": true,
        "requestId": state.req_id(),
    }))
}

async fn delete_tavern_conversation(
    State(state): State<Arc<AppState>>,
    Path((_asset_id, conversation_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || store.delete_tavern_session(conversation_id))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "deleted": true, "requestId": state.req_id() })))
}

async fn tavern_models(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let base = body["endpoint"]
        .as_str()
        .or_else(|| body["baseUrl"].as_str())
        .unwrap_or("")
        .to_string();
    let api_key = body["apiKey"].as_str().unwrap_or("").to_string();
    let svc = state.service.clone();
    let models = tokio::task::spawn_blocking(move || {
        svc.tavern_models(base, api_key, Request::new())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "items": models, "requestId": state.req_id() })))
}

struct ChannelTavernOutput(mpsc::UnboundedSender<String>);

impl TavernOutput for ChannelTavernOutput {
    fn delta(&self, text: String) {
        let _ = self.0.send(text);
    }
}

async fn tavern_generate(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let base = body["endpoint"]
        .as_str()
        .or_else(|| body["baseUrl"].as_str())
        .unwrap_or("")
        .to_string();
    let model = body["model"].as_str().unwrap_or("").to_string();
    let api_key = body["apiKey"].as_str().unwrap_or("").to_string();
    let messages = body
        .get("messages")
        .cloned()
        .unwrap_or_else(|| json!([]))
        .to_string();
    let temperature = body["temperature"].as_f64().unwrap_or(0.8);
    let max_tokens = body["maxTokens"].as_u64().unwrap_or(1024) as u32;

    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let svc = state.service.clone();
    tokio::task::spawn_blocking(move || {
        let _ = svc.generate_tavern(
            base,
            model,
            api_key,
            messages,
            temperature,
            max_tokens,
            Request::new(),
            Box::new(ChannelTavernOutput(tx)),
        );
    });

    let s = async_stream::stream! {
        while let Some(chunk) = rx.recv().await {
            yield Ok::<Event, Infallible>(
                Event::default()
                    .event("delta")
                    .data(json!({ "delta": chunk }).to_string()),
            );
        }
        yield Ok(Event::default().event("done").data("{}"));
    };
    Sse::new(s)
}

async fn tavern_preview_lore(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let content = body
        .get("content")
        .map(|v| v.to_string())
        .unwrap_or_else(|| "{}".into());
    let sample = body["sample"].as_str().unwrap_or("").to_string();
    let res = tokio::task::spawn_blocking(move || park_ffi::preview_tavern_book(content, sample))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let parsed: Value = serde_json::from_str(&res).unwrap_or_else(|_| json!([]));
    Ok(Json(json!({ "items": parsed, "requestId": state.req_id() })))
}

async fn list_game_downloads(State(state): State<Arc<AppState>>) -> Json<Value> {
    let store = state.store.clone();
    let items = tokio::task::spawn_blocking(move || -> Value {
        store
            .game_downloads()
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_else(|| json!([]))
    })
    .await
    .unwrap_or_else(|_| json!([]));
    Json(json!({ "items": items, "requestId": state.req_id() }))
}

async fn cancel_game_download(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Json<Value> {
    let store = state.store.clone();
    let _ = tokio::task::spawn_blocking(move || {
        store.change_game_download(vec![id], "cancel".into())
    })
    .await;
    Json(json!({ "cancelled": true, "requestId": state.req_id() }))
}

async fn delete_game_download(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Json<Value> {
    let store = state.store.clone();
    let _ = tokio::task::spawn_blocking(move || {
        store.change_game_download(vec![id], "remove".into())
    })
    .await;
    Json(json!({ "removed": true, "requestId": state.req_id() }))
}

async fn author_playlists_list(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({ "items": [], "epoch": Value::Null, "requestId": state.req_id() }))
}

async fn author_playlists_stub(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({ "ok": true, "items": [], "requestId": state.req_id() }))
}
