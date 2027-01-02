use crate::state::{hex_encode, iso_now, normalize_work, ApiError, AppState, VoiceNodeMeta};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use base64::Engine as _;
use park_ffi::{BrowseMethod, ChapterKey, OfflineChapter, Request, SitePreference};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, sync::Arc};

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/v1/sources", get(list_sources))
        .route(
            "/api/v1/sources/{key}",
            get(get_source).delete(uninstall_source),
        )
        .route("/api/v1/sources/{key}/enable", post(enable_source))
        .route("/api/v1/sources/{key}/update", post(update_source))
        .route(
            "/api/v1/sources/{key}/filter-options",
            post(source_filter_options),
        )
        .route(
            "/api/v1/sources/{key}/suggestions",
            get(source_suggestions),
        )
        .route("/api/v1/sources/{key}/random", post(source_random))
        .route(
            "/api/v1/sources/{key}/rankings/{board}/options",
            get(ranking_options),
        )
        .route(
            "/api/v1/sources/{key}/favorites/folders",
            get(source_favorite_folders),
        )
        .route("/api/v1/sources/{key}/favorites", get(source_favorites))
        .route(
            "/api/v1/sources/{key}/favorites/import-page",
            post(import_source_favorites_page),
        )
        .route("/api/v1/suggestions", get(global_suggestions))
        .route("/api/v1/search/resolve", post(resolve_search))
        .route("/api/v1/discovery", get(discovery))
        .route("/api/v1/works", get(list_works))
        .route("/api/v1/search", post(search_works))
        .route("/api/v1/rankings", get(list_rankings))
        .route("/api/v1/reverse-search", post(reverse_search))
        .route("/api/v1/works/{source}/{workId}", get(get_work))
        .route(
            "/api/v1/works/{source}/{workId}/chapters",
            get(get_work_chapters),
        )
        .route(
            "/api/v1/works/{source}/{workId}/chapters/read-state",
            post(set_chapters_read_state),
        )
        .route(
            "/api/v1/works/{source}/{workId}/content",
            get(get_work_content),
        )
        .route(
            "/api/v1/works/{source}/{workId}/comments",
            get(get_work_comments),
        )
        .route(
            "/api/v1/works/{source}/{workId}/related",
            get(get_work_related),
        )
        .route(
            "/api/v1/works/{source}/{workId}/thumbnails",
            get(get_work_thumbnails),
        )
        .route(
            "/api/v1/works/{source}/{workId}/magnets",
            get(get_work_magnets),
        )
        .route(
            "/api/v1/works/{source}/{workId}/interaction",
            get(get_work_interaction).post(post_work_interaction),
        )
        .route(
            "/api/v1/works/{source}/{workId}/media-choices/{chapterId}",
            get(get_media_choices),
        )
        .route(
            "/api/v1/works/{source}/{workId}/navigation/{chapterId}",
            get(get_navigation),
        )
        .route(
            "/api/v1/works/{source}/{workId}/reader-mode",
            get(get_reader_mode).put(put_reader_mode),
        )
        .route("/api/v1/albums/{source}", get(get_album))
        .route("/api/v1/channels/{source}/targets", get(channel_targets))
        .route(
            "/api/v1/channels/{source}/normalize",
            post(channel_normalize),
        )
        .route("/api/v1/channels/{source}/posts", get(channel_posts))
        .route(
            "/api/v1/channels/{source}/saved",
            get(channel_saved).post(channel_save).delete(channel_remove),
        )
        .route("/api/v1/posts/{source}/{workId}", get(get_post))
        .route(
            "/api/v1/posts/{source}/{workId}/media/{mediaId}",
            get(get_post_media),
        )
}

fn load_all_sources_sync(state: &AppState) -> Result<Vec<Value>, ApiError> {
    load_all_sources_with_mode(state, false)
}

fn load_all_sources_with_mode(state: &AppState, minimal: bool) -> Result<Vec<Value>, ApiError> {
    let reg_str = state
        .service
        .plugin_registry(Request::new())
        .map_err(ApiError::from)?;
    let reg: Value = serde_json::from_str(&reg_str)
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "PARSE"))?;
    let rows = reg["sources"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let mut items = Vec::with_capacity(rows.len());
    for (idx, row) in rows.into_iter().enumerate() {
        let key = row["key"].as_str().unwrap_or_default().to_string();
        if key.is_empty() {
            continue;
        }
        let enabled = row["enabled"].as_bool().unwrap_or(true);
        let manifest = if minimal {
            json!({
                "key": key,
                "name": row["name"].as_str().unwrap_or(&key),
                "category": row["category"].as_str().unwrap_or("other"),
                "version": row["version"].as_str().unwrap_or("0.0.0"),
            })
        } else {
            state.manifest_value(&key).unwrap_or_else(|_| {
                json!({
                    "key": key,
                    "name": row["name"].as_str().unwrap_or(&key),
                    "category": row["category"].as_str().unwrap_or("other"),
                    "version": row["version"].as_str().unwrap_or("0.0.0"),
                })
            })
        };
        let official = row["origin"].as_str() == Some("bundled")
            || row["official"].as_bool().unwrap_or(true);
        let account_summary = if minimal {
            None
        } else {
            state.account_status_summary(&key, &manifest)
        };
        let mut entry = json!({
            "source": key,
            "enabled": enabled,
            "installed": true,
            "official": official,
            "custom": !official,
            "availableVersion": row["version"].as_str().or_else(|| manifest["version"].as_str()),
            "manifest": manifest,
            "updatedAt": row["updatedAt"].as_str().unwrap_or(&iso_now()),
            "defaultOrder": idx,
            "status": if enabled { "ready" } else { "disabled" },
        });
        if let Some(acc) = account_summary {
            entry["account"] = acc;
        }
        items.push(entry);
    }
    Ok(items)
}

async fn list_sources(
    State(state): State<Arc<AppState>>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let minimal = q
        .get("summary")
        .is_some_and(|v| v.eq_ignore_ascii_case("minimal"));
    let st = state.clone();
    let mut items = tokio::task::spawn_blocking(move || load_all_sources_with_mode(&st, minimal))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let offset: usize = q.get("cursor").and_then(|s| s.parse().ok()).unwrap_or(0);
    let limit: usize = q
        .get("limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(200)
        .clamp(1, 500);
    let total = items.len();
    let slice: Vec<Value> = items.drain(offset.min(total)..(offset + limit).min(total)).collect();
    let next_cursor = if offset + slice.len() < total {
        Some((offset + slice.len()).to_string())
    } else {
        None
    };
    Ok(Json(json!({
        "items": slice,
        "page": { "limit": limit, "nextCursor": next_cursor },
        "requestId": state.req_id(),
    })))
}

async fn get_source(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let check_update = q
        .get("checkUpdate")
        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
    let st = state.clone();
    let k = key.clone();
    let found = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let all = load_all_sources_sync(&st)?;
        let mut row = all
            .into_iter()
            .find(|s| s["source"].as_str() == Some(&k))
            .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
        if check_update {
            let app_ver = env!("CARGO_PKG_VERSION").to_string();
            if let Ok(upd) = st.service.check_plugin_updates(Request::new()) {
                for change in upd.items() {
                    let desc: Value =
                        serde_json::from_str(&change.description()).unwrap_or(Value::Null);
                    if desc["existing"]["key"].as_str() == Some(k.as_str())
                        && desc["entry"].is_object()
                    {
                        let entry_url = desc["entry"]["url"].as_str().unwrap_or("").to_string();
                        let offer = st.service.preview_plugin_change(
                            change,
                            app_ver,
                            Request::new(),
                        )?;
                        let preview = crate::routes_accounts::build_preview_payload(
                            &st,
                            offer,
                            &entry_url,
                            Some(format!("source:{k}")),
                        )?;
                        row["candidate"] = json!({
                            "manifest": preview["manifest"],
                            "version": preview["version"],
                            "sha256": preview["sha256"],
                            "permissions": preview["permissions"],
                        });
                        break;
                    }
                }
            }
        }
        Ok(row)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(found))
}

async fn uninstall_source(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let service = state.service.clone();
    let k = key.clone();
    tokio::task::spawn_blocking(move || {
        service.edit_plugins(vec![k], "remove".into(), None, Request::new())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.invalidate_manifest(&key);
    state.emit_event("source.updated", json!({ "source": key, "removed": true }));
    Ok(Json(json!({ "removed": true, "requestId": state.req_id() })))
}

async fn enable_source(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let enabled = body["enabled"].as_bool().unwrap_or(true);
    let service = state.service.clone();
    let k = key.clone();
    tokio::task::spawn_blocking(move || service.set_plugin_enabled(k, enabled, Request::new()))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.emit_event("source.updated", json!({ "source": key, "enabled": enabled }));
    Ok(Json(json!({
        "source": key,
        "enabled": enabled,
        "requestId": state.req_id(),
    })))
}

async fn update_source(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ApiError> {
    let payload = body.map(|Json(v)| v).unwrap_or_else(|| json!({}));
    let action = payload["action"].as_str().unwrap_or("update").to_string();
    let expected_sha = payload["expectedSha256"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let expected_ver = payload["expectedVersion"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let st = state.clone();
    let k = key.clone();
    let updated = tokio::task::spawn_blocking(move || -> Result<bool, ApiError> {
        let app_ver = env!("CARGO_PKG_VERSION").to_string();
        if action == "rollback" {
            let reg_raw = st.service.plugin_registry(Request::new())?;
            let reg: Value = serde_json::from_str(&reg_raw).unwrap_or(Value::Null);
            let old = reg["sources"]
                .as_array()
                .and_then(|arr| arr.iter().find(|r| r["key"].as_str() == Some(k.as_str())))
                .cloned()
                .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
            let scripts = crate::embedded::EmbeddedBundledScripts;
            let bundled = park_ffi::BundledScripts::asset(&scripts, format!("{k}.js"));
            let offer = st.service.preview_installed_plugin(
                old.to_string(),
                "restore".into(),
                bundled,
                app_ver,
                Request::new(),
            )?;
            st.service.confirm_plugin(
                offer,
                Box::new(crate::routes_accounts::NoopRecoveryBrowser),
                Request::new(),
            )?;
            return Ok(true);
        }
        let cache_key = format!("source:{k}");
        let offer = if let Some((cached_offer, meta)) = st.take_plugin_offer(&cache_key) {
            if let Some(ref exp_sha) = expected_sha {
                if !meta["sha256"]
                    .as_str()
                    .unwrap_or("")
                    .eq_ignore_ascii_case(exp_sha)
                {
                    return Err(ApiError::new(StatusCode::CONFLICT, "CHECKSUM_MISMATCH"));
                }
            }
            if let Some(ref exp_ver) = expected_ver {
                if meta["version"].as_str() != Some(exp_ver.as_str()) {
                    return Err(ApiError::new(StatusCode::CONFLICT, "VERSION_MISMATCH"));
                }
            }
            Some(cached_offer)
        } else {
            let upd = st.service.check_plugin_updates(Request::new())?;
            let mut matched = None;
            for change in upd.items() {
                let desc: Value =
                    serde_json::from_str(&change.description()).unwrap_or(Value::Null);
                if desc["existing"]["key"].as_str() == Some(k.as_str())
                    && desc["entry"].is_object()
                {
                    if let Some(ref exp_sha) = expected_sha {
                        if !desc["entry"]["sha256"]
                            .as_str()
                            .unwrap_or("")
                            .eq_ignore_ascii_case(exp_sha)
                        {
                            return Err(ApiError::new(StatusCode::CONFLICT, "CHECKSUM_MISMATCH"));
                        }
                    }
                    if let Some(ref exp_ver) = expected_ver {
                        if desc["entry"]["version"].as_str() != Some(exp_ver.as_str()) {
                            return Err(ApiError::new(StatusCode::CONFLICT, "VERSION_MISMATCH"));
                        }
                    }
                    matched = Some(st.service.preview_plugin_change(
                        change,
                        app_ver.clone(),
                        Request::new(),
                    )?);
                    break;
                }
            }
            matched
        };
        let Some(offer) = offer else {
            return Ok(false);
        };
        st.service.confirm_plugin(
            offer,
            Box::new(crate::routes_accounts::NoopRecoveryBrowser),
            Request::new(),
        )?;
        Ok(true)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    if updated {
        state.clear_manifest_cache();
        state.emit_event("source.updated", json!({ "source": key, "updated": true }));
    }
    Ok(Json(json!({
        "source": key,
        "updated": updated,
        "status": if updated { "completed" } else { "up_to_date" },
        "requestId": state.req_id(),
    })))
}

async fn source_filter_options(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let res = tokio::task::spawn_blocking(move || {
        st.browse_value(&key, BrowseMethod::FilterOptions, json!([body]))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let items = if res.is_array() {
        res
    } else {
        res.get("items").cloned().unwrap_or_else(|| json!([]))
    };
    Ok(Json(json!({ "items": items, "requestId": state.req_id() })))
}

async fn source_suggestions(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let keyword = q.get("keyword").cloned().unwrap_or_default();
    if keyword.trim().is_empty() {
        return Ok(Json(json!({ "items": [], "requestId": state.req_id() })));
    }
    let st = state.clone();
    let res = tokio::task::spawn_blocking(move || {
        st.browse_value(&key, BrowseMethod::SearchSuggestions, json!([keyword]))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
    let items = match res {
        Ok(v) if v.is_array() => v,
        Ok(v) => v.get("items").cloned().unwrap_or_else(|| json!([])),
        Err(_) => json!([]),
    };
    Ok(Json(json!({ "items": items, "requestId": state.req_id() })))
}

async fn global_suggestions(
    State(state): State<Arc<AppState>>,
    Query(_q): Query<HashMap<String, String>>,
) -> Json<Value> {
    Json(json!({ "items": [], "requestId": state.req_id() }))
}

const URI_COMPONENT_SET: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

fn extract_resolved_id(val: &Value) -> Option<String> {
    val.as_str()
        .or_else(|| val["id"].as_str())
        .or_else(|| val["workId"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

async fn resolve_search(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let input = body["input"].as_str().unwrap_or("").trim().to_string();
    let source = body["source"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if input.is_empty() {
        return Ok(Json(json!({ "items": [], "requestId": state.req_id() })));
    }
    let st = state.clone();
    let items = tokio::task::spawn_blocking(move || -> Vec<Value> {
        let mut out = Vec::new();
        let candidates: Vec<(String, Value)> = if let Some(src) = source.clone() {
            match st.manifest_value(&src) {
                Ok(manifest) => vec![(src, manifest)],
                Err(_) => vec![],
            }
        } else {
            load_all_sources_sync(&st)
                .unwrap_or_default()
                .into_iter()
                .filter(|item| item["enabled"].as_bool().unwrap_or(true))
                .filter_map(|item| {
                    let key = item["source"].as_str()?.to_string();
                    Some((key, item["manifest"].clone()))
                })
                .collect()
        };

        for (src, manifest) in candidates {
            let mut extracted: Vec<String> = Vec::new();
            if let Some(patterns) = manifest["linkPatterns"].as_array() {
                for pat in patterns.iter().filter_map(Value::as_str) {
                    if let Ok(re) = regex::Regex::new(pat) {
                        for cap in re.captures_iter(&input) {
                            if extracted.len() >= 100 {
                                break;
                            }
                            if let Some(m) = cap.get(1).or_else(|| cap.get(0)) {
                                let s = m.as_str().trim();
                                if !s.is_empty() && !extracted.iter().any(|x| x == s) {
                                    extracted.push(s.to_string());
                                }
                            }
                        }
                    }
                }
            }
            if extracted.is_empty() {
                if let Some(id_pat) = manifest["idPattern"].as_str() {
                    if let Ok(re) = regex::Regex::new(id_pat) {
                        if let Some(cap) = re.captures(&input) {
                            if cap.get(0).map(|m| m.as_str()) == Some(input.as_str()) {
                                let id = match (cap.get(1), cap.get(2)) {
                                    (Some(a), Some(b)) => format!("{}/{}", a.as_str(), b.as_str()),
                                    (Some(a), None) => a.as_str().to_string(),
                                    _ => input.clone(),
                                };
                                if !id.is_empty() {
                                    extracted.push(id);
                                }
                            }
                        }
                    }
                }
            }
            let has_resolve_link = manifest["capabilities"]["resolveLink"].as_bool() == Some(true);
            if extracted.is_empty() && source.is_some() && has_resolve_link {
                if let Ok(val) = st.browse_value(&src, BrowseMethod::ResolveLink, json!([input])) {
                    if let Some(id) = extract_resolved_id(&val) {
                        let enc_src = percent_encoding::utf8_percent_encode(&src, URI_COMPONENT_SET);
                        let enc_id = percent_encoding::utf8_percent_encode(&id, URI_COMPONENT_SET);
                        out.push(json!({
                            "source": src,
                            "type": "work",
                            "workId": id,
                            "href": format!("/work/{}/{}", enc_src, enc_id),
                        }));
                    }
                }
                continue;
            }
            for raw_id in extracted {
                let final_id = if has_resolve_link {
                    match st.browse_value(&src, BrowseMethod::ResolveLink, json!([raw_id])) {
                        Ok(val) => extract_resolved_id(&val).unwrap_or(raw_id),
                        Err(_) => continue,
                    }
                } else {
                    raw_id
                };
                let enc_src = percent_encoding::utf8_percent_encode(&src, URI_COMPONENT_SET);
                let enc_id = percent_encoding::utf8_percent_encode(&final_id, URI_COMPONENT_SET);
                out.push(json!({
                    "source": src,
                    "type": "work",
                    "workId": final_id,
                    "href": format!("/work/{}/{}", enc_src, enc_id),
                }));
            }
        }
        out
    })
    .await
    .unwrap_or_default();
    Ok(Json(json!({ "items": items, "requestId": state.req_id() })))
}

fn apply_cursor_to_params(cursor: Option<&str>, params: &mut serde_json::Map<String, Value>) {
    if let Some(cur) = cursor.filter(|s| !s.is_empty()) {
        if let Some(rest) = cur.strip_prefix("hpcur:") {
            if let Some((p_str, tok)) = rest.split_once(':') {
                let page_num = p_str.parse::<i64>().unwrap_or(2);
                params.insert("page".into(), json!(page_num));
                params.insert("cursor".into(), json!(tok));
            } else {
                params.insert("page".into(), json!(2));
                params.insert("cursor".into(), json!(rest));
            }
        } else if let Ok(page_num) = cur.parse::<i64>() {
            params.insert("page".into(), json!(page_num));
        } else {
            params.insert("page".into(), json!(2));
            params.insert("cursor".into(), json!(cur));
        }
    } else {
        params.insert("page".into(), json!(1));
    }
}

async fn source_random(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let k = key.clone();
    let filters = body.get("filters").cloned().unwrap_or_else(|| json!({}));
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let manifest = st.manifest_value(&k)?;
        let raw = st.browse_value(&k, BrowseMethod::Random, json!([{ "filters": filters }]))?;
        let raw_id = raw
            .as_str()
            .map(str::to_string)
            .or_else(|| raw.as_i64().map(|n| n.to_string()))
            .or_else(|| raw["id"].as_str().map(str::to_string))
            .or_else(|| raw["workId"].as_str().map(str::to_string))
            .unwrap_or_default();
        let final_id = if !raw_id.is_empty()
            && manifest["capabilities"]["resolveLink"].as_bool() == Some(true)
        {
            st.browse_value(&k, BrowseMethod::ResolveLink, json!([raw_id]))
                .ok()
                .and_then(|v| extract_resolved_id(&v))
                .unwrap_or(raw_id)
        } else {
            raw_id
        };
        if final_id.is_empty() {
            return Err(ApiError::source_error(StatusCode::BAD_GATEWAY, "PARSE"));
        }
        let enc_src = percent_encoding::utf8_percent_encode(&k, URI_COMPONENT_SET);
        let enc_id = percent_encoding::utf8_percent_encode(&final_id, URI_COMPONENT_SET);
        let href = format!("/work/{enc_src}/{enc_id}");
        let work = if raw.is_object() {
            normalize_work(&st, &k, &manifest, &raw)
        } else {
            json!({ "source": k, "workId": final_id })
        };
        Ok(json!({
            "source": k,
            "workId": final_id,
            "href": href,
            "work": work,
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn discovery(
    State(state): State<Arc<AppState>>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let filter_source = q.get("source").cloned().filter(|s| !s.is_empty());
    let filter_category = q.get("category").cloned().filter(|s| !s.is_empty());
    let filter_cats: Vec<String> = q
        .get("categories")
        .map(|s| {
            s.split(',')
                .map(str::trim)
                .filter(|x| !x.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let offset: usize = q.get("cursor").and_then(|s| s.parse().ok()).unwrap_or(0);
    let limit: usize = q
        .get("limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(6)
        .clamp(1, 16);

    let st = state.clone();
    let candidates = tokio::task::spawn_blocking(move || -> Result<Vec<(String, Value)>, ApiError> {
        let all = load_all_sources_sync(&st)?;
        let mut selected = Vec::new();
        for src in all {
            if src["enabled"] != true {
                continue;
            }
            let key = src["source"].as_str().unwrap_or_default().to_string();
            let manifest = src["manifest"].clone();
            if manifest["capabilities"]["feed"] != true {
                continue;
            }
            if manifest["account"]["required"] == true {
                continue;
            }
            if let Some(ref only) = filter_source {
                if &key != only {
                    continue;
                }
            }
            let cat = manifest["category"].as_str().unwrap_or("other");
            if let Some(ref c) = filter_category {
                if cat != c {
                    continue;
                }
            }
            if !filter_cats.is_empty() && !filter_cats.iter().any(|c| c == cat) {
                continue;
            }
            selected.push((key, manifest));
        }
        Ok(selected)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    let total = candidates.len();
    let page_slice: Vec<(String, Value)> = candidates
        .into_iter()
        .skip(offset)
        .take(limit)
        .collect();
    let next_cursor = if offset + page_slice.len() < total {
        Some((offset + page_slice.len()).to_string())
    } else {
        None
    };

    let mut handles = Vec::new();
    for (key, manifest) in page_slice {
        let st2 = state.clone();
        handles.push(tokio::task::spawn_blocking(move || {
            let feed_key = manifest["defaultFeed"]
                .as_str()
                .or_else(|| {
                    manifest["feeds"]
                        .as_array()
                        .and_then(|f| f.first())
                        .and_then(|f| f["key"].as_str())
                })
                .unwrap_or("latest")
                .to_string();
            let res = st2.browse_value(&key, BrowseMethod::Feed, json!([feed_key, { "page": 1 }]));
            (key, manifest, feed_key, res)
        }));
    }

    let mut shelves = Vec::new();
    let mut flat_items = Vec::new();
    let mut source_statuses = Vec::new();

    for h in handles {
        if let Ok((key, manifest, feed_key, res)) = h.await {
            match res {
                Ok(raw) => {
                    let works_raw = extract_items(&raw);
                    let works: Vec<Value> = works_raw
                        .iter()
                        .take(12)
                        .map(|w| normalize_work(&state, &key, &manifest, w))
                        .collect();
                    let source_name = manifest["name"]
                        .as_str()
                        .unwrap_or(&key)
                        .to_string();
                    let category = manifest["category"]
                        .as_str()
                        .unwrap_or("other")
                        .to_string();
                    source_statuses.push(json!({ "source": key, "status": "ok" }));
                    if !works.is_empty() {
                        flat_items.extend(works.iter().cloned());
                        shelves.push(json!({
                            "key": format!("{}:{}", key, feed_key),
                            "source": key,
                            "sourceName": source_name,
                            "category": category,
                            "title": source_name,
                            "feedKey": feed_key,
                            "hasNext": has_next_page(&raw),
                            "itemCount": works.len(),
                            "items": works,
                        }));
                    }
                }
                Err(e) => {
                    source_statuses.push(json!({ "source": key, "status": e.code }));
                }
            }
        }
    }

    Ok(Json(json!({
        "items": flat_items,
        "shelves": shelves,
        "sources": source_statuses,
        "page": { "limit": limit, "nextCursor": next_cursor },
        "requestId": state.req_id(),
    })))
}

async fn list_works(
    State(state): State<Arc<AppState>>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let source = q
        .get("source")
        .cloned()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    let feed = q.get("feed").cloned();
    let cursor = q.get("cursor").cloned();
    let link = q.get("link").cloned();
    let order = q.get("order").cloned();
    let filters_raw = q.get("filters").cloned();
    let limit: usize = q
        .get("limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(30)
        .clamp(1, 200);

    let st = state.clone();
    let src = source.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let manifest = st.manifest_value(&src)?;
        let feed_key = feed
            .filter(|f| !f.is_empty())
            .or_else(|| manifest["defaultFeed"].as_str().map(str::to_string))
            .or_else(|| {
                manifest["feeds"]
                    .as_array()
                    .and_then(|a| a.first())
                    .and_then(|f| f["key"].as_str().map(str::to_string))
            })
            .unwrap_or_else(|| "latest".into());

        let mut params = serde_json::Map::new();
        apply_cursor_to_params(cursor.as_deref(), &mut params);
        if let Some(ref ord) = order {
            params.insert("order".into(), json!(ord));
        }
        if let Some(ref f_str) = filters_raw {
            if let Ok(parsed) = serde_json::from_str::<Value>(f_str) {
                if let Some(common) = parsed.get("common").cloned() {
                    params.insert("common".into(), common);
                }
                params.insert("options".into(), parsed.clone());
                params.insert("filters".into(), parsed);
            }
        }

        let raw = if let Some(ref lnk) = link.as_deref().filter(|s| !s.trim().is_empty()) {
            if manifest["capabilities"]["searchLink"].as_bool() == Some(true) {
                st.browse_value(
                    &src,
                    BrowseMethod::SearchLink,
                    json!([lnk, Value::Object(params)]),
                )?
            } else {
                params.insert("link".into(), json!(lnk));
                st.browse_value(
                    &src,
                    BrowseMethod::Feed,
                    json!([feed_key, Value::Object(params)]),
                )?
            }
        } else {
            st.browse_value(
                &src,
                BrowseMethod::Feed,
                json!([feed_key, Value::Object(params)]),
            )?
        };

        let items: Vec<Value> = extract_items(&raw)
            .iter()
            .map(|w| normalize_work(&st, &src, &manifest, w))
            .collect();
        let next_cursor = compute_next_cursor(&raw, cursor.as_deref(), !items.is_empty());

        let sections: Option<Vec<Value>> = raw.get("sections").and_then(Value::as_array).map(|secs| {
            secs.iter()
                .enumerate()
                .map(|(i, sec)| {
                    let s_items: Vec<Value> = sec["items"]
                        .as_array()
                        .map(|a| a.iter().map(|w| normalize_work(&st, &src, &manifest, w)).collect())
                        .unwrap_or_default();
                    json!({
                        "key": sec["key"].as_str().map(str::to_string).unwrap_or_else(|| format!("sec-{}", i)),
                        "title": sec["title"].as_str().unwrap_or(""),
                        "items": s_items,
                    })
                })
                .collect()
        });

        let mut resp = json!({
            "items": items,
            "page": { "limit": limit, "nextCursor": next_cursor },
            "requestId": st.req_id(),
        });
        if let Some(secs) = sections {
            resp["sections"] = Value::Array(secs);
        }
        Ok(resp)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    Ok(Json(out))
}

async fn search_works(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let query_str = body["query"].as_str().unwrap_or("").trim().to_string();
    let single_source = body["source"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let requested_sources: Vec<String> = body["sources"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let category = body["category"].as_str().map(str::to_string);
    let media_kind = body["mediaKind"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let filters = body.get("filters").cloned();
    let cursor = body["cursor"].as_str().map(str::to_string);
    let limit = body["limit"].as_u64().unwrap_or(30).clamp(1, 200) as usize;

    let targets: Vec<String> = if let Some(src) = single_source {
        vec![src]
    } else if !requested_sources.is_empty() {
        requested_sources
    } else {
        let st = state.clone();
        let cat = category.clone();
        let mk = media_kind.clone();
        tokio::task::spawn_blocking(move || {
            load_all_sources_sync(&st)
                .unwrap_or_default()
                .into_iter()
                .filter(|s| {
                    let media_ok = mk
                        .as_deref()
                        .map(|want| {
                            let declared = s["manifest"]["mediaKind"]
                                .as_str()
                                .or_else(|| s["manifest"]["type"].as_str());
                            if let Some(d) = declared {
                                if d == want || d == "mixed" {
                                    return true;
                                }
                            }
                            match s["manifest"]["category"].as_str().unwrap_or("") {
                                "doujin" | "illustration" | "gallery" => want == "comic",
                                "anime" | "jav" | "adult" | "shortvideo" | "aiDrama" | "recording" | "live" => {
                                    want == "video"
                                }
                                "novel" => want == "novel",
                                "asmr" => want == "voice",
                                "feed" => want == "article",
                                "game" | "onlineGame" => want == "game",
                                "tavern" => want == "tavern",
                                _ => false,
                            }
                        })
                        .unwrap_or(true);
                    s["enabled"] == true
                        && s["manifest"]["capabilities"]["search"] == true
                        && s["manifest"]["account"]["required"] != true
                        && cat
                            .as_deref()
                            .map(|c| s["manifest"]["category"].as_str() == Some(c))
                            .unwrap_or(true)
                        && media_ok
                })
                .take(8)
                .filter_map(|s| s["source"].as_str().map(str::to_string))
                .collect::<Vec<_>>()
        })
        .await
        .unwrap_or_default()
    };

    if targets.len() == 1 {
        let src = targets[0].clone();
        let st = state.clone();
        let res = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
            let manifest = st.manifest_value(&src)?;
            let mut arg = serde_json::Map::new();
            arg.insert("query".into(), json!(query_str));
            arg.insert("keyword".into(), json!(query_str));
            apply_cursor_to_params(cursor.as_deref(), &mut arg);
            if let Some(f) = filters {
                if !f.is_null() {
                    if let Some(common) = f.get("common").cloned() {
                        arg.insert("common".into(), common);
                    }
                    arg.insert("filters".into(), f);
                }
            }
            let method = if manifest["metadataOnly"] == true
                && manifest["capabilities"]["metadataSearch"] == true
            {
                BrowseMethod::MetadataSearch
            } else {
                BrowseMethod::Search
            };
            let raw = st.browse_value(&src, method, json!([Value::Object(arg)]))?;
            let items: Vec<Value> = extract_items(&raw)
                .iter()
                .map(|w| normalize_work(&st, &src, &manifest, w))
                .collect();
            let next = compute_next_cursor(&raw, cursor.as_deref(), !items.is_empty());
            Ok(json!({
                "items": items,
                "page": { "limit": limit, "nextCursor": next },
                "requestId": st.req_id(),
            }))
        })
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
        return Ok(Json(res));
    }

    // Multi-source concurrent search
    let mut handles = Vec::new();
    for src in targets {
        let st = state.clone();
        let q_str = query_str.clone();
        let f_opt = filters.clone();
        handles.push(tokio::task::spawn_blocking(move || -> Vec<Value> {
            let Ok(manifest) = st.manifest_value(&src) else {
                return vec![];
            };
            let mut arg = serde_json::Map::new();
            arg.insert("query".into(), json!(q_str));
            arg.insert("keyword".into(), json!(q_str));
            arg.insert("page".into(), json!(1));
            if let Some(f) = f_opt {
                if !f.is_null() {
                    arg.insert("filters".into(), f);
                }
            }
            let method = if manifest["metadataOnly"] == true
                && manifest["capabilities"]["metadataSearch"] == true
            {
                BrowseMethod::MetadataSearch
            } else {
                BrowseMethod::Search
            };
            let Ok(raw) = st.browse_value(&src, method, json!([Value::Object(arg)])) else {
                return vec![];
            };
            extract_items(&raw)
                .iter()
                .take(15)
                .map(|w| normalize_work(&st, &src, &manifest, w))
                .collect()
        }));
    }

    let mut all_items = Vec::new();
    for h in handles {
        if let Ok(part) = h.await {
            all_items.extend(part);
        }
    }
    Ok(Json(json!({
        "items": all_items,
        "page": { "limit": limit, "nextCursor": Value::Null },
        "requestId": state.req_id(),
    })))
}

async fn source_favorite_folders(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let manifest = st.manifest_value(&key)?;
        if manifest["capabilities"]["favorites"].as_bool() != Some(true) {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "UNSUPPORTED",
            ));
        }
        let supports_folders = manifest["capabilities"]["favoriteFolders"].as_bool() == Some(true);
        if !supports_folders {
            return Ok(json!({
                "items": [],
                "supportedFolders": false,
                "requestId": st.req_id(),
            }));
        }
        let raw = st.browse_value(&key, BrowseMethod::FavoriteFolders, json!([]))?;
        let arr = if let Some(list) = raw.as_array() {
            list.clone()
        } else {
            extract_items(&raw)
        };
        let mut items = Vec::with_capacity(arr.len());
        let mut seen = std::collections::HashSet::new();
        for row in arr {
            let id = row["id"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| row["id"].as_i64().map(|n| n.to_string()));
            let Some(id) = id else { continue };
            if !seen.insert(id.clone()) {
                continue;
            }
            let name = row["name"]
                .as_str()
                .or_else(|| row["label"].as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&id)
                .to_string();
            let mut obj = json!({ "id": id, "name": name });
            if let Some(count) = row["count"].as_u64() {
                obj["count"] = json!(count);
            }
            items.push(obj);
        }
        Ok(json!({
            "items": items,
            "supportedFolders": true,
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn source_favorites(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let folder = q.get("folder").cloned().filter(|s| !s.trim().is_empty());
    let cursor = q.get("cursor").cloned().filter(|s| !s.trim().is_empty());
    let limit: usize = q
        .get("limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(50)
        .clamp(1, 200);
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let manifest = st.manifest_value(&key)?;
        if manifest["capabilities"]["favorites"].as_bool() != Some(true) {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "UNSUPPORTED",
            ));
        }
        let mut params = serde_json::Map::new();
        apply_cursor_to_params(cursor.as_deref(), &mut params);
        if let Some(ref f) = folder {
            params.insert("folder".into(), json!(f));
        }
        let raw = st.browse_value(&key, BrowseMethod::Favorites, json!([Value::Object(params)]))?;
        let items: Vec<Value> = extract_items(&raw)
            .iter()
            .map(|w| normalize_work(&st, &key, &manifest, w))
            .collect();
        let next_cursor = compute_next_cursor(&raw, cursor.as_deref(), !items.is_empty());
        Ok(json!({
            "items": items,
            "page": { "limit": limit, "nextCursor": next_cursor },
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn import_source_favorites_page(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let folder = body["folder"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let folder_name = body["folderName"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let cursor = body["cursor"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let create_cat = body
        .get("createCategoryByFolder")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let explicit_cat_ids: Vec<i64> = body
        .get("categoryIds")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()))
                .collect()
        })
        .unwrap_or_default();

    let st = state.clone();
    let src = key.clone();
    let (resp, created_cat) = tokio::task::spawn_blocking(move || -> Result<(Value, Option<Value>), ApiError> {
        let manifest = st.manifest_value(&src)?;
        if manifest["capabilities"]["favorites"].as_bool() != Some(true) {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "UNSUPPORTED",
            ));
        }

        let mut params = serde_json::Map::new();
        apply_cursor_to_params(cursor.as_deref(), &mut params);
        if let Some(ref f) = folder {
            params.insert("folder".into(), json!(f));
        }
        let raw = st.browse_value(&src, BrowseMethod::Favorites, json!([Value::Object(params)]))?;
        let raw_items = extract_items(&raw);
        let next_cursor = compute_next_cursor(&raw, cursor.as_deref(), !raw_items.is_empty());

        let mut cats = st.store.library_categories(None, None).unwrap_or_default();
        let mut name_to_id: HashMap<String, i64> =
            cats.iter().map(|c| (c.name.clone(), c.id)).collect();
        let mut target_cat_ids: Vec<i64> = explicit_cat_ids;
        let mut created_cat_evt: Option<Value> = None;
        let mut mapped_cat_id: Option<i64> = None;
        let mut mapped_cat_name: Option<String> = None;

        if create_cat {
            if let Some(ref fname) = folder_name {
                if let Some(&cid) = name_to_id.get(fname) {
                    mapped_cat_id = Some(cid);
                    mapped_cat_name = Some(fname.clone());
                    if !target_cat_ids.contains(&cid) {
                        target_cat_ids.push(cid);
                    }
                } else {
                    st.store.name_category(None, fname.clone())?;
                    cats = st.store.library_categories(None, None).unwrap_or_default();
                    name_to_id = cats.iter().map(|c| (c.name.clone(), c.id)).collect();
                    if let Some(&cid) = name_to_id.get(fname) {
                        mapped_cat_id = Some(cid);
                        mapped_cat_name = Some(fname.clone());
                        if !target_cat_ids.contains(&cid) {
                            target_cat_ids.push(cid);
                        }
                        created_cat_evt = Some(json!({
                            "id": cid.to_string(),
                            "name": fname,
                            "count": 0,
                        }));
                    }
                }
            }
        }

        // Snapshot existing library entries for this source so we merge categories cleanly without clobbering.
        let existing_works = st.store.library_works().unwrap_or_default();
        let mut existing_map: HashMap<String, (bool, Vec<i64>)> = HashMap::new();
        for w in existing_works {
            if w.source != src {
                continue;
            }
            let cids: Vec<i64> = w
                .category_names
                .iter()
                .filter_map(|n| name_to_id.get(n).copied())
                .collect();
            existing_map.insert(w.work_id, (w.favorite, cids));
        }

        let mut added: usize = 0;
        let mut existing: usize = 0;
        let mut fetched: usize = 0;

        for raw_item in &raw_items {
            let norm = normalize_work(&st, &src, &manifest, raw_item);
            let work_id = norm["workId"].as_str().unwrap_or("").trim().to_string();
            if work_id.is_empty() {
                continue;
            }
            fetched += 1;

            let mut summary = json!({
                "id": work_id,
                "title": norm["title"].as_str().unwrap_or(&work_id),
                "url": norm["sourceUrl"].as_str().unwrap_or(""),
                "mediaKind": norm["mediaKind"].as_str().unwrap_or("comic"),
                "contentDomain": norm["category"].as_str().unwrap_or("other"),
            });
            if let Some(cover) = norm["cover"].as_str().filter(|s| !s.is_empty()) {
                summary["cover"] = json!(cover);
            }
            for extra_key in ["tags", "authors", "pages", "subtitle", "presentation"] {
                if let Some(v) = norm.get(extra_key).filter(|v| !v.is_null()) {
                    summary[extra_key] = v.clone();
                }
            }
            let summary_json = summary.to_string();

            let (was_fav, prev_cats) = existing_map
                .get(&work_id)
                .cloned()
                .unwrap_or((false, Vec::new()));
            if was_fav {
                existing += 1;
            } else {
                added += 1;
            }

            let mut merged_cats = prev_cats;
            for cid in &target_cat_ids {
                if !merged_cats.contains(cid) {
                    merged_cats.push(*cid);
                }
            }

            let _ = st
                .store
                .save_work_summary(src.clone(), summary_json.clone(), Some(true));
            if !merged_cats.is_empty() {
                let _ = st.store.favorite_with_categories(
                    src.clone(),
                    summary_json,
                    merged_cats.clone(),
                );
            } else {
                let _ = st
                    .store
                    .set_stored_favorite(src.clone(), work_id.clone(), true);
            }
            existing_map.insert(work_id, (true, merged_cats));
        }

        let payload = json!({
            "fetched": fetched,
            "added": added,
            "existing": existing,
            "categoryId": mapped_cat_id.map(|id| id.to_string()),
            "categoryName": mapped_cat_name,
            "nextCursor": next_cursor,
            "hasNext": next_cursor.is_some(),
            "requestId": st.req_id(),
        });
        Ok((payload, created_cat_evt))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    if let Some(cat_evt) = created_cat {
        state.emit_event("category.updated", cat_evt);
    }
    state.emit_event("collection.changed", json!({ "source": key }));
    Ok(Json(resp))
}

async fn ranking_options(
    State(state): State<Arc<AppState>>,
    Path((key, board)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        match st.browse_value(&key, BrowseMethod::RankingOptions, json!([board])) {
            Ok(v) => Ok(v),
            Err(_) => {
                let manifest = st.manifest_value(&key)?;
                let opts = manifest["rankings"]
                    .as_array()
                    .and_then(|arr| arr.iter().find(|b| b["key"].as_str() == Some(board.as_str())))
                    .and_then(|b| b.get("options"))
                    .cloned()
                    .unwrap_or_else(|| json!([]));
                Ok(opts)
            }
        }
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let items = if res.is_array() {
        res
    } else {
        res.get("items").cloned().unwrap_or_else(|| json!([]))
    };
    Ok(Json(json!({ "items": items, "requestId": state.req_id() })))
}

async fn list_rankings(
    State(state): State<Arc<AppState>>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let source = q
        .get("source")
        .cloned()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    let board = q.get("board").cloned().unwrap_or_default();
    let cursor = q.get("cursor").cloned();
    let opts_raw = q.get("options").cloned();
    let limit: usize = q
        .get("limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(30)
        .clamp(1, 200);

    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let manifest = st.manifest_value(&source)?;
        let board_key = if !board.is_empty() {
            board
        } else {
            manifest["rankings"]
                .as_array()
                .and_then(|a| a.first())
                .and_then(|b| b["key"].as_str())
                .unwrap_or_default()
                .to_string()
        };
        let mut params = serde_json::Map::new();
        apply_cursor_to_params(cursor.as_deref(), &mut params);
        if let Some(opts) = opts_raw
            .as_deref()
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .filter(|v| v.is_object())
        {
            params.insert("options".into(), opts);
        } else {
            params.insert("options".into(), json!({}));
        }
        let raw = st.browse_value(
            &source,
            BrowseMethod::Ranking,
            json!([board_key, Value::Object(params)]),
        )?;
        let items: Vec<Value> = extract_items(&raw)
            .iter()
            .enumerate()
            .map(|(i, item)| {
                let mut m = item.as_object().cloned().unwrap_or_default();
                m.entry("source").or_insert_with(|| json!(source));
                m.entry("rank").or_insert_with(|| json!(i + 1));
                m.entry("kind").or_insert_with(|| json!("work"));
                if !m.contains_key("workId") {
                    if let Some(id) = m.get("id").cloned() {
                        m.insert("workId".into(), id);
                    }
                }
                if let Some(c) = m.get("cover").and_then(Value::as_str).map(str::to_string) {
                    if !c.is_empty() {
                        let auth = st.authorize_media(
                            &source,
                            &format!("rank:{source}:{i}"),
                            &c,
                            None,
                        );
                        m.insert("coverAuthorization".into(), auth);
                    }
                }
                Value::Object(m)
            })
            .collect();
        let next = compute_next_cursor(&raw, cursor.as_deref(), !items.is_empty());
        Ok(json!({
            "items": items,
            "page": { "limit": limit, "nextCursor": next },
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn reverse_search(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let source = body["source"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let b64 = body["contentBase64"].as_str().unwrap_or("");
    if source.is_empty() || b64.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let cand = st
            .service
            .reverse_image(source.clone(), bytes, Request::new())
            .map_err(ApiError::from)?;
        let rows_str = cand.preview().map_err(ApiError::from)?;
        let rows: Value = serde_json::from_str(&rows_str).unwrap_or_else(|_| json!([]));
        let items: Vec<Value> = rows
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .enumerate()
            .map(|(i, mut item)| {
                if let Some(obj) = item.as_object_mut() {
                    obj.entry("source").or_insert_with(|| json!(source));
                    if let Some(imgs) = obj.get_mut("images").and_then(Value::as_array_mut) {
                        for (j, im) in imgs.iter_mut().enumerate() {
                            if let Some(u) = im["url"].as_str().map(str::to_string) {
                                im["mediaAuthorization"] = st.authorize_media(
                                    &source,
                                    &format!("rev:{source}:{i}:{j}"),
                                    &u,
                                    None,
                                );
                            }
                        }
                    }
                }
                item
            })
            .collect();
        Ok(json!({
            "items": items,
            "page": { "limit": items.len().max(1), "nextCursor": Value::Null },
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

fn build_offline_work_fallback(
    st: &AppState,
    source: &str,
    work_id: &str,
    manifest: &Value,
) -> Option<Value> {
    let cached = st.get_cached_work(source, work_id);
    let stored: Option<Value> = st
        .store
        .stored_work(source.to_string(), work_id.to_string())
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok());
    let lib_meta = st
        .store
        .library_works()
        .ok()
        .and_then(|list| {
            list.into_iter()
                .find(|w| w.source == source && w.work_id == work_id)
        });
    let dl_info = st
        .store
        .download_row_info(source.to_string(), work_id.to_string())
        .ok();

    if cached.is_none() && stored.is_none() && lib_meta.is_none() && dl_info.is_none() {
        return None;
    }

    let mut raw = stored
        .or_else(|| cached.clone())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    raw.insert("id".into(), json!(work_id));
    if !raw.get("title").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty()) {
        if let Some(t) = lib_meta
            .as_ref()
            .map(|w| w.title.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            raw.insert("title".into(), json!(t));
        }
    }
    if (source == "local" || source == "_local")
        && !raw
            .get("sourceUrl")
            .or_else(|| raw.get("url"))
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty())
    {
        let eh_gid = raw
            .get("ehGid")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
            .map(str::to_string)
            .or_else(|| {
                work_id
                    .strip_prefix("eh-")
                    .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
                    .map(str::to_string)
            });
        let eh_token = raw
            .get("ehToken")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| s.len() >= 6 && s.chars().all(|c| c.is_ascii_hexdigit()))
            .map(str::to_string);
        if let (Some(gid), Some(tok)) = (eh_gid, eh_token) {
            raw.insert(
                "url".into(),
                json!(format!("https://e-hentai.org/g/{gid}/{tok}/")),
            );
        }
    }
    if let Some(ref lw) = lib_meta {
        if raw.get("category").and_then(Value::as_str).is_none() {
            if let Some(ref dom) = lw.content_domain {
                if !dom.is_empty() {
                    raw.insert("category".into(), json!(dom));
                }
            }
        }
        if raw.get("mediaKind").and_then(Value::as_str).is_none() {
            let mk = if lw.media == "bundle" {
                if lw.content_domain.as_deref() == Some("asmr") {
                    "voice"
                } else {
                    "article"
                }
            } else if !lw.media.is_empty() {
                lw.media.as_str()
            } else {
                lw.item_kind.as_deref().unwrap_or("comic")
            };
            raw.insert("mediaKind".into(), json!(mk));
        }
        if raw.get("presentation").and_then(Value::as_str).is_none() {
            if let Some(ref ik) = lw.item_kind {
                if ik == "post" {
                    raw.insert("presentation".into(), json!("post"));
                }
            }
        }
    }

    let raw_val = Value::Object(raw);
    let mut work = normalize_work(st, source, manifest, &raw_val);
    if let Some(obj) = work.as_object_mut() {
        obj.remove("_rawDetail");
        obj.insert("offline".into(), json!(true));
        obj.insert("requestId".into(), json!(st.req_id()));

        // Ensure downloaded / stored offline works can always enter reading & viewing offline
        let effective_kind = obj
            .get("mediaKind")
            .and_then(Value::as_str)
            .unwrap_or("comic")
            .to_string();
        if let Some(caps) = obj.get_mut("capabilities").and_then(Value::as_object_mut) {
            match effective_kind.as_str() {
                "novel" => {
                    caps.insert("textChapter".into(), json!(true));
                }
                "video" => {
                    caps.insert("videos".into(), json!(true));
                }
                "voice" => {
                    caps.insert("voiceResource".into(), json!(true));
                }
                _ => {
                    caps.insert("chapter".into(), json!(true));
                }
            }
        }

        // If no remote cover URL was persisted, authorize offline://cover so serve_media
        // falls back to local downloaded page-0 / first image.
        if !obj.contains_key("coverAuthorization")
            && (dl_info.is_some() || lib_meta.as_ref().is_some_and(|w| w.downloaded))
        {
            obj.insert(
                "coverAuthorization".into(),
                st.authorize_media(
                    source,
                    &format!("cover:{source}:{work_id}"),
                    "offline://cover",
                    None,
                ),
            );
        }
    }
    Some(work)
}

fn load_offline_chapters_fallback(st: &AppState, source: &str, work_id: &str) -> Option<Vec<Value>> {
    if let Ok(info) = st
        .store
        .download_row_info(source.to_string(), work_id.to_string())
    {
        if !info.chapters.is_empty() {
            return Some(
                info.chapters
                    .into_iter()
                    .map(|c| json!({ "id": c.id, "title": c.title }))
                    .collect(),
            );
        }
    }

    let stored: Option<Value> = st
        .store
        .stored_work(source.to_string(), work_id.to_string())
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok());
    if let Some(ref s) = stored {
        for key in ["chapters", "episodes", "tracks"] {
            if let Some(arr) = s.get(key).and_then(Value::as_array) {
                if !arr.is_empty() {
                    return Some(arr.clone());
                }
            }
        }
    }

    let lib_meta = st
        .store
        .library_works()
        .ok()
        .and_then(|list| {
            list.into_iter()
                .find(|w| w.source == source && w.work_id == work_id)
        });
    if let Some(ref lw) = lib_meta {
        if !lw.chapters.is_empty() {
            return Some(
                lw.chapters
                    .iter()
                    .map(|c| json!({ "id": c.id, "title": c.title }))
                    .collect(),
            );
        }
    }

    // Single-chapter downloaded / stored works (e.g. E-Hentai galleries, standalone articles)
    if stored.is_some()
        || lib_meta.is_some()
        || st
            .store
            .download_row_info(source.to_string(), work_id.to_string())
            .is_ok()
    {
        let single_id = stored
            .as_ref()
            .and_then(|s| s["singleChapterId"].as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("_");
        let title = stored
            .as_ref()
            .and_then(|s| s["title"].as_str())
            .or_else(|| lib_meta.as_ref().map(|w| w.title.as_str()))
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(work_id);
        return Some(vec![json!({ "id": single_id, "title": title })]);
    }

    None
}

async fn get_work(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let manifest_res = st.manifest_value(&source);
        let manifest = match manifest_res {
            Ok(m) => m,
            Err(e) => {
                if let Some(fb) = build_offline_work_fallback(&st, &source, &work_id, &json!({})) {
                    return Ok(fb);
                }
                return Err(e);
            }
        };
        let method = if manifest["metadataOnly"] == true
            && manifest["capabilities"]["metadataDetail"] == true
        {
            BrowseMethod::MetadataDetail
        } else {
            BrowseMethod::Detail
        };
        let args = if matches!(method, BrowseMethod::Detail) {
            if let Some(cached) = st.get_cached_work(&source, &work_id) {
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
            }
        } else {
            json!([work_id])
        };
        let raw = match st.browse_value(&source, method, args) {
            Ok(r) => r,
            Err(e) => {
                if let Some(fb) = build_offline_work_fallback(&st, &source, &work_id, &manifest) {
                    return Ok(fb);
                }
                return Err(e);
            }
        };
        let mut work = normalize_work(&st, &source, &manifest, &raw);
        if let Some(obj) = work.as_object_mut() {
            // Preserve raw chapters/metadata in work_cache for subsequent /chapters and /content calls
            obj.insert("_rawDetail".into(), raw);
            obj.insert("requestId".into(), json!(st.req_id()));
        }
        st.cache_work(&work);
        let mut public_work = work.clone();
        if let Some(obj) = public_work.as_object_mut() {
            obj.remove("_rawDetail");
        }
        Ok(public_work)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn get_work_chapters(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let directory_id = q
        .get("directoryId")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let req_cursor = q
        .get("cursor")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let manifest = st.manifest_value(&source).unwrap_or_else(|_| json!({}));

        let cached_entry = st.get_cached_work(&source, &work_id);
        let detail_opt = cached_entry
            .as_ref()
            .and_then(|w| w.get("_rawDetail").cloned());
        let mut offline_chapters_override: Option<Vec<Value>> = None;
        let detail = match detail_opt {
            Some(d) => d,
            None if manifest["metadataOnly"] == true => json!({ "chapters": [] }),
            None => {
                let args = if let Some(ref cached) = cached_entry {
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
                match st.browse_value(&source, BrowseMethod::Detail, args) {
                    Ok(d) => {
                        let mut w = normalize_work(&st, &source, &manifest, &d);
                        if let Some(obj) = w.as_object_mut() {
                            obj.insert("_rawDetail".into(), d.clone());
                        }
                        st.cache_work(&w);
                        d
                    }
                    Err(e) => {
                        if let Some(local_chs) =
                            load_offline_chapters_fallback(&st, &source, &work_id)
                        {
                            offline_chapters_override = Some(local_chs);
                            json!({})
                        } else {
                            return Err(e);
                        }
                    }
                }
            }
        };

        let root_voice_dir = if offline_chapters_override.is_none()
            && detail["voiceRoot"]["type"].as_str() == Some("directory")
        {
            detail["voiceRoot"]["id"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| Some(work_id.clone()))
        } else {
            None
        };
        let effective_dir = if offline_chapters_override.is_some() {
            None
        } else {
            directory_id.or(root_voice_dir)
        };

        let mut next_cursor: Value = Value::Null;
        let resolved_dir_id: Option<String>;
        let raw_chapters: Vec<Value> = if let Some(chs) = offline_chapters_override {
            resolved_dir_id = None;
            chs
        } else if let Some(dir_id) = effective_dir {
            let (page_num, upstream_cursor): (u32, Option<String>) = match req_cursor.as_deref() {
                Some(raw) => {
                    if let Some(rest) = raw.strip_prefix("vd:") {
                        if let Some((p_str, c_str)) = rest.split_once('|') {
                            let p = p_str.parse::<u32>().unwrap_or(1).max(1);
                            let c = (!c_str.is_empty()).then(|| c_str.to_string());
                            (p, c)
                        } else {
                            (rest.parse::<u32>().unwrap_or(1).max(1), None)
                        }
                    } else if let Ok(p) = raw.parse::<u32>() {
                        (p.max(1), None)
                    } else {
                        (1, Some(raw.to_string()))
                    }
                }
                None => (1, None),
            };
            let mut opts = json!({ "page": page_num });
            if let Some(ref uc) = upstream_cursor {
                opts["cursor"] = json!(uc);
            }
            match st.browse_value(
                &source,
                BrowseMethod::VoiceDirectory,
                json!([work_id, dir_id, opts]),
            ) {
                Ok(v) => {
                    let items = extract_items(&v);
                    let has_next = v["hasNext"].as_bool().unwrap_or(false);
                    let up_next = v["cursor"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    if has_next {
                        let encoded = match up_next {
                            Some(c) => format!("vd:{}|{}", page_num + 1, c),
                            None => format!("vd:{}|", page_num + 1),
                        };
                        next_cursor = json!(encoded);
                    }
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
                    st.cache_voice_directory_nodes(&source, &work_id, &dir_id, &metas, page_num > 1);
                    resolved_dir_id = Some(dir_id);
                    items
                }
                Err(e) => {
                    if let Some(local_chs) = load_offline_chapters_fallback(&st, &source, &work_id)
                    {
                        resolved_dir_id = None;
                        local_chs
                    } else {
                        return Err(e);
                    }
                }
            }
        } else {
            resolved_dir_id = None;
            if let Some(arr) = detail.get("chapters").and_then(Value::as_array) {
                arr.clone()
            } else if let Some(arr) = detail.get("episodes").and_then(Value::as_array) {
                arr.clone()
            } else if let Some(arr) = detail.get("tracks").and_then(Value::as_array) {
                arr.clone()
            } else {
                // Single-chapter work (typical for doujinshi / single video / voice / novel)
                let single_id = detail["singleChapterId"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .unwrap_or("_");
                vec![json!({
                    "id": single_id,
                    "title": detail["title"].as_str().unwrap_or(&work_id),
                })]
            }
        };

        let read_ids = st
            .store
            .read_chapter_ids(source.clone(), work_id.clone())
            .unwrap_or_default();

        let chapters: Vec<Value> = raw_chapters
            .into_iter()
            .enumerate()
            .map(|(idx, ch)| {
                let cid = ch["id"]
                    .as_str()
                    .or_else(|| ch["chapterId"].as_str())
                    .map(str::to_string)
                    .or_else(|| ch["id"].as_i64().map(|n| n.to_string()))
                    .unwrap_or_else(|| format!("{}", idx + 1));
                let title = ch["title"]
                    .as_str()
                    .or_else(|| ch["name"].as_str())
                    .unwrap_or(&cid)
                    .to_string();
                let prog = st
                    .store
                    .read(ChapterKey {
                        source: source.clone(),
                        work_id: work_id.clone(),
                        chapter_id: cid.clone(),
                    })
                    .ok()
                    .flatten();
                let is_read = read_ids.contains(&cid)
                    || prog.as_ref().is_some_and(|p| p.read);
                let read_state = if is_read {
                    "read"
                } else if prog
                    .as_ref()
                    .is_some_and(|p| p.page_index > 0 || p.position_seconds > 0)
                {
                    "in_progress"
                } else {
                    "unread"
                };
                let mut row = json!({
                    "source": source,
                    "workId": work_id,
                    "chapterId": cid,
                    "title": title,
                    "readState": read_state,
                    "pageProgress": prog.as_ref().map(|p| p.page_index),
                    "videoPosition": prog.as_ref().map(|p| p.position_seconds),
                    "duration": prog.as_ref().map(|p| p.duration_seconds).or_else(|| ch["duration"].as_i64()),
                    "version": 1,
                });
                if let Some(nt) = ch["type"].as_str().or_else(|| ch["nodeType"].as_str()) {
                    row["nodeType"] = json!(nt);
                }
                if let Some(u) = ch["url"].as_str().filter(|s| !s.is_empty()) {
                    row["mediaAuthorization"] = st.authorize_media(
                        &source,
                        &format!("ch:{source}:{work_id}:{cid}"),
                        u,
                        None,
                    );
                }
                row
            })
            .collect();

        let mut resp = json!({
            "items": chapters,
            "page": { "limit": chapters.len().max(1), "nextCursor": next_cursor },
            "requestId": st.req_id(),
        });
        if let Some(dir) = resolved_dir_id {
            resp["directoryId"] = json!(dir);
        }
        Ok(resp)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn set_chapters_read_state(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let read = body["read"].as_bool().unwrap_or(true)
        || body["readState"].as_str() == Some("read");
    let chs: Vec<OfflineChapter> = body["chapterIds"]
        .as_array()
        .or_else(|| body["chapters"].as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| {
                    if let Some(id) = v.as_str() {
                        Some(OfflineChapter {
                            id: id.to_string(),
                            title: id.to_string(),
                        })
                    } else {
                        let id = v["chapterId"]
                            .as_str()
                            .or_else(|| v["id"].as_str())?
                            .to_string();
                        let title = v["title"].as_str().unwrap_or(&id).to_string();
                        Some(OfflineChapter { id, title })
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let store = state.store.clone();
    let items: Vec<Value> = chs
        .iter()
        .map(|c| {
            json!({
                "source": source,
                "workId": work_id,
                "chapterId": c.id,
                "readState": if read { "read" } else { "unread" },
            })
        })
        .collect();
    tokio::task::spawn_blocking(move || store.mark_chapters_read(source, work_id, chs, read))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "items": items, "requestId": state.req_id() })))
}

fn authorize_thumbnail_item(
    st: &AppState,
    source: &str,
    work_id: &str,
    i: usize,
    item: &Value,
    shared_by_url: &mut HashMap<String, Value>,
) -> Option<Value> {
    let u = item
        .as_str()
        .or_else(|| item["url"].as_str())
        .filter(|s| !s.is_empty())?;
    let auth = shared_by_url
        .entry(u.to_string())
        .or_insert_with(|| {
            let mut hasher = Sha256::new();
            hasher.update(work_id.as_bytes());
            hasher.update(b"\0");
            hasher.update(u.as_bytes());
            let key = format!("thumb:{source}:{}", &hex_encode(&hasher.finalize())[..24]);
            st.authorize_media(source, &key, u, None)
        })
        .clone();
    let mut row = serde_json::Map::new();
    row.insert("index".into(), json!(item["index"].as_i64().unwrap_or(i as i64)));
    row.insert("mediaAuthorization".into(), auth);
    for field in ["width", "height", "offsetX", "offsetY"] {
        if let Some(n) = item.get(field).and_then(Value::as_i64) {
            row.insert(field.into(), json!(n));
        }
    }
    Some(Value::Object(row))
}

async fn get_work_content(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
) -> Json<Value> {
    let detail = state
        .get_cached_work(&source, &work_id)
        .and_then(|w| w.get("_rawDetail").cloned())
        .or_else(|| {
            state
                .store
                .stored_work(source.clone(), work_id.clone())
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        })
        .unwrap_or_else(|| json!({}));
    let mut shared_thumbs = HashMap::new();
    let thumbnails: Vec<Value> = detail
        .get("thumbnails")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .enumerate()
                .filter_map(|(i, item)| {
                    authorize_thumbnail_item(&state, &source, &work_id, i, item, &mut shared_thumbs)
                })
                .collect()
        })
        .unwrap_or_default();
    let images: Vec<Value> = detail
        .get("images")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .enumerate()
                .filter_map(|(i, item)| {
                    let full_url = item
                        .as_str()
                        .or_else(|| item["url"].as_str())
                        .filter(|s| !s.is_empty())?;
                    let thumb_url = item["thumbnail"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .unwrap_or(full_url);
                    let media_auth = state.authorize_media(
                        &source,
                        &format!("sample:{source}:{work_id}:{i}"),
                        full_url,
                        None,
                    );
                    let thumb_auth = if thumb_url == full_url {
                        media_auth.clone()
                    } else {
                        state.authorize_media(
                            &source,
                            &format!("sample-thumb:{source}:{work_id}:{i}"),
                            thumb_url,
                            None,
                        )
                    };
                    Some(json!({
                        "mediaAuthorization": media_auth,
                        "thumbnailAuthorization": thumb_auth,
                    }))
                })
                .collect()
        })
        .unwrap_or_default();
    Json(json!({
        "source": source,
        "workId": work_id,
        "summary": detail.get("summary").or_else(|| detail.get("description")).cloned().unwrap_or(Value::Null),
        "metadata": detail.get("metadata").cloned().unwrap_or_else(|| json!({})),
        "links": detail.get("links").cloned().unwrap_or_else(|| json!([])),
        "images": images,
        "thumbnails": thumbnails,
        "requestId": state.req_id(),
    }))
}

async fn get_work_comments(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let page_num = q
        .get("page")
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|&n| n >= 1)
        .unwrap_or(1);
    let cursor = q.get("cursor").filter(|s| !s.is_empty()).cloned();
    let sort = q.get("sort").filter(|s| !s.is_empty()).cloned();
    let parent_id = q.get("parentId").filter(|s| !s.is_empty()).cloned();
    let context = q
        .get("context")
        .and_then(|s| serde_json::from_str::<Value>(s).ok());
    let res = tokio::task::spawn_blocking(move || {
        let mut params = serde_json::Map::new();
        params.insert("page".into(), json!(page_num));
        if let Some(s) = sort {
            params.insert("sort".into(), json!(s));
        }
        if let Some(pid) = parent_id {
            params.insert("parentId".into(), json!(pid));
        }
        if let Some(ctx) = context {
            params.insert("context".into(), ctx);
        }
        apply_cursor_to_params(cursor.as_deref(), &mut params);
        st.browse_value(&source, BrowseMethod::Comments, json!([work_id, Value::Object(params)]))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let items = extract_items(&res);
    let next_cursor = res
        .get("cursor")
        .or_else(|| res.get("nextCursor"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let has_next = res["hasNext"].as_bool().unwrap_or(next_cursor.is_some());
    let out_page = res["page"].as_i64().unwrap_or(page_num);
    let sorts = res.get("sorts").cloned().unwrap_or_else(|| json!([]));
    let reset = res["reset"].as_bool().unwrap_or(false);
    Ok(Json(json!({
        "items": items,
        "hasNext": has_next,
        "cursor": next_cursor,
        "page": out_page,
        "sorts": sorts,
        "reset": reset,
        "requestId": state.req_id(),
    })))
}

async fn get_work_related(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let cursor = q.get("cursor").cloned();
    let page_num = q
        .get("page")
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|&n| n >= 1)
        .unwrap_or(1);
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let manifest = st.manifest_value(&source)?;
        let mut params = serde_json::Map::new();
        params.insert("page".into(), json!(page_num));
        apply_cursor_to_params(cursor.as_deref(), &mut params);
        let raw = st.browse_value(&source, BrowseMethod::Related, json!([work_id, Value::Object(params)]))?;
        let items: Vec<Value> = extract_items(&raw)
            .iter()
            .map(|w| normalize_work(&st, &source, &manifest, w))
            .collect();
        let next = compute_next_cursor(&raw, None, !items.is_empty());
        let has_next = raw["hasNext"].as_bool().unwrap_or(next.is_some());
        Ok(json!({
            "items": items,
            "hasNext": has_next,
            "cursor": next,
            "page": { "limit": items.len().max(1), "nextCursor": next },
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn get_work_thumbnails(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let page: i64 = q.get("page").and_then(|s| s.parse().ok()).unwrap_or(1);
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let raw = st.browse_value(&source, BrowseMethod::Thumbnails, json!([work_id, page]))?;
        let mut shared_thumbs = HashMap::new();
        let items: Vec<Value> = extract_items(&raw)
            .iter()
            .enumerate()
            .filter_map(|(i, item)| {
                authorize_thumbnail_item(&st, &source, &work_id, i, item, &mut shared_thumbs)
            })
            .collect();
        Ok(json!({
            "items": items,
            "hasNext": has_next_page(&raw),
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn get_work_magnets(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let raw = tokio::task::spawn_blocking(move || {
        st.browse_value(&source, BrowseMethod::MetadataMagnets, json!([work_id]))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let items = extract_items(&raw);
    Ok(Json(json!({ "items": items, "requestId": state.req_id() })))
}

async fn get_work_interaction(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let raw = tokio::task::spawn_blocking(move || {
        st.service
            .site_interactions(source, work_id, None, Request::new())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let val: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!([]));
    Ok(Json(json!({
        "result": val,
        "interaction": val,
        "requestId": state.req_id(),
    })))
}

async fn post_work_interaction(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    if body["confirmed"] != true {
        return Err(ApiError::new(StatusCode::CONFLICT, "CONFIRM_REQUIRED"));
    }
    let req_obj = &body["request"];
    let pref = match req_obj["type"].as_str() {
        Some("like") => req_obj["value"].as_bool().map(|v| SitePreference::Like { enabled: v }),
        Some("favorite") => {
            if let Some(folder) = req_obj["folder"].as_str().filter(|s| !s.is_empty()) {
                Some(SitePreference::FavoriteIn {
                    folder: folder.to_string(),
                })
            } else {
                req_obj["value"]
                    .as_bool()
                    .map(|v| SitePreference::Favorite { enabled: v })
            }
        }
        Some("rating") => req_obj["value"].as_f64().map(|stars| SitePreference::Rating { stars }),
        _ => {
            if let Some(v) = req_obj["like"].as_bool() {
                Some(SitePreference::Like { enabled: v })
            } else if let Some(v) = req_obj["favorite"].as_bool() {
                Some(SitePreference::Favorite { enabled: v })
            } else if let Some(stars) = req_obj["rating"].as_f64() {
                Some(SitePreference::Rating { stars })
            } else if let Some(folder) = req_obj["folder"].as_str() {
                Some(SitePreference::FavoriteIn {
                    folder: folder.to_string(),
                })
            } else {
                None
            }
        }
    };
    let st = state.clone();
    let raw = tokio::task::spawn_blocking(move || {
        st.service
            .site_interactions(source, work_id, pref, Request::new())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let val: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!([]));
    Ok(Json(json!({
        "result": val,
        "interaction": val,
        "requestId": state.req_id(),
    })))
}

async fn get_media_choices(
    State(state): State<Arc<AppState>>,
    Path((source, work_id, chapter_id)): Path<(String, String, String)>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let lines = st
            .service
            .video_lines(source.clone(), work_id.clone(), chapter_id.clone(), Request::new())
            .map_err(ApiError::from)?;
        if let Ok(mut cache) = st.video_lines_cache.lock() {
            cache.insert((source.clone(), work_id.clone(), chapter_id.clone()), lines.clone());
        }
        let opts = lines.options();
        let mut choices = Vec::with_capacity(opts.len());
        let mut last_err: Option<park_ffi::SourceFailure> = None;
        for (i, opt) in opts.into_iter().enumerate() {
            match lines.play(i as i32, Request::new()) {
                Ok(sess) => {
                    let local = sess.local_url();
                    let fmt = if local.to_ascii_lowercase().contains(".m3u8") {
                        "hls"
                    } else {
                        "mp4"
                    };
                    let auth = st.authorize_direct_media(
                        &source,
                        &format!("vid:{source}:{work_id}:{chapter_id}:{i}"),
                        &local,
                    );
                    if let Ok(mut ps) = st.playback_sessions.lock() {
                        if let Some(id) = auth["authorizationId"].as_str() {
                            ps.insert(id.to_string(), sess);
                        }
                    }
                    choices.push(json!({
                        "id": i.to_string(),
                        "label": opt.label,
                        "preferred": opt.preferred,
                        "mirrors": 1,
                        "format": fmt,
                        "mediaAuthorization": auth,
                    }));
                }
                Err(err) => {
                    last_err = Some(err);
                }
            }
        }
        if choices.is_empty() {
            if let Some(err) = last_err {
                return Err(ApiError::from(err));
            }
        }
        Ok(json!({
            "items": choices,
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn get_navigation(
    State(state): State<Arc<AppState>>,
    Path((source, work_id, chapter_id)): Path<(String, String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Json<Value> {
    const PAGE_LIMIT: usize = 200;
    let offset = q
        .get("cursor")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);
    let mut chapters = state
        .get_cached_work(&source, &work_id)
        .and_then(|w| {
            w.get("_rawDetail")
                .and_then(|d| d.get("chapters"))
                .or_else(|| w.get("chapters"))
                .and_then(Value::as_array)
                .cloned()
        })
        .unwrap_or_default();
    if chapters.is_empty() {
        if let Some(vn) = state.get_voice_node(&source, &work_id, &chapter_id) {
            let is_media = matches!(vn.node_type.as_str(), "audio" | "video");
            let siblings = state.list_voice_dir_nodes(&source, &work_id, &vn.directory_id);
            chapters = siblings
                .into_iter()
                .filter(|n| {
                    if is_media {
                        matches!(n.node_type.as_str(), "audio" | "video")
                    } else {
                        matches!(n.node_type.as_str(), "image" | "script" | "subtitle")
                    }
                })
                .map(|n| {
                    json!({
                        "chapterId": n.chapter_id,
                        "title": n.title,
                        "nodeType": n.node_type,
                    })
                })
                .collect();
        }
    }
    if chapters.is_empty() {
        if let Some(local_chs) = load_offline_chapters_fallback(&state, &source, &work_id) {
            chapters = local_chs;
        }
    }
    let idx = chapters.iter().position(|c| {
        c["id"].as_str() == Some(&chapter_id)
            || c["chapterId"].as_str() == Some(&chapter_id)
            || c["id"].as_i64().map(|n| n.to_string()).as_deref() == Some(&chapter_id)
    });
    let prev = idx.and_then(|i| if i > 0 { chapters.get(i - 1) } else { None });
    let next = idx.and_then(|i| chapters.get(i + 1));
    let map_ch = |c: &Value| {
        let id = c["chapterId"]
            .as_str()
            .or_else(|| c["id"].as_str())
            .map(str::to_string)
            .or_else(|| c["id"].as_i64().map(|n| n.to_string()))
            .unwrap_or_default();
        json!({
            "chapterId": id,
            "title": c["title"].as_str().unwrap_or(&id),
        })
    };
    let page_items: Vec<Value> = chapters
        .iter()
        .skip(offset)
        .take(PAGE_LIMIT)
        .map(map_ch)
        .collect();
    let next_cursor = if offset + PAGE_LIMIT < chapters.len() {
        Some((offset + PAGE_LIMIT).to_string())
    } else {
        None
    };
    Json(json!({
        "previous": prev.map(map_ch),
        "next": next.map(map_ch),
        "items": page_items,
        "page": {
            "limit": PAGE_LIMIT,
            "nextCursor": next_cursor,
        },
        "requestId": state.req_id(),
    }))
}

async fn get_reader_mode(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let store = state.store.clone();
    let mode_int = tokio::task::spawn_blocking(move || {
        store.reader_mode(ChapterKey {
            source,
            work_id,
            chapter_id: "_".into(),
        })
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let mode = match mode_int {
        Some(0) => json!("vertical"),
        Some(1) => json!("leftToRight"),
        Some(2) => json!("rightToLeft"),
        _ => Value::Null,
    };
    Ok(Json(json!({
        "mode": mode,
        "version": 1,
        "requestId": state.req_id(),
    })))
}

async fn put_reader_mode(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let mode_str = body["mode"].as_str().map(str::to_string);
    let mode_int = match mode_str.as_deref() {
        Some("vertical") => Some(0),
        Some("leftToRight") => Some(1),
        Some("rightToLeft") => Some(2),
        _ => None,
    };
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || {
        store.set_reader_mode(
            ChapterKey {
                source,
                work_id,
                chapter_id: "_".into(),
            },
            mode_int,
        )
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({
        "mode": mode_str,
        "version": 2,
        "requestId": state.req_id(),
    })))
}

fn channel_targets_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

fn read_all_saved_channels(park_root: &std::path::Path) -> Value {
    let path = park_root.join("channel_targets.json");
    std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

fn write_all_saved_channels(park_root: &std::path::Path, data: &Value) -> Result<(), ApiError> {
    let _ = std::fs::create_dir_all(park_root);
    let path = park_root.join("channel_targets.json");
    let tmp = park_root.join("channel_targets.json.tmp");
    let bytes = serde_json::to_vec_pretty(data).unwrap_or_else(|_| b"{}".to_vec());
    std::fs::write(&tmp, bytes)
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"))?;
    let _ = std::fs::rename(&tmp, &path)
        .or_else(|_| std::fs::copy(&tmp, &path).map(|_| ()));
    let _ = std::fs::remove_file(&tmp);
    Ok(())
}

fn extract_saved_entry(all: &Value, source: &str) -> (u64, Vec<Value>) {
    let entry = &all[source];
    let version = entry["version"].as_u64().unwrap_or(0);
    let items = entry["items"].as_array().cloned().unwrap_or_default();
    (version, items)
}

fn normalize_channel_target_sync(
    st: &AppState,
    source: &str,
    input: &str,
) -> Result<Value, ApiError> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    }
    let raw = match st.browse_value(source, BrowseMethod::SubscriptionResolve, json!([trimmed])) {
        Ok(v) => v,
        Err(err) if err.code == "UNSUPPORTED" => st.browse_value(
            source,
            BrowseMethod::SubscriptionNormalize,
            json!(["posts", trimmed]),
        )?,
        Err(err) => return Err(err),
    };
    let id = raw["id"]
        .as_str()
        .or_else(|| raw["target"].as_str())
        .or_else(|| raw.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_GATEWAY, "PARSE"))?
        .to_string();
    let label = raw["label"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&id)
        .to_string();
    let mut out = json!({
        "id": id,
        "label": label,
    });
    if let Some(kind) = raw["kind"].as_str().filter(|s| !s.is_empty()) {
        out["kind"] = json!(kind);
    }
    Ok(out)
}

fn present_post(st: &AppState, source: &str, mut post: Value) -> Value {
    let post_id = post["id"]
        .as_str()
        .map(str::to_string)
        .or_else(|| post["id"].as_i64().map(|n| n.to_string()))
        .or_else(|| post["workId"].as_str().map(str::to_string))
        .unwrap_or_default();
    post["id"] = json!(post_id);
    post["workId"] = json!(post_id);
    post["source"] = json!(source);
    if post.get("presentation").and_then(Value::as_str).is_none() {
        post["presentation"] = json!("post");
    }
    if post.get("date").is_none() || post["date"].is_null() {
        post["date"] = json!("");
    }
    if post.get("blocked").is_none() {
        post["blocked"] = json!(false);
    }
    post["textDownloadNodeId"] = json!(format!("album-text:{post_id}"));

    if let Some(media) = post.get_mut("media").and_then(Value::as_array_mut) {
        for (j, m) in media.iter_mut().enumerate() {
            let media_id = m["id"]
                .as_str()
                .map(str::to_string)
                .or_else(|| m["id"].as_i64().map(|n| n.to_string()))
                .unwrap_or_else(|| j.to_string());
            m["id"] = json!(media_id);
            m["downloadNodeId"] = json!(format!("album-media:{media_id}"));
            if m.get("type").and_then(Value::as_str).is_none() {
                m["type"] = json!("image");
            }
            if let Some(u) = m["url"].as_str().filter(|s| !s.is_empty()).map(str::to_string) {
                let mut hdrs: Option<HashMap<String, String>> = None;
                if m["type"].as_str() == Some("video") || m["type"].as_str() == Some("audio") {
                    let mut h = HashMap::new();
                    h.insert("x-hp-stream".into(), "1".into());
                    hdrs = Some(h);
                }
                m["mediaAuthorization"] = st.authorize_media(
                    source,
                    &format!("post:{source}:{post_id}:{media_id}"),
                    &u,
                    hdrs,
                );
            } else if let Some(res) = m.get("resource").filter(|v| v.is_object()).cloned() {
                m["mediaAuthorization"] = st.authorize_chunk_media(
                    source,
                    &format!("post:{source}:{post_id}:{media_id}"),
                    res,
                );
            }
            if let Some(p) = m["preview"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_string)
            {
                m["previewAuthorization"] = st.authorize_media(
                    source,
                    &format!("post-preview:{source}:{post_id}:{media_id}"),
                    &p,
                    None,
                );
            } else if let Some(pres) = m.get("previewResource").filter(|v| v.is_object()).cloned() {
                m["previewAuthorization"] = st.authorize_chunk_media(
                    source,
                    &format!("post-preview:{source}:{post_id}:{media_id}"),
                    pres,
                );
            }
        }
    }
    if !post_id.is_empty() {
        st.cache_post(source, &post_id, post.clone());
    }
    post
}

async fn get_album(
    State(state): State<Arc<AppState>>,
    Path(source): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let scope_val = if let Some(raw_scope) = q.get("scope").filter(|s| !s.trim().is_empty()) {
        serde_json::from_str::<Value>(raw_scope)
            .ok()
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({ "target": raw_scope }))
    } else if let Some(target) = q.get("target").filter(|s| !s.trim().is_empty()) {
        json!({ "target": target })
    } else if let Some(search) = q.get("search").filter(|s| !s.trim().is_empty()) {
        json!({ "search": search })
    } else if let Some(feed) = q.get("feed").filter(|s| !s.trim().is_empty()) {
        json!({ "feed": feed })
    } else {
        json!({})
    };
    let page = q
        .get("page")
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|&n| n >= 1)
        .unwrap_or(1);
    let cursor = q.get("cursor").filter(|s| !s.is_empty()).cloned();
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let mut opts = json!({ "page": page });
        if let Some(c) = cursor {
            opts["cursor"] = json!(c);
        }
        let raw = st.browse_value(
            &source,
            BrowseMethod::SubscriptionMedia,
            json!([scope_val, opts]),
        )?;
        let items: Vec<Value> = extract_items(&raw)
            .into_iter()
            .map(|mut post| {
                if post.get("downloadScope").is_none() || post["downloadScope"].is_null() {
                    post["downloadScope"] = scope_val.clone();
                }
                present_post(&st, &source, post)
            })
            .collect();
        let raw_cursor = raw
            .get("cursor")
            .or_else(|| raw.get("nextCursor"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let has_next = raw["hasNext"].as_bool().unwrap_or(raw_cursor.is_some());
        Ok(json!({
            "items": items,
            "hasNext": has_next,
            "cursor": raw_cursor,
            "page": { "limit": items.len().max(1), "nextCursor": raw_cursor },
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn channel_targets(
    State(state): State<Arc<AppState>>,
    Path(source): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let mut req_obj = json!({ "mode": "page" });
        if let Some(kind) = q.get("kind").filter(|s| !s.is_empty()) {
            req_obj["kind"] = json!(kind);
        }
        if let Some(query) = q.get("query") {
            req_obj["query"] = json!(query);
        }
        if let Some(cursor) = q.get("cursor").filter(|s| !s.is_empty()) {
            req_obj["cursor"] = json!(cursor);
        }
        let raw = st.browse_value(&source, BrowseMethod::SubscriptionTargets, json!([req_obj]))?;
        let items: Vec<Value> = extract_items(&raw)
            .into_iter()
            .filter_map(|v| {
                let id = v["id"].as_str()?.trim().to_string();
                if id.is_empty() {
                    return None;
                }
                let label = v["label"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&id)
                    .to_string();
                let kind = if v["kind"].as_str() == Some("community") {
                    "community"
                } else {
                    "creator"
                };
                Some(json!({ "id": id, "label": label, "kind": kind }))
            })
            .collect();
        let raw_cursor = raw
            .get("cursor")
            .or_else(|| raw.get("nextCursor"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let has_next = raw["hasNext"].as_bool().unwrap_or(false);
        let query_applied = raw["queryApplied"].as_bool().unwrap_or(false);
        Ok(json!({
            "items": items,
            "hasNext": has_next,
            "cursor": raw_cursor,
            "nextCursor": raw_cursor,
            "queryApplied": query_applied,
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn channel_normalize(
    State(state): State<Arc<AppState>>,
    Path(source): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let input = body["input"].as_str().unwrap_or("").to_string();
    let st = state.clone();
    let target = tokio::task::spawn_blocking(move || {
        normalize_channel_target_sync(&st, &source, &input)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let mut resp = json!({
        "id": target["id"],
        "label": target["label"],
        "target": target,
        "requestId": state.req_id(),
    });
    if let Some(kind) = target.get("kind") {
        resp["kind"] = kind.clone();
    }
    Ok(Json(resp))
}

async fn channel_posts(
    State(state): State<Arc<AppState>>,
    Path(source): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let target = q.get("target").cloned().unwrap_or_default();
    if target.trim().is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    }
    let page = q
        .get("page")
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|&n| n >= 1)
        .unwrap_or(1);
    let cursor = q.get("cursor").filter(|s| !s.is_empty()).cloned();
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let mut opts = json!({ "page": page });
        if let Some(c) = cursor {
            opts["cursor"] = json!(c);
        }
        let raw = st.browse_value(
            &source,
            BrowseMethod::SubscriptionPosts,
            json!([target, opts]),
        )?;
        let items: Vec<Value> = extract_items(&raw)
            .into_iter()
            .map(|mut post| {
                if post.get("downloadScope").is_none() || post["downloadScope"].is_null() {
                    post["downloadScope"] = json!({ "target": target });
                }
                present_post(&st, &source, post)
            })
            .collect();
        let raw_cursor = raw
            .get("cursor")
            .or_else(|| raw.get("nextCursor"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let has_next = raw["hasNext"].as_bool().unwrap_or(raw_cursor.is_some());
        Ok(json!({
            "items": items,
            "hasNext": has_next,
            "cursor": raw_cursor,
            "nextCursor": raw_cursor,
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn channel_saved(
    State(state): State<Arc<AppState>>,
    Path(source): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let _guard = channel_targets_lock().lock().unwrap_or_else(|e| e.into_inner());
        let all = read_all_saved_channels(&st.park_root);
        let (version, items) = extract_saved_entry(&all, &source);
        Ok(json!({
            "version": version,
            "items": items,
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn channel_save(
    State(state): State<Arc<AppState>>,
    Path(source): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let input = body["input"].as_str().unwrap_or("").to_string();
    let expected = body["version"].as_u64();
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let target = normalize_channel_target_sync(&st, &source, &input)?;
        let target_id = target["id"].as_str().unwrap_or_default().to_string();
        let _guard = channel_targets_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut all = read_all_saved_channels(&st.park_root);
        let (version, mut items) = extract_saved_entry(&all, &source);
        if let Some(exp) = expected {
            if exp != version {
                return Err(ApiError::new(StatusCode::CONFLICT, "CONFLICT"));
            }
        }
        items.retain(|row| row["id"].as_str() != Some(target_id.as_str()));
        if items.len() >= 1000 {
            return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED"));
        }
        items.push(target);
        let next_version = version + 1;
        all[&source] = json!({ "version": next_version, "items": items });
        write_all_saved_channels(&st.park_root, &all)?;
        Ok(json!({
            "version": next_version,
            "items": all[&source]["items"],
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn channel_remove(
    State(state): State<Arc<AppState>>,
    Path(source): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let id = body["id"].as_str().unwrap_or("").trim().to_string();
    if id.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    }
    let expected = body["version"].as_u64();
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let _guard = channel_targets_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut all = read_all_saved_channels(&st.park_root);
        let (version, mut items) = extract_saved_entry(&all, &source);
        if let Some(exp) = expected {
            if exp != version {
                return Err(ApiError::new(StatusCode::CONFLICT, "CONFLICT"));
            }
        }
        items.retain(|row| row["id"].as_str() != Some(id.as_str()));
        let next_version = version + 1;
        all[&source] = json!({ "version": next_version, "items": items });
        write_all_saved_channels(&st.park_root, &all)?;
        Ok(json!({
            "version": next_version,
            "items": all[&source]["items"],
            "requestId": st.req_id(),
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

fn is_partial_cached_post(cached: &Value) -> bool {
    if cached["partial"].as_bool() == Some(true) {
        return true;
    }
    cached["locked"].as_bool() != Some(true)
        && cached["media"].as_array().is_some_and(|arr| {
            !arr.is_empty() && arr.iter().all(|m| m["previewOnly"].as_bool() == Some(true))
        })
}

fn load_or_reload_post_sync(
    st: &AppState,
    source: &str,
    work_id: &str,
) -> Result<Value, ApiError> {
    let cached_fallback = st.get_cached_post(source, work_id);
    if let Some(ref cached) = cached_fallback {
        if !is_partial_cached_post(cached) {
            return Ok(cached.clone());
        }
    }
    let manifest = st.manifest_value(source)?;
    // 1. Direct single-post reload via plugin detail() (supported by X, Reddit, FANBOX, etc.)
    if manifest["capabilities"]["detail"] == true {
        match st.browse_value(source, BrowseMethod::Detail, json!([work_id])) {
            Ok(raw) => return Ok(raw),
            Err(err)
                if err.code == "LOGIN_REQUIRED"
                    || err.code == "VERIFICATION_REQUIRED"
                    || err.code == "BLOCKED"
                    || err.code == "FIREWALL_BLOCKED"
                    || err.code == "RATE_LIMITED" =>
            {
                return Err(err);
            }
            Err(_) => {}
        }
    }
    if let Some(cached) = cached_fallback {
        return Ok(cached);
    }
    // 2. Reload via subscription.posts using the subscription target recorded for this event or saved channels
    if manifest["capabilities"]["subscription"] == true {
        let mut candidate_targets: Vec<String> = Vec::new();
        if let Ok(Some(tgt)) = st
            .store
            .subscription_post_target(work_id.to_string(), source.to_string())
        {
            if !tgt.trim().is_empty() {
                candidate_targets.push(tgt);
            }
        }
        if candidate_targets.is_empty() {
            if let Ok(targets_str) = st.store.subscription_targets() {
                if let Ok(rows) = serde_json::from_str::<Vec<Value>>(&targets_str) {
                    for row in rows {
                        if row["source"].as_str() == Some(source)
                            && row["dimension"].as_str() == Some("posts")
                        {
                            if let Some(t) = row["target"].as_str().filter(|s| !s.is_empty()) {
                                if !candidate_targets.iter().any(|x| x == t) {
                                    candidate_targets.push(t.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
        for tgt in candidate_targets.into_iter().take(5) {
            let mut cursor: Option<String> = None;
            for page in 1..=3 {
                let mut opts = json!({ "page": page });
                if let Some(ref c) = cursor {
                    opts["cursor"] = json!(c);
                }
                let Ok(raw) = st.browse_value(
                    source,
                    BrowseMethod::SubscriptionPosts,
                    json!([tgt, opts]),
                ) else {
                    break;
                };
                for mut item in extract_items(&raw) {
                    let id_match = item["id"]
                        .as_str()
                        .map(|s| s == work_id)
                        .or_else(|| item["id"].as_i64().map(|n| n.to_string() == work_id))
                        .unwrap_or(false);
                    if id_match {
                        if item.get("downloadScope").is_none() || item["downloadScope"].is_null() {
                            item["downloadScope"] = json!({ "target": tgt });
                        }
                        return Ok(item);
                    }
                }
                if raw["hasNext"].as_bool() != Some(true) {
                    break;
                }
                let next = raw
                    .get("cursor")
                    .or_else(|| raw.get("nextCursor"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                if next.is_none() || next == cursor {
                    break;
                }
                cursor = next;
            }
        }
    }
    Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))
}

async fn get_post(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let raw = load_or_reload_post_sync(&st, &source, &work_id)?;
        let mut refreshed = present_post(&st, &source, raw);
        refreshed["requestId"] = json!(st.req_id());
        Ok(refreshed)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn get_post_media(
    State(state): State<Arc<AppState>>,
    Path((source, work_id, media_id)): Path<(String, String, String)>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let raw = load_or_reload_post_sync(&st, &source, &work_id)?;
        let refreshed = present_post(&st, &source, raw);
        let mut item = refreshed["media"]
            .as_array()
            .and_then(|arr| arr.iter().find(|m| m["id"].as_str() == Some(media_id.as_str())))
            .cloned()
            .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
        item["source"] = json!(source);
        item["workId"] = json!(work_id);
        item["mediaId"] = json!(media_id);
        item["requestId"] = json!(st.req_id());
        Ok(item)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

pub fn extract_items(raw: &Value) -> Vec<Value> {
    if let Some(arr) = raw.as_array() {
        return arr.clone();
    }
    for key in [
        "items",
        "targets",
        "works",
        "list",
        "results",
        "posts",
        "chapters",
        "thumbnails",
        "images",
        "data",
    ] {
        if let Some(arr) = raw.get(key).and_then(Value::as_array) {
            return arr.clone();
        }
    }
    Vec::new()
}

pub fn has_next_page(raw: &Value) -> bool {
    raw["hasNext"].as_bool().unwrap_or(false)
        || raw["hasMore"].as_bool().unwrap_or(false)
        || raw["nextCursor"].as_str().is_some_and(|s| !s.is_empty())
        || raw["nextPage"].as_i64().is_some()
}

pub fn compute_next_cursor(raw: &Value, current: Option<&str>, has_items: bool) -> Option<String> {
    let cur_page = current
        .and_then(|c| {
            if let Some(rest) = c.strip_prefix("hpcur:") {
                rest.split_once(':').and_then(|(p, _)| p.parse::<i64>().ok())
            } else {
                c.parse::<i64>().ok()
            }
        })
        .or_else(|| raw["page"].as_i64())
        .unwrap_or(1);

    if let Some(tok) = raw["cursor"]
        .as_str()
        .or_else(|| raw["nextCursor"].as_str())
        .filter(|s| !s.is_empty())
    {
        if raw["hasNext"].as_bool().unwrap_or(true) {
            return Some(format!("hpcur:{}:{}", cur_page + 1, tok));
        }
    }
    if let Some(np) = raw["nextPage"].as_i64() {
        return Some(np.to_string());
    }
    if raw["hasNext"].as_bool().unwrap_or(false) || raw["hasMore"].as_bool().unwrap_or(false) {
        if has_items {
            return Some((cur_page + 1).to_string());
        }
    }
    None
}
