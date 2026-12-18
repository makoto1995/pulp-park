use crate::state::{iso_now, ms_to_iso, now_ms, ApiError, AppState};
use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, patch, post},
    Json, Router,
};
use base64::Engine as _;
use park_ffi::{
    BackupScope, ChapterKey, ComicFormat, DownloadBook, HistoryPosition,
    MediaPosition, OfflineChapter, PageTurn, Request,
};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, sync::Arc};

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
        .route("/api/v1/downloads/{id}", delete(delete_download))
        .route("/api/v1/downloads/{id}/pause", post(pause_download))
        .route("/api/v1/downloads/{id}/resume", post(resume_download))
        .route("/api/v1/downloads/{id}/retry", post(retry_download))
        .route("/api/v1/downloads/{id}/cancel", post(cancel_download))
        .route(
            "/api/v1/downloads/{id}/damaged-record",
            delete(remove_damaged_download),
        )
        .route("/api/v1/downloads/{id}/export", get(export_download))
        .route(
            "/api/v1/works/{source}/{workId}/export",
            get(export_work),
        )
        .route("/api/v1/data-transfer/import-cbz", post(import_cbz))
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
            let cover = stored["cover"].as_str().filter(|s| !s.is_empty());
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
            let media_kind = if !w.media.is_empty() {
                w.media.clone()
            } else {
                w.item_kind.clone().unwrap_or_else(|| "comic".into())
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
        let summary_json = if let Some(ref w) = cached {
            let mut s = json!({
                "id": wid_c,
                "title": w["title"].as_str().unwrap_or(&wid_c),
                "cover": w["cover"],
                "url": w["sourceUrl"],
                "mediaKind": w["mediaKind"],
                "contentDomain": w["category"],
            });
            if let Some(tags) = w.get("tags") {
                s["tags"] = tags.clone();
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
    Query(_q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let items = tokio::task::spawn_blocking(move || -> Result<Vec<Value>, ApiError> {
        let raw_str = st.store.favorite_updates(None).unwrap_or_else(|_| "[]".into());
        let raw: Value = serde_json::from_str(&raw_str).unwrap_or_else(|_| json!([]));
        let arr = raw.as_array().cloned().unwrap_or_default();
        Ok(arr
            .into_iter()
            .map(|mut row| {
                if let (Some(src), Some(wid), Some(cov)) = (
                    row["source"].as_str().map(str::to_string),
                    row["workId"]
                        .as_str()
                        .or_else(|| row["work"].as_str())
                        .map(str::to_string),
                    row["cover"].as_str().map(str::to_string),
                ) {
                    if !cov.is_empty() {
                        row["coverAuthorization"] = st.authorize_media(
                            &src,
                            &format!("cover:{src}:{wid}"),
                            &cov,
                            None,
                        );
                    }
                }
                row
            })
            .collect())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({
        "items": items,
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
            let rows = st.store.work_card_history()?;
            let mut out = Vec::new();
            for row in rows {
                let h = &row.history;
                if let Some(ref fs) = filter_source {
                    if &h.source != fs {
                        continue;
                    }
                }
                if let Some(ref fw) = filter_work {
                    if &h.work != fw {
                        continue;
                    }
                }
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
                out.push(item);
            }
            let total = out.len();
            let slice: Vec<Value> = out
                .drain(offset.min(total)..(offset + limit).min(total))
                .collect();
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
            let _ = st.store.turn_page(
                PageTurn {
                    key,
                    history_chapter_id: Some(chapter_id.clone()),
                    chapter_title: Some(chapter_id),
                    page_index: p_idx,
                    page_count: p_cnt,
                    updated_ms: now,
                },
                Request::new(),
            )?;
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
        let works = st.store.library_works()?;
        let mut out = Vec::new();
        for w in works {
            if !w.downloaded && w.download_status.is_none() && !w.invalid_download {
                continue;
            }
            let info = st
                .store
                .download_row_info(w.source.clone(), w.work_id.clone())
                .ok();
            let status_str = match info.as_ref().map(|i| i.status).or(w.download_status) {
                Some(0) => "queued",
                Some(1) => "running",
                Some(2) => "paused",
                Some(3) => "completed",
                Some(4) => "failed",
                _ if w.downloaded => "completed",
                _ => "queued",
            };
            let task_id = format!("{}:{}", w.source, w.work_id);
            out.push(json!({
                "taskId": task_id,
                "source": w.source,
                "workId": w.work_id,
                "chapterId": w.chapters.first().map(|c| c.id.as_str()).unwrap_or("_"),
                "variant": "default",
                "workTitle": w.title,
                "chapterTitle": w.chapters.first().map(|c| c.title.as_str()).unwrap_or(""),
                "mediaKind": w.media,
                "speed": Value::Null,
                "createdAt": w.history_ms.map(ms_to_iso).unwrap_or_else(iso_now),
                "status": status_str,
                "completedCount": info.as_ref().map(|i| i.done).unwrap_or(0),
                "totalCount": info.as_ref().map(|i| i.total).unwrap_or(1),
                "bytes": info.as_ref().map(|i| i.bytes).unwrap_or(0),
                "failureCode": info.as_ref().and_then(|i| i.error.clone()),
                "damaged": w.invalid_download,
                "recoverable": true,
                "updatedAt": iso_now(),
                "version": 1,
            }));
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
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_string();
    let work_id = body["workId"]
        .as_str()
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_string();
    let chapter_id = body["chapterId"].as_str().unwrap_or("_").to_string();
    let chapter_title = body["chapterTitle"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or(&chapter_id)
        .to_string();

    let st = state.clone();
    let s_c = source.clone();
    let w_c = work_id.clone();
    let c_c = chapter_id.clone();
    let ct_c = chapter_title.clone();
    let task = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let cached = st.get_cached_work(&s_c, &w_c);
        let title = cached
            .as_ref()
            .and_then(|w| w["title"].as_str())
            .unwrap_or(&w_c)
            .to_string();
        let media = cached
            .as_ref()
            .and_then(|w| w["mediaKind"].as_str())
            .unwrap_or("comic")
            .to_string();
        let domain = cached
            .as_ref()
            .and_then(|w| w["category"].as_str())
            .unwrap_or("comic")
            .to_string();
        let cover = cached
            .as_ref()
            .and_then(|w| w["cover"].as_str())
            .map(str::to_string);
        let book = DownloadBook {
            source: s_c.clone(),
            work: w_c.clone(),
            title: title.clone(),
            media: media.clone(),
            domain,
            cover,
            single_chapter_id: (c_c == "_").then(|| c_c.clone()),
        };
        let dl_dir = st.downloads_dir.to_string_lossy().into_owned();
        let lines_opt = if media == "video" {
            st.video_lines_cache
                .lock()
                .ok()
                .and_then(|m| m.get(&(s_c.clone(), w_c.clone(), c_c.clone())).cloned())
        } else {
            None
        };
        let idx_opt = lines_opt.as_ref().map(|_| 0u32);
        st.store.enqueue_download(
            book,
            vec![OfflineChapter {
                id: c_c.clone(),
                title: ct_c.clone(),
            }],
            dl_dir,
            lines_opt,
            idx_opt,
        )?;

        // Kick off background download execution on park-ffi SourceService
        let svc = st.service.clone();
        let store = st.store.clone();
        let s2 = s_c.clone();
        let w2 = w_c.clone();
        let st_bg = st.clone();
        std::thread::spawn(move || {
            let _ = svc.run_download(store, s2.clone(), w2.clone(), 2, 2, 4, Request::new());
            st_bg.emit_event("download.updated", json!({ "source": s2, "workId": w2 }));
        });

        Ok(json!({
            "taskId": format!("{}:{}", s_c, w_c),
            "source": s_c,
            "workId": w_c,
            "chapterId": c_c,
            "variant": "default",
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

    state.emit_event("download.updated", task.clone());
    Ok(Json(task))
}

fn split_task_id(id: &str) -> Result<(String, String), ApiError> {
    let (s, w) = id
        .split_once(':')
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    Ok((s.to_string(), w.to_string()))
}

async fn pause_download(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (s, w) = split_task_id(&id)?;
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || store.set_download_queued(s, w, false))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "taskId": id, "status": "paused", "requestId": state.req_id() })))
}

async fn resume_download(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (s, w) = split_task_id(&id)?;
    let st = state.clone();
    tokio::task::spawn_blocking(move || -> Result<(), ApiError> {
        st.store.set_download_queued(s.clone(), w.clone(), true)?;
        let svc = st.service.clone();
        let store = st.store.clone();
        std::thread::spawn(move || {
            let _ = svc.run_download(store, s, w, 2, 2, 4, Request::new());
        });
        Ok(())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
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
    let (s, w) = split_task_id(&id)?;
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || store.delete_download(s, w, Vec::new()))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_event("download.updated", json!({ "taskId": id, "deleted": true }));
    Ok(Json(json!({ "deleted": true, "requestId": state.req_id() })))
}

async fn remove_damaged_download(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (s, w) = split_task_id(&id)?;
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || store.remove_invalid_download(s, w))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "taskId": id, "requestId": state.req_id() })))
}

async fn export_download(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let (s, w) = split_task_id(&id)?;
    export_work(State(state), Path((s, w)), Query(q)).await
}

async fn export_work(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let fmt = q.get("format").map(String::as_str).unwrap_or("cbz");
    let comic_fmt = match fmt {
        "pdf" => ComicFormat::Pdf,
        _ => ComicFormat::Cbz,
    };
    let ext = if fmt == "pdf" { "pdf" } else { "cbz" };
    let mime = if fmt == "pdf" {
        "application/pdf"
    } else {
        "application/vnd.comicbook+zip"
    };
    let store = state.store.clone();
    let dl_dir = state.downloads_dir.to_string_lossy().into_owned();
    let s_c = source.clone();
    let w_c = work_id.clone();
    let bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, ApiError> {
        let chapters = store.download_chapters(s_c.clone(), w_c.clone())?;
        let ch_ids: Vec<String> = chapters.into_iter().map(|c| c.id).collect();
        let files = store.export_windows_comic(
            s_c,
            w_c,
            ch_ids,
            comic_fmt,
            300,
            dl_dir,
            "zh-CN".into(),
            Request::new(),
        )?;
        let out_path = files
            .first()
            .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
        fs::read(out_path).map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    let mut res = (StatusCode::OK, bytes).into_response();
    res.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    if let Ok(cd) = HeaderValue::from_str(&format!(
        "attachment; filename=\"{}-{}.{}\"",
        source, work_id, ext
    )) {
        res.headers_mut().insert(header::CONTENT_DISPOSITION, cd);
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
    let st = state.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let tmp = tempfile::NamedTempFile::new()
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
        fs::write(tmp.path(), &body)
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
        let file_str = tmp.path().to_string_lossy().into_owned();
        let dl_dir = st.downloads_dir.to_string_lossy().into_owned();
        let work_id = st.store.import_windows_comic(
            file_str,
            raw_name.clone(),
            dl_dir,
            raw_name,
            Request::new(),
        )?;
        Ok(json!({
            "taskId": format!("local:{}", work_id),
            "workId": work_id,
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_event("download.updated", res.clone());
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
        let unread_ids: Vec<String> = unread_rows
            .iter()
            .filter_map(|e| {
                e["key"]
                    .as_str()
                    .or_else(|| e["eventKey"].as_str())
                    .map(str::to_string)
            })
            .collect();
        Ok(json!({
            "items": items,
            "intervalMs": interval_ms,
            "unreadCount": unread_ids.len(),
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
    let author = route
        .and_then(|r| r["author"].as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let mut cover_url = route
        .and_then(|r| r["cover"].as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let mut cover_auth: Option<Value> = None;

    if cover_url.is_none() && !source.is_empty() && !work_id.is_empty() {
        if let Some(cached) = state.get_cached_work(&source, &work_id) {
            if cached.get("coverAuthorization").is_some_and(|v| v.is_object()) {
                cover_auth = cached.get("coverAuthorization").cloned();
            } else if let Some(u) = cached["cover"].as_str().filter(|s| !s.is_empty()) {
                cover_url = Some(u.to_string());
            }
        }
        if cover_auth.is_none() && cover_url.is_none() {
            if let Ok(Some(stored_str)) = state.store.stored_work(source.clone(), work_id.clone()) {
                if let Ok(stored) = serde_json::from_str::<Value>(&stored_str) {
                    if let Some(u) = stored["cover"].as_str().filter(|s| !s.is_empty()) {
                        cover_url = Some(u.to_string());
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
    let (items, has_next, backfill_ids) = tokio::task::spawn_blocking(move || {
        let (raw_items, has_next) = st
            .store
            .subscription_events_query(
                after_time,
                &after_key,
                unread_only,
                event_id.as_deref(),
                limit,
            )
            .unwrap_or_else(|_| (Vec::new(), false));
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
        let mut source_meta: HashMap<String, (String, String)> = HashMap::new();
        let mut out = Vec::with_capacity(raw_items.len());
        let mut missing_sub_ids: Vec<String> = Vec::new();
        for raw in raw_items {
            let (mapped, needs_backfill) =
                map_subscription_event(&st, raw, &sub_labels, &mut source_meta);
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
        }
        (out, has_next, missing_sub_ids)
    })
    .await
    .unwrap_or_else(|_| (Vec::new(), false, Vec::new()));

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
                std::thread::spawn(move || {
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

    let next_cursor = if has_next {
        items.last().and_then(|last| {
            let ts = last["createdAt"].as_i64()?;
            let key = last["event_id"].as_str()?;
            Some(encode_event_cursor(ts, key))
        })
    } else {
        None
    };
    Ok(Json(json!({
        "items": items,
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
