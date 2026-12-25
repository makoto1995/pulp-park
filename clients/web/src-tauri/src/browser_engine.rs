//! Native Rust CDP `SourceBrowser` implementation for HentaiPark Tauri desktop.
//!
//! Launches a single lazily-initialized system Edge/Chrome `--headless=new` process
//! bound to a Windows Job Object (`KILL_ON_JOB_CLOSE`), multiplexing per-source isolated
//! incognito `BrowserContext`s over one browser-level CDP WebSocket.
//!
//! Security & compliance invariants:
//! - Preserves full TLS certificate verification (never passes `--ignore-certificate-errors`).
//! - Enforces public-HTTPS and plugin `domains` / `documentDomains` boundaries on every
//!   navigation and redirect hop via CDP `Fetch` interception.
//! - Isolates cookies per `(source, mediaSession)` and keeps `credentials: "omit"` requests
//!   in separate anonymous contexts with zero site cookies.
//! - Never solves, clicks through, waits out, or bypasses CAPTCHA / Cloudflare Turnstile /
//!   anti-bot challenges; returns them immediately with `confirmationRequired: true` so the
//!   app surfaces manual verification cleanly.

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use futures_util::{SinkExt, StreamExt};
use park_ffi::SourceBrowser;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex as StdMutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{mpsc, oneshot, Mutex as TokioMutex, Semaphore};
use tokio_tungstenite::{connect_async, tungstenite::Message};
use tokio_util::sync::CancellationToken;
use url::Url;

#[cfg(windows)]
use std::os::windows::{io::AsRawHandle, process::CommandExt};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

const CONFIRMATION_JS: &str = include_str!("../../../../native/park-ffi/src/confirmation.js");
const DEFAULT_MAX_BYTES: usize = 16 * 1024 * 1024;
const MAX_CONCURRENT_PAGES: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct ContextKey {
    source: String,
    session: Option<String>,
}

#[derive(Clone, Debug)]
struct CdpEvent {
    method: String,
    params: Value,
}

#[cfg(windows)]
struct WinJob(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for WinJob {}
#[cfg(windows)]
unsafe impl Sync for WinJob {}

#[cfg(windows)]
impl Drop for WinJob {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.0);
            }
        }
    }
}

#[cfg(windows)]
fn attach_kill_on_close_job(child: &Child) -> Option<WinJob> {
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK,
    };
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return None;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            | JOB_OBJECT_LIMIT_BREAKAWAY_OK
            | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
        let ok = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 {
            windows_sys::Win32::Foundation::CloseHandle(job);
            return None;
        }
        let assigned = AssignProcessToJobObject(job, child.as_raw_handle() as _);
        if assigned == 0 {
            windows_sys::Win32::Foundation::CloseHandle(job);
            return None;
        }
        Some(WinJob(job))
    }
}

struct BrowserProc {
    cdp: Arc<CdpClient>,
    default_ua: String,
    active_proxy: String,
    child: StdMutex<Option<Child>>,
    user_data_dir: PathBuf,
    #[cfg(windows)]
    _job: Option<WinJob>,
}

impl BrowserProc {
    fn is_alive(&self) -> bool {
        if !self.cdp.alive.load(Ordering::Relaxed) {
            return false;
        }
        if let Ok(mut guard) = self.child.lock() {
            if let Some(child) = guard.as_mut() {
                return matches!(child.try_wait(), Ok(None));
            }
        }
        false
    }
}

impl Drop for BrowserProc {
    fn drop(&mut self) {
        self.cdp.alive.store(false, Ordering::Relaxed);
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        let _ = fs::remove_dir_all(&self.user_data_dir);
    }
}

struct CdpClient {
    tx: mpsc::UnboundedSender<String>,
    next_id: AtomicU64,
    pending: StdMutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    sessions: StdMutex<HashMap<String, mpsc::UnboundedSender<CdpEvent>>>,
    alive: AtomicBool,
}

impl CdpClient {
    async fn connect(ws_url: &str) -> Result<Arc<Self>, String> {
        let (ws_stream, _) = connect_async(ws_url)
            .await
            .map_err(|e| format!("cdp ws connect failed: {e}"))?;
        let (mut write, mut read) = ws_stream.split();
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();

        let client = Arc::new(Self {
            tx,
            next_id: AtomicU64::new(1),
            pending: StdMutex::new(HashMap::new()),
            sessions: StdMutex::new(HashMap::new()),
            alive: AtomicBool::new(true),
        });

        let client_w = client.clone();
        tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                if write.send(Message::Text(msg.into())).await.is_err() {
                    break;
                }
            }
            client_w.alive.store(false, Ordering::Relaxed);
        });

        let client_r = client.clone();
        tokio::spawn(async move {
            while let Some(frame) = read.next().await {
                let text = match frame {
                    Ok(Message::Text(t)) => t.to_string(),
                    Ok(Message::Close(_)) | Err(_) => break,
                    Ok(_) => continue,
                };
                let Ok(val) = serde_json::from_str::<Value>(&text) else {
                    continue;
                };
                if let Some(id) = val.get("id").and_then(Value::as_u64) {
                    let tx = client_r.pending.lock().ok().and_then(|mut m| m.remove(&id));
                    if let Some(tx) = tx {
                        if let Some(err) = val.get("error") {
                            let msg = err["message"]
                                .as_str()
                                .unwrap_or("cdp error")
                                .to_string();
                            let _ = tx.send(Err(msg));
                        } else {
                            let _ = tx.send(Ok(val.get("result").cloned().unwrap_or(json!({}))));
                        }
                    }
                } else if let Some(method) = val.get("method").and_then(Value::as_str) {
                    if let Some(sid) = val.get("sessionId").and_then(Value::as_str) {
                        let sender = client_r
                            .sessions
                            .lock()
                            .ok()
                            .and_then(|m| m.get(sid).cloned());
                        if let Some(sender) = sender {
                            let _ = sender.send(CdpEvent {
                                method: method.to_string(),
                                params: val.get("params").cloned().unwrap_or(json!({})),
                            });
                        }
                    }
                }
            }
            client_r.alive.store(false, Ordering::Relaxed);
            if let Ok(mut pending) = client_r.pending.lock() {
                for (_, tx) in pending.drain() {
                    let _ = tx.send(Err("cdp connection closed".to_string()));
                }
            }
            if let Ok(mut sessions) = client_r.sessions.lock() {
                sessions.clear();
            }
        });

        Ok(client)
    }

    fn register_session(&self, session_id: &str) -> mpsc::UnboundedReceiver<CdpEvent> {
        let (tx, rx) = mpsc::unbounded_channel();
        if let Ok(mut map) = self.sessions.lock() {
            map.insert(session_id.to_string(), tx);
        }
        rx
    }

    fn unregister_session(&self, session_id: &str) {
        if let Ok(mut map) = self.sessions.lock() {
            map.remove(session_id);
        }
    }

    async fn send(
        &self,
        session_id: Option<&str>,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        if !self.alive.load(Ordering::Relaxed) {
            return Err("cdp disconnected".to_string());
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        if let Ok(mut map) = self.pending.lock() {
            map.insert(id, tx);
        }
        let mut msg = json!({
            "id": id,
            "method": method,
            "params": params,
        });
        if let Some(sid) = session_id {
            msg["sessionId"] = Value::String(sid.to_string());
        }
        if self.tx.send(msg.to_string()).is_err() {
            if let Ok(mut map) = self.pending.lock() {
                map.remove(&id);
            }
            return Err("cdp write closed".to_string());
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("cdp response channel closed".to_string()),
            Err(_) => {
                if let Ok(mut map) = self.pending.lock() {
                    map.remove(&id);
                }
                Err(format!("cdp command timeout: {method}"))
            }
        }
    }
}

fn find_browser_executables() -> Vec<PathBuf> {
    let mut candidates = Vec::<PathBuf>::new();
    for var in [
        "PULPPARK_BROWSER_PATH",
        "HENTAIPARK_BROWSER_PATH",
        "CHROME_EXECUTABLE_PATH",
        "PLAYWRIGHT_EXECUTABLE_PATH",
    ] {
        if let Ok(raw) = env::var(var) {
            let p = PathBuf::from(raw.trim());
            if p.is_file() {
                candidates.push(p);
            }
        }
    }
    #[cfg(windows)]
    {
        let pf = env::var_os("ProgramFiles").map(PathBuf::from);
        let pf86 = env::var_os("ProgramFiles(x86)").map(PathBuf::from);
        let local = env::var_os("LOCALAPPDATA").map(PathBuf::from);
        for root in [&pf86, &pf, &local].into_iter().flatten() {
            let app_dir = root.join("Microsoft").join("Edge").join("Application");
            candidates.push(app_dir.join("msedge.exe"));
            // Staged background Edge update binary fallback if primary msedge.exe exits early.
            candidates.push(app_dir.join("new_msedge.exe"));
        }
        for root in [&pf, &pf86, &local].into_iter().flatten() {
            candidates.push(
                root.join("Google")
                    .join("Chrome")
                    .join("Application")
                    .join("chrome.exe"),
            );
        }
        for root in [&pf, &pf86, &local].into_iter().flatten() {
            candidates.push(
                root.join("BraveSoftware")
                    .join("Brave-Browser")
                    .join("Application")
                    .join("brave.exe"),
            );
        }
        if let Some(root) = &local {
            candidates.push(
                root.join("Chromium")
                    .join("Application")
                    .join("chrome.exe"),
            );
        }
    }
    #[cfg(not(windows))]
    {
        for p in [
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/usr/bin/microsoft-edge",
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ] {
            candidates.push(PathBuf::from(p));
        }
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for p in candidates {
        if p.is_file() && seen.insert(p.clone()) {
            out.push(p);
        }
    }
    out
}

/// Strip inherited Chromium/Edge/WebView2/Electron environment variables so launching
/// PulpPark directly from a browser Downloads bar (e.g. Edge) cannot poison child headless Chromium.
fn apply_clean_browser_env(cmd: &mut Command) {
    #[cfg(windows)]
    {
        cmd.env_clear();
        const SAFE_KEYS: &[&str] = &[
            "SystemRoot",
            "WINDIR",
            "SystemDrive",
            "TEMP",
            "TMP",
            "LOCALAPPDATA",
            "APPDATA",
            "USERPROFILE",
            "HOMEPATH",
            "HOMEDRIVE",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramW6432",
            "ProgramData",
            "CommonProgramFiles",
            "CommonProgramFiles(x86)",
            "PUBLIC",
            "ALLUSERSPROFILE",
            "ComSpec",
            "OS",
            "PROCESSOR_ARCHITECTURE",
            "PROCESSOR_ARCHITEW6432",
            "NUMBER_OF_PROCESSORS",
            "COMPUTERNAME",
            "USERNAME",
            "USERDOMAIN",
            "USERDNSDOMAIN",
            "LOGONSERVER",
            "SESSIONNAME",
            "PATHEXT",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "NO_PROXY",
            "http_proxy",
            "https_proxy",
            "all_proxy",
            "no_proxy",
        ];
        for key in SAFE_KEYS {
            if let Some(val) = env::var_os(key) {
                cmd.env(key, val);
            }
        }
        if let Some(raw_path) = env::var_os("PATH") {
            let cleaned: Vec<PathBuf> = env::split_paths(&raw_path)
                .filter(|dir| {
                    let lower = dir.to_string_lossy().to_ascii_lowercase();
                    !lower.contains("\\microsoft\\edge\\application")
                        && !lower.contains("\\microsoft\\edgewebview\\application")
                        && !lower.contains("\\google\\chrome\\application")
                })
                .collect();
            if let Ok(joined) = env::join_paths(cleaned) {
                cmd.env("PATH", joined);
            }
        }
    }
    #[cfg(not(windows))]
    {
        for (k, _) in env::vars_os() {
            let upper = k.to_string_lossy().to_ascii_uppercase();
            if upper.starts_with("CHROME_")
                || upper.starts_with("EDGE_")
                || upper.starts_with("MSEDGE_")
                || upper.starts_with("CHROMIUM_")
                || upper.starts_with("ELECTRON_")
                || upper.starts_with("MOJO_")
                || upper.starts_with("WEBVIEW2_")
            {
                cmd.env_remove(&k);
            }
        }
    }
}

fn cleanup_stale_profiles(cache_dir: &Path) {
    let Ok(entries) = fs::read_dir(cache_dir) else {
        return;
    };
    let my_prefix = format!("cdp-profile-{}-", std::process::id());
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if !name_str.starts_with("cdp-profile-") || name_str.starts_with(&my_prefix) {
            continue;
        }
        let stale = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .is_none_or(|age| age > Duration::from_secs(600));
        if stale {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

fn clean_headless_ua(raw: &str) -> String {
    raw.replace("HeadlessChrome/", "Chrome/")
        .replace("HeadlessEdg/", "Edg/")
}

fn err_json(code: &str) -> String {
    json!({ "error": code }).to_string()
}

struct BrowserManager {
    cache_dir: PathBuf,
    proxy_url: String,
    proc_slot: TokioMutex<Option<Arc<BrowserProc>>>,
    contexts: TokioMutex<HashMap<ContextKey, String>>,
    source_locks: TokioMutex<HashMap<ContextKey, Arc<TokioMutex<()>>>>,
    in_flight: StdMutex<HashMap<String, CancellationToken>>,
    slots: Arc<Semaphore>,
}

impl BrowserManager {
    fn new(cache_dir: PathBuf, proxy_url: String) -> Self {
        cleanup_stale_profiles(&cache_dir);
        Self {
            cache_dir,
            proxy_url,
            proc_slot: TokioMutex::new(None),
            contexts: TokioMutex::new(HashMap::new()),
            source_locks: TokioMutex::new(HashMap::new()),
            in_flight: StdMutex::new(HashMap::new()),
            slots: Arc::new(Semaphore::new(MAX_CONCURRENT_PAGES)),
        }
    }

    async fn spawn_browser_candidate(
        &self,
        exe: &Path,
        live_proxy: &str,
        attempt_idx: usize,
    ) -> Result<Arc<BrowserProc>, &'static str> {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let user_data_dir = self.cache_dir.join(format!(
            "cdp-profile-{}-{}-{}",
            std::process::id(),
            ts,
            attempt_idx
        ));
        let _ = fs::create_dir_all(&user_data_dir);

        let build_cmd = |extra_flags: u32| {
            let mut cmd = Command::new(exe);
            apply_clean_browser_env(&mut cmd);
            cmd.current_dir(&user_data_dir)
                .arg("--headless=new")
                .arg("--remote-debugging-port=0")
                .arg("--remote-debugging-address=127.0.0.1")
                .arg(format!("--user-data-dir={}", user_data_dir.display()))
                .arg("--enable-logging=stderr")
                .arg("--no-first-run")
                .arg("--no-default-browser-check")
                .arg("--disable-background-mode")
                .arg("--no-service-autorun")
                .arg("--disable-extensions")
                .arg("--disable-background-networking")
                .arg("--disable-sync")
                .arg("--disable-translate")
                .arg("--disable-component-update")
                .arg("--disable-gpu")
                .arg("--mute-audio")
                .arg("--disable-blink-features=AutomationControlled")
                .arg("--disable-features=msSmartScreenProtection,msEdgeLockScreen,msEdgeOnRamp,msWebOOUI,msPdfOOUI")
                .arg("--disable-client-side-phishing-detection")
                .arg("--safebrowsing-disable-auto-update")
                .arg("--window-size=1280,800")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped());
            if !live_proxy.is_empty() {
                cmd.arg(format!("--proxy-server={live_proxy}"));
            }
            #[cfg(windows)]
            {
                cmd.creation_flags(CREATE_NO_WINDOW | extra_flags);
            }
            #[cfg(not(windows))]
            {
                let _ = extra_flags;
            }
            cmd
        };

        #[cfg(windows)]
        let mut child = match build_cmd(CREATE_BREAKAWAY_FROM_JOB).spawn() {
            Ok(c) => c,
            Err(_) => build_cmd(0).spawn().map_err(|_| "UNSUPPORTED")?,
        };
        #[cfg(not(windows))]
        let mut child = build_cmd(0).spawn().map_err(|_| "UNSUPPORTED")?;

        #[cfg(windows)]
        let job = attach_kill_on_close_job(&child);

        let stderr = child.stderr.take().ok_or("NETWORK")?;
        let (ws_tx, mut ws_rx) = oneshot::channel::<String>();
        std::thread::spawn(move || {
            let mut tx = Some(ws_tx);
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                if let Some(idx) = line.find("ws://127.0.0.1:") {
                    let ws = line[idx..].trim().to_string();
                    if let Some(sender) = tx.take() {
                        let _ = sender.send(ws);
                    }
                }
            }
        });

        // Wait for either stderr DevTools banner OR `<user_data_dir>/DevToolsActivePort` file.
        let active_port_file = user_data_dir.join("DevToolsActivePort");
        let start_deadline = Instant::now() + Duration::from_secs(20);
        let mut ws_open = true;
        let ws_url = loop {
            if let Ok(raw) = fs::read_to_string(&active_port_file) {
                let mut lines = raw.lines().map(str::trim).filter(|s| !s.is_empty());
                if let (Some(port), Some(path)) = (lines.next(), lines.next()) {
                    if port.chars().all(|c| c.is_ascii_digit()) && path.starts_with('/') {
                        break Some(format!("ws://127.0.0.1:{port}{path}"));
                    }
                }
            }
            if matches!(child.try_wait(), Ok(Some(_))) {
                break None;
            }
            let rem = start_deadline.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                break None;
            }
            tokio::select! {
                res = &mut ws_rx, if ws_open => {
                    ws_open = false;
                    if let Ok(url) = res {
                        break Some(url);
                    }
                }
                _ = tokio::time::sleep(rem.min(Duration::from_millis(100))) => {}
            }
        };
        let Some(ws_url) = ws_url else {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_dir_all(&user_data_dir);
            return Err("NETWORK");
        };

        let cdp = match CdpClient::connect(&ws_url).await {
            Ok(c) => c,
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = fs::remove_dir_all(&user_data_dir);
                return Err("NETWORK");
            }
        };

        let version = cdp
            .send(None, "Browser.getVersion", json!({}), Duration::from_secs(5))
            .await
            .unwrap_or_else(|_| json!({}));
        let raw_ua = version["userAgent"]
            .as_str()
            .unwrap_or("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36");
        let default_ua = clean_headless_ua(raw_ua);

        Ok(Arc::new(BrowserProc {
            cdp,
            default_ua,
            active_proxy: live_proxy.to_string(),
            child: StdMutex::new(Some(child)),
            user_data_dir,
            #[cfg(windows)]
            _job: job,
        }))
    }

    async fn ensure_browser(&self) -> Result<Arc<BrowserProc>, &'static str> {
        let live_proxy = {
            let detected = crate::proxy::detect_system_http_proxy();
            if detected.is_empty() {
                self.proxy_url.clone()
            } else {
                detected
            }
        };
        let mut guard = self.proc_slot.lock().await;
        if let Some(existing) = guard.as_ref() {
            if existing.is_alive() && existing.active_proxy == live_proxy {
                return Ok(existing.clone());
            }
        }
        // Drop old browser proc before spawning a fresh one, and clear stale context handles.
        *guard = None;
        self.contexts.lock().await.clear();

        let executables = find_browser_executables();
        if executables.is_empty() {
            return Err("UNSUPPORTED");
        }
        let mut last_err = "NETWORK";
        for (idx, exe) in executables.iter().enumerate() {
            match self.spawn_browser_candidate(exe, &live_proxy, idx).await {
                Ok(proc) => {
                    *guard = Some(proc.clone());
                    return Ok(proc);
                }
                Err(code) => {
                    last_err = code;
                }
            }
        }
        Err(last_err)
    }

    async fn get_or_create_context(
        &self,
        proc: &BrowserProc,
        key: &ContextKey,
        reset: bool,
    ) -> Result<String, &'static str> {
        let mut contexts = self.contexts.lock().await;
        if reset {
            if let Some(old_id) = contexts.remove(key) {
                let _ = proc
                    .cdp
                    .send(
                        None,
                        "Target.disposeBrowserContext",
                        json!({ "browserContextId": old_id }),
                        Duration::from_secs(3),
                    )
                    .await;
            }
        }
        if let Some(existing) = contexts.get(key) {
            return Ok(existing.clone());
        }
        let mut params = json!({ "disposeOnDetach": false });
        if !proc.active_proxy.is_empty() {
            params["proxyServer"] = Value::String(proc.active_proxy.clone());
        }
        let created = proc
            .cdp
            .send(
                None,
                "Target.createBrowserContext",
                params,
                Duration::from_secs(5),
            )
            .await
            .map_err(|_| "NETWORK")?;
        let ctx_id = created["browserContextId"]
            .as_str()
            .ok_or("NETWORK")?
            .to_string();
        contexts.insert(key.clone(), ctx_id.clone());
        Ok(ctx_id)
    }

    async fn close_sessions(&self, source: &str, session: &str) {
        let proc = {
            let guard = self.proc_slot.lock().await;
            guard.clone()
        };
        let to_dispose: Vec<String> = {
            let mut contexts = self.contexts.lock().await;
            let keys: Vec<ContextKey> = contexts
                .keys()
                .filter(|k| {
                    k.source == source
                        && (session.is_empty() || k.session.as_deref() == Some(session))
                })
                .cloned()
                .collect();
            keys.into_iter()
                .filter_map(|k| contexts.remove(&k))
                .collect()
        };
        if let Some(proc) = proc {
            for ctx_id in to_dispose {
                let _ = proc
                    .cdp
                    .send(
                        None,
                        "Target.disposeBrowserContext",
                        json!({ "browserContextId": ctx_id }),
                        Duration::from_secs(3),
                    )
                    .await;
            }
        }
    }

    async fn lock_for(&self, key: &ContextKey) -> Arc<TokioMutex<()>> {
        let mut map = self.source_locks.lock().await;
        map.entry(key.clone())
            .or_insert_with(|| Arc::new(TokioMutex::new(())))
            .clone()
    }

    fn cancel_request(&self, id: &str) {
        if let Ok(map) = self.in_flight.lock() {
            if let Some(token) = map.get(id) {
                token.cancel();
            }
        }
    }

    async fn shutdown(&self) {
        let proc = { self.proc_slot.lock().await.take() };
        self.contexts.lock().await.clear();
        drop(proc);
    }

    async fn execute(&self, source: String, raw_payload: String) -> String {
        let Ok(payload) = serde_json::from_str::<Value>(&raw_payload) else {
            return err_json("CONFIG");
        };
        if let Some(cancel_id) = payload["cancelRequest"].as_str() {
            self.cancel_request(cancel_id);
            return "{}".to_string();
        }
        if let Some(close_sess) = payload["closeSession"].as_str() {
            self.close_sessions(&source, close_sess).await;
            return "{}".to_string();
        }

        let request_id = payload["requestId"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        let cancel = CancellationToken::new();
        if !request_id.is_empty() {
            if let Ok(mut map) = self.in_flight.lock() {
                map.insert(request_id.clone(), cancel.clone());
            }
        }

        let result = self.execute_inner(source, payload, cancel.clone()).await;

        if !request_id.is_empty() {
            if let Ok(mut map) = self.in_flight.lock() {
                map.remove(&request_id);
            }
        }
        result
    }

    async fn execute_inner(
        &self,
        source: String,
        payload: Value,
        cancel: CancellationToken,
    ) -> String {
        let Some(url_str) = payload["url"].as_str() else {
            return err_json("CONFIG");
        };
        let Some(origin_str) = payload["origin"].as_str() else {
            return err_json("CONFIG");
        };
        let Ok(target_url) = Url::parse(url_str) else {
            return err_json("CONFIG");
        };
        let Ok(origin_url) = Url::parse(origin_str) else {
            return err_json("CONFIG");
        };
        if !park_net::public_https(&target_url) || !park_net::public_https(&origin_url) {
            return err_json("BLOCKED");
        }

        let domains: Vec<String> = payload["domains"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        let doc_domains: Vec<String> = payload["documentDomains"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .filter(|v: &Vec<String>| !v.is_empty())
            .unwrap_or_else(|| domains.clone());

        if !domains.is_empty() && park_net::authorize(&target_url, &domains).is_err() {
            return err_json("BLOCKED");
        }
        if !doc_domains.is_empty() && park_net::authorize(&origin_url, &doc_domains).is_err() {
            return err_json("BLOCKED");
        }

        let method = payload["method"]
            .as_str()
            .unwrap_or("GET")
            .to_ascii_uppercase();
        let body = payload["body"].as_str().map(str::to_string);
        let credentials = payload["credentials"]
            .as_str()
            .unwrap_or("same-origin")
            .to_string();
        let redirect_mode = payload["redirect"]
            .as_str()
            .unwrap_or("follow")
            .to_string();
        let timeout_ms = payload["timeoutMs"].as_u64().unwrap_or(30_000).clamp(1_000, 90_000);
        let max_bytes = payload["maxBytes"]
            .as_u64()
            .map(|v| (v as usize).min(32 * 1024 * 1024))
            .unwrap_or(DEFAULT_MAX_BYTES);
        let media_session = payload["mediaSession"].as_str().map(str::to_string);
        let reset_context = payload["resetContext"].as_bool().unwrap_or(false);
        let allow_document = payload["allowDocument"].as_bool().unwrap_or(true);
        let allow_confirmation = payload["allowConfirmation"].as_bool().unwrap_or(true);
        let has_site_headers = payload["hasSiteHeaders"].as_bool().unwrap_or(false);
        let response_type = payload["responseType"].as_str().map(str::to_string);
        let custom_ua = payload["userAgent"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let confirmation = if allow_confirmation && payload["confirmation"].is_object() {
            Some(payload["confirmation"].clone())
        } else {
            None
        };

        let mut req_headers: Vec<(String, String)> = Vec::new();
        if let Some(map) = payload["headers"].as_object() {
            for (k, v) in map {
                if let Some(val) = v.as_str() {
                    req_headers.push((k.to_ascii_lowercase(), val.to_string()));
                }
            }
        }

        let has_api_headers = req_headers.iter().any(|(k, v)| {
            k.starts_with("x-")
                || k == "content-type"
                || k == "authorization"
                || (k == "accept" && v.to_ascii_lowercase().contains("json"))
        });

        let use_fetch_mode = method != "GET"
            || credentials == "omit"
            || media_session.is_some()
            || !allow_document
            || has_site_headers
            || response_type.as_deref() == Some("base64")
            || has_api_headers
            || target_url.origin() != origin_url.origin();

        let ctx_session = if let Some(ms) = media_session.clone() {
            Some(ms)
        } else if credentials == "omit" {
            Some("__anon__".to_string())
        } else {
            None
        };
        let ctx_key = ContextKey {
            source: source.clone(),
            session: ctx_session,
        };

        // Serialize document navigations per source to keep cookies/age-gate state consistent,
        // while allowing concurrent resource/image/HLS fetches.
        let doc_guard = if !use_fetch_mode {
            let lock = self.lock_for(&ctx_key).await;
            tokio::select! {
                _ = cancel.cancelled() => return err_json("CANCELLED"),
                g = lock.lock_owned() => Some(g),
            }
        } else {
            None
        };

        let _permit = tokio::select! {
            _ = cancel.cancelled() => return err_json("CANCELLED"),
            p = self.slots.clone().acquire_owned() => match p {
                Ok(p) => p,
                Err(_) => return err_json("NETWORK"),
            }
        };

        let mut proc = match self.ensure_browser().await {
            Ok(p) => p,
            Err(code) => return err_json(code),
        };

        let mut ctx_id = match self.get_or_create_context(&proc, &ctx_key, reset_context).await {
            Ok(id) => id,
            Err(code) => return err_json(code),
        };

        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        let ua = custom_ua.unwrap_or_else(|| proc.default_ua.clone());

        // If a cached browserContextId was silently invalidated by Edge, recreate it once automatically.
        let created_target = match proc
            .cdp
            .send(
                None,
                "Target.createTarget",
                json!({
                    "url": "about:blank",
                    "browserContextId": ctx_id,
                }),
                Duration::from_secs(5),
            )
            .await
        {
            Ok(v) => v,
            Err(_) => {
                proc = match self.ensure_browser().await {
                    Ok(p) => p,
                    Err(code) => return err_json(code),
                };
                ctx_id = match self.get_or_create_context(&proc, &ctx_key, true).await {
                    Ok(id) => id,
                    Err(code) => return err_json(code),
                };
                match proc
                    .cdp
                    .send(
                        None,
                        "Target.createTarget",
                        json!({
                            "url": "about:blank",
                            "browserContextId": ctx_id,
                        }),
                        Duration::from_secs(5),
                    )
                    .await
                {
                    Ok(v) => v,
                    Err(_) => return err_json("NETWORK"),
                }
            }
        };
        let Some(target_id) = created_target["targetId"].as_str().map(str::to_string) else {
            return err_json("NETWORK");
        };

        let attached = match proc
            .cdp
            .send(
                None,
                "Target.attachToTarget",
                json!({
                    "targetId": target_id,
                    "flatten": true,
                }),
                Duration::from_secs(5),
            )
            .await
        {
            Ok(v) => v,
            Err(_) => {
                let _ = proc
                    .cdp
                    .send(
                        None,
                        "Target.closeTarget",
                        json!({ "targetId": target_id }),
                        Duration::from_secs(2),
                    )
                    .await;
                return err_json("NETWORK");
            }
        };
        let Some(session_id) = attached["sessionId"].as_str().map(str::to_string) else {
            let _ = proc
                .cdp
                .send(
                    None,
                    "Target.closeTarget",
                    json!({ "targetId": target_id }),
                    Duration::from_secs(2),
                )
                .await;
            return err_json("NETWORK");
        };

        let mut events = proc.cdp.register_session(&session_id);

        let output = async {
            // Enable core domains & UA override.
            let _ = proc
                .cdp
                .send(Some(&session_id), "Page.enable", json!({}), Duration::from_secs(3))
                .await;
            let _ = proc
                .cdp
                .send(Some(&session_id), "Network.enable", json!({}), Duration::from_secs(3))
                .await;
            let _ = proc
                .cdp
                .send(Some(&session_id), "Runtime.enable", json!({}), Duration::from_secs(3))
                .await;
            let _ = proc
                .cdp
                .send(
                    Some(&session_id),
                    "Emulation.setUserAgentOverride",
                    json!({
                        "userAgent": ua,
                        "acceptLanguage": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
                        "platform": "Win32",
                    }),
                    Duration::from_secs(3),
                )
                .await;
            let _ = proc
                .cdp
                .send(
                    Some(&session_id),
                    "Page.addScriptToEvaluateOnNewDocument",
                    json!({
                        "source": "try{Object.defineProperty(navigator,'webdriver',{get:()=>undefined});}catch(_){}"
                    }),
                    Duration::from_secs(3),
                )
                .await;

            // Seed site cookies when credentials are enabled.
            if credentials != "omit" {
                if let Some(cookie_list) = payload["cookies"].as_array() {
                    for entry in cookie_list {
                        let Some(c_url) = entry["url"].as_str() else { continue };
                        let Some(c_header) = entry["header"].as_str() else { continue };
                        if let Some(params) = build_cdp_cookie_param(c_url, c_header, &doc_domains) {
                            let _ = proc
                                .cdp
                                .send(
                                    Some(&session_id),
                                    "Network.setCookie",
                                    params,
                                    Duration::from_secs(2),
                                )
                                .await;
                        }
                    }
                }
            }

            if use_fetch_mode {
                run_fetch_mode(
                    &proc.cdp,
                    &session_id,
                    &ctx_id,
                    &mut events,
                    FetchParams {
                        target_url: &target_url,
                        origin_url: &origin_url,
                        domains: &domains,
                        method: &method,
                        headers: &req_headers,
                        body: body.as_deref(),
                        credentials: &credentials,
                        redirect_mode: &redirect_mode,
                        max_bytes,
                        ua: &ua,
                        deadline,
                        cancel: &cancel,
                    },
                )
                .await
            } else {
                run_document_mode(
                    &proc.cdp,
                    &session_id,
                    &ctx_id,
                    &mut events,
                    DocParams {
                        target_url: &target_url,
                        domains: &domains,
                        doc_domains: &doc_domains,
                        req_headers: &req_headers,
                        redirect_mode: &redirect_mode,
                        max_bytes,
                        ua: &ua,
                        confirmation: confirmation.as_ref(),
                        deadline,
                        cancel: &cancel,
                    },
                )
                .await
            }
        }
        .await;

        // Always unregister session & close the ephemeral page target.
        proc.cdp.unregister_session(&session_id);
        let _ = proc
            .cdp
            .send(
                None,
                "Target.closeTarget",
                json!({ "targetId": target_id }),
                Duration::from_secs(2),
            )
            .await;
        drop(doc_guard);

        match output {
            Ok(val) => val.to_string(),
            Err(code) => err_json(code),
        }
    }
}

struct FetchParams<'a> {
    target_url: &'a Url,
    origin_url: &'a Url,
    domains: &'a [String],
    method: &'a str,
    headers: &'a [(String, String)],
    body: Option<&'a str>,
    credentials: &'a str,
    redirect_mode: &'a str,
    max_bytes: usize,
    ua: &'a str,
    deadline: Instant,
    cancel: &'a CancellationToken,
}

async fn run_fetch_mode(
    cdp: &Arc<CdpClient>,
    session_id: &str,
    ctx_id: &str,
    events: &mut mpsc::UnboundedReceiver<CdpEvent>,
    p: FetchParams<'_>,
) -> Result<Value, &'static str> {
    let blank_origin = p.origin_url.origin().ascii_serialization();
    let blank_url = format!("{blank_origin}/.park-read");

    cdp.send(
        Some(session_id),
        "Fetch.enable",
        json!({ "patterns": [{ "urlPattern": "*" }] }),
        Duration::from_secs(3),
    )
    .await
    .map_err(|_| "NETWORK")?;

    let nav_cdp = cdp.clone();
    let nav_sid = session_id.to_string();
    let nav_blank = blank_url.clone();
    let nav_task = tokio::spawn(async move {
        nav_cdp
            .send(
                Some(&nav_sid),
                "Page.navigate",
                json!({ "url": nav_blank }),
                Duration::from_secs(8),
            )
            .await
    });

    // Wait for blank document to be fulfilled and loaded.
    let mut blank_loaded = false;
    while !blank_loaded {
        let rem = p.deadline.saturating_duration_since(Instant::now());
        if rem.is_zero() {
            return Err("TIMEOUT");
        }
        tokio::select! {
            _ = p.cancel.cancelled() => return Err("CANCELLED"),
            _ = tokio::time::sleep(rem) => return Err("TIMEOUT"),
            ev = events.recv() => {
                let Some(ev) = ev else { return Err("NETWORK"); };
                match ev.method.as_str() {
                    "Fetch.requestPaused" => {
                        let req_id = ev.params["requestId"].as_str().unwrap_or_default().to_string();
                        let req_url = ev.params["request"]["url"].as_str().unwrap_or_default();
                        if req_url == blank_url {
                            let body_b64 = BASE64.encode(b"<!doctype html><title></title>");
                            let _ = cdp.send(
                                Some(session_id),
                                "Fetch.fulfillRequest",
                                json!({
                                    "requestId": req_id,
                                    "responseCode": 200,
                                    "responseHeaders": [
                                        { "name": "Content-Type", "value": "text/html; charset=utf-8" }
                                    ],
                                    "body": body_b64,
                                }),
                                Duration::from_secs(3),
                            ).await;
                        } else {
                            let _ = cdp.send(
                                Some(session_id),
                                "Fetch.failRequest",
                                json!({ "requestId": req_id, "errorReason": "BlockedByClient" }),
                                Duration::from_secs(2),
                            ).await;
                        }
                    }
                    "Page.loadEventFired" | "Page.domContentEventFired" => {
                        blank_loaded = true;
                    }
                    _ => {}
                }
            }
        }
    }
    let _ = nav_task.await;

    // Trigger in-page fetch() while capturing the exact response stream at CDP Fetch response stage.
    let cred_str = if p.credentials == "omit" {
        "omit"
    } else if p.target_url.origin() != p.origin_url.origin() {
        "include"
    } else {
        "same-origin"
    };
    let mut js_headers = serde_json::Map::new();
    for (k, v) in p.headers {
        // Forbidden browser JS fetch headers (referer/origin/user-agent) are injected at CDP Fetch stage.
        // Public site API Authorization headers (e.g. X web bearer token) are allowed in same-origin fetch.
        if !matches!(k.as_str(), "referer" | "origin" | "user-agent" | "host" | "cookie" | "proxy-authorization") {
            js_headers.insert(k.clone(), Value::String(v.clone()));
        }
    }
    let fetch_script = format!(
        "(async () => {{ try {{ const r = await fetch({}, {{ method: {}, headers: {}, body: {}, credentials: {}, redirect: 'follow', cache: 'no-store' }}); await r.arrayBuffer().catch(() => null); return {{ ok: true, status: r.status }}; }} catch (e) {{ return {{ ok: false, err: String(e) }}; }} }})()",
        serde_json::to_string(p.target_url.as_str()).unwrap(),
        serde_json::to_string(p.method).unwrap(),
        Value::Object(js_headers),
        match p.body {
            Some(b) => serde_json::to_string(b).unwrap(),
            None => "undefined".to_string(),
        },
        serde_json::to_string(cred_str).unwrap(),
    );

    let eval_cdp = cdp.clone();
    let eval_sid = session_id.to_string();
    let eval_timeout = p.deadline.saturating_duration_since(Instant::now());
    let mut eval_task = tokio::spawn(async move {
        eval_cdp
            .send(
                Some(&eval_sid),
                "Runtime.evaluate",
                json!({
                    "expression": fetch_script,
                    "awaitPromise": true,
                    "returnByValue": true,
                }),
                eval_timeout.max(Duration::from_secs(2)),
            )
            .await
    });

    let mut allowed_urls: HashSet<String> = HashSet::new();
    allowed_urls.insert(p.target_url.as_str().to_string());
    let mut hops: usize = 0;
    let mut captured: Option<(u16, String, serde_json::Map<String, Value>, Vec<u8>)> = None;
    let mut hard_error: Option<&'static str> = None;

    loop {
        if captured.is_some() || hard_error.is_some() {
            break;
        }
        let rem = p.deadline.saturating_duration_since(Instant::now());
        if rem.is_zero() {
            return Err("TIMEOUT");
        }
        tokio::select! {
            _ = p.cancel.cancelled() => return Err("CANCELLED"),
            _ = tokio::time::sleep(rem) => return Err("TIMEOUT"),
            eval_res = &mut eval_task => {
                // JS fetch finished before capture arrived -> network/TLS/DNS failure.
                if captured.is_none() && hard_error.is_none() {
                    let _ = eval_res;
                    hard_error = Some("NETWORK");
                }
                break;
            }
            ev = events.recv() => {
                let Some(ev) = ev else { return Err("NETWORK"); };
                if ev.method != "Fetch.requestPaused" {
                    continue;
                }
                let req_id = ev.params["requestId"].as_str().unwrap_or_default().to_string();
                let req_url_str = ev.params["request"]["url"].as_str().unwrap_or_default().to_string();
                let is_response = ev.params.get("responseStatusCode").is_some()
                    || ev.params.get("responseErrorReason").is_some();

                if is_response {
                    let req_method = ev.params["request"]["method"].as_str().unwrap_or("");
                    if req_method.eq_ignore_ascii_case("OPTIONS") && !p.method.eq_ignore_ascii_case("OPTIONS") {
                        let _ = cdp.send(
                            Some(session_id),
                            "Fetch.continueResponse",
                            json!({ "requestId": req_id }),
                            Duration::from_secs(3),
                        ).await;
                        continue;
                    }
                    if let Some(reason) = ev.params["responseErrorReason"].as_str() {
                        let _ = cdp.send(
                            Some(session_id),
                            "Fetch.failRequest",
                            json!({ "requestId": req_id, "errorReason": reason }),
                            Duration::from_secs(2),
                        ).await;
                        hard_error = Some(map_cdp_net_error(reason));
                        break;
                    }
                    let status = ev.params["responseStatusCode"].as_u64().unwrap_or(0) as u16;
                    let headers = parse_cdp_response_headers(&ev.params["responseHeaders"]);

                    if matches!(status, 301 | 302 | 303 | 307 | 308) {
                        if p.redirect_mode == "error" {
                            let _ = cdp.send(
                                Some(session_id),
                                "Fetch.failRequest",
                                json!({ "requestId": req_id, "errorReason": "BlockedByClient" }),
                                Duration::from_secs(2),
                            ).await;
                            hard_error = Some("BLOCKED");
                            break;
                        }
                        if hops >= 10 {
                            let _ = cdp.send(
                                Some(session_id),
                                "Fetch.failRequest",
                                json!({ "requestId": req_id, "errorReason": "TooManyRedirects" }),
                                Duration::from_secs(2),
                            ).await;
                            hard_error = Some("BLOCKED");
                            break;
                        }
                        let loc = headers.get("location").and_then(Value::as_str).unwrap_or("");
                        let base_u = Url::parse(&req_url_str).ok();
                        let next_u = base_u.and_then(|b| b.join(loc).ok());
                        let valid = next_u.as_ref().is_some_and(|u| {
                            park_net::public_https(u)
                                && (p.domains.is_empty() || park_net::authorize(u, p.domains).is_ok())
                        });
                        if !valid {
                            let _ = cdp.send(
                                Some(session_id),
                                "Fetch.failRequest",
                                json!({ "requestId": req_id, "errorReason": "BlockedByClient" }),
                                Duration::from_secs(2),
                            ).await;
                            hard_error = Some("BLOCKED");
                            break;
                        }
                        hops += 1;
                        allowed_urls.insert(next_u.unwrap().as_str().to_string());
                        let _ = cdp.send(
                            Some(session_id),
                            "Fetch.continueResponse",
                            json!({ "requestId": req_id }),
                            Duration::from_secs(3),
                        ).await;
                        continue;
                    }

                    if let Some(cl) = headers.get("content-length").and_then(Value::as_str).and_then(|s| s.parse::<usize>().ok()) {
                        if cl > p.max_bytes {
                            let _ = cdp.send(
                                Some(session_id),
                                "Fetch.failRequest",
                                json!({ "requestId": req_id, "errorReason": "Aborted" }),
                                Duration::from_secs(2),
                            ).await;
                            hard_error = Some("LIMIT");
                            break;
                        }
                    }

                    let mut bytes = Vec::new();
                    if p.method != "HEAD" && !matches!(status, 204 | 304) {
                        match read_cdp_response_stream(cdp, session_id, &req_id, p.max_bytes, p.deadline).await {
                            Ok(b) => bytes = b,
                            Err(code) => {
                                let _ = cdp.send(
                                    Some(session_id),
                                    "Fetch.failRequest",
                                    json!({ "requestId": req_id, "errorReason": "Aborted" }),
                                    Duration::from_secs(2),
                                ).await;
                                hard_error = Some(code);
                                break;
                            }
                        }
                    }

                    // Complete the paused request cleanly so Chromium writes any Set-Cookie headers.
                    let mut fulfill_headers = Vec::new();
                    if let Some(arr) = ev.params["responseHeaders"].as_array() {
                        for h in arr {
                            if let (Some(n), Some(v)) = (h["name"].as_str(), h["value"].as_str()) {
                                let lower = n.to_ascii_lowercase();
                                if lower == "content-encoding" || lower == "content-length" {
                                    continue;
                                }
                                fulfill_headers.push(json!({ "name": n, "value": v }));
                            }
                        }
                    }
                    let _ = cdp.send(
                        Some(session_id),
                        "Fetch.fulfillRequest",
                        json!({
                            "requestId": req_id,
                            "responseCode": status,
                            "responseHeaders": fulfill_headers,
                            "body": "",
                        }),
                        Duration::from_secs(3),
                    ).await;

                    captured = Some((status, req_url_str, headers, bytes));
                    break;
                } else {
                    // Request stage
                    let parsed = Url::parse(&req_url_str).ok();
                    let allowed = parsed.as_ref().is_some_and(|u| {
                        (allowed_urls.contains(req_url_str.as_str())
                            || allowed_urls.contains(u.as_str()))
                            && park_net::public_https(u)
                            && (p.domains.is_empty() || park_net::authorize(u, p.domains).is_ok())
                    });
                    if !allowed {
                        let _ = cdp.send(
                            Some(session_id),
                            "Fetch.failRequest",
                            json!({ "requestId": req_id, "errorReason": "BlockedByClient" }),
                            Duration::from_secs(2),
                        ).await;
                        continue;
                    }

                    // Merge original headers with requested overrides (Referer, Origin, Accept, etc.)
                    let mut merged: Vec<(String, String)> = Vec::new();
                    if let Some(obj) = ev.params["request"]["headers"].as_object() {
                        for (k, v) in obj {
                            if let Some(vs) = v.as_str() {
                                let lower = k.to_ascii_lowercase();
                                if lower.starts_with("sec-ch-ua") && vs.contains("HeadlessChrome") {
                                    merged.push((k.clone(), vs.replace("HeadlessChrome", "Chromium")));
                                } else {
                                    merged.push((k.clone(), vs.to_string()));
                                }
                            }
                        }
                    }
                    for (k, v) in p.headers {
                        if matches!(k.as_str(), "cookie" | "proxy-authorization") {
                            continue;
                        }
                        merged.retain(|(ek, _)| !ek.eq_ignore_ascii_case(k));
                        merged.push((k.clone(), v.clone()));
                    }
                    // Ensure Referer points to origin when same-origin or explicitly requested, never /.park-read
                    let mut has_explicit_referer = p.headers.iter().any(|(k, _)| k == "referer");
                    if !has_explicit_referer {
                        for (ek, ev_val) in merged.iter_mut() {
                            if ek.eq_ignore_ascii_case("referer") && ev_val.contains("/.park-read") {
                                *ev_val = p.origin_url.as_str().to_string();
                                has_explicit_referer = true;
                            }
                        }
                    }
                    let _ = has_explicit_referer;

                    let hdr_json: Vec<Value> = merged
                        .into_iter()
                        .map(|(name, value)| json!({ "name": name, "value": value }))
                        .collect();

                    let _ = cdp.send(
                        Some(session_id),
                        "Fetch.continueRequest",
                        json!({
                            "requestId": req_id,
                            "headers": hdr_json,
                            "interceptResponse": true,
                        }),
                        Duration::from_secs(3),
                    ).await;
                }
            }
        }
    }

    eval_task.abort();
    if let Some(code) = hard_error {
        return Err(code);
    }
    let Some((status, final_url, headers, bytes)) = captured else {
        return Err("NETWORK");
    };

    let (confirmation_required, firewall_blocked) = classify_challenge(status, &headers, &bytes);
    let cookies = if p.credentials == "omit" {
        Vec::new()
    } else {
        collect_context_cookies(cdp, ctx_id, p.domains).await
    };

    Ok(json!({
        "status": status,
        "url": final_url,
        "headers": Value::Object(headers),
        "bodyBase64": BASE64.encode(&bytes),
        "cookies": cookies,
        "userAgent": p.ua,
        "confirmationRequired": confirmation_required,
        "firewallBlocked": firewall_blocked,
    }))
}

struct DocParams<'a> {
    target_url: &'a Url,
    domains: &'a [String],
    doc_domains: &'a [String],
    req_headers: &'a [(String, String)],
    redirect_mode: &'a str,
    max_bytes: usize,
    ua: &'a str,
    confirmation: Option<&'a Value>,
    deadline: Instant,
    cancel: &'a CancellationToken,
}

#[derive(Default)]
struct NavTracker {
    main_frame_id: Option<String>,
    main_req_id: Option<String>,
    status: u16,
    final_url: String,
    headers: serde_json::Map<String, Value>,
    load_error: Option<&'static str>,
    blocked: bool,
    dom_ready: bool,
    load_fired: bool,
}

async fn run_document_mode(
    cdp: &Arc<CdpClient>,
    session_id: &str,
    ctx_id: &str,
    events: &mut mpsc::UnboundedReceiver<CdpEvent>,
    p: DocParams<'_>,
) -> Result<Value, &'static str> {
    cdp.send(
        Some(session_id),
        "Fetch.enable",
        json!({ "patterns": [{ "urlPattern": "*" }] }),
        Duration::from_secs(3),
    )
    .await
    .map_err(|_| "NETWORK")?;

    let mut tracker = NavTracker::default();

    // Navigate to target_url and wait for DOM ready + brief settle.
    navigate_and_wait(
        cdp,
        session_id,
        events,
        p.target_url.as_str(),
        p.doc_domains,
        p.req_headers,
        p.redirect_mode,
        &mut tracker,
        p.deadline,
        p.cancel,
    )
    .await?;

    if tracker.blocked {
        return Err("BLOCKED");
    }
    if tracker.status == 0 {
        return Err(tracker.load_error.unwrap_or("NETWORK"));
    }

    let mut snapshot = read_page_snapshot_resilient(
        cdp,
        session_id,
        events,
        p.target_url.as_str(),
        p.doc_domains,
        p.req_headers,
        p.redirect_mode,
        &mut tracker,
        p.deadline,
    )
    .await
    .ok_or("NETWORK")?;
    let mut final_url_str = if !tracker.final_url.is_empty() {
        tracker.final_url.clone()
    } else {
        snapshot.url.clone()
    };

    // Check anti-bot / Cloudflare / CAPTCHA challenge immediately: NEVER bypass or wait out.
    let (mut confirmation_required, mut firewall_blocked) =
        classify_challenge(tracker.status, &tracker.headers, snapshot.html.as_bytes());

    // Handle declared ordinary site age-gate confirmation (only when NOT a CAPTCHA/CF challenge).
    if !confirmation_required && !firewall_blocked {
        if let Some(conf) = p.confirmation {
            if snapshot.content_type.eq_ignore_ascii_case("text/html") {
                let conf_outcome = run_age_confirmation(
                    cdp,
                    session_id,
                    ctx_id,
                    events,
                    conf,
                    p.target_url.as_str(),
                    p.doc_domains,
                    p.req_headers,
                    p.redirect_mode,
                    &mut tracker,
                    p.deadline,
                    p.cancel,
                )
                .await;
                match conf_outcome {
                    Ok(true) => {
                        if let Some(next_snap) = read_page_snapshot_resilient(
                            cdp,
                            session_id,
                            events,
                            p.target_url.as_str(),
                            p.doc_domains,
                            p.req_headers,
                            p.redirect_mode,
                            &mut tracker,
                            p.deadline,
                        )
                        .await
                        {
                            snapshot = next_snap;
                            if !tracker.final_url.is_empty() {
                                final_url_str = tracker.final_url.clone();
                            } else if !snapshot.url.is_empty() {
                                final_url_str = snapshot.url.clone();
                            }
                        }
                        let (cr, fb) = classify_challenge(
                            tracker.status,
                            &tracker.headers,
                            snapshot.html.as_bytes(),
                        );
                        confirmation_required = cr;
                        firewall_blocked = fb;
                    }
                    Ok(false) => {
                        confirmation_required = true;
                    }
                    Err(code) => return Err(code),
                }
            }
        }
    }

    // Validate final URL stays within declared domains.
    let parsed_final = Url::parse(&final_url_str).map_err(|_| "BLOCKED")?;
    if !park_net::public_https(&parsed_final)
        || (!p.doc_domains.is_empty() && park_net::authorize(&parsed_final, p.doc_domains).is_err())
    {
        return Err("BLOCKED");
    }

    let raw_bytes: Vec<u8> = if snapshot.content_type.eq_ignore_ascii_case("text/html") {
        snapshot.html.into_bytes()
    } else if let Some(ref req_id) = tracker.main_req_id {
        match cdp
            .send(
                Some(session_id),
                "Network.getResponseBody",
                json!({ "requestId": req_id }),
                Duration::from_secs(5),
            )
            .await
        {
            Ok(body_res) => {
                let body_str = body_res["body"].as_str().unwrap_or("");
                if body_res["base64Encoded"].as_bool().unwrap_or(false) {
                    BASE64.decode(body_str).unwrap_or_default()
                } else {
                    body_str.as_bytes().to_vec()
                }
            }
            Err(_) => snapshot.html.into_bytes(),
        }
    } else {
        snapshot.html.into_bytes()
    };

    if raw_bytes.len() > p.max_bytes {
        return Err("LIMIT");
    }

    // Remove content-encoding/content-length since body is decoded UTF-8 HTML or uncompressed bytes.
    tracker.headers.remove("content-encoding");
    tracker.headers.remove("content-length");

    let cookies = collect_context_cookies(cdp, ctx_id, p.domains).await;
    let returned_ua = if !snapshot.user_agent.is_empty() {
        clean_headless_ua(&snapshot.user_agent)
    } else {
        p.ua.to_string()
    };

    Ok(json!({
        "status": tracker.status,
        "url": parsed_final.as_str(),
        "headers": Value::Object(tracker.headers),
        "bodyBase64": BASE64.encode(&raw_bytes),
        "cookies": cookies,
        "userAgent": returned_ua,
        "confirmationRequired": confirmation_required,
        "firewallBlocked": firewall_blocked,
    }))
}

#[allow(clippy::too_many_arguments)]
async fn navigate_and_wait(
    cdp: &Arc<CdpClient>,
    session_id: &str,
    events: &mut mpsc::UnboundedReceiver<CdpEvent>,
    target_url: &str,
    doc_domains: &[String],
    req_headers: &[(String, String)],
    redirect_mode: &str,
    tracker: &mut NavTracker,
    deadline: Instant,
    cancel: &CancellationToken,
) -> Result<(), &'static str> {
    tracker.dom_ready = false;
    tracker.load_fired = false;
    tracker.load_error = None;

    let nav_cdp = cdp.clone();
    let nav_sid = session_id.to_string();
    let nav_url = target_url.to_string();
    let nav_fut = tokio::spawn(async move {
        nav_cdp
            .send(
                Some(&nav_sid),
                "Page.navigate",
                json!({ "url": nav_url }),
                Duration::from_secs(15),
            )
            .await
    });

    let mut settle_deadline: Option<Instant> = None;
    let mut nav_done = false;
    let mut nav_handle = Some(nav_fut);

    loop {
        let now = Instant::now();
        if now >= deadline {
            if tracker.dom_ready && tracker.status > 0 {
                break;
            }
            return Err("TIMEOUT");
        }
        if let Some(sd) = settle_deadline {
            if now >= sd {
                break;
            }
        }
        let wait_until = settle_deadline.map_or(deadline, |sd| sd.min(deadline));
        let wait_dur = wait_until.saturating_duration_since(now);

        tokio::select! {
            _ = cancel.cancelled() => return Err("CANCELLED"),
            _ = tokio::time::sleep(wait_dur) => {
                if settle_deadline.is_some() && tracker.status > 0 {
                    break;
                }
                if tracker.dom_ready && tracker.status > 0 {
                    break;
                }
                return Err("TIMEOUT");
            }
            res = async { nav_handle.as_mut().unwrap().await }, if !nav_done && nav_handle.is_some() => {
                nav_done = true;
                nav_handle = None;
                match res {
                    Ok(Ok(val)) => {
                        if let Some(fid) = val["frameId"].as_str() {
                            tracker.main_frame_id = Some(fid.to_string());
                        }
                        if let Some(err_text) = val["errorText"].as_str() {
                            if !err_text.is_empty() && tracker.status == 0 {
                                tracker.load_error = Some(map_cdp_net_error(err_text));
                                break;
                            }
                        }
                    }
                    Ok(Err(_)) | Err(_) => {
                        if tracker.status == 0 {
                            tracker.load_error = Some("NETWORK");
                            break;
                        }
                    }
                }
            }
            ev = events.recv() => {
                let Some(ev) = ev else { return Err("NETWORK"); };
                handle_doc_event(cdp, session_id, ev, target_url, doc_domains, req_headers, redirect_mode, tracker).await;
                if tracker.blocked {
                    break;
                }
                if tracker.load_fired && tracker.status > 0 {
                    // Brief micro-settle for inline DOM scripts.
                    let s = Instant::now() + Duration::from_millis(250);
                    settle_deadline = Some(settle_deadline.map_or(s, |prev| prev.min(s)));
                } else if tracker.dom_ready && tracker.status > 0 && settle_deadline.is_none() {
                    // Don't hang waiting on slow third-party scripts/subresources after DOMContentLoaded.
                    settle_deadline = Some(Instant::now() + Duration::from_millis(1800));
                }
            }
        }
    }

    if let Some(h) = nav_handle {
        h.abort();
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn handle_doc_event(
    cdp: &Arc<CdpClient>,
    session_id: &str,
    ev: CdpEvent,
    initial_url: &str,
    doc_domains: &[String],
    req_headers: &[(String, String)],
    redirect_mode: &str,
    tracker: &mut NavTracker,
) {
    match ev.method.as_str() {
        "Fetch.requestPaused" => {
            let req_id = ev.params["requestId"].as_str().unwrap_or_default().to_string();
            let req_url = ev.params["request"]["url"].as_str().unwrap_or_default();
            let res_type = ev.params["resourceType"].as_str().unwrap_or("");
            let is_redirect = ev.params.get("redirectedRequestId").is_some();

            // Block heavy binary subresources during HTML document fetches for speed & hygiene.
            if matches!(res_type, "Image" | "Media" | "Font") {
                let _ = cdp
                    .send(
                        Some(session_id),
                        "Fetch.failRequest",
                        json!({ "requestId": req_id, "errorReason": "BlockedByClient" }),
                        Duration::from_secs(2),
                    )
                    .await;
                return;
            }

            let parsed = Url::parse(req_url).ok();
            let is_public = parsed.as_ref().is_some_and(park_net::public_https);
            if !is_public {
                if res_type == "Document" {
                    tracker.blocked = true;
                }
                let _ = cdp
                    .send(
                        Some(session_id),
                        "Fetch.failRequest",
                        json!({ "requestId": req_id, "errorReason": "BlockedByClient" }),
                        Duration::from_secs(2),
                    )
                    .await;
                return;
            }

            if res_type == "Document" {
                let is_main = tracker
                    .main_frame_id
                    .as_deref()
                    .is_none_or(|fid| ev.params["frameId"].as_str() == Some(fid));
                if is_main {
                    let allowed_domain = doc_domains.is_empty()
                        || parsed
                            .as_ref()
                            .is_some_and(|u| park_net::authorize(u, doc_domains).is_ok());
                    let disallowed_redirect =
                        redirect_mode == "error" && (is_redirect || req_url != initial_url);
                    if !allowed_domain || disallowed_redirect {
                        tracker.blocked = true;
                        let _ = cdp
                            .send(
                                Some(session_id),
                                "Fetch.failRequest",
                                json!({ "requestId": req_id, "errorReason": "BlockedByClient" }),
                                Duration::from_secs(2),
                            )
                            .await;
                        return;
                    }
                } else {
                    // Block unrelated cross-origin iframes (ads/trackers).
                    let allowed_sub = doc_domains.is_empty()
                        || parsed
                            .as_ref()
                            .is_some_and(|u| park_net::authorize(u, doc_domains).is_ok());
                    if !allowed_sub {
                        let _ = cdp
                            .send(
                                Some(session_id),
                                "Fetch.failRequest",
                                json!({ "requestId": req_id, "errorReason": "BlockedByClient" }),
                                Duration::from_secs(2),
                            )
                            .await;
                        return;
                    }
                }
            }

            // Patch Sec-CH-UA if HeadlessChrome leaked, and attach custom headers on initial main doc.
            let mut changed = false;
            let mut out_headers: Vec<(String, String)> = Vec::new();
            if let Some(obj) = ev.params["request"]["headers"].as_object() {
                for (k, v) in obj {
                    if let Some(vs) = v.as_str() {
                        if k.to_ascii_lowercase().starts_with("sec-ch-ua")
                            && vs.contains("HeadlessChrome")
                        {
                            changed = true;
                            out_headers.push((k.clone(), vs.replace("HeadlessChrome", "Chromium")));
                        } else {
                            out_headers.push((k.clone(), vs.to_string()));
                        }
                    }
                }
            }
            if res_type == "Document" && !is_redirect && !req_headers.is_empty() {
                for (k, v) in req_headers {
                    if matches!(k.as_str(), "cookie" | "proxy-authorization") {
                        continue;
                    }
                    out_headers.retain(|(ek, _)| !ek.eq_ignore_ascii_case(k));
                    out_headers.push((k.clone(), v.clone()));
                    changed = true;
                }
            }

            let params = if changed {
                let arr: Vec<Value> = out_headers
                    .into_iter()
                    .map(|(name, value)| json!({ "name": name, "value": value }))
                    .collect();
                json!({ "requestId": req_id, "headers": arr })
            } else {
                json!({ "requestId": req_id })
            };
            let _ = cdp
                .send(
                    Some(session_id),
                    "Fetch.continueRequest",
                    params,
                    Duration::from_secs(3),
                )
                .await;
        }
        "Network.responseReceived" => {
            let res_type = ev.params["type"].as_str().unwrap_or("");
            if res_type == "Document" {
                let frame_id = ev.params["frameId"].as_str();
                let is_main = tracker
                    .main_frame_id
                    .as_deref()
                    .is_none_or(|fid| frame_id == Some(fid));
                if is_main {
                    if tracker.main_frame_id.is_none() {
                        tracker.main_frame_id = frame_id.map(str::to_string);
                    }
                    tracker.main_req_id = ev.params["requestId"].as_str().map(str::to_string);
                    let resp = &ev.params["response"];
                    tracker.status = resp["status"].as_u64().unwrap_or(0) as u16;
                    if let Some(u) = resp["url"].as_str() {
                        tracker.final_url = u.to_string();
                    }
                    let mut hmap = serde_json::Map::new();
                    if let Some(obj) = resp["headers"].as_object() {
                        for (k, v) in obj {
                            if let Some(vs) = v.as_str() {
                                hmap.insert(k.to_ascii_lowercase(), Value::String(vs.to_string()));
                            }
                        }
                    }
                    tracker.headers = hmap;
                }
            }
        }
        "Network.loadingFailed" => {
            if ev.params["type"].as_str() == Some("Document")
                && tracker.status == 0
                && ev.params["canceled"].as_bool() != Some(true)
            {
                if let Some(err) = ev.params["errorText"].as_str() {
                    tracker.load_error = Some(map_cdp_net_error(err));
                }
            }
        }
        "Page.domContentEventFired" => {
            tracker.dom_ready = true;
        }
        "Page.loadEventFired" => {
            tracker.load_fired = true;
        }
        _ => {}
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_age_confirmation(
    cdp: &Arc<CdpClient>,
    session_id: &str,
    ctx_id: &str,
    events: &mut mpsc::UnboundedReceiver<CdpEvent>,
    conf: &Value,
    target_url: &str,
    doc_domains: &[String],
    req_headers: &[(String, String)],
    redirect_mode: &str,
    tracker: &mut NavTracker,
    deadline: Instant,
    cancel: &CancellationToken,
) -> Result<bool, &'static str> {
    let required_cookies: Vec<String> = conf["requiredCookies"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    let mut submitted = false;
    let conf_deadline = (Instant::now() + Duration::from_secs(10)).min(deadline);

    loop {
        if cancel.is_cancelled() {
            return Err("CANCELLED");
        }
        // Drain any pending Fetch/Network events so post-click navigations aren't starved.
        while let Ok(ev) = events.try_recv() {
            handle_doc_event(
                cdp,
                session_id,
                ev,
                target_url,
                doc_domains,
                req_headers,
                redirect_mode,
                tracker,
            )
            .await;
            if tracker.blocked {
                return Err("BLOCKED");
            }
        }

        let current_url = if !tracker.final_url.is_empty() {
            tracker.final_url.as_str()
        } else {
            target_url
        };
        let expr = format!(
            "({CONFIRMATION_JS})({}, {}, {})",
            conf,
            serde_json::to_string(current_url).unwrap(),
            if submitted { "true" } else { "false" }
        );
        let eval_res = cdp
            .send(
                Some(session_id),
                "Runtime.evaluate",
                json!({ "expression": expr, "returnByValue": true }),
                Duration::from_secs(3),
            )
            .await;

        let state = eval_res
            .ok()
            .and_then(|v| v["result"]["value"].as_str().map(str::to_string))
            .unwrap_or_else(|| "WAITING".to_string());

        if state.starts_with("READY:") {
            if has_required_cookies(cdp, ctx_id, &required_cookies).await {
                return Ok(true);
            }
            if !submitted {
                return Ok(true);
            }
        } else if state == "NO_GATE" {
            // If we already got redirected away from target_url onto an age-check page that just finished,
            // re-navigate once to the original target_url when required cookies are present.
            if submitted && has_required_cookies(cdp, ctx_id, &required_cookies).await {
                if !tracker.final_url.is_empty() && tracker.final_url != target_url {
                    navigate_and_wait(
                        cdp,
                        session_id,
                        events,
                        target_url,
                        doc_domains,
                        req_headers,
                        redirect_mode,
                        tracker,
                        deadline,
                        cancel,
                    )
                    .await?;
                }
                return Ok(true);
            }
            return Ok(true);
        } else if state == "SUBMITTED" {
            submitted = true;
        } else if state == "NOT_MATCHED" || state == "ERROR" {
            return Ok(false);
        }

        if Instant::now() >= conf_deadline {
            if submitted && has_required_cookies(cdp, ctx_id, &required_cookies).await {
                return Ok(true);
            }
            return Ok(false);
        }

        // Wait up to 250ms while pumping CDP events so post-click navigation requests complete immediately.
        let tick_end = (Instant::now() + Duration::from_millis(250)).min(conf_deadline);
        loop {
            let rem = tick_end.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                break;
            }
            tokio::select! {
                _ = cancel.cancelled() => return Err("CANCELLED"),
                _ = tokio::time::sleep(rem) => break,
                ev = events.recv() => {
                    let Some(ev) = ev else { return Err("NETWORK"); };
                    handle_doc_event(cdp, session_id, ev, target_url, doc_domains, req_headers, redirect_mode, tracker).await;
                    if tracker.blocked {
                        return Err("BLOCKED");
                    }
                }
            }
        }
    }
}

struct PageSnapshot {
    url: String,
    content_type: String,
    html: String,
    user_agent: String,
}

async fn read_page_snapshot(cdp: &Arc<CdpClient>, session_id: &str) -> Option<PageSnapshot> {
    let val = cdp
        .send(
            Some(session_id),
            "Runtime.evaluate",
            json!({
                "expression": "(() => ({ url: location.href, contentType: document.contentType || '', html: document.documentElement ? document.documentElement.outerHTML : '', userAgent: navigator.userAgent || '' }))()",
                "returnByValue": true,
            }),
            Duration::from_secs(5),
        )
        .await
        .ok()?;
    let obj = &val["result"]["value"];
    if !obj.is_object() {
        return None;
    }
    Some(PageSnapshot {
        url: obj["url"].as_str().unwrap_or("").to_string(),
        content_type: obj["contentType"].as_str().unwrap_or("").to_string(),
        html: obj["html"].as_str().unwrap_or("").to_string(),
        user_agent: obj["userAgent"].as_str().unwrap_or("").to_string(),
    })
}

#[allow(clippy::too_many_arguments)]
async fn read_page_snapshot_resilient(
    cdp: &Arc<CdpClient>,
    session_id: &str,
    events: &mut mpsc::UnboundedReceiver<CdpEvent>,
    target_url: &str,
    doc_domains: &[String],
    req_headers: &[(String, String)],
    redirect_mode: &str,
    tracker: &mut NavTracker,
    deadline: Instant,
) -> Option<PageSnapshot> {
    for attempt in 0..4 {
        if let Some(snap) = read_page_snapshot(cdp, session_id).await {
            if !snap.html.is_empty() || !snap.url.is_empty() {
                return Some(snap);
            }
        }
        if attempt == 3 || Instant::now() >= deadline {
            break;
        }
        let step_end = (Instant::now() + Duration::from_millis(500)).min(deadline);
        loop {
            let rem = step_end.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                break;
            }
            tokio::select! {
                _ = tokio::time::sleep(rem) => break,
                ev = events.recv() => {
                    let Some(ev) = ev else { return None; };
                    handle_doc_event(cdp, session_id, ev, target_url, doc_domains, req_headers, redirect_mode, tracker).await;
                    if tracker.blocked {
                        return None;
                    }
                }
            }
        }
    }
    None
}

async fn read_cdp_response_stream(
    cdp: &Arc<CdpClient>,
    session_id: &str,
    request_id: &str,
    max_bytes: usize,
    deadline: Instant,
) -> Result<Vec<u8>, &'static str> {
    let taken = cdp
        .send(
            Some(session_id),
            "Fetch.takeResponseBodyAsStream",
            json!({ "requestId": request_id }),
            Duration::from_secs(5),
        )
        .await
        .map_err(|_| "NETWORK")?;
    let Some(handle) = taken["stream"].as_str().map(str::to_string) else {
        return Err("NETWORK");
    };

    let mut out = Vec::new();
    let result = loop {
        let rem = deadline.saturating_duration_since(Instant::now());
        if rem.is_zero() {
            break Err("TIMEOUT");
        }
        let part = match cdp
            .send(
                Some(session_id),
                "IO.read",
                json!({ "handle": handle, "size": 65536 }),
                rem.min(Duration::from_secs(10)),
            )
            .await
        {
            Ok(v) => v,
            Err(_) => break Err("NETWORK"),
        };
        let data_str = part["data"].as_str().unwrap_or("");
        let chunk = if part["base64Encoded"].as_bool().unwrap_or(false) {
            BASE64.decode(data_str).map_err(|_| "NETWORK")
        } else {
            Ok(data_str.as_bytes().to_vec())
        };
        match chunk {
            Ok(bytes) => {
                if out.len() + bytes.len() > max_bytes {
                    break Err("LIMIT");
                }
                out.extend_from_slice(&bytes);
            }
            Err(e) => break Err(e),
        }
        if part["eof"].as_bool().unwrap_or(false) {
            break Ok(out);
        }
    };

    let _ = cdp
        .send(
            Some(session_id),
            "IO.close",
            json!({ "handle": handle }),
            Duration::from_secs(2),
        )
        .await;
    result
}

fn parse_cdp_response_headers(raw: &Value) -> serde_json::Map<String, Value> {
    let mut map = serde_json::Map::new();
    if let Some(arr) = raw.as_array() {
        for item in arr {
            let Some(name) = item["name"].as_str() else { continue };
            let Some(val) = item["value"].as_str() else { continue };
            let key = name.to_ascii_lowercase();
            if let Some(existing) = map.get(&key).and_then(Value::as_str) {
                let sep = if key == "set-cookie" { "\n" } else { ", " };
                map.insert(key, Value::String(format!("{existing}{sep}{val}")));
            } else {
                map.insert(key, Value::String(val.to_string()));
            }
        }
    }
    map
}

fn classify_challenge(
    status: u16,
    headers: &serde_json::Map<String, Value>,
    body: &[u8],
) -> (bool, bool) {
    if headers
        .get("cf-mitigated")
        .and_then(Value::as_str)
        .is_some_and(|v| v.eq_ignore_ascii_case("challenge"))
    {
        return (true, false);
    }
    if matches!(status, 403 | 429 | 503) {
        let head = String::from_utf8_lossy(&body[..body.len().min(65536)]);
        let lower = head.to_ascii_lowercase();
        let is_waf_block = status == 403
            && lower.contains("cf-error-details")
            && (lower.contains("you have been blocked")
                || lower.contains("why have i been blocked")
                || lower.contains("error 1020")
                || lower.contains("error 1006")
                || lower.contains("error 1009"));
        if is_waf_block {
            return (false, true);
        }
        let is_challenge = lower.contains("just a moment...")
            || lower.contains("attention required! | cloudflare")
            || lower.contains("_cf_chl_opt")
            || lower.contains("cf-turnstile")
            || lower.contains("challenges.cloudflare.com")
            || lower.contains("challenge-form")
            || lower.contains("checking your browser")
            || lower.contains("g-recaptcha")
            || lower.contains("h-captcha");
        if is_challenge {
            return (true, false);
        }
    }
    (false, false)
}

fn map_cdp_net_error(reason: &str) -> &'static str {
    let lower = reason.to_ascii_lowercase();
    if lower.contains("name_not_resolved") || lower.contains("dns") {
        "DNS"
    } else if lower.contains("timed_out") || lower.contains("timeout") {
        "TIMEOUT"
    } else if lower.contains("aborted") {
        "CANCELLED"
    } else if lower.contains("connection") || lower.contains("reset") || lower.contains("refused") {
        "CONNECTION"
    } else if lower.contains("blocked") {
        "BLOCKED"
    } else {
        "NETWORK"
    }
}

fn build_cdp_cookie_param(
    url_str: &str,
    header: &str,
    allowed_domains: &[String],
) -> Option<Value> {
    let url = Url::parse(url_str).ok()?;
    if !park_net::public_https(&url) {
        return None;
    }
    if !allowed_domains.is_empty() && park_net::authorize(&url, allowed_domains).is_err() {
        return None;
    }
    let mut parts = header.split(';');
    let first = parts.next()?.trim();
    let (name, value) = first.split_once('=')?;
    let name = name.trim();
    let value = value.trim();
    if name.is_empty() {
        return None;
    }
    let mut domain: Option<String> = None;
    let mut path: Option<String> = None;
    let mut secure = false;
    let mut http_only = false;
    let mut same_site: Option<&'static str> = None;

    for attr in parts {
        let attr = attr.trim();
        if attr.is_empty() {
            continue;
        }
        if attr.eq_ignore_ascii_case("secure") {
            secure = true;
        } else if attr.eq_ignore_ascii_case("httponly") {
            http_only = true;
        } else if let Some((k, v)) = attr.split_once('=') {
            let k = k.trim();
            let v = v.trim();
            if k.eq_ignore_ascii_case("domain") && !v.is_empty() {
                let clean = v.trim_start_matches('.');
                let dom_url = Url::parse(&format!("https://{clean}/")).ok()?;
                if park_net::public_https(&dom_url)
                    && (allowed_domains.is_empty()
                        || park_net::authorize(&dom_url, allowed_domains).is_ok())
                {
                    domain = Some(v.to_string());
                } else {
                    return None;
                }
            } else if k.eq_ignore_ascii_case("path") && !v.is_empty() {
                path = Some(v.to_string());
            } else if k.eq_ignore_ascii_case("samesite") {
                if v.eq_ignore_ascii_case("strict") {
                    same_site = Some("Strict");
                } else if v.eq_ignore_ascii_case("lax") {
                    same_site = Some("Lax");
                } else if v.eq_ignore_ascii_case("none") {
                    same_site = Some("None");
                }
            }
        }
    }

    let mut obj = serde_json::Map::new();
    obj.insert("name".into(), Value::String(name.to_string()));
    obj.insert("value".into(), Value::String(value.to_string()));
    obj.insert("secure".into(), Value::Bool(secure));
    obj.insert("httpOnly".into(), Value::Bool(http_only));
    if let Some(ss) = same_site {
        obj.insert("sameSite".into(), Value::String(ss.to_string()));
    }
    if let Some(d) = domain {
        obj.insert("domain".into(), Value::String(d));
        obj.insert("path".into(), Value::String(path.unwrap_or_else(|| "/".to_string())));
    } else {
        obj.insert("url".into(), Value::String(url.as_str().to_string()));
        if let Some(p) = path {
            obj.insert("path".into(), Value::String(p));
        }
    }
    Some(Value::Object(obj))
}

async fn has_required_cookies(
    cdp: &Arc<CdpClient>,
    ctx_id: &str,
    required: &[String],
) -> bool {
    if required.is_empty() {
        return true;
    }
    let Ok(res) = cdp
        .send(
            None,
            "Storage.getCookies",
            json!({ "browserContextId": ctx_id }),
            Duration::from_secs(3),
        )
        .await
    else {
        return false;
    };
    let Some(cookies) = res["cookies"].as_array() else {
        return false;
    };
    required.iter().all(|name| {
        cookies.iter().any(|c| {
            c["name"].as_str() == Some(name.as_str())
                && c["value"].as_str().is_some_and(|v| !v.is_empty())
        })
    })
}

async fn collect_context_cookies(
    cdp: &Arc<CdpClient>,
    ctx_id: &str,
    domains: &[String],
) -> Vec<String> {
    let Ok(res) = cdp
        .send(
            None,
            "Storage.getCookies",
            json!({ "browserContextId": ctx_id }),
            Duration::from_secs(3),
        )
        .await
    else {
        return Vec::new();
    };
    let Some(arr) = res["cookies"].as_array() else {
        return Vec::new();
    };
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as f64)
        .unwrap_or(0.0);
    let mut out = Vec::new();
    for c in arr {
        let Some(name) = c["name"].as_str() else { continue };
        let Some(value) = c["value"].as_str() else { continue };
        let Some(raw_domain) = c["domain"].as_str() else { continue };
        let host = raw_domain.trim_start_matches('.');
        let Ok(dom_url) = Url::parse(&format!("https://{host}/")) else {
            continue;
        };
        if !park_net::public_https(&dom_url) {
            continue;
        }
        if !domains.is_empty() && park_net::authorize(&dom_url, domains).is_err() {
            continue;
        }
        let path = c["path"].as_str().unwrap_or("/");
        let secure = c["secure"].as_bool().unwrap_or(false);
        let http_only = c["httpOnly"].as_bool().unwrap_or(false);
        let expires = c["expires"].as_f64().unwrap_or(-1.0);

        // Preserve __Host- / __Secure- prefix semantics expected by park-net::parse_webview_cookie.
        if name.starts_with("__Host-") && (!secure || path != "/") {
            continue;
        }
        if name.starts_with("__Secure-") && !secure {
            continue;
        }

        let mut line = format!("{name}={value}; Path={path}");
        if !name.starts_with("__Host-") && raw_domain.starts_with('.') {
            line.push_str(&format!("; Domain={host}"));
        }
        if secure {
            line.push_str("; Secure");
        }
        if http_only {
            line.push_str("; HttpOnly");
        }
        if expires > now_secs + 1.0 {
            let max_age = (expires - now_secs).round().min(315_360_000.0) as i64;
            line.push_str(&format!("; Max-Age={max_age}"));
        }
        out.push(line);
        if out.len() >= 512 {
            break;
        }
    }
    out
}

pub struct CdpSourceBrowser {
    rt: tokio::runtime::Runtime,
    mgr: Arc<BrowserManager>,
}

impl CdpSourceBrowser {
    pub fn new(cache_dir: &Path, proxy_url: String) -> Self {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("park-cdp-browser")
            .enable_all()
            .build()
            .expect("cdp browser tokio runtime init failed");
        let mgr = Arc::new(BrowserManager::new(cache_dir.to_path_buf(), proxy_url));
        Self { rt, mgr }
    }
}

impl SourceBrowser for CdpSourceBrowser {
    fn request(&self, source: String, payload: String) -> String {
        self.rt.block_on(self.mgr.execute(source, payload))
    }
}

impl Drop for CdpSourceBrowser {
    fn drop(&mut self) {
        let mgr = self.mgr.clone();
        self.rt.block_on(async move {
            mgr.shutdown().await;
        });
    }
}
