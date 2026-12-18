use crate::state::{now_ms, random_hex, ApiError, AppState, NativeGameSession, NativeWebPlayerSession};
use axum::{
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use park_ffi::{Request, WebPlayback};
use park_net::Purpose;
use serde_json::{json, Value};
use std::{
    fs,
    sync::{atomic::Ordering, Arc},
    time::Duration,
};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use std::path::PathBuf;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::{webview::NewWindowResponse, Manager, WebviewUrl, WebviewWindowBuilder};
use tokio_util::sync::CancellationToken;
use url::Url;

const MAX_FLASH_ASSET_BYTES: usize = 64 * 1024 * 1024;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/v1/web-player/{id}/status", get(web_player_status))
        .route("/api/v1/web-player/{id}/control", post(web_player_control))
        .route("/api/v1/games/{source}/{workId}/play", post(open_online_game))
        .route("/api/v1/games/{source}/{workId}/resources", get(list_game_resources))
        .route("/api/v1/games/{source}/{workId}/resolve", post(resolve_game_resource))
        .route("/api/v1/game-sessions/{gameId}/status", get(game_session_status))
        .route("/api/v1/game-sessions/{gameId}/input", post(game_session_input))
        .route("/api/v1/game-sessions/{gameId}/close", post(game_session_close))
        .route("/api/v1/game-sessions/{gameId}/ruffle", get(serve_ruffle_host))
        .route(
            "/api/v1/game-sessions/{gameId}/ruffle-proxy/{*asset}",
            get(proxy_ruffle_asset),
        )
}

pub fn sanitize_profile_segment(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    if clean.is_empty() {
        "default".into()
    } else {
        clean
    }
}

/// Opens a dedicated native WebView2 window for `webVideo` playback with strict domain navigation isolation.
pub fn open_native_web_player(
    state: &AppState,
    source: &str,
    title: &str,
    wp: Arc<WebPlayback>,
) -> Result<Value, ApiError> {
    let raw_url = wp.url();
    let parsed_url = Url::parse(&raw_url)
        .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "MEDIA_SOURCE_BLOCKED"))?;
    if !matches!(parsed_url.scheme(), "https" | "http") {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "MEDIA_SOURCE_BLOCKED"));
    }

    let player_id = format!("wp_{}", random_hex(12));
    let window_label = format!("web-player-{}", &player_id[3..15]);

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (title, wp);
        if let Ok(mut map) = state.web_players.lock() {
            if map.len() > 16 {
                map.clear();
            }
            map.insert(
                player_id.clone(),
                NativeWebPlayerSession {
                    source: source.to_string(),
                    url: raw_url.clone(),
                    window_label,
                },
            );
        }
        return Ok(json!({
            "playerId": player_id,
            "frameUrl": format!("/api/v1/web-player/{}/frames", player_id),
            "audioUrl": format!("/api/v1/web-player/{}/audio", player_id),
            "controlUrl": format!("/api/v1/web-player/{}/control", player_id),
            "statusUrl": format!("/api/v1/web-player/{}/status", player_id),
            "expiresAt": now_ms() + 6 * 3600_000,
            "windowMode": "native",
            "url": raw_url,
        }));
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
    let app = state
        .tauri_handle
        .read()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| {
            ApiError::with_message(
                StatusCode::SERVICE_UNAVAILABLE,
                "BROWSER_UNAVAILABLE",
                "独立 WebView2 播放窗口仅在桌面窗口模式下可用。",
            )
        })?;

    let profile_dir: PathBuf = state
        .cache_dir
        .join("site-webplayer-profiles")
        .join(sanitize_profile_segment(source));
    let _ = fs::create_dir_all(&profile_dir);

    let win_title = if title.trim().is_empty() {
        format!("PulpPark 播放 · {}", source)
    } else {
        format!("PulpPark 播放 · {}", title)
    };

    let wp_nav = wp.clone();
    let mut builder = WebviewWindowBuilder::new(&app, &window_label, WebviewUrl::External(parsed_url))
        .title(win_title)
        .inner_size(1280.0, 760.0)
        .min_inner_size(640.0, 400.0)
        .center()
        .resizable(true)
        .focused(true)
        .data_directory(profile_dir)
        .on_navigation(move |nav_url| wp_nav.allows_navigation(nav_url.to_string(), false))
        .on_new_window(|_, _| NewWindowResponse::Deny);

    if let Ok(doc) = state
        .service
        .site_document(source.to_string(), raw_url.clone(), false, Request::new())
    {
        if let Some(ua) = doc.user_agent() {
            builder = builder.user_agent(&ua);
        }
    }

    builder.build().map_err(|e| {
        ApiError::with_message(
            StatusCode::INTERNAL_SERVER_ERROR,
            "BROWSER_UNAVAILABLE",
            format!("无法打开原生 WebView2 播放窗口: {e}"),
        )
    })?;

    if let Ok(mut map) = state.web_players.lock() {
        if map.len() > 16 {
            map.clear();
        }
        map.insert(
            player_id.clone(),
            NativeWebPlayerSession {
                source: source.to_string(),
                url: raw_url.clone(),
                window_label,
            },
        );
    }

    Ok(json!({
        "playerId": player_id,
        "frameUrl": format!("/api/v1/web-player/{}/frames", player_id),
        "audioUrl": format!("/api/v1/web-player/{}/audio", player_id),
        "controlUrl": format!("/api/v1/web-player/{}/control", player_id),
        "statusUrl": format!("/api/v1/web-player/{}/status", player_id),
        "expiresAt": now_ms() + 6 * 3600_000,
        "windowMode": "native",
        "url": raw_url,
    }))
    }
}

async fn web_player_status(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let sess = state
        .web_players
        .lock()
        .ok()
        .and_then(|m| m.get(&id).cloned())
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        return Ok(Json(json!({
            "paused": false,
            "position": 0,
            "duration": Value::Null,
            "rate": 1,
            "muted": false,
            "hasAudio": false,
            "state": "ready",
            "windowMode": "native",
            "url": sess.url,
            "title": sess.source,
            "viewport": { "width": 1280, "height": 760 },
            "requestId": state.req_id(),
        })));
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
    let win = state
        .tauri_handle
        .read()
        .ok()
        .and_then(|g| g.clone())
        .and_then(|app| app.get_webview_window(&sess.window_label));

    let Some(win) = win else {
        if let Ok(mut m) = state.web_players.lock() {
            m.remove(&id);
        }
        return Ok(Json(json!({
            "paused": true,
            "position": 0,
            "duration": Value::Null,
            "rate": 1,
            "muted": false,
            "hasAudio": false,
            "state": "closed",
            "windowMode": "native",
            "viewport": { "width": 1280, "height": 760 },
            "requestId": state.req_id(),
        })));
    };

    let cur_url = win.url().map(|u| u.to_string()).unwrap_or(sess.url);
    let cur_title = win.title().unwrap_or_default();
    Ok(Json(json!({
        "paused": false,
        "position": 0,
        "duration": Value::Null,
        "rate": 1,
        "muted": false,
        "hasAudio": false,
        "state": "ready",
        "windowMode": "native",
        "url": cur_url,
        "title": cur_title,
        "viewport": { "width": 1280, "height": 760 },
        "requestId": state.req_id(),
    })))
    }
}

async fn web_player_control(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let action = body["action"].as_str().unwrap_or("");
    let sess_opt = if action == "close" {
        state.web_players.lock().ok().and_then(|mut m| m.remove(&id))
    } else {
        state.web_players.lock().ok().and_then(|m| m.get(&id).cloned())
    };
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    if let Some(sess) = sess_opt {
        if let Some(app) = state.tauri_handle.read().ok().and_then(|g| g.clone()) {
            if let Some(win) = app.get_webview_window(&sess.window_label) {
                match action {
                    "close" => {
                        let _ = win.close();
                    }
                    "focus" => {
                        let _ = win.unminimize();
                        let _ = win.set_focus();
                    }
                    _ => {}
                }
            }
        }
    }
    let _ = sess_opt;
    Json(json!({ "ok": true, "requestId": state.req_id() }))
}

async fn open_online_game(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let src_c = source.clone();
    let wid_c = work_id.clone();

    let (og, work_title) = tokio::task::spawn_blocking(
        move || -> Result<(Arc<park_ffi::OnlineGame>, String), ApiError> {
            let og = st
                .service
                .online_game(src_c.clone(), wid_c.clone(), Request::new())
                .map_err(ApiError::from)?;
            let title = st
                .get_cached_work(&src_c, &wid_c)
                .and_then(|w| w["title"].as_str().map(str::to_string))
                .unwrap_or(wid_c);
            Ok((og, title))
        },
    )
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    let game_id = format!("gm_{}", random_hex(12));
    let window_label = format!("online-game-{}", &game_id[3..15]);
    let port = state.loopback_port.load(Ordering::Relaxed);

    // Check whether this game is a Flash/SWF game (using Ruffle) or an HTML5 document
    let (launch_url, display_url, flash_origin, flash_player_path, flash_movie_path, is_flash) =
        if let Some(player_raw) = og.player() {
            let movie_url = Url::parse(&og.movie())
                .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "MEDIA_SOURCE_BLOCKED"))?;
            let player_url = Url::parse(&player_raw)
                .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "MEDIA_SOURCE_BLOCKED"))?;
            let origin = movie_url.origin().ascii_serialization();
            let mut mpath = movie_url.path().trim_start_matches('/').to_string();
            if let Some(q) = movie_url.query() {
                mpath.push('?');
                mpath.push_str(q);
            }
            let mut ppath = player_url.path().trim_start_matches('/').to_string();
            if let Some(q) = player_url.query() {
                ppath.push('?');
                ppath.push_str(q);
            }
            let local_ruffle = format!(
                "http://127.0.0.1:{port}/api/v1/game-sessions/{game_id}/ruffle"
            );
            let parsed_local = Url::parse(&local_ruffle)
                .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
            (
                parsed_local,
                og.movie(),
                Some(origin),
                Some(ppath),
                Some(mpath),
                true,
            )
        } else {
            let raw_url = og.url();
            let parsed_url = Url::parse(&raw_url)
                .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "MEDIA_SOURCE_BLOCKED"))?;
            if !matches!(parsed_url.scheme(), "https" | "http") {
                return Err(ApiError::new(StatusCode::FORBIDDEN, "MEDIA_SOURCE_BLOCKED"));
            }
            (parsed_url, raw_url, None, None, None, false)
        };

    // Isolated persistent WebView2 profile directory for per-game saves (localStorage / IndexedDB)
    let profile_dir = state
        .support_dir
        .join("game-profiles")
        .join(sanitize_profile_segment(&og.profile_name()));
    let _ = fs::create_dir_all(&profile_dir);

    // Insert session BEFORE opening window so the Ruffle host URL is immediately available on launch
    if let Ok(mut map) = state.game_sessions.lock() {
        if map.len() > 16 {
            map.clear();
        }
        map.insert(
            game_id.clone(),
            NativeGameSession {
                source: source.clone(),
                work_id: work_id.clone(),
                url: display_url.clone(),
                window_label: window_label.clone(),
                profile_dir: profile_dir.clone(),
                flash_origin,
                flash_player_path,
                flash_movie_path,
            },
        );
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let app = state
            .tauri_handle
            .read()
            .ok()
            .and_then(|g| g.clone())
            .ok_or_else(|| {
                ApiError::with_message(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "BROWSER_UNAVAILABLE",
                    "独立 WebView2 游戏窗口仅在桌面窗口模式下可用。",
                )
            })?;

        let og_nav = og.clone();
        let expected_prefix = format!("http://127.0.0.1:{port}/api/v1/game-sessions/{game_id}/");
        let build_res = WebviewWindowBuilder::new(&app, &window_label, WebviewUrl::External(launch_url.clone()))
            .title(format!("PulpPark 游戏 · {}", work_title))
            .inner_size(1280.0, 800.0)
            .min_inner_size(640.0, 480.0)
            .center()
            .resizable(true)
            .focused(true)
            .data_directory(profile_dir)
            .on_navigation(move |nav_url| {
                let s = nav_url.to_string();
                if is_flash {
                    s.starts_with(&expected_prefix)
                } else {
                    og_nav.allows_document(s)
                }
            })
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .build();

        if let Err(e) = build_res {
            if let Ok(mut map) = state.game_sessions.lock() {
                map.remove(&game_id);
            }
            return Err(ApiError::with_message(
                StatusCode::INTERNAL_SERVER_ERROR,
                "BROWSER_UNAVAILABLE",
                format!("无法打开原生 WebView2 游戏窗口: {e}"),
            ));
        }
    }
    let _ = (&work_title, is_flash, &launch_url);

    Ok(Json(json!({
        "gameId": game_id,
        "frameUrl": format!("/api/v1/game-sessions/{}/frame", game_id),
        "audioUrl": format!("/api/v1/game-sessions/{}/audio", game_id),
        "inputUrl": format!("/api/v1/game-sessions/{}/input", game_id),
        "closeUrl": format!("/api/v1/game-sessions/{}/close", game_id),
        "statusUrl": format!("/api/v1/game-sessions/{}/status", game_id),
        "width": 1280,
        "height": 800,
        "windowMode": "native",
        "url": display_url,
        "requestId": state.req_id(),
    })))
}

async fn serve_ruffle_host(
    State(state): State<Arc<AppState>>,
    Path(game_id): Path<String>,
) -> Result<Html<String>, ApiError> {
    let sess = state
        .game_sessions
        .lock()
        .ok()
        .and_then(|m| m.get(&game_id).cloned())
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
    let player_path = sess
        .flash_player_path
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
    let movie_path = sess
        .flash_movie_path
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;

    let player_src = format!("/api/v1/game-sessions/{game_id}/ruffle-proxy/{player_path}");
    let movie_src = format!("/api/v1/game-sessions/{game_id}/ruffle-proxy/{movie_path}");
    let movie_json = serde_json::to_string(&movie_src).unwrap_or_else(|_| "\"\"".into());

    let html = format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PulpPark Flash Player</title>
  <style>
    html, body {{
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: #0b0b0e;
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
    }}
    #stage {{
      width: 100vw;
      height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
    }}
    ruffle-player {{
      width: 100%;
      height: 100%;
    }}
  </style>
  <script src="{player_src}"></script>
</head>
<body>
  <div id="stage"></div>
  <script>
    window.RufflePlayer = window.RufflePlayer || {{}};
    window.addEventListener('load', function () {{
      const ruffle = window.RufflePlayer.newest();
      const player = ruffle.createPlayer();
      player.config = {{
        autoplay: 'on',
        unmuteOverlay: 'hidden',
        letterbox: 'on',
        quality: 'high',
        warnOnUnsupportedContent: false
      }};
      player.style.width = '100%';
      player.style.height = '100%';
      document.getElementById('stage').appendChild(player);
      player.load({movie_json});
    }});
  </script>
</body>
</html>"#
    );
    Ok(Html(html))
}

async fn proxy_ruffle_asset(
    State(state): State<Arc<AppState>>,
    Path((game_id, asset)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let sess = state
        .game_sessions
        .lock()
        .ok()
        .and_then(|m| m.get(&game_id).cloned())
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;
    let origin = sess
        .flash_origin
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;

    let base = Url::parse(&format!("{origin}/"))
        .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "MEDIA_SOURCE_BLOCKED"))?;
    let target = base
        .join(asset.trim_start_matches('/'))
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    // Strictly enforce same origin as the game's declared Flash host
    if target.origin().ascii_serialization() != origin {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "MEDIA_SOURCE_BLOCKED"));
    }

    let session = state
        .sessions
        .partition("__flash_assets__", Purpose::ExternalImage)
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))?;
    let mut headers = HeaderMap::new();
    if let Ok(ref_val) = HeaderValue::from_str(&format!("{origin}/")) {
        headers.insert(header::REFERER, ref_val);
    }
    let req = park_net::Request {
        url: target.clone(),
        method: Method::GET,
        headers,
        body: None,
        connect_address: None,
        follow_redirects: true,
    };
    let cancel = CancellationToken::new();
    let resp = state
        .transport
        .execute(
            &session,
            &[],
            req,
            MAX_FLASH_ASSET_BYTES,
            Duration::from_secs(60),
            &cancel,
        )
        .await
        .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "NETWORK"))?;

    let lower = target.path().to_ascii_lowercase();
    let mime = if lower.ends_with(".wasm") {
        "application/wasm"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".swf") {
        "application/x-shockwave-flash"
    } else {
        resp.headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
    };

    let mut out = (resp.status, resp.body.to_vec()).into_response();
    if let Ok(ct) = HeaderValue::from_str(mime) {
        out.headers_mut().insert(header::CONTENT_TYPE, ct);
    }
    out.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );
    Ok(out)
}

async fn game_session_status(
    State(state): State<Arc<AppState>>,
    Path(game_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let sess = state
        .game_sessions
        .lock()
        .ok()
        .and_then(|m| m.get(&game_id).cloned())
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "NOT_FOUND"))?;

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        return Ok(Json(json!({
            "state": "ready",
            "windowMode": "native",
            "url": sess.url,
            "title": sess.work_id,
            "requestId": state.req_id(),
        })));
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
    let win = state
        .tauri_handle
        .read()
        .ok()
        .and_then(|g| g.clone())
        .and_then(|app| app.get_webview_window(&sess.window_label));

    let Some(win) = win else {
        if let Ok(mut m) = state.game_sessions.lock() {
            m.remove(&game_id);
        }
        return Ok(Json(json!({
            "state": "closed",
            "windowMode": "native",
            "requestId": state.req_id(),
        })));
    };

    let cur_url = win.url().map(|u| u.to_string()).unwrap_or(sess.url);
    let cur_title = win.title().unwrap_or_default();
    Ok(Json(json!({
        "state": "ready",
        "windowMode": "native",
        "url": cur_url,
        "title": cur_title,
        "requestId": state.req_id(),
    })))
    }
}

async fn game_session_input(
    State(state): State<Arc<AppState>>,
    Path(game_id): Path<String>,
    Json(body): Json<Value>,
) -> Json<Value> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    if body["action"].as_str() == Some("focus") {
        if let Some(sess) = state.game_sessions.lock().ok().and_then(|m| m.get(&game_id).cloned()) {
            if let Some(app) = state.tauri_handle.read().ok().and_then(|g| g.clone()) {
                if let Some(win) = app.get_webview_window(&sess.window_label) {
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            }
        }
    }
    let _ = (&game_id, &body);
    Json(json!({ "ok": true, "requestId": state.req_id() }))
}

async fn game_session_close(
    State(state): State<Arc<AppState>>,
    Path(game_id): Path<String>,
) -> Json<Value> {
    if let Some(sess) = state.game_sessions.lock().ok().and_then(|mut m| m.remove(&game_id)) {
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        if let Some(app) = state.tauri_handle.read().ok().and_then(|g| g.clone()) {
            if let Some(win) = app.get_webview_window(&sess.window_label) {
                let _ = win.close();
            }
        }
        let _ = sess;
    }
    Json(json!({ "closed": true, "requestId": state.req_id() }))
}

async fn list_game_resources(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let st = state.clone();
    let s_c = source.clone();
    let w_c = work_id.clone();
    let items = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let offers = st
            .service
            .game_offers(s_c.clone(), w_c.clone(), Request::new())
            .map_err(ApiError::from)?;
        let entries_str = offers.entries();
        if let Ok(mut cache) = st.game_offers_cache.lock() {
            if cache.len() > 64 {
                cache.clear();
            }
            cache.insert((s_c, w_c), offers);
        }
        Ok(serde_json::from_str(&entries_str).unwrap_or_else(|_| json!([])))
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    Ok(Json(json!({
        "items": items,
        "requestId": state.req_id(),
    })))
}

async fn resolve_game_resource(
    State(state): State<Arc<AppState>>,
    Path((source, work_id)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let resource_id = body["resourceId"]
        .as_str()
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_string();
    let channel_id = body["channelId"]
        .as_str()
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?
        .to_string();
    let confirmed_reply = body["replyText"].as_str().map(str::to_string);

    let st = state.clone();
    let details = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let offers = match st
            .game_offers_cache
            .lock()
            .ok()
            .and_then(|m| m.get(&(source.clone(), work_id.clone())).cloned())
        {
            Some(o) => o,
            None => st
                .service
                .game_offers(source.clone(), work_id.clone(), Request::new())
                .map_err(ApiError::from)?,
        };
        let links = offers
            .resolve(resource_id, channel_id, confirmed_reply, Request::new())
            .map_err(ApiError::from)?;
        let mut val: Value =
            serde_json::from_str(&links.details()).unwrap_or_else(|_| json!({}));
        if let Some(obj) = val.as_object_mut() {
            obj.insert("requestId".into(), json!(st.req_id()));
        }
        Ok(val)
    })
    .await
    .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"))??;

    Ok(Json(details))
}
