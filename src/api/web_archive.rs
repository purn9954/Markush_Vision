use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use axum::{
    extract::{Path as AxumPath, State},
    http::HeaderMap,
    Json,
};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::api::persons::SocialLink;
use crate::api::{resolve_user, AppState};
use crate::error::{AppError, AppResult};
use crate::ml::detector::DetectConfig;
use crate::ml::exif::load_oriented_image;
use crate::ml::ExtractedFace;

const USER_AGENT: &str = "MarkushVision/1.0 (https://github.com/purn9954/Markush_Vision; contact=local)";
const CACHE_TTL: Duration = Duration::from_secs(600);

#[derive(Debug, Clone)]
struct CachedArticle {
    fetched_at: Instant,
    data: MediaWikiArticleData,
}

static ARTICLE_CACHE: OnceLock<Mutex<HashMap<String, CachedArticle>>> = OnceLock::new();
static LAST_REQUEST_AT: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
static WIKI_IMPORT_SEMAPHORE: OnceLock<tokio::sync::Semaphore> = OnceLock::new();

fn wiki_import_semaphore() -> &'static tokio::sync::Semaphore {
    WIKI_IMPORT_SEMAPHORE.get_or_init(|| tokio::sync::Semaphore::new(2))
}

fn article_cache() -> &'static Mutex<HashMap<String, CachedArticle>> {
    ARTICLE_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn rate_limiter() -> &'static Mutex<Option<Instant>> {
    LAST_REQUEST_AT.get_or_init(|| Mutex::new(None))
}

/// Conservative request pacing (minimum 350ms between MediaWiki API calls).
async fn pace_request() {
    let mut guard = rate_limiter().lock().await;
    if let Some(prev) = *guard {
        let elapsed = prev.elapsed();
        let min_gap = Duration::from_millis(350);
        if elapsed < min_gap {
            tokio::time::sleep(min_gap - elapsed).await;
        }
    }
    *guard = Some(Instant::now());
}

/// Extracts all http/https URLs from arbitrary text, stripping trailing punctuation.
pub fn extract_urls_from_text(text: &str) -> Vec<String> {
    let mut urls = Vec::new();
    let mut seen = HashSet::new();

    for token in text.split_whitespace() {
        let trimmed = token.trim_matches(|c: char| {
            matches!(
                c,
                '(' | ')' | '[' | ']' | '{' | '}' | '<' | '>' | '"' | '\'' | ',' | ';'
            )
        });
        let candidate = if let Some(idx) = trimmed.find("https://") {
            &trimmed[idx..]
        } else if let Some(idx) = trimmed.find("http://") {
            &trimmed[idx..]
        } else {
            continue;
        };
        let clean = candidate.trim_end_matches(|c: char| {
            matches!(c, '.' | ',' | ';' | ')' | ']' | '}' | '"' | '\'')
        });
        if let Ok(parsed) = Url::parse(clean) {
            if matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some() {
                let s = parsed.to_string();
                if seen.insert(s.clone()) {
                    urls.push(s);
                }
            }
        }
    }

    urls
}

/// Detects social/web platform name from a URL host.
pub fn detect_platform_from_url(raw_url: &str) -> &'static str {
    let host = Url::parse(raw_url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_lowercase()))
        .unwrap_or_default();

    if host.contains("imdb.com") {
        "IMDb"
    } else if host.contains("wikipedia.org") {
        "Wikipedia"
    } else if host.contains("wikimedia.org") {
        "Wikimedia"
    } else if host.contains("instagram.com") {
        "Instagram"
    } else if host == "x.com" || host.ends_with(".x.com") || host.contains("twitter.com") {
        "X / Twitter"
    } else if host.contains("linkedin.com") {
        "LinkedIn"
    } else if host.contains("facebook.com") || host.contains("fb.com") {
        "Facebook"
    } else if host.contains("youtube.com") || host.contains("youtu.be") {
        "YouTube"
    } else if host.contains("github.com") {
        "GitHub"
    } else if host == "t.me" || host.contains("telegram.me") {
        "Telegram"
    } else {
        "Website"
    }
}

/// Merges URLs found in text fields into existing social_links without duplicates.
pub fn merge_extracted_urls(existing: Vec<SocialLink>, texts: &[Option<&str>]) -> Vec<SocialLink> {
    let mut out = existing;
    let mut seen: HashSet<String> = out
        .iter()
        .map(|s| s.url.trim().trim_end_matches('/').to_lowercase())
        .collect();

    for text_opt in texts {
        let Some(text) = text_opt else { continue };
        for url in extract_urls_from_text(text) {
            let norm = url.trim().trim_end_matches('/').to_lowercase();
            if seen.insert(norm) {
                let platform = detect_platform_from_url(&url).to_string();
                out.push(SocialLink {
                    platform,
                    url,
                    handle: None,
                });
            }
        }
    }

    out
}

/// Parses a Wikipedia URL into `(lang, page_title)`.
pub fn parse_wikipedia_url(raw_url: &str) -> AppResult<(String, String)> {
    let parsed = Url::parse(raw_url.trim())
        .map_err(|e| AppError::BadRequest(format!("Invalid Wikipedia URL: {e}")))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::BadRequest("Missing host in URL".to_string()))?
        .to_lowercase();

    if !host.ends_with(".wikipedia.org") {
        return Err(AppError::BadRequest(
            "URL must be a *.wikipedia.org article link".to_string(),
        ));
    }

    let lang = host.split('.').next().unwrap_or("en").to_string();
    let path = parsed.path();
    let title = if let Some(rest) = path.strip_prefix("/wiki/") {
        rest.trim_end_matches('/').to_string()
    } else if let Some(q_title) = parsed
        .query_pairs()
        .find(|(k, _)| k == "title")
        .map(|(_, v)| v.to_string())
    {
        q_title
    } else {
        return Err(AppError::BadRequest(
            "Could not extract Wikipedia article title from URL".to_string(),
        ));
    };

    if title.is_empty() {
        return Err(AppError::BadRequest("Empty Wikipedia article title".to_string()));
    }

    Ok((lang, title))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PersonClassification {
    Person,
    Uncertain,
    NonPerson,
}

#[derive(Debug, Clone, Serialize)]
pub struct PersonDetectionResult {
    pub classification: PersonClassification,
    pub confidence_signals: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct MediaWikiArticleData {
    pub canonical_url: String,
    pub title: String,
    pub description: Option<String>,
    pub extract: String,
    pub wikibase_item: Option<String>,
    pub categories: Vec<String>,
    pub parsed_html: String,
    pub original_image_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RestSummaryResponse {
    title: Option<String>,
    description: Option<String>,
    extract: Option<String>,
    wikibase_item: Option<String>,
    originalimage: Option<RestImageRef>,
    content_urls: Option<RestContentUrls>,
}

#[derive(Debug, Deserialize)]
struct RestImageRef {
    source: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RestContentUrls {
    desktop: Option<RestDesktopUrl>,
}

#[derive(Debug, Deserialize)]
struct RestDesktopUrl {
    page: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MediaWikiParseEnvelope {
    parse: Option<MediaWikiParseBody>,
}

#[derive(Debug, Deserialize)]
struct MediaWikiParseBody {
    title: Option<String>,
    text: Option<String>,
    categories: Option<Vec<MediaWikiCategory>>,
}

#[derive(Debug, Deserialize)]
struct MediaWikiCategory {
    category: Option<String>,
}

async fn get_with_backoff(client: &reqwest::Client, url: &str) -> AppResult<reqwest::Response> {
    let mut attempt = 0u32;
    let max_attempts = 3u32;

    loop {
        attempt += 1;
        pace_request().await;

        let res = client.get(url).send().await;
        match res {
            Ok(resp) => {
                let status = resp.status();
                if status.is_success() {
                    return Ok(resp);
                }
                if (status.as_u16() == 429 || status.is_server_error()) && attempt < max_attempts {
                    let backoff_ms = 500u64 * (1u64 << (attempt - 1));
                    tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
                    continue;
                }
                return Err(AppError::BadRequest(format!(
                    "MediaWiki API returned HTTP {status}"
                )));
            }
            Err(e) => {
                if attempt < max_attempts {
                    let backoff_ms = 500u64 * (1u64 << (attempt - 1));
                    tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
                    continue;
                }
                return Err(AppError::BadRequest(format!(
                    "MediaWiki API request failed: {e}"
                )));
            }
        }
    }
}

/// Fetches parsed article HTML & metadata via official MediaWiki API + REST summary, with caching.
pub async fn fetch_mediawiki_article(raw_url: &str) -> AppResult<MediaWikiArticleData> {
    let (lang, title) = parse_wikipedia_url(raw_url)?;
    let cache_key = format!("{}:{}", lang, title.to_lowercase());

    {
        let cache = article_cache().lock().await;
        if let Some(entry) = cache.get(&cache_key) {
            if entry.fetched_at.elapsed() < CACHE_TTL {
                return Ok(entry.data.clone());
            }
        }
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| AppError::Internal(e.into()))?;

    let encoded_title = urlencoding_path(&title);
    let rest_url = format!("https://{lang}.wikipedia.org/api/rest_v1/page/summary/{encoded_title}");
    let parse_url = format!(
        "https://{lang}.wikipedia.org/w/api.php?action=parse&page={encoded_title}&prop=text|categories&format=json&formatversion=2&redirects=1"
    );

    let rest_resp = get_with_backoff(&client, &rest_url).await?;
    let rest_bytes = rest_resp
        .bytes()
        .await
        .map_err(|e| AppError::BadRequest(format!("Failed reading MediaWiki REST summary: {e}")))?;
    let summary: RestSummaryResponse = serde_json::from_slice(&rest_bytes)
        .map_err(|e| AppError::BadRequest(format!("Invalid MediaWiki REST summary: {e}")))?;

    let parse_resp = get_with_backoff(&client, &parse_url).await?;
    let parse_bytes = parse_resp
        .bytes()
        .await
        .map_err(|e| AppError::BadRequest(format!("Failed reading MediaWiki parse JSON: {e}")))?;
    let parsed_env: MediaWikiParseEnvelope = serde_json::from_slice(&parse_bytes)
        .map_err(|e| AppError::BadRequest(format!("Invalid MediaWiki parse JSON: {e}")))?;

    let parse_body = parsed_env
        .parse
        .ok_or_else(|| AppError::NotFound("Wikipedia article not found".to_string()))?;

    let categories: Vec<String> = parse_body
        .categories
        .unwrap_or_default()
        .into_iter()
        .filter_map(|c| c.category)
        .collect();

    let canonical_url = summary
        .content_urls
        .and_then(|c| c.desktop)
        .and_then(|d| d.page)
        .unwrap_or_else(|| raw_url.to_string());

    let data = MediaWikiArticleData {
        canonical_url,
        title: parse_body
            .title
            .or(summary.title)
            .unwrap_or_else(|| title.replace('_', " ")),
        description: summary.description,
        extract: summary.extract.unwrap_or_default(),
        wikibase_item: summary.wikibase_item,
        categories,
        parsed_html: parse_body.text.unwrap_or_default(),
        original_image_url: summary.originalimage.and_then(|i| i.source),
    };

    {
        let mut cache = article_cache().lock().await;
        cache.insert(
            cache_key,
            CachedArticle {
                fetched_at: Instant::now(),
                data: data.clone(),
            },
        );
    }

    Ok(data)
}

fn urlencoding_path(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

/// Classifies whether an article is about a person using categories, Wikidata metadata, infoboxes, and heuristics.
pub fn detect_person_article(article: &MediaWikiArticleData) -> PersonDetectionResult {
    let mut score: i32 = 0;
    let mut signals = Vec::new();

    let cat_joined = article.categories.join(" | ").to_lowercase();
    let html_lower = article.parsed_html.to_lowercase();
    let desc_lower = article.description.as_deref().unwrap_or("").to_lowercase();

    // Positive person signals
    if cat_joined.contains("living_people") || cat_joined.contains("births") || cat_joined.contains("deaths") {
        score += 3;
        signals.push("Category: biographical birth/death/living".to_string());
    }
    if html_lower.contains("infobox biography") || html_lower.contains("infobox person") || html_lower.contains("class=\"infobox vcard\"") {
        score += 3;
        signals.push("Infobox: biography/person/vcard".to_string());
    }
    if html_lower.contains("born</th>") || html_lower.contains("occupation</th>") || html_lower.contains("alma mater</th>") {
        score += 2;
        signals.push("Infobox fields: Born/Occupation/Alma mater".to_string());
    }
    if article.wikibase_item.is_some() {
        signals.push(format!("Wikidata: {}", article.wikibase_item.as_deref().unwrap_or("")));
    }
    if desc_lower.contains("actor")
        || desc_lower.contains("actress")
        || desc_lower.contains("politician")
        || desc_lower.contains("singer")
        || desc_lower.contains("author")
        || desc_lower.contains("athlete")
        || desc_lower.contains("scientist")
        || desc_lower.contains("entrepreneur")
    {
        score += 2;
        signals.push("Description: human occupation".to_string());
    }

    // Negative non-person signals
    if cat_joined.contains("disambiguation") || desc_lower.contains("disambiguation") {
        score -= 4;
        signals.push("Non-person signal: disambiguation page".to_string());
    }
    if desc_lower.contains("film")
        || desc_lower.contains("album")
        || desc_lower.contains("company")
        || desc_lower.contains("city")
        || desc_lower.contains("country")
        || desc_lower.contains("organization")
        || desc_lower.contains("software")
    {
        score -= 3;
        signals.push("Non-person signal: non-human entity description".to_string());
    }

    let classification = if score >= 3 {
        PersonClassification::Person
    } else if score >= 1 {
        PersonClassification::Uncertain
    } else {
        PersonClassification::NonPerson
    };

    PersonDetectionResult {
        classification,
        confidence_signals: signals,
    }
}

/// Strips Wikipedia chrome, edit-section controls, citations, navboxes, scripts/styles, and tags,
/// returning clean readable text and extracted Infobox key-value pairs.
pub fn refine_mediawiki_html(html: &str) -> (Vec<(String, String)>, String) {
    let infobox = extract_infobox_fields(html);

    // Cap HTML body before stripping so multi-megabyte articles (e.g. world leaders) refine in milliseconds
    let mut cap = html.len().min(250_000);
    while cap > 0 && !html.is_char_boundary(cap) {
        cap -= 1;
    }
    let bounded_html = &html[..cap];

    // Remove noisy blocks before stripping tags
    let mut cleaned = strip_html_blocks(
        bounded_html,
        &[
            ("<script", "</script>"),
            ("<style", "</style>"),
            ("<noscript", "</noscript>"),
            ("<form", "</form>"),
        ],
    );

    // Remove edit-section spans, citation superscripts, infobox (already extracted), and navboxes/references
    for class_marker in [
        "infobox",
        "mw-editsection",
        "reference",
        "reflist",
        "navbox",
        "vertical-navbox",
        "ambox",
        "hatnote",
        "catlinks",
        "portalbox",
    ] {
        cleaned = strip_elements_with_class(&cleaned, class_marker);
    }

    let plain = html_to_clean_text(&cleaned);
    (infobox, plain)
}

fn strip_html_blocks(input: &str, pairs: &[(&str, &str)]) -> String {
    let mut current = input.to_string();
    for (open, close) in pairs {
        let mut search_from = 0usize;
        let mut guard = 0usize;
        while guard < 200 {
            guard += 1;
            let Some(rel_start) = current[search_from..].find(open) else { break };
            let start = search_from + rel_start;
            if let Some(rel_end) = current[start..].find(close) {
                let end = start + rel_end + close.len();
                current.replace_range(start..end, " ");
                search_from = start + 1;
            } else {
                break;
            }
        }
    }
    current
}

fn strip_elements_with_class(input: &str, class_name: &str) -> String {
    let mut out = input.to_string();
    let mut search_from = 0usize;
    let mut guard = 0usize;
    while guard < 400 && search_from < out.len() {
        guard += 1;
        let Some(rel_pos) = out[search_from..].find(class_name) else { break };
        let pos = search_from + rel_pos;
        let Some(tag_start) = out[..pos].rfind('<') else {
            search_from = pos + class_name.len();
            continue;
        };
        let Some(rel_hdr_end) = out[tag_start..].find('>') else {
            break;
        };
        let hdr_end = tag_start + rel_hdr_end;
        let tag_name = out[tag_start + 1..hdr_end]
            .split_whitespace()
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(tag_name.as_str(), "span" | "sup" | "div" | "table" | "ol" | "ul") {
            search_from = hdr_end + 1;
            continue;
        }
        let close_tag = format!("</{tag_name}>");
        if let Some(rel_close) = out[hdr_end..].find(&close_tag) {
            let end = hdr_end + rel_close + close_tag.len();
            out.replace_range(tag_start..end, " ");
            search_from = tag_start + 1;
        } else {
            search_from = hdr_end + 1;
        }
    }
    out
}

fn html_to_clean_text(html: &str) -> String {
    let mut text = String::with_capacity(html.len() / 3);
    let mut in_tag = false;
    let mut tag_buf = String::new();

    for ch in html.chars() {
        if ch == '<' {
            in_tag = true;
            tag_buf.clear();
        } else if ch == '>' && in_tag {
            in_tag = false;
            let t = tag_buf.trim().to_lowercase();
            let tag_name = t.split_whitespace().next().unwrap_or("");
            if matches!(tag_name, "h2" | "h3") {
                text.push_str("\n## ");
            } else if tag_name == "li" {
                text.push_str("\n• ");
            } else if matches!(tag_name, "p" | "/p" | "br" | "/h2" | "/h3" | "/li" | "/tr") {
                text.push('\n');
            }
        } else if in_tag {
            tag_buf.push(ch);
        } else {
            text.push(ch);
        }
    }

    let decoded = decode_basic_entities(&text);
    let mut lines = Vec::new();
    let mut skip_section = false;
    for line in decoded.lines() {
        let trimmed = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if trimmed.is_empty() || trimmed == "^" || trimmed == "•" {
            continue;
        }
        if let Some(heading) = trimmed.strip_prefix("## ") {
            let hl = heading.trim().to_lowercase();
            if matches!(
                hl.as_str(),
                "references" | "external links" | "see also" | "notes" | "further reading" | "bibliography"
            ) {
                skip_section = true;
                continue;
            }
            skip_section = false;
        }
        if skip_section {
            continue;
        }
        lines.push(trimmed);
    }

    let joined = lines.join("\n");
    if joined.len() > 7500 {
        let mut end = 7500;
        while end > 0 && !joined.is_char_boundary(end) {
            end -= 1;
        }
        format!("{}…", &joined[..end])
    } else {
        joined
    }
}

fn decode_basic_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .replace("&#160;", " ")
}

fn extract_infobox_fields(html: &str) -> Vec<(String, String)> {
    let mut fields = Vec::new();
    let Some(ib_start) = html.to_lowercase().find("infobox") else {
        return fields;
    };
    let table_slice = &html[ib_start..html.len().min(ib_start + 35_000)];
    let end_pos = table_slice.to_lowercase().find("</table>").unwrap_or(table_slice.len());
    let ib_html = &table_slice[..end_pos];

    for row in ib_html.split("<tr") {
        let Some(th_start) = row.find("<th") else { continue };
        let Some(th_gt) = row[th_start..].find('>') else { continue };
        let Some(th_end) = row[th_start + th_gt..].find("</th>") else { continue };
        let key = html_to_clean_text(&row[th_start + th_gt + 1..th_start + th_gt + th_end])
            .replace('\n', " ");

        let Some(td_start) = row.find("<td") else { continue };
        let Some(td_gt) = row[td_start..].find('>') else { continue };
        let Some(td_end) = row[td_start + td_gt..].find("</td>") else { continue };
        let val = html_to_clean_text(&row[td_start + td_gt + 1..td_start + td_gt + td_end])
            .replace('\n', ", ");

        let k = key.trim().to_string();
        let v = val.trim().to_string();
        if !k.is_empty() && !v.is_empty() && k.len() <= 40 && v.len() <= 300 {
            fields.push((k, v));
        }
    }

    fields
}

fn canonical_wiki_image_key(url: &str) -> String {
    let lower = url.to_lowercase();
    let without_query = lower.split('?').next().unwrap_or(&lower);
    let last_seg = without_query.split('/').last().unwrap_or(without_query);
    if let Some(px_pos) = last_seg.find("px-") {
        if last_seg[..px_pos].chars().all(|c| c.is_ascii_digit()) {
            return last_seg[px_pos + 3..].to_string();
        }
    }
    last_seg.to_string()
}

fn thumb_width_score(url: &str) -> u32 {
    let lower = url.to_lowercase();
    let last_seg = lower.split('/').last().unwrap_or(&lower);
    if let Some(px_pos) = last_seg.find("px-") {
        if let Ok(px) = last_seg[..px_pos].parse::<u32>() {
            return px;
        }
    }
    10_000
}

fn normalize_valid_wiki_image(raw: &str) -> Option<String> {
    let normalized = if raw.starts_with("//") {
        format!("https:{raw}")
    } else if raw.starts_with("http://") || raw.starts_with("https://") {
        raw.to_string()
    } else {
        return None;
    };

    let lower = normalized.to_lowercase();
    if !(lower.contains(".jpg") || lower.contains(".jpeg") || lower.contains(".png") || lower.contains(".webp")) {
        return None;
    }
    if lower.contains(".svg")
        || lower.contains("commons-logo")
        || lower.contains("wikipedia-logo")
        || lower.contains("poweredby")
        || lower.contains("ambox")
        || lower.contains("flag_of_")
        || lower.contains("padlock")
        || lower.contains("oojs_ui")
        || lower.contains("symbol_")
        || lower.contains("signature")
        || lower.contains("autograph")
        || lower.contains("locator_map")
    {
        return None;
    }

    if thumb_width_score(&normalized) <= 80 {
        return None;
    }

    Some(normalized)
}

fn consider_wiki_image(
    best_by_key: &mut HashMap<String, (u32, usize, String)>,
    order_counter: &mut usize,
    raw: &str,
) {
    if let Some(norm) = normalize_valid_wiki_image(raw) {
        let key = canonical_wiki_image_key(&norm);
        let score = thumb_width_score(&norm);
        match best_by_key.get_mut(&key) {
            Some(entry) => {
                if score > entry.0 {
                    entry.0 = score;
                    entry.2 = norm;
                }
            }
            None => {
                best_by_key.insert(key, (score, *order_counter, norm));
                *order_counter += 1;
            }
        }
    }
}

/// Extracts unique, highest-resolution Wikimedia image URLs from parsed article HTML + REST originalimage.
pub fn extract_wikimedia_image_urls(html: &str, original_image: Option<&str>) -> Vec<String> {
    let mut best_by_key: HashMap<String, (u32, usize, String)> = HashMap::new();
    let mut order_counter = 0usize;

    if let Some(orig) = original_image {
        consider_wiki_image(&mut best_by_key, &mut order_counter, orig);
    }

    let mut rest = html;
    while let Some(idx) = rest.find("upload.wikimedia.org/") {
        let start = rest[..idx]
            .rfind(|c: char| c == '"' || c == '\'' || c == ' ' || c == '(' || c == ',')
            .map(|p| p + 1)
            .unwrap_or(idx);
        let after = &rest[start..];
        let end = after
            .find(|c: char| c == '"' || c == '\'' || c == ' ' || c == '>' || c == ')' || c == ',')
            .unwrap_or(after.len().min(400));
        consider_wiki_image(&mut best_by_key, &mut order_counter, &after[..end]);

        rest = &rest[idx + 20..];
        if best_by_key.len() >= 40 {
            break;
        }
    }

    let mut items: Vec<(usize, String)> = best_by_key
        .into_values()
        .map(|(_, order, url)| (order, url))
        .collect();
    items.sort_by_key(|(order, _)| *order);
    items.into_iter().take(25).map(|(_, url)| url).collect()
}

#[derive(Debug, Serialize)]
pub struct WikipediaImportReport {
    pub title: String,
    pub canonical_url: String,
    pub detection: PersonDetectionResult,
    pub imported: bool,
    pub infobox_fields_count: usize,
    pub faces_added: usize,
}

fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0f32;
    let mut na = 0.0f32;
    let mut nb = 0.0f32;
    for (x, y) in a.iter().zip(b.iter()) {
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    let denom = na.sqrt() * nb.sqrt();
    if denom > 0.0 { (dot / denom).clamp(-1.0, 1.0) } else { 0.0 }
}

async fn load_profile_embeddings(state: &AppState, user_id: Uuid, person_id: Uuid) -> Vec<Vec<f32>> {
    let Ok(existing_faces) = state.pg.list_faces_for_person(person_id, user_id, 20, 0).await else {
        return Vec::new();
    };
    let point_ids: Vec<Uuid> = existing_faces.iter().map(|f| f.qdrant_point_id).collect();
    if point_ids.is_empty() {
        return Vec::new();
    }
    match state.qdrant.get_vectors_by_ids(&point_ids).await {
        Ok(map) => map.into_values().collect(),
        Err(_) => Vec::new(),
    }
}

fn select_matching_faces(
    faces: Vec<ExtractedFace>,
    profile_embeddings: &mut Vec<Vec<f32>>,
    match_threshold: f32,
) -> Vec<(ExtractedFace, Option<f32>)> {
    if faces.is_empty() {
        return Vec::new();
    }
    if profile_embeddings.is_empty() {
        // No reference face on profile yet: only bootstrap from a solo portrait
        if faces.len() == 1 {
            let f = faces.into_iter().next().unwrap();
            profile_embeddings.push(f.embedding.clone());
            return vec![(f, None)];
        }
        // Group photo with no reference face yet -> skip so we don't attach the wrong person
        return Vec::new();
    }

    let mut matched = Vec::new();
    for f in faces {
        let best_sim = profile_embeddings
            .iter()
            .map(|ref_emb| cosine_similarity(&f.embedding, ref_emb))
            .fold(0.0f32, f32::max);
        if best_sim >= match_threshold {
            matched.push((f, Some(best_sim)));
        }
    }
    matched
}

/// Fetches a Wikipedia article via MediaWiki API, detects if it's a person, refines HTML,
/// populates structured profile fields (`name`, `about`, `occupation`, `location`, `bio`, `tags`, `social_links`),
/// and extracts faces from article photos into Appearances.
pub async fn import_wikipedia_into_person(
    state: &AppState,
    user_id: Uuid,
    person_id: Uuid,
    raw_url: &str,
    force: bool,
) -> AppResult<WikipediaImportReport> {
    let existing = state
        .pg
        .get_person(person_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    let article = fetch_mediawiki_article(raw_url).await?;
    let detection = detect_person_article(&article);

    if !force && !matches!(detection.classification, PersonClassification::Person) {
        return Ok(WikipediaImportReport {
            title: article.title,
            canonical_url: article.canonical_url,
            detection,
            imported: false,
            infobox_fields_count: 0,
            faces_added: 0,
        });
    }

    let (infobox, refined_text) = refine_mediawiki_html(&article.parsed_html);
    let infobox_fields_count = infobox.len();

    let find_ib = |keys: &[&str]| -> Option<String> {
        infobox
            .iter()
            .find(|(k, _)| {
                let kl = k.to_lowercase();
                keys.iter().any(|target| kl.contains(target))
            })
            .map(|(_, v)| v.clone())
    };

    let occupation = find_ib(&["occupation", "profession", "office", "known for"])
        .or_else(|| article.description.clone());
    let location = find_ib(&["born", "nationality", "citizenship", "residence", "birthplace"]);

    let mut bio_parts = Vec::new();
    if !infobox.is_empty() {
        bio_parts.push("=== STRUCTURED PROFILE FACTS ===".to_string());
        for (k, v) in &infobox {
            bio_parts.push(format!("{k}: {v}"));
        }
        bio_parts.push(String::new());
    }
    if !refined_text.is_empty() {
        bio_parts.push("=== ARTICLE SUMMARY & BIOGRAPHY ===".to_string());
        bio_parts.push(refined_text);
    }
    let structured_bio = bio_parts.join("\n");

    let mut tag_set: HashSet<String> = existing.tags.into_iter().collect();
    tag_set.insert("wikipedia".to_string());
    for cat in article.categories.iter().take(6) {
        let clean_cat = cat.replace('_', " ").trim().to_string();
        if !clean_cat.is_empty() && clean_cat.len() <= 36 {
            tag_set.insert(clean_cat);
        }
    }
    let mut tags: Vec<String> = tag_set.into_iter().collect();
    tags.sort();

    let base_links: Vec<SocialLink> = serde_json::from_str(&existing.social_links).unwrap_or_default();
    let merged_links = merge_extracted_urls(
        base_links,
        &[Some(&article.canonical_url), Some(&structured_bio)],
    );
    let social_links_json = serde_json::to_string(&merged_links)
        .map_err(|e| AppError::Internal(e.into()))?;

    let existing_name_empty = existing
        .name
        .as_deref()
        .map(|s| s.trim().is_empty())
        .unwrap_or(true);
    let safe_name = if existing_name_empty {
        Some(article.title.as_str())
    } else {
        existing.name.as_deref()
    };
    let merged_bio_owned = match existing.bio.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(prev) => {
            if prev.contains("=== STRUCTURED PROFILE FACTS ===") || prev.contains("[INDIA_MASTER]") || prev.contains("[CJP_99]") {
                prev.to_string()
            } else {
                format!("{prev}\n\n{structured_bio}")
            }
        }
        None => structured_bio.clone(),
    };
    let safe_about = existing
        .about
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(Some(article.extract.as_str()));
    let safe_location = existing
        .location
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(location.as_deref());
    let safe_occupation = existing
        .occupation
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(occupation.as_deref());

    state
        .pg
        .update_person_details(
            person_id,
            user_id,
            safe_name,
            Some(&merged_bio_owned),
            safe_about,
            safe_location,
            safe_occupation,
            Some(&tags),
            Some(&social_links_json),
        )
        .await?;

    // Download Wikimedia article photos and save detected faces into Appearances
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| AppError::Internal(e.into()))?;

    let img_urls = extract_wikimedia_image_urls(
        &article.parsed_html,
        article.original_image_url.as_deref(),
    );

    let _permit = wiki_import_semaphore()
        .acquire()
        .await
        .map_err(|e| AppError::Internal(e.into()))?;

    let match_threshold = state.settings.read().await.face_match_threshold;
    let mut profile_embeddings = load_profile_embeddings(&state, user_id, person_id).await;

    let mut faces_added = 0usize;
    for img_url in img_urls.into_iter().take(6) {
        pace_request().await;
        let Ok(img_resp) = client.get(&img_url).send().await else {
            continue;
        };
        if !img_resp.status().is_success() {
            continue;
        }
        let Ok(img_bytes) = img_resp.bytes().await else {
            continue;
        };
        if img_bytes.is_empty() || img_bytes.len() > 8 * 1024 * 1024 {
            continue;
        }

        let ml = Arc::clone(&state.ml);
        let raw_vec = img_bytes.to_vec();
        let detected = tokio::task::spawn_blocking(move || -> AppResult<Vec<ExtractedFace>> {
            let img = load_oriented_image(&raw_vec)?;
            let cfg = DetectConfig {
                conf_threshold: 0.35,
                nms_threshold: 0.45,
                min_face_size: 10,
            };
            let mut found = ml.process_image_with_config(&img, Some(&cfg))?;
            if found.is_empty() {
                let relaxed = DetectConfig {
                    conf_threshold: 0.25,
                    nms_threshold: 0.45,
                    min_face_size: 8,
                };
                found = ml.process_image_with_config(&img, Some(&relaxed))?;
            }
            Ok(found)
        })
        .await;

        let Ok(Ok(faces)) = detected else {
            continue;
        };
        let matching_faces = select_matching_faces(faces, &mut profile_embeddings, match_threshold);
        if matching_faces.is_empty() {
            continue;
        }

        let media_id = Uuid::new_v4();
        let raw_key = state
            .storage
            .save_raw_media(user_id, media_id, "jpg", &img_bytes)
            .await?;

        let media_name = img_url
            .split('/')
            .last()
            .unwrap_or("wikimedia_photo.jpg")
            .chars()
            .take(80)
            .collect::<String>();

        let media = state
            .pg
            .create_completed_media(
                user_id,
                "image",
                &media_name,
                "image/jpeg",
                &raw_key,
                matching_faces.len() as i32,
            )
            .await?;

        for (face, sim) in matching_faces {
            let face_id = Uuid::new_v4();
            let qdrant_point_id = Uuid::new_v4();
            let crop_key = state
                .storage
                .save_face_crop(user_id, person_id, face_id, &face.crop_jpeg)
                .await?;

            state
                .qdrant
                .upsert_face(qdrant_point_id, user_id, person_id, media.id, face.embedding)
                .await?;

            state
                .pg
                .insert_face(
                    user_id,
                    person_id,
                    media.id,
                    qdrant_point_id,
                    &crop_key,
                    face.bbox,
                    face.confidence,
                    sim,
                    None,
                    None,
                    face.quality_score,
                    state.ml.model_version(),
                )
                .await?;

            faces_added += 1;
        }
    }

    let _ = sqlx::query(
        "UPDATE persons SET wiki_sync_status = 'synced', wiki_synced_at = NOW(), wiki_sync_error = NULL WHERE id = $1 AND user_id = $2",
    )
    .bind(person_id)
    .bind(user_id)
    .execute(state.pg.pool())
    .await;

    Ok(WikipediaImportReport {
        title: article.title,
        canonical_url: article.canonical_url,
        detection,
        imported: true,
        infobox_fields_count,
        faces_added,
    })
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct WikiSyncRunnerState {
    pub running: bool,
    pub paused: bool,
    pub stop_requested: bool,
    pub current_person_id: Option<Uuid>,
    pub current_person_name: Option<String>,
    pub processed_this_run: usize,
    pub synced_this_run: usize,
    pub failed_this_run: usize,
    pub last_message: Option<String>,
}

static WIKI_SYNC_RUNNER: OnceLock<Mutex<WikiSyncRunnerState>> = OnceLock::new();

fn wiki_sync_runner() -> &'static Mutex<WikiSyncRunnerState> {
    WIKI_SYNC_RUNNER.get_or_init(|| Mutex::new(WikiSyncRunnerState::default()))
}

async fn search_wikipedia_url_by_name(name: &str) -> Option<String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent(USER_AGENT)
        .build()
        .ok()?;
    let mut search_url = Url::parse("https://en.wikipedia.org/w/api.php").ok()?;
    search_url
        .query_pairs_mut()
        .append_pair("action", "query")
        .append_pair("list", "search")
        .append_pair("srsearch", name)
        .append_pair("srlimit", "1")
        .append_pair("format", "json");

    let resp = client.get(search_url).send().await.ok()?;
    let txt = resp.text().await.ok()?;
    let val: Value = serde_json::from_str(&txt).ok()?;
    let title = val["query"]["search"]
        .as_array()?
        .first()?["title"]
        .as_str()?;
    Some(format!(
        "https://en.wikipedia.org/wiki/{}",
        title.replace(' ', "_")
    ))
}

/// GET /api/v1/wiki-sync/status
pub async fn get_wiki_sync_status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    #[derive(Debug, Serialize, sqlx::FromRow)]
    struct WikiSyncCounts {
        total: i64,
        synced: i64,
        pending: i64,
        failed: i64,
        skipped: i64,
    }

    let counts = sqlx::query_as::<_, WikiSyncCounts>(
        r#"
        SELECT
            COUNT(*)::BIGINT AS total,
            COUNT(*) FILTER (WHERE wiki_sync_status = 'synced')::BIGINT AS synced,
            COUNT(*) FILTER (WHERE wiki_sync_status = 'pending')::BIGINT AS pending,
            COUNT(*) FILTER (WHERE wiki_sync_status = 'failed')::BIGINT AS failed,
            COUNT(*) FILTER (WHERE wiki_sync_status = 'skipped')::BIGINT AS skipped
        FROM persons
        WHERE user_id = $1 AND linked_to_person_id IS NULL
        "#,
    )
    .bind(user_id)
    .fetch_one(state.pg.pool())
    .await?;

    #[derive(Debug, Serialize, sqlx::FromRow)]
    struct WikiSyncPersonItem {
        id: Uuid,
        name: Option<String>,
        occupation: Option<String>,
        wiki_sync_status: String,
        wiki_sync_error: Option<String>,
        wiki_synced_at: Option<chrono::DateTime<chrono::Utc>>,
    }

    let pending_list = sqlx::query_as::<_, WikiSyncPersonItem>(
        r#"
        SELECT id, name, occupation, wiki_sync_status, wiki_sync_error, wiki_synced_at
        FROM persons
        WHERE user_id = $1 AND linked_to_person_id IS NULL AND wiki_sync_status = 'pending'
        ORDER BY created_at ASC, id ASC
        LIMIT 30
        "#,
    )
    .bind(user_id)
    .fetch_all(state.pg.pool())
    .await?;

    let recent_list = sqlx::query_as::<_, WikiSyncPersonItem>(
        r#"
        SELECT id, name, occupation, wiki_sync_status, wiki_sync_error, wiki_synced_at
        FROM persons
        WHERE user_id = $1 AND linked_to_person_id IS NULL AND wiki_sync_status != 'pending'
        ORDER BY wiki_synced_at DESC NULLS LAST, updated_at DESC
        LIMIT 30
        "#,
    )
    .bind(user_id)
    .fetch_all(state.pg.pool())
    .await?;

    let runner = wiki_sync_runner().lock().await.clone();

    Ok(Json(json!({
        "counts": counts,
        "runner": runner,
        "pending_persons": pending_list,
        "recent_persons": recent_list
    })))
}

/// POST /api/v1/wiki-sync/start
/// Starts or resumes background Wikipedia syncing strictly from the next 'pending' person.
pub async fn start_wiki_sync(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;

    {
        let mut r = wiki_sync_runner().lock().await;
        if r.running {
            if r.paused {
                r.paused = false;
                r.last_message = Some("Resumed bulk Wikipedia sync".to_string());
            }
            return Ok(Json(json!({ "runner": r.clone() })));
        }
        *r = WikiSyncRunnerState {
            running: true,
            paused: false,
            stop_requested: false,
            current_person_id: None,
            current_person_name: None,
            processed_this_run: 0,
            synced_this_run: 0,
            failed_this_run: 0,
            last_message: Some("Starting pending Wikipedia sync...".to_string()),
        };
    }

    let state_bg = state.clone();
    tokio::spawn(async move {
        loop {
            // Check stop / pause flags
            {
                let mut r = wiki_sync_runner().lock().await;
                if r.stop_requested {
                    r.running = false;
                    r.paused = false;
                    r.current_person_id = None;
                    r.current_person_name = None;
                    r.last_message = Some("Stopped by user (progress saved in database)".to_string());
                    break;
                }
                if r.paused {
                    drop(r);
                    tokio::time::sleep(Duration::from_millis(350)).await;
                    continue;
                }
            }

            #[derive(sqlx::FromRow)]
            struct NextPendingPerson {
                id: Uuid,
                name: Option<String>,
                social_links: String,
            }

            let next = sqlx::query_as::<_, NextPendingPerson>(
                r#"
                SELECT id, name, social_links
                FROM persons
                WHERE user_id = $1 AND linked_to_person_id IS NULL AND wiki_sync_status = 'pending'
                ORDER BY created_at ASC, id ASC
                LIMIT 1
                "#,
            )
            .bind(user_id)
            .fetch_optional(state_bg.pg.pool())
            .await;

            let Ok(Some(person)) = next else {
                let mut r = wiki_sync_runner().lock().await;
                r.running = false;
                r.paused = false;
                r.current_person_id = None;
                r.current_person_name = None;
                r.last_message = Some("All pending persons completed".to_string());
                break;
            };

            {
                let mut r = wiki_sync_runner().lock().await;
                r.current_person_id = Some(person.id);
                r.current_person_name = person.name.clone();
            }

            // Find Wikipedia URL from social_links or search by name
            let existing_links: Vec<SocialLink> =
                serde_json::from_str(&person.social_links).unwrap_or_default();
            let existing_wiki_url = existing_links
                .iter()
                .find(|l| l.url.to_lowercase().contains("wikipedia.org/wiki/"))
                .map(|l| l.url.clone());

            let target_url = match existing_wiki_url {
                Some(u) => Some(u),
                None => match person.name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    Some(n) => search_wikipedia_url_by_name(n).await,
                    None => None,
                },
            };

            let Some(wiki_url) = target_url else {
                let _ = sqlx::query(
                    "UPDATE persons SET wiki_sync_status = 'skipped', wiki_synced_at = NOW(), wiki_sync_error = 'No Wikipedia article found' WHERE id = $1 AND user_id = $2",
                )
                .bind(person.id)
                .bind(user_id)
                .execute(state_bg.pg.pool())
                .await;

                let mut r = wiki_sync_runner().lock().await;
                r.processed_this_run += 1;
                continue;
            };

            match import_wikipedia_into_person(&state_bg, user_id, person.id, &wiki_url, true).await
            {
                Ok(_) => {
                    let _ = sqlx::query(
                        "UPDATE persons SET wiki_sync_status = 'synced', wiki_synced_at = NOW(), wiki_sync_error = NULL WHERE id = $1 AND user_id = $2",
                    )
                    .bind(person.id)
                    .bind(user_id)
                    .execute(state_bg.pg.pool())
                    .await;

                    let mut r = wiki_sync_runner().lock().await;
                    r.processed_this_run += 1;
                    r.synced_this_run += 1;
                }
                Err(e) => {
                    let _ = sqlx::query(
                        "UPDATE persons SET wiki_sync_status = 'failed', wiki_synced_at = NOW(), wiki_sync_error = $3 WHERE id = $1 AND user_id = $2",
                    )
                    .bind(person.id)
                    .bind(user_id)
                    .bind(e.to_string())
                    .execute(state_bg.pg.pool())
                    .await;

                    let mut r = wiki_sync_runner().lock().await;
                    r.processed_this_run += 1;
                    r.failed_this_run += 1;
                }
            }
        }
    });

    let runner = wiki_sync_runner().lock().await.clone();
    Ok(Json(json!({ "runner": runner })))
}

/// POST /api/v1/wiki-sync/pause
pub async fn pause_wiki_sync(State(_state): State<AppState>) -> AppResult<Json<Value>> {
    let mut r = wiki_sync_runner().lock().await;
    if r.running {
        r.paused = !r.paused;
        r.last_message = Some(if r.paused {
            "Paused bulk Wikipedia sync".to_string()
        } else {
            "Resumed bulk Wikipedia sync".to_string()
        });
    }
    Ok(Json(json!({ "runner": r.clone() })))
}

/// POST /api/v1/wiki-sync/stop
pub async fn stop_wiki_sync(State(_state): State<AppState>) -> AppResult<Json<Value>> {
    let mut r = wiki_sync_runner().lock().await;
    if r.running {
        r.stop_requested = true;
        r.paused = false;
        r.last_message = Some("Stopping after current person...".to_string());
    }
    Ok(Json(json!({ "runner": r.clone() })))
}

/// POST /api/v1/wiki-sync/retry-failed
pub async fn retry_failed_wiki_sync(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let reset_count = sqlx::query(
        "UPDATE persons SET wiki_sync_status = 'pending', wiki_sync_error = NULL WHERE user_id = $1 AND wiki_sync_status IN ('failed', 'skipped')",
    )
    .bind(user_id)
    .execute(state.pg.pool())
    .await?
    .rows_affected();

    Ok(Json(json!({ "reset_count": reset_count })))
}

#[derive(Debug, Deserialize)]
pub struct WebSearchBody {
    pub query: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ApplyWebLinkItem {
    pub platform: String,
    pub url: String,
}

#[derive(Debug, Deserialize)]
pub struct ApplyWebSearchBody {
    pub apply_name: Option<String>,
    pub apply_bio: Option<String>,
    pub apply_about: Option<String>,
    pub apply_location: Option<String>,
    pub apply_occupation: Option<String>,
    pub apply_links: Option<Vec<ApplyWebLinkItem>>,
    pub image_urls: Option<Vec<String>>,
}

/// POST /api/v1/persons/:id/web-search
/// Searches Wikipedia, Wikimedia Commons, and Web Instant Answer APIs for info & candidate photos
/// about the chosen person profile, without modifying the profile yet.
pub async fn web_search_for_person(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(person_id): AxumPath<Uuid>,
    Json(body): Json<WebSearchBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let person = state
        .pg
        .get_resolved_person(person_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    let raw_query = body
        .query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| person.name.clone())
        .ok_or_else(|| AppError::BadRequest("Provide a search query or set a person name first".to_string()))?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| AppError::Internal(e.into()))?;

    let mut wiki_data: Option<Value> = None;
    let mut candidate_images: Vec<Value> = Vec::new();
    let mut seen_img_urls: HashSet<String> = HashSet::new();

    // 1. Wikipedia Search API -> top matching article
    if let Ok(mut search_url) = Url::parse("https://en.wikipedia.org/w/api.php") {
        search_url
            .query_pairs_mut()
            .append_pair("action", "query")
            .append_pair("list", "search")
            .append_pair("srsearch", &raw_query)
            .append_pair("srlimit", "3")
            .append_pair("format", "json");

        if let Ok(resp) = client.get(search_url).send().await {
            if let Ok(txt) = resp.text().await {
                if let Ok(json_val) = serde_json::from_str::<Value>(&txt) {
                    if let Some(first_title) = json_val["query"]["search"]
                    .as_array()
                    .and_then(|arr| arr.first())
                    .and_then(|item| item["title"].as_str())
                {
                    let wiki_url = format!(
                        "https://en.wikipedia.org/wiki/{}",
                        first_title.replace(' ', "_")
                    );
                    if let Ok(article) = fetch_mediawiki_article(&wiki_url).await {
                        let infobox = extract_infobox_fields(&article.parsed_html);
                        let facts: Vec<Value> = infobox
                            .iter()
                            .take(20)
                            .map(|(k, v)| json!({ "key": k, "value": v }))
                            .collect();

                        let occupation = infobox
                            .iter()
                            .find(|(k, _)| {
                                let kl = k.to_lowercase();
                                kl.contains("occupation") || kl.contains("profession") || kl.contains("office")
                            })
                            .map(|(_, v)| v.clone())
                            .or_else(|| article.description.clone());

                        let location = infobox
                            .iter()
                            .find(|(k, _)| {
                                let kl = k.to_lowercase();
                                kl.contains("born") || kl.contains("residence") || kl.contains("nationality")
                            })
                            .map(|(_, v)| v.clone());

                        let imgs = extract_wikimedia_image_urls(
                            &article.parsed_html,
                            article.original_image_url.as_deref(),
                        );
                        for u in &imgs {
                            if seen_img_urls.insert(u.clone()) {
                                candidate_images.push(json!({
                                    "url": u,
                                    "source": "wikipedia",
                                    "title": article.title
                                }));
                            }
                        }

                        wiki_data = Some(json!({
                            "found": true,
                            "title": article.title,
                            "url": article.canonical_url,
                            "extract": article.extract,
                            "occupation": occupation,
                            "location": location,
                            "facts": facts,
                            "infobox_bio": infobox.iter().map(|(k, v)| format!("{k}: {v}")).collect::<Vec<_>>().join("\n")
                        }));
                    }
                    }
                }
            }
        }
    }

    // 2. Wikimedia Commons image search for extra photos
    if let Ok(mut commons_url) = Url::parse("https://commons.wikimedia.org/w/api.php") {
        commons_url
            .query_pairs_mut()
            .append_pair("action", "query")
            .append_pair("generator", "search")
            .append_pair("gsrnamespace", "6")
            .append_pair("gsrsearch", &raw_query)
            .append_pair("gsrlimit", "12")
            .append_pair("prop", "imageinfo")
            .append_pair("iiprop", "url|mime")
            .append_pair("format", "json");

        if let Ok(resp) = client.get(commons_url).send().await {
            if let Ok(txt) = resp.text().await {
                if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                    if let Some(pages) = val["query"]["pages"].as_object() {
                    for page in pages.values() {
                        let title = page["title"].as_str().unwrap_or("Wikimedia Commons");
                        if let Some(info) = page["imageinfo"].as_array().and_then(|a| a.first()) {
                            let mime = info["mime"].as_str().unwrap_or("");
                            if let Some(u) = info["url"].as_str() {
                                if (mime == "image/jpeg" || mime == "image/png" || u.ends_with(".jpg") || u.ends_with(".jpeg") || u.ends_with(".png"))
                                    && seen_img_urls.insert(u.to_string())
                                {
                                    candidate_images.push(json!({
                                        "url": u,
                                        "source": "commons",
                                        "title": title.strip_prefix("File:").unwrap_or(title)
                                    }));
                                }
                            }
                        }
                    }
                    }
                }
            }
        }
    }

    // 3. DuckDuckGo Instant Answer API for web summary & links
    let mut web_info = json!({
        "abstract": null,
        "abstract_url": null,
        "related_links": []
    });
    if let Ok(mut ddg_url) = Url::parse("https://api.duckduckgo.com/") {
        ddg_url
            .query_pairs_mut()
            .append_pair("q", &raw_query)
            .append_pair("format", "json")
            .append_pair("no_html", "1")
            .append_pair("skip_disambig", "1");

        if let Ok(resp) = client.get(ddg_url).send().await {
            if let Ok(txt) = resp.text().await {
                if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                    let abs_text = val["AbstractText"].as_str().filter(|s| !s.is_empty());
                let abs_url = val["AbstractURL"].as_str().filter(|s| !s.is_empty());
                let mut rel = Vec::new();
                if let Some(arr) = val["RelatedTopics"].as_array() {
                    for item in arr.iter().take(6) {
                        if let (Some(txt), Some(u)) = (item["Text"].as_str(), item["FirstURL"].as_str()) {
                            rel.push(json!({ "title": txt, "url": u }));
                        }
                    }
                }
                web_info = json!({
                    "abstract": abs_text,
                    "abstract_url": abs_url,
                    "related_links": rel
                });
                }
            }
        }
    }

    let mut google_search_url = Url::parse("https://www.google.com/search").unwrap();
    google_search_url.query_pairs_mut().append_pair("q", &raw_query);
    let mut google_images_url = Url::parse("https://www.google.com/search").unwrap();
    google_images_url
        .query_pairs_mut()
        .append_pair("tbm", "isch")
        .append_pair("q", &raw_query);

    candidate_images.truncate(24);

    Ok(Json(json!({
        "query": raw_query,
        "wikipedia": wiki_data,
        "web_info": web_info,
        "candidate_images": candidate_images,
        "google_search_url": google_search_url.to_string(),
        "google_images_url": google_images_url.to_string()
    })))
}

/// POST /api/v1/persons/:id/web-apply
/// Applies user-selected text fields, links, and candidate photos (scanning faces & indexing into Appearances).
pub async fn apply_web_search_to_person(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(person_id): AxumPath<Uuid>,
    Json(body): Json<ApplyWebSearchBody>,
) -> AppResult<Json<Value>> {
    let user_id = resolve_user(&headers, &state.pg).await?;
    let existing = state
        .pg
        .get_resolved_person(person_id, user_id)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("Person {person_id} not found")))?;

    // Merge links if user selected any
    let existing_links: Vec<SocialLink> = serde_json::from_str(&existing.social_links).unwrap_or_default();
    let mut merged_links = existing_links;
    if let Some(new_links) = body.apply_links {
        for nl in new_links {
            let u = nl.url.trim().to_string();
            if u.is_empty() {
                continue;
            }
            if !merged_links.iter().any(|l| l.url.eq_ignore_ascii_case(&u)) {
                merged_links.push(SocialLink {
                    platform: nl.platform,
                    url: u,
                    handle: None,
                });
            }
        }
    }
    let social_links_json = serde_json::to_string(&merged_links)
        .map_err(|e| AppError::Internal(e.into()))?;

    let name_opt = body.apply_name.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let bio_opt = body.apply_bio.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let about_opt = body.apply_about.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let loc_opt = body.apply_location.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let occ_opt = body.apply_occupation.as_deref().map(str::trim).filter(|s| !s.is_empty());

    state
        .pg
        .update_person_details(
            existing.id,
            user_id,
            name_opt,
            bio_opt,
            about_opt,
            loc_opt,
            occ_opt,
            None,
            Some(&social_links_json),
        )
        .await?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| AppError::Internal(e.into()))?;

    let match_threshold = state.settings.read().await.face_match_threshold;
    let mut profile_embeddings = load_profile_embeddings(&state, user_id, existing.id).await;

    let mut faces_added = 0usize;
    let mut image_results = Vec::new();

    if let Some(urls) = body.image_urls {
        for img_url in urls {
            let trimmed = img_url.trim();
            if trimmed.is_empty() {
                continue;
            }
            pace_request().await;
            let Ok(resp) = client.get(trimmed).send().await else {
                image_results.push(json!({ "url": trimmed, "status": "download_failed" }));
                continue;
            };
            if !resp.status().is_success() {
                image_results.push(json!({ "url": trimmed, "status": "download_failed" }));
                continue;
            }
            let Ok(img_bytes) = resp.bytes().await else {
                image_results.push(json!({ "url": trimmed, "status": "download_failed" }));
                continue;
            };
            if img_bytes.is_empty() || img_bytes.len() > 10 * 1024 * 1024 {
                image_results.push(json!({ "url": trimmed, "status": "download_failed" }));
                continue;
            }

            let ml = Arc::clone(&state.ml);
            let raw_vec = img_bytes.to_vec();
            let detected = tokio::task::spawn_blocking(move || -> AppResult<Vec<ExtractedFace>> {
                let img = load_oriented_image(&raw_vec)?;
                let cfg = DetectConfig {
                    conf_threshold: 0.35,
                    nms_threshold: 0.45,
                    min_face_size: 10,
                };
                let mut found = ml.process_image_with_config(&img, Some(&cfg))?;
                if found.is_empty() {
                    let relaxed = DetectConfig {
                        conf_threshold: 0.25,
                        nms_threshold: 0.45,
                        min_face_size: 8,
                    };
                    found = ml.process_image_with_config(&img, Some(&relaxed))?;
                }
                Ok(found)
            })
            .await;

            let Ok(Ok(faces)) = detected else {
                image_results.push(json!({ "url": trimmed, "status": "no_face" }));
                continue;
            };
            let matching_faces =
                select_matching_faces(faces, &mut profile_embeddings, match_threshold);
            if matching_faces.is_empty() {
                image_results.push(json!({ "url": trimmed, "status": "no_matching_profile_face" }));
                continue;
            }

            let media_id = Uuid::new_v4();
            let raw_key = state
                .storage
                .save_raw_media(user_id, media_id, "jpg", &img_bytes)
                .await?;
            let media_name = trimmed
                .split('/')
                .last()
                .unwrap_or("web_photo.jpg")
                .chars()
                .take(80)
                .collect::<String>();
            let media = state
                .pg
                .create_completed_media(
                    user_id,
                    "image",
                    &media_name,
                    "image/jpeg",
                    &raw_key,
                    matching_faces.len() as i32,
                )
                .await?;

            for (face, sim) in matching_faces {
                let face_id = Uuid::new_v4();
                let qdrant_point_id = Uuid::new_v4();
                let crop_key = state
                    .storage
                    .save_face_crop(user_id, existing.id, face_id, &face.crop_jpeg)
                    .await?;

                state
                    .qdrant
                    .upsert_face(qdrant_point_id, user_id, existing.id, media.id, face.embedding)
                    .await?;
                state
                    .pg
                    .insert_face(
                        user_id,
                        existing.id,
                        media.id,
                        qdrant_point_id,
                        &crop_key,
                        face.bbox,
                        face.confidence,
                        sim,
                        None,
                        None,
                        face.quality_score,
                        state.ml.model_version(),
                    )
                    .await?;
                faces_added += 1;
            }
            image_results.push(json!({ "url": trimmed, "status": "added" }));
        }
    }

    let updated = state.pg.get_resolved_person(existing.id, user_id).await?;
    let _ = sqlx::query(
        "UPDATE persons SET wiki_sync_status = 'synced', wiki_synced_at = NOW(), wiki_sync_error = NULL WHERE id = $1 AND user_id = $2",
    )
    .bind(existing.id)
    .bind(user_id)
    .execute(state.pg.pool())
    .await;

    Ok(Json(json!({
        "person": updated,
        "faces_added": faces_added,
        "image_results": image_results
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_wikipedia_url_and_person_detection() {
        let (lang, title) = parse_wikipedia_url("https://en.wikipedia.org/wiki/Hema_Malini").unwrap();
        assert_eq!(lang, "en");
        assert_eq!(title, "Hema_Malini");

        let person_article = MediaWikiArticleData {
            canonical_url: "https://en.wikipedia.org/wiki/Hema_Malini".to_string(),
            title: "Hema Malini".to_string(),
            description: Some("Indian actress and politician".to_string()),
            extract: "Hema Malini is an Indian actress.".to_string(),
            wikibase_item: Some("Q465826".to_string()),
            categories: vec!["Living_people".to_string(), "1948_births".to_string()],
            parsed_html: r#"<table class="infobox biography vcard"><tr><th>Born</th><td>16 October 1948</td></tr></table><p>Bio text<sup class="reference">[1]</sup></p><span class="mw-editsection">[edit]</span>"#.to_string(),
            original_image_url: None,
        };

        let det = detect_person_article(&person_article);
        assert!(matches!(det.classification, PersonClassification::Person));

        let (ib, clean) = refine_mediawiki_html(&person_article.parsed_html);
        assert_eq!(ib[0].0, "Born");
        assert!(!clean.contains("[1]"));
        assert!(!clean.contains("[edit]"));
    }
}
