use crate::state::{
    iso_now, make_download_task_id, ms_to_iso, now_ms, random_hex, spawn_worker_thread,
    split_download_task_id, ApiError, AppState,
};
use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, patch, post},
    Json, Router,
};
use base64::Engine as _;
use park_ffi::{
    BackupScope, ChapterKey, ComicFormat, DownloadBook, DownloadStepOutcome, HistoryPosition,
    MediaPosition, OfflineChapter, PageTurn, Request, SourceFailure,
};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path as FsPath, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime},
};
use tokio_util::io::ReaderStream;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/v1/library", get(get_library).post(set_library))
        .route("/api/v1/library/works", get(get_library_works))
        .route("/api/v1/library/updates", get(get_library_updates))
        .route("/api/v1/library/check-updates", post(check_library_updates))
        .route(
            "/api/v1/library/similar-favorite",
            get(get_similar_favorite),
        )
        .route("/api/v1/library/migrate", post(migrate_library))
        .route(
            "/api/v1/history",
            get(get_history).post(post_history).delete(delete_history),
        )
        .route(
            "/api/v1/history/{source}/{workId}/{chapterId}",
            patch(patch_history),
        )
        .route("/api/v1/downloads", get(list_downloads).post(create_download))
        .route("/api/v1/downloads/batch-delete", post(batch_delete_downloads))
        .route("/api/v1/downloads/lines", get(get_download_lines_query))
        .route("/api/v1/downloads/{id}", delete(delete_download))
        .route("/api/v1/downloads/{id}/pause", post(pause_download))
        .route("/api/v1/downloads/{id}/resume", post(resume_download))
        .route("/api/v1/downloads/{id}/retry", post(retry_download))
        .route("/api/v1/downloads/{id}/cancel", post(cancel_download))
        .route(
            "/api/v1/downloads/{id}/damaged-record",
            delete(remove_damaged_download),
        )
        .route("/api/v1/downloads/{id}/lines", get(get_download_lines))
        .route("/api/v1/downloads/{id}/line", post(choose_download_line))
        .route("/api/v1/downloads/{id}/export", get(export_download))
        .route(
            "/api/v1/works/{source}/{workId}/export",
            get(export_work),
        )
        .route(
            "/api/v1/data-transfer/import-cbz",
            post(import_cbz).layer(DefaultBodyLimit::max(256 * 1024 * 1024)),
        )
        .route(
            "/api/v1/subscriptions",
            get(list_subscriptions).post(create_subscription),
        )
        .route(
            "/api/v1/subscriptions/{id}",
            patch(update_subscription).delete(delete_subscription),
        )
        .route("/api/v1/subscriptions/{id}/check", post(check_subscription))
        .route(
            "/api/v1/subscription-events",
            get(list_subscription_events).delete(delete_subscription_events),
        )
        .route(
            "/api/v1/subscription-events/read-all",
            post(read_all_subscription_events),
        )
        .route("/api/v1/events/read", post(mark_events_read))
        .route("/api/v1/backup/export", post(backup_export_json))
        .route(
            "/api/v1/backup/export-file",
            get(backup_export_file_get).post(backup_export_file_post),
        )
        .route("/api/v1/backup/import/preview", post(backup_import_preview))
        .route("/api/v1/backup/import", post(backup_import))
        .route("/api/v1/tag-packs", get(list_tag_packs))
        .route("/api/v1/tag-packs/available", get(list_available_tag_packs))
        .route(
            "/api/v1/tag-packs/{source}/{locale}",
            get(get_tag_pack).put(install_tag_pack).delete(delete_tag_pack),
        )
        .route("/api/v1/translate", post(translate_text))
        .route("/api/v1/search/translate", post(translate_search_keywords))
        .route(
            "/api/v1/novel-notes/{source}/{workId}",
            get(get_novel_notes).post(create_novel_note),
        )
        .route("/api/v1/novel-notes/{id}", delete(delete_novel_note))
        .route("/api/v1/reverse-history", get(get_reverse_history).post(save_reverse_history).delete(delete_reverse_history))
}

async fn get_library(
    State(state): State<Arc<AppState>>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let limit: usize = q
        .get("limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(200)
        .clamp(1, 500);
    let offset: usize = q.get("cursor").and_then(|s| s.parse().ok()).unwrap_or(0);
    let store = state.store.clone();
    let (items, next_cursor) = tokio::task::spawn_blocking(move || -> Result<(Vec<Value>, Option<String>), ApiError> {
        let works = store.library_works()?;
        let cats = store.library_categories(None, None).unwrap_or_default();
        let name_to_id: HashMap<String, String> = cats
            .into_iter()
            .map(|c| (c.name, c.id.to_string()))
            .collect();
        let mut favs: Vec<Value> = works
            .into_iter()
            .filter(|w| w.favorite)
            .map(|w| {
                let cat_ids: Vec<String> = w
                    .category_names
                    .iter()
                    .filter_map(|n| name_to_id.get(n).cloned())
                    .collect();
                json!({
                    "source": w.source,
                    "workId": w.work_id,
                    "favorite": true,
                    "favoritedAt": w.history_ms.map(ms_to_iso).unwrap_or_else(iso_now),
                    "categoryIds": cat_ids,
                    "version": 1,
                    "updatedAt": w.history_ms.map(ms_to_iso).unwrap_or_else(iso_now),
                })
            })
            .collect();
        let total = favs.len();
        let slice: Vec<Value> = favs.drain(offset.min(total)..(offset + limit).min(total)).collect();
        let next = if offset + slice.len() < total {
            Some((offset + slice.len()).to_string())
        } else {
            None
        };
        Ok((slice, next))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({
        "items": items,
        "page": { "limit": limit, "nextCursor": next_cursor },
        "requestId": state.req_id(),
    })))
}

async fn get_library_works(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let items = tokio::task::spawn_blocking(move || -> Result<Vec<Value>, ApiError> {
        let works = st.store.library_works()?;
        let mut out = Vec::with_capacity(works.len());
        for w in works {
            let stored: Value = st
                .store
                .stored_work(w.source.clone(), w.work_id.clone())
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_else(|| json!({}));
            let raw_cover = stored["cover"].as_str().filter(|s| !s.is_empty());
            let is_local_source = w.source == "local" || w.source == "_local";
            let cover = if is_local_source {
                let has_offline = w.downloaded
                    || st.store.offline_work_cover_path(&w.source, &w.work_id).is_some()
                    || raw_cover
                        .and_then(|u| url::Url::parse(u).ok())
                        .and_then(|u| (u.scheme() == "file").then(|| u.to_file_path().ok()).flatten())
                        .is_some_and(|p| p.is_file());
                if has_offline {
                    raw_cover.or(Some("offline://cover"))
                } else {
                    None
                }
            } else {
                raw_cover.or_else(|| w.downloaded.then_some("offline://cover"))
            };
            let cover_auth = cover.map(|u| {
                st.authorize_media(
                    &w.source,
                    &format!("cover:{}:{}", w.source, w.work_id),
                    u,
                    None,
                )
            });
            let category = w
                .content_domain
                .clone()
                .or_else(|| stored["category"].as_str().map(str::to_string))
                .unwrap_or_else(|| "other".into());
            let media_kind = if !w.media.is_empty() && w.media != "bundle" {
                w.media.clone()
            } else {
                stored["mediaKind"]
                    .as_str()
                    .filter(|s| !s.is_empty() && *s != "bundle")
                    .map(str::to_string)
                    .or_else(|| w.item_kind.clone().filter(|s| !s.is_empty() && s != "bundle"))
                    .or_else(|| (!w.media.is_empty()).then(|| w.media.clone()))
                    .unwrap_or_else(|| "comic".into())
            };
            let mut item = json!({
                "source": w.source,
                "workId": w.work_id,
                "title": if w.title.is_empty() { &w.work_id } else { &w.title },
                "sourceUrl": stored["url"].as_str().unwrap_or(""),
                "mediaKind": media_kind,
                "category": category,
                "downloaded": w.downloaded,
                "version": 1,
                "updatedAt": w.history_ms.map(ms_to_iso).unwrap_or_else(iso_now),
                "capabilities": {},
            });
            if let Some(auth) = cover_auth {
                item["coverAuthorization"] = auth;
            }
            if let Some(c) = cover {
                item["cover"] = json!(c);
            }
            if let Some(p) = stored["presentation"].as_str().filter(|s| !s.is_empty()) {
                item["presentation"] = json!(p);
            }
            out.push(item);
        }
        Ok(out)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "items": items, "requestId": state.req_id() })))
}

async fn set_library(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let source = body["source"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_string();
    let work_id = body["workId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_string();
    let favorite = body.get("favorite").and_then(Value::as_bool);
    let category_ids: Option<Vec<i64>> = body.get("categoryIds").and_then(Value::as_array).map(|a| {
        a.iter()
            .filter_map(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()))
            .collect()
    });

    let st = state.clone();
    let src_c = source.clone();
    let wid_c = work_id.clone();
    let entry = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let cached = st.get_cached_work(&src_c, &wid_c);
        let cached_post = if cached.is_none() {
            st.get_cached_post(&src_c, &wid_c)
        } else {
            None
        };
        let summary_json = if let Some(ref w) = cached {
            let mut s = json!({
                "id": wid_c,
                "title": w["title"].as_str().unwrap_or(&wid_c),
                "cover": w["cover"],
                "url": w["sourceUrl"],
                "mediaKind": w["mediaKind"],
                "contentDomain": w["category"],
            });
            if let Some(p) = w["presentation"].as_str().filter(|v| !v.is_empty()) {
                s["presentation"] = json!(p);
            }
            if let Some(tags) = w.get("tags") {
                s["tags"] = tags.clone();
            }
            s.to_string()
        } else if let Some(ref p) = cached_post {
            let title = p["title"]
                .as_str()
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    p["text"]
                        .as_str()
                        .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
                        .filter(|v| !v.is_empty())
                        .map(|v| v.chars().take(64).collect())
                })
                .unwrap_or_else(|| wid_c.clone());
            let cover = p["cover"]
                .as_str()
                .filter(|v| !v.is_empty())
                .or_else(|| {
                    p["media"].as_array().and_then(|arr| {
                        arr.iter().find_map(|m| {
                            if m["type"].as_str() == Some("image") {
                                m["url"].as_str().filter(|v| !v.is_empty())
                            } else {
                                m["preview"]
                                    .as_str()
                                    .or_else(|| m["thumbnail"].as_str())
                                    .or_else(|| m["poster"].as_str())
                                    .filter(|v| !v.is_empty())
                            }
                        })
                    })
                });
            let domain = st
                .manifest_value(&src_c)
                .ok()
                .and_then(|m| m["category"].as_str().map(str::to_string))
                .unwrap_or_else(|| "other".to_string());
            let mut s = json!({
                "id": wid_c,
                "title": title,
                "url": p["url"].as_str().or_else(|| p["sourceUrl"].as_str()).unwrap_or(""),
                "mediaKind": "article",
                "presentation": "post",
                "contentDomain": domain,
            });
            if let Some(c) = cover {
                s["cover"] = json!(c);
            }
            s.to_string()
        } else {
            json!({ "id": wid_c, "title": wid_c }).to_string()
        };

        let is_fav = favorite.unwrap_or(true);
        let _ = st
            .store
            .save_work_summary(src_c.clone(), summary_json.clone(), Some(is_fav));
        if let Some(ref cids) = category_ids {
            let _ = st.store.favorite_with_categories(
                src_c.clone(),
                summary_json,
                cids.clone(),
            );
            if !is_fav {
                let _ = st
                    .store
                    .set_stored_favorite(src_c.clone(), wid_c.clone(), false);
            }
        } else {
            let _ = st
                .store
                .set_stored_favorite(src_c.clone(), wid_c.clone(), is_fav);
        }

        let cats = st
            .store
            .library_categories(Some(src_c.clone()), Some(wid_c.clone()))
            .unwrap_or_default();
        let selected_ids: Vec<String> = cats
            .into_iter()
            .filter(|c| c.selected)
            .map(|c| c.id.to_string())
            .collect();
        let now = iso_now();
        Ok(json!({
            "source": src_c,
            "workId": wid_c,
            "favorite": is_fav,
            "favoritedAt": if is_fav { Some(now.clone()) } else { None },
            "categoryIds": selected_ids,
            "version": body["version"].as_u64().unwrap_or(0) + 1,
            "updatedAt": now,
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    state.emit_event("collection.updated", entry.clone());
    Ok(Json(entry))
}

async fn get_library_updates(
    State(state): State<Arc<AppState>>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let include_blocked = q.get("includeBlocked").map(String::as_str) == Some("1");
    let st = state.clone();
    let (items, blocked_count) = tokio::task::spawn_blocking(move || -> Result<(Vec<Value>, usize), ApiError> {
        let raw_str = st.store.favorite_updates(None).unwrap_or_else(|_| "[]".into());
        let raw: Value = serde_json::from_str(&raw_str).unwrap_or_else(|_| json!([]));
        let arr = raw.as_array().cloned().unwrap_or_default();
        let filter = st.block_filter();
        let mut out = Vec::with_capacity(arr.len());
        let mut blocked_count = 0usize;
        for mut row in arr {
            let src = row["source"].as_str().unwrap_or("").to_string();
            let wid = row["workId"]
                .as_str()
                .or_else(|| row["work"].as_str())
                .unwrap_or("")
                .to_string();
            if let Some(cov) = row["cover"].as_str().map(str::to_string) {
                if !src.is_empty() && !wid.is_empty() && !cov.is_empty() {
                    row["coverAuthorization"] = st.authorize_media(
                        &src,
                        &format!("cover:{src}:{wid}"),
                        &cov,
                        None,
                    );
                }
            }
            if !src.is_empty() && !wid.is_empty() {
                if row.get("tags").is_none() || row.get("authors").is_none() {
                    let stored: Option<Value> = st
                        .get_cached_work(&src, &wid)
                        .or_else(|| {
                            st.store
                                .stored_work(src.clone(), wid.clone())
                                .ok()
                                .flatten()
                                .and_then(|s| serde_json::from_str(&s).ok())
                        });
                    if let Some(w) = stored {
                        if row.get("tags").is_none() {
                            if let Some(t) = w.get("tags") {
                                row["tags"] = t.clone();
                            }
                        }
                        if row.get("authors").is_none() {
                            if let Some(a) = w.get("authors") {
                                row["authors"] = a.clone();
                            }
                        }
                    }
                }
            }
            if let Some(reason) = filter.match_subscription_event(&row) {
                blocked_count += 1;
                row["blocked"] = json!(true);
                row["blockedReason"] = json!(reason);
                if include_blocked {
                    out.push(row);
                }
            } else {
                row["blocked"] = json!(false);
                out.push(row);
            }
        }
        Ok((out, blocked_count))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({
        "items": items,
        "blockedCount": blocked_count,
        "page": { "limit": items.len().max(1), "nextCursor": Value::Null },
        "requestId": state.req_id(),
    })))
}

async fn check_library_updates(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let cat = body["categoryId"]
        .as_i64()
        .or_else(|| body["categoryId"].as_str()?.parse().ok());
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let dl_dir = st.downloads_dir.to_string_lossy().into_owned();
        let res_str = st
            .service
            .check_favorites(st.store.clone(), cat, dl_dir, true, Request::new())
            .map_err(ApiError::from)?;
        let val: Value = serde_json::from_str(&res_str).unwrap_or_else(|_| json!({}));
        Ok(json!({
            "checked": val["checked"].as_u64().unwrap_or(0),
            "updated": val["updated"].as_u64().unwrap_or(0),
            "failed": val["failed"].as_u64().unwrap_or(0),
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_event("library.updated", out.clone());
    Ok(Json(out))
}

async fn get_similar_favorite(
    State(state): State<Arc<AppState>>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let source = q.get("source").cloned().unwrap_or_default();
    let work_id = q.get("workId").cloned().unwrap_or_default();
    let title = state
        .get_cached_work(&source, &work_id)
        .and_then(|w| w["title"].as_str().map(str::to_string))
        .unwrap_or_default();
    if source.is_empty() || work_id.is_empty() || title.is_empty() {
        return Ok(Json(json!({ "match": Value::Null, "requestId": state.req_id() })));
    }
    let store = state.store.clone();
    let found = tokio::task::spawn_blocking(move || store.similar_favorite(source, work_id, title))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let m = found.map(|f| {
        json!({
            "source": f.source,
            "workId": f.id,
            "title": f.title,
            "category": "other",
        })
    });
    Ok(Json(json!({ "match": m, "requestId": state.req_id() })))
}

async fn migrate_library(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let from_src = body["fromSource"].as_str().unwrap_or("").to_string();
    let from_id = body["fromWorkId"].as_str().unwrap_or("").to_string();
    let to_src = body["toSource"].as_str().unwrap_or("").to_string();
    let to_id = body["toWorkId"].as_str().unwrap_or("").to_string();
    let copy_cats = body["categories"].as_bool().unwrap_or(true);
    let copy_prog = body["progress"].as_bool().unwrap_or(true);
    let remove_old = body["removeOld"].as_bool().unwrap_or(false);
    let st = state.clone();
    let target_summary = st
        .get_cached_work(&to_src, &to_id)
        .map(|w| w.to_string())
        .unwrap_or_else(|| json!({ "id": to_id, "title": to_id }).to_string());
    tokio::task::spawn_blocking(move || {
        st.store.migrate_favorite(
            from_src,
            from_id,
            to_src,
            target_summary,
            copy_cats,
            copy_prog,
            remove_old,
        )
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_event("collection.updated", json!({ "migrated": true }));
    Ok(Json(json!({
        "matched": 0,
        "unmatched": 0,
        "removed": remove_old,
        "categories": [],
        "requestId": state.req_id(),
    })))
}

async fn get_history(
    State(state): State<Arc<AppState>>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let limit: usize = q
        .get("limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(50)
        .clamp(1, 500);
    let offset: usize = q.get("cursor").and_then(|s| s.parse().ok()).unwrap_or(0);
    let filter_source = q.get("source").cloned().filter(|s| !s.is_empty());
    let filter_work = q.get("workId").cloned().filter(|s| !s.is_empty());

    let st = state.clone();
    let (items, next_cursor) =
        tokio::task::spawn_blocking(move || -> Result<(Vec<Value>, Option<String>), ApiError> {
            let rows: Vec<_> = st
                .store
                .work_card_history()?
                .into_iter()
                .filter(|row| {
                    let h = &row.history;
                    if let Some(ref fs) = filter_source {
                        if &h.source != fs {
                            return false;
                        }
                    }
                    if let Some(ref fw) = filter_work {
                        if &h.work != fw {
                            return false;
                        }
                    }
                    true
                })
                .collect();
            let total = rows.len();
            let start = offset.min(total);
            let end = (offset + limit).min(total);
            let mut slice = Vec::with_capacity(end.saturating_sub(start));
            for row in rows.into_iter().skip(start).take(end.saturating_sub(start)) {
                let h = &row.history;
                let stored: Value = st
                    .store
                    .stored_work(h.source.clone(), h.work.clone())
                    .ok()
                    .flatten()
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_else(|| json!({}));
                let resume = st
                    .store
                    .detail_resume(h.source.clone(), h.work.clone())
                    .ok()
                    .flatten();
                let cover = stored["cover"].as_str().filter(|s| !s.is_empty());
                let mut item = json!({
                    "source": h.source,
                    "workId": h.work,
                    "workTitle": stored["title"].as_str().unwrap_or(&h.work),
                    "mediaKind": stored["mediaKind"].as_str().unwrap_or("comic"),
                    "category": stored["contentDomain"].as_str().or_else(|| stored["category"].as_str()).unwrap_or("other"),
                    "chapterId": resume.as_ref().and_then(|r| r.chapter_id.clone()),
                    "chapterTitle": h.chapter_title,
                    "page": resume.as_ref().map(|r| r.page),
                    "pageCount": h.page_count,
                    "position": h.position,
                    "readState": if row.fraction >= 0.99 { "read" } else { "in_progress" },
                    "updatedAt": ms_to_iso(h.time_ms),
                });
                if let Some(u) = cover {
                    item["coverAuthorization"] = st.authorize_media(
                        &h.source,
                        &format!("cover:{}:{}", h.source, h.work),
                        u,
                        None,
                    );
                }
                slice.push(item);
            }
            let next = if end < total {
                Some(end.to_string())
            } else {
                None
            };
            Ok((slice, next))
        })
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    Ok(Json(json!({
        "items": items,
        "page": { "limit": limit, "nextCursor": next_cursor },
        "requestId": state.req_id(),
    })))
}

async fn post_history(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let source = body["source"].as_str().unwrap_or("").to_string();
    let work_id = body["workId"].as_str().unwrap_or("").to_string();
    let chapter_id = body["chapterId"].as_str().unwrap_or("_").to_string();
    save_history_inner(state, source, work_id, chapter_id, body).await
}

async fn patch_history(
    State(state): State<Arc<AppState>>,
    Path((source, work_id, chapter_id)): Path<(String, String, String)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    save_history_inner(state, source, work_id, chapter_id, body).await
}

async fn save_history_inner(
    state: Arc<AppState>,
    source: String,
    work_id: String,
    chapter_id: String,
    body: Value,
) -> Result<Json<Value>, ApiError> {
    if state
        .settings
        .read()
        .ok()
        .and_then(|g| g["incognito"].as_bool())
        .unwrap_or(false)
    {
        return Ok(Json(json!({ "saved": false, "requestId": state.req_id() })));
    }
    let now = now_ms() as i64;
    let key = ChapterKey {
        source: source.clone(),
        work_id: work_id.clone(),
        chapter_id: chapter_id.clone(),
    };
    let st = state.clone();
    let page_opt = body.get("page").and_then(Value::as_i64);
    let page_count = body.get("pageCount").and_then(Value::as_i64).unwrap_or(0);
    let pos_opt = body.get("position").and_then(Value::as_f64);
    let dur_opt = body.get("duration").and_then(Value::as_f64);
    let text_offset = body.get("textOffset").and_then(Value::as_i64);
    let text_length = body.get("textLength").and_then(Value::as_i64);
    let comic_finished = body.get("comicFinished").and_then(Value::as_bool);

    tokio::task::spawn_blocking(move || -> Result<(), ApiError> {
        if let Some(w) = st.get_cached_work(&source, &work_id) {
            let summary = json!({
                "id": work_id,
                "title": w["title"].as_str().unwrap_or(&work_id),
                "cover": w["cover"],
                "url": w["sourceUrl"],
                "mediaKind": w["mediaKind"],
                "contentDomain": w["category"],
            });
            let _ = st
                .store
                .save_work_summary(source.clone(), summary.to_string(), None);
        }
        if let Some(pos) = pos_opt {
            let _ = st.store.save_position(
                MediaPosition {
                    key,
                    chapter_title: chapter_id,
                    seconds: pos.round() as i64,
                    duration_seconds: dur_opt.map(|d| d.round() as i64),
                    updated_ms: now,
                },
                Request::new(),
            )?;
        } else {
            let p_idx = page_opt.or(text_offset).unwrap_or(0);
            let p_cnt = if page_count > 0 {
                page_count
            } else {
                text_length.unwrap_or(0)
            };
            let turn = PageTurn {
                key,
                history_chapter_id: Some(chapter_id.clone()),
                chapter_title: Some(chapter_id),
                page_index: p_idx,
                page_count: p_cnt,
                updated_ms: now,
            };
            if let Some(finished) = comic_finished {
                let _ = st
                    .store
                    .save_reading_progress(turn, finished, Request::new())?;
            } else {
                let _ = st.store.turn_page(turn, Request::new())?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    Ok(Json(json!({
        "saved": true,
        "version": body["version"].as_u64().unwrap_or(0) + 1,
        "updatedAt": iso_now(),
        "requestId": state.req_id(),
    })))
}

async fn delete_history(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || -> Result<(), ApiError> {
        let all_positions = store.history_positions()?;
        if body["all"] == true {
            store.remove_history_positions(all_positions)?;
            return Ok(());
        }
        if let Some(keys) = body["scopeKeys"].as_array() {
            let mut targets = Vec::new();
            for k in keys {
                if let Some(ks) = k.as_str() {
                    if let Ok(parts) = serde_json::from_str::<Vec<Value>>(ks) {
                        let s = parts.first().and_then(Value::as_str).unwrap_or("");
                        let w = parts.get(1).and_then(Value::as_str).unwrap_or("");
                        for p in &all_positions {
                            if p.source == s && p.work == w {
                                targets.push(HistoryPosition {
                                    source: p.source.clone(),
                                    work: p.work.clone(),
                                    chapter_title: p.chapter_title.clone(),
                                    page_count: p.page_count,
                                    position: p.position,
                                    time_ms: p.time_ms,
                                });
                            }
                        }
                    }
                }
            }
            if !targets.is_empty() {
                store.remove_history_positions(targets)?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "deleted": true, "requestId": state.req_id() })))
}

fn source_failure_code(err: &SourceFailure) -> &'static str {
    match err {
        SourceFailure::LoginRequired => "LOGIN_REQUIRED",
        SourceFailure::ConfirmationRequired => "VERIFICATION_REQUIRED",
        SourceFailure::NotFound => "NOT_FOUND",
        SourceFailure::Unsupported => "UNSUPPORTED",
        SourceFailure::Timeout | SourceFailure::ReceiveTimeout => "TIMEOUT",
        SourceFailure::Cancelled => "CANCELLED",
        SourceFailure::AccessDenied => "BLOCKED",
        SourceFailure::FirewallBlocked => "FIREWALL_BLOCKED",
        SourceFailure::Limit => "RATE_LIMITED",
        SourceFailure::Configuration => "CONFIG",
        SourceFailure::Parse => "PARSE",
        SourceFailure::AddressRejected => "BLOCKED",
        SourceFailure::Proxy
        | SourceFailure::Dns
        | SourceFailure::Connection
        | SourceFailure::Network => "NETWORK",
        SourceFailure::Storage => "STORAGE",
        SourceFailure::Unavailable => "UNAVAILABLE",
    }
}

fn cancel_active_download(state: &AppState, source: &str, work_id: &str) {
    let req = state
        .active_downloads
        .lock()
        .ok()
        .and_then(|mut map| map.remove(&(source.to_string(), work_id.to_string())));
    if let Some(req) = req {
        req.cancel();
    }
}

fn kick_queued_downloads(state: Arc<AppState>) {
    let queued: Vec<(String, String)> = state
        .store
        .download_entries()
        .unwrap_or_default()
        .into_iter()
        .filter(|e| !e.invalid_download && (e.status == 0 || e.status == 1))
        .map(|e| (e.source, e.work_id))
        .take(4)
        .collect();
    for (source, work_id) in queued {
        spawn_download_runner(state.clone(), source, work_id);
    }
}

fn spawn_download_runner(state: Arc<AppState>, source: String, work_id: String) {
    let key = (source.clone(), work_id.clone());
    let req = Request::new();
    {
        let Ok(mut active) = state.active_downloads.lock() else {
            return;
        };
        if active.contains_key(&key) {
            return;
        }
        active.insert(key.clone(), req.clone());
    }
    let svc = state.service.clone();
    let store = state.store.clone();
    spawn_worker_thread("dl-run", move || {
        let mut ran_any = false;
        let mut hit_no_slot = false;
        let mut terminal_err: Option<SourceFailure> = None;
        loop {
            match svc.run_download_next_chapter(
                store.clone(),
                source.clone(),
                work_id.clone(),
                2,
                2,
                4,
                req.clone(),
            ) {
                Ok(DownloadStepOutcome::NoSlot) => {
                    hit_no_slot = true;
                    break;
                }
                Ok(DownloadStepOutcome::ChapterProcessed) => {
                    ran_any = true;
                    // 每处理完一章立即广播，让多章节列表逐章实时刷新而不是等整部作品跑完。
                    state.emit_download_event(json!({ "source": source, "workId": work_id }));
                }
                Ok(DownloadStepOutcome::WorkIdle) => {
                    ran_any = true;
                    break;
                }
                Err(err) => {
                    terminal_err = Some(err);
                    break;
                }
            }
        }
        let removed_self = state
            .active_downloads
            .lock()
            .ok()
            .is_some_and(|mut active| {
                if active
                    .get(&key)
                    .is_some_and(|current| Arc::ptr_eq(current, &req))
                {
                    active.remove(&key);
                    true
                } else {
                    false
                }
            });
        match terminal_err {
            None => {
                if ran_any || removed_self {
                    state.emit_download_event(json!({ "source": source, "workId": work_id }));
                }
            }
            Some(ref err) => {
                if !matches!(err, SourceFailure::Cancelled) {
                    state.log(
                        "warn",
                        "download.error",
                        Some(&source),
                        Some(source_failure_code(err)),
                        None,
                    );
                }
                state.emit_download_event(json!({ "source": source, "workId": work_id }));
            }
        }
        // 仅当本次根本未拿到并发槽位（且未处理任何章节、也无错误）时跳过接力；否则释放槽位后自动接力下一任务/剩余章节。
        if !(hit_no_slot && !ran_any && terminal_err.is_none()) {
            kick_queued_downloads(state);
        }
    });
}

fn infer_media_and_domain(
    cached: Option<&Value>,
    stored: Option<&Value>,
    manifest: Option<&Value>,
    requested_media: Option<&str>,
) -> (String, String) {
    let domain = cached
        .and_then(|w| w["category"].as_str().or_else(|| w["contentDomain"].as_str()))
        .or_else(|| stored.and_then(|w| w["contentDomain"].as_str().or_else(|| w["category"].as_str())))
        .or_else(|| manifest.and_then(|m| m["category"].as_str()))
        .filter(|s| !s.is_empty())
        .unwrap_or("comic")
        .to_string();

    let raw_media = requested_media
        .filter(|s| !s.is_empty())
        .or_else(|| cached.and_then(|w| w["mediaKind"].as_str()))
        .or_else(|| stored.and_then(|w| w["mediaKind"].as_str()))
        .or_else(|| manifest.and_then(|m| m["type"].as_str()))
        .filter(|s| !s.is_empty());

    let media = match raw_media {
        Some(m) => m.to_string(),
        None => match domain.as_str() {
            "novel" => "novel",
            "asmr" => "voice",
            "jav" | "adult" | "anime" | "shortvideo" | "aiDrama" | "recording" | "live" => "video",
            "feed" => "article",
            _ => "comic",
        }
        .to_string(),
    };
    (media, domain)
}

async fn list_downloads(
    State(state): State<Arc<AppState>>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let limit: usize = q
        .get("limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(200)
        .clamp(1, 500);
    let st = state.clone();
    let items = tokio::task::spawn_blocking(move || -> Result<Vec<Value>, ApiError> {
        let entries = st.store.download_entries()?;
        let label_map = st.store.all_download_labels().unwrap_or_default();
        let meta_map = st.store.all_download_work_metadata().unwrap_or_default();
        let mut out = Vec::with_capacity(entries.len());
        for e in entries {
            let cover_auth = e
                .cover
                .as_deref()
                .filter(|s| !s.is_empty())
                .or_else(|| (!e.invalid_download && (e.status == 3 || e.done > 0)).then_some("offline://cover"))
                .map(|u| {
                    st.authorize_media(
                        &e.source,
                        &format!("cover:{}:{}", e.source, e.work_id),
                        u,
                        None,
                    )
                });
            let work_status_str = match e.status {
                0 => "queued",
                1 => "running",
                2 => "paused",
                3 => "completed",
                4 => "failed",
                _ => "queued",
            };
            let display_media = if e.media == "bundle" {
                match e.content_domain.as_deref() {
                    Some("asmr") => "voice",
                    _ => "article",
                }
            } else if !e.media.is_empty() {
                e.media.as_str()
            } else {
                e.item_kind.as_deref().unwrap_or("comic")
            };

            let completed_set: HashSet<String> = e.completed.iter().cloned().collect();
            let paused_set: HashSet<String> = e.paused_chapters.iter().cloned().collect();
            let failed_map: HashMap<String, String> = e.failed_chapters.clone();
            let active_chapter = e.active_chapter.clone();
            let is_work_active = st
                .active_downloads
                .lock()
                .ok()
                .is_some_and(|m| m.contains_key(&(e.source.clone(), e.work_id.clone())));
            let has_explicit_chapter_states = !paused_set.is_empty() || !failed_map.is_empty();
            let chapters: Vec<OfflineChapter> = if !e.chapters.is_empty() {
                e.chapters
            } else {
                vec![OfflineChapter {
                    id: "_".to_string(),
                    title: e.title.clone(),
                }]
            };

            let multi = chapters.len() > 1;
            let total_bytes = e.bytes;
            let done_total = e.done;
            let count_total = e.total.max(1);
            let last_read_at = e.history_ms.map(ms_to_iso);
            let created_at = if e.created_at > 0 {
                ms_to_iso(e.created_at)
            } else {
                last_read_at.clone().unwrap_or_else(iso_now)
            };
            let work_label = label_map.get(&(e.source.clone(), e.work_id.clone())).cloned();
            let work_meta = meta_map.get(&(e.source.clone(), e.work_id.clone()));
            let mut effective_tags: Vec<String> = work_meta.map(|m| m.tags.clone()).unwrap_or_default();
            let mut effective_authors: Vec<String> = work_meta.map(|m| m.authors.clone()).unwrap_or_default();
            let mut effective_uploaded_at: Option<String> =
                work_meta.and_then(|m| m.uploaded_at.clone());
            if effective_tags.is_empty() || effective_authors.is_empty() || effective_uploaded_at.is_none() {
                if let Some(cached) = st.get_cached_work(&e.source, &e.work_id) {
                    if effective_uploaded_at.is_none() {
                        for key in ["uploadedAt", "uploaded", "posted", "releaseDate", "publishedAt", "date"] {
                            if let Some(v) = cached.get(key) {
                                let raw = v.as_str().map(str::to_owned).or_else(|| v.as_i64().map(|n| n.to_string()));
                                if let Some(iso) = raw.as_deref().and_then(park_ffi::normalize_uploaded_at) {
                                    effective_uploaded_at = Some(iso);
                                    break;
                                }
                            }
                        }
                    }
                    if effective_tags.is_empty() {
                        if let Some(arr) = cached.get("tags").and_then(Value::as_array) {
                            for item in arr {
                                let ns = item.get("namespace").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty() && *s != "tag" && *s != "other");
                                if let Some(nested) = item.get("tags").and_then(Value::as_array) {
                                    for sub in nested {
                                        let raw = sub.as_str().or_else(|| sub.get("name").and_then(Value::as_str)).or_else(|| sub.get("label").and_then(Value::as_str)).map(str::trim).unwrap_or("");
                                        if !raw.is_empty() {
                                            let full = match ns { Some(p) if !raw.contains(':') => format!("{p}:{raw}"), _ => raw.to_string() };
                                            if !effective_tags.iter().any(|x| x.eq_ignore_ascii_case(&full)) { effective_tags.push(full); }
                                        }
                                    }
                                } else {
                                    let raw = item.as_str().or_else(|| item.get("label").and_then(Value::as_str)).or_else(|| item.get("name").and_then(Value::as_str)).map(str::trim).unwrap_or("");
                                    if !raw.is_empty() {
                                        let full = match ns { Some(p) if !raw.contains(':') => format!("{p}:{raw}"), _ => raw.to_string() };
                                        if !effective_tags.iter().any(|x| x.eq_ignore_ascii_case(&full)) { effective_tags.push(full); }
                                    }
                                }
                            }
                        }
                    }
                    if effective_authors.is_empty() {
                        if let Some(arr) = cached.get("authors").and_then(Value::as_array) {
                            for item in arr {
                                let s = item.as_str().or_else(|| item.get("name").and_then(Value::as_str)).or_else(|| item.get("label").and_then(Value::as_str)).map(str::trim).unwrap_or("");
                                if !s.is_empty() && !effective_authors.iter().any(|x| x.eq_ignore_ascii_case(s)) {
                                    effective_authors.push(s.to_string());
                                }
                            }
                        }
                    }
                }
            }

            for (idx, ch) in chapters.iter().enumerate() {
                let ch_completed = completed_set.contains(&ch.id)
                    || (work_status_str == "completed" && !e.invalid_download);
                let ch_failure_code = failed_map.get(&ch.id).cloned();
                let ch_status = if e.invalid_download {
                    "failed"
                } else if ch_completed {
                    "completed"
                } else if paused_set.contains(&ch.id) {
                    "paused"
                } else if ch_failure_code.is_some() {
                    "failed"
                } else if active_chapter.as_deref() == Some(ch.id.as_str()) && is_work_active {
                    "running"
                } else if !multi && work_status_str == "running" && is_work_active {
                    "running"
                } else if !has_explicit_chapter_states && work_status_str == "paused" {
                    "paused"
                } else if !has_explicit_chapter_states && work_status_str == "failed" {
                    "failed"
                } else {
                    "queued"
                };
                let (ch_done, ch_total) = if multi {
                    if ch_completed {
                        (1u64, 1u64)
                    } else {
                        (0u64, 1u64)
                    }
                } else if ch_completed {
                    let t = count_total.max(done_total).max(1);
                    (t, t)
                } else {
                    (done_total, count_total)
                };
                let task_id = make_download_task_id(&e.source, &e.work_id, Some(&ch.id), multi);
                let failure_value = if ch_completed || ch_status != "failed" {
                    Value::Null
                } else {
                    json!(ch_failure_code.or_else(|| e.error.clone()))
                };
                let mut row = json!({
                    "taskId": task_id,
                    "source": e.source,
                    "workId": e.work_id,
                    "chapterId": ch.id,
                    "chapterSort": idx,
                    "variant": "default",
                    "workTitle": if e.title.is_empty() { &e.work_id } else { &e.title },
                    "chapterTitle": if ch.title.is_empty() { &ch.id } else { &ch.title },
                    "mediaKind": display_media,
                    "speed": Value::Null,
                    "createdAt": created_at,
                    "uploadedAt": effective_uploaded_at,
                    "lastReadAt": last_read_at,
                    "status": ch_status,
                    "completedCount": ch_done,
                    "totalCount": ch_total,
                    "bytes": if multi && idx > 0 { 0 } else { total_bytes },
                    "failureCode": failure_value,
                    "damaged": e.invalid_download,
                    "recoverable": true,
                    "downloadLabel": work_label,
                    "tags": effective_tags,
                    "authors": effective_authors,
                    "ehGid": work_meta.and_then(|m| m.eh_gid.as_deref()),
                    "ehToken": work_meta.and_then(|m| m.eh_token.as_deref()),
                    "ehEnriched": work_meta.is_some_and(|m| m.eh_enriched),
                    "externalFormat": work_meta.and_then(|m| m.external_format.as_deref()),
                    "updatedAt": created_at,
                    "version": 1,
                });
                if let Some(ref auth) = cover_auth {
                    row["coverAuthorization"] = auth.clone();
                }
                out.push(row);
            }
        }
        Ok(out)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({
        "items": items,
        "page": { "limit": limit, "nextCursor": Value::Null },
        "requestId": state.req_id(),
    })))
}

async fn create_download(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let source = body["source"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_string();
    let work_id = body["workId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_string();
    let chapter_id = body["chapterId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("_")
        .to_string();
    let chapter_title = body["chapterTitle"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&chapter_id)
        .to_string();
    let line_key = body["lineKey"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let variant = body["variant"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let requested_media = body["mediaKind"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let requested_title = body["workTitle"]
        .as_str()
        .or_else(|| body["title"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let requested_label = body["downloadLabel"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let node_raw = body.get("node").and_then(|v| {
        if v.is_string() {
            v.as_str().map(str::to_string)
        } else if v.is_object() {
            serde_json::to_string(v).ok()
        } else {
            None
        }
    });
    let mut scope_raw = body.get("downloadScope").and_then(|v| {
        if v.is_string() {
            v.as_str().map(str::to_string)
        } else if v.is_object() {
            serde_json::to_string(v).ok()
        } else {
            None
        }
    });

    let st = state.clone();
    let s_c = source.clone();
    let w_c = work_id.clone();
    let c_c = chapter_id.clone();
    let ct_c = chapter_title.clone();
    let task = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let manifest = st.manifest_value(&s_c).ok();
        let mut cached = st.get_cached_work(&s_c, &w_c);
        let stored: Option<Value> = st
            .store
            .stored_work(s_c.clone(), w_c.clone())
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok());
        if cached.is_none() {
            if let Some(p) = st.get_cached_post(&s_c, &w_c) {
                if scope_raw.is_none() {
                    if let Some(ds) = p.get("downloadScope").filter(|v| v.is_object()) {
                        scope_raw = serde_json::to_string(ds).ok();
                    }
                }
                let p_title = p["title"]
                    .as_str()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_string)
                    .or_else(|| {
                        p["text"]
                            .as_str()
                            .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
                            .filter(|v| !v.is_empty())
                            .map(|v| v.chars().take(64).collect())
                    })
                    .unwrap_or_else(|| w_c.clone());
                let p_cover = p["cover"]
                    .as_str()
                    .filter(|v| !v.is_empty())
                    .or_else(|| {
                        p["media"].as_array().and_then(|arr| {
                            arr.iter().find_map(|m| {
                                if m["type"].as_str() == Some("image") {
                                    m["url"].as_str().filter(|v| !v.is_empty())
                                } else {
                                    m["preview"]
                                        .as_str()
                                        .or_else(|| m["thumbnail"].as_str())
                                        .or_else(|| m["poster"].as_str())
                                        .filter(|v| !v.is_empty())
                                }
                            })
                        })
                    });
                let mut post_work = json!({
                    "title": p_title,
                    "mediaKind": "article",
                    "presentation": "post",
                });
                if let Some(c) = p_cover {
                    post_work["cover"] = json!(c);
                }
                if let Some(u) = p["url"]
                    .as_str()
                    .or_else(|| p["sourceUrl"].as_str())
                    .filter(|s| !s.trim().is_empty())
                {
                    post_work["url"] = json!(u);
                }
                if let Some(cat) = manifest.as_ref().and_then(|m| m["category"].as_str()) {
                    post_work["category"] = json!(cat);
                }
                cached = Some(post_work);
            }
        }
        // 入队阶段不再同步联网调 detail()，避免与正在下载同站点的后台线程死抢站点写锁导致连续添加卡死；
        // 真正的详情与资源获取由后台 run_download 异步执行。
        let title = cached
            .as_ref()
            .and_then(|w| w["title"].as_str())
            .or_else(|| stored.as_ref().and_then(|w| w["title"].as_str()))
            .or(requested_title.as_deref())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&w_c)
            .to_string();
        let (media, domain) = infer_media_and_domain(
            cached.as_ref(),
            stored.as_ref(),
            manifest.as_ref(),
            requested_media.as_deref(),
        );
        if domain == "live" {
            return Err(ApiError::source_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "UNSUPPORTED",
            ));
        }
        let cover = cached
            .as_ref()
            .and_then(|w| w["cover"].as_str())
            .or_else(|| stored.as_ref().and_then(|w| w["cover"].as_str()))
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let dl_dir = st.downloads_dir.to_string_lossy().into_owned();
        let mut effective_chapter_id = c_c.clone();

        match media.as_str() {
            "video" => {
                let cached_lines = st
                    .video_lines_cache
                    .lock()
                    .ok()
                    .and_then(|m| m.get(&(s_c.clone(), w_c.clone(), c_c.clone())).cloned());
                let lines = match cached_lines {
                    Some(l) => l,
                    None => {
                        let req = Request::new();
                        match st.service.video_lines(
                            s_c.clone(),
                            w_c.clone(),
                            c_c.clone(),
                            req.clone(),
                        ) {
                            Ok(l) => {
                                if let Ok(mut m) = st.video_lines_cache.lock() {
                                    if m.len() > 64 {
                                        m.clear();
                                    }
                                    m.insert((s_c.clone(), w_c.clone(), c_c.clone()), l.clone());
                                }
                                l
                            }
                            Err(err) => {
                                st.log(
                                    "warn",
                                    "download.error",
                                    Some(&s_c),
                                    Some(source_failure_code(&err)),
                                    None,
                                );
                                return Err(ApiError::from(err));
                            }
                        }
                    }
                };
                if lines.web_playback().is_some() {
                    return Err(ApiError::source_error(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "UNSUPPORTED",
                    ));
                }
                let opts = lines.options();
                if opts.is_empty() {
                    return Err(ApiError::source_error(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "UNSUPPORTED",
                    ));
                }
                let chosen_idx = line_key
                    .as_deref()
                    .or(variant.as_deref())
                    .and_then(|v| v.parse::<usize>().ok())
                    .filter(|&i| i < opts.len())
                    .or_else(|| opts.iter().position(|o| o.preferred))
                    .unwrap_or(0) as u32;
                let existing = st.store.download_row_info(s_c.clone(), w_c.clone()).ok();
                let single_id = if existing.is_none() && c_c == "_" {
                    Some(c_c.clone())
                } else {
                    None
                };
                let book = DownloadBook {
                    source: s_c.clone(),
                    work: w_c.clone(),
                    title: title.clone(),
                    media: "video".to_string(),
                    domain: domain.clone(),
                    cover: cover.clone(),
                    single_chapter_id: single_id,
                };
                st.store
                    .enqueue_download(
                        book,
                        vec![OfflineChapter {
                            id: c_c.clone(),
                            title: ct_c.clone(),
                        }],
                        dl_dir,
                        Some(lines),
                        Some(chosen_idx),
                    )
                    .map_err(|e| match e {
                        park_ffi::StorageError::InvalidDownload => ApiError::source_error(
                            StatusCode::UNPROCESSABLE_ENTITY,
                            "UNSUPPORTED",
                        ),
                        other => ApiError::from(other),
                    })?;
            }
            "voice" | "article" | "bundle" => {
                let book_media = if media == "voice" { "voice" } else { "article" };
                let book = DownloadBook {
                    source: s_c.clone(),
                    work: w_c.clone(),
                    title: title.clone(),
                    media: book_media.to_string(),
                    domain: domain.clone(),
                    cover: cover.clone(),
                    single_chapter_id: None,
                };
                if node_raw.is_none() {
                    effective_chapter_id = "_".to_string();
                }
                st.store
                    .enqueue_attachment_bundle(book, node_raw, scope_raw, dl_dir)?;
            }
            _ => {
                let dl_media = if media == "novel" { "novel" } else { "comic" };
                let existing = st.store.download_row_info(s_c.clone(), w_c.clone()).ok();
                let single_id = if existing.is_none() && c_c == "_" {
                    Some(c_c.clone())
                } else {
                    None
                };
                let book = DownloadBook {
                    source: s_c.clone(),
                    work: w_c.clone(),
                    title: title.clone(),
                    media: dl_media.to_string(),
                    domain: domain.clone(),
                    cover: cover.clone(),
                    single_chapter_id: single_id,
                };
                st.store.enqueue_download(
                    book,
                    vec![OfflineChapter {
                        id: c_c.clone(),
                        title: ct_c.clone(),
                    }],
                    dl_dir,
                    None,
                    None,
                )?;
            }
        }

        // Persist cached work metadata (tags/authors/cover) into `works` so downloads from ANY source remain tag-searchable offline.
        if let Some(ref w) = cached {
            let mut summary = json!({
                "id": w_c,
                "title": w["title"].as_str().filter(|s| !s.is_empty()).unwrap_or(&title),
                "url": w["sourceUrl"].as_str().unwrap_or(""),
                "mediaKind": media,
                "contentDomain": domain,
            });
            if let Some(ref c) = cover {
                summary["cover"] = json!(c);
            }
            for extra_key in ["tags", "authors", "pages", "subtitle", "presentation"] {
                if let Some(v) = w.get(extra_key).filter(|v| !v.is_null()) {
                    summary[extra_key] = v.clone();
                }
            }
            let _ = st.store.save_work_summary(s_c.clone(), summary.to_string(), None);
        }

        // Apply explicit or default EhViewer-style download label when creating a new download
        let effective_label = requested_label.or_else(|| {
            let (_, def) = st.download_label_config();
            (!def.is_empty()).then_some(def)
        });
        if let Some(ref lbl) = effective_label {
            let existing_labels = st.store.all_download_labels().unwrap_or_default();
            if !existing_labels.contains_key(&(s_c.clone(), w_c.clone())) {
                let _ = st
                    .store
                    .set_download_labels(&[(s_c.clone(), w_c.clone())], Some(lbl));
                st.ensure_download_labels_registered(std::slice::from_ref(lbl));
            }
        }

        // Kick off background download execution on an 8 MiB stack worker thread
        spawn_download_runner(st.clone(), s_c.clone(), w_c.clone());

        let chapter_count = st
            .store
            .download_row_info(s_c.clone(), w_c.clone())
            .map(|i| i.chapters.len())
            .unwrap_or(1);
        let task_id = make_download_task_id(
            &s_c,
            &w_c,
            Some(&effective_chapter_id),
            chapter_count > 1,
        );

        Ok(json!({
            "taskId": task_id,
            "source": s_c,
            "workId": w_c,
            "chapterId": effective_chapter_id,
            "variant": variant.unwrap_or_else(|| "default".to_string()),
            "workTitle": title,
            "chapterTitle": ct_c,
            "mediaKind": media,
            "speed": Value::Null,
            "createdAt": iso_now(),
            "status": "queued",
            "completedCount": 0,
            "totalCount": 1,
            "bytes": 0,
            "failureCode": Value::Null,
            "recoverable": true,
            "updatedAt": iso_now(),
            "version": 1,
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    state.emit_download_event(task.clone());
    Ok(Json(task))
}

async fn fetch_video_download_lines(
    st: Arc<AppState>,
    source: String,
    work_id: String,
    chapter_id: String,
) -> Result<Value, ApiError> {
    tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let lines = st
            .service
            .video_lines(
                source.clone(),
                work_id.clone(),
                chapter_id.clone(),
                Request::new(),
            )
            .map_err(ApiError::from)?;
        if lines.web_playback().is_some() {
            return Err(ApiError::source_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "UNSUPPORTED",
            ));
        }
        let opts = lines.options();
        if let Ok(mut cache) = st.video_lines_cache.lock() {
            if cache.len() > 64 {
                cache.clear();
            }
            cache.insert((source.clone(), work_id.clone(), chapter_id.clone()), lines);
        }
        let items: Vec<Value> = opts
            .into_iter()
            .enumerate()
            .map(|(idx, opt)| {
                json!({
                    "key": idx.to_string(),
                    "label": opt.label,
                    "preferred": opt.preferred,
                })
            })
            .collect();
        Ok(json!({
            "version": 1,
            "items": items,
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?
}

async fn get_download_lines_query(
    State(state): State<Arc<AppState>>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let source = q
        .get("source")
        .filter(|s| !s.is_empty())
        .cloned()
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    let work_id = q
        .get("workId")
        .filter(|s| !s.is_empty())
        .cloned()
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    let chapter_id = q
        .get("chapterId")
        .filter(|s| !s.is_empty())
        .cloned()
        .unwrap_or_else(|| "_".to_string());
    let payload = fetch_video_download_lines(state, source, work_id, chapter_id).await?;
    Ok(Json(payload))
}

async fn get_download_lines(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (source, work_id, chapter_opt) = split_download_task_id(&id)?;
    let chapter_id = match chapter_opt {
        Some(c) => c,
        None => {
            let st = state.clone();
            let s = source.clone();
            let w = work_id.clone();
            tokio::task::spawn_blocking(move || {
                st.store
                    .download_row_info(s, w)
                    .ok()
                    .and_then(|i| i.chapters.into_iter().next().map(|c| c.id))
                    .unwrap_or_else(|| "_".to_string())
            })
            .await
            .unwrap_or_else(|_| "_".to_string())
        }
    };
    let payload = fetch_video_download_lines(state, source, work_id, chapter_id).await?;
    Ok(Json(payload))
}

async fn choose_download_line(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let (source, work_id, chapter_opt) = split_download_task_id(&id)?;
    let idx: u32 = body["key"]
        .as_str()
        .and_then(|s| s.parse().ok())
        .or_else(|| body["key"].as_u64().and_then(|n| u32::try_from(n).ok()))
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    let st = state.clone();
    tokio::task::spawn_blocking(move || -> Result<(), ApiError> {
        let chapter_id = match chapter_opt.as_ref() {
            Some(c) => c.clone(),
            None => st
                .store
                .download_row_info(source.clone(), work_id.clone())
                .ok()
                .and_then(|i| i.chapters.into_iter().next().map(|c| c.id))
                .unwrap_or_else(|| "_".to_string()),
        };
        let cached = st
            .video_lines_cache
            .lock()
            .ok()
            .and_then(|m| m.get(&(source.clone(), work_id.clone(), chapter_id.clone())).cloned());
        let lines = match cached {
            Some(l) => l,
            None => st
                .service
                .video_lines(source.clone(), work_id.clone(), chapter_id.clone(), Request::new())
                .map_err(ApiError::from)?,
        };
        let key = ChapterKey {
            source: source.clone(),
            work_id: work_id.clone(),
            chapter_id,
        };
        let ch_for_queue = chapter_opt.clone();
        st.store.choose_video_download_line(key, lines, idx)?;
        let _ = st
            .store
            .set_chapter_download_queued(source.clone(), work_id.clone(), ch_for_queue, true);
        spawn_download_runner(st.clone(), source, work_id);
        Ok(())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_download_event(json!({ "taskId": id, "status": "queued" }));
    Ok(Json(json!({ "taskId": id, "status": "queued", "requestId": state.req_id() })))
}

async fn pause_download(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (s, w, ch) = split_download_task_id(&id)?;
    let st = state.clone();
    tokio::task::spawn_blocking(move || -> Result<(), ApiError> {
        let need_cancel = st
            .store
            .set_chapter_download_queued(s.clone(), w.clone(), ch, false)?;
        if need_cancel {
            cancel_active_download(&st, &s, &w);
            kick_queued_downloads(st);
        }
        Ok(())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_download_event(json!({ "taskId": id, "status": "paused" }));
    Ok(Json(json!({ "taskId": id, "status": "paused", "requestId": state.req_id() })))
}

async fn resume_download(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (s, w, ch) = split_download_task_id(&id)?;
    let st = state.clone();
    tokio::task::spawn_blocking(move || -> Result<(), ApiError> {
        st.store
            .set_chapter_download_queued(s.clone(), w.clone(), ch, true)?;
        spawn_download_runner(st.clone(), s, w);
        Ok(())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_download_event(json!({ "taskId": id, "status": "queued" }));
    Ok(Json(json!({ "taskId": id, "status": "queued", "requestId": state.req_id() })))
}

async fn retry_download(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    resume_download(State(state), Path(id)).await
}

async fn cancel_download(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    pause_download(State(state), Path(id)).await
}

async fn delete_download(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (s, w, ch) = split_download_task_id(&id)?;
    let st = state.clone();
    tokio::task::spawn_blocking(move || -> Result<(), ApiError> {
        let need_cancel = match ch.as_deref() {
            None => true,
            Some(ch_id) => st
                .store
                .download_entries()
                .ok()
                .and_then(|rows| rows.into_iter().find(|e| e.source == s && e.work_id == w))
                .is_none_or(|e| e.active_chapter.as_deref() == Some(ch_id)),
        };
        if need_cancel {
            cancel_active_download(&st, &s, &w);
        }
        let targets = ch.map(|c| vec![c]).unwrap_or_default();
        st.store.delete_download(s, w, targets)?;
        if need_cancel {
            kick_queued_downloads(st);
        }
        Ok(())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_download_event(json!({ "taskId": id, "deleted": true }));
    Ok(Json(json!({ "deleted": true, "requestId": state.req_id() })))
}

async fn batch_delete_downloads(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let raw_ids: Vec<String> = body["taskIds"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string))
                .take(100)
                .collect()
        })
        .unwrap_or_default();
    let emit_event = body["emitEvent"].as_bool().unwrap_or(true);
    if raw_ids.is_empty() {
        return Ok(Json(json!({
            "deletedIds": [],
            "failedIds": [],
            "requestId": state.req_id(),
        })));
    }

    let st = state.clone();
    let (deleted_ids, failed_ids) = tokio::task::spawn_blocking(move || {
        // Group chapters by (source, work_id) so deleting a multi-chapter work issues one store call per work.
        struct WorkGroup {
            source: String,
            work_id: String,
            delete_all: bool,
            chapters: Vec<String>,
            task_ids: Vec<String>,
        }
        let mut group_order: Vec<(String, String)> = Vec::new();
        let mut groups: HashMap<(String, String), WorkGroup> = HashMap::new();
        let mut failed: Vec<String> = Vec::new();

        for tid in raw_ids {
            match split_download_task_id(&tid) {
                Ok((s, w, ch)) => {
                    let key = (s.clone(), w.clone());
                    let entry = groups.entry(key.clone()).or_insert_with(|| {
                        group_order.push(key);
                        WorkGroup {
                            source: s,
                            work_id: w,
                            delete_all: false,
                            chapters: Vec::new(),
                            task_ids: Vec::new(),
                        }
                    });
                    match ch {
                        Some(cid) => {
                            if !entry.chapters.iter().any(|c| c == &cid) {
                                entry.chapters.push(cid);
                            }
                        }
                        None => entry.delete_all = true,
                    }
                    entry.task_ids.push(tid);
                }
                Err(_) => failed.push(tid),
            }
        }

        let mut deleted: Vec<String> = Vec::new();
        let mut need_kick = false;
        for key in group_order {
            let Some(group) = groups.remove(&key) else {
                continue;
            };
            let need_cancel = if group.delete_all {
                true
            } else {
                st.store
                    .download_row_info(group.source.clone(), group.work_id.clone())
                    .map(|info| {
                        let deleting_all = !info.chapters.is_empty()
                            && info
                                .chapters
                                .iter()
                                .all(|c| group.chapters.iter().any(|t| t == &c.id));
                        deleting_all
                            || group
                                .chapters
                                .iter()
                                .any(|cid| !info.completed.iter().any(|c| c == cid))
                    })
                    .unwrap_or(true)
            };
            if need_cancel {
                cancel_active_download(&st, &group.source, &group.work_id);
                need_kick = true;
            }
            let targets = if group.delete_all {
                Vec::new()
            } else {
                group.chapters
            };
            match st.store.delete_download(group.source, group.work_id, targets) {
                Ok(_) => deleted.extend(group.task_ids),
                Err(_) => failed.extend(group.task_ids),
            }
        }
        if need_kick {
            kick_queued_downloads(st);
        }
        (deleted, failed)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;

    if emit_event && !deleted_ids.is_empty() {
        state.emit_download_event(json!({ "batchDeleted": deleted_ids.len() }));
    }
    Ok(Json(json!({
        "deletedIds": deleted_ids,
        "failedIds": failed_ids,
        "requestId": state.req_id(),
    })))
}

async fn remove_damaged_download(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (s, w, _) = split_download_task_id(&id)?;
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || store.remove_invalid_download(s, w))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_download_event(json!({ "taskId": id, "removed": true }));
    Ok(Json(json!({ "taskId": id, "requestId": state.req_id() })))
}

fn sanitize_export_stem(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "export".to_string()
    } else {
        trimmed.chars().take(80).collect()
    }
}

fn ascii_fallback_filename(name: &str, ext: &str) -> String {
    let stem: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .take(64)
        .collect();
    let stem = stem.trim_matches('.');
    if stem.is_empty() {
        format!("pulppark-export.{ext}")
    } else if stem.to_ascii_lowercase().ends_with(&format!(".{ext}")) {
        stem.to_string()
    } else {
        format!("{stem}.{ext}")
    }
}

fn cleanup_stale_exports(export_root: &FsPath) {
    let Ok(entries) = fs::read_dir(export_root) else {
        return;
    };
    let cutoff = SystemTime::now().checked_sub(Duration::from_secs(3600));
    for entry in entries.flatten() {
        let path = entry.path();
        if let (Some(limit), Ok(meta)) = (cutoff, entry.metadata()) {
            if let Ok(modified) = meta.modified() {
                if modified < limit {
                    if meta.is_dir() {
                        let _ = fs::remove_dir_all(&path);
                    } else {
                        let _ = fs::remove_file(&path);
                    }
                }
            }
        }
    }
}

fn zip_export_files(dest_zip: &FsPath, files: &[(PathBuf, String)]) -> Result<(), ApiError> {
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};
    let out = fs::File::create(dest_zip)
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
    let mut writer = ZipWriter::new(out);
    let opts = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .large_file(true);
    let mut buf = [0u8; 65536];
    let mut used = HashSet::new();
    for (path, raw_name) in files {
        let mut entry_name: String = raw_name
            .replace('\\', "/")
            .split('/')
            .map(str::trim)
            .filter(|seg| !seg.is_empty() && *seg != "." && *seg != "..")
            .collect::<Vec<_>>()
            .join("/");
        if entry_name.is_empty() {
            entry_name = "file".to_string();
        }
        let mut unique = entry_name.clone();
        let mut n = 2usize;
        while !used.insert(unique.clone()) {
            unique = format!("{n}-{entry_name}");
            n += 1;
        }
        writer
            .start_file(&unique, opts)
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
        let mut input = fs::File::open(path)
            .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
        loop {
            let read_n = input
                .read(&mut buf)
                .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
            if read_n == 0 {
                break;
            }
            writer
                .write_all(&buf[..read_n])
                .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
        }
    }
    writer
        .finish()
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
    Ok(())
}

async fn export_download(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let (s, w, ch) = split_download_task_id(&id)?;
    export_work_impl(state, s, w, ch, q).await
}

async fn export_work(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    export_work_impl(state, source, work_id, None, q).await
}

async fn export_work_impl(
    state: Arc<AppState>,
    source: String,
    work_id: String,
    chapter_opt: Option<String>,
    q: HashMap<String, String>,
) -> Result<Response, ApiError> {
    let fmt = q
        .get("format")
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "cbz".to_string());
    let default_pages = state
        .settings
        .read()
        .ok()
        .and_then(|s| s["pdfPagesPerFile"].as_i64())
        .unwrap_or(300);
    let max_pages = q
        .get("pagesPerFile")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(default_pages)
        .clamp(0, 5000) as i32;
    let locale = state
        .settings
        .read()
        .ok()
        .and_then(|s| s["language"].as_str().filter(|v| !v.is_empty()).map(str::to_string))
        .unwrap_or_else(|| "zh-CN".to_string());

    let st = state.clone();
    let s_c = source.clone();
    let w_c = work_id.clone();
    let fmt_c = fmt.clone();
    let (out_path, filename, mime, ext): (PathBuf, String, &'static str, &'static str) =
        tokio::task::spawn_blocking(move || -> Result<(PathBuf, String, &'static str, &'static str), ApiError> {
            let export_root = st.cache_dir.join("exports");
            fs::create_dir_all(&export_root)
                .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
            cleanup_stale_exports(&export_root);
            let export_dir = export_root.join(format!("exp-{}", random_hex(8)));
            fs::create_dir_all(&export_dir)
                .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;

            let info = st
                .store
                .download_row_info(s_c.clone(), w_c.clone())
                .map_err(ApiError::from)?;
            let work_meta = st
                .store
                .download_entries()
                .ok()
                .and_then(|list| {
                    list.into_iter()
                        .find(|w| w.source == s_c && w.work_id == w_c)
                });
            let media = work_meta
                .as_ref()
                .map(|w| w.media.as_str())
                .filter(|m| !m.is_empty())
                .unwrap_or("comic")
                .to_string();
            let title = work_meta
                .as_ref()
                .map(|w| w.title.clone())
                .filter(|t| !t.trim().is_empty())
                .unwrap_or_else(|| w_c.clone());
            let chapter_id = chapter_opt
                .or_else(|| info.completed.first().cloned())
                .or_else(|| info.chapters.first().map(|c| c.id.clone()))
                .unwrap_or_else(|| "_".to_string());

            if fmt_c == "raw" && media == "video" {
                let key = ChapterKey {
                    source: s_c.clone(),
                    work_id: w_c.clone(),
                    chapter_id,
                };
                let exported = st.store.export_video_episode(
                    key,
                    export_dir.to_string_lossy().into_owned(),
                    Request::new(),
                )?;
                let path = PathBuf::from(&exported);
                let ext_str = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_else(|| "mp4".to_string());
                let (mime, ext) = match ext_str.as_str() {
                    "zip" => ("application/zip", "zip"),
                    "webm" => ("video/webm", "webm"),
                    "mkv" => ("video/x-matroska", "mkv"),
                    _ => ("video/mp4", "mp4"),
                };
                let name = format!("{}.{}", sanitize_export_stem(&title), ext);
                return Ok((path, name, mime, ext));
            }

            if fmt_c == "raw" && media == "novel" {
                let key = ChapterKey {
                    source: s_c.clone(),
                    work_id: w_c.clone(),
                    chapter_id,
                };
                let doc = st.store.offline_novel(key, locale, "none".to_string())?;
                let name = format!("{}.txt", sanitize_export_stem(&title));
                let out = export_dir.join(&name);
                fs::write(&out, doc.text.as_bytes())
                    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
                return Ok((out, name, "text/plain; charset=utf-8", "txt"));
            }

            if fmt_c == "raw" && matches!(media.as_str(), "bundle" | "article" | "voice") {
                let key = ChapterKey {
                    source: s_c.clone(),
                    work_id: w_c.clone(),
                    chapter_id,
                };
                let bundle = st.store.offline_bundle(key.clone())?;
                let mut resolved: Vec<(PathBuf, String)> = Vec::new();
                let mut used_names: HashSet<String> = HashSet::new();
                let unique_name = |used: &mut HashSet<String>, base: String| -> String {
                    if used.insert(base.clone()) {
                        return base;
                    }
                    let (stem, ext) = match base.rsplit_once('.') {
                        Some((s, e)) => (s.to_string(), format!(".{e}")),
                        None => (base.clone(), String::new()),
                    };
                    for idx in 2..=9999 {
                        let cand = format!("{stem}-{idx}{ext}");
                        if used.insert(cand.clone()) {
                            return cand;
                        }
                    }
                    base
                };
                let sniff_img_ext = |path: &FsPath| -> Option<&'static str> {
                    let mut head = [0u8; 16];
                    let n = fs::File::open(path).ok().and_then(|mut f| std::io::Read::read(&mut f, &mut head).ok())?;
                    if n >= 3 && head[0] == 0xFF && head[1] == 0xD8 && head[2] == 0xFF {
                        return Some("jpg");
                    }
                    if n >= 8 && &head[..8] == b"\x89PNG\r\n\x1a\n" {
                        return Some("png");
                    }
                    if n >= 6 && (&head[..6] == b"GIF87a" || &head[..6] == b"GIF89a") {
                        return Some("gif");
                    }
                    if n >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WEBP" {
                        return Some("webp");
                    }
                    if n >= 12 && &head[4..8] == b"ftyp" {
                        if &head[8..12] == b"avif" || &head[8..12] == b"avis" {
                            return Some("avif");
                        }
                    }
                    None
                };
                let mut has_hls = false;
                let mut image_seq = 0usize;
                let mut video_seq = 0usize;
                let is_article_bundle = !bundle.blocks.is_empty();
                for entry in &bundle.entries {
                    if let Ok(bf) = st.store.bundle_file(key.clone(), entry.id.clone()) {
                        let p = PathBuf::from(&bf.path);
                        if !p.is_file() {
                            continue;
                        }
                        let raw_ext = p
                            .extension()
                            .and_then(|e| e.to_str())
                            .map(|e| e.to_ascii_lowercase())
                            .unwrap_or_default();
                        let safe = sanitize_export_stem(&entry.name);
                        if raw_ext == "m3u8" {
                            has_hls = true;
                            video_seq += 1;
                            let origin = p.parent().unwrap_or_else(|| FsPath::new(""));
                            let folder = unique_name(
                                &mut used_names,
                                format!("video-{:02}", video_seq),
                            );
                            for path_ref in std::iter::once(p.as_path())
                                .chain(bf.resources.iter().map(FsPath::new))
                            {
                                if !path_ref.is_file() {
                                    continue;
                                }
                                let rel = path_ref
                                    .strip_prefix(origin)
                                    .ok()
                                    .and_then(FsPath::to_str)
                                    .map(|s| s.replace('\\', "/"))
                                    .or_else(|| {
                                        path_ref
                                            .file_name()
                                            .and_then(|n| n.to_str())
                                            .map(str::to_string)
                                    })
                                    .unwrap_or_else(|| "index.m3u8".to_string());
                                resolved.push((path_ref.to_path_buf(), format!("{folder}/{rel}")));
                            }
                            continue;
                        }
                        let final_ext = if raw_ext == "img" || raw_ext.is_empty() {
                            sniff_img_ext(&p)
                                .map(str::to_string)
                                .unwrap_or_else(|| if raw_ext.is_empty() { "bin".to_string() } else { raw_ext.clone() })
                        } else {
                            raw_ext.clone()
                        };
                        let base_name = if is_article_bundle && entry.kind == "image" {
                            image_seq += 1;
                            format!("images/{:02}.{}", image_seq, final_ext)
                        } else if is_article_bundle && entry.kind == "video" {
                            video_seq += 1;
                            format!("video-{:02}.{}", video_seq, final_ext)
                        } else if !final_ext.is_empty()
                            && !safe
                                .to_ascii_lowercase()
                                .ends_with(&format!(".{final_ext}"))
                        {
                            format!("{safe}.{final_ext}")
                        } else {
                            safe
                        };
                        let fname = unique_name(&mut used_names, base_name);
                        resolved.push((p, fname));
                    }
                }
                // Include article prose as article.txt alongside images & videos when exporting an article bundle
                let text_paragraphs: Vec<&str> = bundle
                    .blocks
                    .iter()
                    .filter(|b| b.kind == "text")
                    .filter_map(|b| b.text.as_deref())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect();
                if !text_paragraphs.is_empty() && (resolved.len() > 1 || has_hls || resolved.is_empty()) {
                    let article_txt_path = export_dir.join(format!("{}-article.txt", sanitize_export_stem(&title)));
                    let mut content = String::new();
                    if !title.trim().is_empty() {
                        content.push_str(title.trim());
                        content.push_str("\n\n");
                    }
                    content.push_str(&text_paragraphs.join("\n\n"));
                    if fs::write(&article_txt_path, content.as_bytes()).is_ok() {
                        let fname = unique_name(&mut used_names, "article.txt".to_string());
                        resolved.push((article_txt_path, fname));
                    }
                }
                if resolved.is_empty() {
                    return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
                }
                if resolved.len() == 1 && !has_hls {
                    let (p, fname) = resolved.remove(0);
                    let ext_lower = FsPath::new(&fname)
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| e.to_ascii_lowercase())
                        .unwrap_or_default();
                    let (mime, ext) = match ext_lower.as_str() {
                        "mp4" => ("video/mp4", "mp4"),
                        "mp3" => ("audio/mpeg", "mp3"),
                        "m4a" => ("audio/mp4", "m4a"),
                        "wav" => ("audio/wav", "wav"),
                        "flac" => ("audio/flac", "flac"),
                        "ogg" => ("audio/ogg", "ogg"),
                        "jpg" | "jpeg" => ("image/jpeg", "jpg"),
                        "png" => ("image/png", "png"),
                        "webp" => ("image/webp", "webp"),
                        "gif" => ("image/gif", "gif"),
                        "txt" => ("text/plain; charset=utf-8", "txt"),
                        "zip" => ("application/zip", "zip"),
                        _ => ("application/octet-stream", "bin"),
                    };
                    return Ok((p, fname, mime, ext));
                }
                let zip_name = format!("{}.zip", sanitize_export_stem(&title));
                let zip_path = export_dir.join(&zip_name);
                zip_export_files(&zip_path, &resolved)?;
                return Ok((zip_path, zip_name, "application/zip", "zip"));
            }

            let comic_fmt = if fmt_c == "pdf" {
                ComicFormat::Pdf
            } else {
                ComicFormat::Cbz
            };
            let files = st.store.export_comic(
                s_c.clone(),
                w_c.clone(),
                comic_fmt,
                max_pages,
                export_dir.to_string_lossy().into_owned(),
                st.cache_dir.to_string_lossy().into_owned(),
                locale,
                Request::new(),
            )?;
            if files.is_empty() {
                return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
            }
            if files.len() == 1 {
                let fname = files[0].clone();
                let path = export_dir.join(&fname);
                if !path.is_file() {
                    return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
                }
                let (mime, ext) = if fmt_c == "pdf" {
                    ("application/pdf", "pdf")
                } else {
                    ("application/vnd.comicbook+zip", "cbz")
                };
                return Ok((path, fname, mime, ext));
            }
            let pairs: Vec<(PathBuf, String)> = files
                .into_iter()
                .map(|f| (export_dir.join(&f), f))
                .filter(|(p, _)| p.is_file())
                .collect();
            if pairs.is_empty() {
                return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
            }
            let zip_name = format!("{}-{}.zip", sanitize_export_stem(&title), fmt_c);
            let zip_path = export_dir.join(&zip_name);
            zip_export_files(&zip_path, &pairs)?;
            Ok((zip_path, zip_name, "application/zip", "zip"))
        })
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    let file = tokio::fs::File::open(&out_path)
        .await
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
    let file_len = file
        .metadata()
        .await
        .map(|m| m.len())
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
    let stream = ReaderStream::with_capacity(file, 64 * 1024);
    let body = Body::from_stream(stream);

    state.log("info", "download.export", Some(&source), None, Some(200));

    let ascii_name = ascii_fallback_filename(&filename, ext);
    let encoded_name = utf8_percent_encode(&filename, NON_ALPHANUMERIC).to_string();
    let mut res = (StatusCode::OK, body).into_response();
    res.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    res.headers_mut()
        .insert(header::CONTENT_LENGTH, HeaderValue::from(file_len));
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res.headers_mut().insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    if let Ok(cd) = HeaderValue::from_str(&format!(
        "attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{encoded_name}"
    )) {
        res.headers_mut().insert(header::CONTENT_DISPOSITION, cd);
    }
    if let Ok(xf) = HeaderValue::from_str(&encoded_name) {
        res.headers_mut()
            .insert(HeaderName::from_static("x-export-filename"), xf);
    }
    Ok(res)
}

async fn import_cbz(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    let raw_name = headers
        .get("x-comic-filename")
        .and_then(|v| v.to_str().ok())
        .map(|s| percent_encoding::percent_decode_str(s).decode_utf8_lossy().into_owned())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Imported Comic".into());
    let requested_label = headers
        .get("x-download-label")
        .and_then(|v| v.to_str().ok())
        .map(|s| percent_encoding::percent_decode_str(s).decode_utf8_lossy().trim().to_owned())
        .filter(|s| !s.is_empty());
    let st = state.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let tmp = tempfile::NamedTempFile::new()
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
        fs::write(tmp.path(), &body)
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
        let file_str = tmp.path().to_string_lossy().into_owned();
        let dl_dir = st.downloads_dir.to_string_lossy().into_owned();
        let work_id = st.store.import_comic(
            file_str,
            raw_name.clone(),
            dl_dir,
            raw_name,
            Request::new(),
        )?;
        let effective_label = requested_label.or_else(|| {
            let (_, def) = st.download_label_config();
            (!def.is_empty()).then_some(def)
        });
        if let Some(ref lbl) = effective_label {
            let _ = st
                .store
                .set_download_labels(&[("local".to_owned(), work_id.clone())], Some(lbl));
            st.ensure_download_labels_registered(std::slice::from_ref(lbl));
        }
        Ok(json!({
            "taskId": format!("local:{}", work_id),
            "workId": work_id,
            "downloadLabel": effective_label,
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_download_event(res.clone());
    Ok(Json(res))
}

fn subscription_interval_ms(state: &AppState) -> i64 {
    let settings = state.settings.read().ok();
    let explicit_ms = settings
        .as_ref()
        .and_then(|s| s.get("subscriptionIntervalMs"))
        .and_then(Value::as_i64)
        .filter(|&ms| ms > 0);
    let legacy_hours = settings
        .as_ref()
        .and_then(|s| s.get("subscriptionUpdateHours"))
        .and_then(Value::as_i64)
        .filter(|&h| h > 0)
        .map(|h| h * 3_600_000);
    explicit_ms
        .or(legacy_hours)
        .unwrap_or(6 * 3_600_000)
        .clamp(60_000, 86_400_000)
}

async fn list_subscriptions(
    State(state): State<Arc<AppState>>,
    Query(_q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let interval_ms = subscription_interval_ms(&state);
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let targets_str = st
            .store
            .subscription_targets()
            .unwrap_or_else(|_| "[]".into());
        let targets: Vec<Value> = serde_json::from_str(&targets_str).unwrap_or_default();
        let items: Vec<Value> = targets
            .into_iter()
            .map(|t| {
                let last_success = t["lastSuccess"].as_i64().filter(|&n| n > 0).map(ms_to_iso);
                let next_due = t["nextDue"].as_i64().filter(|&n| n > 0).map(ms_to_iso);
                let last_checked = t["lastChecked"]
                    .as_i64()
                    .filter(|&n| n > 0)
                    .map(ms_to_iso)
                    .or_else(|| last_success.clone());
                let baseline_established = t["baseline"].as_bool().unwrap_or(false);
                let seen_count = t["seenCount"].as_i64().unwrap_or(0);
                let baseline_val = if baseline_established {
                    json!(format!("{seen_count}"))
                } else {
                    Value::Null
                };
                json!({
                    "subscriptionId": t["identity"].as_str().or_else(|| t["id"].as_str()).unwrap_or(""),
                    "source": t["source"].as_str().unwrap_or(""),
                    "dimension": t["dimension"].as_str().unwrap_or(""),
                    "target": t["target"].as_str().unwrap_or(""),
                    "label": t["label"],
                    "enabled": t["enabled"].as_bool().unwrap_or(true),
                    "notify": t["notify"].as_bool().unwrap_or(true),
                    "baseline": baseline_val,
                    "baselineEstablished": baseline_established,
                    "seenCount": seen_count,
                    "scanning": t["scanning"].as_bool().unwrap_or(false),
                    "lastSuccess": last_success,
                    "nextDue": next_due,
                    "lastCheckedAt": last_checked,
                    "lastError": t["lastError"]
                        .as_str()
                        .or_else(|| t["error"].as_str())
                        .filter(|s| !s.is_empty()),
                    "intervalMs": interval_ms,
                    "failures": t["failures"].as_u64().unwrap_or(0),
                    "version": 1,
                    "updatedAt": iso_now(),
                })
            })
            .collect();
        let (unread_rows, _) = st
            .store
            .subscription_events_query(None, "", true, None, 500)
            .unwrap_or_else(|_| (Vec::new(), false));
        let filter = st.block_filter();
        let mut sub_labels: HashMap<String, String> = HashMap::new();
        for item in &items {
            if let Some(id) = item["subscriptionId"].as_str() {
                let lbl = item["label"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| item["target"].as_str())
                    .unwrap_or("")
                    .to_string();
                sub_labels.insert(id.to_string(), lbl);
            }
        }
        let mut source_meta: HashMap<String, (String, String)> = HashMap::new();
        let mut unread_ids: Vec<String> = Vec::with_capacity(unread_rows.len());
        let mut blocked_unread_count = 0usize;
        for row in unread_rows {
            let eid = row["key"]
                .as_str()
                .or_else(|| row["eventKey"].as_str())
                .map(str::to_string);
            let Some(eid) = eid else { continue };
            if filter.subscriptions_enabled() {
                let (mapped, _) = map_subscription_event(&st, row, &sub_labels, &mut source_meta);
                if filter.match_subscription_event(&mapped).is_some() {
                    blocked_unread_count += 1;
                    continue;
                }
            }
            unread_ids.push(eid);
        }
        Ok(json!({
            "items": items,
            "intervalMs": interval_ms,
            "unreadCount": unread_ids.len(),
            "blockedUnreadCount": blocked_unread_count,
            "unreadEventIds": unread_ids,
            "page": { "limit": items.len().max(1), "nextCursor": Value::Null },
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn create_subscription(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let source = body["source"].as_str().unwrap_or("").to_string();
    let dimension = body["dimension"].as_str().unwrap_or("").to_string();
    let target = body["target"].as_str().unwrap_or("").to_string();
    let label = body["label"].as_str().unwrap_or("").to_string();
    let notify = body["notify"].as_bool().unwrap_or(true);
    let enabled = body["enabled"].as_bool().unwrap_or(true);
    let st = state.clone();
    let s_c = source.clone();
    let d_c = dimension.clone();
    let t_c = target.clone();
    let l_c = label.clone();
    let saved_id = tokio::task::spawn_blocking(move || -> Result<String, ApiError> {
        st.service.save_subscription(
            st.store.clone(),
            None,
            s_c.clone(),
            d_c.clone(),
            t_c.clone(),
            l_c,
            Request::new(),
        )?;
        let targets_str = st.store.subscription_targets().unwrap_or_else(|_| "[]".into());
        let rows: Vec<Value> = serde_json::from_str(&targets_str).unwrap_or_default();
        let found = rows.into_iter().rev().find(|r| {
            r["source"].as_str() == Some(s_c.as_str())
                && r["dimension"].as_str() == Some(d_c.as_str())
        });
        let id = found
            .as_ref()
            .and_then(|r| r["identity"].as_str().or_else(|| r["id"].as_str()))
            .map(str::to_string)
            .unwrap_or_else(|| format!("{s_c}:{d_c}:{t_c}"));
        if !enabled {
            st.store
                .set_subscription_option(id.clone(), Some(false), None)?;
        }
        if !notify {
            st.store
                .set_subscription_option(id.clone(), None, Some(false))?;
        }
        Ok(id)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let out = json!({
        "subscriptionId": saved_id,
        "source": source,
        "dimension": dimension,
        "target": target,
        "label": label,
        "enabled": enabled,
        "notify": notify,
        "version": 1,
        "updatedAt": iso_now(),
        "requestId": state.req_id(),
    });
    state.emit_event("subscription.updated", out.clone());
    Ok(Json(out))
}

async fn update_subscription(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let enabled = body.get("enabled").and_then(Value::as_bool);
    let notify = body.get("notify").and_then(Value::as_bool);
    let target = body.get("target").and_then(Value::as_str).map(str::to_string);
    let label = match body.get("label") {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Null) => Some(String::new()),
        _ => None,
    };
    let st = state.clone();
    let id_c = id.clone();
    let final_id = tokio::task::spawn_blocking(move || -> Result<String, ApiError> {
        let mut active_id = id_c.clone();
        if target.is_some() || label.is_some() {
            let targets_str = st.store.subscription_targets().unwrap_or_else(|_| "[]".into());
            let rows: Vec<Value> = serde_json::from_str(&targets_str).unwrap_or_default();
            if let Some(existing) = rows.into_iter().find(|r| {
                r["identity"].as_str() == Some(id_c.as_str())
                    || r["id"].as_str() == Some(id_c.as_str())
            }) {
                let src = existing["source"].as_str().unwrap_or_default().to_string();
                let dim = existing["dimension"].as_str().unwrap_or_default().to_string();
                let next_target = target.clone().unwrap_or_else(|| {
                    existing["target"].as_str().unwrap_or_default().to_string()
                });
                let next_label = label.unwrap_or_else(|| {
                    existing["label"].as_str().unwrap_or_default().to_string()
                });
                st.service.save_subscription(
                    st.store.clone(),
                    Some(id_c.clone()),
                    src.clone(),
                    dim.clone(),
                    next_target,
                    next_label,
                    Request::new(),
                )?;
                if target.is_some() {
                    let after_str = st.store.subscription_targets().unwrap_or_else(|_| "[]".into());
                    let after_rows: Vec<Value> = serde_json::from_str(&after_str).unwrap_or_default();
                    if let Some(updated) = after_rows.into_iter().rev().find(|r| {
                        r["source"].as_str() == Some(src.as_str())
                            && r["dimension"].as_str() == Some(dim.as_str())
                    }) {
                        if let Some(new_id) = updated["identity"]
                            .as_str()
                            .or_else(|| updated["id"].as_str())
                        {
                            active_id = new_id.to_string();
                        }
                    }
                }
            }
        }
        if let Some(en) = enabled {
            st.store
                .set_subscription_option(active_id.clone(), Some(en), None)?;
        }
        if let Some(no) = notify {
            st.store
                .set_subscription_option(active_id.clone(), None, Some(no))?;
        }
        Ok(active_id)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_event("subscription.updated", json!({ "subscriptionId": final_id }));
    Ok(Json(json!({
        "subscriptionId": final_id,
        "enabled": enabled.unwrap_or(true),
        "notify": notify.unwrap_or(true),
        "updatedAt": iso_now(),
        "requestId": state.req_id(),
    })))
}

async fn delete_subscription(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let id_c = id.clone();
    tokio::task::spawn_blocking(move || store.remove_subscription(id_c))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_event("subscription.updated", json!({ "subscriptionId": id, "deleted": true }));
    Ok(Json(json!({ "deleted": true, "requestId": state.req_id() })))
}

async fn check_subscription(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let id_c = id.clone();
    let outcome = tokio::task::spawn_blocking(move || {
        st.service
            .check_subscription_by_id(st.store.clone(), id_c, true, Request::new())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
    state.emit_event("subscription.updated", json!({ "subscriptionId": id }));
    let mut payload = outcome?;
    if let Some(obj) = payload.as_object_mut() {
        obj.insert("requestId".into(), json!(state.req_id()));
    }
    Ok(Json(payload))
}

fn cover_backfill_attempted() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static SET: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    SET.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}

fn map_subscription_event(
    state: &AppState,
    raw: Value,
    sub_labels: &HashMap<String, String>,
    source_meta: &mut HashMap<String, (String, String)>,
) -> (Value, bool) {
    let event_id = raw["key"]
        .as_str()
        .or_else(|| raw["eventKey"].as_str())
        .or_else(|| raw["event_id"].as_str())
        .unwrap_or("")
        .to_string();
    let source = raw["source"].as_str().unwrap_or("").to_string();
    let route = raw.get("route").filter(|v| v.is_object());
    let content_id = route
        .and_then(|r| r["id"].as_str())
        .or_else(|| raw["contentId"].as_str())
        .or_else(|| raw["content_id"].as_str())
        .unwrap_or("")
        .to_string();
    let kind = route
        .and_then(|r| r["kind"].as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("work")
        .to_string();
    let work_id = route
        .and_then(|r| r["workId"].as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| content_id.clone());
    let chapter_id = route
        .and_then(|r| r["chapterId"].as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let title = raw["title"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| route.and_then(|r| r["title"].as_str()).filter(|s| !s.is_empty()))
        .unwrap_or(&content_id)
        .to_string();
    let summary = route
        .and_then(|r| r["summary"].as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let mut author = route
        .and_then(|r| r["author"].as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let mut tags: Option<Value> = route.and_then(|r| r.get("tags")).filter(|v| v.is_array()).cloned();
    let mut authors: Option<Value> = route.and_then(|r| r.get("authors")).filter(|v| v.is_array()).cloned();
    let mut cover_url = route
        .and_then(|r| r["cover"].as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let mut cover_auth: Option<Value> = None;

    if !source.is_empty() && !work_id.is_empty()
        && (cover_url.is_none() || tags.is_none() || (author.is_none() && authors.is_none()))
    {
        if let Some(cached) = state.get_cached_work(&source, &work_id) {
            if cover_url.is_none() {
                if cached.get("coverAuthorization").is_some_and(|v| v.is_object()) {
                    cover_auth = cached.get("coverAuthorization").cloned();
                } else if let Some(u) = cached["cover"].as_str().filter(|s| !s.is_empty()) {
                    cover_url = Some(u.to_string());
                }
            }
            if tags.is_none() {
                tags = cached.get("tags").filter(|v| v.is_array()).cloned();
            }
            if authors.is_none() {
                authors = cached.get("authors").filter(|v| v.is_array()).cloned();
            }
            if author.is_none() {
                author = cached["author"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
            }
        }
        if cover_auth.is_none() && cover_url.is_none() || tags.is_none() {
            if let Ok(Some(stored_str)) = state.store.stored_work(source.clone(), work_id.clone()) {
                if let Ok(stored) = serde_json::from_str::<Value>(&stored_str) {
                    if cover_auth.is_none() && cover_url.is_none() {
                        if let Some(u) = stored["cover"].as_str().filter(|s| !s.is_empty()) {
                            cover_url = Some(u.to_string());
                        }
                    }
                    if tags.is_none() {
                        tags = stored.get("tags").filter(|v| v.is_array()).cloned();
                    }
                    if authors.is_none() {
                        authors = stored.get("authors").filter(|v| v.is_array()).cloned();
                    }
                }
            }
        }
    }
    if cover_auth.is_none() {
        if let Some(ref url) = cover_url {
            if url.starts_with("http://") || url.starts_with("https://") {
                cover_auth = Some(state.authorize_media(
                    &source,
                    &format!("sub-ev:{source}:{event_id}"),
                    url,
                    None,
                ));
            }
        }
    }

    let (media_kind, category) = source_meta
        .entry(source.clone())
        .or_insert_with(|| {
            if let Ok(m) = state.manifest_value(&source) {
                let mk = m["type"].as_str().unwrap_or("comic").to_string();
                let cat = m["category"].as_str().unwrap_or("other").to_string();
                (mk, cat)
            } else {
                ("comic".into(), "other".into())
            }
        })
        .clone();

    let unread = match raw.get("unread") {
        Some(Value::Bool(b)) => if *b { 1 } else { 0 },
        Some(Value::Number(n)) => if n.as_i64().unwrap_or(0) != 0 { 1 } else { 0 },
        _ => 0,
    };
    let targets: Vec<String> = raw["targets"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let target_labels: Vec<String> = targets
        .iter()
        .filter_map(|tid| sub_labels.get(tid).cloned())
        .filter(|s| !s.is_empty())
        .collect();
    let created_ms = raw["createdAt"].as_i64().unwrap_or(0);
    let observed_at = if created_ms > 0 {
        json!(ms_to_iso(created_ms))
    } else {
        Value::Null
    };
    let needs_backfill = cover_auth.is_none()
        && route.and_then(|r| r["cover"].as_str()).unwrap_or("").is_empty()
        && route.and_then(|r| r["summary"].as_str()).unwrap_or("").is_empty();
    let mut obj = json!({
        "event_id": event_id,
        "key": event_id,
        "source": source,
        "kind": kind,
        "mediaKind": media_kind,
        "category": category,
        "title": title,
        "contentId": content_id,
        "content_id": content_id,
        "workId": work_id,
        "unread": unread,
        "targets": targets,
        "targetLabels": target_labels,
        "observed_at": observed_at,
        "createdAt": created_ms,
    });
    if let Some(ch) = chapter_id {
        obj["chapterId"] = json!(ch);
    }
    if let Some(auth) = cover_auth {
        obj["coverAuthorization"] = auth;
    }
    if let Some(sum) = summary {
        obj["summary"] = json!(sum);
    }
    if let Some(auth_name) = author {
        obj["author"] = json!(auth_name);
    }
    if let Some(auth_list) = authors {
        obj["authors"] = auth_list;
    }
    if let Some(tag_list) = tags {
        obj["tags"] = tag_list;
    }
    (obj, needs_backfill)
}

fn decode_event_cursor(cursor: &str) -> Option<(i64, String)> {
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(cursor)
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(cursor))
        .ok()?;
    let pair: Value = serde_json::from_slice(&bytes).ok()?;
    let arr = pair.as_array()?;
    if arr.len() != 2 {
        return None;
    }
    let ts = arr[0]
        .as_i64()
        .or_else(|| arr[0].as_str().and_then(|s| s.parse::<i64>().ok()))?;
    let key = arr[1].as_str()?.to_string();
    Some((ts, key))
}

fn encode_event_cursor(ts: i64, key: &str) -> String {
    let payload = json!([ts, key]).to_string();
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(payload.as_bytes())
}

async fn list_subscription_events(
    State(state): State<Arc<AppState>>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let limit: u32 = q
        .get("limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(100)
        .clamp(1, 500);
    let unread_only = q.get("unread").map(String::as_str) == Some("1");
    let include_blocked = q.get("includeBlocked").map(String::as_str) == Some("1");
    let event_id = q
        .get("eventId")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let (after_time, after_key) = q
        .get("cursor")
        .and_then(|c| decode_event_cursor(c))
        .map(|(t, k)| (Some(t), k))
        .unwrap_or((None, String::new()));
    let st = state.clone();
    let (items, blocked_count, next_cursor, backfill_ids) = tokio::task::spawn_blocking(move || {
        let mut sub_labels: HashMap<String, String> = HashMap::new();
        if let Ok(targets_str) = st.store.subscription_targets() {
            if let Ok(rows) = serde_json::from_str::<Vec<Value>>(&targets_str) {
                for r in rows {
                    if let Some(id) = r["identity"].as_str().or_else(|| r["id"].as_str()) {
                        let lbl = r["label"]
                            .as_str()
                            .filter(|s| !s.trim().is_empty())
                            .or_else(|| r["target"].as_str())
                            .unwrap_or("")
                            .to_string();
                        sub_labels.insert(id.to_string(), lbl);
                    }
                }
            }
        }
        let filter = st.block_filter();
        let skip_block = include_blocked || event_id.is_some();
        let mut source_meta: HashMap<String, (String, String)> = HashMap::new();
        let mut out: Vec<Value> = Vec::with_capacity(limit as usize);
        let mut missing_sub_ids: Vec<String> = Vec::new();
        let mut blocked_count = 0usize;
        let mut cur_after_time = after_time;
        let mut cur_after_key = after_key;
        let mut last_raw_cursor: Option<(i64, String)> = None;
        let mut has_more_upstream = false;

        // Scan up to 5 batches so pagination stays full even when some events are filtered out.
        for _round in 0..5 {
            let (raw_items, batch_has_next) = st
                .store
                .subscription_events_query(
                    cur_after_time,
                    &cur_after_key,
                    unread_only,
                    event_id.as_deref(),
                    limit,
                )
                .unwrap_or_else(|_| (Vec::new(), false));
            has_more_upstream = batch_has_next;
            if raw_items.is_empty() {
                break;
            }
            for raw in raw_items {
                let (mut mapped, needs_backfill) =
                    map_subscription_event(&st, raw, &sub_labels, &mut source_meta);
                if let (Some(ts), Some(key)) = (
                    mapped["createdAt"].as_i64(),
                    mapped["event_id"].as_str().map(str::to_string),
                ) {
                    last_raw_cursor = Some((ts, key));
                }
                let reason = filter.match_subscription_event(&mapped);
                if let Some(ref r) = reason {
                    blocked_count += 1;
                    mapped["blocked"] = json!(true);
                    mapped["blockedReason"] = json!(r);
                    if !skip_block {
                        continue;
                    }
                } else {
                    mapped["blocked"] = json!(false);
                }
                if needs_backfill {
                    if let Some(tids) = mapped["targets"].as_array() {
                        for tid in tids {
                            if let Some(s) = tid.as_str() {
                                if !missing_sub_ids.iter().any(|x| x == s) {
                                    missing_sub_ids.push(s.to_string());
                                }
                            }
                        }
                    }
                }
                out.push(mapped);
                if out.len() >= limit as usize {
                    break;
                }
            }
            if out.len() >= limit as usize || !has_more_upstream || skip_block {
                break;
            }
            if let Some((ts, ref key)) = last_raw_cursor {
                cur_after_time = Some(ts);
                cur_after_key = key.clone();
            } else {
                break;
            }
        }

        let next_cursor = if has_more_upstream {
            last_raw_cursor.map(|(ts, key)| encode_event_cursor(ts, &key))
        } else {
            None
        };
        (out, blocked_count, next_cursor, missing_sub_ids)
    })
    .await
    .unwrap_or_else(|_| (Vec::new(), 0, None, Vec::new()));

    // Trigger one-shot background cover/summary backfill for legacy events missing metadata.
    if !backfill_ids.is_empty() {
        let incognito = state
            .settings
            .read()
            .ok()
            .and_then(|s| s.get("incognito").and_then(Value::as_bool))
            .unwrap_or(false);
        if !incognito {
            let mut to_run = Vec::new();
            if let Ok(mut seen) = cover_backfill_attempted().lock() {
                for id in backfill_ids.into_iter().take(4) {
                    if seen.insert(id.clone()) {
                        to_run.push(id);
                    }
                }
            }
            if !to_run.is_empty() {
                let bg = state.clone();
                spawn_worker_thread("sub-cover-backfill", move || {
                    let mut total = 0usize;
                    for id in to_run {
                        if let Ok(n) = bg.service.backfill_subscription_covers(
                            bg.store.clone(),
                            id,
                            Request::new(),
                        ) {
                            total += n;
                        }
                    }
                    if total > 0 {
                        bg.emit_event("subscription.updated", json!({ "backfilled": total }));
                    }
                });
            }
        }
    }

    Ok(Json(json!({
        "items": items,
        "blockedCount": blocked_count,
        "nextCursor": next_cursor,
        "page": { "limit": limit, "nextCursor": next_cursor },
        "requestId": state.req_id(),
    })))
}

async fn read_all_subscription_events(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || store.read_all_subscription_events())
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_event("subscription.updated", json!({ "readAll": true }));
    Ok(Json(json!({ "ok": true, "requestId": state.req_id() })))
}

async fn delete_subscription_events(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let all = body["all"].as_bool().unwrap_or(false);
    let event_id = if all {
        None
    } else {
        let id = body["eventId"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
        Some(id.to_string())
    };
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || store.remove_subscription_events(event_id))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_event("subscription.updated", json!({ "deleted": true, "all": all }));
    Ok(Json(json!({ "ok": true, "requestId": state.req_id() })))
}

async fn mark_events_read(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let ids: Vec<String> = body["eventIds"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let store = state.store.clone();
    let ids_clone = ids.clone();
    tokio::task::spawn_blocking(move || {
        if ids_clone.is_empty() {
            let _ = store.read_all_subscription_events();
        } else {
            for id in ids_clone {
                let _ = store.read_subscription_event(id);
            }
        }
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
    state.emit_event("subscription.updated", json!({ "readEventIds": ids }));
    Ok(Json(json!({ "ok": true, "requestId": state.req_id() })))
}

async fn backup_export_json(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    let settings = state
        .settings
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| json!({}));
    Ok(Json(json!({
        "format": "hentai-park-backup",
        "version": 1,
        "exportedAt": iso_now(),
        "settings": settings,
        "requestId": state.req_id(),
    })))
}

async fn backup_export_file_get(
    State(state): State<Arc<AppState>>,
    Query(_q): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    do_backup_export_file(state, None).await
}

async fn backup_export_file_post(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let password = body["password"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    do_backup_export_file(state, password).await
}

async fn do_backup_export_file(
    state: Arc<AppState>,
    password: Option<String>,
) -> Result<Response, ApiError> {
    let st = state.clone();
    let bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, ApiError> {
        let dir = tempfile::tempdir()
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
        let reg = st
            .service
            .plugin_registry(Request::new())
            .unwrap_or_else(|_| r#"{"sources":[]}"#.into());
        let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S").to_string();
        let path = st.store.create_desktop_backup(
            dir.path().to_string_lossy().into_owned(),
            stamp,
            BackupScope::Manual,
            true,
            true,
            true,
            reg,
            password,
            Request::new(),
        )?;
        fs::read(&path).map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let stamp = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let mut res = (StatusCode::OK, bytes).into_response();
    res.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    if let Ok(cd) = HeaderValue::from_str(&format!(
        "attachment; filename=\"pulp-park-{stamp}.parkbak\""
    )) {
        res.headers_mut().insert(header::CONTENT_DISPOSITION, cd);
    }
    Ok(res)
}

async fn backup_import_preview(
    State(state): State<Arc<AppState>>,
    Json(_body): Json<Value>,
) -> Json<Value> {
    Json(json!({
        "partitions": {},
        "totals": { "incoming": 1, "added": 1, "replaced": 0, "retained": 0, "conflicts": 0 },
        "restoredSourcesDisabled": false,
        "preview": true,
        "canImport": true,
        "requestId": state.req_id(),
    }))
}

async fn backup_import(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    if let Some(b64) = body["parkbakBase64"].as_str() {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "VALIDATION_ERROR"))?;
        let password = body["password"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let st = state.clone();
        tokio::task::spawn_blocking(move || -> Result<(), ApiError> {
            let tmp = tempfile::NamedTempFile::new()
                .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
            fs::write(tmp.path(), &bytes)
                .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
            let reg = st
                .service
                .plugin_registry(Request::new())
                .unwrap_or_else(|_| r#"{"sources":[]}"#.into());
            st.store.restore_desktop_backup(
                tmp.path().to_string_lossy().into_owned(),
                reg,
                password,
                Request::new(),
            )?;
            Ok(())
        })
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    }
    state.emit_event("account.updated", json!({ "restored": true }));
    Ok(Json(json!({ "restored": true, "requestId": state.req_id() })))
}

async fn list_tag_packs(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let items = tokio::task::spawn_blocking(move || -> Value {
        let raw = store.dictionary_inventory().unwrap_or_else(|_| "[]".into());
        serde_json::from_str(&raw).unwrap_or_else(|_| json!([]))
    })
    .await
    .unwrap_or_else(|_| json!([]));
    Ok(Json(json!({ "items": items, "requestId": state.req_id() })))
}

async fn list_available_tag_packs(State(state): State<Arc<AppState>>) -> Json<Value> {
    let service = state.service.clone();
    let items = tokio::task::spawn_blocking(move || -> Value {
        service
            .official_dictionaries(Request::new())
            .ok()
            .and_then(|idx| serde_json::from_str::<Value>(&idx.packages()).ok())
            .unwrap_or_else(|| json!([]))
    })
    .await
    .unwrap_or_else(|_| json!([]));
    Json(json!({ "items": items, "requestId": state.req_id() }))
}

async fn get_tag_pack(
    State(state): State<Arc<AppState>>,
    Path((source, locale)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let raw = tokio::task::spawn_blocking(move || store.installed_dictionary(source, locale))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let Some(bytes) = raw else {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
    };
    let parsed: Value = serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({}));
    Ok(Json(parsed))
}

async fn install_tag_pack(
    State(state): State<Arc<AppState>>,
    Path((source, locale)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let content = body.to_string().into_bytes();
    tokio::task::spawn_blocking(move || store.install_dictionary(source, locale, content))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "installed": true, "requestId": state.req_id() })))
}

async fn delete_tag_pack(
    State(state): State<Arc<AppState>>,
    Path((source, locale)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || store.remove_dictionary(source, locale))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "deleted": true, "requestId": state.req_id() })))
}

async fn translate_text(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let text = body["text"].as_str().unwrap_or("").to_string();
    let target = body["target"]
        .as_str()
        .or_else(|| body["to"].as_str())
        .or_else(|| body["locale"].as_str())
        .unwrap_or("zh-CN")
        .to_string();
    if text.trim().is_empty() {
        return Ok(Json(json!({ "text": "", "requestId": state.req_id() })));
    }
    let svc = state.service.clone();
    let translated = tokio::task::spawn_blocking(move || {
        svc.translate_text(text, target, Request::new())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "text": translated, "requestId": state.req_id() })))
}

async fn translate_search_keywords(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let text = body["text"].as_str().unwrap_or("").trim().to_string();
    let locales: Vec<String> = body["locales"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string))
                .take(8)
                .collect()
        })
        .unwrap_or_default();
    if text.is_empty() || locales.is_empty() {
        return Ok(Json(json!({ "translations": {}, "failed": 0, "requestId": state.req_id() })));
    }
    let svc = state.service.clone();
    let (translations, failed) = tokio::task::spawn_blocking(move || {
        let mut map = serde_json::Map::new();
        let mut failed = 0usize;
        for locale in locales {
            let target = match locale.as_str() {
                "zh-Hans" => "zh-CN",
                "zh-Hant" => "zh-TW",
                other => other,
            };
            if let Some(curated) = park_domain::curated_search_translation(&text, target) {
                map.insert(locale, json!(curated));
                continue;
            }
            match svc.translate_text(text.clone(), target.to_string(), Request::new()) {
                Ok(raw) => {
                    let norm = park_domain::normalize_search_translation(&text, target, &raw);
                    if !norm.is_empty() {
                        map.insert(locale, json!(norm));
                    }
                }
                Err(_) => failed += 1,
            }
        }
        (Value::Object(map), failed)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
    Ok(Json(json!({
        "translations": translations,
        "failed": failed,
        "requestId": state.req_id(),
    })))
}

async fn get_novel_notes(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let notes = tokio::task::spawn_blocking(move || store.novel_work_notes(source, work_id))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let items: Vec<Value> = notes
        .into_iter()
        .map(|n| {
            json!({
                "id": n.id,
                "chapterId": n.chapter_id,
                "offset": n.offset,
                "quote": n.quote,
                "note": n.note,
                "time": n.time,
            })
        })
        .collect();
    Ok(Json(json!({ "items": items, "requestId": state.req_id() })))
}

async fn create_novel_note(
    State(state): State<Arc<AppState>>,
    Path((_source, _work_id)): Path<(String, String)>,
    Json(_body): Json<Value>,
) -> Json<Value> {
    Json(json!({ "saved": true, "requestId": state.req_id() }))
}

async fn delete_novel_note(
    State(state): State<Arc<AppState>>,
    Path(_id): Path<String>,
) -> Json<Value> {
    Json(json!({ "deleted": true, "requestId": state.req_id() }))
}

async fn get_reverse_history(State(state): State<Arc<AppState>>) -> Json<Value> {
    let store = state.store.clone();
    let items = tokio::task::spawn_blocking(move || -> Value {
        store
            .reverse_history()
            .ok()
            .and_then(|h| serde_json::from_str(&h.entries()).ok())
            .unwrap_or_else(|| json!([]))
    })
    .await
    .unwrap_or_else(|_| json!([]));
    Json(json!({ "items": items, "requestId": state.req_id() }))
}

async fn save_reverse_history(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({ "saved": true, "requestId": state.req_id() }))
}

async fn delete_reverse_history(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({ "deleted": true, "requestId": state.req_id() }))
}
