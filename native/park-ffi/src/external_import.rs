use crate::{ProgressStore, StorageError};
use regex::{Regex, RegexBuilder};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha1::Sha1;
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

type Result<T> = std::result::Result<T, StorageError>;

fn io<T>(result: std::io::Result<T>) -> Result<T> {
    result.map_err(|_| StorageError::IoFailure)
}

fn sha256_hex(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

fn sha1_hex16(bytes: &[u8]) -> String {
    format!("{:x}", Sha1::digest(bytes))[..16].to_owned()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn natural_cmp(mut left: &str, mut right: &str) -> Ordering {
    fn part(s: &str) -> (&str, &str) {
        let digit = s.as_bytes()[0].is_ascii_digit();
        let end = s
            .char_indices()
            .find(|(_, ch)| ch.is_ascii_digit() != digit)
            .map_or(s.len(), |(offset, _)| offset);
        s.split_at(end)
    }
    while !left.is_empty() && !right.is_empty() {
        let (a, rest_a) = part(left);
        let (b, rest_b) = part(right);
        let order = if a.as_bytes()[0].is_ascii_digit() && b.as_bytes()[0].is_ascii_digit() {
            let (a, b) = (a.trim_start_matches('0'), b.trim_start_matches('0'));
            a.len().cmp(&b.len()).then_with(|| a.cmp(b))
        } else {
            a.to_lowercase().cmp(&b.to_lowercase()).then_with(|| a.cmp(b))
        };
        if order != Ordering::Equal {
            return order;
        }
        left = rest_a;
        right = rest_b;
    }
    left.len().cmp(&right.len())
}

fn is_image_filename(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.starts_with('.') {
        return false;
    }
    matches!(
        lower.rsplit_once('.').map(|(_, ext)| ext),
        Some("jpg" | "jpeg" | "png" | "webp" | "gif" | "avif" | "bmp")
    )
}

fn is_archive_filename(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.starts_with('.') {
        return false;
    }
    matches!(
        lower.rsplit_once('.').map(|(_, ext)| ext),
        Some("cbz" | "zip")
    )
}

fn clean_label(raw: Option<&str>) -> Option<String> {
    raw.map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(64).collect())
}

fn meaningful_dir_label(raw: Option<&str>) -> Option<String> {
    let cleaned = clean_label(raw)?;
    let lower = cleaned.to_ascii_lowercase();
    if lower.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    const GENERIC_NAMES: &[&str] = &[
        "download",
        "downloads",
        "local",
        "files",
        "file",
        "document",
        "documents",
        "storage",
        "emulated",
        "primary",
        "dcim",
        "pictures",
        "picture",
        "images",
        "image",
        "comics",
        "comic",
        "manga",
        "books",
        "book",
        "media",
        "sdcard",
        "external",
        "selected folder",
        "staging",
        "temp",
        "tmp",
        "cache",
        "saf-import",
    ];
    if GENERIC_NAMES.contains(&lower.as_str()) {
        return None;
    }
    Some(cleaned)
}

// ============================================================================
// Text Decoding & TXT Chapter Auto-Splitting
// ============================================================================

pub fn decode_text_bytes(raw: &[u8]) -> (String, &'static str) {
    if raw.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let (cow, _, _) = encoding_rs::UTF_8.decode(&raw[3..]);
        return (cow.into_owned(), "UTF-8-BOM");
    }
    if raw.starts_with(&[0xFF, 0xFE]) {
        let (cow, _, _) = encoding_rs::UTF_16LE.decode(&raw[2..]);
        return (cow.into_owned(), "UTF-16LE");
    }
    if raw.starts_with(&[0xFE, 0xFF]) {
        let (cow, _, _) = encoding_rs::UTF_16BE.decode(&raw[2..]);
        return (cow.into_owned(), "UTF-16BE");
    }
    if let Ok(s) = std::str::from_utf8(raw) {
        return (s.to_owned(), "UTF-8");
    }
    let (cow, _, _) = encoding_rs::GB18030.decode(raw);
    (cow.into_owned(), "GB18030")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedNovelChapter {
    pub title: String,
    pub paragraphs: Vec<String>,
}

fn primary_chapter_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)^[ \t\u{3000}【\[=\-—*★☆■◆●]*((?:第[零〇一二三四五六七八九十百千万两0-9０-９]+[章节回卷集部篇话話幕折])|(?:(?:序[章言曲]?|楔子|引子|前言|后记|後記|尾声|尾聲|终章|終章|番外|外传|外傳|特别篇|特別篇|特典篇)(?:[0-9零一二三四五六七八九十百]*))|(?:(?:Chapter|Episode|Part|Prologue|Epilogue|Section|Vol\.?|Volume|Act)[ \t]+[0-9IVXivx]+))(?:[ \t\u{3000}:：\-—·、.】\]=*]*.*)?$",
        )
        .expect("primary chapter regex")
    })
}

fn secondary_numeric_chapter_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"^[ \t\u{3000}]*(?:(?:\d{1,4}[、.．:：\s]+[^\s])|(?:[（(][零〇一二三四五六七八九十百0-9]{1,5}[）)][ \t\u{3000}]*[^\s])|(?:[零〇一二三四五六七八九十百]{1,4}[、.．][ \t\u{3000}]*[^\s]))",
        )
        .expect("secondary numeric chapter regex")
    })
}

fn lines_to_paragraphs(lines: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    for line in lines {
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            out.push(trimmed.to_owned());
        }
    }
    out
}

fn split_long_paragraphs(paragraphs: Vec<String>, fallback_title: &str) -> Vec<ParsedNovelChapter> {
    let total_chars: usize = paragraphs.iter().map(|p| p.chars().count()).sum();
    if total_chars <= 25_000 {
        return vec![ParsedNovelChapter {
            title: fallback_title.to_owned(),
            paragraphs,
        }];
    }
    const CHUNK_TARGET: usize = 12_000;
    let mut chapters = Vec::new();
    let mut current = Vec::new();
    let mut count = 0usize;
    for para in paragraphs {
        let len = para.chars().count();
        if count >= CHUNK_TARGET && !current.is_empty() {
            let idx = chapters.len() + 1;
            chapters.push(ParsedNovelChapter {
                title: format!("第 {idx} 节"),
                paragraphs: std::mem::take(&mut current),
            });
            count = 0;
        }
        current.push(para);
        count += len;
    }
    if !current.is_empty() {
        let idx = chapters.len() + 1;
        chapters.push(ParsedNovelChapter {
            title: format!("第 {idx} 节"),
            paragraphs: current,
        });
    }
    chapters
}

pub fn split_txt_chapters(
    text: &str,
    auto_split: bool,
    custom_regex: Option<&str>,
    fallback_title: &str,
) -> Result<Vec<ParsedNovelChapter>> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();
    if !auto_split {
        let paragraphs = lines_to_paragraphs(&lines);
        if paragraphs.is_empty() {
            return Err(StorageError::InvalidDownload);
        }
        return Ok(vec![ParsedNovelChapter {
            title: fallback_title.to_owned(),
            paragraphs,
        }]);
    }

    let custom_re = match custom_regex.map(str::trim).filter(|s| !s.is_empty()) {
        Some(pat) => Some(
            RegexBuilder::new(pat)
                .size_limit(1 << 20)
                .build()
                .map_err(|_| StorageError::InvalidDownload)?,
        ),
        None => None,
    };

    let mut headings: Vec<(usize, String)> = Vec::new();
    if let Some(ref re) = custom_re {
        for (idx, line) in lines.iter().enumerate() {
            let trimmed = line.trim();
            if !trimmed.is_empty() && trimmed.chars().count() <= 96 && re.is_match(trimmed) {
                headings.push((idx, trimmed.to_owned()));
            }
        }
    } else {
        let primary = primary_chapter_regex();
        for (idx, line) in lines.iter().enumerate() {
            let trimmed = line.trim();
            if !trimmed.is_empty() && trimmed.chars().count() <= 64 && primary.is_match(trimmed) {
                headings.push((idx, trimmed.to_owned()));
            }
        }
        if headings.is_empty() {
            let secondary = secondary_numeric_chapter_regex();
            let mut candidates = Vec::new();
            for (idx, line) in lines.iter().enumerate() {
                let trimmed = line.trim();
                if !trimmed.is_empty()
                    && trimmed.chars().count() <= 48
                    && secondary.is_match(trimmed)
                {
                    candidates.push((idx, trimmed.to_owned()));
                }
            }
            if candidates.len() >= 3 {
                headings = candidates;
            }
        }
    }

    if headings.is_empty() {
        let paragraphs = lines_to_paragraphs(&lines);
        if paragraphs.is_empty() {
            return Err(StorageError::InvalidDownload);
        }
        return Ok(split_long_paragraphs(paragraphs, fallback_title));
    }

    let mut chapters = Vec::new();
    let first_start = headings[0].0;
    if first_start > 0 {
        let preface = lines_to_paragraphs(&lines[..first_start]);
        let preface_chars: usize = preface.iter().map(|p| p.chars().count()).sum();
        if preface_chars >= 20 {
            chapters.push(ParsedNovelChapter {
                title: "序言".to_owned(),
                paragraphs: preface,
            });
        }
    }

    for i in 0..headings.len() {
        let (line_idx, ref heading) = headings[i];
        let next_idx = headings
            .get(i + 1)
            .map(|(n, _)| *n)
            .unwrap_or(lines.len());
        let body = lines_to_paragraphs(&lines[line_idx + 1..next_idx]);
        if body.is_empty() {
            // Skip bare TOC lines at the start of a txt when the next line is immediately another heading.
            if next_idx <= line_idx + 2 && i + 1 < headings.len() {
                continue;
            }
            // Keep at least the heading if there's trailing section text.
            continue;
        }
        chapters.push(ParsedNovelChapter {
            title: heading.clone(),
            paragraphs: body,
        });
    }

    if chapters.is_empty() {
        let paragraphs = lines_to_paragraphs(&lines);
        if paragraphs.is_empty() {
            return Err(StorageError::InvalidDownload);
        }
        return Ok(split_long_paragraphs(paragraphs, fallback_title));
    }

    Ok(chapters)
}

// ============================================================================
// EPUB 2 / EPUB 3 Parsing (Zero extra heavy crates, reuses `zip`)
// ============================================================================

pub struct ParsedEpub {
    pub title: String,
    pub authors: Vec<String>,
    pub description: String,
    pub language: Option<String>,
    pub tags: Vec<String>,
    pub cover_bytes: Option<Vec<u8>>,
    pub chapters: Vec<ParsedNovelChapter>,
}

fn decode_xml_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_owned();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';').filter(|&pos| pos <= 12) {
            let entity = &after[..semi];
            let decoded = match entity {
                "amp" => Some("&".to_owned()),
                "lt" => Some("<".to_owned()),
                "gt" => Some(">".to_owned()),
                "quot" => Some("\"".to_owned()),
                "apos" => Some("'".to_owned()),
                "nbsp" => Some(" ".to_owned()),
                "mdash" => Some("—".to_owned()),
                "ndash" => Some("–".to_owned()),
                "hellip" => Some("…".to_owned()),
                "ldquo" => Some("“".to_owned()),
                "rdquo" => Some("”".to_owned()),
                "lsquo" => Some("‘".to_owned()),
                "rsquo" => Some("’".to_owned()),
                "copy" => Some("©".to_owned()),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                        .map(|c| c.to_string())
                }
                _ if entity.starts_with('#') => entity[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string()),
                _ => None,
            };
            if let Some(val) = decoded {
                out.push_str(&val);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

fn extract_attr(tag: &str, name: &str) -> Option<String> {
    let re = Regex::new(&format!(
        r#"(?i)(?:^|[\s<]){}\s*=\s*(?:"([^"]*)"|'([^']*)')"#,
        regex::escape(name)
    ))
    .ok()?;
    let caps = re.captures(tag)?;
    let raw = caps.get(1).or_else(|| caps.get(2))?.as_str();
    Some(decode_xml_entities(raw.trim()))
}

fn extract_tag_texts(xml: &str, tag_local: &str) -> Vec<String> {
    let re = match Regex::new(&format!(
        r"(?is)<(?:[a-z0-9_-]+:)?{}(?:\s[^>]*)?>(.*?)</(?:[a-z0-9_-]+:)?{}>",
        regex::escape(tag_local),
        regex::escape(tag_local)
    )) {
        Ok(r) => r,
        Err(_) => return Vec::new(),
    };
    let strip_tags = Regex::new(r"(?is)<[^>]+>").unwrap();
    re.captures_iter(xml)
        .filter_map(|c| {
            let inner = c.get(1)?.as_str();
            let plain = decode_xml_entities(&strip_tags.replace_all(inner, ""));
            let trimmed = plain.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_owned())
        })
        .collect()
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn normalize_zip_rel(base_dir: &str, href: &str) -> String {
    let without_frag = href.split('#').next().unwrap_or(href);
    let without_query = without_frag.split('?').next().unwrap_or(without_frag);
    let decoded = percent_decode_utf8(without_query).replace('\\', "/");
    let joined = if base_dir.is_empty() || decoded.starts_with('/') {
        decoded.trim_start_matches('/').to_owned()
    } else {
        format!("{}/{}", base_dir.trim_end_matches('/'), decoded)
    };
    let mut parts: Vec<&str> = Vec::new();
    for seg in joined.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

fn read_zip_bytes(zip: &mut zip::ZipArchive<Cursor<&[u8]>>, name: &str, max_bytes: usize) -> Option<Vec<u8>> {
    // Try exact match first, then case-insensitive fallback.
    let index = (0..zip.len()).find(|&i| {
        zip.by_index_raw(i)
            .ok()
            .is_some_and(|e| e.name().replace('\\', "/") == name)
    }).or_else(|| {
        let lower = name.to_ascii_lowercase();
        (0..zip.len()).find(|&i| {
            zip.by_index_raw(i)
                .ok()
                .is_some_and(|e| e.name().replace('\\', "/").to_ascii_lowercase() == lower)
        })
    })?;
    let entry = zip.by_index(index).ok()?;
    if entry.size() as usize > max_bytes {
        return None;
    }
    let mut buf = Vec::with_capacity(entry.size().min(max_bytes as u64) as usize);
    entry.take(max_bytes as u64 + 1).read_to_end(&mut buf).ok()?;
    if buf.len() > max_bytes {
        return None;
    }
    Some(buf)
}

fn xhtml_to_paragraphs(html: &str) -> (Option<String>, Vec<String>) {
    static RE_COMMENTS: OnceLock<Regex> = OnceLock::new();
    static RE_HEAD: OnceLock<Regex> = OnceLock::new();
    static RE_SCRIPT_STYLE: OnceLock<Regex> = OnceLock::new();
    static RE_HEADING: OnceLock<Regex> = OnceLock::new();
    static RE_TITLE: OnceLock<Regex> = OnceLock::new();
    static RE_BR: OnceLock<Regex> = OnceLock::new();
    static RE_BLOCK_END: OnceLock<Regex> = OnceLock::new();
    static RE_TAGS: OnceLock<Regex> = OnceLock::new();

    let re_comments = RE_COMMENTS.get_or_init(|| Regex::new(r"(?is)<!--.*?-->").unwrap());
    let re_head = RE_HEAD.get_or_init(|| Regex::new(r"(?is)<head\b[^>]*>.*?</head>").unwrap());
    let re_script_style = RE_SCRIPT_STYLE
        .get_or_init(|| Regex::new(r"(?is)<(?:script|style|svg)\b[^>]*>.*?</(?:script|style|svg)>").unwrap());
    let re_heading =
        RE_HEADING.get_or_init(|| Regex::new(r"(?is)<h[1-3]\b[^>]*>(.*?)</h[1-3]>").unwrap());
    let re_title =
        RE_TITLE.get_or_init(|| Regex::new(r"(?is)<title\b[^>]*>(.*?)</title>").unwrap());
    let re_br = RE_BR.get_or_init(|| Regex::new(r"(?is)<br\s*/?>").unwrap());
    let re_block_end = RE_BLOCK_END.get_or_init(|| {
        Regex::new(r"(?is)</(?:p|div|h[1-6]|li|blockquote|section|article|tr|dt|dd|pre)>").unwrap()
    });
    let re_tags = RE_TAGS.get_or_init(|| Regex::new(r"(?is)<[^>]+>").unwrap());

    let no_comments = re_comments.replace_all(html, "");
    let heading_title = re_heading
        .captures(&no_comments)
        .or_else(|| re_title.captures(&no_comments))
        .and_then(|c| {
            let raw = re_tags.replace_all(c.get(1)?.as_str(), "");
            let dec = decode_xml_entities(&raw);
            let t = dec.split_whitespace().collect::<Vec<_>>().join(" ");
            (!t.is_empty() && t.chars().count() <= 96).then_some(t)
        });

    let body_only = re_head.replace_all(&no_comments, "");
    let cleaned = re_script_style.replace_all(&body_only, "");
    let with_breaks = re_br.replace_all(&cleaned, "\n");
    let with_blocks = re_block_end.replace_all(&with_breaks, "\n\n");
    let stripped = re_tags.replace_all(&with_blocks, "");
    let decoded = decode_xml_entities(&stripped);

    let mut paragraphs = Vec::new();
    for line in decoded.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            paragraphs.push(trimmed.to_owned());
        }
    }
    (heading_title, paragraphs)
}

pub fn parse_epub_bytes(raw: &[u8], fallback_title: &str) -> Result<ParsedEpub> {
    let mut zip = zip::ZipArchive::new(Cursor::new(raw)).map_err(|_| StorageError::InvalidDownload)?;

    // 1. Locate OPF package path from META-INF/container.xml (or fallback scan)
    let opf_path = read_zip_bytes(&mut zip, "META-INF/container.xml", 2 * 1024 * 1024)
        .and_then(|bytes| {
            let xml = String::from_utf8_lossy(&bytes);
            let re = Regex::new(r"(?is)<rootfile\b[^>]*>").ok()?;
            let tag = re.find(&xml)?.as_str();
            extract_attr(tag, "full-path")
        })
        .or_else(|| {
            (0..zip.len()).find_map(|i| {
                let entry = zip.by_index_raw(i).ok()?;
                let name = entry.name().replace('\\', "/");
                name.to_ascii_lowercase().ends_with(".opf").then_some(name)
            })
        })
        .ok_or(StorageError::InvalidDownload)?;

    let opf_dir = opf_path
        .rsplit_once('/')
        .map(|(dir, _)| dir.to_owned())
        .unwrap_or_default();
    let opf_bytes =
        read_zip_bytes(&mut zip, &opf_path, 8 * 1024 * 1024).ok_or(StorageError::InvalidDownload)?;
    let opf_xml = String::from_utf8_lossy(&opf_bytes).into_owned();

    // 2. Metadata
    let title = extract_tag_texts(&opf_xml, "title")
        .into_iter()
        .next()
        .unwrap_or_else(|| fallback_title.to_owned());
    let authors = extract_tag_texts(&opf_xml, "creator");
    let description = extract_tag_texts(&opf_xml, "description")
        .into_iter()
        .next()
        .unwrap_or_default();
    let language = extract_tag_texts(&opf_xml, "language").into_iter().next();
    let tags = extract_tag_texts(&opf_xml, "subject");

    // 3. Manifest items
    #[derive(Clone)]
    struct ManifestItem {
        id: String,
        href: String,
        media_type: String,
        properties: String,
    }
    let item_re = Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?item\b[^>]*>").unwrap();
    let mut manifest: HashMap<String, ManifestItem> = HashMap::new();
    let mut manifest_list: Vec<ManifestItem> = Vec::new();
    for m in item_re.find_iter(&opf_xml) {
        let tag = m.as_str();
        if let (Some(id), Some(href)) = (extract_attr(tag, "id"), extract_attr(tag, "href")) {
            let item = ManifestItem {
                id: id.clone(),
                href,
                media_type: extract_attr(tag, "media-type").unwrap_or_default(),
                properties: extract_attr(tag, "properties").unwrap_or_default(),
            };
            manifest_list.push(item.clone());
            manifest.insert(id, item);
        }
    }

    // 4. Cover image detection (EPUB 3 properties="cover-image" -> EPUB 2 <meta name="cover"> -> heuristic)
    let meta_re = Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?meta\b[^>]*>").unwrap();
    let meta_cover_id = meta_re.find_iter(&opf_xml).find_map(|m| {
        let tag = m.as_str();
        if extract_attr(tag, "name").as_deref() == Some("cover") {
            extract_attr(tag, "content")
        } else {
            None
        }
    });
    let cover_item = manifest_list
        .iter()
        .find(|i| i.properties.split_whitespace().any(|p| p == "cover-image"))
        .or_else(|| meta_cover_id.as_deref().and_then(|id| manifest.get(id)))
        .or_else(|| {
            manifest_list.iter().find(|i| {
                i.media_type.starts_with("image/")
                    && (i.id.to_ascii_lowercase().contains("cover")
                        || i.href.to_ascii_lowercase().contains("cover"))
            })
        });
    let cover_bytes = cover_item.and_then(|item| {
        let path = normalize_zip_rel(&opf_dir, &item.href);
        read_zip_bytes(&mut zip, &path, 16 * 1024 * 1024)
    });

    // 5. TOC title map (toc.ncx + EPUB 3 nav)
    let mut toc_titles: HashMap<String, String> = HashMap::new();
    if let Some(ncx_item) = manifest_list
        .iter()
        .find(|i| i.media_type == "application/x-dtbncx+xml" || i.href.to_ascii_lowercase().ends_with(".ncx"))
    {
        let ncx_path = normalize_zip_rel(&opf_dir, &ncx_item.href);
        let ncx_dir = ncx_path
            .rsplit_once('/')
            .map(|(d, _)| d.to_owned())
            .unwrap_or_default();
        if let Some(ncx_bytes) = read_zip_bytes(&mut zip, &ncx_path, 4 * 1024 * 1024) {
            let ncx = String::from_utf8_lossy(&ncx_bytes);
            let nav_re = Regex::new(
                r"(?is)<navPoint\b[^>]*>.*?<navLabel\b[^>]*>.*?<text\b[^>]*>(.*?)</text>.*?</navLabel>.*?<content\b([^>]*)>",
            )
            .unwrap();
            for caps in nav_re.captures_iter(&ncx) {
                if let (Some(lbl), Some(attrs)) = (caps.get(1), caps.get(2)) {
                    let text = decode_xml_entities(lbl.as_str()).trim().to_owned();
                    if let Some(src) = extract_attr(attrs.as_str(), "src") {
                        let resolved = normalize_zip_rel(&ncx_dir, &src);
                        if !text.is_empty() {
                            toc_titles.entry(resolved).or_insert(text);
                        }
                    }
                }
            }
        }
    }
    if let Some(nav_item) = manifest_list
        .iter()
        .find(|i| i.properties.split_whitespace().any(|p| p == "nav"))
    {
        let nav_path = normalize_zip_rel(&opf_dir, &nav_item.href);
        let nav_dir = nav_path
            .rsplit_once('/')
            .map(|(d, _)| d.to_owned())
            .unwrap_or_default();
        if let Some(nav_bytes) = read_zip_bytes(&mut zip, &nav_path, 4 * 1024 * 1024) {
            let nav_html = String::from_utf8_lossy(&nav_bytes);
            let link_re = Regex::new(r"(?is)<a\b([^>]*)>(.*?)</a>").unwrap();
            let strip = Regex::new(r"(?is)<[^>]+>").unwrap();
            for caps in link_re.captures_iter(&nav_html) {
                if let (Some(attrs), Some(inner)) = (caps.get(1), caps.get(2)) {
                    if let Some(href) = extract_attr(attrs.as_str(), "href") {
                        let resolved = normalize_zip_rel(&nav_dir, &href);
                        let lbl = decode_xml_entities(&strip.replace_all(inner.as_str(), ""))
                            .split_whitespace()
                            .collect::<Vec<_>>()
                            .join(" ");
                        if !lbl.is_empty() {
                            toc_titles.entry(resolved).or_insert(lbl);
                        }
                    }
                }
            }
        }
    }

    // 6. Spine reading order
    let itemref_re = Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?itemref\b[^>]*>").unwrap();
    let mut spine_ids: Vec<String> = itemref_re
        .find_iter(&opf_xml)
        .filter_map(|m| extract_attr(m.as_str(), "idref"))
        .collect();
    if spine_ids.is_empty() {
        spine_ids = manifest_list
            .iter()
            .filter(|i| {
                i.media_type.contains("html")
                    || i.href.to_ascii_lowercase().ends_with(".xhtml")
                    || i.href.to_ascii_lowercase().ends_with(".html")
            })
            .map(|i| i.id.clone())
            .collect();
    }

    let mut chapters = Vec::new();
    for idref in spine_ids {
        let Some(item) = manifest.get(&idref) else {
            continue;
        };
        if item.properties.split_whitespace().any(|p| p == "nav") {
            continue;
        }
        let path = normalize_zip_rel(&opf_dir, &item.href);
        let Some(bytes) = read_zip_bytes(&mut zip, &path, 16 * 1024 * 1024) else {
            continue;
        };
        let (html, _) = decode_text_bytes(&bytes);
        let (heading, paragraphs) = xhtml_to_paragraphs(&html);
        if paragraphs.is_empty() {
            continue;
        }
        let ch_title = toc_titles
            .get(&path)
            .cloned()
            .or(heading)
            .unwrap_or_else(|| format!("第 {} 章", chapters.len() + 1));
        chapters.push(ParsedNovelChapter {
            title: ch_title,
            paragraphs,
        });
    }

    if chapters.is_empty() {
        return Err(StorageError::InvalidDownload);
    }

    Ok(ParsedEpub {
        title,
        authors,
        description,
        language,
        tags,
        cover_bytes,
        chapters,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelPreviewChapter {
    pub index: usize,
    pub title: String,
    pub chars: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelPreview {
    pub format: String,
    pub encoding: String,
    pub title: String,
    pub authors: Vec<String>,
    pub has_cover: bool,
    pub chapter_count: usize,
    pub total_chars: usize,
    pub sample_chapters: Vec<NovelPreviewChapter>,
}

fn filename_stem(filename: &str) -> String {
    Path::new(filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Imported Novel")
        .to_owned()
}

fn is_epub_input(raw: &[u8], filename: &str) -> bool {
    filename.to_ascii_lowercase().ends_with(".epub") || raw.starts_with(b"PK\x03\x04")
}

pub fn preview_novel_bytes(
    raw: &[u8],
    filename: &str,
    auto_split: bool,
    chapter_regex: Option<&str>,
) -> Result<NovelPreview> {
    let fallback = filename_stem(filename);
    if is_epub_input(raw, filename) {
        let epub = parse_epub_bytes(raw, &fallback)?;
        let total_chars: usize = epub
            .chapters
            .iter()
            .flat_map(|c| c.paragraphs.iter())
            .map(|p| p.chars().count())
            .sum();
        let sample = build_sample_chapters(&epub.chapters);
        Ok(NovelPreview {
            format: "epub".into(),
            encoding: "EPUB".into(),
            title: epub.title,
            authors: epub.authors,
            has_cover: epub.cover_bytes.is_some(),
            chapter_count: epub.chapters.len(),
            total_chars,
            sample_chapters: sample,
        })
    } else {
        let (text, enc) = decode_text_bytes(raw);
        let chapters = split_txt_chapters(&text, auto_split, chapter_regex, &fallback)?;
        let total_chars: usize = chapters
            .iter()
            .flat_map(|c| c.paragraphs.iter())
            .map(|p| p.chars().count())
            .sum();
        let sample = build_sample_chapters(&chapters);
        Ok(NovelPreview {
            format: "txt".into(),
            encoding: enc.into(),
            title: fallback,
            authors: Vec::new(),
            has_cover: false,
            chapter_count: chapters.len(),
            total_chars,
            sample_chapters: sample,
        })
    }
}

fn build_sample_chapters(chapters: &[ParsedNovelChapter]) -> Vec<NovelPreviewChapter> {
    let to_row = |idx: usize, c: &ParsedNovelChapter| NovelPreviewChapter {
        index: idx,
        title: c.title.clone(),
        chars: c.paragraphs.iter().map(|p| p.chars().count()).sum(),
    };
    if chapters.len() <= 24 {
        return chapters
            .iter()
            .enumerate()
            .map(|(i, c)| to_row(i, c))
            .collect();
    }
    let mut out = Vec::with_capacity(24);
    for i in 0..16 {
        out.push(to_row(i, &chapters[i]));
    }
    for i in (chapters.len() - 8)..chapters.len() {
        out.push(to_row(i, &chapters[i]));
    }
    out
}

#[derive(Debug, Clone)]
pub struct NovelImportOptions {
    pub filename: String,
    pub title_override: Option<String>,
    pub auto_split: bool,
    pub chapter_regex: Option<String>,
    pub favorite: bool,
    pub category_ids: Vec<i64>,
    pub download_label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelImportResult {
    pub source: String,
    pub work_id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub format: String,
    pub encoding: String,
    pub chapter_count: usize,
    pub first_chapter_id: String,
    pub total_chars: usize,
    pub has_cover: bool,
    pub favorite: bool,
    pub download_label: Option<String>,
}

// ============================================================================
// Tachiyomi / Mihon & EhViewer External Directory Scanner & Importer
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalDirFormat {
    Auto,
    Tachiyomi,
    EhViewer,
}

impl ExternalDirFormat {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "tachiyomi" | "mihon" => Self::Tachiyomi,
            "ehviewer" | "eh" | "e-hentai" => Self::EhViewer,
            _ => Self::Auto,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedExternalWork {
    pub path: String,
    pub detected_format: String,
    pub title: String,
    pub source_name: String,
    pub suggested_label: Option<String>,
    pub gid: Option<String>,
    pub authors: Vec<String>,
    pub tags: Vec<String>,
    pub chapter_count: usize,
    pub page_count: usize,
    pub bytes: u64,
    pub has_cover: bool,
    pub already_imported: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanDirectoryResult {
    pub root_path: String,
    pub detected_db_labels: usize,
    pub items: Vec<ScannedExternalWork>,
}

#[derive(Debug, Clone)]
pub struct EhViewerMeta {
    pub gid: Option<String>,
    pub token: Option<String>,
    pub title: String,
    pub category_tag: Option<String>,
    pub uploader: Option<String>,
}

fn eh_category_name(bitmask: i64) -> Option<&'static str> {
    match bitmask {
        0x1 => Some("Misc"),
        0x2 => Some("Doujinshi"),
        0x4 => Some("Manga"),
        0x8 => Some("Artist CG"),
        0x10 => Some("Game CG"),
        0x20 => Some("Image Set"),
        0x40 => Some("Cosplay"),
        0x80 => Some("Asian Porn"),
        0x100 => Some("Non-H"),
        0x200 => Some("Western"),
        _ => None,
    }
}

fn looks_like_binary_text(s: &str) -> bool {
    s.bytes().any(|b| b == 0 || (b < 0x20 && !matches!(b, b'\r' | b'\n' | b'\t')) || b == 0x7f)
        || s.contains('\u{FFFD}')
}

fn is_signed_integer(s: &str) -> bool {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return false;
    }
    let digits = trimmed.strip_prefix('-').unwrap_or(trimmed);
    !digits.is_empty() && digits.len() <= 12 && digits.chars().all(|c| c.is_ascii_digit())
}

fn is_eh_ptoken_line(s: &str) -> bool {
    let mut parts = s.split_whitespace();
    let Some(idx) = parts.next() else {
        return false;
    };
    let Some(tok) = parts.next() else {
        return false;
    };
    parts.next().is_none()
        && !idx.is_empty()
        && idx.chars().all(|c| c.is_ascii_digit())
        && tok.len() >= 6
        && tok.chars().all(|c| c.is_ascii_hexdigit())
}

fn is_usable_eh_title(s: &str) -> bool {
    let trimmed = s.trim();
    !trimmed.is_empty()
        && !looks_like_binary_text(trimmed)
        && !is_signed_integer(trimmed)
        && !is_eh_ptoken_line(trimmed)
        && !trimmed.starts_with("http://")
        && !trimmed.starts_with("https://")
}

pub fn parse_ehviewer_meta(content: &str, folder_name: &str) -> EhViewerMeta {
    let mut gid = None;
    let mut token = None;
    let mut title = String::new();
    let mut title_jpn = String::new();
    let mut category_tag = None;
    let mut uploader = None;

    if !content.is_empty() && !looks_like_binary_text(content) {
        let trimmed = content.trim();
        if trimmed.starts_with('{') {
            if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                if let Some(g) = val["gid"]
                    .as_i64()
                    .map(|n| n.to_string())
                    .or_else(|| val["gid"].as_str().map(str::trim).map(str::to_owned))
                    .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
                {
                    gid = Some(g);
                }
                if let Some(tk) = val["token"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| s.len() >= 6 && s.chars().all(|c| c.is_ascii_hexdigit()))
                {
                    token = Some(tk.to_owned());
                }
                if let Some(t) = val["title"].as_str().map(str::trim).filter(|s| is_usable_eh_title(s)) {
                    title = t.to_owned();
                }
                if let Some(tj) = val["titleJpn"]
                    .as_str()
                    .or_else(|| val["title_jpn"].as_str())
                    .map(str::trim)
                    .filter(|s| is_usable_eh_title(s))
                {
                    title_jpn = tj.to_owned();
                }
                if let Some(cat) = val["category"].as_i64().and_then(eh_category_name) {
                    category_tag = Some(cat.to_owned());
                }
                if let Some(up) = val["uploader"].as_str().map(str::trim).filter(|s| !s.is_empty() && !s.starts_with("http")) {
                    uploader = Some(up.to_owned());
                }
            }
        } else {
            let lines: Vec<&str> = content.lines().map(str::trim).collect();
            // Real EhViewer SpiderInfo VERSION2 format:
            //   0: VERSION2, 1: startPage(hex), 2: gid, 3: token, 4: mode,
            //   5: previewPages(int), 6: previewPerPage(int), 7: pages(int),
            //   8+: "<pageIndex> <pToken>"
            // Extended custom metadata variant (no SpiderInfo page table):
            //   0: VERSION2, 1: mode, 2: gid, 3: token, 4: empty, 5: title, 6: titleJpn,
            //   7: category bitmask, 8: thumb url, 9: uploader
            if lines.len() >= 4 && lines[0].eq_ignore_ascii_case("VERSION2") {
                let g = lines.get(2).copied().unwrap_or("");
                if !g.is_empty() && g.chars().all(|c| c.is_ascii_digit()) {
                    gid = Some(g.to_owned());
                }
                let tk = lines.get(3).copied().unwrap_or("");
                if tk.len() >= 6 && tk.chars().all(|c| c.is_ascii_hexdigit()) {
                    token = Some(tk.to_owned());
                }
                let line5 = lines.get(5).copied().unwrap_or("");
                let line6 = lines.get(6).copied().unwrap_or("");
                let line8 = lines.get(8).copied().unwrap_or("");
                let is_spider_info = is_signed_integer(line5)
                    || is_signed_integer(line6)
                    || is_eh_ptoken_line(line5)
                    || is_eh_ptoken_line(line6)
                    || is_eh_ptoken_line(line8);
                if !is_spider_info {
                    if is_usable_eh_title(line5) {
                        title = line5.to_owned();
                    }
                    if is_usable_eh_title(line6) {
                        title_jpn = line6.to_owned();
                    }
                    if let Some(cat_num) = lines.get(7).and_then(|s| s.parse::<i64>().ok()) {
                        category_tag = eh_category_name(cat_num).map(str::to_owned);
                    }
                    let up = lines.get(9).copied().unwrap_or("");
                    if !up.is_empty() && !up.starts_with("http") && !is_eh_ptoken_line(up) && !is_signed_integer(up) {
                        uploader = Some(up.to_owned());
                    }
                }
            }
        }
    }

    if gid.is_none() {
        if let Some((num, _)) = folder_name.split_once('-') {
            if !num.is_empty() && num.len() <= 12 && num.chars().all(|c| c.is_ascii_digit()) {
                gid = Some(num.to_owned());
            }
        }
    }

    let final_title = if !title_jpn.is_empty() {
        title_jpn
    } else if !title.is_empty() {
        title
    } else if let Some((num, rest)) = folder_name.split_once('-') {
        if !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()) && !rest.trim().is_empty() {
            rest.trim().to_owned()
        } else {
            folder_name.to_owned()
        }
    } else {
        folder_name.to_owned()
    };

    EhViewerMeta {
        gid,
        token,
        title: final_title,
        category_tag,
        uploader,
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EhViewerDbRecord {
    pub gid: String,
    pub token: Option<String>,
    pub title: Option<String>,
    pub title_jpn: Option<String>,
    pub category: Option<String>,
    pub uploader: Option<String>,
    pub label: Option<String>,
    pub posted: Option<String>,
    pub tags: Vec<String>,
}

fn unix_secs_to_iso8601(secs: i64) -> Option<String> {
    if !(946_684_800..=4_102_444_800).contains(&secs) {
        return None;
    }
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    Some(format!(
        "{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z"
    ))
}

/// Normalizes upload/release timestamps (Unix seconds/ms, `YYYY-MM-DD HH:MM`, `YYYY-MM-DD`, ISO 8601)
/// into a comparable ISO-8601 string.
pub fn normalize_uploaded_at(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if s.chars().all(|c| c.is_ascii_digit()) {
        if let Ok(num) = s.parse::<i64>() {
            let secs = if num > 100_000_000_000 { num / 1000 } else { num };
            return unix_secs_to_iso8601(secs);
        }
    }
    if s.len() >= 19
        && s.as_bytes()[4] == b'-'
        && s.as_bytes()[7] == b'-'
        && (s.as_bytes()[10] == b'T' || s.as_bytes()[10] == b't')
    {
        return Some(s.to_owned());
    }
    if s.len() >= 16 && s.as_bytes()[4] == b'-' && s.as_bytes()[7] == b'-' && s.as_bytes()[10] == b' ' {
        let date = &s[..10];
        let time_part = s[11..].trim();
        let hhmmss = if time_part.len() >= 8 {
            &time_part[..8]
        } else if time_part.len() == 5 {
            return Some(format!("{date}T{time_part}:00Z"));
        } else {
            return Some(format!("{date}T00:00:00Z"));
        };
        return Some(format!("{date}T{hhmmss}Z"));
    }
    if s.len() >= 10
        && (s.as_bytes()[4] == b'-' || s.as_bytes()[4] == b'/')
        && (s.as_bytes()[7] == b'-' || s.as_bytes()[7] == b'/')
        && s[..4].chars().all(|c| c.is_ascii_digit())
        && s[5..7].chars().all(|c| c.is_ascii_digit())
        && s[8..10].chars().all(|c| c.is_ascii_digit())
    {
        return Some(format!(
            "{}-{}-{}T00:00:00Z",
            &s[..4],
            &s[5..7],
            &s[8..10]
        ));
    }
    None
}

fn extract_uploaded_at_from_value(val: &Value) -> Option<String> {
    for key in ["uploadedAt", "uploaded", "posted", "releaseDate", "publishedAt", "date"] {
        if let Some(v) = val.get(key) {
            if let Some(s) = v.as_str().and_then(normalize_uploaded_at) {
                return Some(s);
            }
            if let Some(n) = v.as_i64() {
                let secs = if n > 100_000_000_000 { n / 1000 } else { n };
                if let Some(iso) = unix_secs_to_iso8601(secs) {
                    return Some(iso);
                }
            }
        }
    }
    None
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EhViewerDbSyncSummary {
    pub db_record_count: usize,
    pub matched_works: usize,
    pub tokens_updated: usize,
    pub tags_updated: usize,
    pub authors_updated: usize,
    pub labels_updated: usize,
    pub created_labels: Vec<String>,
}

fn parse_eh_db_tags(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let mut out: Vec<String> = Vec::new();
    let mut push = |val: &str| {
        let clean = val.trim().trim_matches('"').trim_matches('\'').trim();
        if !clean.is_empty() && !out.iter().any(|x| x.eq_ignore_ascii_case(clean)) {
            out.push(clean.to_owned());
        }
    };
    if trimmed.starts_with('[') {
        if let Ok(arr) = serde_json::from_str::<Vec<String>>(trimmed) {
            for s in arr {
                push(&s);
            }
            return out;
        }
    }
    for part in trimmed.split(['\n', '\r', ',', ';', '|']) {
        push(part);
    }
    out
}

fn eh_db_table_priority(name: &str) -> u8 {
    let lower = name.to_ascii_lowercase();
    if lower == "downloads" {
        0
    } else if lower == "download_info" || lower.contains("download") {
        1
    } else if lower == "local_favorites" || lower.contains("favorite") {
        2
    } else if lower == "galleries" || lower.contains("gallery") {
        3
    } else if lower == "history" {
        4
    } else {
        5
    }
}

/// Reads full per-gallery metadata (token, label, category, uploader, title, simple_tags)
/// from any EhViewer SQLite backup database (Hippo / NekoInverter / SXJ / FooIbar / Kotlin Room).
pub fn read_ehviewer_db_records_from_file(db_path: &Path) -> HashMap<String, EhViewerDbRecord> {
    let mut map: HashMap<String, EhViewerDbRecord> = HashMap::new();
    let Ok(conn) = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return map;
    };
    let mut table_names: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .ok()
        .and_then(|mut st| {
            st.query_map([], |r| r.get::<_, String>(0))
                .ok()
                .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();
    table_names.sort_by_key(|name| (eh_db_table_priority(name), name.to_ascii_lowercase()));

    for table in table_names {
        let safe_table = table.replace('"', "\"\"");
        let cols: Vec<String> = conn
            .prepare(&format!("PRAGMA table_info(\"{safe_table}\")"))
            .ok()
            .and_then(|mut st| {
                st.query_map([], |r| r.get::<_, String>(1))
                    .ok()
                    .map(|rows| rows.flatten().collect())
            })
            .unwrap_or_default();
        let find_col = |candidates: &[&str]| -> Option<String> {
            candidates.iter().find_map(|wanted| {
                cols.iter()
                    .find(|c| c.eq_ignore_ascii_case(wanted))
                    .cloned()
            })
        };
        let Some(gid_col) = find_col(&["gid", "gallery_id"]) else {
            continue;
        };
        let token_col = find_col(&["token", "gallery_token"]);
        let title_col = find_col(&["title"]);
        let title_jpn_col = find_col(&["title_jpn", "titlejpn"]);
        let cat_col = find_col(&["category"]);
        let uploader_col = find_col(&["uploader"]);
        let label_col = find_col(&["label", "download_label"]);
        let tags_col = find_col(&["simple_tags", "simpletags", "tags"]);
        let posted_col = find_col(&["posted", "uploaded", "published_at", "date"]);

        if token_col.is_none()
            && label_col.is_none()
            && tags_col.is_none()
            && uploader_col.is_none()
            && cat_col.is_none()
            && posted_col.is_none()
        {
            continue;
        }

        let col_expr = |col: &Option<String>| -> String {
            match col {
                Some(c) => format!("CAST(\"{}\" AS TEXT)", c.replace('"', "\"\"")),
                None => "NULL".to_owned(),
            }
        };
        let sql = format!(
            "SELECT CAST(\"{}\" AS TEXT), {}, {}, {}, {}, {}, {}, {}, {} FROM \"{}\"",
            gid_col.replace('"', "\"\""),
            col_expr(&token_col),
            col_expr(&title_col),
            col_expr(&title_jpn_col),
            col_expr(&cat_col),
            col_expr(&uploader_col),
            col_expr(&label_col),
            col_expr(&tags_col),
            col_expr(&posted_col),
            safe_table,
        );
        let Ok(mut stmt) = conn.prepare(&sql) else {
            continue;
        };
        let Ok(rows) = stmt.query_map([], |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, Option<String>>(8)?,
            ))
        }) else {
            continue;
        };
        for row in rows.flatten() {
            let Some(gid_raw) = row.0 else {
                continue;
            };
            let gid = gid_raw.trim().to_owned();
            if gid.is_empty() || gid.len() > 12 || !gid.chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
            let entry = map.entry(gid.clone()).or_insert_with(|| EhViewerDbRecord {
                gid,
                ..Default::default()
            });
            if entry.token.is_none() {
                if let Some(tok) = row.1.as_deref().map(str::trim) {
                    if tok.len() >= 6 && tok.len() <= 16 && tok.chars().all(|c| c.is_ascii_hexdigit()) {
                        entry.token = Some(tok.to_ascii_lowercase());
                    }
                }
            }
            if entry.title.is_none() {
                if let Some(t) = row.2.as_deref().map(str::trim).filter(|s| is_usable_eh_title(s)) {
                    entry.title = Some(t.to_owned());
                }
            }
            if entry.title_jpn.is_none() {
                if let Some(tj) = row.3.as_deref().map(str::trim).filter(|s| is_usable_eh_title(s)) {
                    entry.title_jpn = Some(tj.to_owned());
                }
            }
            if entry.category.is_none() {
                if let Some(cat_raw) = row.4.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    if let Ok(num) = cat_raw.parse::<i64>() {
                        entry.category = eh_category_name(num).map(str::to_owned);
                    } else {
                        entry.category = Some(cat_raw.to_owned());
                    }
                }
            }
            if entry.uploader.is_none() {
                if let Some(up) = row.5.as_deref().map(str::trim).filter(|s| !s.is_empty() && !s.starts_with("http")) {
                    entry.uploader = Some(up.to_owned());
                }
            }
            if entry.label.is_none() {
                if let Some(lbl) = clean_label(row.6.as_deref()) {
                    entry.label = Some(lbl);
                }
            }
            if entry.tags.is_empty() {
                if let Some(raw_tags) = row.7.as_deref() {
                    let parsed = parse_eh_db_tags(raw_tags);
                    if !parsed.is_empty() {
                        entry.tags = parsed;
                    }
                }
            }
            if entry.posted.is_none() {
                if let Some(p) = row.8.as_deref().and_then(normalize_uploaded_at) {
                    entry.posted = Some(p);
                }
            }
        }
    }
    map
}

pub fn read_ehviewer_db_labels_from_file(db_path: &Path) -> HashMap<String, String> {
    read_ehviewer_db_records_from_file(db_path)
        .into_iter()
        .filter_map(|(gid, rec)| rec.label.map(|lbl| (gid, lbl)))
        .collect()
}

fn read_ehviewer_db_records(root: &Path) -> HashMap<String, EhViewerDbRecord> {
    let mut candidates = Vec::new();
    let sub_db = root.join("databases");
    let sub_backup = root.join("backup");
    let parent_db = root.parent().map(|p| p.join("databases"));
    let parent_backup = root.parent().map(|p| p.join("backup"));
    let search_dirs: Vec<PathBuf> = [
        Some(root.to_path_buf()),
        root.parent().map(Path::to_path_buf),
        sub_db.is_dir().then_some(sub_db),
        sub_backup.is_dir().then_some(sub_backup),
        parent_db.filter(|p| p.is_dir()),
        parent_backup.filter(|p| p.is_dir()),
    ]
    .into_iter()
    .flatten()
    .collect();
    for d in search_dirs {
        if let Ok(entries) = fs::read_dir(&d) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() {
                    let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                    if name.ends_with(".db") || name.ends_with(".sqlite") || name.ends_with(".sqlite3") {
                        candidates.push(path);
                    }
                }
            }
        }
    }
    for db_path in candidates {
        let map = read_ehviewer_db_records_from_file(&db_path);
        if !map.is_empty() {
            return map;
        }
    }
    HashMap::new()
}

/// Safely extracts a 10-char hex E-Hentai token from binary (e.g. CBOR) `.ehviewer` payloads
/// without ever touching titles or confusing `pTokenMap` entries for the gallery token.
fn extract_eh_token_from_binary(raw: &[u8]) -> Option<String> {
    let needle = b"token";
    let mut pos = 0usize;
    while let Some(rel) = raw[pos..].windows(needle.len()).position(|w| w == needle) {
        let key_start = pos + rel;
        let prev = key_start.checked_sub(1).and_then(|idx| raw.get(idx)).copied();
        // Skip "pToken" / "pTokenMap" keys (preceded by ASCII letter).
        if prev.is_some_and(|b| b.is_ascii_alphabetic()) {
            pos = key_start + needle.len();
            continue;
        }
        let start = key_start + needle.len();
        // Skip keys like "tokenMap" (followed by ASCII letter).
        if raw.get(start).copied().is_some_and(|b| b.is_ascii_alphabetic()) {
            pos = start;
            continue;
        }
        // CBOR exact text(10) header 0x6a immediately after "token"
        if raw.get(start) == Some(&0x6a) && start + 11 <= raw.len() {
            let tok = &raw[start + 1..start + 11];
            if tok.iter().all(|b| b.is_ascii_hexdigit()) {
                if let Ok(s) = std::str::from_utf8(tok) {
                    return Some(s.to_ascii_lowercase());
                }
            }
        }
        let end = (start + 16).min(raw.len());
        let slice = &raw[start..end];
        for i in 0..slice.len() {
            if i + 10 <= slice.len()
                && slice[i..i + 10].iter().all(|b| b.is_ascii_hexdigit())
                && (i + 10 == slice.len() || !slice[i + 10].is_ascii_hexdigit())
            {
                if let Ok(s) = std::str::from_utf8(&slice[i..i + 10]) {
                    return Some(s.to_ascii_lowercase());
                }
            }
        }
        pos = start;
    }
    None
}

pub fn parse_comic_info_xml(xml: &str) -> (Option<String>, Vec<String>, Vec<String>, String) {
    let field = |key: &str| -> String {
        xml.split_once(&format!("<{key}>"))
            .and_then(|(_, rest)| rest.split_once(&format!("</{key}>")))
            .map(|(text, _)| decode_xml_entities(text.trim()))
            .unwrap_or_default()
    };
    let series = field("Series");
    let title = if !series.is_empty() { series } else { field("Title") };
    let writer = field("Writer");
    let authors: Vec<String> = writer
        .split([',', '，'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    let raw_tags = [field("Tags"), field("Genre")].join(",");
    let tags: Vec<String> = raw_tags
        .split([',', '，'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    let summary = field("Summary");
    ((!title.is_empty()).then_some(title), authors, tags, summary)
}

pub fn parse_tachiyomi_details_json(raw: &str) -> (Option<String>, Vec<String>, Vec<String>, String) {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return (None, Vec::new(), Vec::new(), String::new());
    };
    let title = val["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let mut authors = Vec::new();
    for k in ["author", "artist"] {
        if let Some(a) = val[k].as_str().map(str::trim).filter(|s| !s.is_empty()) {
            if !authors.iter().any(|x| x == a) {
                authors.push(a.to_owned());
            }
        }
    }
    let tags = val["genre"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let desc = val["description"]
        .as_str()
        .map(str::trim)
        .unwrap_or("")
        .to_owned();
    (title, authors, tags, desc)
}

fn list_dir_images(dir: &Path) -> Vec<PathBuf> {
    let mut imgs = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if is_image_filename(&name) {
                    let lower = name.to_ascii_lowercase();
                    if lower == "cover.jpg" || lower == "cover.png" || lower == "cover.webp" {
                        continue;
                    }
                    imgs.push(path);
                }
            }
        }
    }
    imgs.sort_by(|a, b| {
        let an = a.file_name().and_then(|s| s.to_str()).unwrap_or("");
        let bn = b.file_name().and_then(|s| s.to_str()).unwrap_or("");
        natural_cmp(an, bn)
    });
    imgs
}

fn find_cover_file(dir: &Path) -> Option<PathBuf> {
    for name in ["cover.jpg", "cover.png", "cover.webp", "cover.jpeg"] {
        let p = dir.join(name);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn count_zip_images(archive: &Path) -> (usize, u64) {
    let Ok(file) = File::open(archive) else {
        return (0, 0);
    };
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    let Ok(mut zip) = zip::ZipArchive::new(file) else {
        return (0, 0);
    };
    let mut count = 0usize;
    for i in 0..zip.len() {
        if let Ok(entry) = zip.by_index_raw(i) {
            let name = entry.name().replace('\\', "/");
            let base = name.rsplit('/').next().unwrap_or("");
            if entry.is_file() && is_image_filename(base) {
                count += 1;
            }
        }
    }
    (count, size)
}

#[derive(Debug, Clone)]
enum DiscoveredChapterSource {
    ImageFiles(Vec<PathBuf>),
    ZipArchive(PathBuf),
}

#[derive(Debug, Clone)]
struct DiscoveredChapter {
    id: String,
    title: String,
    source: DiscoveredChapterSource,
    page_count: usize,
    bytes: u64,
}

#[derive(Debug, Clone)]
struct DiscoveredWork {
    work_id: String,
    path: PathBuf,
    detected_format: &'static str,
    title: String,
    source_name: String,
    suggested_label: Option<String>,
    gid: Option<String>,
    token: Option<String>,
    uploaded_at: Option<String>,
    authors: Vec<String>,
    tags: Vec<String>,
    description: String,
    cover_file: Option<PathBuf>,
    chapters: Vec<DiscoveredChapter>,
}

fn inspect_ehviewer_gallery(
    dir: &Path,
    suggested_parent_label: Option<String>,
    db_records: &HashMap<String, EhViewerDbRecord>,
) -> Option<DiscoveredWork> {
    let folder_name = dir.file_name()?.to_string_lossy().into_owned();
    if folder_name.ends_with("_tmp") || folder_name.starts_with('.') {
        return None;
    }
    let eh_file = dir.join(".ehviewer");
    let has_eh_file = eh_file.is_file();
    let looks_like_eh_name = folder_name
        .split_once('-')
        .is_some_and(|(num, rest)| {
            !num.is_empty()
                && num.len() <= 12
                && num.chars().all(|c| c.is_ascii_digit())
                && !rest.trim().is_empty()
        });
    if !has_eh_file && !looks_like_eh_name {
        return None;
    }
    let images = list_dir_images(dir);
    if images.is_empty() {
        return None;
    }
    let meta = if has_eh_file {
        let raw = fs::read(&eh_file).unwrap_or_default();
        // Skip binary (e.g. CBOR) `.ehviewer` payloads before decoding so random 0x0A bytes
        // in large (500+ page) galleries can never be mistaken for text lines.
        let is_binary_raw = raw.iter().any(|&b| b == 0 || (b < 0x20 && !matches!(b, b'\r' | b'\n' | b'\t')) || b == 0x7f);
        if is_binary_raw {
            let mut m = parse_ehviewer_meta("", &folder_name);
            if m.token.is_none() {
                m.token = extract_eh_token_from_binary(&raw);
            }
            m
        } else {
            let (text, _) = decode_text_bytes(&raw);
            parse_ehviewer_meta(&text, &folder_name)
        }
    } else {
        parse_ehviewer_meta("", &folder_name)
    };
    let bytes: u64 = images
        .iter()
        .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
        .sum();
    let db_rec = meta.gid.as_ref().and_then(|g| db_records.get(g));
    let work_id = if let Some(ref gid) = meta.gid {
        format!("eh-{gid}")
    } else {
        format!("eh-{}", sha1_hex16(dir.to_string_lossy().as_bytes()))
    };
    let suggested_label = db_rec
        .and_then(|r| r.label.clone())
        .or(suggested_parent_label);
    // Prefer authoritative DB token over heuristic `.ehviewer` extraction.
    let final_token = db_rec
        .and_then(|r| r.token.clone())
        .or(meta.token);
    let mut tags = db_rec.map(|r| r.tags.clone()).unwrap_or_default();
    if tags.is_empty() {
        if let Some(ref cat) = meta.category_tag {
            tags.push(cat.clone());
        }
    }
    let authors: Vec<String> = db_rec
        .and_then(|r| r.uploader.clone())
        .or(meta.uploader)
        .into_iter()
        .collect();
    let page_count = images.len();
    Some(DiscoveredWork {
        work_id,
        path: dir.to_path_buf(),
        detected_format: "ehviewer",
        title: meta.title.clone(),
        source_name: "EhViewer".to_owned(),
        suggested_label,
        gid: meta.gid,
        token: final_token,
        uploaded_at: db_rec.and_then(|r| r.posted.clone()),
        authors,
        tags,
        description: String::new(),
        cover_file: find_cover_file(dir),
        chapters: vec![DiscoveredChapter {
            id: "_".to_owned(),
            title: meta.title,
            source: DiscoveredChapterSource::ImageFiles(images),
            page_count,
            bytes,
        }],
    })
}

fn inspect_tachiyomi_manga_dir(
    dir: &Path,
    source_label: Option<String>,
) -> Option<DiscoveredWork> {
    let folder_name = dir.file_name()?.to_string_lossy().into_owned();
    if folder_name.ends_with("_tmp") || folder_name.starts_with('.') {
        return None;
    }

    let mut chapters = Vec::new();
    let mut xml_meta: Option<(Option<String>, Vec<String>, Vec<String>, String)> = None;

    if let Ok(entries) = fs::read_dir(dir) {
        let mut children: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        children.sort_by(|a, b| {
            let an = a.file_name().and_then(|s| s.to_str()).unwrap_or("");
            let bn = b.file_name().and_then(|s| s.to_str()).unwrap_or("");
            natural_cmp(an, bn)
        });
        for child in children {
            let Some(name) = child.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if name.starts_with('.') || name.ends_with("_tmp") {
                continue;
            }
            if child.is_dir() {
                let imgs = list_dir_images(&child);
                if !imgs.is_empty() {
                    if xml_meta.is_none() {
                        let xml_path = child.join("ComicInfo.xml");
                        if let Ok(raw) = fs::read(&xml_path) {
                            let (txt, _) = decode_text_bytes(&raw);
                            xml_meta = Some(parse_comic_info_xml(&txt));
                        }
                    }
                    let bytes: u64 = imgs
                        .iter()
                        .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
                        .sum();
                    let page_count = imgs.len();
                    chapters.push(DiscoveredChapter {
                        id: format!("ch-{:04}-{}", chapters.len() + 1, sha1_hex16(name.as_bytes())),
                        title: name.to_owned(),
                        source: DiscoveredChapterSource::ImageFiles(imgs),
                        page_count,
                        bytes,
                    });
                }
            } else if child.is_file() && is_archive_filename(name) {
                let (page_count, bytes) = count_zip_images(&child);
                if page_count > 0 {
                    let ch_title = Path::new(name)
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or(name)
                        .to_owned();
                    chapters.push(DiscoveredChapter {
                        id: format!("ch-{:04}-{}", chapters.len() + 1, sha1_hex16(name.as_bytes())),
                        title: ch_title,
                        source: DiscoveredChapterSource::ZipArchive(child),
                        page_count,
                        bytes,
                    });
                }
            }
        }
    }

    // Fallback: single-chapter manga folder containing images directly
    if chapters.is_empty() {
        let direct_imgs = list_dir_images(dir);
        if direct_imgs.is_empty() {
            return None;
        }
        let bytes: u64 = direct_imgs
            .iter()
            .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
            .sum();
        let page_count = direct_imgs.len();
        chapters.push(DiscoveredChapter {
            id: "_".to_owned(),
            title: folder_name.clone(),
            source: DiscoveredChapterSource::ImageFiles(direct_imgs),
            page_count,
            bytes,
        });
    }

    let details_meta = fs::read(dir.join("details.json"))
        .ok()
        .map(|b| parse_tachiyomi_details_json(&decode_text_bytes(&b).0));
    if xml_meta.is_none() {
        if let Ok(raw) = fs::read(dir.join("ComicInfo.xml")) {
            xml_meta = Some(parse_comic_info_xml(&decode_text_bytes(&raw).0));
        }
    }

    let title = details_meta
        .as_ref()
        .and_then(|m| m.0.clone())
        .or_else(|| xml_meta.as_ref().and_then(|m| m.0.clone()))
        .unwrap_or_else(|| folder_name.clone());
    let authors = details_meta
        .as_ref()
        .filter(|m| !m.1.is_empty())
        .map(|m| m.1.clone())
        .or_else(|| xml_meta.as_ref().map(|m| m.1.clone()))
        .unwrap_or_default();
    let tags = details_meta
        .as_ref()
        .filter(|m| !m.2.is_empty())
        .map(|m| m.2.clone())
        .or_else(|| xml_meta.as_ref().map(|m| m.2.clone()))
        .unwrap_or_default();
    let description = details_meta
        .as_ref()
        .filter(|m| !m.3.is_empty())
        .map(|m| m.3.clone())
        .or_else(|| xml_meta.as_ref().map(|m| m.3.clone()))
        .unwrap_or_default();

    let id_seed = format!(
        "{}|{}",
        source_label.as_deref().unwrap_or(""),
        folder_name
    );
    let work_id = format!("tachi-{}", sha1_hex16(id_seed.as_bytes()));
    let source_name = source_label
        .clone()
        .unwrap_or_else(|| "Tachiyomi / Mihon".to_owned());

    Some(DiscoveredWork {
        work_id,
        path: dir.to_path_buf(),
        detected_format: "tachiyomi",
        title,
        source_name,
        suggested_label: source_label,
        gid: None,
        token: None,
        uploaded_at: None,
        authors,
        tags,
        description,
        cover_file: find_cover_file(dir),
        chapters,
    })
}

fn discover_external_works(
    root: &Path,
    format: ExternalDirFormat,
    db_records: &HashMap<String, EhViewerDbRecord>,
) -> Vec<DiscoveredWork> {
    let mut found = Vec::new();
    let mut seen_paths: HashSet<PathBuf> = HashSet::new();

        let root_name = root.file_name().and_then(|s| s.to_str());
        let root_label = meaningful_dir_label(root_name);
        let parent_label = root_label.as_ref().and_then(|_| {
            meaningful_dir_label(root.parent().and_then(|p| p.file_name()).and_then(|s| s.to_str()))
        });

    // Case 0: root itself is a single EhViewer gallery
    if matches!(format, ExternalDirFormat::Auto | ExternalDirFormat::EhViewer) {
        if let Some(work) = inspect_ehviewer_gallery(root, parent_label.clone(), db_records) {
            return vec![work];
        }
    }

    // List immediate subdirectories of root
    let mut level1_dirs = Vec::new();
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if p.is_dir() && !name.starts_with('.') && !name.ends_with("_tmp") {
                level1_dirs.push(p);
            }
        }
    }
    level1_dirs.sort_by(|a, b| {
        natural_cmp(
            a.file_name().and_then(|s| s.to_str()).unwrap_or(""),
            b.file_name().and_then(|s| s.to_str()).unwrap_or(""),
        )
    });

    // Check if root itself is a single Tachiyomi manga directory (chapters are direct children with images or cbz)
    let root_has_direct_images = !list_dir_images(root).is_empty();
    let root_has_direct_archives = fs::read_dir(root)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .any(|e| e.path().is_file() && is_archive_filename(&e.file_name().to_string_lossy()));
    let root_has_details = root.join("details.json").is_file();

    if root_has_details || root_has_direct_images || root_has_direct_archives {
        if matches!(format, ExternalDirFormat::Auto | ExternalDirFormat::Tachiyomi) {
            if let Some(work) = inspect_tachiyomi_manga_dir(root, parent_label.clone()) {
                return vec![work];
            }
        }
    }

    // Scan level 1 and level 2 directories
    for d1 in &level1_dirs {
        let d1_name = d1.file_name().and_then(|s| s.to_str()).unwrap_or("").to_owned();

        // 1A: d1 is directly an EhViewer gallery (<root>/<gid>-<title>)
        if matches!(format, ExternalDirFormat::Auto | ExternalDirFormat::EhViewer) {
            if let Some(work) = inspect_ehviewer_gallery(d1, root_label.clone(), db_records) {
                if seen_paths.insert(work.path.clone()) {
                    found.push(work);
                }
                continue;
            }
        }

        // Inspect level 2 subdirectories inside d1
        let mut level2_dirs = Vec::new();
        if let Ok(entries) = fs::read_dir(d1) {
            for entry in entries.flatten() {
                let p = entry.path();
                let name = entry.file_name().to_string_lossy().into_owned();
                if p.is_dir() && !name.starts_with('.') && !name.ends_with("_tmp") {
                    level2_dirs.push(p);
                }
            }
        }
        level2_dirs.sort_by(|a, b| {
            natural_cmp(
                a.file_name().and_then(|s| s.to_str()).unwrap_or(""),
                b.file_name().and_then(|s| s.to_str()).unwrap_or(""),
            )
        });

        let d1_label = meaningful_dir_label(Some(&d1_name)).or_else(|| root_label.clone());

        // 1B: d1 is an EhViewer label subfolder (<root>/<Label>/<gid>-<title>)
        if matches!(format, ExternalDirFormat::Auto | ExternalDirFormat::EhViewer) {
            let mut eh_children = Vec::new();
            for d2 in &level2_dirs {
                if let Some(work) = inspect_ehviewer_gallery(d2, d1_label.clone(), db_records) {
                    eh_children.push(work);
                }
            }
            if !eh_children.is_empty() {
                for w in eh_children {
                    if seen_paths.insert(w.path.clone()) {
                        found.push(w);
                    }
                }
                continue;
            }
        }

        if !matches!(format, ExternalDirFormat::Auto | ExternalDirFormat::Tachiyomi) {
            continue;
        }

        // 1C: d1 is a Tachiyomi Source folder (<root>/<Source>/<Manga>/<Chapter>/imgs)
        // Distinguish Source->Manga->Chapter from Manga->Chapter:
        // If any d2 itself contains chapter subdirectories with images or cbz archives or details.json, then d1 is a Source folder!
        let d1_is_source_folder = level2_dirs.iter().any(|d2| {
            if d2.join("details.json").is_file() {
                return true;
            }
            fs::read_dir(d2).ok().into_iter().flatten().flatten().any(|e| {
                let p = e.path();
                let n = e.file_name().to_string_lossy().into_owned();
                if n.starts_with('.') || n.ends_with("_tmp") {
                    return false;
                }
                (p.is_file() && is_archive_filename(&n))
                    || (p.is_dir() && !list_dir_images(&p).is_empty())
            })
        });

        if d1_is_source_folder {
            for d2 in &level2_dirs {
                if let Some(work) = inspect_tachiyomi_manga_dir(d2, d1_label.clone()) {
                    if seen_paths.insert(work.path.clone()) {
                        found.push(work);
                    }
                }
            }
        } else if let Some(work) = inspect_tachiyomi_manga_dir(d1, root_label.clone()) {
            // 1D: d1 itself is a Manga folder (<root>/<Manga>/<Chapter>/imgs or <root>/<Manga>/imgs)
            if seen_paths.insert(work.path.clone()) {
                found.push(work);
            }
        }
    }

    found
}

#[derive(Debug, Clone)]
pub struct DirectoryImportOptions {
    pub root_path: PathBuf,
    pub format: ExternalDirFormat,
    pub selected_paths: Option<Vec<String>>,
    /// Optional exact title override used when staging a single work from a truncated/sanitized temp directory (e.g. Android SAF).
    pub title_override: Option<String>,
    /// "auto" = use discovered EhViewer label / source dir; "fixed" = use `download_label`; "none" = uncategorized
    pub label_mode: String,
    pub download_label: Option<String>,
    /// Optional per-work label overrides keyed by discovered work path or EhViewer gid (e.g. from an uploaded EhViewer `.db` backup).
    pub label_overrides: HashMap<String, String>,
    pub favorite: bool,
    pub category_ids: Vec<i64>,
}

#[derive(Debug, Clone, Default)]
pub struct DownloadWorkMetadata {
    pub tags: Vec<String>,
    pub authors: Vec<String>,
    pub eh_gid: Option<String>,
    pub eh_token: Option<String>,
    pub external_format: Option<String>,
    pub eh_enriched: bool,
    pub uploaded_at: Option<String>,
}

#[derive(Debug, Clone)]
pub struct EhViewerEnrichCandidate {
    pub work_id: String,
    pub gid: String,
    pub token: Option<String>,
    pub title: String,
    pub dir: PathBuf,
    pub has_label: bool,
}

#[derive(Debug, Clone)]
pub struct EhViewerEnrichUpdate {
    pub work_id: String,
    pub tags: Vec<String>,
    pub authors: Vec<String>,
    pub category: Option<String>,
    pub posted: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedExternalItem {
    pub source: String,
    pub work_id: String,
    pub title: String,
    pub detected_format: String,
    pub chapter_count: usize,
    pub page_count: usize,
    pub download_label: Option<String>,
    pub already_existed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryImportResult {
    pub imported: usize,
    pub skipped: usize,
    pub failed: usize,
    pub created_labels: Vec<String>,
    pub items: Vec<ImportedExternalItem>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct MemoryComicChapterInput {
    pub title: String,
    pub images: Vec<(String, Vec<u8>)>,
}

#[derive(Debug, Clone)]
pub struct MemoryComicImportOptions {
    pub title: String,
    pub detected_format: String,
    pub source_name: String,
    pub gid: Option<String>,
    pub authors: Vec<String>,
    pub tags: Vec<String>,
    pub description: String,
    pub cover_bytes: Option<Vec<u8>>,
    pub download_label: Option<String>,
    pub favorite: bool,
    pub category_ids: Vec<i64>,
    pub chapters: Vec<MemoryComicChapterInput>,
}

fn write_comic_work_to_store(
    store: &ProgressStore,
    dl_dir: &Path,
    work: &DiscoveredWork,
    effective_label: Option<String>,
    favorite: bool,
    category_ids: &[i64],
) -> Result<ImportedExternalItem> {
    if work.chapters.is_empty() {
        return Err(StorageError::InvalidDownload);
    }
    let source = "local";
    let work_id = &work.work_id;
    let uid = format!("{source}:{work_id}");
    if !dl_dir.is_absolute() {
        return Err(StorageError::InvalidDownload);
    }
    io(fs::create_dir_all(dl_dir))?;
    let root = io(dl_dir.canonicalize())?;
    let dest = root.join(sha256_hex(source)).join(sha256_hex(work_id));

    // Check if already imported
    let existing_dir: Option<String> = store
        .lock()?
        .query_row("SELECT dir FROM download_tasks WHERE uid=?", [&uid], |r| r.get(0))
        .optional()?;
    if existing_dir.is_some() && dest.is_dir() {
        // Already imported: still update label & favorite/categories if requested
        if effective_label.is_some() {
            let _ = store.set_download_labels(
                &[(source.to_owned(), work_id.clone())],
                effective_label.as_deref(),
            );
        }
        if favorite || !category_ids.is_empty() {
            apply_favorite_and_categories(store, source, work_id, favorite, category_ids)?;
        }
        let total_pages: usize = work.chapters.iter().map(|c| c.page_count).sum();
        return Ok(ImportedExternalItem {
            source: source.to_owned(),
            work_id: work_id.clone(),
            title: work.title.clone(),
            detected_format: work.detected_format.to_owned(),
            chapter_count: work.chapters.len(),
            page_count: total_pages,
            download_label: effective_label,
            already_existed: true,
        });
    }

    let parent = dest.parent().ok_or(StorageError::InvalidDownload)?;
    io(fs::create_dir_all(parent))?;
    let stage = io(tempfile::Builder::new()
        .prefix(".park-ext-")
        .tempdir_in(parent))?;

    let mut total_bytes = 0u64;
    let mut total_pages = 0usize;
    let mut chapter_records = Vec::with_capacity(work.chapters.len());
    let mut completed_ids = Vec::with_capacity(work.chapters.len());
    let mut first_cover_file: Option<PathBuf> = None;

    if let Some(ref cov_src) = work.cover_file {
        if let Ok(bytes) = fs::read(cov_src) {
            if !bytes.is_empty() {
                io(fs::write(stage.path().join("cover.img"), &bytes))?;
                first_cover_file = Some(dest.join("cover.img"));
            }
        }
    }

    for ch in &work.chapters {
        let ch_hash = sha256_hex(&ch.id);
        let ch_dir = stage.path().join(&ch_hash);
        io(fs::create_dir_all(&ch_dir))?;
        let mut pages = Vec::new();
        match &ch.source {
            DiscoveredChapterSource::ImageFiles(files) => {
                for (idx, src_path) in files.iter().enumerate() {
                    let filename = format!("{:04}.img", idx + 1);
                    let target = ch_dir.join(&filename);
                    let mut src = io(File::open(src_path))?;
                    let mut dst = io(File::create(&target))?;
                    total_bytes += io(std::io::copy(&mut src, &mut dst))?;
                    pages.push(json!({ "index": idx, "file": filename }));
                }
            }
            DiscoveredChapterSource::ZipArchive(zip_path) => {
                let file = io(File::open(zip_path))?;
                let mut zip = zip::ZipArchive::new(file).map_err(|_| StorageError::InvalidDownload)?;
                let mut entries = Vec::new();
                for i in 0..zip.len() {
                    let entry = zip.by_index_raw(i).map_err(|_| StorageError::InvalidDownload)?;
                    let name = entry.name().replace('\\', "/");
                    let base = name.rsplit('/').next().unwrap_or("");
                    if entry.is_file() && is_image_filename(base) {
                        entries.push((name, i));
                    }
                }
                entries.sort_by(|a, b| natural_cmp(&a.0, &b.0));
                for (idx, (_, zip_idx)) in entries.iter().enumerate() {
                    let mut entry = zip.by_index(*zip_idx).map_err(|_| StorageError::InvalidDownload)?;
                    let filename = format!("{:04}.img", idx + 1);
                    let mut dst = io(File::create(ch_dir.join(&filename)))?;
                    total_bytes += io(std::io::copy(&mut entry, &mut dst))?;
                    pages.push(json!({ "index": idx, "file": filename }));
                }
            }
        }
        if pages.is_empty() {
            continue;
        }
        if first_cover_file.is_none() {
            first_cover_file = Some(dest.join(&ch_hash).join("0001.img"));
        }
        total_pages += pages.len();
        io(fs::write(
            ch_dir.join("pages.json"),
            json!({ "title": ch.title, "pages": pages }).to_string(),
        ))?;
        chapter_records.push(json!({ "id": ch.id, "title": ch.title }));
        completed_ids.push(ch.id.clone());
    }

    if chapter_records.is_empty() {
        return Err(StorageError::InvalidDownload);
    }

    let mut item = json!({
        "source": source,
        "id": work_id,
        "title": work.title,
        "pages": total_pages,
        "tags": work.tags,
        "authors": work.authors,
        "subtitle": work.source_name,
        "description": work.description,
        "mediaKind": "comic",
        "contentDomain": "doujin",
        "externalFormat": work.detected_format,
    });
    if let Some(ref gid) = work.gid {
        item["ehGid"] = json!(gid);
    }
    if let Some(ref token) = work.token {
        item["ehToken"] = json!(token);
    }
    if let Some(ref uploaded) = work.uploaded_at {
        item["uploadedAt"] = json!(uploaded);
    }
    if let Some(ref cov) = first_cover_file {
        if let Ok(u) = url::Url::from_file_path(cov) {
            item["cover"] = json!(u.as_str());
        }
    }
    io(fs::write(stage.path().join("work.json"), item.to_string()))?;

    let mut task = json!({
        "item": item,
        "media": "comic",
        "chapters": chapter_records,
        "completed": completed_ids,
        "status": 3,
        "done": total_pages,
        "total": total_pages,
        "bytes": total_bytes,
    });
    if let Some(ref lbl) = effective_label {
        task["downloadLabel"] = json!(lbl);
    }

    if dest.exists() {
        let _ = fs::remove_dir_all(&dest);
    }
    io(fs::rename(stage.path(), &dest))?;

    let now = now_ms();
    {
        let mut db = store.lock()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT INTO download_tasks(uid,source,json,dir,created_at) VALUES(?1,?2,?3,?4,?5)
             ON CONFLICT(uid) DO UPDATE SET json=excluded.json,dir=excluded.dir",
            params![
                uid,
                source,
                task.to_string(),
                dest.to_str().ok_or(StorageError::InvalidDownload)?,
                now
            ],
        )?;
        park_storage::library::upsert_summary(&tx, source, &item)?;
        for (idx, ch) in work.chapters.iter().enumerate() {
            tx.execute(
                "INSERT INTO chapters(source,work_id,chapter_id,title,sort,date_fetch)
                 VALUES(?1,?2,?3,?4,?5,?6)
                 ON CONFLICT(source,work_id,chapter_id) DO UPDATE SET title=excluded.title,sort=excluded.sort",
                params![source, work_id, ch.id, ch.title, idx as i64, now],
            )?;
        }
        if favorite {
            tx.execute(
                "UPDATE works SET favorite=1, favorited_at=COALESCE(favorited_at,?3) WHERE source=?1 AND id=?2",
                params![source, work_id, now],
            )?;
        }
        for &cid in category_ids {
            let _ = tx.execute(
                "INSERT OR IGNORE INTO work_categories(source,work_id,category_id) VALUES(?1,?2,?3)",
                params![source, work_id, cid],
            );
        }
        tx.commit()?;
    }

    Ok(ImportedExternalItem {
        source: source.to_owned(),
        work_id: work_id.clone(),
        title: work.title.clone(),
        detected_format: work.detected_format.to_owned(),
        chapter_count: chapter_records.len(),
        page_count: total_pages,
        download_label: effective_label,
        already_existed: false,
    })
}

fn apply_favorite_and_categories(
    store: &ProgressStore,
    source: &str,
    work_id: &str,
    favorite: bool,
    category_ids: &[i64],
) -> Result<()> {
    let now = now_ms();
    let mut db = store.lock()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if favorite {
        tx.execute(
            "UPDATE works SET favorite=1, favorited_at=COALESCE(favorited_at,?3) WHERE source=?1 AND id=?2",
            params![source, work_id, now],
        )?;
    }
    for &cid in category_ids {
        let _ = tx.execute(
            "INSERT OR IGNORE INTO work_categories(source,work_id,category_id) VALUES(?1,?2,?3)",
            params![source, work_id, cid],
        );
    }
    tx.commit()?;
    Ok(())
}

// ============================================================================
// ProgressStore Extensions (Rust-only, preserves existing UniFFI surface)
// ============================================================================

impl ProgressStore {
    pub fn offline_work_cover_path(&self, source: &str, work_id: &str) -> Option<PathBuf> {
        let uid = format!("{source}:{work_id}");
        let dir: String = self
            .lock()
            .ok()?
            .query_row("SELECT dir FROM download_tasks WHERE uid=?", [&uid], |r| r.get(0))
            .optional()
            .ok()??;
        let cover = PathBuf::from(dir).join("cover.img");
        cover.is_file().then_some(cover)
    }

    pub fn all_download_work_metadata(&self) -> Result<HashMap<(String, String), DownloadWorkMetadata>> {
        let db = self.lock()?;
        let mut stmt = db.prepare(
            "SELECT d.source, substr(d.uid, length(d.source)+2), d.json, w.json
             FROM download_tasks d
             LEFT JOIN works w ON w.source = d.source AND w.id = substr(d.uid, length(d.source)+2)
             WHERE substr(d.uid, 1, length(d.source)+1) = d.source || ':'",
        )?;
        let mut map = HashMap::new();
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })?;
        fn push_unique(out: &mut Vec<String>, s: &str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() && !out.iter().any(|x| x.eq_ignore_ascii_case(trimmed)) {
                out.push(trimmed.to_owned());
            }
        }
        fn collect_tags(val: &Value, out: &mut Vec<String>) {
            let Some(arr) = val.get("tags").and_then(Value::as_array) else {
                return;
            };
            for item in arr {
                if let Some(s) = item.as_str() {
                    push_unique(out, s);
                    continue;
                }
                let ns = item
                    .get("namespace")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && *s != "tag" && *s != "other");
                // Grouped tag form: { namespace, label, tags: [{ name/label/keyword }] }
                if let Some(nested) = item.get("tags").and_then(Value::as_array) {
                    for sub in nested {
                        let raw = sub
                            .as_str()
                            .or_else(|| sub.get("name").and_then(Value::as_str))
                            .or_else(|| sub.get("label").and_then(Value::as_str))
                            .or_else(|| sub.get("keyword").and_then(Value::as_str))
                            .map(str::trim)
                            .unwrap_or("");
                        if raw.is_empty() {
                            continue;
                        }
                        if let Some(prefix) = ns {
                            if !raw.contains(':') {
                                push_unique(out, &format!("{prefix}:{raw}"));
                                continue;
                            }
                        }
                        push_unique(out, raw);
                    }
                    continue;
                }
                let raw = item
                    .get("label")
                    .and_then(Value::as_str)
                    .or_else(|| item.get("name").and_then(Value::as_str))
                    .or_else(|| item.get("keyword").and_then(Value::as_str))
                    .map(str::trim)
                    .unwrap_or("");
                if raw.is_empty() {
                    continue;
                }
                if let Some(prefix) = ns {
                    if !raw.contains(':') {
                        push_unique(out, &format!("{prefix}:{raw}"));
                        continue;
                    }
                }
                push_unique(out, raw);
            }
        }
        fn collect_strings(val: &Value, key: &str, out: &mut Vec<String>) {
            if let Some(arr) = val.get(key).and_then(Value::as_array) {
                for item in arr {
                    let s = item
                        .as_str()
                        .or_else(|| item.get("label").and_then(Value::as_str))
                        .or_else(|| item.get("name").and_then(Value::as_str))
                        .map(str::trim)
                        .unwrap_or("");
                    push_unique(out, s);
                }
            }
        }
        for row in rows.flatten() {
            let (source, work_id, dl_raw, work_raw) = row;
            let mut meta = DownloadWorkMetadata::default();
            if let Ok(dl_val) = serde_json::from_str::<Value>(&dl_raw) {
                let item = &dl_val["item"];
                collect_tags(item, &mut meta.tags);
                collect_strings(item, "authors", &mut meta.authors);
                meta.eh_gid = item["ehGid"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
                meta.eh_token = item["ehToken"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
                meta.external_format = item["externalFormat"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
                meta.eh_enriched = item["ehEnrichedAt"].as_i64().is_some();
                meta.uploaded_at = extract_uploaded_at_from_value(item);
            }
            if let Some(w_raw) = work_raw {
                if let Ok(w_val) = serde_json::from_str::<Value>(&w_raw) {
                    collect_tags(&w_val, &mut meta.tags);
                    collect_strings(&w_val, "authors", &mut meta.authors);
                    if meta.eh_gid.is_none() {
                        meta.eh_gid = w_val["ehGid"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
                    }
                    if meta.eh_token.is_none() {
                        meta.eh_token = w_val["ehToken"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
                    }
                    if meta.external_format.is_none() {
                        meta.external_format = w_val["externalFormat"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
                    }
                    if !meta.eh_enriched && w_val["ehEnrichedAt"].as_i64().is_some() {
                        meta.eh_enriched = true;
                    }
                    if meta.uploaded_at.is_none() {
                        meta.uploaded_at = extract_uploaded_at_from_value(&w_val);
                    }
                }
            }
            if meta.eh_gid.is_none() && source == "local" {
                if let Some(rest) = work_id.strip_prefix("eh-") {
                    if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
                        meta.eh_gid = Some(rest.to_owned());
                    }
                }
            }
            map.insert((source, work_id), meta);
        }
        Ok(map)
    }

    pub fn ehviewer_enrichment_candidates(&self, force: bool) -> Result<Vec<EhViewerEnrichCandidate>> {
        let db = self.lock()?;
        let mut stmt = db.prepare(
            "SELECT uid, json, dir FROM download_tasks WHERE source='local'",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows.flatten() {
            let (uid, raw, dir) = row;
            let work_id = uid.strip_prefix("local:").unwrap_or(&uid).to_owned();
            let Ok(val) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            let item = &val["item"];
            let is_eh = item["externalFormat"].as_str() == Some("ehviewer")
                || work_id.starts_with("eh-")
                || item["ehGid"].as_str().is_some();
            if !is_eh {
                continue;
            }
            let existing_tags = item["tags"].as_array().map(|a| a.len()).unwrap_or(0);
            let already_enriched = item["ehEnrichedAt"].as_i64().is_some();
            if !force && (existing_tags > 0 || already_enriched) {
                continue;
            }
            let gid = item["ehGid"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
                .map(str::to_owned)
                .or_else(|| {
                    work_id
                        .strip_prefix("eh-")
                        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
                        .map(str::to_owned)
                });
            let Some(gid) = gid else {
                continue;
            };
            let token = item["ehToken"]
                .as_str()
                .map(str::trim)
                .filter(|s| s.len() >= 6 && s.chars().all(|c| c.is_ascii_hexdigit()))
                .map(str::to_owned);
            let title = item["title"]
                .as_str()
                .unwrap_or(&work_id)
                .to_owned();
            let has_label = clean_label(val["downloadLabel"].as_str()).is_some();
            out.push(EhViewerEnrichCandidate {
                work_id,
                gid,
                token,
                title,
                dir: PathBuf::from(dir),
                has_label,
            });
        }
        Ok(out)
    }

    pub fn apply_ehviewer_enrichment(
        &self,
        updates: &[EhViewerEnrichUpdate],
        apply_category_as_label: bool,
    ) -> Result<(usize, Vec<String>)> {
        if updates.is_empty() {
            return Ok((0, Vec::new()));
        }
        let mut db = self.lock()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut enriched = 0usize;
        let mut created_labels: BTreeMap<String, ()> = BTreeMap::new();

        for upd in updates {
            let uid = format!("local:{}", upd.work_id);
            let row: Option<(String, String)> = tx
                .query_row("SELECT json, dir FROM download_tasks WHERE uid=?1", [&uid], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .optional()?;
            let Some((raw, dir_str)) = row else {
                continue;
            };
            let Ok(mut task) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            if let Some(item) = task.get_mut("item").and_then(Value::as_object_mut) {
                if !upd.tags.is_empty() {
                    item.insert("tags".into(), json!(upd.tags));
                }
                if !upd.authors.is_empty() {
                    item.insert("authors".into(), json!(upd.authors));
                }
                if let Some(ref cat) = upd.category {
                    if !cat.trim().is_empty() {
                        item.insert("ehCategory".into(), json!(cat.trim()));
                    }
                }
                if let Some(ref posted) = upd.posted {
                    if let Some(norm) = normalize_uploaded_at(posted) {
                        item.insert("uploadedAt".into(), json!(norm));
                    }
                }
                item.insert("ehEnrichedAt".into(), json!(now_ms()));
            }
            if apply_category_as_label && clean_label(task["downloadLabel"].as_str()).is_none() {
                if let Some(cat_lbl) = clean_label(upd.category.as_deref()) {
                    if let Some(obj) = task.as_object_mut() {
                        obj.insert("downloadLabel".into(), json!(cat_lbl));
                        created_labels.insert(cat_lbl, ());
                    }
                }
            }
            tx.execute(
                "UPDATE download_tasks SET json=?1 WHERE uid=?2",
                params![task.to_string(), uid],
            )?;
            let item_val = task["item"].clone();
            let _ = park_storage::library::upsert_summary(&tx, "local", &item_val);
            let work_json_path = PathBuf::from(&dir_str).join("work.json");
            if work_json_path.parent().is_some_and(|p| p.is_dir()) {
                let _ = fs::write(&work_json_path, item_val.to_string());
            }
            enriched += 1;
        }

        tx.commit()?;
        Ok((enriched, created_labels.into_keys().collect()))
    }

    /// Authoritatively syncs EhViewer `.db` records (true gallery tokens, simple tags, uploader,
    /// category, download labels) onto already-imported local EhViewer works.
    pub fn sync_ehviewer_db_metadata(
        &self,
        records: &HashMap<String, EhViewerDbRecord>,
        apply_category_as_label: bool,
    ) -> Result<EhViewerDbSyncSummary> {
        let mut summary = EhViewerDbSyncSummary {
            db_record_count: records.len(),
            ..Default::default()
        };
        if records.is_empty() {
            return Ok(summary);
        }
        let mut db = self.lock()?;
        let rows: Vec<(String, String, String)> = {
            let mut stmt =
                db.prepare("SELECT uid, json, dir FROM download_tasks WHERE source='local'")?;
            let mapped = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })?;
            mapped.flatten().collect()
        };

        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut created_labels: BTreeMap<String, ()> = BTreeMap::new();

        for (uid, raw, dir_str) in rows {
            let work_id = uid.strip_prefix("local:").unwrap_or(&uid);
            let Ok(mut task) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            let gid = task["item"]["ehGid"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
                .map(str::to_owned)
                .or_else(|| {
                    work_id
                        .strip_prefix("eh-")
                        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()))
                        .map(str::to_owned)
                });
            let Some(gid) = gid else {
                continue;
            };
            let Some(rec) = records.get(&gid) else {
                continue;
            };
            summary.matched_works += 1;
            let mut changed = false;

            if let Some(item) = task.get_mut("item").and_then(Value::as_object_mut) {
                if item.get("ehGid").and_then(Value::as_str).is_none() {
                    item.insert("ehGid".into(), json!(gid));
                    changed = true;
                }
                if let Some(ref db_tok) = rec.token {
                    let cur_tok = item
                        .get("ehToken")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if !cur_tok.eq_ignore_ascii_case(db_tok) {
                        item.insert("ehToken".into(), json!(db_tok));
                        summary.tokens_updated += 1;
                        changed = true;
                        // Allow re-enrichment when a missing/wrong token is repaired and tags are still absent.
                        let has_tags = item
                            .get("tags")
                            .and_then(Value::as_array)
                            .is_some_and(|a| !a.is_empty());
                        if !has_tags {
                            item.remove("ehEnrichedAt");
                        }
                    }
                }
                if !rec.tags.is_empty() {
                    let has_tags = item
                        .get("tags")
                        .and_then(Value::as_array)
                        .is_some_and(|a| !a.is_empty());
                    if !has_tags {
                        item.insert("tags".into(), json!(rec.tags));
                        summary.tags_updated += 1;
                        changed = true;
                    }
                }
                if let Some(ref up) = rec.uploader {
                    let has_authors = item
                        .get("authors")
                        .and_then(Value::as_array)
                        .is_some_and(|a| !a.is_empty());
                    if !has_authors {
                        item.insert("authors".into(), json!([up]));
                        summary.authors_updated += 1;
                        changed = true;
                    }
                }
                if let Some(ref cat) = rec.category {
                    if item
                        .get("ehCategory")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("")
                        .is_empty()
                    {
                        item.insert("ehCategory".into(), json!(cat));
                        changed = true;
                    }
                }
                if let Some(ref posted) = rec.posted {
                    if item
                        .get("uploadedAt")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("")
                        .is_empty()
                    {
                        item.insert("uploadedAt".into(), json!(posted));
                        changed = true;
                    }
                }
            }

            if clean_label(task["downloadLabel"].as_str()).is_none() {
                let next_label = rec.label.clone().or_else(|| {
                    if apply_category_as_label {
                        clean_label(rec.category.as_deref())
                    } else {
                        None
                    }
                });
                if let Some(lbl) = next_label {
                    if let Some(obj) = task.as_object_mut() {
                        obj.insert("downloadLabel".into(), json!(lbl));
                        created_labels.insert(lbl, ());
                        summary.labels_updated += 1;
                        changed = true;
                    }
                }
            }

            if changed {
                tx.execute(
                    "UPDATE download_tasks SET json=?1 WHERE uid=?2",
                    params![task.to_string(), uid],
                )?;
                let item_val = task["item"].clone();
                let _ = park_storage::library::upsert_summary(&tx, "local", &item_val);
                let work_json_path = PathBuf::from(&dir_str).join("work.json");
                if work_json_path.parent().is_some_and(|p| p.is_dir()) {
                    let _ = fs::write(&work_json_path, item_val.to_string());
                }
            }
        }

        tx.commit()?;
        summary.created_labels = created_labels.into_keys().collect();
        Ok(summary)
    }

    pub fn all_download_labels(&self) -> Result<HashMap<(String, String), String>> {
        let db = self.lock()?;
        let mut stmt = db.prepare("SELECT source, uid, json FROM download_tasks")?;
        let mut map = HashMap::new();
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        for row in rows.flatten() {
            let (source, uid, raw) = row;
            let work_id = uid
                .strip_prefix(&format!("{source}:"))
                .unwrap_or(&uid)
                .to_owned();
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                if let Some(lbl) = clean_label(val["downloadLabel"].as_str()) {
                    map.insert((source, work_id), lbl);
                }
            }
        }
        Ok(map)
    }

    pub fn set_download_labels(
        &self,
        targets: &[(String, String)],
        label: Option<&str>,
    ) -> Result<usize> {
        let cleaned = clean_label(label);
        let mut db = self.lock()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut updated = 0usize;
        for (source, work_id) in targets {
            let uid = format!("{source}:{work_id}");
            let raw: Option<String> = tx
                .query_row("SELECT json FROM download_tasks WHERE uid=?", [&uid], |r| r.get(0))
                .optional()?;
            let Some(raw) = raw else { continue };
            let Ok(mut val) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            if let Some(obj) = val.as_object_mut() {
                match &cleaned {
                    Some(lbl) => {
                        obj.insert("downloadLabel".into(), json!(lbl));
                    }
                    None => {
                        obj.remove("downloadLabel");
                    }
                }
                tx.execute(
                    "UPDATE download_tasks SET json=?1 WHERE uid=?2",
                    params![val.to_string(), uid],
                )?;
                updated += 1;
            }
        }
        tx.commit()?;
        Ok(updated)
    }

    pub fn rename_download_label(&self, old_name: &str, new_name: &str) -> Result<usize> {
        let Some(old_c) = clean_label(Some(old_name)) else {
            return Ok(0);
        };
        let Some(new_c) = clean_label(Some(new_name)) else {
            return Err(StorageError::InvalidDownload);
        };
        let mut db = self.lock()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let rows: Vec<(String, String)> = {
            let mut stmt = tx.prepare("SELECT uid, json FROM download_tasks")?;
            let mapped = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            mapped.collect::<rusqlite::Result<_>>()?
        };
        let mut updated = 0usize;
        for (uid, raw) in rows {
            if let Ok(mut val) = serde_json::from_str::<Value>(&raw) {
                if val["downloadLabel"].as_str().map(str::trim) == Some(old_c.as_str()) {
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert("downloadLabel".into(), json!(new_c));
                        tx.execute(
                            "UPDATE download_tasks SET json=?1 WHERE uid=?2",
                            params![val.to_string(), uid],
                        )?;
                        updated += 1;
                    }
                }
            }
        }
        tx.commit()?;
        Ok(updated)
    }

    pub fn clear_download_label(&self, name: &str) -> Result<usize> {
        let Some(target) = clean_label(Some(name)) else {
            return Ok(0);
        };
        let mut db = self.lock()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let rows: Vec<(String, String)> = {
            let mut stmt = tx.prepare("SELECT uid, json FROM download_tasks")?;
            let mapped = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            mapped.collect::<rusqlite::Result<_>>()?
        };
        let mut updated = 0usize;
        for (uid, raw) in rows {
            if let Ok(mut val) = serde_json::from_str::<Value>(&raw) {
                if val["downloadLabel"].as_str().map(str::trim) == Some(target.as_str()) {
                    if let Some(obj) = val.as_object_mut() {
                        obj.remove("downloadLabel");
                        tx.execute(
                            "UPDATE download_tasks SET json=?1 WHERE uid=?2",
                            params![val.to_string(), uid],
                        )?;
                        updated += 1;
                    }
                }
            }
        }
        tx.commit()?;
        Ok(updated)
    }

    pub fn import_local_novel(
        &self,
        raw: &[u8],
        dl_dir: &Path,
        opts: NovelImportOptions,
    ) -> Result<NovelImportResult> {
        if raw.is_empty() || !dl_dir.is_absolute() {
            return Err(StorageError::InvalidDownload);
        }
        let fallback_title = filename_stem(&opts.filename);
        let (format, encoding, mut title, authors, description, language, tags, cover_bytes, chapters) =
            if is_epub_input(raw, &opts.filename) {
                let epub = parse_epub_bytes(raw, &fallback_title)?;
                (
                    "epub".to_owned(),
                    "EPUB".to_owned(),
                    epub.title,
                    epub.authors,
                    epub.description,
                    epub.language,
                    epub.tags,
                    epub.cover_bytes,
                    epub.chapters,
                )
            } else {
                let (text, enc) = decode_text_bytes(raw);
                let chs = split_txt_chapters(
                    &text,
                    opts.auto_split,
                    opts.chapter_regex.as_deref(),
                    &fallback_title,
                )?;
                (
                    "txt".to_owned(),
                    enc.to_owned(),
                    fallback_title,
                    Vec::new(),
                    String::new(),
                    None,
                    Vec::new(),
                    None,
                    chs,
                )
            };

        if let Some(custom) = opts.title_override.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            title = custom.to_owned();
        }
        if chapters.is_empty() {
            return Err(StorageError::InvalidDownload);
        }

        let source = "local";
        let work_id = format!("novel-{}", sha1_hex16(raw));
        let uid = format!("{source}:{work_id}");
        io(fs::create_dir_all(dl_dir))?;
        let root = io(dl_dir.canonicalize())?;
        let dest = root.join(sha256_hex(source)).join(sha256_hex(&work_id));
        let parent = dest.parent().ok_or(StorageError::InvalidDownload)?;
        io(fs::create_dir_all(parent))?;

        let stage = io(tempfile::Builder::new()
            .prefix(".park-novel-")
            .tempdir_in(parent))?;

        let mut total_bytes = 0u64;
        let mut total_chars = 0usize;
        let mut chapter_records = Vec::with_capacity(chapters.len());
        let mut completed_ids = Vec::with_capacity(chapters.len());
        let mut chapter_pairs: Vec<(String, String)> = Vec::with_capacity(chapters.len());

        let has_cover = if let Some(ref cov) = cover_bytes {
            if !cov.is_empty() {
                io(fs::write(stage.path().join("cover.img"), cov))?;
                total_bytes += cov.len() as u64;
                true
            } else {
                false
            }
        } else {
            false
        };

        for (idx, ch) in chapters.iter().enumerate() {
            let ch_id = if chapters.len() == 1 {
                "_".to_owned()
            } else {
                format!("ch-{:04}", idx + 1)
            };
            let ch_dir = stage.path().join(sha256_hex(&ch_id));
            io(fs::create_dir_all(&ch_dir))?;
            let payload = json!({
                "title": ch.title,
                "paragraphs": ch.paragraphs,
            })
            .to_string();
            total_bytes += payload.len() as u64;
            total_chars += ch.paragraphs.iter().map(|p| p.chars().count()).sum::<usize>();
            io(fs::write(ch_dir.join("text.json"), payload))?;
            chapter_records.push(json!({ "id": ch_id, "title": ch.title }));
            completed_ids.push(ch_id.clone());
            chapter_pairs.push((ch_id, ch.title.clone()));
        }

        let mut item = json!({
            "source": source,
            "id": work_id,
            "title": title,
            "authors": authors,
            "tags": tags,
            "description": description,
            "mediaKind": "novel",
            "contentDomain": "novel",
            "localFormat": format,
        });
        if let Some(ref lang) = language {
            item["language"] = json!(lang);
        }
        if has_cover {
            if let Ok(u) = url::Url::from_file_path(dest.join("cover.img")) {
                item["cover"] = json!(u.as_str());
            }
        }
        io(fs::write(stage.path().join("work.json"), item.to_string()))?;

        let dl_label = clean_label(opts.download_label.as_deref());
        let mut task = json!({
            "item": item,
            "media": "novel",
            "chapters": chapter_records,
            "completed": completed_ids,
            "status": 3,
            "done": chapters.len(),
            "total": chapters.len(),
            "bytes": total_bytes,
        });
        if let Some(ref lbl) = dl_label {
            task["downloadLabel"] = json!(lbl);
        }

        if dest.exists() {
            let _ = fs::remove_dir_all(&dest);
        }
        io(fs::rename(stage.path(), &dest))?;

        let now = now_ms();
        {
            let mut db = self.lock()?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute(
                "INSERT INTO download_tasks(uid,source,json,dir,created_at) VALUES(?1,?2,?3,?4,?5)
                 ON CONFLICT(uid) DO UPDATE SET json=excluded.json,dir=excluded.dir",
                params![
                    uid,
                    source,
                    task.to_string(),
                    dest.to_str().ok_or(StorageError::InvalidDownload)?,
                    now
                ],
            )?;
            park_storage::library::upsert_summary(&tx, source, &item)?;
            for (idx, (cid, ctitle)) in chapter_pairs.iter().enumerate() {
                tx.execute(
                    "INSERT INTO chapters(source,work_id,chapter_id,title,sort,date_fetch)
                     VALUES(?1,?2,?3,?4,?5,?6)
                     ON CONFLICT(source,work_id,chapter_id) DO UPDATE SET title=excluded.title,sort=excluded.sort",
                    params![source, work_id, cid, ctitle, idx as i64, now],
                )?;
            }
            if opts.favorite {
                tx.execute(
                    "UPDATE works SET favorite=1, favorited_at=COALESCE(favorited_at,?3) WHERE source=?1 AND id=?2",
                    params![source, work_id, now],
                )?;
            }
            for &cid in &opts.category_ids {
                let _ = tx.execute(
                    "INSERT OR IGNORE INTO work_categories(source,work_id,category_id) VALUES(?1,?2,?3)",
                    params![source, work_id, cid],
                );
            }
            tx.commit()?;
        }

        let first_chapter_id = chapter_pairs
            .first()
            .map(|(id, _)| id.clone())
            .unwrap_or_else(|| "_".to_owned());

        Ok(NovelImportResult {
            source: source.to_owned(),
            work_id,
            title,
            authors,
            format,
            encoding,
            chapter_count: chapter_pairs.len(),
            first_chapter_id,
            total_chars,
            has_cover,
            favorite: opts.favorite,
            download_label: dl_label,
        })
    }

    pub fn scan_external_directory(
        &self,
        root: &Path,
        format: ExternalDirFormat,
    ) -> Result<ScanDirectoryResult> {
        if !root.is_absolute() || !root.is_dir() {
            return Err(StorageError::InvalidDownload);
        }
        let canonical = io(root.canonicalize())?;
        let db_records = read_ehviewer_db_records(&canonical);
        let detected_db_labels = db_records.values().filter(|r| r.label.is_some()).count();
        let discovered = discover_external_works(&canonical, format, &db_records);

        let existing_uids: HashSet<String> = {
            let db = self.lock()?;
            let mut stmt = db.prepare("SELECT uid FROM download_tasks WHERE source='local'")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            rows.flatten().collect()
        };

        let items = discovered
            .into_iter()
            .map(|w| {
                let page_count: usize = w.chapters.iter().map(|c| c.page_count).sum();
                let bytes: u64 = w.chapters.iter().map(|c| c.bytes).sum();
                let already_imported = existing_uids.contains(&format!("local:{}", w.work_id));
                ScannedExternalWork {
                    path: w.path.to_string_lossy().into_owned(),
                    detected_format: w.detected_format.to_owned(),
                    title: w.title,
                    source_name: w.source_name,
                    suggested_label: w.suggested_label,
                    gid: w.gid,
                    authors: w.authors,
                    tags: w.tags,
                    chapter_count: w.chapters.len(),
                    page_count,
                    bytes,
                    has_cover: w.cover_file.is_some(),
                    already_imported,
                }
            })
            .collect();

        Ok(ScanDirectoryResult {
            root_path: canonical.to_string_lossy().into_owned(),
            detected_db_labels,
            items,
        })
    }

    pub fn import_external_directory(
        &self,
        dl_dir: &Path,
        opts: DirectoryImportOptions,
    ) -> Result<DirectoryImportResult> {
        if !opts.root_path.is_absolute() || !opts.root_path.is_dir() {
            return Err(StorageError::InvalidDownload);
        }
        let canonical = io(opts.root_path.canonicalize())?;
        let db_records = read_ehviewer_db_records(&canonical);
        let discovered = discover_external_works(&canonical, opts.format, &db_records);
        let filter_set: Option<HashSet<String>> = opts
            .selected_paths
            .map(|list| list.into_iter().collect());

        let mut imported = 0usize;
        let mut skipped = 0usize;
        let mut failed = 0usize;
        let mut created_labels_set: BTreeMap<String, ()> = BTreeMap::new();
        let mut items = Vec::new();
        let mut errors = Vec::new();

        let title_override = opts
            .title_override
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let apply_single_title_override = discovered.len() == 1;

        for mut work in discovered {
            let path_str = work.path.to_string_lossy().into_owned();
            if let Some(ref set) = filter_set {
                if !set.contains(&path_str) {
                    continue;
                }
            }
            if apply_single_title_override {
                if let Some(ref custom_title) = title_override {
                    work.title = custom_title.clone();
                    if work.chapters.len() == 1 && work.chapters[0].id == "_" {
                        work.chapters[0].title = custom_title.clone();
                    }
                }
            }
            let override_label = opts
                .label_overrides
                .get(&path_str)
                .or_else(|| work.gid.as_ref().and_then(|g| opts.label_overrides.get(g)))
                .and_then(|s| clean_label(Some(s)));
            let db_matched_label = work.gid.as_ref().and_then(|g| db_records.get(g).and_then(|r| r.label.clone()));
            let explicit_opt_label = clean_label(opts.download_label.as_deref());
            let effective_label = match opts.label_mode.as_str() {
                "none" => None,
                "fixed" => explicit_opt_label,
                _ => {
                    if apply_single_title_override && title_override.is_some() {
                        override_label
                            .or(db_matched_label)
                            .or(explicit_opt_label)
                            .or_else(|| work.suggested_label.clone())
                    } else {
                        override_label
                            .or(db_matched_label)
                            .or_else(|| work.suggested_label.clone())
                            .or(explicit_opt_label)
                    }
                }
            };
            if let Some(ref lbl) = effective_label {
                created_labels_set.insert(lbl.clone(), ());
            }
            match write_comic_work_to_store(
                self,
                dl_dir,
                &work,
                effective_label,
                opts.favorite,
                &opts.category_ids,
            ) {
                Ok(res) => {
                    if res.already_existed {
                        skipped += 1;
                    } else {
                        imported += 1;
                    }
                    items.push(res);
                }
                Err(err) => {
                    failed += 1;
                    errors.push(format!("{}: {:?}", work.title, err));
                }
            }
        }

        Ok(DirectoryImportResult {
            imported,
            skipped,
            failed,
            created_labels: created_labels_set.into_keys().collect(),
            items,
            errors,
        })
    }

    pub fn import_memory_comic(
        &self,
        dl_dir: &Path,
        opts: MemoryComicImportOptions,
    ) -> Result<ImportedExternalItem> {
        if opts.chapters.is_empty() || !dl_dir.is_absolute() {
            return Err(StorageError::InvalidDownload);
        }
        let source = "local";
        let work_id = if let Some(ref gid) = opts.gid {
            format!("eh-{gid}")
        } else {
            let mut hasher = Sha1::new();
            hasher.update(opts.title.as_bytes());
            for ch in &opts.chapters {
                hasher.update(ch.title.as_bytes());
                for (name, bytes) in &ch.images {
                    hasher.update(name.as_bytes());
                    hasher.update((bytes.len() as u64).to_le_bytes());
                }
            }
            format!("ext-{}", format!("{:x}", hasher.finalize())[..16].to_owned())
        };
        let uid = format!("{source}:{work_id}");
        io(fs::create_dir_all(dl_dir))?;
        let root = io(dl_dir.canonicalize())?;
        let dest = root.join(sha256_hex(source)).join(sha256_hex(&work_id));
        let parent = dest.parent().ok_or(StorageError::InvalidDownload)?;
        io(fs::create_dir_all(parent))?;

        let stage = io(tempfile::Builder::new()
            .prefix(".park-mem-")
            .tempdir_in(parent))?;

        let mut total_bytes = 0u64;
        let mut total_pages = 0usize;
        let mut chapter_records = Vec::new();
        let mut completed_ids = Vec::new();
        let mut chapter_pairs = Vec::new();
        let mut first_cover_file: Option<PathBuf> = None;

        if let Some(ref cov) = opts.cover_bytes {
            if !cov.is_empty() {
                io(fs::write(stage.path().join("cover.img"), cov))?;
                total_bytes += cov.len() as u64;
                first_cover_file = Some(dest.join("cover.img"));
            }
        }

        let single_chapter = opts.chapters.len() == 1;
        for (idx, mut ch) in opts.chapters.into_iter().enumerate() {
            ch.images.sort_by(|a, b| natural_cmp(&a.0, &b.0));
            if ch.images.is_empty() {
                continue;
            }
            let ch_id = if single_chapter {
                "_".to_owned()
            } else {
                format!("ch-{:04}", idx + 1)
            };
            let ch_hash = sha256_hex(&ch_id);
            let ch_dir = stage.path().join(&ch_hash);
            io(fs::create_dir_all(&ch_dir))?;
            let mut pages = Vec::with_capacity(ch.images.len());
            for (p_idx, (_, data)) in ch.images.into_iter().enumerate() {
                let filename = format!("{:04}.img", p_idx + 1);
                let mut f = io(File::create(ch_dir.join(&filename)))?;
                io(f.write_all(&data))?;
                total_bytes += data.len() as u64;
                pages.push(json!({ "index": p_idx, "file": filename }));
            }
            if first_cover_file.is_none() {
                first_cover_file = Some(dest.join(&ch_hash).join("0001.img"));
            }
            total_pages += pages.len();
            io(fs::write(
                ch_dir.join("pages.json"),
                json!({ "title": ch.title, "pages": pages }).to_string(),
            ))?;
            chapter_records.push(json!({ "id": ch_id, "title": ch.title }));
            completed_ids.push(ch_id.clone());
            chapter_pairs.push((ch_id, ch.title));
        }

        if chapter_records.is_empty() {
            return Err(StorageError::InvalidDownload);
        }

        let effective_label = clean_label(opts.download_label.as_deref());
        let mut item = json!({
            "source": source,
            "id": work_id,
            "title": opts.title,
            "pages": total_pages,
            "tags": opts.tags,
            "authors": opts.authors,
            "subtitle": opts.source_name,
            "description": opts.description,
            "mediaKind": "comic",
            "contentDomain": "doujin",
            "externalFormat": opts.detected_format,
        });
        if let Some(ref cov) = first_cover_file {
            if let Ok(u) = url::Url::from_file_path(cov) {
                item["cover"] = json!(u.as_str());
            }
        }
        io(fs::write(stage.path().join("work.json"), item.to_string()))?;

        let mut task = json!({
            "item": item,
            "media": "comic",
            "chapters": chapter_records,
            "completed": completed_ids,
            "status": 3,
            "done": total_pages,
            "total": total_pages,
            "bytes": total_bytes,
        });
        if let Some(ref lbl) = effective_label {
            task["downloadLabel"] = json!(lbl);
        }

        if dest.exists() {
            let _ = fs::remove_dir_all(&dest);
        }
        io(fs::rename(stage.path(), &dest))?;

        let now = now_ms();
        {
            let mut db = self.lock()?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute(
                "INSERT INTO download_tasks(uid,source,json,dir,created_at) VALUES(?1,?2,?3,?4,?5)
                 ON CONFLICT(uid) DO UPDATE SET json=excluded.json,dir=excluded.dir",
                params![
                    uid,
                    source,
                    task.to_string(),
                    dest.to_str().ok_or(StorageError::InvalidDownload)?,
                    now
                ],
            )?;
            park_storage::library::upsert_summary(&tx, source, &item)?;
            for (idx, (cid, ctitle)) in chapter_pairs.iter().enumerate() {
                tx.execute(
                    "INSERT INTO chapters(source,work_id,chapter_id,title,sort,date_fetch)
                     VALUES(?1,?2,?3,?4,?5,?6)
                     ON CONFLICT(source,work_id,chapter_id) DO UPDATE SET title=excluded.title,sort=excluded.sort",
                    params![source, work_id, cid, ctitle, idx as i64, now],
                )?;
            }
            if opts.favorite {
                tx.execute(
                    "UPDATE works SET favorite=1, favorited_at=COALESCE(favorited_at,?3) WHERE source=?1 AND id=?2",
                    params![source, work_id, now],
                )?;
            }
            for &cid in &opts.category_ids {
                let _ = tx.execute(
                    "INSERT OR IGNORE INTO work_categories(source,work_id,category_id) VALUES(?1,?2,?3)",
                    params![source, work_id, cid],
                );
            }
            tx.commit()?;
        }

        Ok(ImportedExternalItem {
            source: source.to_owned(),
            work_id,
            title: opts.title,
            detected_format: opts.detected_format,
            chapter_count: chapter_pairs.len(),
            page_count: total_pages,
            download_label: effective_label,
            already_existed: false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ChapterKey;
    use zip::write::SimpleFileOptions;

    #[test]
    fn txt_auto_splits_chinese_chapters_and_decodes_gb18030() {
        let sample = "这是一段放在第一章之前的简介文字，超过二十个字符以便被识别成序言。\n\n第一章 初遇\n窗外下着雨。\n他推开了门。\n\n第二章 重逢\n阳光洒在桌面上。\n\n番外一 晴天\n咖啡香飘满屋子。\n";
        let (gbk_bytes, _, _) = encoding_rs::GB18030.encode(sample);
        let (decoded, enc) = decode_text_bytes(&gbk_bytes);
        assert_eq!(enc, "GB18030");
        let chapters = split_txt_chapters(&decoded, true, None, "测试小说").unwrap();
        assert_eq!(chapters.len(), 4);
        assert_eq!(chapters[0].title, "序言");
        assert_eq!(chapters[1].title, "第一章 初遇");
        assert_eq!(chapters[1].paragraphs, vec!["窗外下着雨。", "他推开了门。"]);
        assert_eq!(chapters[2].title, "第二章 重逢");
        assert_eq!(chapters[3].title, "番外一 晴天");
    }

    #[test]
    fn txt_custom_regex_and_disable_split() {
        let sample = "### 01 开始\n第一段内容\n### 02 继续\n第二段内容\n";
        let chs = split_txt_chapters(sample, true, Some(r"^###\s+\d+"), "demo").unwrap();
        assert_eq!(chs.len(), 2);
        assert_eq!(chs[0].title, "### 01 开始");
        let single = split_txt_chapters(sample, false, None, "整本").unwrap();
        assert_eq!(single.len(), 1);
        assert_eq!(single[0].title, "整本");
    }

    #[test]
    fn epub_parses_metadata_toc_cover_and_imports_offline() {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default();
            zip.start_file("META-INF/container.xml", opts).unwrap();
            zip.write_all(br#"<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#).unwrap();
            zip.start_file("OEBPS/content.opf", opts).unwrap();
            zip.write_all(r#"<?xml version="1.0"?><package>
              <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
                <dc:title>星河旅人</dc:title>
                <dc:creator>木子</dc:creator>
                <dc:language>zh-CN</dc:language>
                <meta name="cover" content="cov"/>
              </metadata>
              <manifest>
                <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
                <item id="cov" href="images/cover.jpg" media-type="image/jpeg"/>
                <item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
                <item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
              </manifest>
              <spine toc="ncx">
                <itemref idref="c1"/>
                <itemref idref="c2"/>
              </spine>
            </package>"#.as_bytes()).unwrap();
            zip.start_file("OEBPS/toc.ncx", opts).unwrap();
            zip.write_all(r#"<ncx><navMap>
              <navPoint id="p1"><navLabel><text>第一话 启程</text></navLabel><content src="text/ch1.xhtml"/></navPoint>
              <navPoint id="p2"><navLabel><text>第二话 彼岸</text></navLabel><content src="text/ch2.xhtml"/></navPoint>
            </navMap></ncx>"#.as_bytes()).unwrap();
            zip.start_file("OEBPS/images/cover.jpg", opts).unwrap();
            zip.write_all(b"\xFF\xD8\xFF\xE0FAKEJPEG").unwrap();
            zip.start_file("OEBPS/text/ch1.xhtml", opts).unwrap();
            zip.write_all(r#"<html><body><h1>Ch1</h1><p>Hello &amp; &#x4E16;&#30028;!</p><p>第二段。</p></body></html>"#.as_bytes()).unwrap();
            zip.start_file("OEBPS/text/ch2.xhtml", opts).unwrap();
            zip.write_all(r#"<html><body><p>抵达彼岸。</p></body></html>"#.as_bytes()).unwrap();
            zip.finish().unwrap();
        }
        let epub_bytes = cursor.into_inner();
        let _ = crate::set_private_storage_key(vec![7u8; 32]);
        let tmp = tempfile::tempdir().unwrap();
        let store = ProgressStore::open_library(tmp.path().join("support").to_string_lossy().into_owned()).unwrap();
        let dl_dir = tmp.path().join("downloads");
        let res = store
            .import_local_novel(
                &epub_bytes,
                &dl_dir,
                NovelImportOptions {
                    filename: "star.epub".into(),
                    title_override: None,
                    auto_split: true,
                    chapter_regex: None,
                    favorite: true,
                    category_ids: vec![],
                    download_label: Some("轻小说".into()),
                },
            )
            .unwrap();
        assert_eq!(res.title, "星河旅人");
        assert_eq!(res.authors, vec!["木子"]);
        assert_eq!(res.chapter_count, 2);
        assert!(res.has_cover);
        assert!(store.offline_work_cover_path("local", &res.work_id).is_some());

        let doc = store
            .offline_novel(
                ChapterKey {
                    source: "local".into(),
                    work_id: res.work_id.clone(),
                    chapter_id: "ch-0001".into(),
                },
                "zh-CN".into(),
                "none".into(),
            )
            .unwrap();
        assert_eq!(doc.title, "第一话 启程");
        assert!(doc.text.contains("Hello & 世界!"));
        assert!(doc.text.contains("第二段。"));

        let labels = store.all_download_labels().unwrap();
        assert_eq!(
            labels.get(&("local".into(), res.work_id.clone())).map(String::as_str),
            Some("轻小说")
        );
    }

    #[test]
    fn scans_and_imports_ehviewer_and_tachiyomi_with_labels() {
        let _ = crate::set_private_storage_key(vec![7u8; 32]);
        let tmp = tempfile::tempdir().unwrap();
        let eh_root = tmp.path().join("EhViewerDownload");
        let gal_dir = eh_root.join("纯爱收藏").join("123456-Sample Gallery");
        fs::create_dir_all(&gal_dir).unwrap();
        fs::write(
            gal_dir.join(".ehviewer"),
            "VERSION2\n0\n123456\nabcdef1234\n\nEnglish Title\n中文同人标题\n2\nhttps://thumb\nAuthorA\n",
        )
        .unwrap();
        fs::write(gal_dir.join("00000001.jpg"), b"\xFF\xD8\xFFpage1").unwrap();
        fs::write(gal_dir.join("00000002.jpg"), b"\xFF\xD8\xFFpage2").unwrap();

        let tachi_root = tmp.path().join("MihonDownloads");
        let ch1 = tachi_root.join("JMComic").join("My Manga").join("第1话");
        let ch2 = tachi_root.join("JMComic").join("My Manga").join("第2话");
        fs::create_dir_all(&ch1).unwrap();
        fs::create_dir_all(&ch2).unwrap();
        fs::write(ch1.join("01.jpg"), b"\xFF\xD8\xFFc1p1").unwrap();
        fs::write(ch2.join("01.jpg"), b"\xFF\xD8\xFFc2p1").unwrap();
        fs::write(ch2.join("02.jpg"), b"\xFF\xD8\xFFc2p2").unwrap();

        let store = ProgressStore::open_library(tmp.path().join("support").to_string_lossy().into_owned()).unwrap();
        let dl_dir = tmp.path().join("downloads");

        let eh_scan = store
            .scan_external_directory(&eh_root, ExternalDirFormat::Auto)
            .unwrap();
        assert_eq!(eh_scan.items.len(), 1);
        assert_eq!(eh_scan.items[0].detected_format, "ehviewer");
        assert_eq!(eh_scan.items[0].title, "中文同人标题");
        assert_eq!(eh_scan.items[0].suggested_label.as_deref(), Some("纯爱收藏"));
        assert_eq!(eh_scan.items[0].page_count, 2);

        let eh_imp = store
            .import_external_directory(
                &dl_dir,
                DirectoryImportOptions {
                    root_path: eh_root,
                    format: ExternalDirFormat::Auto,
                    selected_paths: None,
                    title_override: None,
                    label_mode: "auto".into(),
                    download_label: None,
                    label_overrides: HashMap::new(),
                    favorite: true,
                    category_ids: vec![],
                },
            )
            .unwrap();
        assert_eq!(eh_imp.imported, 1);
        assert_eq!(eh_imp.created_labels, vec!["纯爱收藏"]);

        let tachi_scan = store
            .scan_external_directory(&tachi_root, ExternalDirFormat::Auto)
            .unwrap();
        assert_eq!(tachi_scan.items.len(), 1);
        assert_eq!(tachi_scan.items[0].detected_format, "tachiyomi");
        assert_eq!(tachi_scan.items[0].chapter_count, 2);
        assert_eq!(tachi_scan.items[0].page_count, 3);
        assert_eq!(tachi_scan.items[0].suggested_label.as_deref(), Some("JMComic"));

        let tachi_imp = store
            .import_external_directory(
                &dl_dir,
                DirectoryImportOptions {
                    root_path: tachi_root,
                    format: ExternalDirFormat::Tachiyomi,
                    selected_paths: None,
                    title_override: None,
                    label_mode: "auto".into(),
                    download_label: None,
                    label_overrides: HashMap::new(),
                    favorite: false,
                    category_ids: vec![],
                },
            )
            .unwrap();
        assert_eq!(tachi_imp.imported, 1);
        assert_eq!(tachi_imp.items[0].chapter_count, 2);

        // Test label rename & clear
        assert_eq!(store.rename_download_label("纯爱收藏", "精选本子").unwrap(), 1);
        let map = store.all_download_labels().unwrap();
        assert_eq!(
            map.get(&("local".into(), "eh-123456".into())).map(String::as_str),
            Some("精选本子")
        );
        assert_eq!(store.clear_download_label("精选本子").unwrap(), 1);
        assert!(store
            .all_download_labels()
            .unwrap()
            .get(&("local".into(), "eh-123456".into()))
            .is_none());
    }

    #[test]
    fn ehviewer_spiderinfo_and_large_binary_files_preserve_folder_title() {
        // 1. Real EhViewer VERSION2 SpiderInfo with 550 pages (lines 5/6/7 are previewPages/previewPerPage/pages, NOT titles)
        let mut spider = String::from("VERSION2\n00000000\n3456789\na1b2c3d4e5\n1\n28\n20\n550\n");
        for i in 0..550 {
            spider.push_str(&format!("{i} {:010x}\n", 0x1000000000u64 + i as u64));
        }
        let meta = parse_ehviewer_meta(&spider, "3456789-[测试社团] 超长五百页合集 [汉化]");
        assert_eq!(meta.gid.as_deref(), Some("3456789"));
        assert_eq!(meta.token.as_deref(), Some("a1b2c3d4e5"));
        assert_eq!(meta.title, "[测试社团] 超长五百页合集 [汉化]");
        assert_eq!(meta.category_tag, None);
        assert_eq!(meta.uploader, None);

        // 2. Simulated 600-page CBOR binary `.ehviewer` containing many 0x0A newline bytes
        let mut cbor_like = vec![0xa4, 0x63, b'g', b'i', b'd'];
        for i in 0..30u8 {
            cbor_like.push(0x0a);
            cbor_like.extend_from_slice(&[0x00, 0x1f, 0xff, 0xfe, b'a' + (i % 26)]);
        }
        let decoded_str = String::from_utf8_lossy(&cbor_like);
        let bin_meta = parse_ehviewer_meta(&decoded_str, "9876543-超厚二进制本子标题");
        assert_eq!(bin_meta.gid.as_deref(), Some("9876543"));
        assert_eq!(bin_meta.title, "超厚二进制本子标题");

        // 3. JSON `.ehviewer` format
        let json_raw = r#"{"gid":223344,"token":"deadbeef01","title":"English","titleJpn":"日文完整标题"}"#;
        let json_meta = parse_ehviewer_meta(json_raw, "223344-Fallback");
        assert_eq!(json_meta.gid.as_deref(), Some("223344"));
        assert_eq!(json_meta.token.as_deref(), Some("deadbeef01"));
        assert_eq!(json_meta.title, "日文完整标题");
    }

    #[test]
    fn auto_label_uses_selected_folder_name_or_format_fallback() {
        let _ = crate::set_private_storage_key(vec![9u8; 32]);
        let tmp = tempfile::tempdir().unwrap();
        let store = ProgressStore::open_library(tmp.path().join("support").to_string_lossy().into_owned()).unwrap();
        let dl_dir = tmp.path().join("downloads");

        // Case A: user picks a category folder directly ("精选本子/<gid>-<title>")
        let cat_root = tmp.path().join("精选本子");
        let g1 = cat_root.join("777001-DemoA");
        fs::create_dir_all(&g1).unwrap();
        fs::write(g1.join("001.jpg"), b"\xFF\xD8\xFFp1").unwrap();
        let scan_a = store.scan_external_directory(&cat_root, ExternalDirFormat::Auto).unwrap();
        assert_eq!(scan_a.items.len(), 1);
        assert_eq!(scan_a.items[0].suggested_label.as_deref(), Some("精选本子"));
        let imp_a = store
            .import_external_directory(
                &dl_dir,
                DirectoryImportOptions {
                    root_path: cat_root,
                    format: ExternalDirFormat::Auto,
                    selected_paths: None,
                    title_override: None,
                    label_mode: "auto".into(),
                    download_label: None,
                    label_overrides: HashMap::new(),
                    favorite: false,
                    category_ids: vec![],
                },
            )
            .unwrap();
        assert_eq!(imp_a.created_labels, vec!["精选本子"]);

        // Case B: user picks generic "download" folder ("download/<gid>-<title>") without DB
        // Must remain uncategorized rather than forcing a synthetic "EhViewer" label.
        let generic_root = tmp.path().join("download");
        let g2 = generic_root.join("777002-DemoB");
        fs::create_dir_all(&g2).unwrap();
        fs::write(g2.join("001.jpg"), b"\xFF\xD8\xFFp1").unwrap();
        let imp_b = store
            .import_external_directory(
                &dl_dir,
                DirectoryImportOptions {
                    root_path: generic_root.clone(),
                    format: ExternalDirFormat::Auto,
                    selected_paths: None,
                    title_override: None,
                    label_mode: "auto".into(),
                    download_label: None,
                    label_overrides: HashMap::new(),
                    favorite: false,
                    category_ids: vec![],
                },
            )
            .unwrap();
        assert!(imp_b.created_labels.is_empty());

        // Case C: uploaded EhViewer DB backup (custom schema) + DB sync repairs wrong/missing token & syncs tags/labels
        let db_file = tmp.path().join("backup-eh.db");
        {
            let conn = Connection::open(&db_file).unwrap();
            conn.execute(
                "CREATE TABLE DOWNLOADS (GID INTEGER, TOKEN TEXT, TITLE TEXT, CATEGORY INTEGER, UPLOADER TEXT, LABEL TEXT, SIMPLE_TAGS TEXT)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO DOWNLOADS VALUES (777002, '0439fa3666', 'DemoB', 2, 'UploaderB', '单行本', '[\"language:chinese\",\"female:stockings\"]')",
                [],
            )
            .unwrap();
        }
        let parsed_db = read_ehviewer_db_labels_from_file(&db_file);
        assert_eq!(parsed_db.get("777002").map(String::as_str), Some("单行本"));
        let db_records = read_ehviewer_db_records_from_file(&db_file);
        let db_sync = store.sync_ehviewer_db_metadata(&db_records, true).unwrap();
        assert_eq!(db_sync.matched_works, 1);
        assert_eq!(db_sync.tokens_updated, 1);
        assert_eq!(db_sync.tags_updated, 1);
        assert_eq!(db_sync.labels_updated, 1);
        assert_eq!(db_sync.created_labels, vec!["单行本"]);

        let (enriched_cnt, cat_labels) = store
            .apply_ehviewer_enrichment(
                &[EhViewerEnrichUpdate {
                    work_id: "eh-777002".into(),
                    tags: vec!["language:chinese".into(), "female:stockings".into()],
                    authors: vec!["AuthorX".into()],
                    category: Some("Doujinshi".into()),
                    posted: Some("1723456789".into()),
                }],
                true,
            )
            .unwrap();
        assert_eq!(enriched_cnt, 1);
        assert!(cat_labels.is_empty());
        let meta_map = store.all_download_work_metadata().unwrap();
        let m = meta_map.get(&("local".into(), "eh-777002".into())).unwrap();
        assert_eq!(m.eh_token.as_deref(), Some("0439fa3666"));
        assert_eq!(m.tags, vec!["language:chinese", "female:stockings"]);
        assert_eq!(m.authors, vec!["AuthorX"]);
        assert_eq!(m.uploaded_at.as_deref(), Some("2024-08-12T09:59:49Z"));
        assert!(m.eh_enriched);

        // Case D: zero-tag gallery enrichment still marks ehEnrichedAt so it won't re-queue
        let (zero_cnt, _) = store
            .apply_ehviewer_enrichment(
                &[EhViewerEnrichUpdate {
                    work_id: "eh-777001".into(),
                    tags: vec![],
                    authors: vec![],
                    category: Some("Misc".into()),
                    posted: None,
                }],
                false,
            )
            .unwrap();
        assert_eq!(zero_cnt, 1);
        let remaining = store.ehviewer_enrichment_candidates(false).unwrap();
        assert!(
            !remaining.iter().any(|c| c.work_id == "eh-777001" || c.work_id == "eh-777002"),
            "enriched works must not re-enter candidates when force=false"
        );
    }
}
