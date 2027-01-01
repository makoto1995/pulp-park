use crate::state::{ApiError, AppState};
use axum::{
    extract::{DefaultBodyLimit, Multipart, Path, State},
    http::StatusCode,
    routing::{delete, get, post},
    Json, Router,
};
use park_ffi::{
    decode_text_bytes, parse_comic_info_xml, parse_ehviewer_meta, parse_tachiyomi_details_json,
    preview_novel_bytes, DirectoryImportOptions, ExternalDirFormat, MemoryComicChapterInput,
    MemoryComicImportOptions, NovelImportOptions,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    path::PathBuf,
    sync::Arc,
};

const MAX_UPLOAD_BYTES: usize = 256 * 1024 * 1024;

pub fn router() -> Router<Arc<AppState>> {
    let upload_routes = Router::new()
        .route("/api/v1/data-transfer/preview-novel", post(preview_novel))
        .route("/api/v1/data-transfer/import-novel", post(import_novel))
        .route(
            "/api/v1/data-transfer/import-comic-files",
            post(import_comic_files),
        )
        .layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES));

    Router::new()
        .route(
            "/api/v1/download-labels",
            get(list_download_labels)
                .post(create_download_label)
                .patch(rename_download_label),
        )
        .route(
            "/api/v1/download-labels/reorder",
            post(reorder_download_labels),
        )
        .route(
            "/api/v1/download-labels/default",
            post(set_default_download_label),
        )
        .route("/api/v1/download-labels/{name}", delete(delete_download_label))
        .route("/api/v1/downloads/move-label", post(move_download_labels))
        .route(
            "/api/v1/data-transfer/scan-directory",
            post(scan_external_directory),
        )
        .route(
            "/api/v1/data-transfer/import-directory",
            post(import_external_directory),
        )
        .merge(upload_routes)
}

// ============================================================================
// EhViewer-style Download Labels (下载分类)
// ============================================================================

async fn list_download_labels(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let payload = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let (mut configured, default_label) = st.download_label_config();
        let label_map = st.store.all_download_labels()?;
        let entries = st.store.download_entries()?;

        let mut counts: HashMap<String, usize> = HashMap::new();
        let mut total_works = 0usize;
        let mut uncategorized = 0usize;
        for e in entries {
            total_works += 1;
            if let Some(lbl) = label_map.get(&(e.source, e.work_id)) {
                *counts.entry(lbl.clone()).or_insert(0) += 1;
                if !configured.iter().any(|x| x == lbl) {
                    configured.push(lbl.clone());
                }
            } else {
                uncategorized += 1;
            }
        }

        let labels: Vec<Value> = configured
            .into_iter()
            .map(|name| {
                let count = counts.get(&name).copied().unwrap_or(0);
                json!({
                    "name": name,
                    "count": count,
                    "isDefault": !default_label.is_empty() && default_label == name,
                })
            })
            .collect();

        Ok(json!({
            "labels": labels,
            "defaultLabel": default_label,
            "uncategorizedCount": uncategorized,
            "totalCount": total_works,
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    Ok(Json(payload))
}

async fn create_download_label(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let name = body["name"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 64)
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_owned();
    let (mut labels, default_label) = state.download_label_config();
    if !labels.iter().any(|x| x == &name) {
        labels.push(name.clone());
        state
            .save_download_label_config(labels, default_label)
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
    }
    state.emit_download_event(json!({ "downloadLabelCreated": name }));
    Ok(Json(json!({ "name": name, "requestId": state.req_id() })))
}

async fn rename_download_label(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let old_name = body["oldName"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_owned();
    let new_name = body["newName"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 64)
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_owned();
    let st = state.clone();
    let old_c = old_name.clone();
    let new_c = new_name.clone();
    let updated = tokio::task::spawn_blocking(move || -> Result<usize, ApiError> {
        let count = st.store.rename_download_label(&old_c, &new_c)?;
        let (mut labels, mut default_label) = st.download_label_config();
        let mut replaced = false;
        for item in &mut labels {
            if item == &old_c {
                *item = new_c.clone();
                replaced = true;
            }
        }
        if !replaced && !labels.iter().any(|x| x == &new_c) {
            labels.push(new_c.clone());
        }
        if default_label == old_c {
            default_label = new_c;
        }
        st.save_download_label_config(labels, default_label)
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
        Ok(count)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    state.emit_download_event(json!({
        "downloadLabelRenamed": { "oldName": old_name, "newName": new_name, "updated": updated }
    }));
    Ok(Json(json!({
        "oldName": old_name,
        "newName": new_name,
        "updated": updated,
        "requestId": state.req_id(),
    })))
}

async fn reorder_download_labels(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let incoming: Vec<String> = body["labels"]
        .as_array()
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .iter()
        .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned))
        .collect();
    let (_, default_label) = state.download_label_config();
    state
        .save_download_label_config(incoming.clone(), default_label)
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
    state.emit_download_event(json!({ "downloadLabelsReordered": incoming }));
    Ok(Json(json!({ "labels": incoming, "requestId": state.req_id() })))
}

async fn set_default_download_label(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let name = body["name"]
        .as_str()
        .map(str::trim)
        .unwrap_or("")
        .to_owned();
    let (mut labels, _) = state.download_label_config();
    if !name.is_empty() && !labels.iter().any(|x| x == &name) {
        labels.push(name.clone());
    }
    state
        .save_download_label_config(labels, name.clone())
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
    state.emit_download_event(json!({ "defaultDownloadLabel": name }));
    Ok(Json(json!({ "defaultLabel": name, "requestId": state.req_id() })))
}

async fn delete_download_label(
    State(state): State<Arc<AppState>>,
    Path(raw_name): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let name = percent_encoding::percent_decode_str(&raw_name)
        .decode_utf8_lossy()
        .trim()
        .to_owned();
    if name.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    }
    let st = state.clone();
    let n_c = name.clone();
    let cleared = tokio::task::spawn_blocking(move || -> Result<usize, ApiError> {
        let count = st.store.clear_download_label(&n_c)?;
        let (mut labels, mut default_label) = st.download_label_config();
        labels.retain(|x| x != &n_c);
        if default_label == n_c {
            default_label.clear();
        }
        st.save_download_label_config(labels, default_label)
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
        Ok(count)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    state.emit_download_event(json!({ "downloadLabelDeleted": name, "cleared": cleared }));
    Ok(Json(json!({
        "deleted": name,
        "cleared": cleared,
        "requestId": state.req_id(),
    })))
}

async fn move_download_labels(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let label = body
        .get("label")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let works: Vec<(String, String)> = body["works"]
        .as_array()
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .iter()
        .filter_map(|item| {
            let s = item["source"].as_str()?.trim();
            let w = item["workId"].as_str()?.trim();
            (!s.is_empty() && !w.is_empty()).then(|| (s.to_owned(), w.to_owned()))
        })
        .collect();
    if works.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    }
    let st = state.clone();
    let lbl_c = label.clone();
    let updated = tokio::task::spawn_blocking(move || -> Result<usize, ApiError> {
        let n = st.store.set_download_labels(&works, lbl_c.as_deref())?;
        if let Some(ref lbl) = lbl_c {
            st.ensure_download_labels_registered(std::slice::from_ref(lbl));
        }
        Ok(n)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    state.emit_download_event(json!({ "downloadLabelMoved": label, "updated": updated }));
    Ok(Json(json!({
        "label": label,
        "updated": updated,
        "requestId": state.req_id(),
    })))
}

// ============================================================================
// External Novel Import (TXT with auto chapter split + EPUB)
// ============================================================================

fn parse_bool_field(raw: &str, default: bool) -> bool {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => true,
        "0" | "false" | "no" | "off" => false,
        _ => default,
    }
}

fn parse_i64_list(raw: &str) -> Vec<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(trimmed) {
        return arr
            .into_iter()
            .filter_map(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()))
            .collect();
    }
    trimmed
        .split([',', '\n', ' '])
        .filter_map(|s| s.trim().parse::<i64>().ok())
        .collect()
}

async fn preview_novel(
    State(state): State<Arc<AppState>>,
    mut multipart: Multipart,
) -> Result<Json<Value>, ApiError> {
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut filename = String::from("novel.txt");
    let mut auto_split = true;
    let mut chapter_regex: Option<String> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
    {
        let name = field.name().unwrap_or("").to_owned();
        match name.as_str() {
            "file" => {
                if let Some(fn_str) = field.file_name().filter(|s| !s.trim().is_empty()) {
                    filename = fn_str.to_owned();
                }
                let data = field
                    .bytes()
                    .await
                    .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
                file_bytes = Some(data.to_vec());
            }
            "filename" => {
                if let Ok(txt) = field.text().await {
                    if !txt.trim().is_empty() {
                        filename = txt.trim().to_owned();
                    }
                }
            }
            "autoSplit" => {
                if let Ok(txt) = field.text().await {
                    auto_split = parse_bool_field(&txt, true);
                }
            }
            "chapterRegex" => {
                if let Ok(txt) = field.text().await {
                    let trimmed = txt.trim();
                    if !trimmed.is_empty() {
                        chapter_regex = Some(trimmed.to_owned());
                    }
                }
            }
            _ => {}
        }
    }

    let bytes = file_bytes.ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    let preview = tokio::task::spawn_blocking(move || {
        preview_novel_bytes(&bytes, &filename, auto_split, chapter_regex.as_deref())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    Ok(Json(json!({
        "preview": preview,
        "requestId": state.req_id(),
    })))
}

async fn import_novel(
    State(state): State<Arc<AppState>>,
    mut multipart: Multipart,
) -> Result<Json<Value>, ApiError> {
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut filename = String::from("novel.txt");
    let mut title_override: Option<String> = None;
    let mut auto_split = true;
    let mut chapter_regex: Option<String> = None;
    let mut favorite = true;
    let mut category_ids: Vec<i64> = Vec::new();
    let mut download_label: Option<String> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
    {
        let name = field.name().unwrap_or("").to_owned();
        match name.as_str() {
            "file" => {
                if let Some(fn_str) = field.file_name().filter(|s| !s.trim().is_empty()) {
                    filename = fn_str.to_owned();
                }
                let data = field
                    .bytes()
                    .await
                    .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
                file_bytes = Some(data.to_vec());
            }
            "filename" => {
                if let Ok(txt) = field.text().await {
                    if !txt.trim().is_empty() {
                        filename = txt.trim().to_owned();
                    }
                }
            }
            "title" => {
                if let Ok(txt) = field.text().await {
                    let trimmed = txt.trim();
                    if !trimmed.is_empty() {
                        title_override = Some(trimmed.to_owned());
                    }
                }
            }
            "autoSplit" => {
                if let Ok(txt) = field.text().await {
                    auto_split = parse_bool_field(&txt, true);
                }
            }
            "chapterRegex" => {
                if let Ok(txt) = field.text().await {
                    let trimmed = txt.trim();
                    if !trimmed.is_empty() {
                        chapter_regex = Some(trimmed.to_owned());
                    }
                }
            }
            "favorite" => {
                if let Ok(txt) = field.text().await {
                    favorite = parse_bool_field(&txt, true);
                }
            }
            "categoryIds" => {
                if let Ok(txt) = field.text().await {
                    category_ids = parse_i64_list(&txt);
                }
            }
            "downloadLabel" => {
                if let Ok(txt) = field.text().await {
                    let trimmed = txt.trim();
                    if !trimmed.is_empty() {
                        download_label = Some(trimmed.to_owned());
                    }
                }
            }
            _ => {}
        }
    }

    let bytes = file_bytes.ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    let st = state.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<_, ApiError> {
        let dl_label = download_label.or_else(|| {
            let (_, def) = st.download_label_config();
            (!def.is_empty()).then_some(def)
        });
        let res = st.store.import_local_novel(
            &bytes,
            &st.downloads_dir,
            NovelImportOptions {
                filename,
                title_override,
                auto_split,
                chapter_regex,
                favorite,
                category_ids,
                download_label: dl_label,
            },
        )?;
        if let Some(ref lbl) = res.download_label {
            st.ensure_download_labels_registered(std::slice::from_ref(lbl));
        }
        Ok(res)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    let payload = json!({
        "result": result,
        "requestId": state.req_id(),
    });
    state.emit_download_event(payload.clone());
    if result.favorite {
        state.emit_event("collection.updated", payload.clone());
    }
    Ok(Json(payload))
}

// ============================================================================
// Tachiyomi / Mihon & EhViewer External Directory Scan & Import
// ============================================================================

async fn scan_external_directory(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let raw_path = body["path"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_owned();
    let format = ExternalDirFormat::from_str_lossy(body["format"].as_str().unwrap_or("auto"));
    let st = state.clone();
    let scan = tokio::task::spawn_blocking(move || -> Result<_, ApiError> {
        let path = PathBuf::from(&raw_path);
        if !path.is_absolute() || !path.is_dir() {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "INVALID_DIRECTORY"));
        }
        Ok(st.store.scan_external_directory(&path, format)?)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    Ok(Json(json!({
        "scan": scan,
        "requestId": state.req_id(),
    })))
}

async fn import_external_directory(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let raw_path = body["path"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_owned();
    let format = ExternalDirFormat::from_str_lossy(body["format"].as_str().unwrap_or("auto"));
    let selected_paths: Option<Vec<String>> = body.get("selectedPaths").and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect()
    });
    let title_override = body["titleOverride"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let label_mode = body["labelMode"]
        .as_str()
        .unwrap_or("auto")
        .to_owned();
    let download_label = body["downloadLabel"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let favorite = body["favorite"].as_bool().unwrap_or(false);
    let category_ids: Vec<i64> = body
        .get("categoryIds")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()))
                .collect()
        })
        .unwrap_or_default();

    let st = state.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<_, ApiError> {
        let path = PathBuf::from(&raw_path);
        if !path.is_absolute() || !path.is_dir() {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "INVALID_DIRECTORY"));
        }
        let res = st.store.import_external_directory(
            &st.downloads_dir,
            DirectoryImportOptions {
                root_path: path,
                format,
                selected_paths,
                title_override,
                label_mode,
                download_label,
                favorite,
                category_ids,
            },
        )?;
        if !res.created_labels.is_empty() {
            st.ensure_download_labels_registered(&res.created_labels);
        }
        Ok(res)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    let payload = json!({
        "result": result,
        "requestId": state.req_id(),
    });
    state.emit_download_event(payload.clone());
    if favorite && result.imported > 0 {
        state.emit_event("collection.updated", payload.clone());
    }
    Ok(Json(payload))
}

async fn import_comic_files(
    State(state): State<Arc<AppState>>,
    mut multipart: Multipart,
) -> Result<Json<Value>, ApiError> {
    let mut meta: Value = json!({});
    let mut chapter_images: BTreeMap<String, Vec<(String, Vec<u8>)>> = BTreeMap::new();
    let mut ehviewer_raw: Option<Vec<u8>> = None;
    let mut comic_info_raw: Option<Vec<u8>> = None;
    let mut details_raw: Option<Vec<u8>> = None;
    let mut cover_bytes: Option<Vec<u8>> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
    {
        let field_name = field.name().unwrap_or("").to_owned();
        if field_name == "meta" {
            if let Ok(txt) = field.text().await {
                if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                    meta = v;
                }
            }
            continue;
        }
        let rel_path = field
            .file_name()
            .unwrap_or(&field_name)
            .replace('\\', "/");
        let bytes = field
            .bytes()
            .await
            .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
            .to_vec();
        if bytes.is_empty() {
            continue;
        }
        let basename = rel_path.rsplit('/').next().unwrap_or(&rel_path);
        let lower = basename.to_ascii_lowercase();
        if lower == ".ehviewer" {
            ehviewer_raw = Some(bytes);
        } else if lower == "comicinfo.xml" {
            comic_info_raw = Some(bytes);
        } else if lower == "details.json" {
            details_raw = Some(bytes);
        } else if matches!(lower.as_str(), "cover.jpg" | "cover.png" | "cover.webp" | "cover.jpeg") {
            cover_bytes = Some(bytes);
        } else if matches!(
            lower.rsplit_once('.').map(|(_, e)| e),
            Some("jpg" | "jpeg" | "png" | "webp" | "gif" | "avif" | "bmp")
        ) {
            // `chapter::filename` or `dir/filename`
            let (ch_name, img_name) = if let Some((ch, fname)) = rel_path.split_once("::") {
                (ch.to_owned(), fname.to_owned())
            } else {
                let parts: Vec<&str> = rel_path.split('/').filter(|s| !s.is_empty()).collect();
                if parts.len() >= 2 {
                    (parts[parts.len() - 2].to_owned(), parts[parts.len() - 1].to_owned())
                } else {
                    ("_".to_owned(), basename.to_owned())
                }
            };
            chapter_images
                .entry(ch_name)
                .or_default()
                .push((img_name, bytes));
        }
    }

    if chapter_images.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    }

    let st = state.clone();
    let emit_favorite = meta["favorite"].as_bool().unwrap_or(false);
    let result = tokio::task::spawn_blocking(move || -> Result<_, ApiError> {
        let mut title = meta["title"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Imported Comic")
            .to_owned();
        let mut detected_format = meta["format"]
            .as_str()
            .unwrap_or("tachiyomi")
            .to_owned();
        let mut source_name = meta["sourceName"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Local Folder")
            .to_owned();
        let mut gid: Option<String> = meta["gid"].as_str().map(str::to_owned);
        let mut authors: Vec<String> = Vec::new();
        let mut tags: Vec<String> = Vec::new();
        let mut description = String::new();

        if let Some(raw) = ehviewer_raw {
            let is_binary_raw = raw
                .iter()
                .any(|&b| b == 0 || (b < 0x20 && !matches!(b, b'\r' | b'\n' | b'\t')) || b == 0x7f);
            let eh = if is_binary_raw {
                parse_ehviewer_meta("", &title)
            } else {
                let (txt, _) = decode_text_bytes(&raw);
                parse_ehviewer_meta(&txt, &title)
            };
            title = eh.title;
            detected_format = "ehviewer".to_owned();
            source_name = "EhViewer".to_owned();
            gid = eh.gid;
            if let Some(cat) = eh.category_tag {
                tags.push(cat);
            }
            if let Some(up) = eh.uploader {
                authors.push(up);
            }
        } else if let Some(raw) = details_raw {
            let (txt, _) = decode_text_bytes(&raw);
            let (t, a, g, d) = parse_tachiyomi_details_json(&txt);
            if let Some(v) = t {
                title = v;
            }
            authors = a;
            tags = g;
            description = d;
        } else if let Some(raw) = comic_info_raw {
            let (txt, _) = decode_text_bytes(&raw);
            let (t, a, g, d) = parse_comic_info_xml(&txt);
            if let Some(v) = t {
                title = v;
            }
            authors = a;
            tags = g;
            description = d;
        }

        let download_label = meta["downloadLabel"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| {
                let (_, def) = st.download_label_config();
                (!def.is_empty()).then_some(def)
            });
        let favorite = meta["favorite"].as_bool().unwrap_or(false);
        let category_ids: Vec<i64> = meta
            .get("categoryIds")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()))
                    .collect()
            })
            .unwrap_or_default();

        let chapters: Vec<MemoryComicChapterInput> = chapter_images
            .into_iter()
            .map(|(ch_title, images)| MemoryComicChapterInput {
                title: if ch_title == "_" { title.clone() } else { ch_title },
                images,
            })
            .collect();

        let res = st.store.import_memory_comic(
            &st.downloads_dir,
            MemoryComicImportOptions {
                title,
                detected_format,
                source_name,
                gid,
                authors,
                tags,
                description,
                cover_bytes,
                download_label,
                favorite,
                category_ids,
                chapters,
            },
        )?;
        if let Some(ref lbl) = res.download_label {
            st.ensure_download_labels_registered(std::slice::from_ref(lbl));
        }
        Ok(res)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    let payload = json!({
        "result": result,
        "requestId": state.req_id(),
    });
    state.emit_download_event(payload.clone());
    if emit_favorite {
        state.emit_event("collection.updated", payload.clone());
    }
    Ok(Json(payload))
}
