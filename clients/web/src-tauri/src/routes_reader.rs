use crate::state::{
    hex_encode, is_stream_media_url, make_download_task_id, now_ms, random_hex,
    split_download_task_id, ApiError, AppState, MediaAuthRecord, VoiceNodeMeta,
    MEDIA_COVER_TTL_MS, MEDIA_EPHEMERAL_TTL_MS,
};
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
use percent_encoding::{percent_decode_str, utf8_percent_encode, AsciiSet, CONTROLS};
use regex::Regex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::SeekFrom,
    path::{Path as FsPath, PathBuf},
    sync::{Arc, OnceLock},
    time::{Duration, SystemTime},
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::TcpStream;
use tokio_util::io::ReaderStream;
use tokio_util::sync::CancellationToken;
use url::Url;

const PATH_SEG_ENCODE_SET: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'#')
    .add(b'%')
    .add(b'/')
    .add(b':')
    .add(b';')
    .add(b'<')
    .add(b'>')
    .add(b'?')
    .add(b'@')
    .add(b'[')
    .add(b'\\')
    .add(b']')
    .add(b'^')
    .add(b'`')
    .add(b'{')
    .add(b'|')
    .add(b'}')
    .add(b'+')
    .add(b'&')
    .add(b'=');

fn encode_url_seg(raw: &str) -> String {
    utf8_percent_encode(raw, PATH_SEG_ENCODE_SET).to_string()
}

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
            "/api/v1/offline/{taskId}/files/{*fileId}",
            get(get_offline_file),
        )
}

fn verify_offline_chapter_ready(st: &AppState, key: &ChapterKey, media: &str) -> bool {
    match media {
        "comic" => st
            .store
            .chapter_images(key.clone(), st.cache_dir.to_string_lossy().into_owned())
            .is_ok(),
        "novel" => st
            .store
            .offline_novel(key.clone(), "zh-CN".to_string(), "none".to_string())
            .is_ok(),
        "video" => st.store.video_file(key.clone()).is_ok(),
        "bundle" | "article" | "voice" => st
            .store
            .offline_bundle(key.clone())
            .map(|b| b.complete && !b.preview_only)
            .unwrap_or(false),
        _ => false,
    }
}

struct OfflineChapterHit {
    task_id: String,
    chapter_id: String,
    chapter_title: String,
    work_title: String,
    media_kind: String,
    completed: bool,
    partial: bool,
}

fn lookup_offline_chapter(
    st: &AppState,
    source: &str,
    work_id: &str,
    chapter_id: &str,
) -> Option<OfflineChapterHit> {
    let dl_info = st
        .store
        .download_row_info(source.to_string(), work_id.to_string())
        .ok()?;
    let work_meta = st
        .store
        .library_works()
        .ok()
        .and_then(|list| {
            list.into_iter()
                .find(|w| w.source == source && w.work_id == work_id)
        });
    let raw_media = work_meta
        .as_ref()
        .map(|w| w.media.as_str())
        .filter(|m| !m.is_empty())
        .unwrap_or("comic");
    let domain = work_meta.as_ref().and_then(|w| w.content_domain.as_deref());
    let work_title = work_meta
        .as_ref()
        .map(|w| w.title.clone())
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| work_id.to_string());

    let matched = dl_info
        .chapters
        .iter()
        .find(|c| c.id == chapter_id)
        .map(|c| (c.id.clone(), c.title.clone()))
        .or_else(|| {
            if chapter_id == "_" && dl_info.chapters.len() == 1 {
                dl_info
                    .chapters
                    .first()
                    .map(|c| (c.id.clone(), c.title.clone()))
            } else if chapter_id == "_" && dl_info.chapters.is_empty() {
                Some(("_".to_string(), work_title.clone()))
            } else {
                None
            }
        })?;

    let multi = dl_info.chapters.len() > 1;
    let task_id = make_download_task_id(source, work_id, Some(&matched.0), multi);
    let key = ChapterKey {
        source: source.to_string(),
        work_id: work_id.to_string(),
        chapter_id: matched.0.clone(),
    };
    let marked_done = dl_info.completed.iter().any(|c| c == &matched.0)
        || (dl_info.status == 3
            && (dl_info.chapters.iter().any(|c| c.id == matched.0)
                || (dl_info.chapters.is_empty() && matched.0 == "_")));
    let completed = marked_done && verify_offline_chapter_ready(st, &key, raw_media);
    let partial = !completed
        && (dl_info.done > 0
            || (raw_media == "comic"
                && find_pending_comic_dir(st, &key)
                    .is_some_and(|dir| !list_pending_comic_files(&dir).is_empty())));

    let media_kind = if raw_media == "bundle" {
        if domain == Some("asmr") {
            "voice".to_string()
        } else {
            "article".to_string()
        }
    } else {
        raw_media.to_string()
    };

    Some(OfflineChapterHit {
        task_id,
        chapter_id: matched.0,
        chapter_title: matched.1,
        work_title,
        media_kind,
        completed,
        partial,
    })
}

fn try_offline_cover_bytes(st: &AppState, source: &str, resource_key: &str) -> Option<Vec<u8>> {
    let prefix = format!("cover:{source}:");
    let work_id = resource_key.strip_prefix(&prefix)?;
    let source_candidates: Vec<&str> = match source {
        "local" => vec!["local", "_local"],
        "_local" => vec!["_local", "local"],
        other => vec![other],
    };
    for src in &source_candidates {
        if let Some(cov_path) = st.store.offline_work_cover_path(src, work_id) {
            if let Ok(bytes) = fs::read(&cov_path) {
                if !bytes.is_empty() {
                    return Some(bytes);
                }
            }
        }
    }
    for src in &source_candidates {
        let Ok(info) = st
            .store
            .download_row_info((*src).to_string(), work_id.to_string())
        else {
            continue;
        };
        let chapter_id = info
            .completed
            .first()
            .cloned()
            .or_else(|| info.chapters.first().map(|c| c.id.clone()))
            .unwrap_or_else(|| "_".to_string());
        let key = ChapterKey {
            source: (*src).to_string(),
            work_id: work_id.to_string(),
            chapter_id,
        };
        let cache_dir = st.cache_dir.to_string_lossy().into_owned();
        if let Ok(images) = st.store.chapter_images(key.clone(), cache_dir) {
            if images.count() > 0 {
                if let Ok(page) = images.image(0, false, false, Request::new()) {
                    if let Ok(path) = page.path() {
                        if let Ok(bytes) = fs::read(&path) {
                            if !bytes.is_empty() {
                                return Some(bytes);
                            }
                        }
                    }
                }
            }
        }
        if let Some(dir) = find_pending_comic_dir(st, &key) {
            if let Some(first) = list_pending_comic_files(&dir).first() {
                if let Ok(bytes) = fs::read(dir.join(first)) {
                    if !bytes.is_empty() {
                        return Some(bytes);
                    }
                }
            }
        }
        if let Ok(bundle) = st.store.offline_bundle(key.clone()) {
            if let Some(img_entry) = bundle.entries.iter().find(|e| e.kind == "image") {
                if let Ok(bf) = st.store.bundle_file(key, img_entry.id.clone()) {
                    if let Ok(bytes) = fs::read(&bf.path) {
                        if !bytes.is_empty() {
                            return Some(bytes);
                        }
                    }
                }
            }
        }
    }
    None
}

fn try_local_file_cover_bytes(st: &AppState, url: &str) -> Option<Vec<u8>> {
    let parsed = Url::parse(url).ok()?;
    if parsed.scheme() != "file" {
        return None;
    }
    let path = parsed.to_file_path().ok()?;
    let canon = fs::canonicalize(&path).ok()?;
    let allowed = [&st.downloads_dir, &st.cache_dir].iter().any(|root| {
        fs::canonicalize(root)
            .map(|r| canon.starts_with(&r))
            .unwrap_or(false)
    });
    if !allowed {
        return None;
    }
    let bytes = fs::read(&canon).ok()?;
    (!bytes.is_empty()).then_some(bytes)
}

async fn get_reader(
    State(state): State<Arc<AppState>>,
    Path((source, work_id, chapter_id)): Path<(String, String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let prefer_offline = matches!(
        q.get("preferOffline").map(String::as_str),
        Some("true" | "1")
    );
    let st = state.clone();
    let payload = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let manifest_res = st.manifest_value(&source);
        let offline_hit = lookup_offline_chapter(&st, &source, &work_id, &chapter_id);
        let manifest = match manifest_res {
            Ok(m) => m,
            Err(_) if offline_hit.as_ref().is_some_and(|h| h.completed || h.partial) => json!({}),
            Err(e) => return Err(e),
        };
        let mut cached_work = st.get_cached_work(&source, &work_id);
        if cached_work.is_none() {
            if let Ok(Some(stored_str)) = st.store.stored_work(source.clone(), work_id.clone()) {
                if let Ok(stored) = serde_json::from_str::<Value>(&stored_str) {
                    cached_work = Some(stored);
                }
            }
        }

        // Fast-path: when a complete local offline download matches this exact chapter and
        // preferOffline is requested (or for local imported works), return immediately with ZERO network requests.
        if prefer_offline || source == "local" {
            if let Some(ref hit) = offline_hit {
                if hit.completed && hit.chapter_id == chapter_id {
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
                    let category = cached_work
                        .as_ref()
                        .and_then(|w| {
                            w["category"]
                                .as_str()
                                .or_else(|| w["contentDomain"].as_str())
                        })
                        .or_else(|| manifest["category"].as_str())
                        .unwrap_or("other");
                    let work_title = cached_work
                        .as_ref()
                        .and_then(|w| w["title"].as_str())
                        .filter(|s| !s.trim().is_empty() && *s != work_id)
                        .or_else(|| {
                            (!hit.work_title.trim().is_empty() && hit.work_title != work_id)
                                .then_some(hit.work_title.as_str())
                        })
                        .or_else(|| {
                            (!hit.chapter_title.trim().is_empty() && hit.chapter_title != "_")
                                .then_some(hit.chapter_title.as_str())
                        })
                        .unwrap_or(&hit.work_title);
                    let ch_title = if hit.chapter_title.trim().is_empty() || hit.chapter_title == "_" {
                        work_title
                    } else {
                        &hit.chapter_title
                    };
                    let mut resp = json!({
                        "source": source,
                        "workId": work_id,
                        "chapterId": chapter_id,
                        "title": ch_title,
                        "workTitle": work_title,
                        "category": category,
                        "mediaKind": hit.media_kind,
                        "readState": read_state,
                        "pageProgress": prog.as_ref().map(|p| p.page_index),
                        "videoPosition": prog.as_ref().map(|p| p.position_seconds),
                        "duration": prog.as_ref().map(|p| p.duration_seconds),
                        "offlineCandidate": true,
                        "offlineTaskId": hit.task_id,
                        "version": 1,
                        "requestId": st.req_id(),
                    });
                    if hit.media_kind == "novel" {
                        let locale = st
                            .settings
                            .read()
                            .ok()
                            .and_then(|g| g["language"].as_str().filter(|s| !s.is_empty()).map(str::to_string))
                            .unwrap_or_else(|| "zh-CN".to_string());
                        if let Ok(doc) = st.store.offline_novel(key, locale, "none".to_string()) {
                            let paragraphs: Vec<String> = doc
                                .text
                                .split("\n\n")
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string)
                                .collect();
                            let text_len = doc.text.chars().count();
                            if !doc.title.trim().is_empty() {
                                resp["title"] = json!(doc.title);
                            }
                            resp["content"] = json!(doc.text);
                            resp["paragraphs"] = json!(paragraphs);
                            resp["textLength"] = json!(text_len);
                            resp["textOffset"] = json!(prog.as_ref().map(|p| p.page_index).unwrap_or(0));
                            if let Some(lang) = cached_work
                                .as_ref()
                                .and_then(|w| w["language"].as_str())
                                .filter(|s| !s.is_empty())
                            {
                                resp["language"] = json!(lang);
                            }
                        }
                    }
                    return Ok(resp);
                }
            }
        }

        let is_voice_source = manifest["type"].as_str() == Some("voice")
            || manifest["category"].as_str() == Some("asmr")
            || manifest["capabilities"]["voiceDirectory"] == true
            || manifest["capabilities"]["voiceResource"] == true;
        let needs_detail_fetch = cached_work.is_none()
            || (is_voice_source
                && cached_work
                    .as_ref()
                    .and_then(|w| w.get("_rawDetail"))
                    .is_none());
        if needs_detail_fetch
            && (is_voice_source
                || (manifest["capabilities"]["chapter"] == true
                    && (manifest["capabilities"]["textChapter"] == true
                        || manifest["capabilities"]["videos"] == true)))
        {
            let args = if let Some(ref cached) = cached_work {
                let mut preview = json!({
                    "id": work_id,
                    "title": cached["title"].as_str().unwrap_or(""),
                    "cover": cached["cover"].as_str().unwrap_or(""),
                    "url": cached["sourceUrl"].as_str().unwrap_or(""),
                });
                if let Some(vt) = cached.get("voiceNodeType").and_then(Value::as_str) {
                    preview["voiceNodeType"] = json!(vt);
                }
                json!([work_id, preview])
            } else {
                json!([work_id])
            };
            if let Ok(raw_detail) =
                st.browse_value(&source, park_ffi::BrowseMethod::Detail, args)
            {
                let mut norm = crate::state::normalize_work(&st, &source, &manifest, &raw_detail);
                if let Some(obj) = norm.as_object_mut() {
                    obj.insert("_rawDetail".into(), raw_detail);
                }
                st.cache_work(&norm);
                cached_work = Some(norm);
            }
        }
        let category = cached_work
            .as_ref()
            .and_then(|w| w["category"].as_str().or_else(|| w["contentDomain"].as_str()))
            .or_else(|| manifest["category"].as_str())
            .unwrap_or("other")
            .to_string();
        let mut media_kind = cached_work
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

        // Resolve cached voice directory node metadata (populate root directory once on cold open)
        let mut voice_node = st.get_voice_node(&source, &work_id, &chapter_id);
        if voice_node.is_none() && (media_kind == "voice" || is_voice_source) {
            let root_dir = cached_work
                .as_ref()
                .and_then(|w| {
                    let vr = w
                        .get("voiceRoot")
                        .or_else(|| w.get("_rawDetail").and_then(|d| d.get("voiceRoot")))?;
                    if vr["type"].as_str() == Some("directory") {
                        vr["id"]
                            .as_str()
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                            .or_else(|| Some(work_id.clone()))
                    } else {
                        None
                    }
                });
            if let Some(dir_id) = root_dir {
                if st.list_voice_dir_nodes(&source, &work_id, &dir_id).is_empty() {
                    if let Ok(v) = st.browse_value(
                        &source,
                        park_ffi::BrowseMethod::VoiceDirectory,
                        json!([work_id, dir_id, { "page": 1 }]),
                    ) {
                        let items = v["items"]
                            .as_array()
                            .cloned()
                            .unwrap_or_default();
                        let metas: Vec<VoiceNodeMeta> = items
                            .iter()
                            .enumerate()
                            .map(|(idx, ch)| {
                                let cid = ch["id"]
                                    .as_str()
                                    .or_else(|| ch["chapterId"].as_str())
                                    .map(str::to_string)
                                    .or_else(|| ch["id"].as_i64().map(|n| n.to_string()))
                                    .unwrap_or_else(|| format!("{}", idx + 1));
                                let title = ch["name"]
                                    .as_str()
                                    .or_else(|| ch["title"].as_str())
                                    .unwrap_or(&cid)
                                    .to_string();
                                let node_type = ch["type"]
                                    .as_str()
                                    .or_else(|| ch["nodeType"].as_str())
                                    .unwrap_or("other")
                                    .to_string();
                                let subtitle_ids = ch["subtitleIds"]
                                    .as_array()
                                    .map(|arr| {
                                        arr.iter()
                                            .filter_map(|x| x.as_str().map(str::to_string))
                                            .collect::<Vec<_>>()
                                    })
                                    .unwrap_or_default();
                                let subtitle_language = ch["subtitleLanguage"]
                                    .as_str()
                                    .filter(|s| !s.is_empty())
                                    .map(str::to_string);
                                VoiceNodeMeta {
                                    chapter_id: cid,
                                    title,
                                    node_type,
                                    directory_id: dir_id.clone(),
                                    subtitle_ids,
                                    subtitle_language,
                                }
                            })
                            .collect();
                        st.cache_voice_directory_nodes(&source, &work_id, &dir_id, &metas, false);
                        voice_node = st.get_voice_node(&source, &work_id, &chapter_id);
                    }
                }
            }
        }

        let voice_node_type = voice_node.as_ref().map(|n| n.node_type.as_str());
        if let Some(nt) = voice_node_type {
            match nt {
                "video" => media_kind = "video".to_string(),
                "audio" => media_kind = "voice".to_string(),
                _ => {}
            }
        } else if media_kind == "voice"
            && cached_work
                .as_ref()
                .and_then(|w| {
                    w["voiceMediaForm"].as_str().or_else(|| {
                        w.get("_rawDetail")
                            .and_then(|d| d["voiceMediaForm"].as_str())
                    })
                })
                == Some("videoOnly")
        {
            media_kind = "video".to_string();
        }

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

        let chapter_title = voice_node
            .as_ref()
            .map(|n| n.title.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                if chapter_id == "_" {
                    if media_kind == "voice" || media_kind == "video" {
                        ""
                    } else {
                        &work_title
                    }
                } else {
                    &chapter_id
                }
            });
        let mut base = json!({
            "source": source,
            "workId": work_id,
            "chapterId": chapter_id,
            "title": chapter_title,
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
        if let Some(ref vn) = voice_node {
            base["nodeType"] = json!(vn.node_type);
        }

        if let Some(nt) = voice_node.as_ref().map(|n| n.node_type.as_str()) {
            match nt {
                "other" | "directory" => {
                    return Err(ApiError::new(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "UNSUPPORTED",
                    ));
                }
                "image" => {
                    let bytes = st
                        .service
                        .voice_attachment(
                            source.clone(),
                            work_id.clone(),
                            chapter_id.clone(),
                            Request::new(),
                        )
                        .map_err(ApiError::from)?;
                    let mime = detect_image_mime(&bytes, "").unwrap_or("image/jpeg");
                    let auth = st.authorize_inline_media(
                        &source,
                        &format!("vimg:{source}:{work_id}:{chapter_id}"),
                        mime,
                        bytes,
                    );
                    base["mediaKind"] = json!("comic");
                    base["pages"] = json!([{
                        "index": 0,
                        "mediaAuthorization": auth,
                    }]);
                    return Ok(base);
                }
                "script" | "subtitle" => {
                    let bytes = st
                        .service
                        .voice_attachment(
                            source.clone(),
                            work_id.clone(),
                            chapter_id.clone(),
                            Request::new(),
                        )
                        .map_err(ApiError::from)?;
                    let text = String::from_utf8_lossy(&bytes).into_owned();
                    base["mediaKind"] = json!("article");
                    base["content"] = json!(text);
                    return Ok(base);
                }
                _ => {}
            }
        }

        if let Some(ref hit) = offline_hit {
            if hit.completed {
                base["offlineTaskId"] = json!(hit.task_id);
            } else if hit.partial {
                base["partialOfflineTaskId"] = json!(hit.task_id);
            }
        }

        // Helper for falling back to verified local offline files if live upstream fetch fails
        // (e.g. when network is offline even after online retry).
        let offline_fallback = |mut b: Value| -> Option<Value> {
            let hit = offline_hit.as_ref()?;
            if hit.completed && hit.chapter_id == chapter_id {
                b["offlineCandidate"] = json!(true);
                b["offlineTaskId"] = json!(hit.task_id);
                b["mediaKind"] = json!(hit.media_kind);
                return Some(b);
            }
            None
        };

        if media_kind == "article" {
            let raw_detail = cached_work
                .as_ref()
                .and_then(|w| w.get("_rawDetail"))
                .filter(|d| d.get("blocks").and_then(Value::as_array).is_some())
                .cloned();
            let detail = match raw_detail {
                Some(d) => d,
                None => match st.browse_value(
                    &source,
                    park_ffi::BrowseMethod::Detail,
                    json!([work_id]),
                ) {
                    Ok(d) => {
                        let mut norm = crate::state::normalize_work(&st, &source, &manifest, &d);
                        if let Some(obj) = norm.as_object_mut() {
                            obj.insert("_rawDetail".into(), d.clone());
                        }
                        st.cache_work(&norm);
                        d
                    }
                    Err(e) => {
                        if let Some(fb) = offline_fallback(base) {
                            return Ok(fb);
                        }
                        return Err(e);
                    }
                },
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
            let doc = match st
                .service
                .novel_chapter(st.store.clone(), key, locale, "none".into(), Request::new())
            {
                Ok(d) => d,
                Err(e) => {
                    if let Some(fb) = offline_fallback(base) {
                        return Ok(fb);
                    }
                    return Err(ApiError::from(e));
                }
            };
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
                    let mut primary_format: Option<&'static str> = None;
                    let mut last_play_err: Option<park_ffi::SourceFailure> = None;
                    for (idx, opt) in opts.into_iter().enumerate() {
                        match lines.play(idx as i32, Request::new()) {
                            Ok(sess) => {
                                let local_url = sess.local_url();
                                let fmt = if local_url.to_ascii_lowercase().contains(".m3u8") {
                                    "hls"
                                } else {
                                    "mp4"
                                };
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
                                    primary_format = Some(fmt);
                                }
                                choices.push(json!({
                                    "id": idx.to_string(),
                                    "label": opt.label,
                                    "preferred": opt.preferred,
                                    "mirrors": 1,
                                    "format": fmt,
                                    "mediaAuthorization": auth,
                                }));
                            }
                            Err(err) => {
                                last_play_err = Some(err);
                            }
                        }
                    }
                    if primary_auth.is_none() {
                        if let Some(err) = last_play_err {
                            return Err(ApiError::from(err));
                        }
                        return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
                    }
                    base["mediaChoices"] = Value::Array(choices);
                    if let Some(pa) = primary_auth {
                        base["mediaAuthorization"] = pa;
                    }
                    if let Some(fmt) = primary_format {
                        base["format"] = json!(fmt);
                    }
                    if is_voice_source || media_kind == "voice" || voice_node.is_some() {
                        let subtitles = load_voice_subtitles(
                            &st,
                            &source,
                            &work_id,
                            &chapter_id,
                            voice_node.as_ref(),
                            cached_work.as_ref(),
                        );
                        if !subtitles.is_empty() {
                            base["subtitles"] = Value::Array(subtitles);
                        }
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
                                    android_seed_consumed: false,
                                },
                            );
                        }
                        return Err(ApiError::with_details(
                            StatusCode::FORBIDDEN,
                            "VERIFICATION_REQUIRED",
                            json!({ "verificationId": vid }),
                        ));
                    }
                    if let Some(fb) = offline_fallback(base) {
                        return Ok(fb);
                    }
                    return Err(ApiError::from(e));
                }
            }
        }

        // Default: comic / gallery / manga images via native park-ffi ChapterImages
        let ch_images = match st.service.comic_chapter(st.store.clone(), key.clone(), Request::new()) {
            Ok(img) => img,
            Err(e) => {
                if let Some(fb) = offline_fallback(base.clone()) {
                    return Ok(fb);
                }
                if let Ok(offline_img) = st
                    .store
                    .chapter_images(key, st.cache_dir.to_string_lossy().into_owned())
                {
                    offline_img
                } else {
                    return Err(ApiError::from(e));
                }
            }
        };
        let count = ch_images.count().max(0);
        let aspects = ch_images.aspects();
        let handle_id = format!("ch_{}", random_hex(10));
        st.put_comic_chapter(handle_id.clone(), ch_images);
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
                                android_seed_consumed: false,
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
    let now = now_ms();
    let mut record = state.touch_and_get_media_auth(auth_id);
    if record.is_none() {
        if let (Some(src), Some(rkey)) = (body["source"].as_str(), body["resourceKey"].as_str()) {
            let st = state.clone();
            let src_s = src.to_string();
            let rkey_s = rkey.to_string();
            record = tokio::task::spawn_blocking(move || st.reauthorize_stored_cover(&src_s, &rkey_s))
                .await
                .ok()
                .flatten();
        }
    }
    let record = record.ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;

    // Reuse an already-issued token for the same authorizationId (e.g., 20 sprite-sheet
    // thumbnails sharing one sheet URL) so the browser deduplicates the image via HTTP cache.
    if let Some(existing_token) = record.issued_token.as_ref() {
        if let Ok(mut tmap) = state.media_tokens.lock() {
            if let Some(trec) = tmap.get_mut(existing_token) {
                if trec.expires_at > now + 300_000 {
                    let ttl = if trec.pinned_cover {
                        MEDIA_COVER_TTL_MS
                    } else {
                        MEDIA_EPHEMERAL_TTL_MS
                    };
                    trec.last_used_at = now;
                    trec.expires_at = trec.expires_at.max(now + ttl);
                    return Ok(Json(json!({
                        "token": existing_token,
                        "expiresAt": trec.expires_at,
                        "requestId": state.req_id(),
                    })));
                }
            }
        }
    }

    let token = format!("mt_{}", random_hex(14));
    let ttl = if record.pinned_cover {
        MEDIA_COVER_TTL_MS
    } else {
        MEDIA_EPHEMERAL_TTL_MS
    };
    let expires_at = now + ttl;
    let mut rec = record;
    rec.expires_at = expires_at;
    rec.last_used_at = now;
    rec.issued_token = Some(token.clone());
    state.insert_media_token(token.clone(), rec);
    if let Ok(mut amap) = state.media_auths.lock() {
        if let Some(arec) = amap.get_mut(auth_id) {
            arec.issued_token = Some(token.clone());
            arec.last_used_at = now;
            arec.expires_at = arec.expires_at.max(expires_at);
        }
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
    let now = now_ms();
    let mut expires_at = now + MEDIA_EPHEMERAL_TTL_MS;
    let mut found = false;
    if let Ok(mut tmap) = state.media_tokens.lock() {
        if let Some(rec) = tmap.get_mut(&token) {
            let ttl = if rec.pinned_cover {
                MEDIA_COVER_TTL_MS
            } else {
                MEDIA_EPHEMERAL_TTL_MS
            };
            expires_at = now + ttl;
            rec.last_used_at = now;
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
        .touch_and_get_media_record(&token)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;

    // 0. Inline memory payload (WebVTT subtitles, voice attachment images)
    if let Some((ref mime, ref bytes)) = rec.inline_bytes {
        return Ok(binary_response(
            StatusCode::OK,
            mime,
            bytes.clone(),
            "private, max-age=3600",
        ));
    }

    // 1. Comic page via native ChapterImages (handles descrambling + disk/mem cache)
    if let Some((handle_id, page_idx)) = rec.comic_page.clone() {
        let ch = state
            .get_comic_chapter(&handle_id)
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
    let wants_stream = is_stream_media_url(&rec.url, rec.headers.as_ref());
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
    //    Falls back to local offline downloaded artwork for `cover:{source}:{workId}` when disconnected.
    if rec.url.is_empty() {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
    }
    let st = state.clone();
    let source = rec.source.clone();
    let url = rec.url.clone();
    let rkey = rec.resource_key.clone();
    let bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, ApiError> {
        if url == "offline://cover" || url.starts_with("file://") || source == "local" || source == "_local" {
            if let Some(bytes) = try_offline_cover_bytes(&st, &source, &rkey) {
                return Ok(bytes);
            }
            if let Some(bytes) = try_local_file_cover_bytes(&st, &url) {
                return Ok(bytes);
            }
            return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
        }
        let remote_res = (|| -> Result<Vec<u8>, ApiError> {
            let images = st
                .service
                .source_images(source.clone(), st.store.clone(), Request::new())
                .map_err(ApiError::from)?;
            let page = images.load(url, Request::new()).map_err(ApiError::from)?;
            let path = page.path().map_err(ApiError::from)?;
            fs::read(&path).map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))
        })();
        match remote_res {
            Ok(b) => Ok(b),
            Err(err) => {
                if rkey.starts_with("cover:") {
                    if let Some(local_cover) = try_offline_cover_bytes(&st, &source, &rkey) {
                        return Ok(local_cover);
                    }
                }
                Err(err)
            }
        }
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
    if !resp.headers().contains_key(header::ACCEPT_RANGES) {
        resp.headers_mut()
            .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    }
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    Ok(resp)
}

fn strip_file_ext(name: &str) -> &str {
    let trimmed = name.trim();
    match trimmed.rfind('.') {
        Some(idx) if idx > 0 => &trimmed[..idx],
        _ => trimmed,
    }
}

fn format_vtt_time(ms: i64) -> String {
    let clamped = ms.max(0);
    let hours = clamped / 3_600_000;
    let minutes = (clamped % 3_600_000) / 60_000;
    let seconds = (clamped % 60_000) / 1_000;
    let millis = clamped % 1_000;
    format!("{hours:02}:{minutes:02}:{seconds:02}.{millis:03}")
}

fn voice_cues_to_vtt(cues: &[park_ffi::VoiceCue]) -> String {
    let mut out = String::from("WEBVTT\n\n");
    for (idx, cue) in cues.iter().enumerate() {
        let start = cue.start_ms.max(0);
        let end = cue.end_ms.filter(|&e| e > start).unwrap_or_else(|| {
            cues.get(idx + 1)
                .map(|next| next.start_ms)
                .filter(|&ns| ns > start)
                .unwrap_or(start + 5_000)
        });
        out.push_str(&format_vtt_time(start));
        out.push_str(" --> ");
        out.push_str(&format_vtt_time(end));
        out.push('\n');
        out.push_str(&cue.text.replace("\r\n", "\n"));
        out.push_str("\n\n");
    }
    out
}

fn load_voice_subtitles(
    st: &AppState,
    source: &str,
    work_id: &str,
    chapter_id: &str,
    voice_node: Option<&VoiceNodeMeta>,
    cached_work: Option<&Value>,
) -> Vec<Value> {
    let mut candidates: Vec<(String, Option<String>, Option<String>)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    let mut push_candidate = |id: String, label: Option<String>, lang: Option<String>| {
        if id.is_empty() || !seen.insert(id.clone()) || candidates.len() >= 20 {
            return;
        }
        candidates.push((id, label, lang));
    };

    if let Some(vn) = voice_node {
        for sub_id in &vn.subtitle_ids {
            let meta = st.get_voice_node(source, work_id, sub_id);
            push_candidate(
                sub_id.clone(),
                meta.as_ref().map(|m| m.title.clone()),
                meta.as_ref().and_then(|m| m.subtitle_language.clone()),
            );
        }
        if !vn.directory_id.is_empty() {
            let audio_stem = strip_file_ext(&vn.title).to_ascii_lowercase();
            let siblings = st.list_voice_dir_nodes(source, work_id, &vn.directory_id);
            for sib in siblings {
                if sib.node_type != "subtitle" {
                    continue;
                }
                let sib_stem = strip_file_ext(&sib.title).to_ascii_lowercase();
                if !audio_stem.is_empty()
                    && (sib_stem == audio_stem
                        || sib_stem.starts_with(&format!("{audio_stem}."))
                        || audio_stem.starts_with(&format!("{sib_stem}.")))
                {
                    push_candidate(
                        sib.chapter_id,
                        Some(sib.title),
                        sib.subtitle_language,
                    );
                }
            }
        }
    }

    if let Some(work) = cached_work {
        let raw_subs = work
            .get("voiceSubtitles")
            .or_else(|| work.get("_rawDetail").and_then(|d| d.get("voiceSubtitles")));
        if let Some(map) = raw_subs.and_then(Value::as_object) {
            if let Some(arr) = map.get(chapter_id).and_then(Value::as_array) {
                for item in arr {
                    if let Some(sid) = item.as_str() {
                        push_candidate(sid.to_string(), None, None);
                    } else if let Some(sid) = item["id"].as_str() {
                        push_candidate(
                            sid.to_string(),
                            item["label"]
                                .as_str()
                                .or_else(|| item["name"].as_str())
                                .map(str::to_string),
                            item["language"].as_str().map(str::to_string),
                        );
                    }
                }
            }
        } else if let Some(arr) = raw_subs.and_then(Value::as_array) {
            for item in arr {
                if let Some(sid) = item.as_str() {
                    push_candidate(sid.to_string(), None, None);
                } else if let Some(sid) = item["id"].as_str() {
                    push_candidate(
                        sid.to_string(),
                        item["label"]
                            .as_str()
                            .or_else(|| item["name"].as_str())
                            .map(str::to_string),
                        item["language"].as_str().map(str::to_string),
                    );
                }
            }
        }
    }

    let mut tracks = Vec::new();
    for (idx, (sub_id, label_opt, lang_opt)) in candidates.into_iter().enumerate() {
        let Ok(cues) = st.service.voice_subtitles(
            source.to_string(),
            work_id.to_string(),
            sub_id.clone(),
            Request::new(),
        ) else {
            continue;
        };
        if cues.is_empty() {
            continue;
        }
        let vtt = voice_cues_to_vtt(&cues);
        let auth = st.authorize_inline_media(
            source,
            &format!("vsub:{source}:{work_id}:{chapter_id}:{idx}"),
            "text/vtt; charset=utf-8",
            vtt.into_bytes(),
        );
        let fallback_label = sub_id
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("字幕 {}", idx + 1));
        let label = label_opt
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(fallback_label);
        let mut row = json!({
            "label": label,
            "mediaAuthorization": auth,
        });
        if let Some(lang) = lang_opt.filter(|s| !s.trim().is_empty()) {
            row["language"] = json!(lang);
        }
        tracks.push(row);
    }
    tracks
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

fn sha256_hex(input: &str) -> String {
    hex_encode(&Sha256::digest(input.as_bytes()))
}

/// Lightweight primary-key chapter resolver for per-file serving (never scans `library_works()`).
fn resolve_offline_chapter_key(st: &AppState, task_id: &str) -> Result<ChapterKey, ApiError> {
    let (source, work_id, chapter_opt) = split_download_task_id(task_id)?;
    let chapter_id = match chapter_opt {
        Some(ch_id) => ch_id,
        None => {
            let info = st
                .store
                .download_row_info(source.clone(), work_id.clone())
                .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
            info.completed
                .first()
                .cloned()
                .or_else(|| info.chapters.first().map(|c| c.id.clone()))
                .unwrap_or_else(|| "_".to_string())
        }
    };
    Ok(ChapterKey {
        source,
        work_id,
        chapter_id,
    })
}

fn resolve_offline_chapter_meta(
    st: &AppState,
    task_id: &str,
) -> Result<(ChapterKey, String, Option<String>, String, String, bool), ApiError> {
    let (source, work_id, chapter_opt) = split_download_task_id(task_id)?;
    let info = st
        .store
        .download_row_info(source.clone(), work_id.clone())
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;

    // Fast single-row lookup from `works` table first; only fall back to scanning `library_works()`
    // if essential metadata (title / media) is absent.
    let stored: Option<Value> = st
        .store
        .stored_work(source.clone(), work_id.clone())
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    let mut media = stored
        .as_ref()
        .and_then(|w| {
            w["mediaKind"]
                .as_str()
                .or_else(|| w["media"].as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_default();
    let mut domain = stored
        .as_ref()
        .and_then(|w| {
            w["contentDomain"]
                .as_str()
                .or_else(|| w["category"].as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    let mut work_title = stored
        .as_ref()
        .and_then(|w| w["title"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_default();

    if media.is_empty() || work_title.is_empty() {
        if let Some(work_meta) = st
            .store
            .library_works()
            .ok()
            .and_then(|list| list.into_iter().find(|w| w.source == source && w.work_id == work_id))
        {
            if media.is_empty() && !work_meta.media.is_empty() {
                media = work_meta.media;
            }
            if domain.is_none() {
                domain = work_meta.content_domain;
            }
            if work_title.is_empty() && !work_meta.title.trim().is_empty() {
                work_title = work_meta.title;
            }
        }
    }
    if media.is_empty() {
        media = "comic".to_string();
    }
    if work_title.is_empty() {
        work_title = work_id.clone();
    }

    let chosen_ch = match chapter_opt {
        Some(ch_id) => info
            .chapters
            .iter()
            .find(|c| c.id == ch_id)
            .map(|c| (c.id.clone(), c.title.clone()))
            .unwrap_or_else(|| (ch_id.clone(), ch_id)),
        None => info
            .completed
            .first()
            .and_then(|cid| {
                info.chapters
                    .iter()
                    .find(|c| &c.id == cid)
                    .map(|c| (c.id.clone(), c.title.clone()))
            })
            .or_else(|| {
                info.chapters
                    .first()
                    .map(|c| (c.id.clone(), c.title.clone()))
            })
            .unwrap_or_else(|| ("_".to_string(), work_title.clone())),
    };
    let is_completed = info.completed.iter().any(|c| c == &chosen_ch.0)
        || (info.status == 3
            && (info.chapters.iter().any(|c| c.id == chosen_ch.0)
                || (info.chapters.is_empty() && chosen_ch.0 == "_")));

    let key = ChapterKey {
        source,
        work_id,
        chapter_id: chosen_ch.0,
    };
    Ok((key, media, domain, work_title, chosen_ch.1, is_completed))
}

fn find_pending_comic_dir(st: &AppState, key: &ChapterKey) -> Option<PathBuf> {
    let root = st
        .downloads_dir
        .join(sha256_hex(&key.source))
        .join(sha256_hex(&key.work_id))
        .join(sha256_hex(&key.chapter_id));
    let canonical_dl = st.downloads_dir.canonicalize().ok()?;
    let canonical_dir = root.canonicalize().ok()?;
    if canonical_dir.starts_with(&canonical_dl) && canonical_dir.is_dir() {
        Some(canonical_dir)
    } else {
        None
    }
}

fn list_pending_comic_files(chapter_dir: &FsPath) -> Vec<String> {
    let mut files: Vec<String> = Vec::new();
    if let Ok(raw) = fs::read_to_string(chapter_dir.join("pending.json")) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(arr) = val["files"].as_array() {
                for item in arr {
                    if let Some(name) = item.as_str().filter(|s| !s.is_empty()) {
                        let p = chapter_dir.join(name);
                        if p.is_file() {
                            files.push(name.to_string());
                        }
                    }
                }
            }
        }
    }
    if files.is_empty() {
        if let Ok(rd) = fs::read_dir(chapter_dir) {
            for entry in rd.flatten() {
                if let Some(name) = entry.file_name().to_str() {
                    let lower = name.to_ascii_lowercase();
                    if entry.path().is_file()
                        && (lower.ends_with(".img")
                            || lower.ends_with(".jpg")
                            || lower.ends_with(".jpeg")
                            || lower.ends_with(".png")
                            || lower.ends_with(".webp")
                            || lower.ends_with(".gif"))
                    {
                        files.push(name.to_string());
                    }
                }
            }
            files.sort();
        }
    }
    files
}

fn match_whitelisted_bundle_file(bundle: &park_ffi::BundleFile, rel_req: &str) -> Option<PathBuf> {
    let clean = rel_req.trim_start_matches('/').replace('\\', "/");
    if clean.is_empty() || clean.split('/').any(|seg| seg.is_empty() || seg == "." || seg == "..") {
        return None;
    }
    let decoded = percent_decode_str(&clean).decode_utf8_lossy().into_owned();
    let main_path = PathBuf::from(&bundle.path);
    let base_dir = main_path.parent()?;
    for candidate in std::iter::once(&bundle.path).chain(bundle.resources.iter()) {
        let cand_path = PathBuf::from(candidate);
        if let Ok(rel) = cand_path.strip_prefix(base_dir) {
            let rel_norm = rel.to_string_lossy().replace('\\', "/");
            if rel_norm == clean || rel_norm == decoded {
                if cand_path.is_file() {
                    return Some(cand_path);
                }
            }
        }
    }
    None
}

async fn get_offline_content(
    State(state): State<Arc<AppState>>,
    Path(task_id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let allow_incomplete = matches!(
        q.get("allowIncomplete").map(String::as_str),
        Some("true" | "1")
    );
    let st = state.clone();
    let tid = task_id.clone();
    let payload = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let (key, media, domain, work_title, chapter_title, is_completed) =
            resolve_offline_chapter_meta(&st, &tid)?;
        let prog = st.store.read(key.clone()).ok().flatten();
        let enc_task = encode_url_seg(&tid);
        let stored_work_val: Option<Value> = st
            .store
            .stored_work(key.source.clone(), key.work_id.clone())
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());

        let (origin_source, origin_work_id, eh_url) =
            if key.source == "local" || key.source == "_local" {
                let eh_gid = stored_work_val
                    .as_ref()
                    .and_then(|w| w["ehGid"].as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
                    .map(str::to_string)
                    .or_else(|| {
                        key.work_id
                            .strip_prefix("eh-")
                            .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
                            .map(str::to_string)
                    });
                let eh_token = stored_work_val
                    .as_ref()
                    .and_then(|w| w["ehToken"].as_str())
                    .map(str::trim)
                    .filter(|s| s.len() >= 6 && s.chars().all(|c| c.is_ascii_hexdigit()))
                    .map(str::to_string);
                if let (Some(gid), Some(tok)) = (eh_gid, eh_token) {
                    (
                        Some("ehentai".to_string()),
                        Some(format!("{gid}/{tok}")),
                        Some(format!("https://e-hentai.org/g/{gid}/{tok}/")),
                    )
                } else {
                    (None, None, None)
                }
            } else {
                (Some(key.source.clone()), Some(key.work_id.clone()), None)
            };

        let source_url: Option<String> = eh_url
            .or_else(|| {
                st.get_cached_post(&key.source, &key.work_id).and_then(|p| {
                    p["url"]
                        .as_str()
                        .or_else(|| p["sourceUrl"].as_str())
                        .filter(|s| !s.trim().is_empty())
                        .map(str::to_string)
                })
            })
            .or_else(|| {
                st.get_cached_work(&key.source, &key.work_id).and_then(|w| {
                    w["url"]
                        .as_str()
                        .or_else(|| w["sourceUrl"].as_str())
                        .filter(|s| !s.trim().is_empty())
                        .map(str::to_string)
                })
            })
            .or_else(|| {
                stored_work_val.as_ref().and_then(|w| {
                    w["url"]
                        .as_str()
                        .or_else(|| w["sourceUrl"].as_str())
                        .filter(|s| !s.trim().is_empty())
                        .map(str::to_string)
                })
            })
            .or_else(|| {
                st.manifest_value(&key.source).ok().and_then(|m| {
                    m["homepage"]
                        .as_str()
                        .or_else(|| m["baseUrl"].as_str())
                        .filter(|s| !s.trim().is_empty())
                        .map(str::to_string)
                })
            });

        let mut base = json!({
            "taskId": tid,
            "source": key.source,
            "workId": key.work_id,
            "chapterId": key.chapter_id,
            "title": if chapter_title.is_empty() { &key.chapter_id } else { &chapter_title },
            "workTitle": work_title,
            "mediaKind": media,
            "incomplete": !is_completed,
            "pages": [],
            "files": [],
            "version": 1,
            "requestId": st.req_id(),
        });
        if let Some(ref su) = source_url {
            base["sourceUrl"] = json!(su);
        }
        if let (Some(ref os), Some(ref ow)) = (&origin_source, &origin_work_id) {
            base["originSource"] = json!(os);
            base["originWorkId"] = json!(ow);
        }
        let is_post_origin = stored_work_val.as_ref().is_some_and(|w| {
            w["presentation"].as_str() == Some("post") || w["kind"].as_str() == Some("post")
        }) || media == "article";
        if is_post_origin {
            base["originPresentation"] = json!("post");
        }
        if let Some(ref p) = prog {
            base["pageProgress"] = json!(p.page_index);
            base["videoPosition"] = json!(p.position_seconds);
        }

        match media.as_str() {
            "comic" => {
                let cache_dir = st.cache_dir.to_string_lossy().into_owned();
                match st.store.chapter_images(key.clone(), cache_dir) {
                    Ok(images) => {
                        let count = images.count().max(0) as usize;
                        let aspects = images.aspects();
                        let cache_key = format!(
                            "offline:{}:{}:{}",
                            key.source, key.work_id, key.chapter_id
                        );
                        st.put_comic_chapter(format!("offline_task:{tid}"), images.clone());
                        st.put_comic_chapter(cache_key, images);
                        let pages: Vec<Value> = (0..count)
                            .map(|idx| {
                                let mut obj = json!({
                                    "index": idx,
                                    "url": format!("/api/v1/offline/{enc_task}/files/page-{idx}"),
                                });
                                if let Some(&ratio) = aspects.get(idx) {
                                    if ratio > 0.0 && ratio.is_finite() {
                                        obj["aspect"] = json!(ratio);
                                    }
                                }
                                obj
                            })
                            .collect();
                        base["pages"] = Value::Array(pages);
                        base["totalCount"] = json!(count);
                        base["incomplete"] = json!(!is_completed);
                        Ok(base)
                    }
                    Err(_) if allow_incomplete => {
                        let dir = find_pending_comic_dir(&st, &key)
                            .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
                        let pending_files = list_pending_comic_files(&dir);
                        if pending_files.is_empty() {
                            return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
                        }
                        let pages: Vec<Value> = pending_files
                            .iter()
                            .enumerate()
                            .map(|(idx, fname)| {
                                json!({
                                    "index": idx,
                                    "url": format!(
                                        "/api/v1/offline/{enc_task}/files/pending-{}",
                                        encode_url_seg(fname)
                                    ),
                                })
                            })
                            .collect();
                        base["totalCount"] = json!(pages.len());
                        base["pages"] = Value::Array(pages);
                        base["incomplete"] = json!(true);
                        Ok(base)
                    }
                    Err(e) => Err(ApiError::from(e)),
                }
            }
            "novel" => {
                let locale = st
                    .settings
                    .read()
                    .ok()
                    .and_then(|g| g["language"].as_str().filter(|s| !s.is_empty()).map(str::to_string))
                    .unwrap_or_else(|| "zh-CN".to_string());
                let doc = st.store.offline_novel(key, locale, "none".to_string())?;
                let paragraphs: Vec<String> = doc
                    .text
                    .split("\n\n")
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect();
                if !doc.title.is_empty() {
                    base["title"] = json!(doc.title);
                }
                base["paragraphs"] = json!(paragraphs);
                base["content"] = json!(doc.text);
                base["incomplete"] = json!(false);
                Ok(base)
            }
            "video" => {
                let bf = st.store.video_file(key)?;
                let fname = FsPath::new(&bf.path)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
                base["mediaUrl"] = json!(format!(
                    "/api/v1/offline/{enc_task}/files/{}",
                    encode_url_seg(fname)
                ));
                base["incomplete"] = json!(false);
                Ok(base)
            }
            "bundle" | "article" | "voice" => {
                let bundle = st.store.offline_bundle(key.clone())?;
                let effective_media = if domain.as_deref() == Some("asmr")
                    || bundle.kind.eq_ignore_ascii_case("voice")
                {
                    "voice"
                } else if !bundle.blocks.is_empty() {
                    "article"
                } else if bundle.entries.iter().any(|e| e.kind == "audio") {
                    "voice"
                } else if bundle.entries.iter().any(|e| e.kind == "video") {
                    "video"
                } else {
                    "article"
                };
                base["mediaKind"] = json!(effective_media);
                if effective_media == "article" {
                    base["originPresentation"] = json!("post");
                }
                base["previewOnly"] = json!(bundle.preview_only);
                base["incomplete"] = json!(!bundle.complete);

                let mut entry_urls: HashMap<String, String> = HashMap::new();
                let mut files_out: Vec<Value> = Vec::new();
                let mut primary_media_url: Option<String> = None;

                for (idx, entry) in bundle.entries.iter().enumerate() {
                    if let Ok(bf) = st.store.bundle_file(key.clone(), entry.id.clone()) {
                        let url = if FsPath::new(&bf.path)
                            .extension()
                            .is_some_and(|e| e.eq_ignore_ascii_case("m3u8"))
                        {
                            let fname = FsPath::new(&bf.path)
                                .file_name()
                                .and_then(|s| s.to_str())
                                .unwrap_or("index.m3u8");
                            format!(
                                "/api/v1/offline/{enc_task}/files/bundle-hls/{}/{}",
                                encode_url_seg(&entry.id),
                                encode_url_seg(fname)
                            )
                        } else {
                            format!(
                                "/api/v1/offline/{enc_task}/files/bundle-{}",
                                encode_url_seg(&entry.id)
                            )
                        };
                        if primary_media_url.is_none()
                            && matches!(entry.kind.as_str(), "audio" | "video")
                        {
                            primary_media_url = Some(url.clone());
                        }
                        files_out.push(json!({
                            "id": idx,
                            "url": url,
                            "kind": entry.kind,
                            "name": entry.name,
                        }));
                        entry_urls.insert(entry.id.clone(), url);
                    }
                }

                if !bundle.blocks.is_empty() {
                    let mut out_blocks = Vec::new();
                    for blk in &bundle.blocks {
                        match blk.kind.as_str() {
                            "text" => {
                                if let Some(ref txt) = blk.text {
                                    out_blocks.push(json!({ "type": "text", "text": txt }));
                                }
                            }
                            "image" | "video" | "audio" => {
                                if let Some(url) =
                                    blk.asset.as_deref().and_then(|id| entry_urls.get(id))
                                {
                                    let btype = if blk.kind == "audio" {
                                        "video"
                                    } else {
                                        blk.kind.as_str()
                                    };
                                    out_blocks.push(json!({ "type": btype, "url": url }));
                                }
                            }
                            _ => {}
                        }
                    }
                    base["blocks"] = Value::Array(out_blocks);
                } else if let Some(url) = primary_media_url {
                    base["mediaUrl"] = json!(url);
                }
                base["files"] = Value::Array(files_out);
                Ok(base)
            }
            _ => Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND")),
        }
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    Ok(Json(payload))
}

fn sniff_offline_mime(path: &FsPath, head: &[u8]) -> &'static str {
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        match ext.to_ascii_lowercase().as_str() {
            "m3u8" => return "application/vnd.apple.mpegurl",
            "ts" => return "video/mp2t",
            "m4s" | "mp4" => return "video/mp4",
            "webm" => return "video/webm",
            "mkv" => return "video/x-matroska",
            "mp3" => return "audio/mpeg",
            "m4a" => return "audio/mp4",
            "ogg" => return "audio/ogg",
            "flac" => return "audio/flac",
            "wav" => return "audio/wav",
            "vtt" => return "text/vtt; charset=utf-8",
            "srt" | "lrc" | "txt" => return "text/plain; charset=utf-8",
            "jpg" | "jpeg" => return "image/jpeg",
            "png" => return "image/png",
            "webp" => return "image/webp",
            "gif" => return "image/gif",
            "avif" => return "image/avif",
            "pdf" => return "application/pdf",
            "zip" => return "application/zip",
            _ => {}
        }
    }
    if head.len() >= 8 && &head[0..8] == b"\x89PNG\r\n\x1a\n" {
        return "image/png";
    }
    if head.len() >= 3 && head[0] == 0xFF && head[1] == 0xD8 && head[2] == 0xFF {
        return "image/jpeg";
    }
    if head.len() >= 6 && (&head[0..6] == b"GIF87a" || &head[0..6] == b"GIF89a") {
        return "image/gif";
    }
    if head.len() >= 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"WEBP" {
        return "image/webp";
    }
    if head.len() >= 12 && &head[4..8] == b"ftyp" {
        if &head[8..12] == b"avif" || &head[8..12] == b"avis" {
            return "image/avif";
        }
        return "video/mp4";
    }
    if head.starts_with(b"#EXTM3U") {
        return "application/vnd.apple.mpegurl";
    }
    "application/octet-stream"
}

fn parse_byte_range(header_val: &str, total: u64) -> Option<(u64, u64)> {
    if total == 0 {
        return None;
    }
    let spec = header_val.trim().strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;
    if start_s.is_empty() {
        let suffix: u64 = end_s.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1));
    }
    let start: u64 = start_s.parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if end_s.is_empty() {
        total - 1
    } else {
        end_s.parse::<u64>().ok()?.min(total - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

async fn get_offline_file(
    State(state): State<Arc<AppState>>,
    method: Method,
    headers: HeaderMap,
    Path((task_id, raw_file_id)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let file_id = raw_file_id.trim_start_matches('/').to_string();
    if file_id.is_empty() {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
    }

    let is_immutable_page = file_id.starts_with("page-");
    let cache_control = if is_immutable_page {
        "private, max-age=3600, immutable"
    } else {
        "private, max-age=300"
    };

    // Zero-SQLite, zero-ImagePool fast path for cached unmodified local comic pages.
    let mut fast_path: Option<PathBuf> = None;
    if let Some(idx_str) = file_id.strip_prefix("page-") {
        if let Ok(idx) = idx_str.parse::<i32>() {
            let task_cache_key = format!("offline_task:{task_id}");
            if let Some(images) = state.get_comic_chapter(&task_cache_key) {
                if let Some(direct) = images.direct_offline_file(idx) {
                    fast_path = Some(PathBuf::from(direct));
                }
            }
        }
    }

    let resolved_path: PathBuf = match fast_path {
        Some(p) => p,
        None => {
            let st = state.clone();
            let tid = task_id.clone();
            let fid = file_id.clone();
            tokio::task::spawn_blocking(move || -> Result<PathBuf, ApiError> {
                if let Some(idx_str) = fid.strip_prefix("page-") {
                    let idx: i32 = idx_str
                        .parse()
                        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
                    let task_cache_key = format!("offline_task:{tid}");
                    let images = match st.get_comic_chapter(&task_cache_key) {
                        Some(img) => img,
                        None => {
                            let key = resolve_offline_chapter_key(&st, &tid)?;
                            let cache_key =
                                format!("offline:{}:{}:{}", key.source, key.work_id, key.chapter_id);
                            let img = match st.get_comic_chapter(&cache_key) {
                                Some(cached) => cached,
                                None => {
                                    let loaded = st.store.chapter_images(
                                        key,
                                        st.cache_dir.to_string_lossy().into_owned(),
                                    )?;
                                    st.put_comic_chapter(cache_key, loaded.clone());
                                    loaded
                                }
                            };
                            st.put_comic_chapter(task_cache_key, img.clone());
                            img
                        }
                    };
                    if let Some(direct) = images.direct_offline_file(idx) {
                        return Ok(PathBuf::from(direct));
                    }
                    let page = images.image(idx, false, false, Request::new())?;
                    let p = PathBuf::from(page.path()?);
                    if p.is_file() {
                        return Ok(p);
                    }
                    return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
                }

                let key = resolve_offline_chapter_key(&st, &tid)?;

                if let Some(pending_enc) = fid.strip_prefix("pending-") {
                    let fname = percent_decode_str(pending_enc)
                        .decode_utf8_lossy()
                        .into_owned();
                    if fname.is_empty()
                        || fname.contains('/')
                        || fname.contains('\\')
                        || fname == "."
                        || fname == ".."
                    {
                        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
                    }
                    let dir = find_pending_comic_dir(&st, &key)
                        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
                    let target = dir
                        .join(&fname)
                        .canonicalize()
                        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
                    if target.starts_with(&dir) && target.is_file() {
                        return Ok(target);
                    }
                    return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
                }

                if let Some(rest) = fid.strip_prefix("bundle-hls/") {
                    let (enc_id, rel) = rest
                        .split_once('/')
                        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
                    let entry_id = percent_decode_str(enc_id).decode_utf8_lossy().into_owned();
                    let bf = st.store.bundle_file(key, entry_id)?;
                    return match_whitelisted_bundle_file(&bf, rel)
                        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
                }

                if let Some(enc_id) = fid.strip_prefix("bundle-") {
                    let entry_id = percent_decode_str(enc_id).decode_utf8_lossy().into_owned();
                    let bf = st.store.bundle_file(key, entry_id)?;
                    let p = PathBuf::from(&bf.path);
                    if p.is_file() {
                        return Ok(p);
                    }
                    return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
                }

                // Video primary file or local HLS playlist/segment (strictly verified against park-ffi whitelist)
                let bf = st.store.video_file(key)?;
                match_whitelisted_bundle_file(&bf, &fid)
                    .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))
            })
            .await
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??
        }
    };

    let mut file = tokio::fs::File::open(&resolved_path)
        .await
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
    let total = file
        .metadata()
        .await
        .map(|m| m.len())
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;

    let mut head_buf = [0u8; 32];
    let head_n = file.read(&mut head_buf).await.unwrap_or(0);
    let mime = sniff_offline_mime(&resolved_path, &head_buf[..head_n]);

    if method == Method::HEAD {
        let mut res = (StatusCode::OK, Body::empty()).into_response();
        res.headers_mut()
            .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
        res.headers_mut()
            .insert(header::CONTENT_LENGTH, HeaderValue::from(total));
        res.headers_mut()
            .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        res.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static(cache_control),
        );
        res.headers_mut().insert(
            HeaderName::from_static("x-content-type-options"),
            HeaderValue::from_static("nosniff"),
        );
        return Ok(res);
    }

    if let Some(range_raw) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        let Some((start, end)) = parse_byte_range(range_raw, total) else {
            let mut res = (StatusCode::RANGE_NOT_SATISFIABLE, Body::empty()).into_response();
            if let Ok(cr) = HeaderValue::from_str(&format!("bytes */{total}")) {
                res.headers_mut().insert(header::CONTENT_RANGE, cr);
            }
            res.headers_mut()
                .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
            return Ok(res);
        };
        let len = end - start + 1;
        file.seek(SeekFrom::Start(start))
            .await
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
        let stream = ReaderStream::with_capacity(file.take(len), 64 * 1024);
        let mut res = (StatusCode::PARTIAL_CONTENT, Body::from_stream(stream)).into_response();
        res.headers_mut()
            .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
        res.headers_mut()
            .insert(header::CONTENT_LENGTH, HeaderValue::from(len));
        if let Ok(cr) = HeaderValue::from_str(&format!("bytes {start}-{end}/{total}")) {
            res.headers_mut().insert(header::CONTENT_RANGE, cr);
        }
        res.headers_mut()
            .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        res.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static(cache_control),
        );
        res.headers_mut().insert(
            HeaderName::from_static("x-content-type-options"),
            HeaderValue::from_static("nosniff"),
        );
        return Ok(res);
    }

    file.seek(SeekFrom::Start(0))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
    let stream = ReaderStream::with_capacity(file, 64 * 1024);
    let mut res = (StatusCode::OK, Body::from_stream(stream)).into_response();
    res.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    res.headers_mut()
        .insert(header::CONTENT_LENGTH, HeaderValue::from(total));
    res.headers_mut()
        .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    res.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(cache_control),
    );
    res.headers_mut().insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    Ok(res)
}

#[cfg(test)]
mod offline_tests {
    use super::*;

    #[test]
    fn ehentai_url_work_id_roundtrips_task_id_and_url_segment() {
        let work_id = "https://e-hentai.org/g/3123456/abcdef0123/";
        let tid = make_download_task_id("ehentai", work_id, Some("_"), false);
        assert_eq!(tid, format!("ehentai:{work_id}"));
        let Ok((src, wid, ch)) = split_download_task_id(&tid) else {
            panic!("split task id failed");
        };
        assert_eq!(src, "ehentai");
        assert_eq!(wid, work_id);
        assert_eq!(ch, None);

        let encoded = encode_url_seg(&tid);
        assert!(!encoded.contains('/'), "encoded task id must escape slashes: {encoded}");
        let decoded = percent_decode_str(&encoded).decode_utf8_lossy().into_owned();
        assert_eq!(decoded, tid);
    }
}
