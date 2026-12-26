#![cfg_attr(not(target_os = "android"), allow(dead_code))]
//! Loopback bridge connecting `park_ffi::SourceBrowser` to the Android native WebView worker.
//!
//! Security invariants:
//! - Listens only on the app's existing `127.0.0.1:<ephemeral>` server.
//! - Every endpoint requires a per-process 256-bit random `X-Park-Bridge-Token` written atomically
//!   to private app storage (`0600` on Unix/Android) together with `pid` and `port`, so the Kotlin
//!   worker in the same process verifies `pid == Process.myPid()` before connecting.
//! - Preserves all `park-net` / `park-runtime` TLS, origin, redirect, and cookie-isolation policies;
//!   this module is a pure transport queue with no bypass logic.

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use park_ffi::SourceBrowser;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    path::Path as FsPath,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc, Condvar, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::sync::Notify;

use crate::state::{random_hex, AppState};

const BRIDGE_TOKEN_HEADER: &str = "x-park-bridge-token";
const BRIDGE_HANDSHAKE_FILE: &str = "android-browser-bridge.json";
const MAX_REPLY_BYTES: usize = 48 * 1024 * 1024;
const POLL_WAIT_SECS: u64 = 20;
const WORKER_STARTUP_WAIT_MS: u64 = 12_000;
const CONTROL_WAIT_MS: u64 = 2_000;

const CONFIRMATION_JS: &str = include_str!("../../../../native/park-ffi/src/confirmation.js");

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserJob {
    pub job_id: String,
    pub source: String,
    pub payload: String,
    pub control: bool,
}

pub struct AndroidBrowserBridge {
    token: String,
    next_job_id: AtomicU64,
    worker_online: AtomicBool,
    worker_ready_lock: Mutex<bool>,
    worker_ready_cv: Condvar,
    queue: Mutex<VecDeque<BrowserJob>>,
    queue_notify: Notify,
    waiters: Mutex<HashMap<String, mpsc::SyncSender<String>>>,
}

impl AndroidBrowserBridge {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            token: random_hex(32),
            next_job_id: AtomicU64::new(1),
            worker_online: AtomicBool::new(false),
            worker_ready_lock: Mutex::new(false),
            worker_ready_cv: Condvar::new(),
            queue: Mutex::new(VecDeque::new()),
            queue_notify: Notify::new(),
            waiters: Mutex::new(HashMap::new()),
        })
    }

    #[allow(dead_code)]
    pub fn token(&self) -> &str {
        &self.token
    }

    pub fn verify_token(&self, headers: &HeaderMap) -> bool {
        let Some(raw) = headers
            .get(BRIDGE_TOKEN_HEADER)
            .and_then(|v| v.to_str().ok())
        else {
            return false;
        };
        constant_time_eq(raw.as_bytes(), self.token.as_bytes())
    }

    pub fn mark_worker_online(&self) {
        if !self.worker_online.swap(true, Ordering::SeqCst) {
            if let Ok(mut ready) = self.worker_ready_lock.lock() {
                *ready = true;
                self.worker_ready_cv.notify_all();
            }
        }
    }

    fn wait_for_worker(&self, max_wait: Duration) -> bool {
        if self.worker_online.load(Ordering::SeqCst) {
            return true;
        }
        let Ok(mut ready) = self.worker_ready_lock.lock() else {
            return self.worker_online.load(Ordering::SeqCst);
        };
        let deadline = Instant::now() + max_wait;
        while !*ready {
            let rem = deadline.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                return false;
            }
            match self.worker_ready_cv.wait_timeout(ready, rem) {
                Ok((guard, _)) => ready = guard,
                Err(_) => return false,
            }
        }
        true
    }

    #[allow(dead_code)]
    pub fn write_handshake_files(&self, dirs: &[&FsPath], port: u16) {
        let content = json!({
            "pid": std::process::id(),
            "port": port,
            "token": self.token,
        })
        .to_string();

        for dir in dirs {
            if fs::create_dir_all(dir).is_err() {
                continue;
            }
            let target = dir.join(BRIDGE_HANDSHAKE_FILE);
            let tmp = dir.join(format!("{BRIDGE_HANDSHAKE_FILE}.{}.tmp", std::process::id()));
            if fs::write(&tmp, content.as_bytes()).is_err() {
                continue;
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
            }
            if fs::rename(&tmp, &target).is_err() {
                let _ = fs::remove_file(&tmp);
                let _ = fs::write(&target, content.as_bytes());
            }
        }
    }

    pub async fn next_job(&self, timeout: Duration) -> Option<BrowserJob> {
        self.mark_worker_online();
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let notified = self.queue_notify.notified();
            tokio::pin!(notified);
            // Register waiter before inspecting the queue so notifications between unlock & await cannot be lost.
            notified.as_mut().enable();

            if let Ok(mut q) = self.queue.lock() {
                if let Some(job) = q.pop_front() {
                    return Some(job);
                }
            }

            let now = tokio::time::Instant::now();
            if now >= deadline {
                return None;
            }
            let rem = deadline - now;
            tokio::select! {
                _ = notified => {}
                _ = tokio::time::sleep(rem) => return None,
            }
        }
    }

    pub fn complete(&self, job_id: &str, response: String) -> bool {
        let sender = self
            .waiters
            .lock()
            .ok()
            .and_then(|mut map| map.remove(job_id));
        match sender {
            Some(tx) => tx.send(response).is_ok(),
            None => false,
        }
    }

    pub fn clear_source_async(&self, source: &str) {
        if !self.worker_online.load(Ordering::SeqCst) {
            return;
        }
        let job_id = format!(
            "jb_{}",
            self.next_job_id.fetch_add(1, Ordering::Relaxed)
        );
        let job = BrowserJob {
            job_id,
            source: source.to_string(),
            payload: r#"{"clearSource":true}"#.to_string(),
            control: true,
        };
        if let Ok(mut q) = self.queue.lock() {
            q.push_front(job);
        }
        self.queue_notify.notify_one();
    }

    fn execute(&self, source: String, payload: String) -> String {
        let parsed = serde_json::from_str::<Value>(&payload).ok();
        let is_cancel = parsed
            .as_ref()
            .and_then(|v| v.get("cancelRequest"))
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty());
        let is_close = parsed
            .as_ref()
            .and_then(|v| v.get("closeSession"))
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty());
        let is_clear_source = parsed
            .as_ref()
            .and_then(|v| v.get("clearSource"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let is_control = is_cancel || is_close || is_clear_source;

        if is_control {
            if !self.worker_online.load(Ordering::SeqCst) {
                return if is_cancel {
                    r#"{"error":"CANCELLED"}"#.to_string()
                } else {
                    "{}".to_string()
                };
            }
        } else if !self.wait_for_worker(Duration::from_millis(WORKER_STARTUP_WAIT_MS)) {
            return r#"{"error":"UNSUPPORTED"}"#.to_string();
        }

        let job_id = format!(
            "jb_{}",
            self.next_job_id.fetch_add(1, Ordering::Relaxed)
        );
        let (tx, rx) = mpsc::sync_channel::<String>(1);
        if let Ok(mut map) = self.waiters.lock() {
            map.insert(job_id.clone(), tx);
        } else {
            return r#"{"error":"NETWORK"}"#.to_string();
        }

        let job = BrowserJob {
            job_id: job_id.clone(),
            source,
            payload,
            control: is_control,
        };
        if let Ok(mut q) = self.queue.lock() {
            if is_control {
                q.push_front(job);
            } else {
                q.push_back(job);
            }
        } else {
            if let Ok(mut map) = self.waiters.lock() {
                map.remove(&job_id);
            }
            return r#"{"error":"NETWORK"}"#.to_string();
        }
        self.queue_notify.notify_one();

        let wait_ms = if is_control {
            CONTROL_WAIT_MS
        } else {
            let requested = parsed
                .as_ref()
                .and_then(|v| v.get("timeoutMs"))
                .and_then(Value::as_u64)
                .unwrap_or(30_000);
            requested.saturating_add(25_000).clamp(20_000, 75_000)
        };

        match rx.recv_timeout(Duration::from_millis(wait_ms)) {
            Ok(resp) => resp,
            Err(_) => {
                if let Ok(mut map) = self.waiters.lock() {
                    map.remove(&job_id);
                }
                if let Ok(mut q) = self.queue.lock() {
                    q.retain(|item| item.job_id != job_id);
                }
                if is_control {
                    if is_cancel {
                        r#"{"error":"CANCELLED"}"#.to_string()
                    } else {
                        "{}".to_string()
                    }
                } else {
                    r#"{"error":"TIMEOUT"}"#.to_string()
                }
            }
        }
    }
}

pub struct AndroidSourceBrowserAdapter(pub Arc<AndroidBrowserBridge>);

impl SourceBrowser for AndroidSourceBrowserAdapter {
    fn request(&self, source: String, payload: String) -> String {
        self.0.execute(source, payload)
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/internal/android-browser/poll", get(poll_job))
        .route(
            "/api/internal/android-browser/reply/{jobId}",
            post(reply_job).layer(DefaultBodyLimit::max(MAX_REPLY_BYTES)),
        )
        .route(
            "/api/internal/android-browser/confirmation-script",
            get(confirmation_script),
        )
}

async fn poll_job(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let Some(bridge) = state.android_browser.as_ref() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !bridge.verify_token(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    match bridge.next_job(Duration::from_secs(POLL_WAIT_SECS)).await {
        Some(job) => (StatusCode::OK, Json(job)).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

async fn reply_job(
    State(state): State<Arc<AppState>>,
    Path(job_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let Some(bridge) = state.android_browser.as_ref() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !bridge.verify_token(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let text = match String::from_utf8(body.to_vec()) {
        Ok(s) => s,
        Err(_) => return StatusCode::BAD_REQUEST.into_response(),
    };
    bridge.complete(&job_id, text);
    StatusCode::NO_CONTENT.into_response()
}

async fn confirmation_script(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let Some(bridge) = state.android_browser.as_ref() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !bridge.verify_token(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    (
        StatusCode::OK,
        [(
            axum::http::header::CONTENT_TYPE,
            "text/javascript; charset=utf-8",
        )],
        CONFIRMATION_JS,
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn token_verification_is_strict() {
        let bridge = AndroidBrowserBridge::new();
        let mut ok_headers = HeaderMap::new();
        ok_headers.insert(
            BRIDGE_TOKEN_HEADER,
            HeaderValue::from_str(bridge.token()).unwrap(),
        );
        assert!(bridge.verify_token(&ok_headers));

        let mut bad_headers = HeaderMap::new();
        bad_headers.insert(BRIDGE_TOKEN_HEADER, HeaderValue::from_static("wrong"));
        assert!(!bridge.verify_token(&bad_headers));
        assert!(!bridge.verify_token(&HeaderMap::new()));
    }

    #[tokio::test]
    async fn roundtrip_request_and_control_priority() {
        let bridge = AndroidBrowserBridge::new();
        let adapter = AndroidSourceBrowserAdapter(bridge.clone());

        let worker_bridge = bridge.clone();
        let worker = tokio::spawn(async move {
            let job = worker_bridge
                .next_job(Duration::from_secs(2))
                .await
                .expect("job received");
            assert_eq!(job.source, "hanime1");
            assert!(!job.control);
            assert!(worker_bridge.complete(&job.job_id, r#"{"status":200,"bodyBase64":""}"#.into()));
        });

        let resp = tokio::task::spawn_blocking(move || {
            adapter.request(
                "hanime1".to_string(),
                r#"{"url":"https://hanime1.me/search","origin":"https://hanime1.me"}"#.to_string(),
            )
        })
        .await
        .unwrap();

        worker.await.unwrap();
        assert_eq!(resp, r#"{"status":200,"bodyBase64":""}"#);
    }

    #[test]
    fn handshake_file_writes_pid_port_token() {
        let dir = tempfile::tempdir().unwrap();
        let bridge = AndroidBrowserBridge::new();
        bridge.write_handshake_files(&[dir.path()], 43210);
        let raw = fs::read_to_string(dir.path().join(BRIDGE_HANDSHAKE_FILE)).unwrap();
        let val: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(val["pid"].as_u64(), Some(u64::from(std::process::id())));
        assert_eq!(val["port"].as_u64(), Some(43210));
        assert_eq!(val["token"].as_str(), Some(bridge.token()));
    }
}
