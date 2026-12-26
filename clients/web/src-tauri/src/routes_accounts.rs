use crate::state::{now_ms, random_hex, ApiError, AppState, LoginWindowSession, SyncedWebviewCookie};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{delete, get, post},
    Json, Router,
};
use park_ffi::{RecoveryBrowser, Request};

pub(crate) struct NoopRecoveryBrowser;
impl RecoveryBrowser for NoopRecoveryBrowser {
    fn set_cookie(&self, _source: String, _url: String, _header: String) -> bool {
        true
    }
    fn flush(&self) -> bool {
        true
    }
}

fn collect_manifest_permissions(manifest: &Value) -> std::collections::BTreeSet<String> {
    let mut out = std::collections::BTreeSet::new();
    if let Some(domains) = manifest["domains"].as_array() {
        for d in domains.iter().filter_map(Value::as_str) {
            out.insert(format!("domain:{d}"));
        }
    }
    if let Some(mode) = manifest["network"]["mode"].as_str() {
        out.insert(format!("network:{mode}"));
    }
    if let Some(domains) = manifest["media"]["domains"].as_array() {
        for d in domains.iter().filter_map(Value::as_str) {
            out.insert(format!("media:{d}"));
        }
    }
    if let Some(domains) = manifest["imageNetwork"]["domains"].as_array() {
        for d in domains.iter().filter_map(Value::as_str) {
            out.insert(format!("image:{d}"));
        }
    }
    if let Some(acc) = manifest["account"]["type"].as_str() {
        out.insert(format!("account:{acc}"));
    }
    out
}

pub(crate) fn manifest_permissions_diff(old_manifest: Option<&Value>, new_manifest: &Value) -> Value {
    let before = old_manifest
        .map(collect_manifest_permissions)
        .unwrap_or_default();
    let after = collect_manifest_permissions(new_manifest);
    let added: Vec<String> = after.difference(&before).cloned().collect();
    let removed: Vec<String> = before.difference(&after).cloned().collect();
    json!({ "added": added, "removed": removed })
}

pub(crate) fn build_preview_payload(
    st: &AppState,
    offer: Arc<park_ffi::PluginOffer>,
    fallback_url: &str,
    cache_key: Option<String>,
) -> Result<Value, ApiError> {
    let desc: Value =
        serde_json::from_str(&offer.description()).unwrap_or_else(|_| json!({}));
    let manifest = desc["manifest"].clone();
    let source = manifest["key"]
        .as_str()
        .or_else(|| desc["existing"]["key"].as_str())
        .unwrap_or("")
        .to_string();
    let version = manifest["version"].as_str().unwrap_or("").to_string();
    let sha256 = desc["sha256"].as_str().unwrap_or("").to_string();
    let url = desc["url"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_url)
        .to_string();
    let current_version = desc["existing"]["version"].as_str().map(str::to_string);
    let current_sha256 = desc["existing"]["sha256"].as_str().map(str::to_string);
    let official = desc["origin"].as_str() == Some("official");
    let old_manifest = (!source.is_empty())
        .then(|| st.manifest_value(&source).ok())
        .flatten();
    let permissions = manifest_permissions_diff(old_manifest.as_ref(), &manifest);
    let meta = json!({
        "source": source,
        "manifest": manifest,
        "version": version,
        "sha256": sha256,
        "url": url,
        "currentVersion": current_version,
        "currentSha256": current_sha256,
        "permissions": permissions,
        "official": official,
    });
    let (candidate_id, expires_at) = st.store_plugin_offer(cache_key, offer, meta.clone());
    Ok(json!({
        "candidateId": candidate_id,
        "source": meta["source"],
        "manifest": meta["manifest"],
        "version": meta["version"],
        "sha256": meta["sha256"],
        "url": meta["url"],
        "expiresAt": expires_at,
        "currentVersion": meta["currentVersion"],
        "currentSha256": meta["currentSha256"],
        "permissions": meta["permissions"],
        "official": meta["official"],
        "preview": desc,
        "requestId": st.req_id(),
    }))
}
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Arc};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use url::Url;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/api/v1/sources/{key}/settings",
            get(get_source_settings).patch(patch_source_settings),
        )
        .route("/api/v1/sources/{key}/account", get(get_source_account))
        .route("/api/v1/sources/{key}/login", post(post_source_login))
        .route("/api/v1/sources/{key}/logout", post(post_source_logout))
        .route("/api/v1/sources/{key}/managed", post(post_source_managed))
        .route("/api/v1/sources/{key}/cookies", delete(delete_source_cookies))
        .route(
            "/api/v1/sources/{key}/login-browser",
            post(start_login_browser),
        )
        .route(
            "/api/v1/sources/{key}/verify-browser",
            post(start_verify_browser),
        )
        .route(
            "/api/v1/source-logins/{id}",
            delete(cancel_login_browser),
        )
        .route(
            "/api/v1/source-logins/{id}/status",
            get(login_browser_status),
        )
        .route(
            "/api/v1/source-logins/{id}/control",
            post(login_browser_control),
        )
        .route(
            "/api/v1/source-logins/{id}/complete",
            post(complete_login_browser),
        )
        .route(
            "/api/v1/source-logins/{id}/android-sync",
            post(android_sync_login_browser),
        )
        .route(
            "/api/v1/source-logins/{id}/android-seed",
            get(android_seed_login_browser),
        )
        .route(
            "/api/v1/source-packages/repository",
            post(pkg_repository),
        )
        .route(
            "/api/v1/source-packages/repository-preview",
            post(pkg_repository_preview),
        )
        .route("/api/v1/source-packages/check", post(pkg_check))
        .route("/api/v1/source-packages/updates", post(pkg_updates))
        .route("/api/v1/source-packages/preview", post(pkg_preview))
        .route("/api/v1/source-packages/install", post(pkg_install))
}

async fn get_source_settings(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let svc = state.service.clone();
    let raw = tokio::task::spawn_blocking(move || svc.source_options(key, Request::new()))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let parsed: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!({}));
    let settings = parsed
        .get("values")
        .or_else(|| parsed.get("settings"))
        .cloned()
        .unwrap_or_else(|| {
            if parsed.is_object() {
                parsed.clone()
            } else {
                json!({})
            }
        });
    let has_headers = settings
        .get("siteRequestHeaders")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty());
    Ok(Json(json!({
        "settings": settings,
        "version": 1,
        "hasRequestHeaders": has_headers,
        "requestId": state.req_id(),
    })))
}

async fn patch_source_settings(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let incoming = body.get("settings").unwrap_or(&body);
    let Some(map) = incoming.as_object() else {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    };
    let entries: Vec<(String, Value)> = map
        .iter()
        .filter(|(k, _)| k.as_str() != "requestKey" && k.as_str() != "version")
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let svc = state.service.clone();
    let key_c = key.clone();
    let final_raw = tokio::task::spawn_blocking(move || -> Result<String, ApiError> {
        let mut last = String::new();
        for (k, v) in entries {
            last = svc
                .set_source_option(key_c.clone(), k, v.to_string(), Request::new())
                .map_err(ApiError::from)?;
        }
        if last.is_empty() {
            last = svc
                .source_options(key_c, Request::new())
                .map_err(ApiError::from)?;
        }
        Ok(last)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let parsed: Value = serde_json::from_str(&final_raw).unwrap_or_else(|_| json!({}));
    let settings = parsed
        .get("values")
        .or_else(|| parsed.get("settings"))
        .cloned()
        .unwrap_or(parsed);
    let has_headers = settings
        .get("siteRequestHeaders")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty());
    Ok(Json(json!({
        "settings": settings,
        "version": body["version"].as_u64().unwrap_or(1) + 1,
        "hasRequestHeaders": has_headers,
        "requestId": state.req_id(),
    })))
}

async fn get_source_account(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let svc = state.service.clone();
    let key_c = key.clone();
    let acc = tokio::task::spawn_blocking(move || svc.site_account(key_c, Request::new()))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
    match acc {
        Ok(a) => {
            state.record_account_snapshot(&key, a.logged_in, Some(&a.name), a.configured);
            Ok(Json(json!({
                "loggedIn": a.logged_in,
                "name": if a.name.is_empty() { Value::Null } else { json!(a.name) },
                "configured": a.configured,
                "verified": true,
                "account": {
                    "loggedIn": a.logged_in,
                    "name": if a.name.is_empty() { Value::Null } else { json!(a.name) },
                    "configured": a.configured,
                    "verified": true,
                },
                "requestId": state.req_id(),
            })))
        }
        Err(park_ffi::SourceFailure::Unsupported) => Ok(Json(json!({
            "loggedIn": false,
            "configured": false,
            "verified": false,
            "account": {
                "loggedIn": false,
                "configured": false,
                "verified": false,
            },
            "requestId": state.req_id(),
        }))),
        Err(e) => Err(ApiError::from(e)),
    }
}

async fn post_source_login(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let fields_src = body
        .get("values")
        .or_else(|| body.get("credentials"))
        .or_else(|| body.get("cookies"))
        .unwrap_or(&body);
    let mut raw_values = HashMap::new();
    if let Some(obj) = fields_src.as_object() {
        for (k, v) in obj {
            if k == "requestKey" {
                continue;
            }
            if let Some(s) = v.as_str() {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    raw_values.insert(k.clone(), trimmed.to_string());
                }
            }
        }
    }
    let st = state.clone();
    let key_c = key.clone();
    let acc = tokio::task::spawn_blocking(move || -> Result<park_ffi::SiteAccount, ApiError> {
        let manifest = st.manifest_value(&key_c)?;
        let declared_keys: Vec<String> = manifest["account"]["fields"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|f| f["key"].as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();

        // Filter pasted browser cookies/credentials down to declared account.fields so
        // extra cookies (e.g. E-Hentai's sk/nw/sl) do not cause park_ffi::sign_in to return Unsupported.
        let values: HashMap<String, String> = if !declared_keys.is_empty() {
            raw_values
                .iter()
                .filter(|(k, _)| declared_keys.iter().any(|dk| dk == *k))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect()
        } else {
            raw_values.clone()
        };

        if values.is_empty() {
            return Err(ApiError::source_error(
                StatusCode::UNAUTHORIZED,
                "LOGIN_REQUIRED",
            ));
        }

        // Check required fields before calling sign_in so missing cookies produce LOGIN_REQUIRED instead of UNSUPPORTED.
        if let Some(fields) = manifest["account"]["fields"].as_array() {
            for field in fields {
                if field["optional"].as_bool() != Some(true) {
                    if let Some(fk) = field["key"].as_str() {
                        if values.get(fk).is_none_or(|v| v.trim().is_empty()) {
                            return Err(ApiError::source_error(
                                StatusCode::UNAUTHORIZED,
                                "LOGIN_REQUIRED",
                            ));
                        }
                    }
                }
            }
        }

        st.service
            .sign_in(key_c, values, Request::new())
            .map_err(ApiError::from)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.log_detail(
        if acc.logged_in { "info" } else { "warn" },
        "auth.login",
        Some(&key),
        Some(if acc.logged_in { "OK" } else { "NOT_LOGGED_IN" }),
        None,
        None,
        None,
        None,
    );
    state.record_account_snapshot(&key, acc.logged_in, Some(&acc.name), acc.configured);
    Ok(Json(json!({
        "status": "completed",
        "account": {
            "loggedIn": acc.logged_in,
            "name": acc.name,
            "configured": acc.configured,
            "verified": true,
        },
        "requestId": state.req_id(),
    })))
}

async fn post_source_logout(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let svc = state.service.clone();
    let k = key.clone();
    tokio::task::spawn_blocking(move || {
        let _ = svc.sign_out(k.clone(), Request::new());
        let _ = svc.clear_site_cookies(k, Box::new(NoopRecoveryBrowser), Request::new());
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
    let _ = state
        .sessions
        .partition(&key, park_net::Purpose::Source)
        .and_then(|s| s.invalidate());
    if let Some(bridge) = state.android_browser.as_ref() {
        bridge.clear_source_async(&key);
    }
    state.record_account_snapshot(&key, false, None, false);
    state.log("info", "auth.logout", Some(&key), Some("OK"), None);
    Ok(Json(json!({
        "loggedIn": false,
        "requestId": state.req_id(),
    })))
}

async fn post_source_managed(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let enabled = body["enabled"].as_bool().unwrap_or(true);
    let svc = state.service.clone();
    tokio::task::spawn_blocking(move || svc.set_managed_account(key, enabled, Request::new()))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({
        "managed": enabled,
        "requestId": state.req_id(),
    })))
}

async fn delete_source_cookies(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let svc = state.service.clone();
    let k = key.clone();
    tokio::task::spawn_blocking(move || {
        svc.clear_site_cookies(k, Box::new(NoopRecoveryBrowser), Request::new())
    })
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let _ = state
        .sessions
        .partition(&key, park_net::Purpose::Source)
        .and_then(|s| s.invalidate());
    if let Some(bridge) = state.android_browser.as_ref() {
        bridge.clear_source_async(&key);
    }
    state.record_account_snapshot(&key, false, None, false);
    Ok(Json(json!({
        "source": key,
        "status": "cleared",
        "requestId": state.req_id(),
    })))
}

async fn start_login_browser(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    open_native_webview_session(state, key, true, body).await
}

async fn start_verify_browser(
    State(state): State<Arc<AppState>>,
    Path(key): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    open_native_webview_session(state, key, false, body).await
}

async fn open_native_webview_session(
    state: Arc<AppState>,
    source: String,
    is_login: bool,
    body: Value,
) -> Result<Json<Value>, ApiError> {
    let verification_id = body["verificationId"].as_str().map(str::to_string);
    let st = state.clone();
    let src_c = source.clone();

    let (target_url, doc_session) = tokio::task::spawn_blocking(
        move || -> Result<(String, Option<Arc<park_ffi::SiteDocumentSession>>), ApiError> {
            // Check if a stored ManualRead exists for this verificationId
            if let Some(ref vid) = verification_id {
                if let Some(manual) = st
                    .verifications
                    .lock()
                    .ok()
                    .and_then(|mut m| m.remove(vid))
                {
                    let url = manual.url();
                    let sess = manual
                        .session(Request::new())
                        .or_else(|_| {
                            st.service.site_verification_document(
                                src_c.clone(),
                                url.clone(),
                                Request::new(),
                            )
                        })
                        .ok();
                    return Ok((url, sess));
                }
                // Check playback confirmation session
                if let Some(existing) = st
                    .login_sessions
                    .lock()
                    .ok()
                    .and_then(|mut m| m.remove(vid))
                {
                    return Ok((existing.url, existing.document));
                }
            }

            let manifest = st.manifest_value(&src_c)?;
            let url = resolve_auth_browser_url(&manifest, is_login)
                .ok_or_else(|| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "UNSUPPORTED"))?;

            let doc = if is_login {
                st.service
                    .site_document(src_c, url.clone(), true, Request::new())
                    .ok()
            } else {
                st.service
                    .site_verification_document(src_c, url.clone(), Request::new())
                    .ok()
            };
            Ok((url, doc))
        },
    )
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    let parsed_url = Url::parse(&target_url)
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    let login_id = random_hex(16); // exactly 32 hex chars
    let window_label = format!("site-auth-{}", &login_id[..12]);

    let title = if is_login {
        format!("PulpPark 登录 · {}", source)
    } else {
        format!("PulpPark 站点验证 · {}", source)
    };

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let app = state
            .tauri_handle
            .read()
            .ok()
            .and_then(|g| g.clone())
            .ok_or_else(|| ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "BROWSER_UNAVAILABLE"))?;

        let auth_profile_dir = state
            .cache_dir
            .join("site-auth-profiles")
            .join(crate::routes_webview_windows::sanitize_profile_segment(&source));
        let _ = std::fs::create_dir_all(&auth_profile_dir);

        let mut builder = WebviewWindowBuilder::new(
            &app,
            &window_label,
            WebviewUrl::External(parsed_url),
        )
        .title(title)
        .inner_size(1080.0, 760.0)
        .center()
        .resizable(true)
        .focused(true)
        .data_directory(auth_profile_dir);

        if let Some(ref doc) = doc_session {
            if !is_login {
                if let Some(ua) = doc.user_agent() {
                    builder = builder.user_agent(&ua);
                }
                let doc_nav = doc.clone();
                builder = builder.on_navigation(move |nav_url| doc_nav.allows(nav_url.to_string()));
            }
        }

        if is_login {
            // Allow OAuth popups (Google / Apple / X / about:blank redirect chains) to open
            // natively in WebView2 sharing the same isolated profile and window.opener channel.
            // Without on_new_window, wry defaults to SetHandled(true) which silently drops window.open().
            builder = builder.on_new_window(|url, _features| {
                let scheme = url.scheme();
                if matches!(scheme, "https" | "http" | "about") || url.as_str().is_empty() {
                    tauri::webview::NewWindowResponse::Allow
                } else {
                    tauri::webview::NewWindowResponse::Deny
                }
            });
        }

        builder.build().map_err(|e| {
            ApiError::with_message(
                StatusCode::INTERNAL_SERVER_ERROR,
                "BROWSER_UNAVAILABLE",
                format!("无法打开原生 WebView2 登录窗口: {e}"),
            )
        })?;

        if let Ok(mut map) = state.login_sessions.lock() {
            map.insert(
                login_id.clone(),
                LoginWindowSession {
                    id: login_id.clone(),
                    source,
                    url: target_url,
                    mode: if is_login {
                        "login".into()
                    } else {
                        "verification".into()
                    },
                    status: "open".into(),
                    window_label,
                    document: doc_session,
                    android_cookies: Vec::new(),
                    android_storage: HashMap::new(),
                    android_url: None,
                    android_ua: None,
                    android_ready: false,
                    android_seed_consumed: false,
                },
            );
        }

        Ok(Json(json!({
            "loginId": login_id,
            "frameUrl": format!("/api/v1/source-logins/{}/frame", login_id),
            "expiresAt": now_ms() + 10 * 60_000,
            "windowMode": "native",
            "requestId": state.req_id(),
        })))
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = parsed_url;
        let st_m = state.clone();
        let src_m = source.clone();
        let manifest_opt = tokio::task::spawn_blocking(move || st_m.manifest_value(&src_m).ok())
            .await
            .ok()
            .flatten();
        let domains: Vec<String> = manifest_opt
            .as_ref()
            .and_then(|m| m["domains"].as_array())
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        let ls_keys: Vec<String> = manifest_opt
            .as_ref()
            .and_then(|m| m["account"]["localStorageKeys"].as_array())
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        let cookie_url = manifest_opt
            .as_ref()
            .and_then(|m| m["account"]["cookieUrl"].as_str())
            .unwrap_or(&target_url)
            .to_string();
        let ua_opt = if is_login {
            None
        } else {
            doc_session.as_ref().and_then(|d| d.user_agent())
        };
        let port = state.loopback_port.load(std::sync::atomic::Ordering::Relaxed);
        let sync_url = format!("http://127.0.0.1:{port}/api/v1/source-logins/{login_id}/android-sync");
        let seed_url = if is_login {
            None
        } else {
            Some(format!(
                "http://127.0.0.1:{port}/api/v1/source-logins/{login_id}/android-seed"
            ))
        };

        if let Ok(mut map) = state.login_sessions.lock() {
            map.insert(
                login_id.clone(),
                LoginWindowSession {
                    id: login_id.clone(),
                    source: source.clone(),
                    url: target_url.clone(),
                    mode: if is_login {
                        "login".into()
                    } else {
                        "verification".into()
                    },
                    status: "open".into(),
                    window_label,
                    document: doc_session,
                    android_cookies: Vec::new(),
                    android_storage: HashMap::new(),
                    android_url: None,
                    android_ua: ua_opt.clone(),
                    android_ready: false,
                    android_seed_consumed: false,
                },
            );
        }

        Ok(Json(json!({
            "loginId": login_id,
            "frameUrl": format!("/api/v1/source-logins/{}/frame", login_id),
            "expiresAt": now_ms() + 10 * 60_000,
            "windowMode": "native",
            "androidAuth": {
                "loginId": login_id,
                "source": source,
                "url": target_url,
                "cookieUrl": cookie_url,
                "title": title,
                "domains": domains,
                "localStorageKeys": ls_keys,
                "userAgent": ua_opt,
                "syncUrl": sync_url,
                "seedUrl": seed_url,
                "isLogin": is_login,
            },
            "requestId": state.req_id(),
        })))
    }
}

fn resolve_auth_browser_url(manifest: &Value, is_login: bool) -> Option<String> {
    fn pick(v: &Value) -> Option<&str> {
        v.as_str().map(str::trim).filter(|s| !s.is_empty())
    }
    if is_login {
        pick(&manifest["account"]["loginUrl"])
            .or_else(|| pick(&manifest["baseUrl"]))
            .or_else(|| pick(&manifest["homepage"]))
            .map(str::to_string)
    } else {
        pick(&manifest["baseUrl"])
            .or_else(|| pick(&manifest["homepage"]))
            .or_else(|| pick(&manifest["account"]["loginUrl"]))
            .map(str::to_string)
    }
    .or_else(|| {
        manifest["domains"]
            .as_array()
            .and_then(|a| a.first())
            .and_then(Value::as_str)
            .map(|d| format!("https://{}", d.trim_start_matches("*.")))
    })
}

fn should_drop_downgraded_verify_cookie(
    name: &str,
    incoming_val: &str,
    required_cookies: &[String],
    existing_auth: &HashMap<String, String>,
) -> bool {
    if !required_cookies.iter().any(|req| req == name) {
        return false;
    }
    let Some(prev) = existing_auth.get(name) else {
        return false;
    };
    if prev.is_empty() {
        return false;
    }
    if incoming_val.trim().is_empty() {
        return true;
    }
    // 防止站点人工验证窗口未带入原登录态时，站点下发的匿名会话 Cookie（如 FANBOX 无 `_` 的游客 FANBOXSESSID）
    // 覆盖并销毁原有已登录凭据（如 `<uid>_<token>`）。
    prev.contains('_') && !incoming_val.contains('_')
}

fn is_ephemeral_cf_bot_cookie(name: &str) -> bool {
    let trimmed = name.trim();
    trimmed.eq_ignore_ascii_case("__cf_bm") || trimmed.eq_ignore_ascii_case("_cfuvid")
}

fn seed_cookie_name(header: &str) -> &str {
    let pair = header.split(';').next().unwrap_or("").trim();
    pair.split('=').next().unwrap_or("").trim()
}

fn filter_verification_seed_cookies(seeds: Vec<(String, String)>) -> Vec<(String, String)> {
    seeds
        .into_iter()
        .filter(|(_, header)| !is_ephemeral_cf_bot_cookie(seed_cookie_name(header)))
        .collect()
}

fn parse_seed_cookie_entries(
    seeds: &[(String, String)],
) -> HashMap<String, (Option<String>, String, String)> {
    let mut map: HashMap<String, (Option<String>, String, String)> = HashMap::new();
    for (url, header) in seeds {
        let mut parts = header.split(';');
        let pair = parts.next().unwrap_or("").trim();
        let Some((name, val)) = pair.split_once('=') else {
            continue;
        };
        let name = name.trim();
        let val = val.trim();
        if name.is_empty() || val.is_empty() {
            continue;
        }
        let mut domain = None;
        for attr in parts {
            let trimmed = attr.trim();
            if let Some((k, v)) = trimmed.split_once('=') {
                if k.trim().eq_ignore_ascii_case("domain") {
                    let d = v.trim();
                    if !d.is_empty() {
                        domain = Some(if d.starts_with('.') {
                            d.to_string()
                        } else {
                            format!(".{d}")
                        });
                    }
                }
            }
        }
        if domain.is_none() {
            domain = Url::parse(url)
                .ok()
                .and_then(|u| u.host_str().map(str::to_string));
        }
        let replace = match map.get(name) {
            None => true,
            Some((_, prev, _)) => {
                (val.contains('_') && !prev.contains('_'))
                    || (val.contains('_') == prev.contains('_') && val.len() >= prev.len())
            }
        };
        if replace {
            map.insert(name.to_string(), (domain, val.to_string(), header.clone()));
        }
    }
    map
}

fn parse_seed_cookie_values(seeds: &[(String, String)]) -> HashMap<String, String> {
    parse_seed_cookie_entries(seeds)
        .into_iter()
        .map(|(k, (_dom, val, _raw))| (k, val))
        .collect()
}

fn preserve_verify_required_cookies(
    cookie_headers: &mut Vec<String>,
    seen_headers: &mut std::collections::HashSet<String>,
    required_cookies: &[String],
    existing_seeds: &[(String, String)],
    cur_host: &str,
    allowed_domains: &[String],
    is_https: bool,
) {
    if required_cookies.is_empty() || existing_seeds.is_empty() {
        return;
    }
    let present_names: std::collections::HashSet<String> = cookie_headers
        .iter()
        .filter_map(|line| {
            let pair = line.split(';').next()?.trim();
            let (name, val) = pair.split_once('=')?;
            (!val.trim().is_empty()).then(|| name.trim().to_string())
        })
        .collect();
    let entries = parse_seed_cookie_entries(existing_seeds);
    for req_name in required_cookies {
        if present_names.contains(req_name) {
            continue;
        }
        if let Some((dom, val, raw_header)) = entries.get(req_name) {
            let restored = normalize_raw_webview_cookie_header(
                raw_header,
                cur_host,
                allowed_domains,
                is_https,
            )
            .or_else(|| {
                build_webview_cookie_header(dom.as_deref(), req_name, val, cur_host, is_https)
            });
            if let Some(header) = restored {
                if seen_headers.insert(header.clone()) {
                    cookie_headers.push(header);
                }
            }
        }
    }
}

fn read_service_seed_cookies(
    st: &AppState,
    source: &str,
    doc_opt: Option<&Arc<park_ffi::SiteDocumentSession>>,
    fallback_url: &str,
) -> Vec<(String, String)> {
    let from_doc = |doc: &park_ffi::SiteDocumentSession| -> Vec<(String, String)> {
        doc.for_webview()
            .unwrap_or_default()
            .into_iter()
            .map(|c| (c.address, c.header))
            .collect()
    };
    if let Some(doc) = doc_opt {
        let seeds = from_doc(doc);
        if !seeds.is_empty() {
            return seeds;
        }
    }
    if let Ok(fresh) = st.service.site_verification_document(
        source.to_string(),
        fallback_url.to_string(),
        park_ffi::Request::new(),
    ) {
        return from_doc(&fresh);
    }
    Vec::new()
}

async fn android_seed_login_browser(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (source, url, doc_opt) = {
        let mut guard = state
            .login_sessions
            .lock()
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
        let sess = guard
            .get_mut(&id)
            .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
        if sess.mode != "verification" || sess.android_seed_consumed {
            return Ok(Json(json!({ "cookies": [], "requestId": state.req_id() })));
        }
        sess.android_seed_consumed = true;
        (sess.source.clone(), sess.url.clone(), sess.document.clone())
    };

    let st = state.clone();
    let cookies: Vec<Value> = tokio::task::spawn_blocking(move || {
        // 站点人工验证预置登录态时跳过短期 Cloudflare Bot Management Cookie（__cf_bm / _cfuvid），
        // 防止把旧的/被风控标记的 __cf_bm 带进验证窗口导致 Cloudflare 复用旧票据而不签发新票据。
        filter_verification_seed_cookies(read_service_seed_cookies(
            &st,
            &source,
            doc_opt.as_ref(),
            &url,
        ))
        .into_iter()
        .map(|(url, header)| json!({ "url": url, "header": header }))
        .collect()
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;

    Ok(Json(json!({
        "cookies": cookies,
        "requestId": state.req_id(),
    })))
}

async fn android_sync_login_browser(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let mut cookies_out: Vec<SyncedWebviewCookie> = Vec::new();
    if let Some(arr) = body["cookies"].as_array() {
        for item in arr {
            let name = item["name"].as_str().unwrap_or("").trim().to_string();
            let value = item["value"].as_str().unwrap_or("").to_string();
            if name.is_empty() {
                continue;
            }
            let domain = item["domain"]
                .as_str()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let raw_header = item["header"]
                .as_str()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty() && s.len() <= 16_000);
            cookies_out.push(SyncedWebviewCookie {
                domain,
                name,
                value,
                raw_header,
            });
        }
    }
    let mut storage_out: HashMap<String, String> = HashMap::new();
    if let Some(obj) = body["storage"].as_object() {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                storage_out.insert(k.clone(), s.to_string());
            }
        }
    }
    let cur_url = body["url"].as_str().map(str::to_string).filter(|s| !s.is_empty());
    let ua = body["userAgent"].as_str().map(str::to_string).filter(|s| !s.is_empty());

    let mut guard = state
        .login_sessions
        .lock()
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
    let sess = guard
        .get_mut(&id)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
    let synced_source = sess.source.clone();
    let synced_count = cookies_out.len() as u64;
    sess.android_cookies = cookies_out;
    sess.android_storage = storage_out;
    if cur_url.is_some() {
        sess.android_url = cur_url;
    }
    if ua.is_some() {
        sess.android_ua = ua;
    }
    sess.android_ready = true;
    drop(guard);
    state.log_detail(
        "info",
        "auth.sync",
        Some(&synced_source),
        Some("OK"),
        None,
        None,
        Some(synced_count),
        None,
    );
    Ok(Json(json!({ "ok": true, "requestId": state.req_id() })))
}

fn cookie_matches_domains(cookie_domain: Option<&str>, allowed_domains: &[String]) -> bool {
    let Some(raw) = cookie_domain else {
        return true;
    };
    let host = raw.trim().trim_start_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return true;
    }
    if allowed_domains.is_empty() {
        return true;
    }
    allowed_domains.iter().any(|d| {
        let base = d.trim().trim_start_matches("*.").trim_start_matches('.').to_ascii_lowercase();
        !base.is_empty() && (host == base || host.ends_with(&format!(".{base}")))
    })
}

fn is_valid_cookie_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 256
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
}

fn is_valid_cookie_value(val: &str) -> bool {
    val.len() <= 16_000
        && val
            .bytes()
            .all(|b| (0x20..=0x7e).contains(&b) && b != b';')
}

/// 构造满足 RFC 6265 与 `park_net::parse_webview_cookie` 校验的 Set-Cookie 头：
/// - HTTPS 目标统一附加 `; Secure`，避免 `__Secure-*` / `__Host-*` 触发整批拒绝；
/// - `__Host-*` 严格保持 host-only 且不附加 `Domain=`；
/// - 过滤包含控制字符或分号的异常条目，避免单条脏 Cookie 拖垮整批会话同步。
fn build_webview_cookie_header(
    dom: Option<&str>,
    name: &str,
    val: &str,
    cur_host: &str,
    is_https: bool,
) -> Option<String> {
    if !is_valid_cookie_name(name) || !is_valid_cookie_value(val) {
        return None;
    }
    let dom_clean = dom
        .map(|d| d.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|d| !d.is_empty());
    let secure_attr = if is_https { "; Secure" } else { "" };

    if name.starts_with("__Secure-") && !is_https {
        return None;
    }
    if name.starts_with("__Host-") {
        if !is_https || cur_host.is_empty() {
            return None;
        }
        if dom_clean.as_deref().is_some_and(|d| d != cur_host) {
            return None;
        }
        return Some(format!("{name}={val}; Path=/; Secure"));
    }

    if let Some(d) = dom_clean.as_deref() {
        if cur_host.is_empty() || (cur_host != d && !cur_host.ends_with(&format!(".{d}"))) {
            return None;
        }
        if dom.is_some_and(|raw| raw.trim().starts_with('.')) || cur_host != d {
            Some(format!("{name}={val}; Domain={d}; Path=/{secure_attr}"))
        } else {
            Some(format!("{name}={val}; Path=/{secure_attr}"))
        }
    } else {
        Some(format!("{name}={val}; Path=/{secure_attr}"))
    }
}

/// 校验并规整来自 WebView `CookieManagerCompat.getCookieInfo` / WebView2 的完整 Set-Cookie 头，
/// 保留原始 `Expires`、`Max-Age`、`HttpOnly`、`SameSite`、`Path`、`Domain` 属性；
/// 对于 `__cf_bm` / `_cfuvid` 等短期 Cloudflare 机器人票据，缺少到期时间时拒绝入库，
/// 防止其退化为永不过期的会话 Cookie 反复注入后续浏览器会话。
fn normalize_raw_webview_cookie_header(
    raw_header: &str,
    cur_host: &str,
    allowed_domains: &[String],
    is_https: bool,
) -> Option<String> {
    if raw_header.len() > 16_000 || raw_header.bytes().any(|b| !(0x20..=0x7e).contains(&b)) {
        return None;
    }
    let mut parts = raw_header.split(';');
    let pair = parts.next()?.trim();
    let (raw_name, raw_val) = pair.split_once('=')?;
    let name = raw_name.trim();
    let val = raw_val.trim();
    if !is_valid_cookie_name(name) || !is_valid_cookie_value(val) {
        return None;
    }
    if name.starts_with("__Secure-") && !is_https {
        return None;
    }
    if name.starts_with("__Host-") && (!is_https || cur_host.is_empty()) {
        return None;
    }

    let mut domain: Option<String> = None;
    let mut path: Option<String> = None;
    let mut expires: Option<String> = None;
    let mut max_age: Option<String> = None;
    let mut same_site: Option<&'static str> = None;
    let mut http_only = false;
    let mut secure = is_https;

    for attr in parts {
        let trimmed = attr.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let key = k.trim();
            let v = v.trim();
            if key.eq_ignore_ascii_case("domain") {
                let d = v.trim_start_matches('.').to_ascii_lowercase();
                if d.is_empty() {
                    continue;
                }
                if name.starts_with("__Host-") {
                    if d != cur_host {
                        return None;
                    }
                    continue;
                }
                if !cookie_matches_domains(Some(&d), allowed_domains) {
                    return None;
                }
                if cur_host.is_empty() || (cur_host != d && !cur_host.ends_with(&format!(".{d}")))
                {
                    return None;
                }
                if v.starts_with('.') || cur_host != d {
                    domain = Some(d);
                }
            } else if key.eq_ignore_ascii_case("path") {
                if v.starts_with('/') && v.len() <= 512 {
                    if name.starts_with("__Host-") && v != "/" {
                        return None;
                    }
                    path = Some(v.to_string());
                }
            } else if key.eq_ignore_ascii_case("expires") {
                if !v.is_empty() && v.len() <= 64 {
                    expires = Some(v.to_string());
                }
            } else if key.eq_ignore_ascii_case("max-age") {
                if v.parse::<i64>().is_ok() {
                    max_age = Some(v.to_string());
                }
            } else if key.eq_ignore_ascii_case("samesite") {
                if v.eq_ignore_ascii_case("strict") {
                    same_site = Some("Strict");
                } else if v.eq_ignore_ascii_case("lax") {
                    same_site = Some("Lax");
                } else if v.eq_ignore_ascii_case("none") {
                    same_site = Some("None");
                }
            }
        } else if trimmed.eq_ignore_ascii_case("httponly") {
            http_only = true;
        } else if trimmed.eq_ignore_ascii_case("secure") {
            secure = true;
        }
    }

    if is_ephemeral_cf_bot_cookie(name) && expires.is_none() && max_age.is_none() {
        return None;
    }

    let mut out = format!("{name}={val}");
    if let Some(d) = domain {
        out.push_str("; Domain=");
        out.push_str(&d);
    }
    out.push_str("; Path=");
    out.push_str(path.as_deref().unwrap_or("/"));
    if let Some(exp) = expires {
        out.push_str("; Expires=");
        out.push_str(&exp);
    }
    if let Some(ma) = max_age {
        out.push_str("; Max-Age=");
        out.push_str(&ma);
    }
    if let Some(ss) = same_site {
        out.push_str("; SameSite=");
        out.push_str(ss);
    }
    if http_only {
        out.push_str("; HttpOnly");
    }
    if secure {
        out.push_str("; Secure");
    }
    Some(out)
}

fn commit_webview_verification(
    st: &AppState,
    source: &str,
    doc_opt: Option<&Arc<park_ffi::SiteDocumentSession>>,
    finish_url: &str,
    cookie_headers: &[String],
    ua: &str,
) -> bool {
    let try_commit = |doc: &park_ffi::SiteDocumentSession, headers: &[String]| -> bool {
        doc.finish_verification(finish_url.to_string(), headers.to_vec(), ua.to_string())
            .is_ok()
    };

    if let Some(doc) = doc_opt {
        if try_commit(doc, cookie_headers) {
            return true;
        }
    }
    // 旧窗口打开期间后台请求可能已刷新瞬时 Cookie（例如 Cloudflare `__cf_bm`），
    // 或站点人工验证需要不绑定 `loginUrl` 的可写验证窗口；基于源声明域名打开新快照重试。
    if let Ok(fresh) = st.service.site_verification_document(
        source.to_string(),
        finish_url.to_string(),
        park_ffi::Request::new(),
    ) {
        if try_commit(&fresh, cookie_headers) {
            return true;
        }
        // 若仍有极端格式条目被拒，至少保留严格 ASCII token 值的子集一次性提交，避免整批回滚或逐条覆盖。
        let strict_headers: Vec<String> = cookie_headers
            .iter()
            .filter(|line| {
                let pair = line.split(';').next().unwrap_or("");
                let Some((_, val)) = pair.split_once('=') else {
                    return false;
                };
                val.bytes()
                    .all(|b| (0x21..=0x7e).contains(&b) && !matches!(b, b'"' | b',' | b'\\' | b';'))
            })
            .cloned()
            .collect();
        if !strict_headers.is_empty() && strict_headers.len() < cookie_headers.len() {
            if let Ok(retry_doc) = st.service.site_verification_document(
                source.to_string(),
                finish_url.to_string(),
                park_ffi::Request::new(),
            ) {
                if try_commit(&retry_doc, &strict_headers) {
                    return true;
                }
            }
        }
    }
    false
}

#[cfg(windows)]
async fn read_webview_local_storage(
    win: &tauri::WebviewWindow,
    expected_origin: &str,
    keys: &[String],
) -> HashMap<String, String> {
    if keys.is_empty() {
        return HashMap::new();
    }
    let keys_json = serde_json::to_string(keys).unwrap_or_else(|_| "[]".into());
    let origin_json = serde_json::to_string(expected_origin).unwrap_or_else(|_| "\"\"".into());
    let script = format!(
        "(() => {{ try {{ const want = {origin_json}; if (want && location.origin !== want) return {{}}; const out = {{}}; for (const k of {keys_json}) {{ const v = localStorage.getItem(k); if (v !== null) out[k] = v; }} return out; }} catch (_) {{ return {{}}; }} }})()"
    );
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let tx_slot = Arc::new(std::sync::Mutex::new(Some(tx)));
    let tx_outer = tx_slot.clone();
    let eval_res = win.with_webview(move |wv| {
        let ctrl = wv.controller();
        let Ok(core) = (unsafe { ctrl.CoreWebView2() }) else {
            if let Ok(mut g) = tx_outer.lock() {
                if let Some(s) = g.take() {
                    let _ = s.send(String::new());
                }
            }
            return;
        };
        let js_h = windows_core::HSTRING::from(script);
        let tx_cb = tx_outer.clone();
        let handler = webview2_com::ExecuteScriptCompletedHandler::create(Box::new(
            move |_err, result: String| {
                if let Ok(mut g) = tx_cb.lock() {
                    if let Some(s) = g.take() {
                        let _ = s.send(result);
                    }
                }
                Ok(())
            },
        ));
        if unsafe { core.ExecuteScript(&js_h, &handler) }.is_err() {
            if let Ok(mut g) = tx_outer.lock() {
                if let Some(s) = g.take() {
                    let _ = s.send(String::new());
                }
            }
        }
    });
    if eval_res.is_err() {
        return HashMap::new();
    }
    let raw = match tokio::time::timeout(std::time::Duration::from_secs(3), rx).await {
        Ok(Ok(s)) => s,
        _ => return HashMap::new(),
    };
    serde_json::from_str::<HashMap<String, String>>(&raw).unwrap_or_default()
}

#[cfg(all(not(windows), not(any(target_os = "android", target_os = "ios"))))]
async fn read_webview_local_storage(
    _win: &tauri::WebviewWindow,
    _expected_origin: &str,
    _keys: &[String],
) -> HashMap<String, String> {
    HashMap::new()
}

#[cfg(windows)]
async fn read_webview_user_agent(win: &tauri::WebviewWindow) -> Option<String> {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let tx_slot = Arc::new(std::sync::Mutex::new(Some(tx)));
    let tx_outer = tx_slot.clone();
    let eval_res = win.with_webview(move |wv| {
        let ctrl = wv.controller();
        let Ok(core) = (unsafe { ctrl.CoreWebView2() }) else {
            if let Ok(mut g) = tx_outer.lock() {
                if let Some(s) = g.take() {
                    let _ = s.send(String::new());
                }
            }
            return;
        };
        let js_h = windows_core::HSTRING::from("navigator.userAgent || ''");
        let tx_cb = tx_outer.clone();
        let handler = webview2_com::ExecuteScriptCompletedHandler::create(Box::new(
            move |_err, result: String| {
                if let Ok(mut g) = tx_cb.lock() {
                    if let Some(s) = g.take() {
                        let _ = s.send(result);
                    }
                }
                Ok(())
            },
        ));
        if unsafe { core.ExecuteScript(&js_h, &handler) }.is_err() {
            if let Ok(mut g) = tx_outer.lock() {
                if let Some(s) = g.take() {
                    let _ = s.send(String::new());
                }
            }
        }
    });
    if eval_res.is_err() {
        return None;
    }
    let raw = match tokio::time::timeout(std::time::Duration::from_secs(2), rx).await {
        Ok(Ok(s)) => s,
        _ => return None,
    };
    serde_json::from_str::<String>(&raw)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[cfg(all(not(windows), not(any(target_os = "android", target_os = "ios"))))]
async fn read_webview_user_agent(_win: &tauri::WebviewWindow) -> Option<String> {
    None
}

fn manifest_login_origin(manifest: &Value) -> String {
    manifest["account"]["cookieUrl"]
        .as_str()
        .or_else(|| manifest["account"]["loginUrl"].as_str())
        .and_then(|s| Url::parse(s).ok())
        .map(|u| u.origin().ascii_serialization())
        .unwrap_or_default()
}

fn is_hex_512(raw: &str) -> bool {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    trimmed.len() == 512 && trimmed.bytes().all(|b| b.is_ascii_hexdigit())
}

fn json_dc_num(v: &Value) -> Option<u8> {
    let n = v
        .as_u64()
        .or_else(|| v.as_str().and_then(|s| s.trim().trim_matches('"').parse::<u64>().ok()))?;
    (1..=5).contains(&n).then_some(n as u8)
}

fn telegram_storage_ready(storage: &HashMap<String, String>) -> bool {
    // 1. Modern WebK / WebA multi-account slots (account1..account4)
    for idx in 1..=4 {
        let key = format!("account{idx}");
        if let Some(raw) = storage.get(&key) {
            if let Ok(slot) = serde_json::from_str::<Value>(raw) {
                if slot["isTest"] == true {
                    continue;
                }
                let has_user = slot
                    .get("userId")
                    .is_some_and(|v| {
                        v.as_i64().is_some_and(|n| n > 0)
                            || v.as_str().is_some_and(|s| !s.trim().is_empty())
                    });
                if has_user {
                    if let Some(dc) = slot.get("dcId").or_else(|| slot.get("dc")).and_then(json_dc_num) {
                        let ak = format!("dc{dc}_auth_key");
                        if slot[&ak].as_str().is_some_and(is_hex_512) {
                            return true;
                        }
                    }
                }
            }
        }
    }
    // 2. Legacy top-level dc + dc{N}_auth_key (+ user_auth)
    let dc = storage
        .get("dc")
        .and_then(|s| s.trim().trim_matches('"').parse::<u8>().ok())
        .filter(|n| (1..=5).contains(n))
        .or_else(|| {
            storage
                .get("user_auth")
                .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                .and_then(|v| v.get("dcID").or_else(|| v.get("dcId")).and_then(json_dc_num))
        });
    if let Some(dc_id) = dc {
        let ak = format!("dc{dc_id}_auth_key");
        if storage.get(&ak).is_some_and(|v| is_hex_512(v)) {
            return true;
        }
    }
    false
}

async fn login_browser_status(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let sess = state
        .login_sessions
        .lock()
        .ok()
        .and_then(|m| m.get(&id).cloned())
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let cur_url = sess.android_url.clone().unwrap_or(sess.url);
        return Ok(Json(json!({
            "url": cur_url,
            "title": sess.source,
            "popupCount": 0,
            "readyToComplete": sess.android_ready,
            "windowMode": "native",
            "requestId": state.req_id(),
        })));
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
    let app = state
        .tauri_handle
        .read()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
    let Some(win) = app.get_webview_window(&sess.window_label) else {
        if let Ok(mut m) = state.login_sessions.lock() {
            m.remove(&id);
        }
        return Err(ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"));
    };
    let cur_url = win.url().map(|u| u.to_string()).unwrap_or(sess.url);
    let cur_title = win.title().unwrap_or_default();
    let cookie_pairs: Vec<(Option<String>, String)> = win
        .cookies()
        .unwrap_or_default()
        .into_iter()
        .filter(|c| !c.value().is_empty())
        .map(|c| (c.domain().map(str::to_string), c.name().to_string()))
        .collect();

    let ready_to_complete = if sess.mode == "login" {
        let st = state.clone();
        let src = sess.source.clone();
        let manifest_opt = tokio::task::spawn_blocking(move || st.manifest_value(&src).ok())
            .await
            .ok()
            .flatten();
        if let Some(m) = manifest_opt {
            let domains: Vec<String> = m["domains"]
                .as_array()
                .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            let reqs: Vec<String> = m["account"]["requiredCookies"]
                .as_array()
                .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            let ls_keys: Vec<String> = m["account"]["localStorageKeys"]
                .as_array()
                .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            let storage = if !ls_keys.is_empty() {
                let origin = manifest_login_origin(&m);
                read_webview_local_storage(&win, &origin, &ls_keys).await
            } else {
                HashMap::new()
            };
            if !reqs.is_empty() {
                reqs.iter().all(|r| {
                    cookie_pairs.iter().any(|(dom, name)| {
                        name == r && cookie_matches_domains(dom.as_deref(), &domains)
                    }) || storage.get(r).is_some_and(|v| !v.trim().is_empty())
                })
            } else if !ls_keys.is_empty() {
                if sess.source == "telegram" {
                    telegram_storage_ready(&storage)
                } else {
                    storage.values().any(|v| !v.trim().is_empty())
                }
            } else {
                false
            }
        } else {
            false
        }
    } else {
        false
    };
    Ok(Json(json!({
        "url": cur_url,
        "title": cur_title,
        "popupCount": 0,
        "readyToComplete": ready_to_complete,
        "windowMode": "native",
        "requestId": state.req_id(),
    })))
    }
}

async fn login_browser_control(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let sess = state
        .login_sessions
        .lock()
        .ok()
        .and_then(|m| m.get(&id).cloned())
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if let Some(app) = state.tauri_handle.read().ok().and_then(|g| g.clone()) {
            if let Some(win) = app.get_webview_window(&sess.window_label) {
                if body["action"].as_str() == Some("focus") {
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            }
        }
    }
    let _ = (&sess, &body);
    Ok(Json(json!({ "ok": true, "requestId": state.req_id() })))
}

async fn complete_login_browser(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    // Keep session and window alive until credential extraction + sign_in succeed so the user can retry if not yet signed in.
    let sess = state
        .login_sessions
        .lock()
        .ok()
        .and_then(|m| m.get(&id).cloned())
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;

    let is_verify = sess.mode == "verification";
    let st_m = state.clone();
    let src_m = sess.source.clone();
    let manifest_opt = tokio::task::spawn_blocking(move || st_m.manifest_value(&src_m).ok())
        .await
        .ok()
        .flatten();
    let ls_keys: Vec<String> = manifest_opt
        .as_ref()
        .and_then(|m| m["account"]["localStorageKeys"].as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let expected_origin = manifest_opt
        .as_ref()
        .map(manifest_login_origin)
        .unwrap_or_default();

    #[allow(unused_mut)]
    let mut cur_url = sess.android_url.clone().unwrap_or_else(|| sess.url.clone());
    #[allow(unused_mut)]
    let mut raw_cookies: Vec<SyncedWebviewCookie> = sess.android_cookies.clone();
    #[allow(unused_mut)]
    let mut storage: HashMap<String, String> = sess.android_storage.clone();
    #[allow(unused_mut)]
    let mut webview_ua: Option<String> = None;

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if let Some(app) = state.tauri_handle.read().ok().and_then(|g| g.clone()) {
            if let Some(win) = app.get_webview_window(&sess.window_label) {
                if let Ok(u) = win.url() {
                    cur_url = u.to_string();
                }
                if let Ok(cookies) = win.cookies() {
                    for c in cookies {
                        raw_cookies.push(SyncedWebviewCookie {
                            domain: c.domain().map(str::to_string),
                            name: c.name().to_string(),
                            value: c.value().to_string(),
                            raw_header: Some(c.to_string()),
                        });
                    }
                }
                webview_ua = read_webview_user_agent(&win).await;
                if !is_verify && !ls_keys.is_empty() {
                    storage = read_webview_local_storage(&win, &expected_origin, &ls_keys).await;
                }
            }
        }
    }
    let default_ua = if cfg!(target_os = "ios") {
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1"
    } else if cfg!(target_os = "android") {
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    } else if cfg!(windows) {
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"
    } else {
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    };
    let ua = sess
        .android_ua
        .clone()
        .or(webview_ua)
        .or_else(|| sess.document.as_ref().and_then(|d| d.user_agent()))
        .unwrap_or_else(|| default_ua.into());
    let _ = &expected_origin;

    let st = state.clone();
    let source = sess.source.clone();
    let doc_opt = sess.document.clone();
    let ls_keys_c = ls_keys.clone();
    let expected_origin_c = expected_origin.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let allowed_domains: Vec<String> = manifest_opt
            .as_ref()
            .and_then(|m| m["domains"].as_array())
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default();

        // If the WebView finished on a third-party/blank URL, fall back to the source's
        // declared origin so valid source cookies collected from CookieManager still attach.
        let finish_url = {
            let cur_ok = url::Url::parse(&cur_url)
                .ok()
                .and_then(|u| u.host_str().map(str::to_string))
                .is_some_and(|h| cookie_matches_domains(Some(&h), &allowed_domains));
            if cur_ok || expected_origin_c.is_empty() {
                cur_url.clone()
            } else {
                format!("{}/", expected_origin_c.trim_end_matches('/'))
            }
        };

        // Filter out third-party OAuth cookies (e.g. accounts.google.com) so only the
        // target source's own cookies are persisted to park_net and passed to account.login().
        let parsed_finish = url::Url::parse(&finish_url).ok();
        let cur_host = parsed_finish
            .as_ref()
            .and_then(|u| u.host_str().map(|s| s.to_ascii_lowercase()))
            .unwrap_or_default();
        let is_https = parsed_finish
            .as_ref()
            .is_some_and(|u| u.scheme().eq_ignore_ascii_case("https"));
        let mut domain_scoped_pairs: std::collections::HashSet<(String, String)> =
            std::collections::HashSet::new();
        for item in &raw_cookies {
            let dom = item.domain.as_deref();
            if !cookie_matches_domains(dom, &allowed_domains) {
                continue;
            }
            if let Some(d) = dom
                .map(|raw| raw.trim().trim_start_matches('.').to_ascii_lowercase())
                .filter(|d| !d.is_empty())
            {
                if !cur_host.is_empty() && cur_host != d && cur_host.ends_with(&format!(".{d}")) {
                    domain_scoped_pairs.insert((item.name.clone(), item.value.clone()));
                }
            }
        }
        let required_cookies: Vec<String> = manifest_opt
            .as_ref()
            .and_then(|m| m["account"]["requiredCookies"].as_array())
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        let existing_verify_seeds: Vec<(String, String)> =
            if is_verify && !required_cookies.is_empty() {
                read_service_seed_cookies(&st, &source, doc_opt.as_ref(), &finish_url)
            } else {
                Vec::new()
            };
        let existing_verify_auth: HashMap<String, String> =
            parse_seed_cookie_values(&existing_verify_seeds);
        let mut cookie_headers: Vec<String> = Vec::new();
        let mut seen_headers: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut cookie_map: HashMap<String, String> = HashMap::new();
        for item in &raw_cookies {
            let dom = item.domain.as_deref();
            let name = item.name.as_str();
            let val = item.value.as_str();
            if !cookie_matches_domains(dom, &allowed_domains) {
                continue;
            }
            if is_verify
                && should_drop_downgraded_verify_cookie(
                    name,
                    val,
                    &required_cookies,
                    &existing_verify_auth,
                )
            {
                continue;
            }
            // Android CookieManager 对 fanbox.cc 与 www.fanbox.cc 会返回相同的根域 Cookie；
            // 已存在父域 Domain= 条目时跳过冗余的 host-only 副本，避免重复发送同名 Cookie。
            let is_redundant_host_only = !name.starts_with("__Host-")
                && dom
                    .map(|raw| raw.trim().trim_start_matches('.').to_ascii_lowercase())
                    .as_deref()
                    == Some(cur_host.as_str())
                && domain_scoped_pairs.contains(&(item.name.clone(), item.value.clone()));
            if !is_redundant_host_only {
                let header_opt = if let Some(raw_hdr) = item.raw_header.as_deref() {
                    normalize_raw_webview_cookie_header(
                        raw_hdr,
                        &cur_host,
                        &allowed_domains,
                        is_https,
                    )
                } else if is_ephemeral_cf_bot_cookie(name) {
                    // 无完整到期属性的 __cf_bm / _cfuvid 不持久化，避免退化为永不过期僵尸 Cookie。
                    None
                } else {
                    build_webview_cookie_header(dom, name, val, &cur_host, is_https)
                };
                if let Some(header) = header_opt {
                    if seen_headers.insert(header.clone()) {
                        cookie_headers.push(header);
                    }
                }
            }
            if !val.is_empty() {
                let replace = match cookie_map.get(name) {
                    None => true,
                    Some(prev) => {
                        // Prefer authenticated session format (e.g. <uid>_<token> for Pixiv/FANBOX)
                        // over an anonymous session cookie of the same name.
                        (val.contains('_') && !prev.contains('_'))
                            || (val.contains('_') == prev.contains('_') && val.len() >= prev.len())
                    }
                };
                if replace {
                    cookie_map.insert(item.name.clone(), item.value.clone());
                }
            }
        }

        // Merge extracted whitelisted localStorage keys (e.g. Telegram WebK account1 / dc*_auth_key, Fansly session_active_session)
        for (k, v) in &storage {
            if !v.is_empty() && v.len() <= 128_000 {
                cookie_map.insert(k.clone(), v.clone());
            }
        }

        if is_verify {
            // `finish_verification` 会用本次列表更新目标站 Cookie 快照；
            // 若原会话的 requiredCookies 在验证过程中缺失或因游客态降级被过滤，则补回原权威凭据避免登出。
            preserve_verify_required_cookies(
                &mut cookie_headers,
                &mut seen_headers,
                &required_cookies,
                &existing_verify_seeds,
                &cur_host,
                &allowed_domains,
                is_https,
            );
            let committed = commit_webview_verification(
                &st,
                &source,
                doc_opt.as_ref(),
                &finish_url,
                &cookie_headers,
                &ua,
            );
            if !committed {
                return Ok(json!({
                    "status": "completed",
                    "verification": "completed",
                    "account": { "loggedIn": false, "configured": true, "verified": false },
                    "requestId": st.req_id(),
                }));
            }
            return Ok(json!({
                "status": "completed",
                "verification": "completed",
                "account": { "loggedIn": false, "configured": true, "verified": true },
                "requestId": st.req_id(),
            }));
        }

        if !cookie_headers.is_empty() {
            // Persist both login cookies and the WebView User-Agent together so
            // Cloudflare-backed sources (e.g. MissAV, FANBOX) keep cf_clearance + UA aligned.
            if !commit_webview_verification(
                &st,
                &source,
                doc_opt.as_ref(),
                &finish_url,
                &cookie_headers,
                &ua,
            ) {
                if let Some(doc) = doc_opt {
                    let _ = doc.finish_login(finish_url.clone(), cookie_headers.clone());
                }
            }
        }

        // For plugins with non-empty account.fields or localStorageKeys (e.g. Telegram, Fansly, E-Hentai, Pixiv, FANBOX),
        // synthesize `session` JSON when account.type == "session" and invoke plugin account.login() explicitly.
        if let Some(manifest) = manifest_opt {
            let acc_type = manifest["account"]["type"].as_str().unwrap_or("");
            let fields_arr = manifest["account"]["fields"]
                .as_array()
                .filter(|arr| !arr.is_empty());
            if acc_type == "session"
                && fields_arr.is_some_and(|arr| arr.iter().any(|f| f["key"] == "session"))
                && !ls_keys_c.is_empty()
                && !ls_keys_c.iter().any(|k| k == "session")
                && !storage.is_empty()
            {
                if source == "telegram" && !telegram_storage_ready(&storage) {
                    return Err(ApiError::source_error(
                        StatusCode::UNAUTHORIZED,
                        "LOGIN_REQUIRED",
                    ));
                }
                if let Ok(encoded) = serde_json::to_string(&storage) {
                    if encoded.len() <= 128_000 {
                        cookie_map.insert("session".into(), encoded);
                    }
                }
            }

            if acc_type == "password" {
                // Password accounts that also provide a web loginUrl support dual login:
                // - When localStorageKeys are declared (e.g. Iwara JWT `token`), extract those keys and invoke sign_in().
                // - Otherwise (e.g. Rule34Video cookie session), cookies were already persisted above;
                //   fall through to site_account() status verification.
                if !ls_keys_c.is_empty() {
                    let mut matched = HashMap::new();
                    for key in &ls_keys_c {
                        if let Some(v) = cookie_map.get(key).filter(|s| !s.trim().is_empty()) {
                            matched.insert(key.clone(), v.clone());
                        }
                    }
                    if matched.is_empty() {
                        return Err(ApiError::source_error(
                            StatusCode::UNAUTHORIZED,
                            "LOGIN_REQUIRED",
                        ));
                    }
                    let acc = st
                        .service
                        .sign_in(source.clone(), matched, Request::new())
                        .map_err(ApiError::from)?;
                    return Ok(json!({
                        "status": "completed",
                        "account": {
                            "loggedIn": acc.logged_in,
                            "name": acc.name,
                            "configured": acc.configured,
                            "verified": true,
                        },
                        "requestId": st.req_id(),
                    }));
                }
            } else if let Some(fields) = fields_arr {
                let mut matched = HashMap::new();
                let mut missing_required = false;
                for field in fields {
                    if let Some(fk) = field["key"].as_str() {
                        if let Some(v) = cookie_map.get(fk).filter(|s| !s.trim().is_empty()) {
                            matched.insert(fk.to_string(), v.clone());
                        } else if field["optional"].as_bool() != Some(true) {
                            missing_required = true;
                        }
                    }
                }
                if missing_required || matched.is_empty() {
                    return Err(ApiError::source_error(
                        StatusCode::UNAUTHORIZED,
                        "LOGIN_REQUIRED",
                    ));
                }
                let acc = st
                    .service
                    .sign_in(source.clone(), matched, Request::new())
                    .map_err(ApiError::from)?;
                return Ok(json!({
                    "status": "completed",
                    "account": {
                        "loggedIn": acc.logged_in,
                        "name": acc.name,
                        "configured": acc.configured,
                        "verified": true,
                    },
                    "requestId": st.req_id(),
                }));
            } else if !ls_keys_c.is_empty() {
                let mut matched = HashMap::new();
                for key in &ls_keys_c {
                    if let Some(v) = cookie_map.get(key).filter(|s| !s.trim().is_empty()) {
                        matched.insert(key.clone(), v.clone());
                    }
                }
                if matched.is_empty() {
                    return Err(ApiError::source_error(
                        StatusCode::UNAUTHORIZED,
                        "LOGIN_REQUIRED",
                    ));
                }
                let acc = st
                    .service
                    .sign_in(source.clone(), matched, Request::new())
                    .map_err(ApiError::from)?;
                return Ok(json!({
                    "status": "completed",
                    "account": {
                        "loggedIn": acc.logged_in,
                        "name": acc.name,
                        "configured": acc.configured,
                        "verified": true,
                    },
                    "requestId": st.req_id(),
                }));
            }
        }

        let has_session_cookie = cookie_map.keys().any(|name| {
            let lower = name.to_ascii_lowercase();
            !matches!(
                lower.as_str(),
                "cf_clearance" | "__cf_bm" | "user_uuid" | "_ga" | "_gid" | "_gat"
            ) && !lower.starts_with("_ga_")
        });

        match st.service.site_account(source, Request::new()) {
            Ok(a) if a.logged_in => Ok(json!({
                "status": "completed",
                "account": {
                    "loggedIn": true,
                    "name": a.name,
                    "configured": true,
                    "verified": true,
                },
                "requestId": st.req_id(),
            })),
            Ok(_) => Err(ApiError::source_error(
                StatusCode::UNAUTHORIZED,
                "LOGIN_REQUIRED",
            )),
            Err(_) if has_session_cookie => Ok(json!({
                "status": "completed",
                "account": {
                    "loggedIn": false,
                    "configured": true,
                    "verified": false,
                },
                "requestId": st.req_id(),
            })),
            Err(_) => Err(ApiError::source_error(
                StatusCode::UNAUTHORIZED,
                "LOGIN_REQUIRED",
            )),
        }
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
    let res = match res {
        Ok(val) => {
            let logged_in = val["account"]["loggedIn"].as_bool().unwrap_or(false);
            let verified = val["verification"].as_str() == Some("completed");
            let verify_ok = val["account"]["verified"].as_bool().unwrap_or(verified);
            if !verified {
                let acc_name = val["account"]["name"].as_str();
                let configured = val["account"]["configured"].as_bool().unwrap_or(logged_in);
                state.record_account_snapshot(&sess.source, logged_in, acc_name, configured);
            }
            let evt = if verified { "auth.verify" } else { "auth.complete" };
            let ok = if verified { verify_ok } else { logged_in };
            let code = if ok { "OK" } else { "UNVERIFIED" };
            state.log(
                if ok { "info" } else { "warn" },
                evt,
                Some(&sess.source),
                Some(code),
                None,
            );
            val
        }
        Err(err) => {
            state.log(
                "warn",
                "auth.complete",
                Some(&sess.source),
                Some(err.code),
                Some(err.status.as_u16()),
            );
            return Err(err);
        }
    };

    // Login or verification succeeded: now remove session and close the native WebView2 window.
    if let Ok(mut map) = state.login_sessions.lock() {
        map.remove(&id);
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if let Some(app) = state.tauri_handle.read().ok().and_then(|g| g.clone()) {
            if let Some(win) = app.get_webview_window(&sess.window_label) {
                let _ = win.close();
            }
        }
    }
    state.emit_event(
        "account.updated",
        json!({ "source": sess.source, "status": "completed" }),
    );
    Ok(Json(res))
}

async fn cancel_login_browser(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Json<Value> {
    if let Some(sess) = state.login_sessions.lock().ok().and_then(|mut m| m.remove(&id)) {
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        if let Some(app) = state.tauri_handle.read().ok().and_then(|g| g.clone()) {
            if let Some(win) = app.get_webview_window(&sess.window_label) {
                let _ = win.close();
            }
        }
        let _ = sess;
    }
    Json(json!({ "cancelled": true, "requestId": state.req_id() }))
}

async fn pkg_repository(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let url = body["url"].as_str().unwrap_or("").to_string();
    let svc = state.service.clone();
    let raw = tokio::task::spawn_blocking(move || svc.plugin_repository(url, Request::new()))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let parsed: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!([]));
    let entries = if parsed.is_array() {
        parsed
    } else if let Some(arr) = parsed.get("sources").or_else(|| parsed.get("entries")).cloned() {
        arr
    } else {
        json!([])
    };
    Ok(Json(json!({
        "entries": entries,
        "items": entries,
        "failures": {},
        "requestId": state.req_id(),
    })))
}

async fn pkg_check(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    let svc = state.service.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let upd = svc.check_plugin_updates(Request::new())?;
        let mut updates = Vec::new();
        let mut withdrawn = Vec::new();
        for change in upd.items() {
            let desc: Value = serde_json::from_str(&change.description()).unwrap_or(Value::Null);
            let old = &desc["existing"];
            let entry = &desc["entry"];
            if entry.is_object() {
                updates.push(json!({
                    "entry": entry,
                    "currentVersion": old["version"].as_str().unwrap_or(""),
                }));
            } else if let Some(src) = old["key"].as_str() {
                withdrawn.push(json!({
                    "source": src,
                    "version": old["version"].as_str().unwrap_or(""),
                }));
            }
        }
        Ok(json!({
            "complete": !upd.incomplete(),
            "failures": {},
            "updates": updates,
            "withdrawn": withdrawn,
        }))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    let mut resp = out;
    resp["requestId"] = json!(state.req_id());
    Ok(Json(resp))
}

async fn pkg_updates(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    let svc = state.service.clone();
    let items = tokio::task::spawn_blocking(move || -> Result<Vec<Value>, ApiError> {
        let upd = svc.check_plugin_updates(Request::new())?;
        Ok(upd
            .items()
            .into_iter()
            .filter_map(|c| serde_json::from_str::<Value>(&c.description()).ok())
            .collect())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(json!({ "items": items, "requestId": state.req_id() })))
}

async fn pkg_repository_preview(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let repo_url = body["url"].as_str().unwrap_or("").trim().to_string();
    let key = body["key"].as_str().unwrap_or("").trim().to_string();
    let official = body["official"].as_bool() == Some(true);
    if repo_url.is_empty() || key.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    }
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let app_ver = env!("CARGO_PKG_VERSION").to_string();
        if official {
            let upd = st.service.check_plugin_updates(Request::new())?;
            for change in upd.items() {
                let desc: Value =
                    serde_json::from_str(&change.description()).unwrap_or(Value::Null);
                if desc["existing"]["key"].as_str() == Some(key.as_str())
                    && desc["entry"].is_object()
                {
                    let entry_url = desc["entry"]["url"]
                        .as_str()
                        .unwrap_or(&repo_url)
                        .to_string();
                    let offer =
                        st.service
                            .preview_plugin_change(change, app_ver, Request::new())?;
                    return build_preview_payload(&st, offer, &entry_url, None);
                }
            }
        }
        let raw = st
            .service
            .plugin_repository(repo_url.clone(), Request::new())?;
        let parsed: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!([]));
        let list = if parsed.is_array() {
            parsed.as_array().cloned().unwrap_or_default()
        } else {
            parsed["sources"]
                .as_array()
                .or_else(|| parsed["entries"].as_array())
                .cloned()
                .unwrap_or_default()
        };
        let entry = list
            .into_iter()
            .find(|e| e["key"].as_str() == Some(key.as_str()))
            .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
        let entry_url = entry["url"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "INVALID_ENTRY"))?
            .to_string();
        let expected_sha = entry["sha256"].as_str().map(str::to_string);
        let offer = if official {
            st.service
                .preview_plugin_url(entry_url.clone(), expected_sha, app_ver, Request::new())?
        } else {
            st.service.preview_repository_plugin(
                entry_url.clone(),
                expected_sha,
                Some(repo_url),
                Some(key),
                app_ver,
                Request::new(),
            )?
        };
        build_preview_payload(&st, offer, &entry_url, None)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn pkg_preview(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let app_ver = env!("CARGO_PKG_VERSION").to_string();
        let expected_sha = body["sha256"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let (offer, fallback_url) = if let Some(script) = body["script"].as_str() {
            (
                st.service
                    .preview_plugin_file(script.as_bytes().to_vec(), app_ver, Request::new())?,
                String::new(),
            )
        } else if let Some(url) = body["url"].as_str() {
            (
                st.service
                    .preview_plugin_url(url.to_string(), expected_sha, app_ver, Request::new())?,
                url.to_string(),
            )
        } else {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
        };
        build_preview_payload(&st, offer, &fallback_url, None)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    Ok(Json(out))
}

async fn pkg_install(
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    tokio::task::spawn_blocking(move || -> Result<(), ApiError> {
        let app_ver = env!("CARGO_PKG_VERSION").to_string();
        let offer = if let Some(cand_id) = body["candidateId"].as_str().filter(|s| !s.is_empty()) {
            let (offer, meta) = st
                .take_plugin_offer(cand_id)
                .ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "PREVIEW_EXPIRED"))?;
            if let Some(exp_sha) = body["expectedSha256"].as_str().filter(|s| !s.is_empty()) {
                if !meta["sha256"]
                    .as_str()
                    .unwrap_or("")
                    .eq_ignore_ascii_case(exp_sha)
                {
                    return Err(ApiError::new(StatusCode::CONFLICT, "CHECKSUM_MISMATCH"));
                }
            }
            if let Some(exp_ver) = body["expectedVersion"].as_str().filter(|s| !s.is_empty()) {
                if meta["version"].as_str() != Some(exp_ver) {
                    return Err(ApiError::new(StatusCode::CONFLICT, "VERSION_MISMATCH"));
                }
            }
            offer
        } else if let Some(script) = body["script"].as_str() {
            st.service
                .preview_plugin_file(script.as_bytes().to_vec(), app_ver, Request::new())?
        } else if let Some(url) = body["url"].as_str() {
            let expected_sha = body["sha256"].as_str().map(str::to_string);
            st.service
                .preview_plugin_url(url.to_string(), expected_sha, app_ver, Request::new())?
        } else {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
        };
        st.service
            .confirm_plugin(offer, Box::new(NoopRecoveryBrowser), Request::new())?;
        Ok(())
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;
    state.clear_manifest_cache();
    state.emit_event("source.updated", json!({ "installed": true }));
    Ok(Json(json!({ "installed": true, "requestId": state.req_id() })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webview_cookie_header_sets_secure_and_handles_prefixes() {
        assert_eq!(
            build_webview_cookie_header(
                Some("fanbox.cc"),
                "FANBOXSESSID",
                "6874116_abc",
                "www.fanbox.cc",
                true
            ),
            Some("FANBOXSESSID=6874116_abc; Domain=fanbox.cc; Path=/; Secure".to_string())
        );
        assert_eq!(
            build_webview_cookie_header(
                Some("www.fanbox.cc"),
                "__Secure-cf",
                "tok123",
                "www.fanbox.cc",
                true
            ),
            Some("__Secure-cf=tok123; Path=/; Secure".to_string())
        );
        // __Host- cookies must never carry Domain= and must match cur_host exactly.
        assert_eq!(
            build_webview_cookie_header(
                Some("fanbox.cc"),
                "__Host-sid",
                "abc",
                "www.fanbox.cc",
                true
            ),
            None
        );
        assert_eq!(
            build_webview_cookie_header(
                Some("www.fanbox.cc"),
                "__Host-sid",
                "abc",
                "www.fanbox.cc",
                true
            ),
            Some("__Host-sid=abc; Path=/; Secure".to_string())
        );
        // Malformed values with semicolons or control chars are dropped individually.
        assert_eq!(
            build_webview_cookie_header(
                Some("fanbox.cc"),
                "bad",
                "a;b",
                "www.fanbox.cc",
                true
            ),
            None
        );
    }

    #[test]
    fn verify_browser_prefers_homepage_over_login_url() {
        let fanbox_manifest = json!({
            "homepage": "https://www.fanbox.cc",
            "domains": ["fanbox.cc", "pixiv.pximg.net"],
            "account": {
                "loginUrl": "https://www.fanbox.cc/login",
                "requiredCookies": ["FANBOXSESSID"]
            }
        });
        assert_eq!(
            resolve_auth_browser_url(&fanbox_manifest, false).as_deref(),
            Some("https://www.fanbox.cc")
        );
        assert_eq!(
            resolve_auth_browser_url(&fanbox_manifest, true).as_deref(),
            Some("https://www.fanbox.cc/login")
        );
    }

    #[test]
    fn verify_sync_preserves_authenticated_required_cookie_against_guest_downgrade() {
        let reqs = vec!["FANBOXSESSID".to_string()];
        let existing = parse_seed_cookie_values(&[(
            "https://fanbox.cc/".to_string(),
            "FANBOXSESSID=6874116_validtoken123; Domain=fanbox.cc; Path=/; Secure".to_string(),
        )]);
        // Anonymous guest FANBOXSESSID without `_` must not overwrite existing logged-in session.
        assert!(should_drop_downgraded_verify_cookie(
            "FANBOXSESSID",
            "f947d0ccfdd0569906f794ccdba8222a",
            &reqs,
            &existing,
        ));
        // Fresh authenticated FANBOXSESSID with `_` is allowed to update.
        assert!(!should_drop_downgraded_verify_cookie(
            "FANBOXSESSID",
            "6874116_refreshedtoken456",
            &reqs,
            &existing,
        ));
        // Unrelated Cloudflare cookies are never blocked.
        assert!(!should_drop_downgraded_verify_cookie(
            "cf_clearance",
            "cf_new_token",
            &reqs,
            &existing,
        ));
        // When finish_verification replaces cookies, missing/filtered requiredCookies are restored from existing seeds.
        let seeds = vec![(
            "https://fanbox.cc/".to_string(),
            "FANBOXSESSID=6874116_validtoken123; Domain=fanbox.cc; Path=/; Expires=Mon, 25 Jan 2027 07:22:35 GMT; HttpOnly; Secure".to_string(),
        )];
        let domains = vec!["fanbox.cc".to_string()];
        let mut headers = vec!["cf_clearance=cf_new_token; Domain=fanbox.cc; Path=/; Secure".to_string()];
        let mut seen: std::collections::HashSet<String> = headers.iter().cloned().collect();
        preserve_verify_required_cookies(
            &mut headers,
            &mut seen,
            &reqs,
            &seeds,
            "www.fanbox.cc",
            &domains,
            true,
        );
        assert!(headers.iter().any(|h| h.starts_with("FANBOXSESSID=6874116_validtoken123;")
            && h.contains("Expires=Mon, 25 Jan 2027 07:22:35 GMT")
            && h.contains("HttpOnly")));
        assert!(headers
            .iter()
            .any(|h| h == "cf_clearance=cf_new_token; Domain=fanbox.cc; Path=/; Secure"));
    }

    #[test]
    fn verification_seed_drops_ephemeral_cf_bm_and_preserves_expiry_attributes() {
        let seeds = vec![
            (
                "https://fanbox.cc/".to_string(),
                "FANBOXSESSID=6874116_validtoken; Domain=fanbox.cc; Path=/; Secure; HttpOnly"
                    .to_string(),
            ),
            (
                "https://fanbox.cc/".to_string(),
                "__cf_bm=stale_bot_token; Domain=fanbox.cc; Path=/; Secure; HttpOnly".to_string(),
            ),
            (
                "https://fanbox.cc/".to_string(),
                "cf_clearance=valid_cf; Domain=fanbox.cc; Path=/; Secure; HttpOnly".to_string(),
            ),
        ];
        let filtered = filter_verification_seed_cookies(seeds);
        assert_eq!(filtered.len(), 2);
        assert!(filtered
            .iter()
            .all(|(_, h)| !h.starts_with("__cf_bm=")));

        let domains = vec!["fanbox.cc".to_string()];
        // __cf_bm WITH explicit Expires is preserved with its real expiry & SameSite=None.
        let with_exp = normalize_raw_webview_cookie_header(
            "__cf_bm=fresh_tok; Domain=fanbox.cc; Path=/; Expires=Sat, 26 Dec 2026 08:30:00 GMT; SameSite=None; HttpOnly; Secure",
            "www.fanbox.cc",
            &domains,
            true,
        );
        assert!(with_exp.as_deref().is_some_and(|h| {
            h.contains("Expires=Sat, 26 Dec 2026 08:30:00 GMT")
                && h.contains("SameSite=None")
                && h.contains("HttpOnly")
        }));
        // __cf_bm WITHOUT Expires/Max-Age is dropped so it never becomes an immortal zombie cookie.
        let without_exp = normalize_raw_webview_cookie_header(
            "__cf_bm=immortal_tok; Domain=fanbox.cc; Path=/; Secure",
            "www.fanbox.cc",
            &domains,
            true,
        );
        assert_eq!(without_exp, None);
    }
}
