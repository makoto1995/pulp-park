use axum::{
    http::{HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use park_ffi::{ManualRead, ProgressStore, SourceFailure, SourceService, StorageError};
use park_net::{Sessions, Transport};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering},
        Arc, Mutex, RwLock,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::AppHandle;
use tokio::sync::broadcast;

pub const MEDIA_AUTH_MAX_ENTRIES: usize = 32_768;
pub const MEDIA_TOKEN_MAX_ENTRIES: usize = 32_768;
const MEDIA_INLINE_MAX_ENTRIES: usize = 256;
pub const MEDIA_COVER_TTL_MS: u64 = 24 * 3600_000;
pub const MEDIA_EPHEMERAL_TTL_MS: u64 = 6 * 3600_000;
const COMIC_CHAPTER_MAX_ENTRIES: usize = 32;

#[derive(Clone)]
#[allow(dead_code)]
pub struct MediaAuthRecord {
    pub source: String,
    pub url: String,
    pub resource_key: String,
    pub expires_at: u64,
    pub last_used_at: u64,
    pub pinned_cover: bool,
    pub headers: Option<HashMap<String, String>>,
    pub local_url: Option<String>,
    pub comic_page: Option<(String, i32)>,
    pub chunk_resource: Option<Value>,
    pub inline_bytes: Option<(String, Vec<u8>)>,
    pub issued_token: Option<String>,
}

pub fn is_stream_media_url(url: &str, headers: Option<&HashMap<String, String>>) -> bool {
    if headers
        .and_then(|h| h.get("x-hp-stream"))
        .is_some_and(|v| v == "1")
    {
        return true;
    }
    let path_lower = url::Url::parse(url)
        .ok()
        .map(|u| u.path().to_ascii_lowercase())
        .unwrap_or_default();
    path_lower.ends_with(".mp4")
        || path_lower.ends_with(".webm")
        || path_lower.ends_with(".m3u8")
        || path_lower.ends_with(".mov")
        || path_lower.ends_with(".mp3")
        || path_lower.ends_with(".m4a")
        || path_lower.ends_with(".wav")
        || path_lower.ends_with(".flac")
        || path_lower.ends_with(".ogg")
        || path_lower.ends_with(".aac")
        || path_lower.ends_with(".opus")
}

pub fn is_pinned_cover_key(resource_key: &str) -> bool {
    resource_key.starts_with("cover:")
        || resource_key.starts_with("rank:")
        || resource_key.starts_with("sub-ev:")
        || resource_key.starts_with("post-preview:")
}

pub fn deterministic_media_auth_id(
    salt: &str,
    source: &str,
    resource_key: &str,
    url: &str,
    headers: Option<&HashMap<String, String>>,
) -> String {
    let mut h = Sha256::new();
    h.update(b"PulpPark MediaAuth v1\0");
    h.update(salt.as_bytes());
    h.update(b"\0");
    h.update(source.as_bytes());
    h.update(b"\0");
    h.update(resource_key.as_bytes());
    h.update(b"\0");
    h.update(url.as_bytes());
    if let Some(map) = headers {
        let mut pairs: Vec<(&String, &String)> = map.iter().collect();
        pairs.sort_by(|a, b| a.0.cmp(b.0));
        for (k, v) in pairs {
            h.update(b"\0");
            h.update(k.as_bytes());
            h.update(b"=");
            h.update(v.as_bytes());
        }
    }
    let digest = hex_encode(&h.finalize());
    format!("auth_{}", &digest[..24])
}

/// Evict expired records first; if still at or above `max_entries`, evict the oldest
/// ~25% by `(pinned_cover, last_used_at)` so non-cover ephemeral records (like comic pages)
/// are reclaimed before long-lived gallery/list covers. Never wipes the entire map.
pub fn prune_media_map(
    map: &mut HashMap<String, MediaAuthRecord>,
    max_entries: usize,
    now: u64,
) {
    if map.len() < max_entries {
        return;
    }
    map.retain(|_, v| v.expires_at > now);
    if map.len() < max_entries {
        return;
    }
    let keep = (max_entries * 3 / 4).min(max_entries.saturating_sub(1));
    let drop_n = map.len().saturating_sub(keep);
    if drop_n == 0 {
        return;
    }
    let mut order: Vec<(String, bool, u64)> = map
        .iter()
        .map(|(k, v)| (k.clone(), v.pinned_cover, v.last_used_at))
        .collect();
    order.sort_by_key(|(_, pinned, last_used)| (*pinned, *last_used));
    for (key, _, _) in order.into_iter().take(drop_n) {
        map.remove(&key);
    }
}

fn prune_inline_media_entries(map: &mut HashMap<String, MediaAuthRecord>, max_inline: usize) {
    let mut inline: Vec<(String, u64)> = map
        .iter()
        .filter(|(_, v)| v.inline_bytes.is_some())
        .map(|(k, v)| (k.clone(), v.last_used_at))
        .collect();
    if inline.len() < max_inline {
        return;
    }
    inline.sort_by_key(|(_, last_used)| *last_used);
    let drop_n = inline.len().saturating_sub(max_inline / 2);
    for (key, _) in inline.into_iter().take(drop_n) {
        map.remove(&key);
    }
}

#[derive(Clone, Debug)]
pub struct VoiceNodeMeta {
    pub chapter_id: String,
    pub title: String,
    pub node_type: String,
    pub directory_id: String,
    pub subtitle_ids: Vec<String>,
    pub subtitle_language: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct AccountStatusSnapshot {
    #[serde(rename = "loggedIn")]
    pub logged_in: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub configured: bool,
    #[serde(rename = "updatedAt")]
    pub updated_at: u64,
}

const MAX_LOG_MEMORY: usize = 2000;
const MAX_LOG_FILE_BYTES: u64 = 512 * 1024;

#[derive(Clone, Serialize, Deserialize)]
pub struct DiagnosticEntry {
    pub at: String,
    pub level: String,
    pub event: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(rename = "durationMs", skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation: Option<String>,
}

pub fn sanitize_source_key(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    if trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

pub fn sanitize_error_code(raw: &str) -> Option<String> {
    let upper = raw.trim().to_ascii_uppercase();
    if upper.is_empty() || upper.len() > 48 {
        return None;
    }
    if upper
        .bytes()
        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
    {
        Some(upper)
    } else {
        None
    }
}

pub fn sanitize_operation(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 96 || trimmed.contains('?') {
        return None;
    }
    if trimmed.bytes().all(|b| {
        b.is_ascii_alphanumeric()
            || matches!(b, b' ' | b'/' | b'_' | b'-' | b':' | b'{' | b'}' | b'.')
    }) {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn is_allowed_log_level(level: &str) -> bool {
    matches!(level, "info" | "warn" | "error")
}

fn is_allowed_log_event(event: &str) -> bool {
    matches!(
        event,
        "app.started"
            | "api.error"
            | "source.error"
            | "auth.login"
            | "auth.logout"
            | "auth.sync"
            | "auth.complete"
            | "auth.verify"
            | "subscription.check"
            | "download.error"
            | "download.export"
            | "app.update_check"
            | "logs.exported"
    )
}

fn sanitize_timestamp(at: &str) -> Option<String> {
    let trimmed = at.trim();
    if trimmed.len() >= 19
        && trimmed.len() <= 40
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'-' | b':' | b'T' | b'.' | b'Z' | b'+'))
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn sanitize_entry(raw: DiagnosticEntry) -> Option<DiagnosticEntry> {
    let at = sanitize_timestamp(&raw.at)?;
    if !is_allowed_log_level(&raw.level) || !is_allowed_log_event(&raw.event) {
        return None;
    }
    Some(DiagnosticEntry {
        at,
        level: raw.level,
        event: raw.event,
        source: raw.source.as_deref().and_then(sanitize_source_key),
        code: raw.code.as_deref().and_then(sanitize_error_code),
        status: raw.status.filter(|s| (100..=599).contains(s)),
        duration_ms: raw.duration_ms,
        count: raw.count,
        operation: raw.operation.as_deref().and_then(sanitize_operation),
    })
}

fn log_file_paths(support_dir: &Path) -> (PathBuf, PathBuf) {
    let dir = support_dir.join("logs");
    (dir.join("runtime.jsonl"), dir.join("runtime.jsonl.1"))
}

fn load_persisted_logs(support_dir: &Path) -> Vec<DiagnosticEntry> {
    let (current, rotated) = log_file_paths(support_dir);
    let mut entries = Vec::new();
    for path in [&rotated, &current] {
        if let Ok(text) = fs::read_to_string(path) {
            for line in text.lines() {
                if line.trim().is_empty() {
                    continue;
                }
                if let Ok(parsed) = serde_json::from_str::<DiagnosticEntry>(line) {
                    if let Some(safe) = sanitize_entry(parsed) {
                        entries.push(safe);
                    }
                }
            }
        }
    }
    if entries.len() > MAX_LOG_MEMORY {
        let drop_n = entries.len() - MAX_LOG_MEMORY;
        entries.drain(0..drop_n);
    }
    entries
}

fn append_persisted_log(support_dir: &Path, entry: &DiagnosticEntry) {
    let (current, rotated) = log_file_paths(support_dir);
    if let Some(parent) = current.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let Ok(line) = serde_json::to_string(entry) else {
        return;
    };
    let line_len = (line.len() + 1) as u64;
    if let Ok(meta) = fs::metadata(&current) {
        if meta.len().saturating_add(line_len) > MAX_LOG_FILE_BYTES {
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(&current, &rotated);
        }
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&current) {
        let _ = writeln!(f, "{line}");
    }
}

#[derive(Clone, Debug)]
pub struct SyncedWebviewCookie {
    pub domain: Option<String>,
    pub name: String,
    pub value: String,
    pub raw_header: Option<String>,
}

#[derive(Clone)]
#[allow(dead_code)]
pub struct LoginWindowSession {
    pub id: String,
    pub source: String,
    pub url: String,
    pub mode: String,
    pub status: String,
    pub window_label: String,
    pub document: Option<Arc<park_ffi::SiteDocumentSession>>,
    pub android_cookies: Vec<SyncedWebviewCookie>,
    pub android_storage: HashMap<String, String>,
    pub android_url: Option<String>,
    pub android_ua: Option<String>,
    pub android_ready: bool,
    pub android_seed_consumed: bool,
}

#[derive(Clone)]
#[allow(dead_code)]
pub struct NativeWebPlayerSession {
    pub source: String,
    pub url: String,
    pub window_label: String,
}

#[derive(Clone)]
#[allow(dead_code)]
pub struct NativeGameSession {
    pub source: String,
    pub work_id: String,
    pub url: String,
    pub window_label: String,
    pub profile_dir: PathBuf,
    pub flash_origin: Option<String>,
    pub flash_player_path: Option<String>,
    pub flash_movie_path: Option<String>,
}

pub struct AppState {
    pub support_dir: PathBuf,
    pub park_root: PathBuf,
    pub cache_dir: PathBuf,
    pub downloads_dir: PathBuf,
    pub proxy: String,
    pub store: Arc<ProgressStore>,
    pub service: Arc<SourceService>,
    pub transport: Arc<Transport>,
    pub sessions: Arc<Sessions>,
    pub tauri_handle: RwLock<Option<AppHandle>>,
    pub loopback_port: AtomicU16,
    pub session_id: String,
    pub csrf_token: String,
    pub locked: AtomicBool,
    pub settings_version: AtomicU64,
    pub settings: RwLock<Value>,
    pub events_tx: broadcast::Sender<Value>,
    pub media_auth_salt: String,
    pub media_auths: Mutex<HashMap<String, MediaAuthRecord>>,
    pub media_tokens: Mutex<HashMap<String, MediaAuthRecord>>,
    pub manifest_cache: Mutex<HashMap<String, Value>>,
    pub work_cache: Mutex<HashMap<(String, String), Value>>,
    pub post_cache: Mutex<HashMap<(String, String), Value>>,
    pub playback_sessions: Mutex<HashMap<String, Arc<park_ffi::PlaybackSession>>>,
    pub video_lines_cache: Mutex<HashMap<(String, String, String), Arc<park_ffi::VideoLines>>>,
    pub comic_chapters: Mutex<HashMap<String, (Arc<park_ffi::ChapterImages>, u64)>>,
    pub voice_nodes: Mutex<HashMap<(String, String, String), VoiceNodeMeta>>,
    pub voice_dir_children: Mutex<HashMap<(String, String, String), Vec<String>>>,
    pub icon_neg_cache: Mutex<HashMap<String, u64>>,
    pub login_sessions: Mutex<HashMap<String, LoginWindowSession>>,
    pub web_players: Mutex<HashMap<String, NativeWebPlayerSession>>,
    pub game_sessions: Mutex<HashMap<String, NativeGameSession>>,
    pub game_offers_cache: Mutex<HashMap<(String, String), Arc<park_ffi::GameOffers>>>,
    pub plugin_offers: Mutex<HashMap<String, (Arc<park_ffi::PluginOffer>, Value, u64)>>,
    pub verifications: Mutex<HashMap<String, Arc<ManualRead>>>,
    pub active_downloads: Mutex<HashMap<(String, String), Arc<park_ffi::Request>>>,
    pub account_snapshots: Mutex<HashMap<String, AccountStatusSnapshot>>,
    pub logs: Mutex<Vec<DiagnosticEntry>>,
    pub android_browser: Option<Arc<crate::android_browser_bridge::AndroidBrowserBridge>>,
    pub next_id: AtomicU64,
}

impl AppState {
    pub fn new(
        support_dir: PathBuf,
        cache_dir: PathBuf,
        proxy: String,
        system_roots: Vec<Vec<u8>>,
        store: Arc<ProgressStore>,
        service: Arc<SourceService>,
        android_browser: Option<Arc<crate::android_browser_bridge::AndroidBrowserBridge>>,
    ) -> Arc<Self> {
        let park_root = support_dir.join("park");
        let downloads_dir = park_root.join("downloads");
        let _ = fs::create_dir_all(&downloads_dir);
        let _ = fs::create_dir_all(cache_dir.join("source-icons"));

        let settings = load_settings_file(&park_root);
        let proxy_url = (!proxy.is_empty())
            .then(|| url::Url::parse(&proxy).ok())
            .flatten();
        let transport = Arc::new(
            Transport::with_system_trust(proxy_url.clone(), system_roots).unwrap_or_else(|_| {
                Transport::new(proxy_url, Transport::public_roots())
                    .or_else(|_| Transport::new(None, Transport::public_roots()))
                    .expect("default transport")
            }),
        );
        let sessions = Arc::new(Sessions::new(&park_root));

        let session_id = random_hex(16);
        let csrf_token = random_hex(16);
        let media_auth_salt = random_hex(16);
        let (events_tx, _) = broadcast::channel(256);

        let initial_logs = load_persisted_logs(&support_dir);
        let initial_accounts = load_account_snapshots(&park_root);

        Arc::new(Self {
            support_dir,
            park_root,
            cache_dir,
            downloads_dir,
            proxy,
            store,
            service,
            transport,
            sessions,
            tauri_handle: RwLock::new(None),
            loopback_port: AtomicU16::new(0),
            session_id,
            csrf_token,
            locked: AtomicBool::new(false),
            settings_version: AtomicU64::new(1),
            settings: RwLock::new(settings),
            events_tx,
            media_auth_salt,
            media_auths: Mutex::new(HashMap::new()),
            media_tokens: Mutex::new(HashMap::new()),
            manifest_cache: Mutex::new(HashMap::new()),
            work_cache: Mutex::new(HashMap::new()),
            post_cache: Mutex::new(HashMap::new()),
            playback_sessions: Mutex::new(HashMap::new()),
            video_lines_cache: Mutex::new(HashMap::new()),
            comic_chapters: Mutex::new(HashMap::new()),
            voice_nodes: Mutex::new(HashMap::new()),
            voice_dir_children: Mutex::new(HashMap::new()),
            icon_neg_cache: Mutex::new(HashMap::new()),
            login_sessions: Mutex::new(HashMap::new()),
            web_players: Mutex::new(HashMap::new()),
            game_sessions: Mutex::new(HashMap::new()),
            game_offers_cache: Mutex::new(HashMap::new()),
            plugin_offers: Mutex::new(HashMap::new()),
            verifications: Mutex::new(HashMap::new()),
            active_downloads: Mutex::new(HashMap::new()),
            account_snapshots: Mutex::new(initial_accounts),
            logs: Mutex::new(initial_logs),
            android_browser,
            next_id: AtomicU64::new(1),
        })
    }

    pub fn req_id(&self) -> String {
        format!("req-{}", self.next_id.fetch_add(1, Ordering::Relaxed))
    }

    pub fn store_plugin_offer(
        &self,
        key: Option<String>,
        offer: Arc<park_ffi::PluginOffer>,
        meta: Value,
    ) -> (String, u64) {
        let now = now_ms();
        let expires = now + 10 * 60 * 1000;
        let id = key.unwrap_or_else(|| format!("cand_{}", random_hex(12)));
        let mut guard = self.plugin_offers.lock().unwrap();
        guard.retain(|_, (_, _, exp)| *exp > now);
        guard.insert(id.clone(), (offer, meta, expires));
        (id, expires)
    }

    pub fn take_plugin_offer(&self, id: &str) -> Option<(Arc<park_ffi::PluginOffer>, Value)> {
        let now = now_ms();
        let mut guard = self.plugin_offers.lock().unwrap();
        guard.retain(|_, (_, _, exp)| *exp > now);
        guard.remove(id).map(|(offer, meta, _)| (offer, meta))
    }

    pub fn emit_event(&self, event_type: &str, payload: Value) {
        let evt = json!({
            "eventId": self.req_id(),
            "eventType": event_type,
            "createdAt": iso_now(),
            "payload": payload,
        });
        let _ = self.events_tx.send(evt);
    }

    pub fn emit_download_event(&self, payload: Value) {
        self.emit_event("download.statusChanged", payload.clone());
        self.emit_event("download.updated", payload);
    }

    pub fn log(&self, level: &str, event: &str, source: Option<&str>, code: Option<&str>, status: Option<u16>) {
        self.log_detail(level, event, source, code, status, None, None, None);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn log_detail(
        &self,
        level: &str,
        event: &str,
        source: Option<&str>,
        code: Option<&str>,
        status: Option<u16>,
        duration_ms: Option<u64>,
        count: Option<u64>,
        operation: Option<&str>,
    ) {
        let Some(entry) = sanitize_entry(DiagnosticEntry {
            at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            level: level.to_string(),
            event: event.to_string(),
            source: source.map(str::to_string),
            code: code.map(str::to_string),
            status,
            duration_ms,
            count,
            operation: operation.map(str::to_string),
        }) else {
            return;
        };
        if let Ok(mut guard) = self.logs.lock() {
            guard.push(entry.clone());
            if guard.len() > MAX_LOG_MEMORY {
                let drop_n = guard.len() - MAX_LOG_MEMORY;
                guard.drain(0..drop_n);
            }
            append_persisted_log(&self.support_dir, &entry);
        }
    }

    pub fn snapshot_logs(&self, limit: usize) -> Vec<DiagnosticEntry> {
        let bounded = limit.clamp(1, MAX_LOG_MEMORY);
        self.logs
            .lock()
            .map(|guard| guard.iter().rev().take(bounded).cloned().collect())
            .unwrap_or_default()
    }

    pub fn log_count(&self) -> usize {
        self.logs.lock().map(|g| g.len()).unwrap_or(0)
    }

    pub fn clear_logs(&self) {
        if let Ok(mut guard) = self.logs.lock() {
            guard.clear();
            let (current, rotated) = log_file_paths(&self.support_dir);
            let _ = fs::remove_file(current);
            let _ = fs::remove_file(rotated);
        }
    }

    pub fn pin_path(&self) -> PathBuf {
        self.support_dir.join("app-lock.pin")
    }

    pub fn has_pin(&self) -> bool {
        self.pin_path().is_file()
    }

    pub fn pin_digest(&self, pin: &str) -> String {
        let mut h = Sha256::new();
        h.update(b"HentaiPark Tauri PIN v1\0");
        if let Ok(key) = fs::read(self.support_dir.join("device.key")) {
            h.update(&key);
        }
        h.update(pin.as_bytes());
        hex_encode(&h.finalize())
    }

    pub fn insert_media_token(&self, token: String, rec: MediaAuthRecord) {
        if let Ok(mut tmap) = self.media_tokens.lock() {
            let now = now_ms();
            if !tmap.contains_key(&token) {
                prune_media_map(&mut tmap, MEDIA_TOKEN_MAX_ENTRIES, now);
            }
            tmap.insert(token, rec);
        }
    }

    pub fn touch_and_get_media_auth(&self, auth_id: &str) -> Option<MediaAuthRecord> {
        let now = now_ms();
        let mut map = self.media_auths.lock().ok()?;
        let rec = map.get_mut(auth_id)?;
        let ttl = if rec.pinned_cover {
            MEDIA_COVER_TTL_MS
        } else {
            MEDIA_EPHEMERAL_TTL_MS
        };
        rec.last_used_at = now;
        rec.expires_at = rec.expires_at.max(now + ttl);
        Some(rec.clone())
    }

    pub fn touch_and_get_media_record(&self, token: &str) -> Option<MediaAuthRecord> {
        let now = now_ms();
        if let Ok(mut tmap) = self.media_tokens.lock() {
            if let Some(rec) = tmap.get_mut(token) {
                let ttl = if rec.pinned_cover {
                    MEDIA_COVER_TTL_MS
                } else {
                    MEDIA_EPHEMERAL_TTL_MS
                };
                rec.last_used_at = now;
                rec.expires_at = rec.expires_at.max(now + ttl);
                return Some(rec.clone());
            }
        }
        if let Ok(mut amap) = self.media_auths.lock() {
            if let Some(rec) = amap.get_mut(token) {
                let ttl = if rec.pinned_cover {
                    MEDIA_COVER_TTL_MS
                } else {
                    MEDIA_EPHEMERAL_TTL_MS
                };
                rec.last_used_at = now;
                rec.expires_at = rec.expires_at.max(now + ttl);
                return Some(rec.clone());
            }
        }
        None
    }

    /// Server-side recovery for evicted/stale cover authorizations: only resolves
    /// server-stored cover URLs from `work_cache` or SQLite `stored_work`, never client URLs.
    pub fn reauthorize_stored_cover(
        &self,
        source: &str,
        resource_key: &str,
    ) -> Option<MediaAuthRecord> {
        let prefix = format!("cover:{source}:");
        let work_id = resource_key.strip_prefix(&prefix)?;
        if work_id.is_empty() {
            return None;
        }
        let mut cover_url = self
            .get_cached_work(source, work_id)
            .and_then(|w| {
                w["cover"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            });
        if cover_url.is_none() {
            if let Ok(Some(raw)) = self
                .store
                .stored_work(source.to_string(), work_id.to_string())
            {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    cover_url = val["cover"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                }
            }
        }
        let url = cover_url?;
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            return None;
        }
        let auth = self.authorize_media(source, resource_key, &url, None);
        let auth_id = auth["authorizationId"].as_str()?;
        self.touch_and_get_media_auth(auth_id)
    }

    pub fn put_comic_chapter(&self, handle_id: String, ch: Arc<park_ffi::ChapterImages>) {
        if let Ok(mut map) = self.comic_chapters.lock() {
            let now = now_ms();
            if !map.contains_key(&handle_id) && map.len() >= COMIC_CHAPTER_MAX_ENTRIES {
                let drop_n = (map.len() + 1).saturating_sub(COMIC_CHAPTER_MAX_ENTRIES);
                let mut order: Vec<(String, u64)> = map
                    .iter()
                    .map(|(k, (_, ts))| (k.clone(), *ts))
                    .collect();
                order.sort_by_key(|(_, ts)| *ts);
                for (k, _) in order.into_iter().take(drop_n.max(1)) {
                    map.remove(&k);
                }
            }
            map.insert(handle_id, (ch, now));
        }
    }

    pub fn get_comic_chapter(&self, handle_id: &str) -> Option<Arc<park_ffi::ChapterImages>> {
        let mut map = self.comic_chapters.lock().ok()?;
        let entry = map.get_mut(handle_id)?;
        entry.1 = now_ms();
        Some(entry.0.clone())
    }

    pub fn authorize_media(
        &self,
        source: &str,
        resource_key: &str,
        url: &str,
        headers: Option<HashMap<String, String>>,
    ) -> Value {
        let is_stream = is_stream_media_url(url, headers.as_ref());
        let pinned_cover = !is_stream && is_pinned_cover_key(resource_key);
        let now = now_ms();
        let ttl = if is_stream {
            MEDIA_EPHEMERAL_TTL_MS
        } else {
            MEDIA_COVER_TTL_MS
        };
        let expires_at = now + ttl;
        let auth_id = deterministic_media_auth_id(
            &self.media_auth_salt,
            source,
            resource_key,
            url,
            headers.as_ref(),
        );
        if let Ok(mut map) = self.media_auths.lock() {
            if let Some(existing) = map.get_mut(&auth_id) {
                existing.last_used_at = now;
                existing.expires_at = existing.expires_at.max(expires_at);
                existing.pinned_cover = existing.pinned_cover || pinned_cover;
            } else {
                prune_media_map(&mut map, MEDIA_AUTH_MAX_ENTRIES, now);
                let rec = MediaAuthRecord {
                    source: source.to_string(),
                    url: url.to_string(),
                    resource_key: resource_key.to_string(),
                    expires_at,
                    last_used_at: now,
                    pinned_cover,
                    headers,
                    local_url: None,
                    comic_page: None,
                    chunk_resource: None,
                    inline_bytes: None,
                    issued_token: None,
                };
                map.insert(auth_id.clone(), rec);
            }
        }
        if is_stream {
            json!({
                "source": source,
                "resourceKey": resource_key,
                "authorizationId": auth_id,
            })
        } else {
            json!({
                "source": source,
                "resourceKey": resource_key,
                "authorizationId": auth_id,
                "directUrl": format!("/api/v1/media/direct/{}", auth_id),
            })
        }
    }

    pub fn authorize_direct_media(&self, source: &str, resource_key: &str, local_url: &str) -> Value {
        let auth_id = format!("dir_{}", random_hex(12));
        let now = now_ms();
        let expires_at = now + MEDIA_EPHEMERAL_TTL_MS;
        let rec = MediaAuthRecord {
            source: source.to_string(),
            url: local_url.to_string(),
            resource_key: resource_key.to_string(),
            expires_at,
            last_used_at: now,
            pinned_cover: false,
            headers: None,
            local_url: Some(local_url.to_string()),
            comic_page: None,
            chunk_resource: None,
            inline_bytes: None,
            issued_token: Some(auth_id.clone()),
        };
        if let Ok(mut map) = self.media_auths.lock() {
            prune_media_map(&mut map, MEDIA_AUTH_MAX_ENTRIES, now);
            map.insert(auth_id.clone(), rec.clone());
        }
        self.insert_media_token(auth_id.clone(), rec);
        json!({
            "source": source,
            "resourceKey": resource_key,
            "authorizationId": auth_id,
            "directUrl": format!("/api/v1/media/direct/{}", auth_id),
        })
    }

    pub fn authorize_comic_page(
        &self,
        source: &str,
        resource_key: &str,
        chapter_handle: &str,
        page_index: i32,
    ) -> Value {
        let auth_id = format!("pg_{}", random_hex(12));
        let now = now_ms();
        let expires_at = now + MEDIA_EPHEMERAL_TTL_MS;
        let rec = MediaAuthRecord {
            source: source.to_string(),
            url: String::new(),
            resource_key: resource_key.to_string(),
            expires_at,
            last_used_at: now,
            pinned_cover: false,
            headers: None,
            local_url: None,
            comic_page: Some((chapter_handle.to_string(), page_index)),
            chunk_resource: None,
            inline_bytes: None,
            issued_token: Some(auth_id.clone()),
        };
        if let Ok(mut map) = self.media_auths.lock() {
            prune_media_map(&mut map, MEDIA_AUTH_MAX_ENTRIES, now);
            map.insert(auth_id.clone(), rec.clone());
        }
        self.insert_media_token(auth_id.clone(), rec);
        json!({
            "source": source,
            "resourceKey": resource_key,
            "authorizationId": auth_id,
            "directUrl": format!("/api/v1/media/direct/{}", auth_id),
        })
    }

    pub fn authorize_chunk_media(
        &self,
        source: &str,
        resource_key: &str,
        resource: Value,
    ) -> Value {
        let auth_id = format!("chk_{}", random_hex(12));
        let now = now_ms();
        let pinned_cover = is_pinned_cover_key(resource_key);
        let expires_at = now + if pinned_cover {
            MEDIA_COVER_TTL_MS
        } else {
            MEDIA_EPHEMERAL_TTL_MS
        };
        let rec = MediaAuthRecord {
            source: source.to_string(),
            url: String::new(),
            resource_key: resource_key.to_string(),
            expires_at,
            last_used_at: now,
            pinned_cover,
            headers: None,
            local_url: None,
            comic_page: None,
            chunk_resource: Some(resource),
            inline_bytes: None,
            issued_token: Some(auth_id.clone()),
        };
        if let Ok(mut map) = self.media_auths.lock() {
            prune_media_map(&mut map, MEDIA_AUTH_MAX_ENTRIES, now);
            map.insert(auth_id.clone(), rec.clone());
        }
        self.insert_media_token(auth_id.clone(), rec);
        json!({
            "source": source,
            "resourceKey": resource_key,
            "authorizationId": auth_id,
            "directUrl": format!("/api/v1/media/direct/{}", auth_id),
        })
    }

    pub fn authorize_inline_media(
        &self,
        source: &str,
        resource_key: &str,
        mime: &str,
        bytes: Vec<u8>,
    ) -> Value {
        let auth_id = format!("inl_{}", random_hex(12));
        let now = now_ms();
        let expires_at = now + MEDIA_EPHEMERAL_TTL_MS;
        let rec = MediaAuthRecord {
            source: source.to_string(),
            url: String::new(),
            resource_key: resource_key.to_string(),
            expires_at,
            last_used_at: now,
            pinned_cover: false,
            headers: None,
            local_url: None,
            comic_page: None,
            chunk_resource: None,
            inline_bytes: Some((mime.to_string(), bytes)),
            issued_token: Some(auth_id.clone()),
        };
        if let Ok(mut map) = self.media_auths.lock() {
            prune_inline_media_entries(&mut map, MEDIA_INLINE_MAX_ENTRIES);
            prune_media_map(&mut map, MEDIA_AUTH_MAX_ENTRIES, now);
            map.insert(auth_id.clone(), rec.clone());
        }
        if let Ok(mut tmap) = self.media_tokens.lock() {
            prune_inline_media_entries(&mut tmap, MEDIA_INLINE_MAX_ENTRIES);
            prune_media_map(&mut tmap, MEDIA_TOKEN_MAX_ENTRIES, now);
            tmap.insert(auth_id.clone(), rec);
        }
        json!({
            "source": source,
            "resourceKey": resource_key,
            "authorizationId": auth_id,
            "directUrl": format!("/api/v1/media/direct/{}", auth_id),
        })
    }

    pub fn cache_voice_directory_nodes(
        &self,
        source: &str,
        work_id: &str,
        directory_id: &str,
        nodes: &[VoiceNodeMeta],
        append: bool,
    ) {
        if let Ok(mut map) = self.voice_nodes.lock() {
            if map.len() > 16384 {
                map.clear();
            }
            for node in nodes {
                map.insert(
                    (
                        source.to_string(),
                        work_id.to_string(),
                        node.chapter_id.clone(),
                    ),
                    node.clone(),
                );
            }
        }
        if let Ok(mut dirs) = self.voice_dir_children.lock() {
            if dirs.len() > 2048 {
                dirs.clear();
            }
            let key = (
                source.to_string(),
                work_id.to_string(),
                directory_id.to_string(),
            );
            let entry = dirs.entry(key).or_default();
            if !append {
                entry.clear();
            }
            for node in nodes {
                if !entry.contains(&node.chapter_id) {
                    entry.push(node.chapter_id.clone());
                }
            }
        }
    }

    pub fn get_voice_node(
        &self,
        source: &str,
        work_id: &str,
        chapter_id: &str,
    ) -> Option<VoiceNodeMeta> {
        self.voice_nodes
            .lock()
            .ok()?
            .get(&(
                source.to_string(),
                work_id.to_string(),
                chapter_id.to_string(),
            ))
            .cloned()
    }

    pub fn list_voice_dir_nodes(
        &self,
        source: &str,
        work_id: &str,
        directory_id: &str,
    ) -> Vec<VoiceNodeMeta> {
        let ids = match self.voice_dir_children.lock() {
            Ok(dirs) => dirs
                .get(&(
                    source.to_string(),
                    work_id.to_string(),
                    directory_id.to_string(),
                ))
                .cloned()
                .unwrap_or_default(),
            Err(_) => return Vec::new(),
        };
        let Ok(nodes) = self.voice_nodes.lock() else {
            return Vec::new();
        };
        ids.into_iter()
            .filter_map(|cid| {
                nodes
                    .get(&(source.to_string(), work_id.to_string(), cid))
                    .cloned()
            })
            .collect()
    }

    pub fn cache_work(&self, work: &Value) {
        if let (Some(src), Some(id)) = (work["source"].as_str(), work["workId"].as_str()) {
            if let Ok(mut map) = self.work_cache.lock() {
                if map.len() > 4096 {
                    map.clear();
                }
                map.insert((src.to_string(), id.to_string()), work.clone());
            }
        }
    }

    pub fn get_cached_work(&self, source: &str, work_id: &str) -> Option<Value> {
        self.work_cache
            .lock()
            .ok()?
            .get(&(source.to_string(), work_id.to_string()))
            .cloned()
    }

    pub fn cache_post(&self, source: &str, post_id: &str, post: Value) {
        if let Ok(mut map) = self.post_cache.lock() {
            if map.len() > 2048 {
                map.clear();
            }
            map.insert((source.to_string(), post_id.to_string()), post);
        }
    }

    pub fn get_cached_post(&self, source: &str, post_id: &str) -> Option<Value> {
        self.post_cache
            .lock()
            .ok()?
            .get(&(source.to_string(), post_id.to_string()))
            .cloned()
    }

    pub fn invalidate_manifest(&self, source: &str) {
        if let Ok(mut map) = self.manifest_cache.lock() {
            map.remove(source);
        }
    }

    pub fn clear_manifest_cache(&self) {
        if let Ok(mut map) = self.manifest_cache.lock() {
            map.clear();
        }
    }

    pub fn record_account_snapshot(
        &self,
        source: &str,
        logged_in: bool,
        name: Option<&str>,
        configured: bool,
    ) {
        let clean_name = name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let snap = AccountStatusSnapshot {
            logged_in,
            name: if logged_in { clean_name } else { None },
            configured: logged_in || configured,
            updated_at: now_ms(),
        };
        let to_save = if let Ok(mut guard) = self.account_snapshots.lock() {
            guard.insert(source.to_string(), snap);
            Some(guard.clone())
        } else {
            None
        };
        if let Some(map) = to_save {
            save_account_snapshots(&self.park_root, &map);
        }
    }

    pub fn account_status_summary(&self, source: &str, manifest: &Value) -> Option<Value> {
        let account_spec = manifest.get("account").and_then(Value::as_object)?;

        // 1. Read local plugin persisted state (source_state_<key>.json) without any network I/O.
        let mut store_logged_in = false;
        let mut store_name: Option<String> = None;
        let state_file = self.park_root.join(format!("source_state_{source}.json"));
        if let Ok(bytes) = park_storage::privacy::read(&state_file) {
            if let Ok(parsed) = serde_json::from_slice::<Value>(&bytes) {
                let data = &parsed["data"];
                if let Some(acc) = data.get("account").and_then(Value::as_object) {
                    if acc.get("loggedIn").and_then(Value::as_bool) != Some(false) {
                        store_logged_in = true;
                        store_name = acc
                            .get("name")
                            .or_else(|| acc.get("username"))
                            .or_else(|| acc.get("screenName"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                            .or_else(|| {
                                acc.get("id")
                                    .and_then(|v| {
                                        v.as_str()
                                            .map(str::to_string)
                                            .or_else(|| v.as_i64().map(|n| n.to_string()))
                                    })
                                    .filter(|s| !s.trim().is_empty())
                                    .map(|id| format!("会员 {id}"))
                            });
                    }
                } else if data["token"]
                    .as_str()
                    .is_some_and(|s| !s.trim().is_empty())
                    || data["managedAccount"]["token"]
                        .as_str()
                        .is_some_and(|s| !s.trim().is_empty())
                {
                    store_logged_in = true;
                    store_name = data["name"]
                        .as_str()
                        .or_else(|| data["managedAccount"]["name"].as_str())
                        .or_else(|| data["managedAccount"]["email"].as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                } else if data["fanslyLoggedIn"].as_bool() == Some(true)
                    || data["fanslyToken"]
                        .as_str()
                        .is_some_and(|s| !s.trim().is_empty())
                {
                    store_logged_in = true;
                } else if data.get("session").is_some_and(|v| {
                    !v.is_null() && v.as_str().map(|s| !s.trim().is_empty()).unwrap_or(true)
                }) {
                    store_logged_in = true;
                }
            }
        }

        // 2. Check local isolated cookie partition for this source.
        let req_cookies: Vec<String> = account_spec
            .get("requiredCookies")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| {
                        v.as_str()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                    })
                    .collect()
            })
            .unwrap_or_default();
        let is_cookie_account = account_spec.get("type").and_then(Value::as_str) == Some("cookies");
        let mut has_required_cookies = false;
        let mut has_any_cookie = false;
        if is_cookie_account {
            let probe = account_spec
                .get("cookieUrl")
                .and_then(Value::as_str)
                .or_else(|| manifest.get("homepage").and_then(Value::as_str))
                .and_then(|raw| url::Url::parse(raw).ok());
            if let Some(url) = probe {
                let domains = park_storage::cookies::declared_domains(manifest);
                if let Ok(sess) = self.sessions.partition(source, park_net::Purpose::Source) {
                    if let Ok(jar_cookies) = sess.cookies(&url, &domains) {
                        has_any_cookie = !jar_cookies.is_empty();
                        if !req_cookies.is_empty() {
                            has_required_cookies = req_cookies.iter().all(|k| {
                                jar_cookies
                                    .get(k)
                                    .is_some_and(|v| !v.trim().is_empty())
                            });
                        }
                    }
                }
            }
        }

        // 3. Merge with persisted verified status snapshot (covers cookie-only sites without requiredCookies).
        let cached = self
            .account_snapshots
            .lock()
            .ok()
            .and_then(|m| m.get(source).cloned());

        let logged_in = if is_cookie_account && !req_cookies.is_empty() {
            has_required_cookies
        } else if store_logged_in {
            true
        } else if cached.as_ref().is_some_and(|c| c.logged_in) {
            !is_cookie_account || has_any_cookie
        } else {
            false
        };

        let name = if logged_in {
            cached
                .as_ref()
                .filter(|c| c.logged_in)
                .and_then(|c| c.name.clone())
                .or(store_name)
        } else {
            None
        };

        let configured = logged_in
            || (cached.as_ref().is_some_and(|c| c.configured)
                && (!is_cookie_account || has_any_cookie))
            || (!req_cookies.is_empty() && has_required_cookies);

        Some(json!({
            "loggedIn": logged_in,
            "name": name,
            "configured": configured,
        }))
    }

    pub fn block_filter(&self) -> crate::block_filter::BlockFilter {
        let settings = self
            .settings
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| json!({}));
        crate::block_filter::BlockFilter::from_settings(&settings)
    }

    pub fn persist_settings(&self, next: &Value) -> Result<u64, std::io::Error> {
        let mut cleaned = next.clone();
        sanitize_settings_value(&mut cleaned);
        let _ = fs::create_dir_all(&self.park_root);
        let path = self.park_root.join("settings.json");
        let tmp = self.park_root.join("settings.json.tmp");
        let bytes = serde_json::to_vec_pretty(&cleaned).unwrap_or_else(|_| b"{}".to_vec());
        fs::write(&tmp, bytes)?;
        let _ = fs::rename(&tmp, &path).or_else(|_| fs::copy(&tmp, &path).map(|_| ()));
        let _ = fs::remove_file(&tmp);
        if let Ok(mut guard) = self.settings.write() {
            *guard = cleaned;
        }
        let ver = self.settings_version.fetch_add(1, Ordering::Relaxed) + 1;
        Ok(ver)
    }

    pub fn register_verification(&self, manual: Arc<ManualRead>) -> ApiError {
        let id = random_hex(16); // exactly 32 hex chars matching /^[\w-]{32}$/
        if let Ok(mut map) = self.verifications.lock() {
            if map.len() > 64 {
                map.clear();
            }
            map.insert(id.clone(), manual);
        }
        ApiError::with_details(
            StatusCode::FORBIDDEN,
            "VERIFICATION_REQUIRED",
            json!({ "verificationId": id }),
        )
    }

    pub fn manifest_value(&self, source: &str) -> Result<Value, ApiError> {
        if let Ok(map) = self.manifest_cache.lock() {
            if let Some(cached) = map.get(source) {
                return Ok(cached.clone());
            }
        }
        let req = park_ffi::Request::new();
        let text = self
            .service
            .source_manifest(source.to_string(), req)
            .map_err(ApiError::from)?;
        let mut val: Value = serde_json::from_str(&text)
            .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "PARSE"))?;
        // Align runtime manifest capabilities with the Web contract:
        // park_runtime.js omits capabilities.feed, which the Web SPA requires for /source/:key and /browse.
        let has_feeds = val["feeds"].as_array().is_some_and(|a| !a.is_empty());
        let has_rankings = val["rankings"].as_array().is_some_and(|a| !a.is_empty());
        if let Some(obj) = val.as_object_mut() {
            let caps = obj
                .entry("capabilities")
                .or_insert_with(|| json!({}));
            if let Some(cmap) = caps.as_object_mut() {
                if !cmap.contains_key("feed") {
                    cmap.insert("feed".into(), json!(has_feeds));
                }
                if !cmap.contains_key("rankings") {
                    cmap.insert("rankings".into(), json!(has_rankings));
                }
            }
        }
        if let Ok(mut map) = self.manifest_cache.lock() {
            map.insert(source.to_string(), val.clone());
        }
        Ok(val)
    }

    pub fn browse_value(
        &self,
        source: &str,
        method: park_ffi::BrowseMethod,
        args: Value,
    ) -> Result<Value, ApiError> {
        let req = park_ffi::Request::new();
        let res = self
            .service
            .browse(source.to_string(), method, args.to_string(), req)
            .map_err(ApiError::from)?;
        if let Some(conf) = res.confirmation {
            return Err(self.register_verification(conf));
        }
        let text = res
            .content
            .ok_or_else(|| ApiError::new(StatusCode::BAD_GATEWAY, "PARSE"))?;
        serde_json::from_str(&text)
            .map_err(|_| ApiError::new(StatusCode::BAD_GATEWAY, "PARSE"))
    }
}

pub fn default_settings() -> Value {
    json!({
        "ageConfirmed": false,
        "onboardingCompleted": false,
        "theme": "system",
        "language": "",
        "coverBlur": false,
        "appLockEnabled": false,
        "incognito": false,
        "notificationsEnabled": false,
        "dataSavingMode": "off",
        "homeDimension": "all",
        "homeMedia": "all",
        "homeCategories": [],
        "homeExpandedDomains": [],
        "domainOrder": [],
        "libraryDisplay": "grid",
        "historyDisplay": "list",
        "librarySort": "added",
        "librarySortAsc": false,
        "libraryFilterKind": "all",
        "libraryFilterDownloaded": false,
        "libraryFilterUnread": false,
        "libraryFilterSources": [],
        "blockedWords": [],
        "cacheLimitMb": 1024,
        "pdfPagesPerFile": 300,
        "comicReaderMode": "vertical",
        "novelFontSize": 18,
        "novelLineHeight": 1.8,
        "novelVolumeKeyPaging": true,
        "speechRate": 1.0,
        "shortVideoPreload": 2,
        "shortVideoKeep": 2,
        "downloadLabels": [],
        "defaultDownloadLabel": ""
    })
}

impl AppState {
    pub fn download_label_config(&self) -> (Vec<String>, String) {
        let guard = self.settings.read().ok();
        let labels: Vec<String> = guard
            .as_ref()
            .and_then(|s| s.get("downloadLabels"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        let default_label = guard
            .as_ref()
            .and_then(|s| s.get("defaultDownloadLabel"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_owned();
        (labels, default_label)
    }

    pub fn save_download_label_config(
        &self,
        labels: Vec<String>,
        default_label: String,
    ) -> Result<(), std::io::Error> {
        let mut deduped = Vec::new();
        for lbl in labels {
            let trimmed = lbl.trim().to_owned();
            if !trimmed.is_empty() && !deduped.iter().any(|x| x == &trimmed) {
                deduped.push(trimmed);
            }
        }
        let next_default = if deduped.iter().any(|x| x == default_label.trim()) {
            default_label.trim().to_owned()
        } else {
            String::new()
        };
        let next = {
            let mut guard = self.settings.write().map_err(|_| {
                std::io::Error::new(std::io::ErrorKind::Other, "settings lock poisoned")
            })?;
            if let Some(obj) = guard.as_object_mut() {
                obj.insert("downloadLabels".into(), json!(deduped));
                obj.insert("defaultDownloadLabel".into(), json!(next_default));
            }
            guard.clone()
        };
        let _ = self.persist_settings(&next)?;
        let _ = self
            .store
            .save_preference("settings".into(), next.to_string());
        Ok(())
    }

    pub fn ensure_download_labels_registered(&self, names: &[String]) {
        let (mut labels, default_label) = self.download_label_config();
        let mut changed = false;
        for name in names {
            let trimmed = name.trim();
            if !trimmed.is_empty() && !labels.iter().any(|x| x == trimmed) {
                labels.push(trimmed.to_owned());
                changed = true;
            }
        }
        if changed {
            let _ = self.save_download_label_config(labels, default_label);
        }
    }
}

fn load_account_snapshots(park_root: &Path) -> HashMap<String, AccountStatusSnapshot> {
    if let Ok(bytes) = fs::read(park_root.join("account-status-cache.json")) {
        if let Ok(map) = serde_json::from_slice::<HashMap<String, AccountStatusSnapshot>>(&bytes) {
            return map;
        }
    }
    HashMap::new()
}

fn save_account_snapshots(park_root: &Path, map: &HashMap<String, AccountStatusSnapshot>) {
    let _ = fs::create_dir_all(park_root);
    let path = park_root.join("account-status-cache.json");
    let tmp = park_root.join("account-status-cache.json.tmp");
    if let Ok(bytes) = serde_json::to_vec(map) {
        if fs::write(&tmp, bytes).is_ok() {
            let _ = fs::rename(&tmp, &path).or_else(|_| fs::copy(&tmp, &path).map(|_| ()));
            let _ = fs::remove_file(&tmp);
        }
    }
}

pub(crate) fn sanitize_settings_value(val: &mut Value) -> bool {
    let Some(obj) = val.as_object_mut() else {
        return false;
    };
    let mut dirty = false;
    for forbidden in ["settings", "requestKey", "version"] {
        if obj.remove(forbidden).is_some() {
            dirty = true;
        }
    }
    dirty
}

fn load_settings_file(park_root: &PathBuf) -> Value {
    let mut base = default_settings();
    let mut dirty = false;
    let path = park_root.join("settings.json");
    if let Ok(bytes) = fs::read(&path) {
        if let Ok(Value::Object(saved)) = serde_json::from_slice::<Value>(&bytes) {
            if let Some(obj) = base.as_object_mut() {
                for (k, v) in saved {
                    if matches!(k.as_str(), "settings" | "requestKey" | "version") {
                        dirty = true;
                        continue;
                    }
                    obj.insert(k, v);
                }
            }
        }
    }
    if dirty {
        let tmp = park_root.join("settings.json.tmp");
        if let Ok(bytes) = serde_json::to_vec_pretty(&base) {
            if fs::write(&tmp, bytes).is_ok() {
                let _ = fs::rename(&tmp, &path).or_else(|_| fs::copy(&tmp, &path).map(|_| ()));
                let _ = fs::remove_file(&tmp);
            }
        }
    }
    base
}

pub fn random_hex(bytes_len: usize) -> String {
    let mut buf = vec![0u8; bytes_len];
    let _ = getrandom::getrandom(&mut buf);
    hex_encode(&buf)
}

pub fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn iso_now() -> String {
    chrono::Utc::now().to_rfc3339()
}

pub fn ms_to_iso(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|dt| dt.to_rfc3339())
        .unwrap_or_else(iso_now)
}

/// Spawn a background worker thread with an 8 MiB stack (Android Bionic defaults to 1 MiB,
/// which overflows when QuickJS + html5ever + image/PDF processing run on background workers)
/// and catch any unexpected unwind so a single background job never terminates the process.
pub fn spawn_worker_thread<F>(name: &str, f: F)
where
    F: FnOnce() + Send + 'static,
{
    let builder = std::thread::Builder::new()
        .name(name.to_string())
        .stack_size(8 * 1024 * 1024);
    let _ = builder.spawn(move || {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f));
    });
}

/// Parse download/offline taskId supporting both `{source}:{workId}` and `{source}:{workId}::{chapterId}`.
pub fn split_download_task_id(id: &str) -> Result<(String, String, Option<String>), ApiError> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    }
    let (work_part, chapter_opt) = match trimmed.rsplit_once("::") {
        Some((left, ch)) if left.contains(':') && !ch.is_empty() => (left, Some(ch.to_string())),
        _ => (trimmed, None),
    };
    let (source, work_id) = work_part
        .split_once(':')
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"))?;
    if source.is_empty() || work_id.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    }
    Ok((source.to_string(), work_id.to_string(), chapter_opt))
}

pub fn make_download_task_id(
    source: &str,
    work_id: &str,
    chapter_id: Option<&str>,
    multi_chapter: bool,
) -> String {
    match chapter_id {
        Some(ch) if multi_chapter && !ch.is_empty() => format!("{source}:{work_id}::{ch}"),
        _ => format!("{source}:{work_id}"),
    }
}

/// Normalize a plugin-returned work object into the Web frontend `ApiWork` shape.
pub fn normalize_work(state: &AppState, source: &str, manifest: &Value, raw: &Value) -> Value {
    let work_id = raw["id"]
        .as_str()
        .or_else(|| raw["workId"].as_str())
        .map(str::to_string)
        .or_else(|| raw["id"].as_i64().map(|n| n.to_string()))
        .unwrap_or_default();
    let title = raw["title"]
        .as_str()
        .or_else(|| raw["name"].as_str())
        .unwrap_or(&work_id)
        .to_string();
    let category = raw["category"]
        .as_str()
        .or_else(|| manifest["category"].as_str())
        .unwrap_or("other")
        .to_string();
    let media_kind = raw["mediaKind"]
        .as_str()
        .or_else(|| raw["type"].as_str())
        .or_else(|| manifest["type"].as_str())
        .unwrap_or(match category.as_str() {
            "novel" => "novel",
            "asmr" => "voice",
            "jav" | "adult" | "anime" | "shortvideo" | "aiDrama" | "recording" | "live" => "video",
            "game" | "onlineGame" => "game",
            "feed" => "article",
            "tavern" => "tavern",
            _ => "comic",
        })
        .to_string();

    let cover_url = raw["cover"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| {
            raw["coverImages"]
                .as_array()
                .and_then(|arr| arr.first())
                .and_then(|item| item.as_str().or_else(|| item["url"].as_str()))
        });
    let cover_auth = cover_url.map(|u| {
        state.authorize_media(source, &format!("cover:{source}:{work_id}"), u, None)
    });

    let caps = build_capabilities(manifest);
    let mut out = json!({
        "source": source,
        "workId": work_id,
        "title": title,
        "sourceUrl": raw["url"].as_str().or_else(|| raw["sourceUrl"].as_str()).unwrap_or(""),
        "mediaKind": media_kind,
        "version": 1,
        "updatedAt": raw["updatedAt"].as_str().unwrap_or(&iso_now()),
        "category": category,
        "capabilities": caps,
        "blocked": false,
    });

    if let Some(obj) = out.as_object_mut() {
        if let Some(auth) = cover_auth {
            obj.insert("coverAuthorization".into(), auth);
        }
        if let Some(c) = cover_url {
            obj.insert("cover".into(), json!(c));
        }
        for field in [
            "summary",
            "description",
            "subtitle",
            "duration",
            "releaseDate",
            "director",
            "studio",
            "publisher",
            "series",
            "uploader",
            "size",
            "comments",
            "thumbnailsTotal",
            "uploaded",
            "pages",
            "likes",
            "views",
            "rating",
            "badge",
            "language",
            "editions",
            "workCode",
            "code",
            "actors",
            "authors",
            "authorSearch",
            "related",
            "relatedSections",
            "variants",
            "tags",
            "coverAspect",
            "coverBlurred",
            "previewOnly",
            "presentation",
            "voiceRoot",
            "voiceSubtitles",
            "voiceMediaForm",
            "voiceLanguageStatus",
            "voiceNodeType",
            "singleChapterId",
        ] {
            if let Some(val) = raw.get(field) {
                if !val.is_null() {
                    if field == "description" && !obj.contains_key("summary") {
                        obj.insert("summary".into(), val.clone());
                    } else if field == "code" {
                        if !obj.contains_key("workCode") {
                            obj.insert("workCode".into(), val.clone());
                        }
                    } else {
                        obj.insert(field.into(), val.clone());
                    }
                }
            }
        }
        // Normalize tags array into frontend WorkTag shape ({ source, namespace?, label, keyword?, ... })
        // Supports plain strings, flat tag objects, and grouped { namespace, label, tags: [...] } objects.
        if let Some(tags) = raw.get("tags").and_then(Value::as_array) {
            let mut norm: Vec<Value> = Vec::new();
            for t in tags {
                if let Some(s) = t.as_str() {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        norm.push(json!({
                            "source": source,
                            "label": trimmed,
                            "name": trimmed,
                            "keyword": trimmed,
                        }));
                    }
                } else if let Some(o) = t.as_object() {
                    if let Some(children) = o.get("tags").and_then(Value::as_array) {
                        let ns = o
                            .get("namespace")
                            .and_then(Value::as_str)
                            .or_else(|| o.get("label").and_then(Value::as_str))
                            .unwrap_or("");
                        for child in children {
                            if let Some(cs) = child.as_str() {
                                let trimmed = cs.trim();
                                if trimmed.is_empty() {
                                    continue;
                                }
                                let mut item = json!({
                                    "source": source,
                                    "label": trimmed,
                                    "name": trimmed,
                                    "keyword": trimmed,
                                });
                                if !ns.is_empty() {
                                    item["namespace"] = json!(ns);
                                }
                                norm.push(item);
                            } else if let Some(co) = child.as_object() {
                                let lbl = co
                                    .get("label")
                                    .and_then(Value::as_str)
                                    .or_else(|| co.get("name").and_then(Value::as_str))
                                    .unwrap_or("")
                                    .trim();
                                if lbl.is_empty() {
                                    continue;
                                }
                                let mut m = co.clone();
                                m.entry("source").or_insert_with(|| json!(source));
                                m.insert("label".into(), json!(lbl));
                                m.entry("name").or_insert_with(|| json!(lbl));
                                m.entry("keyword").or_insert_with(|| json!(lbl));
                                if !ns.is_empty() {
                                    m.entry("namespace").or_insert_with(|| json!(ns));
                                }
                                norm.push(Value::Object(m));
                            }
                        }
                    } else {
                        let lbl = o
                            .get("label")
                            .and_then(Value::as_str)
                            .or_else(|| o.get("name").and_then(Value::as_str))
                            .unwrap_or("")
                            .trim();
                        if lbl.is_empty() {
                            continue;
                        }
                        let mut m = o.clone();
                        m.entry("source").or_insert_with(|| json!(source));
                        m.insert("label".into(), json!(lbl));
                        m.entry("name").or_insert_with(|| json!(lbl));
                        m.entry("keyword").or_insert_with(|| json!(lbl));
                        norm.push(Value::Object(m));
                    }
                }
            }
            obj.insert("tags".into(), Value::Array(norm));
        }
    }
    let block_reason = state.block_filter().match_work(&out);
    if let Some(reason) = block_reason {
        if let Some(obj) = out.as_object_mut() {
            obj.insert("blocked".into(), json!(true));
            obj.insert("blockedReason".into(), json!(reason));
        }
    }
    state.cache_work(&out);
    if !work_id.is_empty()
        && (raw["presentation"].as_str() == Some("post")
            || raw.get("media").and_then(Value::as_array).is_some())
    {
        state.cache_post(source, &work_id, raw.clone());
    }
    out
}

pub fn build_capabilities(manifest: &Value) -> Value {
    let flags = manifest.get("capabilities").and_then(Value::as_object);
    let flag = |k: &str| flags.and_then(|m| m.get(k)).and_then(Value::as_bool).unwrap_or(false);
    let mut cap = flags.cloned().unwrap_or_default();
    cap.insert("feed".into(), json!(flag("feed")));
    cap.insert("search".into(), json!(flag("search")));
    cap.insert("detail".into(), json!(flag("detail")));
    cap.insert("chapter".into(), json!(flag("chapter") || flag("textChapter")));
    cap.insert("videos".into(), json!(flag("videos")));
    cap.insert("webVideo".into(), json!(flag("webVideo")));
    cap.insert("reverseSearch".into(), json!(flag("reverseSearch")));
    cap.insert("subscription".into(), json!(flag("subscription")));
    cap.insert("ranking".into(), json!(flag("rankings")));
    cap.insert("metadata".into(), json!(flag("metadataSearch") || flag("metadataDetail")));
    cap.insert("comments".into(), json!(flag("comments")));
    cap.insert("album".into(), json!(flag("album")));
    cap.insert("subscriptionUpdates".into(), json!(flag("subscriptionUpdates")));
    cap.insert("metadataOnly".into(), json!(manifest["metadataOnly"] == true));
    cap.insert("reverseSearchOnly".into(), json!(manifest["reverseSearchOnly"] == true));
    cap.insert("rankingOnly".into(), json!(manifest["rankingOnly"] == true));
    Value::Object(cap)
}

pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: Option<String>,
    pub details: Option<Value>,
    pub cause_category: Option<&'static str>,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str) -> Self {
        Self { status, code, message: None, details: None, cause_category: None }
    }
    #[allow(dead_code)]
    pub fn with_message(status: StatusCode, code: &'static str, msg: impl Into<String>) -> Self {
        Self { status, code, message: Some(msg.into()), details: None, cause_category: None }
    }
    pub fn with_details(status: StatusCode, code: &'static str, details: Value) -> Self {
        Self { status, code, message: None, details: Some(details), cause_category: None }
    }
    pub fn source_error(status: StatusCode, code: &'static str) -> Self {
        Self { status, code, message: None, details: None, cause_category: Some("source") }
    }
}

impl From<SourceFailure> for ApiError {
    fn from(err: SourceFailure) -> Self {
        match err {
            SourceFailure::LoginRequired => Self::source_error(StatusCode::UNAUTHORIZED, "LOGIN_REQUIRED"),
            SourceFailure::ConfirmationRequired => Self::source_error(StatusCode::FORBIDDEN, "VERIFICATION_REQUIRED"),
            SourceFailure::NotFound => Self::source_error(StatusCode::NOT_FOUND, "NOT_FOUND"),
            SourceFailure::Unsupported => Self::source_error(StatusCode::UNPROCESSABLE_ENTITY, "UNSUPPORTED"),
            SourceFailure::Timeout | SourceFailure::ReceiveTimeout => Self::source_error(StatusCode::GATEWAY_TIMEOUT, "TIMEOUT"),
            SourceFailure::Cancelled => Self::source_error(StatusCode::REQUEST_TIMEOUT, "CANCELLED"),
            SourceFailure::AccessDenied => Self::source_error(StatusCode::FORBIDDEN, "BLOCKED"),
            SourceFailure::FirewallBlocked => Self::source_error(StatusCode::FORBIDDEN, "FIREWALL_BLOCKED"),
            SourceFailure::Limit => Self::source_error(StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED"),
            SourceFailure::Configuration => Self::source_error(StatusCode::BAD_REQUEST, "CONFIG"),
            SourceFailure::Parse => Self::source_error(StatusCode::BAD_GATEWAY, "PARSE"),
            SourceFailure::AddressRejected => {
                Self::source_error(StatusCode::FORBIDDEN, "BLOCKED")
            }
            SourceFailure::Proxy
            | SourceFailure::Dns
            | SourceFailure::Connection
            | SourceFailure::Network => Self::source_error(StatusCode::BAD_GATEWAY, "NETWORK"),
            SourceFailure::Storage => Self::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"),
            SourceFailure::Unavailable => Self::source_error(StatusCode::BAD_GATEWAY, "UNAVAILABLE"),
        }
    }
}

impl From<StorageError> for ApiError {
    fn from(err: StorageError) -> Self {
        match err {
            StorageError::MissingWork | StorageError::UnavailableDownload => {
                Self::new(StatusCode::NOT_FOUND, "NOT_FOUND")
            }
            StorageError::Conflict => Self::new(StatusCode::CONFLICT, "CONFLICT"),
            StorageError::Cancelled => Self::new(StatusCode::REQUEST_TIMEOUT, "CANCELLED"),
            StorageError::InvalidProgress | StorageError::InvalidDownload | StorageError::InvalidBackup => {
                Self::new(StatusCode::BAD_REQUEST, "BAD_REQUEST")
            }
            _ => Self::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE"),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut body = json!({
            "error": {
                "code": self.code,
                "message": self.message.as_deref().unwrap_or(self.code),
                "retryable": matches!(self.status, StatusCode::BAD_GATEWAY | StatusCode::GATEWAY_TIMEOUT | StatusCode::TOO_MANY_REQUESTS),
            }
        });
        if let Some(cat) = self.cause_category {
            body["error"]["causeCategory"] = json!(cat);
        }
        if let Some(details) = self.details {
            body["error"]["details"] = details;
        }
        let mut resp = (self.status, Json(body)).into_response();
        if let Ok(val) = HeaderValue::from_str(self.code) {
            resp.headers_mut()
                .insert(HeaderName::from_static("x-park-error-code"), val);
        }
        resp
    }
}

#[cfg(test)]
mod media_auth_tests {
    use super::*;

    fn dummy_record(key: &str, expires_at: u64, last_used_at: u64, pinned_cover: bool) -> MediaAuthRecord {
        MediaAuthRecord {
            source: "jm".into(),
            url: format!("https://cdn.example/{key}.jpg"),
            resource_key: key.into(),
            expires_at,
            last_used_at,
            pinned_cover,
            headers: None,
            local_url: None,
            comic_page: None,
            chunk_resource: None,
            inline_bytes: None,
            issued_token: None,
        }
    }

    #[test]
    fn deterministic_auth_id_deduplicates_same_cover() {
        let a = deterministic_media_auth_id("salt1", "jm", "cover:jm:100", "https://cdn.example/100.jpg", None);
        let b = deterministic_media_auth_id("salt1", "jm", "cover:jm:100", "https://cdn.example/100.jpg", None);
        let c = deterministic_media_auth_id("salt1", "jm", "cover:jm:101", "https://cdn.example/101.jpg", None);
        let d = deterministic_media_auth_id("salt2", "jm", "cover:jm:100", "https://cdn.example/100.jpg", None);
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_ne!(a, d);
        assert!(a.starts_with("auth_"));
    }

    #[test]
    fn prune_media_map_preserves_covers_under_long_comic_flood() {
        let now = 1_000_000u64;
        let mut map = HashMap::new();
        // Register 40 gallery cover authorizations first (older timestamps)
        for i in 0..40 {
            let k = format!("cover_{i}");
            map.insert(
                k.clone(),
                dummy_record(&format!("cover:jm:{i}"), now + MEDIA_COVER_TTL_MS, now + i, true),
            );
        }
        // Flood with 200 ephemeral comic-page authorizations exceeding max_entries=100
        for i in 0..200 {
            let k = format!("pg_{i}");
            map.insert(
                k.clone(),
                dummy_record(&format!("page:jm:999:ch1:{i}"), now + MEDIA_EPHEMERAL_TTL_MS, now + 1000 + i, false),
            );
            prune_media_map(&mut map, 100, now + 2000);
        }
        // Every single gallery cover must survive (no nuclear clear, covers pinned ahead of pages)
        for i in 0..40 {
            assert!(map.contains_key(&format!("cover_{i}")), "cover_{i} was evicted");
        }
        assert!(map.len() <= 100);
    }

    #[test]
    fn stream_media_detection_distinguishes_images_and_videos() {
        assert!(!is_stream_media_url("https://cdn.example/cover.jpg", None));
        assert!(!is_stream_media_url("https://cdn.example/thumb.webp?v=1", None));
        assert!(is_stream_media_url("https://cdn.example/video.mp4?sig=abc", None));
        assert!(is_stream_media_url("https://cdn.example/index.m3u8", None));
        let mut h = HashMap::new();
        h.insert("x-hp-stream".into(), "1".into());
        assert!(is_stream_media_url("https://cdn.example/media/12345", Some(&h)));
    }

    #[test]
    fn load_settings_file_strips_recursive_settings_bloat_and_heals_disk() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        let bloated = json!({
            "ageConfirmed": true,
            "theme": "dark",
            "version": 99,
            "requestKey": "stale",
            "settings": {
                "ageConfirmed": true,
                "settings": { "theme": "light" }
            }
        });
        fs::write(root.join("settings.json"), serde_json::to_vec(&bloated).unwrap()).unwrap();
        let loaded = load_settings_file(&root);
        assert_eq!(loaded["ageConfirmed"], true);
        assert_eq!(loaded["theme"], "dark");
        assert!(loaded.get("settings").is_none());
        assert!(loaded.get("version").is_none());
        assert!(loaded.get("requestKey").is_none());
        // Disk file should also be auto-healed without nested `settings`.
        let on_disk: Value =
            serde_json::from_slice(&fs::read(root.join("settings.json")).unwrap()).unwrap();
        assert!(on_disk.get("settings").is_none());
        assert_eq!(on_disk["theme"], "dark");
    }
}
