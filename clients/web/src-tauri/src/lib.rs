mod android_browser_bridge;
mod block_filter;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod browser_engine;
mod embedded;
mod proxy;
mod routes_accounts;
mod routes_browse;
mod routes_core;
mod routes_external;
mod routes_library;
mod routes_reader;
mod routes_tavern;
mod routes_webview_windows;
mod state;
#[cfg(target_os = "windows")]
mod webview2_check;

use crate::{
    embedded::{EmbeddedBundledScripts, POLYFILLS_JS, SOURCES_INDEX_JSON},
    state::{sanitize_source_key, AppState},
};
use axum::{
    extract::{MatchedPath, Request as AxumRequest, State},
    middleware::{self, Next},
    response::Response,
    Router,
};
use park_ffi::{ProgressStore, Request, SourceService};
#[cfg(any(target_os = "android", target_os = "ios"))]
use tauri::Manager;
use std::{env, fs, net::SocketAddr, path::PathBuf, sync::Arc, time::Instant};
use tauri::{WebviewUrl, WebviewWindowBuilder};
use tokio::net::TcpListener;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn resolve_data_dirs() -> (PathBuf, PathBuf) {
    for var in ["PULPPARK_DATA_DIR", "HENTAIPARK_DATA_DIR"] {
        if let Ok(custom) = env::var(var) {
            let trimmed = custom.trim();
            if !trimmed.is_empty() {
                let root = PathBuf::from(trimmed);
                return (root.join("support"), root.join("cache"));
            }
        }
    }
    if let Ok(appimage) = env::var("APPIMAGE") {
        let trimmed = appimage.trim();
        if !trimmed.is_empty() {
            if let Some(dir) = PathBuf::from(trimmed).parent() {
                if dir.join("portable.flag").is_file() {
                    let root = dir.join("data");
                    return (root.join("support"), root.join("cache"));
                }
            }
        }
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("portable.flag").is_file() {
                let root = dir.join("data");
                return (root.join("support"), root.join("cache"));
            }
        }
    }
    #[cfg(windows)]
    {
        let root = env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(env::temp_dir);
        let preferred = root.join("PulpPark");
        let legacy = root.join("HentaiPark");
        let base = if preferred.exists() || !legacy.exists() {
            preferred
        } else {
            legacy
        };
        (base.join("support"), base.join("cache"))
    }
    #[cfg(not(windows))]
    {
        let data_root = env::var_os("XDG_DATA_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share")))
            .unwrap_or_else(env::temp_dir);
        let cache_root = env::var_os("XDG_CACHE_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")))
            .unwrap_or_else(env::temp_dir);
        let preferred_data = data_root.join("pulp-park");
        let legacy_data = data_root.join("hentai-park");
        let use_legacy = !preferred_data.exists() && legacy_data.exists();
        let data_base = if use_legacy { legacy_data } else { preferred_data };
        let cache_base = if use_legacy {
            cache_root.join("hentai-park")
        } else {
            cache_root.join("pulp-park")
        };
        (data_base.join("support"), cache_base.join("cache"))
    }
}

fn ensure_device_key(support_dir: &PathBuf) -> Vec<u8> {
    let _ = fs::create_dir_all(support_dir);
    let key_path = support_dir.join("device.key");
    if let Ok(existing) = fs::read(&key_path) {
        if existing.len() == 32 {
            return existing;
        }
    }
    let mut key = vec![0u8; 32];
    let _ = getrandom::getrandom(&mut key);
    let _ = fs::write(&key_path, &key);
    key
}

fn extract_source_from_template(template: &str, actual_path: &str) -> Option<String> {
    let tpl_segs: Vec<&str> = template.split('/').collect();
    let act_segs: Vec<&str> = actual_path.split('/').collect();
    if tpl_segs.len() != act_segs.len() {
        return None;
    }
    for (tpl, act) in tpl_segs.iter().zip(act_segs.iter()) {
        if matches!(*tpl, "{source}" | "{key}" | ":source" | ":key") {
            return sanitize_source_key(act);
        }
    }
    None
}

async fn api_diagnostics_middleware(
    State(state): State<Arc<AppState>>,
    req: AxumRequest,
    next: Next,
) -> Response {
    let method = req.method().as_str().to_string();
    let matched = req
        .extensions()
        .get::<MatchedPath>()
        .map(|m| m.as_str().to_string());
    let raw_path = req.uri().path().to_string();

    if !raw_path.starts_with("/api/v1/") || raw_path == "/api/v1/events" {
        return next.run(req).await;
    }

    let source = matched
        .as_deref()
        .and_then(|tpl| extract_source_from_template(tpl, &raw_path));
    let operation = matched.map(|tpl| format!("{method} {tpl}"));
    let started = Instant::now();
    let resp = next.run(req).await;
    let status = resp.status().as_u16();
    if status >= 400 {
        let duration_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
        let code = resp
            .headers()
            .get("x-park-error-code")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
            .unwrap_or_else(|| format!("HTTP_{status}"));
        let level = if status >= 500 { "error" } else { "warn" };
        state.log_detail(
            level,
            "api.error",
            source.as_deref(),
            Some(&code),
            Some(status),
            Some(duration_ms),
            None,
            operation.as_deref(),
        );
    }
    resp
}

fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .merge(routes_core::router())
        .merge(routes_browse::router())
        .merge(routes_reader::router())
        .merge(routes_library::router())
        .merge(routes_external::router())
        .merge(routes_accounts::router())
        .merge(routes_tavern::router())
        .merge(routes_webview_windows::router())
        .merge(android_browser_bridge::router())
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            api_diagnostics_middleware,
        ))
        .fallback(embedded::serve_spa)
        .with_state(state)
}

fn init_core(support_dir: PathBuf, cache_dir: PathBuf) -> Result<Arc<AppState>, String> {
    let _ = fs::create_dir_all(&support_dir);
    let _ = fs::create_dir_all(&cache_dir);

    let key = ensure_device_key(&support_dir);
    park_ffi::set_private_storage_key(key)
        .map_err(|e| format!("set_private_storage_key failed: {e:?}"))?;

    let mut proxy_url = proxy::detect_system_http_proxy();
    // Respect user-saved proxy preference inside support_dir/park/settings.json if system env is empty.
    if proxy_url.is_empty() {
        let settings_file = support_dir.join("park").join("settings.json");
        if let Ok(raw) = fs::read_to_string(&settings_file) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(p) = val["proxy"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    proxy_url = if p.contains("://") {
                        p.to_string()
                    } else {
                        format!("http://{p}")
                    };
                }
            }
        }
    }
    let system_roots = proxy::load_system_root_certs();

    let store = ProgressStore::open_library(support_dir.to_string_lossy().into_owned())
        .map_err(|e| format!("open_library failed: {e:?}"))?;

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let (service, android_browser) = {
        let browser_engine = Box::new(browser_engine::CdpSourceBrowser::new(
            &cache_dir,
            proxy_url.clone(),
        ));
        let svc = SourceService::new_with_browser(
            support_dir.to_string_lossy().into_owned(),
            cache_dir.to_string_lossy().into_owned(),
            POLYFILLS_JS.to_string(),
            proxy_url.clone(),
            system_roots.clone(),
            browser_engine,
        )
        .map_err(|e| format!("SourceService::new_with_browser failed: {e:?}"))?;
        (svc, None)
    };

    #[cfg(target_os = "android")]
    let (service, android_browser) = {
        let bridge = android_browser_bridge::AndroidBrowserBridge::new();
        let adapter = Box::new(android_browser_bridge::AndroidSourceBrowserAdapter(
            bridge.clone(),
        ));
        let svc = SourceService::new_with_browser(
            support_dir.to_string_lossy().into_owned(),
            cache_dir.to_string_lossy().into_owned(),
            POLYFILLS_JS.to_string(),
            proxy_url.clone(),
            system_roots.clone(),
            adapter,
        )
        .map_err(|e| format!("SourceService::new_with_browser failed: {e:?}"))?;
        (svc, Some(bridge))
    };

    #[cfg(target_os = "ios")]
    let (service, android_browser) = {
        let svc = SourceService::new(
            support_dir.to_string_lossy().into_owned(),
            cache_dir.to_string_lossy().into_owned(),
            POLYFILLS_JS.to_string(),
            proxy_url.clone(),
            system_roots.clone(),
        )
        .map_err(|e| format!("SourceService::new failed: {e:?}"))?;
        (svc, None)
    };

    if let Ok(index_val) = serde_json::from_str::<serde_json::Value>(SOURCES_INDEX_JSON) {
        let scripts = EmbeddedBundledScripts;
        let park_root = support_dir.join("park");
        if let Err(e) = park_storage::plugins::upgrade_builtin(&park_root, &index_val, |name| {
            park_ffi::BundledScripts::asset(&scripts, name.to_string())
        }) {
            eprintln!("[boot] upgrade_builtin skipped: {e:?}");
        }
    }

    service
        .load_bundled_plugins(
            SOURCES_INDEX_JSON.to_string(),
            Box::new(EmbeddedBundledScripts),
            Request::new(),
        )
        .map_err(|e| format!("load_bundled_plugins failed: {e:?}"))?;

    let bundled_count = serde_json::from_str::<serde_json::Value>(SOURCES_INDEX_JSON)
        .ok()
        .and_then(|v| v["sources"].as_array().map(|a| a.len() as u64));

    let state = AppState::new(
        support_dir,
        cache_dir,
        proxy_url,
        system_roots,
        store,
        service,
        android_browser,
    );
    state.log_detail(
        "info",
        "app.started",
        None,
        None,
        None,
        None,
        bundled_count,
        None,
    );
    Ok(state)
}

fn spawn_background_workers(state: Arc<AppState>) {
    // Pre-warm plugin manifest cache in background so /api/v1/sources & "Add Subscription" respond instantly.
    {
        let warm_state = state.clone();
        crate::state::spawn_worker_thread("manifest-warm", move || {
            if let Ok(reg_str) = warm_state.service.plugin_registry(Request::new()) {
                if let Ok(reg) = serde_json::from_str::<serde_json::Value>(&reg_str) {
                    if let Some(rows) = reg["sources"].as_array() {
                        for row in rows {
                            if let Some(key) = row["key"].as_str() {
                                let _ = warm_state.manifest_value(key);
                            }
                        }
                    }
                }
            }
        });
    }

    // Background subscription scheduler (respects subscriptionsEnabled & incognito).
    {
        let sched_state = state.clone();
        crate::state::spawn_worker_thread("sub-scheduler", move || {
            std::thread::sleep(std::time::Duration::from_secs(15));
            loop {
                let (enabled, incognito) = sched_state
                    .settings
                    .read()
                    .ok()
                    .map(|s| {
                        (
                            s.get("subscriptionsEnabled")
                                .and_then(serde_json::Value::as_bool)
                                .unwrap_or(true),
                            s.get("incognito")
                                .and_then(serde_json::Value::as_bool)
                                .unwrap_or(false),
                        )
                    })
                    .unwrap_or((true, false));
                if enabled && !incognito {
                    if let Ok(raw) = sched_state.service.check_subscriptions(
                        sched_state.store.clone(),
                        false,
                        Request::new(),
                    ) {
                        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                            let checked = val["checked"].as_u64().unwrap_or(0);
                            let failed = val["failed"].as_u64().unwrap_or(0);
                            if failed > 0 {
                                sched_state.log_detail(
                                    "warn",
                                    "subscription.check",
                                    None,
                                    Some("PARTIAL_FAILED"),
                                    None,
                                    None,
                                    Some(failed),
                                    None,
                                );
                            }
                            if checked > 0 || failed > 0 {
                                sched_state.emit_event(
                                    "subscription.updated",
                                    serde_json::json!({ "checked": checked, "failed": failed }),
                                );
                            }
                        }
                    }
                }
                std::thread::sleep(std::time::Duration::from_secs(60));
            }
        });
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn run() {
    let args: Vec<String> = env::args().collect();
    let smoke_port: Option<u16> = args
        .windows(2)
        .find(|w| w[0] == "--smoke-port")
        .and_then(|w| w[1].parse().ok());

    let (support_dir, cache_dir) = resolve_data_dirs();
    let state = match init_core(support_dir, cache_dir) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[boot] {e}");
            std::process::exit(1);
        }
    };

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .thread_stack_size(8 * 1024 * 1024)
        .enable_all()
        .build()
        .expect("tokio runtime init failed");

    let bind_port: u16 = smoke_port
        .or_else(|| env::var("PULPPARK_BIND_PORT").ok().and_then(|s| s.parse().ok()))
        .or_else(|| env::var("HENTAIPARK_BIND_PORT").ok().and_then(|s| s.parse().ok()))
        .unwrap_or(0);
    let bind_addr = SocketAddr::from(([127, 0, 0, 1], bind_port));
    let listener = runtime
        .block_on(TcpListener::bind(bind_addr))
        .expect("bind loopback port failed");
    let local_addr = listener.local_addr().expect("local_addr failed");
    state
        .loopback_port
        .store(local_addr.port(), std::sync::atomic::Ordering::Relaxed);

    let router = build_router(state.clone());

    if smoke_port.is_some() {
        // Headless API + SPA server mode for automated verification
        println!("READY http://{}/", local_addr);
        let _ = runtime.block_on(async move { axum::serve(listener, router).await });
        return;
    }

    #[cfg(target_os = "windows")]
    if let Err(kind) = webview2_check::check_runtime() {
        state.log_detail(
            "error",
            "webview2.missing",
            None,
            Some("CONFIG"),
            None,
            None,
            None,
            Some("INITIALIZATION_FAILURE"),
        );
        webview2_check::notify_missing_or_failed(&state.support_dir, kind);
        drop(runtime);
        std::process::exit(1);
    }

    runtime.spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    spawn_background_workers(state.clone());

    let app_url = format!("http://{}/", local_addr);
    let state_for_setup = state.clone();

    let run_result = tauri::Builder::default()
        .setup(move |app| {
            if let Ok(mut guard) = state_for_setup.tauri_handle.write() {
                *guard = Some(app.handle().clone());
            }
            let parsed = url::Url::parse(&app_url)?;
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed))
                .title("PulpPark")
                .inner_size(1440.0, 900.0)
                .min_inner_size(380.0, 600.0)
                .decorations(false)
                .resizable(true)
                .center()
                .focused(true)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!());

    if let Err(err) = run_result {
        eprintln!("[boot] PulpPark Tauri runtime error: {err}");
        state.log_detail(
            "error",
            "webview2.init_failed",
            None,
            Some("CONFIG"),
            None,
            None,
            None,
            Some("INITIALIZATION_FAILURE"),
        );
        #[cfg(target_os = "windows")]
        {
            let kind = match webview2_check::check_runtime() {
                Err(k) => k,
                Ok(_) => webview2_check::WebView2Error::InitFailed,
            };
            webview2_check::notify_missing_or_failed(&state.support_dir, kind);
        }
        drop(runtime);
        std::process::exit(1);
    }

    drop(runtime);
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder_res = tauri::Builder::default()
        .setup(|app| {
            let support_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| env::temp_dir().join("pulp-park-data"))
                .join("support");
            let cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| env::temp_dir().join("pulp-park-cache"))
                .join("cache");

            let state = init_core(support_dir, cache_dir)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            if let Ok(mut guard) = state.tauri_handle.write() {
                *guard = Some(app.handle().clone());
            }

            let std_listener = std::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))?;
            std_listener.set_nonblocking(true)?;
            let local_addr = std_listener.local_addr()?;
            state
                .loopback_port
                .store(local_addr.port(), std::sync::atomic::Ordering::Relaxed);
            if let Some(bridge) = state.android_browser.as_ref() {
                let mut handshake_dirs: Vec<&std::path::Path> =
                    vec![state.cache_dir.as_path(), state.support_dir.as_path()];
                if let Some(parent) = state.cache_dir.parent() {
                    handshake_dirs.push(parent);
                }
                bridge.write_handshake_files(&handshake_dirs, local_addr.port());
            }

            let router = build_router(state.clone());
            crate::state::spawn_worker_thread("mobile-http", move || {
                let rt = tokio::runtime::Builder::new_multi_thread()
                    .thread_stack_size(8 * 1024 * 1024)
                    .enable_all()
                    .build()
                    .expect("mobile tokio runtime");
                rt.block_on(async move {
                    if let Ok(listener) = TcpListener::from_std(std_listener) {
                        let _ = axum::serve(listener, router).await;
                    }
                });
            });

            spawn_background_workers(state);

            let app_url = format!("http://{}/", local_addr);
            let parsed = url::Url::parse(&app_url)?;
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed)).build()?;
            Ok(())
        })
        .run(tauri::generate_context!());
    if let Err(e) = builder_res {
        eprintln!("[boot] mobile runtime error: {e}");
    }
}
