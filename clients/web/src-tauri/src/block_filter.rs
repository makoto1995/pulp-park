use regex::Regex;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

const VOCABULARY_JSON: &str =
    include_str!("../../packages/domain-model/src/block-vocabulary.json");

#[derive(Debug, Deserialize)]
struct PresetDef {
    id: String,
    name: String,
    #[serde(default)]
    entries: Vec<String>,
    #[serde(rename = "strongEntries", default)]
    strong_entries: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct Vocabulary {
    #[serde(default)]
    presets: Vec<PresetDef>,
    #[serde(default)]
    aliases: Vec<Vec<String>>,
}

fn vocabulary() -> &'static Vocabulary {
    static VOCAB: OnceLock<Vocabulary> = OnceLock::new();
    VOCAB.get_or_init(|| {
        serde_json::from_str(VOCABULARY_JSON).unwrap_or(Vocabulary {
            presets: Vec::new(),
            aliases: Vec::new(),
        })
    })
}

fn is_known_namespace(ns: &str) -> bool {
    matches!(
        ns,
        "artist"
            | "author"
            | "character"
            | "circle"
            | "cosplayer"
            | "female"
            | "general"
            | "group"
            | "language"
            | "location"
            | "male"
            | "meta"
            | "mixed"
            | "other"
            | "parody"
            | "reclass"
            | "series"
            | "tag"
    )
}

#[derive(Debug, Clone)]
enum CompatMatcher {
    Plain(Regex),
    AsciiBounded {
        inner: Regex,
        left_ascii_boundary: bool,
        right_ascii_boundary: bool,
    },
    NegSuffix {
        inner: Regex,
        forbidden_next: Vec<char>,
    },
}

impl CompatMatcher {
    fn compile(pattern: &str) -> Option<Self> {
        let trimmed = pattern.trim();
        if trimmed.is_empty() {
            return None;
        }
        if let Ok(re) = Regex::new(&format!("(?iu){trimmed}")) {
            return Some(Self::Plain(re));
        }

        // Handle JS-style ASCII word lookarounds used by built-in block presets:
        // (?<![A-Za-z0-9])...(?![A-Za-z0-9])
        let mut core = trimmed;
        let mut left_bound = false;
        let mut right_bound = false;
        if let Some(rest) = core.strip_prefix("(?<![A-Za-z0-9])") {
            left_bound = true;
            core = rest;
        }
        if let Some(rest) = core.strip_suffix("(?![A-Za-z0-9])") {
            right_bound = true;
            core = rest;
        }
        if left_bound || right_bound {
            if let Ok(inner) = Regex::new(&format!("(?iu){core}")) {
                return Some(Self::AsciiBounded {
                    inner,
                    left_ascii_boundary: left_bound,
                    right_ascii_boundary: right_bound,
                });
            }
        }

        // Handle simple negative character-class lookahead suffix, e.g. `(?![学學事])`
        if let Some(idx) = trimmed.rfind("(?![") {
            if trimmed.ends_with("])") {
                let prefix = &trimmed[..idx];
                let chars_part = &trimmed[idx + 4..trimmed.len() - 2];
                if !prefix.is_empty() && !chars_part.is_empty() {
                    if let Ok(inner) = Regex::new(&format!("(?iu){prefix}")) {
                        let forbidden_next: Vec<char> = chars_part.chars().collect();
                        return Some(Self::NegSuffix {
                            inner,
                            forbidden_next,
                        });
                    }
                }
            }
        }

        None
    }

    fn is_match(&self, haystack: &str) -> bool {
        if haystack.is_empty() {
            return false;
        }
        match self {
            Self::Plain(re) => re.is_match(haystack),
            Self::AsciiBounded {
                inner,
                left_ascii_boundary,
                right_ascii_boundary,
            } => {
                for m in inner.find_iter(haystack) {
                    if *left_ascii_boundary {
                        if let Some(prev) = haystack[..m.start()].chars().next_back() {
                            if prev.is_ascii_alphanumeric() {
                                continue;
                            }
                        }
                    }
                    if *right_ascii_boundary {
                        if let Some(next) = haystack[m.end()..].chars().next() {
                            if next.is_ascii_alphanumeric() {
                                continue;
                            }
                        }
                    }
                    return true;
                }
                false
            }
            Self::NegSuffix {
                inner,
                forbidden_next,
            } => {
                for m in inner.find_iter(haystack) {
                    if let Some(next) = haystack[m.end()..].chars().next() {
                        if forbidden_next.iter().any(|&c| {
                            c == next || c.to_lowercase().eq(next.to_lowercase())
                        }) {
                            continue;
                        }
                    }
                    return true;
                }
                false
            }
        }
    }
}

#[derive(Debug, Clone)]
struct ParsedRule {
    original: String,
    scope: String,
    text: String,
    translatable: bool,
    tag_matcher: Option<CompatMatcher>,
    text_matcher: Option<CompatMatcher>,
    preset_text_matcher: Option<CompatMatcher>,
}

fn glob_to_regex(text: &str) -> String {
    let mut out = String::with_capacity(text.len() * 2);
    for ch in text.chars() {
        match ch {
            '*' => out.push_str(r"[\s\S]*"),
            '?' => out.push_str(r"[\s\S]"),
            other => out.push_str(&regex::escape(&other.to_string())),
        }
    }
    out
}

fn is_ascii_word_phrase(text: &str) -> bool {
    !text.is_empty() && text.chars().all(|c| c.is_ascii_alphanumeric() || c == ' ')
}

fn has_regex_meta(text: &str) -> bool {
    text.chars()
        .any(|c| matches!(c, '[' | ']' | '(' | ')' | '+' | '|' | '\\' | '^' | '$'))
}

impl ParsedRule {
    fn parse(input: &str) -> Option<Self> {
        let original = input.trim();
        if original.is_empty() || original.len() > 256 {
            return None;
        }
        let mut value = original;
        let mut scope = String::new();
        if let Some(colon) = value.find(':') {
            let prefix = value[..colon].trim().to_ascii_lowercase();
            if prefix != "regex" {
                scope = prefix;
                value = value[colon + 1..].trim();
            }
        }
        let (is_regex, text) = if value.len() >= 6 && value[..6].eq_ignore_ascii_case("regex:") {
            (true, &value[6..])
        } else {
            (false, value)
        };
        if text.trim().is_empty() {
            return None;
        }
        let is_wildcard = !is_regex && (text.contains('*') || text.contains('?'));
        if is_wildcard && text.chars().all(|c| c == '*' || c == '?' || c.is_whitespace()) {
            return None;
        }
        let translatable = !is_regex && !is_wildcard && !text.is_empty();

        let tag_matcher = Self::build_matcher(&scope, text, is_regex, is_wildcard, false, false);
        let text_matcher = Self::build_matcher(&scope, text, is_regex, is_wildcard, true, false);
        let preset_text_matcher =
            Self::build_matcher(&scope, text, is_regex, is_wildcard, true, true);

        if is_regex && tag_matcher.is_none() && text_matcher.is_none() {
            return None;
        }

        Some(Self {
            original: original.to_string(),
            scope,
            text: text.to_string(),
            translatable,
            tag_matcher,
            text_matcher,
            preset_text_matcher,
        })
    }

    fn build_matcher(
        scope: &str,
        text: &str,
        is_regex: bool,
        is_wildcard: bool,
        for_title: bool,
        preset: bool,
    ) -> Option<CompatMatcher> {
        if text.is_empty() || (for_title && scope == "tag") {
            return None;
        }
        if is_regex || (for_title && preset && has_regex_meta(text)) {
            return CompatMatcher::compile(text).or_else(|| {
                if is_regex {
                    None
                } else {
                    CompatMatcher::compile(&regex::escape(text))
                }
            });
        }
        if is_wildcard {
            let glob = glob_to_regex(text);
            let expr = if for_title {
                glob
            } else {
                format!("^(?:{glob})$")
            };
            return CompatMatcher::compile(&expr);
        }
        if for_title && is_ascii_word_phrase(text) {
            let expr = format!("(?<![A-Za-z0-9]){}(?![A-Za-z0-9])", regex::escape(text));
            return CompatMatcher::compile(&expr);
        }
        if for_title && preset {
            return CompatMatcher::compile(text)
                .or_else(|| CompatMatcher::compile(&regex::escape(text)));
        }
        let expr = if for_title {
            regex::escape(text)
        } else {
            format!("^(?:{})$", regex::escape(text))
        };
        CompatMatcher::compile(&expr)
    }

    fn test_tag(&self, candidate: &str) -> bool {
        self.tag_matcher
            .as_ref()
            .is_some_and(|m| m.is_match(candidate))
    }

    fn test_text(&self, candidate: &str) -> bool {
        self.text_matcher
            .as_ref()
            .is_some_and(|m| m.is_match(candidate))
    }

    fn test_preset_text(&self, candidate: &str) -> bool {
        self.preset_text_matcher
            .as_ref()
            .is_some_and(|m| m.is_match(candidate))
    }
}

fn known_aliases_for_rule(rule: &ParsedRule) -> Vec<String> {
    if !rule.translatable {
        return Vec::new();
    }
    let term = rule.text.to_lowercase();
    let mut out = Vec::new();
    for group in &vocabulary().aliases {
        if group.iter().any(|w| w.to_lowercase() == term) {
            for word in group {
                if word.to_lowercase() != term && !out.iter().any(|x| x == word) {
                    out.push(word.clone());
                }
            }
        }
    }
    out
}

fn value_strings(val: Option<&Value>) -> Vec<String> {
    val.and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::trim))
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn expand_rule(entry: &str, aliases: &HashMap<String, Vec<String>>) -> Vec<ParsedRule> {
    let Some(base) = ParsedRule::parse(entry) else {
        return Vec::new();
    };
    let prefix = if base.scope.is_empty() {
        String::new()
    } else {
        format!("{}:", base.scope)
    };
    let mut extra = Vec::new();
    if base.translatable {
        extra.extend(known_aliases_for_rule(&base));
    }
    if let Some(custom) = aliases.get(entry) {
        extra.extend(custom.iter().cloned());
    }
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    seen.insert(base.original.clone());
    out.push(base);
    for alias in extra {
        let candidate = format!("{prefix}{alias}");
        if seen.insert(candidate.clone()) {
            if let Some(parsed) = ParsedRule::parse(&candidate) {
                out.push(parsed);
            }
        }
    }
    out
}

#[derive(Debug, Clone)]
struct CustomRuleGroup {
    raw: String,
    variants: Vec<ParsedRule>,
}

#[derive(Debug, Clone)]
struct ActivePresetRule {
    label: String,
    title_enabled: bool,
    variants: Vec<ParsedRule>,
}

#[derive(Debug, Clone)]
struct NormalizedTag {
    label: String,
    namespace: String,
}

fn normalize_tags(raw_tags: Option<&Value>) -> Vec<NormalizedTag> {
    let Some(arr) = raw_tags.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        if let Some(s) = item.as_str() {
            push_tag_str(&mut out, s, "", false);
        } else if let Some(obj) = item.as_object() {
            if let Some(children) = obj.get("tags").and_then(Value::as_array) {
                let ns = obj
                    .get("namespace")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                for child in children {
                    if let Some(cs) = child.as_str() {
                        push_tag_str(&mut out, cs, &ns, !ns.is_empty());
                    } else if let Some(co) = child.as_object() {
                        let lbl = co
                            .get("name")
                            .and_then(Value::as_str)
                            .or_else(|| co.get("label").and_then(Value::as_str))
                            .unwrap_or("");
                        push_tag_str(&mut out, lbl, &ns, !ns.is_empty());
                    }
                }
            } else {
                let ns = obj
                    .get("namespace")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                let lbl = obj
                    .get("label")
                    .and_then(Value::as_str)
                    .or_else(|| obj.get("name").and_then(Value::as_str))
                    .unwrap_or("");
                push_tag_str(&mut out, lbl, &ns, !ns.is_empty());
            }
        }
    }
    out
}

fn push_tag_str(out: &mut Vec<NormalizedTag>, raw: &str, ns: &str, explicit_ns: bool) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return;
    }
    if !explicit_ns {
        if let Some(colon) = trimmed.find(':') {
            let prefix = trimmed[..colon].trim().to_ascii_lowercase();
            if is_known_namespace(&prefix) {
                let rest = trimmed[colon + 1..].trim();
                if !rest.is_empty() {
                    out.push(NormalizedTag {
                        label: rest.to_string(),
                        namespace: prefix,
                    });
                    return;
                }
            }
        }
    }
    out.push(NormalizedTag {
        label: trimmed.to_string(),
        namespace: ns.to_string(),
    });
}

fn collect_authors(item: &Value, tags: &[NormalizedTag]) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(arr) = item.get("authors").and_then(Value::as_array) {
        for a in arr {
            if let Some(s) = a.as_str() {
                let t = s.trim();
                if !t.is_empty() {
                    out.push(t.to_string());
                }
            } else if let Some(o) = a.as_object() {
                if let Some(s) = o
                    .get("name")
                    .and_then(Value::as_str)
                    .or_else(|| o.get("label").and_then(Value::as_str))
                {
                    let t = s.trim();
                    if !t.is_empty() {
                        out.push(t.to_string());
                    }
                }
            }
        }
    }
    for key in ["author", "uploader"] {
        if let Some(s) = item.get(key).and_then(Value::as_str) {
            let t = s.trim();
            if !t.is_empty() {
                out.push(t.to_string());
            }
        }
    }
    for tag in tags {
        if matches!(tag.namespace.as_str(), "artist" | "author" | "group") {
            out.push(tag.label.clone());
        }
    }
    out
}

#[derive(Debug, Clone)]
pub struct BlockFilter {
    subscriptions_enabled: bool,
    hide_previews: bool,
    blocked_works: HashSet<String>,
    blocked_authors_lower: Vec<String>,
    blocked_author_works: HashMap<String, HashSet<String>>,
    custom_rules: Vec<CustomRuleGroup>,
    preset_rules: Vec<ActivePresetRule>,
}

impl BlockFilter {
    pub fn from_settings(settings: &Value) -> Self {
        let subscriptions_enabled = settings
            .get("filterSubscriptionsByBlockRules")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let hide_previews = settings
            .get("hidePreviews")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let blocked_works: HashSet<String> = value_strings(settings.get("blockedWorks"))
            .into_iter()
            .collect();
        let blocked_authors = value_strings(settings.get("blockedAuthors"));
        let blocked_authors_lower: Vec<String> =
            blocked_authors.iter().map(|s| s.to_lowercase()).collect();

        let mut blocked_author_works: HashMap<String, HashSet<String>> = HashMap::new();
        if let Some(map) = settings.get("blockedAuthorWorks").and_then(Value::as_object) {
            for author in &blocked_authors {
                if let Some(list) = map.get(author) {
                    let set: HashSet<String> = value_strings(Some(list)).into_iter().collect();
                    if !set.is_empty() {
                        blocked_author_works.insert(author.clone(), set);
                    }
                }
            }
        }

        let mut alias_map: HashMap<String, Vec<String>> = HashMap::new();
        if let Some(map) = settings.get("blockedTagAliases").and_then(Value::as_object) {
            for (k, v) in map {
                let vals = value_strings(Some(v));
                if !vals.is_empty() {
                    alias_map.insert(k.clone(), vals);
                }
            }
        }

        let mut custom_rules = Vec::new();
        for raw in value_strings(settings.get("blockedWords")) {
            let variants = expand_rule(&raw, &alias_map);
            if !variants.is_empty() {
                custom_rules.push(CustomRuleGroup { raw, variants });
            }
        }

        let mut preset_rules = Vec::new();
        if let Some(presets_cfg) = settings.get("blockPresets").and_then(Value::as_object) {
            for preset in &vocabulary().presets {
                let Some(cfg) = presets_cfg.get(&preset.id).and_then(Value::as_object) else {
                    continue;
                };
                if cfg.get("on").and_then(Value::as_bool) != Some(true) {
                    continue;
                }
                let title_enabled = cfg.get("title").and_then(Value::as_bool).unwrap_or(false);
                let strong_enabled = cfg.get("strong").and_then(Value::as_bool).unwrap_or(false);
                let mut preset_aliases: HashMap<String, Vec<String>> = HashMap::new();
                if let Some(amap) = cfg.get("aliases").and_then(Value::as_object) {
                    for (k, v) in amap {
                        let vals = value_strings(Some(v));
                        if !vals.is_empty() {
                            preset_aliases.insert(k.clone(), vals);
                        }
                    }
                }
                let base_entries = cfg
                    .get("entries")
                    .and_then(Value::as_array)
                    .map(|_| value_strings(cfg.get("entries")))
                    .unwrap_or_else(|| preset.entries.clone());
                let strong_entries = if strong_enabled {
                    cfg.get("strongEntries")
                        .and_then(Value::as_array)
                        .map(|_| value_strings(cfg.get("strongEntries")))
                        .unwrap_or_else(|| preset.strong_entries.clone())
                } else {
                    Vec::new()
                };
                let mut seen = HashSet::new();
                for entry in base_entries.into_iter().chain(strong_entries.into_iter()) {
                    if !seen.insert(entry.clone()) {
                        continue;
                    }
                    let variants = expand_rule(&entry, &preset_aliases);
                    if !variants.is_empty() {
                        preset_rules.push(ActivePresetRule {
                            label: format!("{}：{}", preset.name, entry),
                            title_enabled,
                            variants,
                        });
                    }
                }
            }
        }

        Self {
            subscriptions_enabled,
            hide_previews,
            blocked_works,
            blocked_authors_lower,
            blocked_author_works,
            custom_rules,
            preset_rules,
        }
    }

    pub fn is_empty(&self) -> bool {
        !self.hide_previews
            && self.blocked_works.is_empty()
            && self.blocked_authors_lower.is_empty()
            && self.blocked_author_works.is_empty()
            && self.custom_rules.is_empty()
            && self.preset_rules.is_empty()
    }

    pub fn subscriptions_enabled(&self) -> bool {
        self.subscriptions_enabled && !self.is_empty()
    }

    fn check_exact_identity(&self, source: &str, work_id: &str, authors: &[String]) -> Option<String> {
        if !work_id.is_empty() && !self.blocked_works.is_empty() {
            let key = format!("{source}:{work_id}");
            let json_key = serde_json::json!([source, work_id]).to_string();
            if self.blocked_works.contains(&key) || self.blocked_works.contains(&json_key) {
                return Some("work".to_string());
            }
        }
        if !self.blocked_authors_lower.is_empty() {
            for author in authors {
                let lower = author.to_lowercase();
                let scoped = format!("{source}:{author}").to_lowercase();
                if self
                    .blocked_authors_lower
                    .iter()
                    .any(|b| b == &lower || b == &scoped)
                {
                    return Some("author".to_string());
                }
            }
        }
        if !work_id.is_empty() && !self.blocked_author_works.is_empty() {
            let key = format!("{source}:{work_id}");
            if self
                .blocked_author_works
                .values()
                .any(|set| set.contains(&key))
            {
                return Some("author".to_string());
            }
        }
        None
    }

    pub fn match_subscription_event(&self, item: &Value) -> Option<String> {
        if !self.subscriptions_enabled() {
            return None;
        }
        let source = item["source"].as_str().unwrap_or("").trim();
        let work_id = item["workId"]
            .as_str()
            .or_else(|| item["contentId"].as_str())
            .or_else(|| item["content_id"].as_str())
            .or_else(|| item["id"].as_str())
            .unwrap_or("")
            .trim();
        let tags = normalize_tags(item.get("tags"));
        let authors = collect_authors(item, &tags);

        if let Some(reason) = self.check_exact_identity(source, work_id, &authors) {
            return Some(reason);
        }
        if self.hide_previews && item["previewOnly"].as_bool() == Some(true) {
            return Some("preview".to_string());
        }

        let mut titles = Vec::new();
        for key in ["title", "workTitle", "chapterTitle"] {
            if let Some(s) = item[key].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                titles.push(s);
            }
        }
        let summary = item["summary"].as_str().map(str::trim).unwrap_or("");
        let target_labels = value_strings(item.get("targetLabels"));

        let mut full_texts: Vec<&str> = Vec::new();
        full_texts.extend(titles.iter().copied());
        if !summary.is_empty() {
            full_texts.push(summary);
        }
        for a in &authors {
            full_texts.push(a.as_str());
        }
        for lbl in &target_labels {
            full_texts.push(lbl.as_str());
        }

        for group in &self.custom_rules {
            for rule in &group.variants {
                let matched = match rule.scope.as_str() {
                    "" | "all" => {
                        tags.iter().any(|t| rule.test_tag(&t.label))
                            || full_texts.iter().any(|txt| rule.test_text(txt))
                    }
                    "title" => titles.iter().any(|t| rule.test_text(t)),
                    "summary" => !summary.is_empty() && rule.test_text(summary),
                    "author" => authors
                        .iter()
                        .any(|a| rule.test_tag(a) || rule.test_text(a)),
                    "work" => {
                        !work_id.is_empty()
                            && (rule.test_tag(work_id)
                                || rule.test_tag(&format!("{source}:{work_id}")))
                    }
                    "source" => !source.is_empty() && rule.test_tag(source),
                    "tag" => tags.iter().any(|t| rule.test_tag(&t.label)),
                    other => tags
                        .iter()
                        .any(|t| t.namespace == other && rule.test_tag(&t.label)),
                };
                if matched {
                    return Some(group.raw.clone());
                }
            }
        }

        let mut preset_texts: Vec<&str> = titles;
        if !summary.is_empty() {
            preset_texts.push(summary);
        }

        for preset in &self.preset_rules {
            let match_text = preset.title_enabled || tags.is_empty();
            for rule in &preset.variants {
                if rule.scope == "title" && !preset.title_enabled {
                    continue;
                }
                if rule.scope != "title" && tags.iter().any(|t| rule.test_tag(&t.label)) {
                    return Some(preset.label.clone());
                }
                if match_text
                    && rule.scope != "tag"
                    && preset_texts.iter().any(|txt| rule.test_preset_text(txt))
                {
                    return Some(preset.label.clone());
                }
            }
        }

        None
    }

    pub fn match_work(&self, work: &Value) -> Option<String> {
        if self.is_empty() {
            return None;
        }
        let source = work["source"].as_str().unwrap_or("").trim();
        let work_id = work["workId"]
            .as_str()
            .or_else(|| work["id"].as_str())
            .unwrap_or("")
            .trim();
        let title = work["title"].as_str().unwrap_or("").trim();
        let tags = normalize_tags(work.get("tags"));
        let authors = collect_authors(work, &tags);

        if let Some(reason) = self.check_exact_identity(source, work_id, &authors) {
            return Some(reason);
        }
        if self.hide_previews && work["previewOnly"].as_bool() == Some(true) {
            return Some("preview".to_string());
        }

        for group in &self.custom_rules {
            for rule in &group.variants {
                let matched = match rule.scope.as_str() {
                    "title" => rule.test_text(title),
                    "author" => authors.iter().any(|a| rule.test_tag(a)),
                    "work" => {
                        !work_id.is_empty()
                            && (rule.test_tag(work_id)
                                || rule.test_tag(&format!("{source}:{work_id}")))
                    }
                    "source" => !source.is_empty() && rule.test_tag(source),
                    "" | "tag" => tags.iter().any(|t| rule.test_tag(&t.label)),
                    "all" => {
                        rule.test_text(title) || tags.iter().any(|t| rule.test_tag(&t.label))
                    }
                    other => tags
                        .iter()
                        .any(|t| t.namespace == other && rule.test_tag(&t.label)),
                };
                if matched {
                    return Some(group.raw.clone());
                }
            }
        }

        for preset in &self.preset_rules {
            for rule in &preset.variants {
                if rule.scope == "title" && !preset.title_enabled {
                    continue;
                }
                if rule.scope != "title" && tags.iter().any(|t| rule.test_tag(&t.label)) {
                    return Some(preset.label.clone());
                }
                if preset.title_enabled
                    && rule.scope != "tag"
                    && !title.is_empty()
                    && rule.test_preset_text(title)
                {
                    return Some(preset.label.clone());
                }
            }
        }

        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn plain_word_matches_subscription_title_summary_and_respects_ascii_word_boundary() {
        let settings = json!({
            "blockedWords": ["AI", "牛头人", "author:BadCircle", "source:spam"],
        });
        let filter = BlockFilter::from_settings(&settings);

        // Plain English word matches standalone token in title
        assert_eq!(
            filter.match_subscription_event(&json!({
                "source": "asmr200",
                "title": "[AI generated] Whispering ASMR",
            })),
            Some("AI".into())
        );

        // Should NOT false-positive on "Maid" or "Daily"
        assert_eq!(
            filter.match_subscription_event(&json!({
                "source": "asmr200",
                "title": "Daily Maid Whispering",
            })),
            None
        );

        // Plain Chinese word matches in summary
        assert_eq!(
            filter.match_subscription_event(&json!({
                "source": "ehentai",
                "title": "Some Comic",
                "summary": "纯爱党勿入，含牛头人情节",
            })),
            Some("牛头人".into())
        );

        // Author scope
        assert_eq!(
            filter.match_subscription_event(&json!({
                "source": "asmr200",
                "title": "Safe title",
                "author": "BadCircle",
            })),
            Some("author:BadCircle".into())
        );

        // Source scope
        assert_eq!(
            filter.match_subscription_event(&json!({
                "source": "spam",
                "title": "Anything",
            })),
            Some("source:spam".into())
        );
    }

    #[test]
    fn presets_with_lookarounds_work_without_panicking() {
        let settings = json!({
            "blockPresets": {
                "ai": { "on": true, "title": true },
                "ntr": { "on": true, "title": true },
                "gay": { "on": true, "title": true }
            }
        });
        let filter = BlockFilter::from_settings(&settings);

        assert!(filter
            .match_subscription_event(&json!({
                "source": "pixiv",
                "title": "Beautiful AI生成 illustration"
            }))
            .is_some());

        assert!(filter
            .match_subscription_event(&json!({
                "source": "ehentai",
                "title": "Netorare story"
            }))
            .is_some());

        // Negative lookahead `男同(?:性[恋戀])?(?![学學事])` should NOT block `男同学`
        let lookahead_filter = BlockFilter::from_settings(&json!({
            "blockedWords": ["regex:男同(?:性[恋戀])?(?![学學事])"]
        }));
        assert_eq!(
            lookahead_filter.match_subscription_event(&json!({
                "source": "novel",
                "title": "我的男同学今天请假了"
            })),
            None
        );
        // Should block `男同性恋`
        assert!(lookahead_filter
            .match_subscription_event(&json!({
                "source": "novel",
                "title": "男同性恋题材合集"
            }))
            .is_some());
        // Preset `gay` blocks `男同性恋` and does not block unrelated titles
        assert!(filter
            .match_subscription_event(&json!({
                "source": "novel",
                "title": "男同性恋题材合集"
            }))
            .is_some());
        assert_eq!(
            filter.match_subscription_event(&json!({
                "source": "novel",
                "title": "日常校园轻小说"
            })),
            None
        );
    }

    #[test]
    fn subscription_filter_toggle_can_disable_filtering() {
        let settings = json!({
            "blockedWords": ["NTR"],
            "filterSubscriptionsByBlockRules": false
        });
        let filter = BlockFilter::from_settings(&settings);
        assert_eq!(
            filter.match_subscription_event(&json!({
                "source": "ehentai",
                "title": "NTR Special"
            })),
            None
        );
    }
}
