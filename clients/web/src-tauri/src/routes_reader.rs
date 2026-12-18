use crate::state::{hex_encode, now_ms, random_hex, ApiError, AppState, MediaAuthRecord};
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use bytes::Bytes;
use http_body_util::{BodyExt, Empty};
use hyper_util::rt::TokioIo;
use park_ffi::{ChapterKey, Request};
use park_net::Purpose;
use regex::Regex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::PathBuf,
    sync::{Arc, OnceLock},
    time::{Duration, SystemTime},
};
use tokio::net::TcpStream;
use tokio_util::sync::CancellationToken;
use url::Url;

const ICON_POSITIVE_TTL_SECS: u64 = 7 * 24 * 60 * 60;
const ICON_NEGATIVE_TTL_MS: u64 = 15 * 60 * 1000;
const MAX_ICON_BYTES: usize = 512 * 1024;
const MAX_HTML_BYTES: usize = 96 * 1024;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/v1/reader/{source}/{workId}/{chapterId}", get(get_reader))
        .route(
            "/api/v1/articles/{source}/{workId}/media/{mediaId}",
            get(get_article_media),
        )
        .route("/api/v1/media/tokens", post(issue_media_token))
        .route("/api/v1/media/{token}/renew", post(renew_media_token))
        .route("/api/v1/media/direct/{token}", get(serve_media))
        .route("/api/v1/media/{token}", get(serve_media))
        .route("/api/v1/sources/{source}/icon", get(get_source_icon))
        .route("/api/v1/offline/{taskId}", get(get_offline_content))
        .route(
            "/api/v1/offline/{taskId}/files/{fileId}",
            get(get_offline_file),
        )
}

async fn get_reader(
    State(state): State<Arc<AppState>>,
    Path((source, work_id, chapter_id)): Path<(String, String, String)>,
    Query(_q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let payload = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let manifest = st.manifest_value(&source)?;
        let mut cached_work = st.get_cached_work(&source, &work_id);
        if cached_work.is_none() {
            if let Ok(Some(stored_str)) = st.store.stored_work(source.clone(), work_id.clone()) {
                if let Ok(stored) = serde_json::from_str::<Value>(&stored_str) {
                    cached_work = Some(stored);
                }
            }
        }
        if cached_work.is_none()
            && manifest["capabilities"]["chapter"] == true
            && (manifest["capabilities"]["textChapter"] == true
                || manifest["capabilities"]["videos"] == true)
        {
            if let Ok(raw_detail) = st.browse_value(
                &source,
                park_ffi::BrowseMethod::Detail,
                json!([work_id]),
            ) {
                let norm = crate::state::normalize_work(&st, &source, &manifest, &raw_detail);
                cached_work = Some(norm);
            }
        }
        let category = cached_work
            .as_ref()
            .and_then(|w| w["category"].as_str().or_else(|| w["contentDomain"].as_str()))
            .or_else(|| manifest["category"].as_str())
            .unwrap_or("other")
            .to_string();
        let media_kind = cached_work
            .as_ref()
            .and_then(|w| w["mediaKind"].as_str())
            .or_else(|| manifest["type"].as_str())
            .unwrap_or(match category.as_str() {
                "novel" => "novel",
                "asmr" => "voice",
                "jav" | "adult" | "anime" | "shortvideo" | "aiDrama" | "recording" | "live" => {
                    "video"
                }
                "feed" => "article",
                _ => "comic",
            })
            .to_string();
        let work_title = cached_work
            .as_ref()
            .and_then(|w| w["title"].as_str())
            .unwrap_or(&work_id)
            .to_string();

        let key = ChapterKey {
            source: source.clone(),
            work_id: work_id.clone(),
            chapter_id: chapter_id.clone(),
        };
        let prog = st.store.read(key.clone()).ok().flatten();
        let read_state = if prog.as_ref().is_some_and(|p| p.read) {
            "read"
        } else if prog
            .as_ref()
            .is_some_and(|p| p.page_index > 0 || p.position_seconds > 0)
        {
            "in_progress"
        } else {
            "unread"
        };

        let mut base = json!({
            "source": source,
            "workId": work_id,
            "chapterId": chapter_id,
            "title": chapter_id,
            "workTitle": work_title,
            "category": category,
            "mediaKind": media_kind,
            "readState": read_state,
            "pageProgress": prog.as_ref().map(|p| p.page_index),
            "videoPosition": prog.as_ref().map(|p| p.position_seconds),
            "duration": prog.as_ref().map(|p| p.duration_seconds),
            "version": 1,
            "requestId": st.req_id(),
        });

        if media_kind == "article" {
            let raw_detail = cached_work
                .as_ref()
                .and_then(|w| w.get("_rawDetail"))
                .filter(|d| d.get("blocks").and_then(Value::as_array).is_some())
                .cloned();
            let detail = match raw_detail {
                Some(d) => d,
                None => {
                    let d = st.browse_value(
                        &source,
                        park_ffi::BrowseMethod::Detail,
                        json!([work_id]),
                    )?;
                    let mut norm = crate::state::normalize_work(&st, &source, &manifest, &d);
                    if let Some(obj) = norm.as_object_mut() {
                        obj.insert("_rawDetail".into(), d.clone());
                    }
                    st.cache_work(&norm);
                    d
                }
            };
            let title = detail["title"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or(&work_title);
            base["title"] = json!(title);
            base["workTitle"] = json!(title);
            let mut out_blocks = Vec::new();
            if let Some(blocks) = detail.get("blocks").and_then(Value::as_array) {
                for (idx, block) in blocks.iter().enumerate() {
                    match block["type"].as_str().unwrap_or("") {
                        "text" => {
                            if let Some(txt) = block["text"].as_str() {
                                out_blocks.push(json!({
                                    "type": "text",
                                    "text": txt,
                                }));
                            }
                        }
                        "image" => {
                            if let Some(url) = block["url"].as_str().filter(|s| !s.is_empty()) {
                                let auth = st.authorize_media(
                                    &source,
                                    &format!("article-img:{source}:{work_id}:{idx}"),
                                    url,
                                    None,
                                );
                                out_blocks.push(json!({
                                    "type": "image",
                                    "mediaAuthorization": auth,
                                }));
                            }
                        }
                        "video" => {
                            if let Some(vid) = block["id"].as_str().filter(|s| !s.is_empty()) {
                                let mut item = json!({
                                    "type": "video",
                                    "id": vid,
                                });
                                if let Some(prev) =
                                    block["preview"].as_str().filter(|s| !s.is_empty())
                                {
                                    let auth = st.authorize_media(
                                        &source,
                                        &format!("article-vprev:{source}:{work_id}:{idx}"),
                                        prev,
                                        None,
                                    );
                                    item["previewAuthorization"] = auth;
                                }
                                out_blocks.push(item);
                            }
                        }
                        _ => {}
                    }
                }
            }
            base["blocks"] = Value::Array(out_blocks);
            if let Some(tag_links) = detail.get("tagLinks").and_then(Value::as_array) {
                base["tagLinks"] = Value::Array(tag_links.clone());
            }
            return Ok(base);
        }

        if media_kind == "novel" {
            let locale = st
                .settings
                .read()
                .ok()
                .and_then(|g| g["language"].as_str().map(str::to_string))
                .unwrap_or_else(|| "zh-CN".into());
            let doc = st
                .service
                .novel_chapter(st.store.clone(), key, locale, "none".into(), Request::new())
                .map_err(ApiError::from)?;
            let paragraphs: Vec<String> = doc
                .text
                .split('\n')
                .map(str::to_string)
                .collect();
            let text_len = doc.text.chars().count();
            base["title"] = json!(if doc.title.is_empty() { &chapter_id } else { &doc.title });
            base["content"] = json!(doc.text);
            base["paragraphs"] = json!(paragraphs);
            base["textLength"] = json!(text_len);
            base["textOffset"] = json!(prog.as_ref().map(|p| p.page_index).unwrap_or(0));
            return Ok(base);
        }

        if media_kind == "video" || media_kind == "voice" {
            let req = Request::new();
            match st.service.video_lines(
                source.clone(),
                work_id.clone(),
                chapter_id.clone(),
                req.clone(),
            ) {
                Ok(lines) => {
                    if let Some(wp) = lines.web_playback() {
                        let player = crate::routes_webview_windows::open_native_web_player(
                            &st,
                            &source,
                            &work_title,
                            wp,
                        )?;
                        base["webPlayer"] = player;
                        return Ok(base);
                    }
                    if let Ok(mut cache) = st.video_lines_cache.lock() {
                        cache.insert(
                            (source.clone(), work_id.clone(), chapter_id.clone()),
                            lines.clone(),
                        );
                    }
                    let opts = lines.options();
                    let mut choices = Vec::with_capacity(opts.len());
                    let mut primary_auth: Option<Value> = None;
                    for (idx, opt) in opts.into_iter().enumerate() {
                        if let Ok(sess) = lines.play(idx as i32, Request::new()) {
                            let local_url = sess.local_url();
                            let auth = st.authorize_direct_media(
                                &source,
                                &format!("media:{source}:{work_id}:{chapter_id}:{idx}"),
                                &local_url,
                            );
                            if let Ok(mut ps) = st.playback_sessions.lock() {
                                if ps.len() > 32 {
                                    ps.clear();
                                }
                                if let Some(aid) = auth["authorizationId"].as_str() {
                                    ps.insert(aid.to_string(), sess);
                                }
                            }
                            if primary_auth.is_none() || opt.preferred {
                                primary_auth = Some(auth.clone());
                            }
                            choices.push(json!({
                                "id": idx.to_string(),
                                "label": opt.label,
                                "preferred": opt.preferred,
                                "mirrors": 1,
                                "mediaAuthorization": auth,
                            }));
                        }
                    }
                    base["mediaChoices"] = Value::Array(choices);
                    if let Some(pa) = primary_auth {
                        base["mediaAuthorization"] = pa;
                    }
                    return Ok(base);
                }
                Err(e) => {
                    if let Some(conf) = req.take_playback_confirmation() {
                        let vid = random_hex(16);
                        if let Ok(mut ls) = st.login_sessions.lock() {
                            ls.insert(
                                vid.clone(),
                                crate::state::LoginWindowSession {
                                    id: vid.clone(),
                                    source: source.clone(),
                                    url: conf.url,
                                    mode: "verification".into(),
                                    status: "pending".into(),
                                    window_label: String::new(),
                                    document: Some(conf.session),
                                    android_cookies: Vec::new(),
                                    android_storage: HashMap::new(),
                                    android_url: None,
                                    android_ua: None,
                                    android_ready: false,
                                },
                            );
                        }
                        return Err(ApiError::with_details(
                            StatusCode::FORBIDDEN,
                            "VERIFICATION_REQUIRED",
                            json!({ "verificationId": vid }),
                        ));
                    }
                    return Err(ApiError::from(e));
                }
            }
        }

        // Default: comic / gallery / manga images via native park-ffi ChapterImages
        let ch_images = st
            .service
            .comic_chapter(st.store.clone(), key, Request::new())
            .map_err(ApiError::from)?;
        let count = ch_images.count().max(0);
        let aspects = ch_images.aspects();
        let handle_id = format!("ch_{}", random_hex(10));
        if let Ok(mut map) = st.comic_chapters.lock() {
            if map.len() > 24 {
                map.clear();
            }
            map.insert(handle_id.clone(), ch_images);
        }
        let mut pages = Vec::with_capacity(count as usize);
        for i in 0..count {
            let auth = st.authorize_comic_page(
                &source,
                &format!("page:{source}:{work_id}:{chapter_id}:{i}"),
                &handle_id,
                i,
            );
            let mut p = json!({
                "index": i,
                "mediaAuthorization": auth,
            });
            if let Some(&asp) = aspects.get(i as usize) {
                if asp > 0.0 && asp.is_finite() {
                    p["width"] = json!((asp * 1000.0).round() as i64);
                    p["height"] = json!(1000);
                }
            }
            pages.push(p);
        }
        base["pages"] = Value::Array(pages);
        Ok(base)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    Ok(Json(payload))
}

async fn get_article_media(
    State(state): State<Arc<AppState>>,
    Path((source, work_id, media_id)): Path<(String, String, String)>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let payload = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let req = Request::new();
        match st.service.video_lines(
            source.clone(),
            work_id.clone(),
            media_id.clone(),
            req.clone(),
        ) {
            Ok(lines) => {
                if let Some(wp) = lines.web_playback() {
                    let player = crate::routes_webview_windows::open_native_web_player(
                        &st, &source, &work_id, wp,
                    )?;
                    return Ok(json!({
                        "source": source,
                        "workId": work_id,
                        "chapterId": media_id,
                        "mediaKind": "video",
                        "webPlayer": player,
                        "requestId": st.req_id(),
                    }));
                }
                let opts = lines.options();
                let mut choices = Vec::with_capacity(opts.len());
                let mut primary_auth: Option<Value> = None;
                let mut primary_format: Option<&'static str> = None;
                for (idx, opt) in opts.into_iter().enumerate() {
                    if let Ok(sess) = lines.play(idx as i32, Request::new()) {
                        let local_url = sess.local_url();
                        let fmt = if local_url.contains(".m3u8") {
                            Some("hls")
                        } else {
                            None
                        };
                        let auth = st.authorize_direct_media(
                            &source,
                            &format!("article-media:{source}:{work_id}:{media_id}:{idx}"),
                            &local_url,
                        );
                        if let Ok(mut ps) = st.playback_sessions.lock() {
                            if ps.len() > 32 {
                                ps.clear();
                            }
                            if let Some(aid) = auth["authorizationId"].as_str() {
                                ps.insert(aid.to_string(), sess);
                            }
                        }
                        if primary_auth.is_none() || opt.preferred {
                            primary_auth = Some(auth.clone());
                            primary_format = fmt;
                        }
                        choices.push(json!({
                            "id": idx.to_string(),
                            "label": opt.label,
                            "preferred": opt.preferred,
                            "mirrors": 1,
                            "mediaAuthorization": auth,
                        }));
                    }
                }
                let mut out = json!({
                    "source": source,
                    "workId": work_id,
                    "chapterId": media_id,
                    "title": media_id,
                    "workTitle": work_id,
                    "category": "feed",
                    "mediaKind": "video",
                    "mediaChoices": choices,
                    "version": 1,
                    "requestId": st.req_id(),
                });
                if let Some(pa) = primary_auth {
                    out["mediaAuthorization"] = pa;
                }
                if let Some(fmt) = primary_format {
                    out["format"] = json!(fmt);
                }
                Ok(out)
            }
            Err(e) => {
                if let Some(conf) = req.take_playback_confirmation() {
                    let vid = random_hex(16);
                    if let Ok(mut ls) = st.login_sessions.lock() {
                        ls.insert(
                            vid.clone(),
                            crate::state::LoginWindowSession {
                                id: vid.clone(),
                                source: source.clone(),
                                url: conf.url,
                                mode: "verification".into(),
                                status: "pending".into(),
                                window_label: String::new(),
                                document: Some(conf.session),
                                android_cookies: Vec::new(),
                                android_storage: HashMap::new(),
                                android_url: None,
                                android_ua: None,
                                android_ready: false,
                            },
                        );
                    }
                    return Err(ApiError::with_details(
                        StatusCode::FORBIDDEN,
                        "VERIFICATION_REQUIRED",
                        json!({ "verificationId": vid }),
                    ));
                }
                Err(ApiError::from(e))
            }
        }
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(payload))
}

async fn issue_media_token(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let auth_id = body["authorizationId"]
        .as_str()
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    let record = state
        .media_auths
        .lock()
        .ok()
        .and_then(|m| m.get(auth_id).cloned())
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;

    let token = format!("mt_{}", random_hex(14));
    let expires_at = now_ms() + 3600_000;
    let mut rec = record;
    rec.expires_at = expires_at;
    if let Ok(mut tmap) = state.media_tokens.lock() {
        if tmap.len() > 8192 {
            let now = now_ms();
            tmap.retain(|_, v| v.expires_at > now);
        }
        tmap.insert(token.clone(), rec);
    }
    Ok(Json(json!({
        "token": token,
        "expiresAt": expires_at,
        "requestId": state.req_id(),
    })))
}

async fn renew_media_token(
    State(state): State<Arc<AppState>>,
    Path(token): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let expires_at = now_ms() + 3600_000;
    let mut found = false;
    if let Ok(mut tmap) = state.media_tokens.lock() {
        if let Some(rec) = tmap.get_mut(&token) {
            rec.expires_at = expires_at;
            found = true;
        }
    }
    if !found {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
    }
    Ok(Json(json!({
        "token": token,
        "expiresAt": expires_at,
        "requestId": state.req_id(),
    })))
}

async fn serve_media(
    State(state): State<Arc<AppState>>,
    Path(token): Path<String>,
    Query(q): Query<HashMap<String, String>>,
    req_headers: HeaderMap,
) -> Result<Response, ApiError> {
    let rec: MediaAuthRecord = state
        .media_tokens
        .lock()
        .ok()
        .and_then(|m| m.get(&token).cloned())
        .or_else(|| {
            state
                .media_auths
                .lock()
                .ok()
                .and_then(|m| m.get(&token).cloned())
        })
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;

    // 1. Comic page via native ChapterImages (handles descrambling + disk/mem cache)
    if let Some((handle_id, page_idx)) = rec.comic_page.clone() {
        let ch = state
            .comic_chapters
            .lock()
            .ok()
            .and_then(|m| m.get(&handle_id).cloned())
            .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
        let bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, ApiError> {
            let page = ch
                .image(page_idx, false, false, Request::new())
                .map_err(ApiError::from)?;
            let path = page.path().map_err(ApiError::from)?;
            fs::read(&path).map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))
        })
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
        let mime = detect_image_mime(&bytes, "").unwrap_or("image/jpeg");
        return Ok(binary_response(StatusCode::OK, mime, bytes, "private, max-age=3600"));
    }

    // 2. Local loopback playback proxy (HLS / MP4 / Voice streams from park-media PlaybackSession)
    if let Some(ref local_base) = rec.local_url {
        let target_url = if let Some(res) = q.get("resource").filter(|s| !s.is_empty()) {
            Url::parse(local_base)
                .ok()
                .and_then(|base| base.join(res).ok())
                .map(|u| u.to_string())
                .unwrap_or_else(|| local_base.clone())
        } else {
            local_base.clone()
        };
        return proxy_loopback_stream(&target_url, &req_headers, &token).await;
    }

    // 2.5. Chunked post media (e.g. Telegram MTProto subscription.mediaChunk)
    if let Some(resource) = rec.chunk_resource.clone() {
        let st = state.clone();
        let source = rec.source.clone();
        let bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, ApiError> {
            let file = st
                .service
                .post_image(source, resource.to_string(), Request::new())
                .map_err(ApiError::from)?;
            let path = file.path().map_err(ApiError::from)?;
            fs::read(&path).map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))
        })
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

        let mime = detect_image_mime(&bytes, "").unwrap_or_else(|| {
            if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
                "video/mp4"
            } else if bytes.len() >= 4 && bytes[0..4] == [0x1a, 0x45, 0xdf, 0xa3] {
                "video/webm"
            } else {
                "application/octet-stream"
            }
        });
        let total = bytes.len();
        if let Some(range_hdr) = req_headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
            if let Some(spec) = range_hdr.strip_prefix("bytes=") {
                if let Some((start_s, end_s)) = spec.split_once('-') {
                    if let Ok(start) = start_s.trim().parse::<usize>() {
                        if start < total {
                            let end = end_s
                                .trim()
                                .parse::<usize>()
                                .ok()
                                .map(|e| e.min(total - 1))
                                .unwrap_or(total - 1);
                            if end >= start {
                                let slice = bytes[start..=end].to_vec();
                                let mut resp = Response::new(Body::from(slice));
                                *resp.status_mut() = StatusCode::PARTIAL_CONTENT;
                                resp.headers_mut().insert(
                                    header::CONTENT_TYPE,
                                    HeaderValue::from_static(mime),
                                );
                                resp.headers_mut().insert(
                                    header::ACCEPT_RANGES,
                                    HeaderValue::from_static("bytes"),
                                );
                                if let Ok(cr) = HeaderValue::from_str(&format!(
                                    "bytes {start}-{end}/{total}"
                                )) {
                                    resp.headers_mut().insert(header::CONTENT_RANGE, cr);
                                }
                                if let Ok(cl) = HeaderValue::from_str(&(end - start + 1).to_string()) {
                                    resp.headers_mut().insert(header::CONTENT_LENGTH, cl);
                                }
                                resp.headers_mut().insert(
                                    header::CACHE_CONTROL,
                                    HeaderValue::from_static("private, max-age=3600"),
                                );
                                return Ok(resp);
                            }
                        }
                    }
                }
            }
        }
        let mut resp = binary_response(StatusCode::OK, mime, bytes, "private, max-age=3600");
        resp.headers_mut().insert(
            header::ACCEPT_RANGES,
            HeaderValue::from_static("bytes"),
        );
        return Ok(resp);
    }

    // 2.8. Remote streaming video/audio (e.g. X/Twitter MP4, Reddit video, myfans HLS/MP4)
    let wants_stream = rec
        .headers
        .as_ref()
        .and_then(|h| h.get("x-hp-stream"))
        .is_some_and(|v| v == "1")
        || {
            let path_lower = Url::parse(&rec.url)
                .ok()
                .map(|u| u.path().to_ascii_lowercase())
                .unwrap_or_default();
            path_lower.ends_with(".mp4")
                || path_lower.ends_with(".webm")
                || path_lower.ends_with(".m3u8")
                || path_lower.ends_with(".mov")
                || path_lower.ends_with(".mp3")
                || path_lower.ends_with(".m4a")
        };
    if wants_stream && !rec.url.is_empty() {
        let target_url = if let Some(res) = q.get("resource").filter(|s| !s.is_empty()) {
            Url::parse(&rec.url)
                .ok()
                .and_then(|base| base.join(res).ok())
                .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        } else {
            Url::parse(&rec.url)
                .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))?
        };
        let st_m = state.clone();
        let src_m = rec.source.clone();
        let manifest = tokio::task::spawn_blocking(move || st_m.manifest_value(&src_m))
            .await
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
        let domains: Vec<String> = manifest["domains"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        let session_scope = manifest["media"]["scope"].as_str() == Some("session");
        let session = state
            .sessions
            .partition(&rec.source, Purpose::Media)
            .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))?;
        let mut up_headers = HeaderMap::new();
        if let Some(origin) = manifest["media"]["origin"]
            .as_str()
            .or_else(|| manifest["homepage"].as_str())
        {
            if let Ok(v) = HeaderValue::from_str(&format!("{}/", origin.trim_end_matches('/'))) {
                up_headers.insert(header::REFERER, v);
            }
        }
        if let Some(hdrs) = &rec.headers {
            for (k, v) in hdrs {
                if k.eq_ignore_ascii_case("x-hp-stream") {
                    continue;
                }
                if let (Ok(hn), Ok(hv)) = (
                    HeaderName::from_bytes(k.as_bytes()),
                    HeaderValue::from_str(v),
                ) {
                    up_headers.insert(hn, hv);
                }
            }
        }
        if let Some(range) = req_headers.get(header::RANGE) {
            up_headers.insert(header::RANGE, range.clone());
        }
        let cancel = CancellationToken::new();
        let mut wire = state
            .transport
            .open_media(
                &session,
                &domains,
                park_net::Request {
                    url: target_url.clone(),
                    method: Method::GET,
                    headers: up_headers,
                    body: None,
                    connect_address: None,
                    follow_redirects: true,
                },
                Duration::from_secs(30),
                &cancel,
                session_scope,
            )
            .await
            .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))?;

        let status = wire.status;
        let wire_headers = wire.headers.clone();
        let content_type = wire_headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        let is_hls = content_type.contains("mpegurl")
            || target_url.path().to_ascii_lowercase().ends_with(".m3u8");
        if is_hls {
            let mut buf = Vec::new();
            while let Some(chunk) = wire
                .next_chunk()
                .await
                .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))?
            {
                buf.extend_from_slice(&chunk);
                if buf.len() > 4 * 1024 * 1024 {
                    break;
                }
            }
            let text = String::from_utf8_lossy(&buf);
            let rewritten = rewrite_hls_manifest(&text, &token);
            return Ok(binary_response(
                status,
                "application/vnd.apple.mpegurl",
                rewritten.into_bytes(),
                "private, no-store",
            ));
        }

        let stream = async_stream::stream! {
            while let Ok(Some(chunk)) = wire.next_chunk().await {
                yield Ok::<Bytes, std::io::Error>(chunk);
            }
        };
        let mut resp = Response::new(Body::from_stream(stream));
        *resp.status_mut() = status;
        for hname in [
            header::CONTENT_TYPE,
            header::CONTENT_LENGTH,
            header::CONTENT_RANGE,
            header::ACCEPT_RANGES,
        ] {
            if let Some(v) = wire_headers.get(&hname) {
                resp.headers_mut().insert(hname, v.clone());
            }
        }
        if !resp.headers().contains_key(header::ACCEPT_RANGES) {
            resp.headers_mut()
                .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        }
        resp.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        );
        return Ok(resp);
    }

    // 3. Remote image via native SourceService::source_images (per-source headers, cookies, decrypt & cache)
    if rec.url.is_empty() {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
    }
    let st = state.clone();
    let source = rec.source.clone();
    let url = rec.url.clone();
    let bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, ApiError> {
        let images = st
            .service
            .source_images(source, st.store.clone(), Request::new())
            .map_err(ApiError::from)?;
        let page = images.load(url, Request::new()).map_err(ApiError::from)?;
        let path = page.path().map_err(ApiError::from)?;
        fs::read(&path).map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    let mime = detect_image_mime(&bytes, "").unwrap_or("image/jpeg");
    Ok(binary_response(
        StatusCode::OK,
        mime,
        bytes,
        "private, max-age=3600",
    ))
}

async fn proxy_loopback_stream(
    target_url: &str,
    req_headers: &HeaderMap,
    token: &str,
) -> Result<Response, ApiError> {
    let parsed = Url::parse(target_url)
        .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))?;
    let host = parsed.host_str().unwrap_or("127.0.0.1");
    if host != "127.0.0.1" && host != "localhost" {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "MEDIA_SOURCE_BLOCKED"));
    }
    let port = parsed.port_or_known_default().unwrap_or(80);
    let stream = TcpStream::connect((host, port))
        .await
        .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))?;
    let io = TokioIo::new(stream);
    let (mut sender, conn) = hyper::client::conn::http1::handshake(io)
        .await
        .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))?;
    tokio::spawn(async move {
        let _ = conn.await;
    });

    let mut path_and_query = parsed.path().to_string();
    if let Some(q) = parsed.query() {
        path_and_query.push('?');
        path_and_query.push_str(q);
    }
    let mut builder = hyper::Request::builder()
        .method(Method::GET)
        .uri(&path_and_query)
        .header("host", format!("{host}:{port}"));
    if let Some(range) = req_headers.get(header::RANGE) {
        builder = builder.header(header::RANGE, range);
    }
    let req = builder
        .body(Empty::<Bytes>::new())
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;

    let upstream = sender
        .send_request(req)
        .await
        .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))?;
    let status = upstream.status();
    let up_headers = upstream.headers().clone();
    let content_type = up_headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();

    let is_hls = content_type.contains("mpegurl")
        || parsed.path().to_ascii_lowercase().ends_with(".m3u8");

    if is_hls {
        let collected = upstream
            .into_body()
            .collect()
            .await
            .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))?
            .to_bytes();
        let text = String::from_utf8_lossy(&collected);
        let rewritten = rewrite_hls_manifest(&text, token);
        return Ok(binary_response(
            status,
            "application/vnd.apple.mpegurl",
            rewritten.into_bytes(),
            "private, no-store",
        ));
    }

    let body = Body::from_stream(http_body_util::BodyDataStream::new(upstream.into_body()));
    let mut resp = Response::new(body);
    *resp.status_mut() = status;
    for hname in [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
    ] {
        if let Some(v) = up_headers.get(&hname) {
            resp.headers_mut().insert(hname, v.clone());
        }
    }
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    Ok(resp)
}

fn rewrite_hls_manifest(manifest: &str, token: &str) -> String {
    let mut out = String::with_capacity(manifest.len() + 256);
    for line in manifest.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            out.push('\n');
            continue;
        }
        if trimmed.starts_with('#') {
            if let Some(idx) = trimmed.find("URI=\"") {
                let start = idx + 5;
                if let Some(end_rel) = trimmed[start..].find('"') {
                    let uri = &trimmed[start..start + end_rel];
                    let enc = percent_encoding::utf8_percent_encode(
                        uri,
                        percent_encoding::NON_ALPHANUMERIC,
                    );
                    let mut newline = String::new();
                    newline.push_str(&trimmed[..start]);
                    newline.push_str(&format!("/api/v1/media/{token}?resource={enc}"));
                    newline.push_str(&trimmed[start + end_rel..]);
                    out.push_str(&newline);
                    out.push('\n');
                    continue;
                }
            }
            out.push_str(line);
            out.push('\n');
        } else {
            let enc =
                percent_encoding::utf8_percent_encode(trimmed, percent_encoding::NON_ALPHANUMERIC);
            out.push_str(&format!("/api/v1/media/{token}?resource={enc}\n"));
        }
    }
    out
}

async fn get_source_icon(
    State(state): State<Arc<AppState>>,
    Path(source): Path<String>,
) -> Response {
    let cache_dir = state.cache_dir.join("source-icons");
    let _ = fs::create_dir_all(&cache_dir);
    let key = {
        let mut h = Sha256::new();
        h.update(source.as_bytes());
        hex_encode(&h.finalize())
    };
    let meta_path = cache_dir.join(format!("{key}.json"));
    let bin_path = cache_dir.join(format!("{key}.bin"));

    // 1. Check disk cache
    if let (Ok(meta_stat), Ok(meta_bytes), Ok(bin_bytes)) = (
        fs::metadata(&meta_path),
        fs::read(&meta_path),
        fs::read(&bin_path),
    ) {
        let fresh = meta_stat
            .modified()
            .ok()
            .and_then(|m| SystemTime::now().duration_since(m).ok())
            .map(|d| d.as_secs() < ICON_POSITIVE_TTL_SECS)
            .unwrap_or(false);
        if fresh && !bin_bytes.is_empty() {
            if let Ok(meta) = serde_json::from_slice::<Value>(&meta_bytes) {
                if let Some(mime) = meta["mime"].as_str() {
                    return binary_response(
                        StatusCode::OK,
                        mime,
                        bin_bytes,
                        "public, max-age=86400",
                    );
                }
            }
        }
    }

    // 2. Check negative cache
    if let Ok(neg) = state.icon_neg_cache.lock() {
        if let Some(&ts) = neg.get(&source) {
            if now_ms().saturating_sub(ts) < ICON_NEGATIVE_TTL_MS {
                return StatusCode::NO_CONTENT.into_response();
            }
        }
    }

    // 3. Extract candidate URLs from plugin manifest
    let st_clone = state.clone();
    let src_clone = source.clone();
    let manifest_opt = tokio::task::spawn_blocking(move || st_clone.manifest_value(&src_clone).ok())
        .await
        .ok()
        .flatten();
    let Some(manifest) = manifest_opt else {
        return StatusCode::NO_CONTENT.into_response();
    };

    let (origins, direct_icons) = extract_icon_origins(&manifest);
    if origins.is_empty() && direct_icons.is_empty() {
        return StatusCode::NO_CONTENT.into_response();
    }

    let Ok(session) = state
        .sessions
        .partition("__icons__", Purpose::ExternalImage)
    else {
        return StatusCode::NO_CONTENT.into_response();
    };

    // Try direct manifest icon URLs first
    for icon_url in &direct_icons {
        if let Some((mime, bytes)) = fetch_icon_image(&state, &session, icon_url).await {
            write_icon_cache(&meta_path, &bin_path, mime, &bytes);
            return binary_response(StatusCode::OK, mime, bytes, "public, max-age=86400");
        }
    }

    // Try homepage <link rel="icon"> + standard paths on each origin
    let mut tried = HashSet::new();
    for origin in origins.iter().take(2) {
        if let Some(html) = fetch_icon_html(&state, &session, origin).await {
            for link_url in parse_icon_links_from_html(&html, origin).into_iter().take(4) {
                if tried.insert(link_url.clone()) {
                    if let Some((mime, bytes)) = fetch_icon_image(&state, &session, &link_url).await
                    {
                        write_icon_cache(&meta_path, &bin_path, mime, &bytes);
                        return binary_response(
                            StatusCode::OK,
                            mime,
                            bytes,
                            "public, max-age=86400",
                        );
                    }
                }
            }
        }
        for path in ["/favicon.ico", "/apple-touch-icon.png", "/favicon.png"] {
            let candidate = format!("{origin}{path}");
            if tried.insert(candidate.clone()) {
                if let Some((mime, bytes)) = fetch_icon_image(&state, &session, &candidate).await {
                    write_icon_cache(&meta_path, &bin_path, mime, &bytes);
                    return binary_response(StatusCode::OK, mime, bytes, "public, max-age=86400");
                }
            }
        }
    }

    // Public favicon aggregator fallbacks (for CF-protected sites)
    for origin in origins.iter().take(2) {
        if let Ok(parsed) = Url::parse(origin) {
            if let Some(host) = parsed.host_str() {
                let fallbacks = [
                    format!("https://www.google.com/s2/favicons?domain={host}&sz=128"),
                    format!("https://icons.duckduckgo.com/ip3/{host}.ico"),
                ];
                for fb in fallbacks {
                    if let Some((mime, bytes)) = fetch_icon_image(&state, &session, &fb).await {
                        write_icon_cache(&meta_path, &bin_path, mime, &bytes);
                        return binary_response(
                            StatusCode::OK,
                            mime,
                            bytes,
                            "public, max-age=86400",
                        );
                    }
                }
            }
        }
    }

    if let Ok(mut neg) = state.icon_neg_cache.lock() {
        neg.insert(source, now_ms());
    }
    StatusCode::NO_CONTENT.into_response()
}

fn extract_icon_origins(manifest: &Value) -> (Vec<String>, Vec<String>) {
    let mut origins = Vec::new();
    let mut direct_icons = Vec::new();
    let mut seen = HashSet::new();

    for key in ["icon", "logo", "favicon"] {
        if let Some(u) = manifest[key].as_str() {
            if u.starts_with("https://") {
                direct_icons.push(u.to_string());
            }
        }
    }

    let mut push_origin = |raw: &str| {
        let candidate = if raw.starts_with("http://") || raw.starts_with("https://") {
            raw.to_string()
        } else {
            format!("https://{}", raw.trim_start_matches("*."))
        };
        if let Ok(parsed) = Url::parse(&candidate) {
            if let Some(host) = parsed.host_str() {
                let h = host.to_ascii_lowercase();
                if h.contains('.')
                    && !h.starts_with("api.")
                    && !h.starts_with("cdn.")
                    && !h.starts_with("img.")
                    && !h.starts_with("static.")
                {
                    let o = format!("https://{h}");
                    if seen.insert(o.clone()) {
                        origins.push(o);
                    }
                }
            }
        }
    };

    for field in ["baseUrl", "homepage", "siteUrl", "url"] {
        if let Some(s) = manifest[field].as_str() {
            push_origin(s);
        }
    }
    if let Some(url) = manifest["account"]["loginUrl"].as_str() {
        push_origin(url);
    }
    if let Some(domains) = manifest["domains"].as_array() {
        for d in domains {
            if let Some(s) = d.as_str() {
                push_origin(s);
            }
        }
    }
    (origins, direct_icons)
}

async fn fetch_icon_image(
    state: &AppState,
    session: &park_net::Session,
    raw_url: &str,
) -> Option<(&'static str, Vec<u8>)> {
    let url = Url::parse(raw_url).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    let mut headers = HeaderMap::new();
    headers.insert(
        header::ACCEPT,
        HeaderValue::from_static("image/avif,image/webp,image/png,image/svg+xml,image/x-icon,image/*;q=0.8"),
    );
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
        .execute(session, &[], req, MAX_ICON_BYTES, Duration::from_secs(4), &cancel)
        .await
        .ok()?;
    if !resp.status.is_success() || resp.body.len() < 16 {
        return None;
    }
    let header_mime = resp
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let mime = detect_image_mime(&resp.body, header_mime)?;
    Some((mime, resp.body.to_vec()))
}

async fn fetch_icon_html(
    state: &AppState,
    session: &park_net::Session,
    origin: &str,
) -> Option<String> {
    let url = Url::parse(&format!("{origin}/")).ok()?;
    let mut headers = HeaderMap::new();
    headers.insert(
        header::ACCEPT,
        HeaderValue::from_static("text/html,application/xhtml+xml;q=0.9,*/*;q=0.8"),
    );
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
        .execute(session, &[], req, MAX_HTML_BYTES, Duration::from_secs(4), &cancel)
        .await
        .ok()?;
    if !resp.status.is_success() {
        return None;
    }
    Some(String::from_utf8_lossy(&resp.body).into_owned())
}

fn parse_icon_links_from_html(html: &str, base_url: &str) -> Vec<String> {
    static LINK_RE: OnceLock<Regex> = OnceLock::new();
    static REL_RE: OnceLock<Regex> = OnceLock::new();
    static HREF_RE: OnceLock<Regex> = OnceLock::new();
    let link_re = LINK_RE.get_or_init(|| Regex::new(r"(?i)<link\b[^>]*>").unwrap());
    let rel_re =
        REL_RE.get_or_init(|| Regex::new(r#"(?i)\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#).unwrap());
    let href_re =
        HREF_RE.get_or_init(|| Regex::new(r#"(?i)\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#).unwrap());

    let Ok(base) = Url::parse(base_url) else {
        return Vec::new();
    };
    let mut scored: Vec<(String, i32)> = Vec::new();
    let mut seen = HashSet::new();

    for m in link_re.find_iter(html) {
        let tag = m.as_str();
        let rel = rel_re
            .captures(tag)
            .and_then(|c| c.get(1).or(c.get(2)).or(c.get(3)))
            .map(|m| m.as_str().to_ascii_lowercase())
            .unwrap_or_default();
        if !rel.contains("icon") {
            continue;
        }
        let raw_href = href_re
            .captures(tag)
            .and_then(|c| c.get(1).or(c.get(2)).or(c.get(3)))
            .map(|m| m.as_str().trim())
            .unwrap_or_default();
        if raw_href.is_empty() {
            continue;
        }
        let Ok(resolved) = base.join(raw_href) else {
            continue;
        };
        if resolved.scheme() != "https" {
            continue;
        }
        let href = resolved.to_string();
        if !seen.insert(href.clone()) {
            continue;
        }
        let mut score = 10;
        if rel.contains("apple-touch-icon") {
            score += 40;
        }
        let lower = href.to_ascii_lowercase();
        if lower.contains(".svg") {
            score += 35;
        } else if lower.contains(".png") {
            score += 25;
        } else if lower.contains(".webp") {
            score += 20;
        } else if lower.contains(".ico") {
            score += 5;
        }
        scored.push((href, score));
    }
    scored.sort_by(|a, b| b.1.cmp(&a.1));
    scored.into_iter().map(|(u, _)| u).collect()
}

fn write_icon_cache(meta_path: &PathBuf, bin_path: &PathBuf, mime: &str, bytes: &[u8]) {
    let _ = fs::write(bin_path, bytes);
    let _ = fs::write(meta_path, json!({ "mime": mime }).to_string());
}

pub fn detect_image_mime(bytes: &[u8], header_mime: &str) -> Option<&'static str> {
    if bytes.len() < 4 {
        return None;
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF8") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes[0] == 0x00 && bytes[1] == 0x00 && (bytes[2] == 0x01 || bytes[2] == 0x02) && bytes[3] == 0x00 {
        return Some("image/x-icon");
    }
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]);
    let trimmed = head.trim_start();
    if trimmed.starts_with("<svg") || (trimmed.starts_with("<?xml") && trimmed.contains("<svg")) {
        return Some("image/svg+xml");
    }
    let norm = header_mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let lower_head = trimmed.to_ascii_lowercase();
    if !lower_head.starts_with("<!doctype") && !lower_head.starts_with("<html") {
        return match norm.as_str() {
            "image/png" => Some("image/png"),
            "image/jpeg" | "image/jpg" => Some("image/jpeg"),
            "image/webp" => Some("image/webp"),
            "image/gif" => Some("image/gif"),
            "image/svg+xml" => Some("image/svg+xml"),
            "image/x-icon" | "image/vnd.microsoft.icon" => Some("image/x-icon"),
            "image/avif" => Some("image/avif"),
            _ => None,
        };
    }
    None
}

fn binary_response(status: StatusCode, mime: &str, bytes: Vec<u8>, cache: &'static str) -> Response {
    let mut res = (status, bytes).into_response();
    if let Ok(v) = HeaderValue::from_str(mime) {
        res.headers_mut().insert(header::CONTENT_TYPE, v);
    }
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    res.headers_mut().insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    res
}

async fn get_offline_content(
    State(_state): State<Arc<AppState>>,
    Path(_task_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))
}

async fn get_offline_file(
    State(_state): State<Arc<AppState>>,
    Path((_task_id, _file_id)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))
}
