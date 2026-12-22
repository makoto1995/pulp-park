use super::*;
use http::header::{HeaderValue, ACCEPT, ACCEPT_LANGUAGE, USER_AGENT};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::Weak;
use std::time::Instant;
use tokio::sync::Mutex;

type TranslationKey = (String, String);

#[derive(Default)]
pub(super) struct TranslationState {
    ready: VecDeque<(TranslationKey, String)>,
    pending: HashMap<TranslationKey, Weak<Mutex<()>>>,
    limited_until: Option<Instant>,
}

impl TranslationState {
    fn lookup(&mut self, key: &TranslationKey) -> Result<Option<String>> {
        if let Some(index) = self.ready.iter().position(|(cached, _)| cached == key) {
            let entry = self.ready.remove(index).unwrap();
            let text = entry.1.clone();
            self.ready.push_back(entry);
            return Ok(Some(text));
        }
        if self
            .limited_until
            .is_some_and(|deadline| deadline > Instant::now())
        {
            return Err(SourceFailure::Limit);
        }
        Ok(None)
    }

    fn gate(&mut self, key: &TranslationKey) -> Arc<Mutex<()>> {
        self.pending.retain(|_, gate| gate.strong_count() > 0);
        if let Some(gate) = self.pending.get(key).and_then(Weak::upgrade) {
            return gate;
        }
        let gate = Arc::new(Mutex::new(()));
        self.pending.insert(key.clone(), Arc::downgrade(&gate));
        gate
    }
}

const TRANSLATION_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct TranslationEndpoint {
    host: &'static str,
    path: &'static str,
    client: &'static str,
    include_dt: bool,
}

const TRANSLATION_ENDPOINTS: &[TranslationEndpoint] = &[
    TranslationEndpoint {
        host: "translate.googleapis.com",
        path: "/translate_a/t",
        client: "gtx",
        include_dt: true,
    },
    TranslationEndpoint {
        host: "translate.googleapis.com",
        path: "/translate_a/single",
        client: "dict-chrome-ex",
        include_dt: true,
    },
    TranslationEndpoint {
        host: "clients5.google.com",
        path: "/translate_a/t",
        client: "dict-chrome-ex",
        include_dt: false,
    },
    TranslationEndpoint {
        host: "translate.google.com",
        path: "/translate_a/single",
        client: "dict-chrome-ex",
        include_dt: true,
    },
    TranslationEndpoint {
        host: "translate.googleapis.com",
        path: "/translate_a/single",
        client: "gtx",
        include_dt: true,
    },
];

fn normalize_translation_target(raw: &str) -> String {
    match raw.trim() {
        "zh-Hans" | "zh_CN" | "zh-cn" => "zh-CN".to_owned(),
        "zh-Hant" | "zh_TW" | "zh-tw" => "zh-TW".to_owned(),
        other => other.to_owned(),
    }
}

// Preserve the original 12-second budget across translation endpoints.
// If an endpoint hits 429 or transient 5xx/network errors, fall back to the next endpoint.
// Never replay a cancelled, blocked, or TLS-failed request.
fn translation_response(
    mut send: impl FnMut(TranslationEndpoint, Duration) -> std::result::Result<park_net::Response, park_net::Error>,
) -> Result<park_net::Response> {
    let deadline = Instant::now() + Duration::from_secs(12);
    let mut last_rate_limited: Option<park_net::Response> = None;
    for &endpoint in TRANSLATION_ENDPOINTS {
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            return last_rate_limited.map(Ok).unwrap_or(Err(SourceFailure::Timeout));
        };
        match send(endpoint, remaining) {
            Ok(reply) if reply.status.as_u16() == 429 => {
                last_rate_limited = Some(reply);
                continue;
            }
            Ok(reply) if matches!(reply.status.as_u16(), 500 | 502 | 503 | 504) => continue,
            Ok(reply) => return Ok(reply),
            Err(park_net::Error::Dns | park_net::Error::Connection | park_net::Error::Timeout) => {
                continue
            }
            Err(park_net::Error::Cancelled) => return Err(SourceFailure::Cancelled),
            Err(_) => return Err(SourceFailure::Unavailable),
        }
    }
    if let Some(reply) = last_rate_limited {
        return Ok(reply);
    }
    Err(SourceFailure::Unavailable)
}

fn translation_text(bytes: &[u8]) -> Result<String> {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    let bytes = bytes.strip_prefix(b")]}'").unwrap_or(bytes);
    let body: Value = serde_json::from_slice(bytes).map_err(|_| SourceFailure::Unavailable)?;
    let mut text = String::new();
    if let Some(rows) = body[0].as_array() {
        // Handle both translate_a/t ([["trans","en"]]) and translate_a/single ([[["trans","orig",...]]])
        if let Some(part) = rows.first().and_then(Value::as_str) {
            text.push_str(part);
        } else {
            for row in rows {
                if let Some(part) = row[0].as_str() {
                    text.push_str(part);
                }
            }
        }
    } else if let Some(arr) = body.as_array() {
        for item in arr {
            if let Some(part) = item.as_str() {
                text.push_str(part);
            }
        }
    } else if let Some(rows) = body["sentences"].as_array() {
        for row in rows {
            if let Some(part) = row["trans"].as_str() {
                text.push_str(part);
            }
        }
    }
    let text = text.trim();
    if text.is_empty() {
        return Err(SourceFailure::Unavailable);
    }
    Ok(text.to_owned())
}

fn finalize_translation(target: &str, translated: String) -> String {
    if target.eq_ignore_ascii_case("zh-CN") || target.eq_ignore_ascii_case("zh-Hans") {
        park_domain::traditional_to_simplified(&translated)
    } else {
        translated
    }
}

#[uniffi::export]
impl SourceService {
    pub fn translate_text(
        &self,
        text: String,
        target: String,
        request: Arc<Request>,
    ) -> Result<String> {
        let target = normalize_translation_target(&target);
        if text.trim().is_empty()
            || text.encode_utf16().count() > 1000
            || !park_domain::settings::valid("translateTargets", &json!([target]))
        {
            return Err(SourceFailure::Unsupported);
        }
        if request.cancelled.is_cancelled() {
            return Err(SourceFailure::Cancelled);
        }
        let key = (target, text);
        let state = || {
            self.translations
                .lock()
                .map_err(|_| SourceFailure::Unavailable)
        };
        let gate = {
            let mut cache = state()?;
            if let Some(hit) = cache.lookup(&key)? {
                return Ok(hit);
            }
            cache.gate(&key)
        };
        // The next caller can take over immediately if the one doing the network read is cancelled.
        let _leader = self.routes.runtime.block_on(async {
            tokio::select! {
                biased;
                _ = request.cancelled.cancelled() => Err(SourceFailure::Cancelled),
                guard = gate.lock() => Ok(guard),
            }
        })?;
        if let Some(hit) = state()?.lookup(&key)? {
            return Ok(hit);
        }
        let (target, text) = &key;
        let session = self
            .routes
            .sessions
            .partition("_translation", Purpose::Translation)
            .map_err(|_| SourceFailure::Storage)?;
        let response = translation_response(|endpoint, remaining| {
            let mut url =
                Url::parse(&format!("https://{}{}", endpoint.host, endpoint.path)).unwrap();
            {
                let mut pairs = url.query_pairs_mut();
                pairs.extend_pairs([
                    ("client", endpoint.client),
                    ("sl", "auto"),
                    ("tl", target.as_str()),
                ]);
                if endpoint.include_dt {
                    pairs.append_pair("dt", "t");
                }
                pairs.append_pair("q", text.as_str());
            }
            self.routes.runtime.block_on(self.routes.transport.execute(
                &session,
                &[endpoint.host.to_owned()],
                park_net::Request {
                    url,
                    method: "GET".parse().unwrap(),
                    headers: {
                        let mut headers = http::HeaderMap::new();
                        headers.insert(USER_AGENT, HeaderValue::from_static(TRANSLATION_UA));
                        headers.insert(
                            ACCEPT,
                            HeaderValue::from_static("application/json,text/plain,*/*"),
                        );
                        if let Ok(language) = HeaderValue::from_str(target) {
                            headers.insert(ACCEPT_LANGUAGE, language);
                        }
                        headers
                    },
                    body: None,
                    connect_address: None,
                    follow_redirects: false,
                },
                512_000,
                remaining,
                &request.cancelled,
            ))
        })?;
        if response.status.as_u16() == 429 {
            let wait = response
                .headers
                .get("retry-after")
                .and_then(|header| header.to_str().ok())
                .and_then(|text| text.trim().parse::<u64>().ok())
                .unwrap_or(15)
                .clamp(15, 120);
            let mut cache = state()?;
            let deadline = Instant::now() + Duration::from_secs(wait);
            cache.limited_until = Some(
                cache
                    .limited_until
                    .map_or(deadline, |old| old.max(deadline)),
            );
            return Err(SourceFailure::Limit);
        }
        if !response.status.is_success() {
            return Err(SourceFailure::Unavailable);
        }
        let translated = finalize_translation(target, translation_text(&response.body)?);
        if translated.len() <= 16_384 {
            let mut cache = state()?;
            cache.ready.push_back((key, translated.clone()));
            if cache.ready.len() > 512 {
                cache.ready.pop_front();
            }
        }
        Ok(translated)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(status: u16) -> park_net::Response {
        park_net::Response {
            status: http::StatusCode::from_u16(status).unwrap(),
            headers: Default::default(),
            body: Default::default(),
            url: Url::parse("https://example.com/").unwrap(),
        }
    }

    #[test]
    fn translation_parses_google_sentences_and_rejects_error_pages() {
        let array = br#"[[["Good ","a"],[null,null],["morning","b"]]]"#;
        assert_eq!(translation_text(array).unwrap(), "Good morning");
        let clients5 = br#"[["\u5d29\u574f:\u661f\u8f68","en"]]"#;
        assert_eq!(translation_text(clients5).unwrap(), "崩坏:星轨");
        let flat = "[[\"你好\",\"en\"]]".as_bytes();
        assert_eq!(translation_text(flat).unwrap(), "你好");
        assert_eq!(
            finalize_translation("zh-CN", "繁體中文小說閱讀".into()),
            "繁体中文小说阅读"
        );
        let object = b"\xef\xbb\xbf)]}'\n{\"sentences\":[{\"trans\":\"Hi\"},{\"trans\":\"!\"}]}";
        assert_eq!(translation_text(object).unwrap(), "Hi!");
        for invalid in ["", "[]", "{}", "<html>error</html>", "[[[null]]]"] {
            assert!(translation_text(invalid.as_bytes()).is_err());
        }
    }

    #[test]
    fn translation_retries_transient_errors_and_rate_limit_fallback() {
        for status in [403, 400, 301] {
            let mut calls = 0;
            let result = translation_response(|_, _| {
                calls += 1;
                Ok(reply(status))
            })
            .unwrap();
            assert_eq!(result.status.as_u16(), status);
            assert_eq!(calls, 1);
        }
        // 429 falls back across alternate endpoints before reporting 429.
        let mut calls = 0;
        let result = translation_response(|_, _| {
            calls += 1;
            if calls == 1 {
                Ok(reply(429))
            } else {
                Ok(reply(200))
            }
        })
        .unwrap();
        assert_eq!(result.status.as_u16(), 200);
        assert_eq!(calls, 2);
        for error in [
            park_net::Error::Tls,
            park_net::Error::Blocked,
            park_net::Error::Cancelled,
        ] {
            let mut calls = 0;
            let result = translation_response(|_, _| {
                calls += 1;
                Err(error)
            });
            assert!(result.is_err());
            assert_eq!(calls, 1);
        }
        let mut calls = Vec::new();
        let result = translation_response(|host, remaining| {
            calls.push((host.to_owned(), remaining));
            if calls.len() == 1 {
                Err(park_net::Error::Connection)
            } else {
                Ok(reply(200))
            }
        })
        .unwrap();
        assert!(result.status.is_success());
        assert_eq!(calls.len(), 2);
        assert_ne!(calls[0].0, calls[1].0);
        assert!(calls[1].1 <= calls[0].1);
    }
}
