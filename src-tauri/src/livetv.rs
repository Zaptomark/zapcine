//! Optional Live TV / M3U8 IPTV Player Engine (BYO Playlists — Zero Bundled Streams)
//!
//! ZapCine does not bundle, host, scrape, or proxy any television streams or broadcaster URLs.
//! Users who opt into the Live TV module from Settings can import their own legal `.m3u` / `.m3u8`
//! playlists (via URL, local file, or pasted text) with favorites, custom ordering, Mini PiP,
//! GPU GLSL upscaling, and optional EPG lookup.

use crate::db::AppDb;
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Semaphore;

const LIVE_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveSource {
    /// "direct" (HTTP/HTTPS HLS or direct media stream supplied by the user's M3U playlist)
    pub kind: String,
    pub url: String,
    pub referer: Option<String>,
    pub pattern: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveChannel {
    pub id: String,
    pub name: String,
    pub short_code: String,
    pub category: String, // "ulusal" | "cocuk" | "spor" | "haber" | "belgesel" | "custom"
    pub quality: String,
    pub accent: String,
    pub logo: Option<String>,
    pub featured: bool,
    pub custom: bool,
    #[serde(default)]
    pub epg_slug: Option<String>,
    pub sources: Vec<LiveSource>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedLiveStream {
    pub channel_id: String,
    pub url: String,
    pub referer: Option<String>,
    pub latency_ms: u64,
    pub source_index: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpgSlot {
    pub title: String,
    pub genre: Option<String>,
    pub start_unix: u64,
    pub end_unix: u64,
    pub start_hm: String,
    pub end_hm: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveEpgNow {
    pub channel_id: String,
    pub current: Option<EpgSlot>,
    pub next: Option<EpgSlot>,
    pub upcoming: Vec<EpgSlot>,
    pub program_image: Option<String>,
    pub channel_logo: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedEpgPage {
    slots: Vec<EpgSlot>,
    channel_logo: Option<String>,
}

fn jsonld_script_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)<script[^>]*type\s*=\s*["']application/ld\+json["'][^>]*>(.*?)</script>"#)
            .unwrap()
    })
}

fn og_image_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?i)<meta[^>]+property\s*=\s*["']og:image["'][^>]+content\s*=\s*["']([^"']+)["']"#)
            .unwrap()
    })
}

fn direct(url: &str, referer: Option<&str>) -> LiveSource {
    LiveSource {
        kind: "direct".to_string(),
        url: url.to_string(),
        referer: referer.map(|s| s.to_string()),
        pattern: None,
    }
}

/// Public builds ship with zero pre-loaded broadcaster streams (100% BYO M3U / M3U8).
pub fn default_channels() -> Vec<LiveChannel> {
    Vec::new()
}

pub fn list_all_channels(db: &AppDb) -> Vec<LiveChannel> {
    let mut all = default_channels();
    if let Ok(Some(raw)) = db.get("cc_livetv_custom_channels") {
        if let Ok(customs) = serde_json::from_str::<Vec<LiveChannel>>(&raw) {
            all.extend(customs);
        }
    }
    all
}

async fn verify_hls_ok(client: &Client, url: &str, referer: Option<&str>) -> bool {
    let mut req = client
        .get(url)
        .header("User-Agent", LIVE_UA)
        .timeout(Duration::from_millis(4500));
    if let Some(rf) = referer {
        req = req.header("Referer", rf);
    }
    let Ok(resp) = req.send().await else { return false };
    if !resp.status().is_success() {
        return false;
    }
    let Ok(txt) = resp.text().await else { return false };
    txt.contains("#EXTM3U") || txt.contains("#EXT-X-")
}

/// Verifies and returns the best working user-supplied HTTP/HTTPS stream for a LiveChannel.
pub async fn resolve_channel_stream(
    client: &Client,
    channel_id: &str,
    sources: &[LiveSource],
) -> Result<ResolvedLiveStream, String> {
    let t0 = Instant::now();
    for (idx, src) in sources.iter().enumerate() {
        if !src.url.starts_with("http://") && !src.url.starts_with("https://") {
            continue;
        }
        if verify_hls_ok(client, &src.url, src.referer.as_deref()).await {
            return Ok(ResolvedLiveStream {
                channel_id: channel_id.to_string(),
                url: src.url.clone(),
                referer: src.referer.clone(),
                latency_ms: t0.elapsed().as_millis() as u64,
                source_index: idx,
            });
        }
    }
    // Last-chance direct return in case an HLS origin blocks probe GETs but allows mpv playback
    if let Some(first_http) = sources
        .iter()
        .find(|s| s.url.starts_with("http://") || s.url.starts_with("https://"))
    {
        return Ok(ResolvedLiveStream {
            channel_id: channel_id.to_string(),
            url: first_http.url.clone(),
            referer: first_http.referer.clone(),
            latency_ms: t0.elapsed().as_millis() as u64,
            source_index: 0,
        });
    }
    Err("Bu kanal için geçerli HTTP/HTTPS yayın bağlantısı bulunamadı".to_string())
}

fn attr_val(line: &str, key: &str) -> Option<String> {
    let needle = format!("{key}=\"");
    let pos = line.find(&needle)?;
    let rest = &line[pos + needle.len()..];
    let end = rest.find('"')?;
    let val = rest[..end].trim();
    if val.is_empty() { None } else { Some(val.to_string()) }
}

fn map_group_category(group: Option<&str>) -> (&'static str, &'static str) {
    let g = group.unwrap_or("").to_lowercase();
    if g.contains("ulusal") || g.contains("national") || g.contains("general") || g.contains("genel") || g.contains("entertainment") {
        ("ulusal", "#dc2626")
    } else if g.contains("çocuk") || g.contains("cocuk") || g.contains("kids") || g.contains("cartoon") || g.contains("çizgi") || g.contains("cizgi") {
        ("cocuk", "#f59e0b")
    } else if g.contains("spor") || g.contains("sport") {
        ("spor", "#0284c7")
    } else if g.contains("haber") || g.contains("news") || g.contains("ekonomi") {
        ("haber", "#b91c1c")
    } else if g.contains("belgesel") || g.contains("doc") || g.contains("müzik") || g.contains("muzik") || g.contains("music") || g.contains("kültür") || g.contains("kultur") {
        ("belgesel", "#7c3aed")
    } else {
        ("custom", "#dc1a28")
    }
}

/// Parses an M3U / M3U8 playlist into clean LiveChannel entries (capped cleanly at 300 entries).
/// Preserves `group-title`, `tvg-logo`, `tvg-id`, `tvg-quality`, and optional `http-referrer`.
pub fn parse_m3u_playlist(content: &str) -> Vec<LiveChannel> {
    let mut out = Vec::new();
    let lines: Vec<&str> = content.lines().map(|l| l.trim()).collect();
    let mut i = 0usize;
    while i < lines.len() && out.len() < 300 {
        let line = lines[i];
        if line.starts_with("#EXTINF") {
            let logo = attr_val(line, "tvg-logo");
            let group = attr_val(line, "group-title");
            let tvg_id = attr_val(line, "tvg-id");
            let attr_quality = attr_val(line, "tvg-quality");
            let mut referer = attr_val(line, "http-referrer");
            let name = line
                .rsplit(',')
                .next()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("Canlı Kanal")
                .to_string();

            let mut stream_url = None;
            let mut j = i + 1;
            while j < lines.len() && j <= i + 5 {
                let l = lines[j];
                if let Some(rest) = l.strip_prefix("#EXTVLCOPT:http-referrer=") {
                    let r = rest.trim();
                    if !r.is_empty() {
                        referer = Some(r.to_string());
                    }
                } else if l.starts_with("http://") || l.starts_with("https://") {
                    stream_url = Some(l.to_string());
                    break;
                } else if l.starts_with("#EXTINF") {
                    break;
                }
                j += 1;
            }
            if let Some(u) = stream_url {
                let code: String = name
                    .chars()
                    .filter(|c| c.is_alphanumeric())
                    .take(4)
                    .collect::<String>()
                    .to_uppercase();
                let q = if let Some(aq) = attr_quality {
                    aq
                } else if name.contains("4K") || name.contains("2160") {
                    "4K".to_string()
                } else if name.contains("2K") || name.contains("1440") {
                    "2K".to_string()
                } else if name.contains("1080") || name.contains("FHD") {
                    "1080p".to_string()
                } else {
                    "HD".to_string()
                };
                let (category, accent) = map_group_category(group.as_deref());
                let epg_slug = tvg_id.as_ref().and_then(|tid| {
                    if tid.ends_with("-yayin-akisi") {
                        Some(tid.clone())
                    } else {
                        None
                    }
                });
                out.push(LiveChannel {
                    id: format!("custom-{}", out.len() + 1),
                    name,
                    short_code: if code.is_empty() { "TV".to_string() } else { code },
                    category: category.to_string(),
                    quality: q,
                    accent: accent.to_string(),
                    logo,
                    featured: false,
                    custom: true,
                    epg_slug,
                    sources: vec![direct(&u, referer.as_deref())],
                });
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
    out
}

pub async fn import_m3u_from_url_or_text(
    client: &Client,
    db: &AppDb,
    input: &str,
) -> Result<Vec<LiveChannel>, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Geçerli bir M3U linki veya içeriği girin".to_string());
    }
    let text = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        client
            .get(trimmed)
            .header("User-Agent", LIVE_UA)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("M3U indirilemedi: {e}"))?
            .text()
            .await
            .map_err(|e| e.to_string())?
    } else {
        trimmed.to_string()
    };

    let parsed = parse_m3u_playlist(&text);
    if parsed.is_empty() {
        return Err("M3U listesinde geçerli yayın linki bulunamadı".to_string());
    }
    let serialized = serde_json::to_string(&parsed).map_err(|e| e.to_string())?;
    db.set("cc_livetv_custom_channels", &serialized)?;
    Ok(list_all_channels(db))
}

/* ---------------- OPTIONAL LIVE TV EPG (YAYIN AKIŞI — ŞU AN YAYINDA & SONRAKİ) ---------------- */

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn decode_html_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&#039;", "'")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&#8217;", "'")
        .replace("&#8216;", "'")
        .replace("&quot;", "\"")
        .replace("&#8220;", "\"")
        .replace("&#8221;", "\"")
        .replace("&#8211;", "–")
        .replace("&#8212;", "—")
        .replace("&nbsp;", " ")
        .trim()
        .to_string()
}

/// Howard Hinnant civil-date -> days since 1970-01-01 (zero crate dependencies, leap-year exact).
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let d = day as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

/// Parses ISO-8601 datetime (`2026-12-31T10:00:00+03:00` or `...Z`) into UTC Unix seconds + local `HH:MM`.
pub fn parse_iso8601_unix(raw: &str) -> Option<(u64, String)> {
    let s = raw.trim();
    if s.len() < 19 {
        return None;
    }
    let year: i64 = s.get(0..4)?.parse().ok()?;
    let month: u32 = s.get(5..7)?.parse().ok()?;
    let day: u32 = s.get(8..10)?.parse().ok()?;
    let hour: i64 = s.get(11..13)?.parse().ok()?;
    let min: i64 = s.get(14..16)?.parse().ok()?;
    let sec: i64 = s.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 24 || min > 59 || sec > 59 {
        return None;
    }

    let hm = format!("{:02}:{:02}", hour % 24, min);
    let rest = s.get(19..).unwrap_or("");
    let tz_part = if let Some(after_dot) = rest.strip_prefix('.') {
        after_dot.trim_start_matches(|c: char| c.is_ascii_digit())
    } else {
        rest
    };

    let tz_offset_secs: i64 = if tz_part.is_empty() || tz_part.starts_with('Z') || tz_part.starts_with('z') {
        0
    } else {
        let sign: i64 = match tz_part.as_bytes().first().copied() {
            Some(b'+') => 1,
            Some(b'-') => -1,
            _ => 0,
        };
        if sign == 0 {
            0
        } else {
            let digits: String = tz_part[1..].chars().filter(|c| c.is_ascii_digit()).collect();
            let oh: i64 = digits.get(0..2).and_then(|v| v.parse().ok()).unwrap_or(0);
            let om: i64 = digits.get(2..4).and_then(|v| v.parse().ok()).unwrap_or(0);
            sign * (oh * 3600 + om * 60)
        }
    };

    let days = days_from_civil(year, month, day);
    let local_secs = days * 86_400 + hour * 3600 + min * 60 + sec;
    let utc_secs = local_secs - tz_offset_secs;
    if utc_secs < 0 {
        return None;
    }
    Some((utc_secs as u64, hm))
}

/// Generic Turkish-aware EPG slug normalizer for user-imported M3U channels.
/// Prefers an explicit `epg_slug` (from M3U `tvg-id`) when present.
pub fn channel_epg_slug(channel_name: &str, explicit_slug: Option<&str>) -> Option<String> {
    if let Some(s) = explicit_slug {
        let clean = s.trim();
        if !clean.is_empty() {
            return Some(clean.to_string());
        }
    }

    let mut norm = String::with_capacity(channel_name.len());
    for ch in channel_name.chars() {
        match ch {
            'Ç' | 'ç' => norm.push('c'),
            'Ğ' | 'ğ' => norm.push('g'),
            'İ' | 'I' | 'ı' => norm.push('i'),
            'Ö' | 'ö' => norm.push('o'),
            'Ş' | 'ş' => norm.push('s'),
            'Ü' | 'ü' => norm.push('u'),
            c if c.is_ascii_alphanumeric() => norm.push(c.to_ascii_lowercase()),
            _ => norm.push(' '),
        }
    }
    let noise = ["hd", "fhd", "uhd", "sd", "4k", "2k", "1080p", "720p", "tr", "turkiye", "live", "canli", "yayin"];
    let tokens: Vec<&str> = norm
        .split_whitespace()
        .filter(|t| !noise.contains(t))
        .collect();
    if tokens.is_empty() {
        return None;
    }
    Some(format!("{}-yayin-akisi", tokens.join("-")))
}

/// Extracts Schema.org `BroadcastEvent` schedule slots from JSON-LD blocks.
pub fn parse_tvyayinakisi_jsonld(html: &str) -> Vec<EpgSlot> {
    let mut slots: Vec<EpgSlot> = Vec::new();
    for cap in jsonld_script_regex().captures_iter(html) {
        let raw_json = cap[1].trim();
        let Ok(val) = serde_json::from_str::<Value>(raw_json) else { continue };
        let nodes: Vec<&Value> = if let Some(arr) = val.get("@graph").and_then(|v| v.as_array()) {
            arr.iter().collect()
        } else if let Some(arr) = val.as_array() {
            arr.iter().collect()
        } else {
            vec![&val]
        };

        for node in nodes {
            let Some(items) = node.get("itemListElement").and_then(|v| v.as_array()) else {
                continue;
            };
            for el in items {
                let it = el.get("item").unwrap_or(el);
                let Some(start_s) = it.get("startDate").and_then(|v| v.as_str()) else { continue };
                let Some(end_s) = it.get("endDate").and_then(|v| v.as_str()) else { continue };
                let Some(raw_title) = it
                    .get("name")
                    .or_else(|| it.pointer("/workPresented/name"))
                    .and_then(|v| v.as_str())
                else {
                    continue;
                };
                let title = decode_html_entities(raw_title);
                if title.is_empty() {
                    continue;
                }
                let Some((start_unix, start_hm)) = parse_iso8601_unix(start_s) else { continue };
                let Some((mut end_unix, end_hm)) = parse_iso8601_unix(end_s) else { continue };
                if end_unix <= start_unix {
                    end_unix = start_unix + 3600;
                }
                let genre = it
                    .pointer("/workPresented/genre")
                    .and_then(|v| v.as_str())
                    .map(decode_html_entities)
                    .filter(|g| !g.is_empty() && !g.eq_ignore_ascii_case("diğer") && !g.eq_ignore_ascii_case("ulusal"));

                slots.push(EpgSlot {
                    title,
                    genre,
                    start_unix,
                    end_unix,
                    start_hm,
                    end_hm,
                });
            }
        }
    }

    slots.sort_by_key(|s| s.start_unix);
    slots.dedup_by(|a, b| a.start_unix == b.start_unix && a.title == b.title);
    slots
}

pub fn pick_epg_now(channel_id: &str, slots: &[EpgSlot], now_unix: u64) -> LiveEpgNow {
    let mut current: Option<EpgSlot> = None;
    let mut upcoming: Vec<EpgSlot> = Vec::new();
    for s in slots {
        if now_unix >= s.start_unix && now_unix < s.end_unix {
            current = Some(s.clone());
        } else if s.start_unix >= now_unix && upcoming.len() < 6 {
            upcoming.push(s.clone());
        }
    }
    let next = upcoming.first().cloned();
    LiveEpgNow {
        channel_id: channel_id.to_string(),
        current,
        next,
        upcoming,
        program_image: None,
        channel_logo: None,
    }
}

fn extract_channel_og_logo(html: &str) -> Option<String> {
    let raw = og_image_regex().captures(html)?.get(1)?.as_str().trim();
    if !raw.starts_with("https://") || raw.len() >= 240 {
        return None;
    }
    let lower = raw.to_lowercase();
    if lower.contains("tvyayinakisi-logo") || lower.contains("cropped-icon") || lower.contains("favicon") {
        return None;
    }
    Some(raw.to_string())
}

fn fold_tr_words(input: &str) -> Vec<String> {
    let mut buf = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            'Ç' | 'ç' => buf.push('c'),
            'Ğ' | 'ğ' => buf.push('g'),
            'İ' | 'I' | 'ı' => buf.push('i'),
            'Ö' | 'ö' => buf.push('o'),
            'Ş' | 'ş' => buf.push('s'),
            'Ü' | 'ü' => buf.push('u'),
            c if c.is_ascii_alphanumeric() => buf.push(c.to_ascii_lowercase()),
            _ => buf.push(' '),
        }
    }
    buf.split_whitespace()
        .filter(|w| w.len() >= 2)
        .map(|w| w.to_string())
        .collect()
}

pub fn title_token_similarity(a: &str, b: &str) -> f32 {
    let wa = fold_tr_words(a);
    let wb = fold_tr_words(b);
    if wa.is_empty() || wb.is_empty() {
        return 0.0;
    }
    let mut matched = 0usize;
    for t in &wa {
        if wb.iter().any(|u| u == t || (t.len() >= 4 && u.len() >= 4 && (u.starts_with(t) || t.starts_with(u)))) {
            matched += 1;
        }
    }
    let denom = wa.len().max(wb.len()) as f32;
    (matched as f32) / denom
}

/// Skips generic news/weather/sports bulletins so we never show an unrelated poster.
pub fn is_generic_tv_bulletin(title: &str, channel_name: &str) -> bool {
    let words = fold_tr_words(title);
    if words.is_empty() {
        return true;
    }
    let joined = words.join(" ");
    let ch_joined = fold_tr_words(channel_name).join(" ");
    if !ch_joined.is_empty() && (joined == ch_joined || joined == format!("{ch_joined} tv")) {
        return true;
    }
    let exact_generic = [
        "haber", "haberler", "ana haber", "haber merkezi", "gun ortasi",
        "kahvalti haberleri", "hava durumu", "spor manset", "spor ajansi", "spor bulteni",
        "spor haberleri", "piyasalar", "piyasa ekrani", "fokus", "gundem", "ajans bugun",
        "satir basi", "para gundem", "bulten", "ekonomi", "yayin akisi", "istiklal marsi",
        "gece haberleri", "sabah haberleri", "ogle haberleri", "aksam haberleri", "son dakika",
        "canli yayin", "tekrar", "reklam", "spor", "evde", "renkler", "isaretler",
        "gunun ozeti", "sirket raporu", "yeni gun", "ajans", "ozet",
    ];
    if exact_generic.iter().any(|g| joined == *g) {
        return true;
    }
    let prefix_generic = [
        "ana haber", "haber bulteni", "hava durumu", "spor bulteni", "gun ortasi",
        "piyasa ", "almanak ", "mobilite ", "haber ", "spor ", "ekonomi ", "gundem ",
    ];
    prefix_generic.iter().any(|p| joined.contains(p))
}

pub fn resize_imdb_image_url(url: &str) -> String {
    if url.contains("m.media-amazon.com/images/") && url.ends_with("._V1_.jpg") {
        url.replace("._V1_.jpg", "._V1_UX512_.jpg")
    } else {
        url.to_string()
    }
}

/// Resolves official artwork (TVMaze -> IMDb Suggestion API) for a live program with 14-day SQLite caching.
pub async fn resolve_program_artwork(
    client: &Client,
    db: &AppDb,
    program_title: &str,
    channel_name: &str,
) -> Option<String> {
    if is_generic_tv_bulletin(program_title, channel_name) {
        return None;
    }
    let words = fold_tr_words(program_title);
    if words.is_empty() {
        return None;
    }
    let cache_key = format!("epg_art_v2:{}", words.join("_"));
    if let Some((cached, is_fresh)) = db.cache_get(&cache_key) {
        if is_fresh {
            return if cached == "__NONE__" { None } else { Some(cached) };
        }
    }

    let tvm_url = format!(
        "https://api.tvmaze.com/singlesearch/shows?q={}",
        urlencoding::encode(program_title.trim())
    );
    if let Ok(resp) = client
        .get(&tvm_url)
        .header("User-Agent", LIVE_UA)
        .timeout(Duration::from_millis(2600))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<Value>().await {
                let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let img = val
                    .pointer("/image/medium")
                    .or_else(|| val.pointer("/image/original"))
                    .and_then(|v| v.as_str());
                if let Some(u) = img {
                    if u.starts_with("https://") && u.len() < 240 && title_token_similarity(program_title, name) >= 0.50 {
                        db.cache_set(&cache_key, u, 86_400 * 14);
                        return Some(u.to_string());
                    }
                }
            }
        }
    }

    let imdb_q = words.join("_");
    let imdb_url = format!(
        "https://v3.sg.media-imdb.com/suggestion/x/{}.json",
        urlencoding::encode(&imdb_q)
    );
    if let Ok(resp) = client
        .get(&imdb_url)
        .header("User-Agent", LIVE_UA)
        .timeout(Duration::from_millis(2600))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<Value>().await {
                if let Some(first) = val.get("d").and_then(|v| v.as_array()).and_then(|a| a.first()) {
                    let id = first.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let label = first.get("l").and_then(|v| v.as_str()).unwrap_or("");
                    let qid = first.get("qid").and_then(|v| v.as_str()).unwrap_or("");
                    let cast = first.get("s").and_then(|v| v.as_str()).unwrap_or("");
                    let raw_img = first.pointer("/i/imageUrl").and_then(|v| v.as_str());
                    let is_media_kind = matches!(qid, "tvSeries" | "tvMiniSeries" | "movie" | "tvMovie" | "tvSpecial");
                    if id.starts_with("tt") && is_media_kind {
                        let sim = title_token_similarity(program_title, label);
                        let has_tr_cast = cast.chars().any(|c| matches!(c, 'ğ' | 'Ğ' | 'ş' | 'Ş' | 'ı' | 'İ' | 'ö' | 'Ö' | 'ü' | 'Ü' | 'ç' | 'Ç'));
                        let ok_match = sim >= 0.50 || (qid == "tvSeries" && words.len() >= 2 && has_tr_cast && label.chars().count() <= 45);
                        if ok_match {
                            if let Some(u) = raw_img {
                                if u.starts_with("https://") {
                                    let resized = resize_imdb_image_url(u);
                                    if resized.len() < 245 {
                                        db.cache_set(&cache_key, &resized, 86_400 * 14);
                                        return Some(resized);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    db.cache_set(&cache_key, "__NONE__", 86_400);
    None
}

async fn load_or_fetch_epg_page(
    client: &Client,
    db: &AppDb,
    channel_id: &str,
    slug: &str,
    now: u64,
) -> Option<CachedEpgPage> {
    let cache_key = format!("epg_page_v2:{slug}");
    if let Some((raw, is_fresh)) = db.cache_get(&cache_key) {
        if is_fresh {
            if let Ok(page) = serde_json::from_str::<CachedEpgPage>(&raw) {
                let picked = pick_epg_now(channel_id, &page.slots, now);
                if picked.current.is_some() || picked.next.is_some() {
                    return Some(page);
                }
            }
        }
    }

    let url = format!("https://www.tvyayinakisi.com/{slug}/");
    let resp = client
        .get(&url)
        .header("User-Agent", LIVE_UA)
        .header("Accept-Language", "tr-TR,tr;q=0.9")
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let html = resp.text().await.ok()?;
    let slots = parse_tvyayinakisi_jsonld(&html);
    if slots.is_empty() {
        return None;
    }
    let channel_logo = extract_channel_og_logo(&html);
    let page = CachedEpgPage { slots, channel_logo };
    if let Ok(serialized) = serde_json::to_string(&page) {
        db.cache_set(&cache_key, &serialized, 7200);
    }
    Some(page)
}

fn lookup_explicit_epg_slug(db: &AppDb, channel_id: &str) -> Option<String> {
    list_all_channels(db)
        .into_iter()
        .find(|c| c.id == channel_id)
        .and_then(|c| c.epg_slug)
}

pub async fn fetch_channel_epg_now(
    client: &Client,
    db: &AppDb,
    channel_id: &str,
    channel_name: &str,
) -> Option<LiveEpgNow> {
    let explicit = lookup_explicit_epg_slug(db, channel_id);
    let slug = channel_epg_slug(channel_name, explicit.as_deref())?;
    let now = now_unix_secs();
    let page = load_or_fetch_epg_page(client, db, channel_id, &slug, now).await?;
    let mut epg = pick_epg_now(channel_id, &page.slots, now);
    epg.channel_logo = page.channel_logo;
    if let Some(ref cur) = epg.current {
        epg.program_image = resolve_program_artwork(client, db, &cur.title, channel_name).await;
    }
    Some(epg)
}

pub async fn fetch_epg_batch(
    client: &Client,
    db: Arc<AppDb>,
    channels: Vec<(String, String)>,
) -> HashMap<String, LiveEpgNow> {
    let slug_map: HashMap<String, String> = list_all_channels(&db)
        .into_iter()
        .filter_map(|c| c.epg_slug.map(|s| (c.id, s)))
        .collect();
    let slug_map = Arc::new(slug_map);
    let sem = Arc::new(Semaphore::new(6));
    let mut handles = Vec::with_capacity(channels.len());
    for (cid, cname) in channels.into_iter().take(48) {
        let cli = client.clone();
        let db_c = Arc::clone(&db);
        let sem_c = sem.clone();
        let sm_c = Arc::clone(&slug_map);
        handles.push(tokio::spawn(async move {
            let _permit = sem_c.acquire().await.ok();
            let explicit = sm_c.get(&cid).map(|s| s.as_str());
            let Some(slug) = channel_epg_slug(&cname, explicit) else {
                return (cid, None);
            };
            let now = now_unix_secs();
            let Some(page) = load_or_fetch_epg_page(&cli, &db_c, &cid, &slug, now).await else {
                return (cid, None);
            };
            let mut epg = pick_epg_now(&cid, &page.slots, now);
            epg.channel_logo = page.channel_logo;
            if let Some(ref cur) = epg.current {
                epg.program_image = resolve_program_artwork(&cli, &db_c, &cur.title, &cname).await;
            }
            (cid, Some(epg))
        }));
    }
    let mut out = HashMap::new();
    for h in handles {
        if let Ok((cid, Some(epg))) = h.await {
            out.insert(cid, epg);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_default_channels_is_clean_and_empty() {
        assert!(default_channels().is_empty());
    }

    #[test]
    fn test_parse_m3u_playlist() {
        let sample = "#EXTM3U\n\
            #EXTINF:-1 tvg-id=\"ornek-kanal-yayin-akisi\" tvg-logo=\"https://img.example.test/ch1.png\" group-title=\"Ulusal\" http-referrer=\"https://example.test/\",Örnek Kanal 1080p\n\
            https://stream.example.test/ch1/master.m3u8\n\
            #EXTINF:-1 group-title=\"Spor\",Demo Sports 4K\n\
            https://stream.example.test/sports/master.m3u8\n";
        let chans = parse_m3u_playlist(sample);
        assert_eq!(chans.len(), 2);
        assert_eq!(chans[0].name, "Örnek Kanal 1080p");
        assert_eq!(chans[0].category, "ulusal");
        assert_eq!(chans[0].quality, "1080p");
        assert_eq!(chans[0].epg_slug.as_deref(), Some("ornek-kanal-yayin-akisi"));
        assert_eq!(chans[0].sources[0].referer.as_deref(), Some("https://example.test/"));
        assert_eq!(chans[0].logo.as_deref(), Some("https://img.example.test/ch1.png"));
        assert_eq!(chans[1].category, "spor");
        assert_eq!(chans[1].quality, "4K");
    }

    #[test]
    fn test_iso8601_unix_parser_and_slugs() {
        let (ts_trt, hm_trt) = parse_iso8601_unix("2026-12-31T10:00:00+03:00").unwrap();
        let (ts_utc, hm_utc) = parse_iso8601_unix("2026-12-31T07:00:00Z").unwrap();
        assert_eq!(ts_trt, ts_utc);
        assert_eq!(hm_trt, "10:00");
        assert_eq!(hm_utc, "07:00");

        let (ts_end, hm_end) = parse_iso8601_unix("2026-12-31T13:00:00+03:00").unwrap();
        assert_eq!(ts_end - ts_trt, 3 * 3600);
        assert_eq!(hm_end, "13:00");

        assert_eq!(
            channel_epg_slug("Örnek Kanal HD 1080p", None).as_deref(),
            Some("ornek-kanal-yayin-akisi")
        );
        assert_eq!(
            channel_epg_slug("Ignored Name", Some("explicit-slug-yayin-akisi")).as_deref(),
            Some("explicit-slug-yayin-akisi")
        );
    }

    #[test]
    fn test_parse_tvyayinakisi_jsonld_and_pick_now() {
        let sample_html = r#"
          <html><head>
          <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@graph": [
              {
                "@type": "ItemList",
                "itemListElement": [
                  {
                    "@type": "ListItem",
                    "position": 1,
                    "item": {
                      "@type": "BroadcastEvent",
                      "name": "Sabah Kuşağı",
                      "workPresented": { "@type": "CreativeWork", "name": "Sabah Kuşağı", "genre": "Talk Show" },
                      "startDate": "2026-12-31T10:00:00+03:00",
                      "endDate": "2026-12-31T13:00:00+03:00"
                    }
                  },
                  {
                    "@type": "ListItem",
                    "position": 2,
                    "item": {
                      "@type": "BroadcastEvent",
                      "name": "Öğle Program&#039;ı",
                      "workPresented": { "@type": "CreativeWork", "name": "Öğle Program&#039;ı", "genre": "Culture" },
                      "startDate": "2026-12-31T13:00:00+03:00",
                      "endDate": "2026-12-31T16:00:00+03:00"
                    }
                  }
                ]
              }
            ]
          }
          </script>
          </head><body></body></html>
        "#;
        let slots = parse_tvyayinakisi_jsonld(sample_html);
        assert_eq!(slots.len(), 2);
        assert_eq!(slots[0].title, "Sabah Kuşağı");
        assert_eq!(slots[1].title, "Öğle Program'ı");

        let (now_1115, _) = parse_iso8601_unix("2026-12-31T11:15:00+03:00").unwrap();
        let epg = pick_epg_now("custom-1", &slots, now_1115);
        assert_eq!(epg.current.as_ref().unwrap().title, "Sabah Kuşağı");
        assert_eq!(epg.current.as_ref().unwrap().start_hm, "10:00");
        assert_eq!(epg.current.as_ref().unwrap().end_hm, "13:00");
        assert_eq!(epg.next.as_ref().unwrap().title, "Öğle Program'ı");

        let (now_1305, _) = parse_iso8601_unix("2026-12-31T13:05:00+03:00").unwrap();
        let epg2 = pick_epg_now("custom-1", &slots, now_1305);
        assert_eq!(epg2.current.as_ref().unwrap().title, "Öğle Program'ı");
        assert!(epg2.next.is_none());
    }

    #[test]
    fn test_program_artwork_filtering_and_similarity() {
        assert!(is_generic_tv_bulletin("Spor Manşet", "Demo Spor"));
        assert!(is_generic_tv_bulletin("Haber Merkezi", "Demo Haber"));
        assert!(is_generic_tv_bulletin("Gün Ortası", "Demo TV"));
        assert!(!is_generic_tv_bulletin("Planet Earth", "Demo Belgesel"));

        assert!(title_token_similarity("Sabah Kuşağı", "Sabah Kusagi") >= 0.99);
        assert_eq!(title_token_similarity("Spor Manşet", "30 Nights of Paranormal Activity"), 0.0);

        assert_eq!(
            resize_imdb_image_url("https://m.media-amazon.com/images/M/MV5BTEST._V1_.jpg"),
            "https://m.media-amazon.com/images/M/MV5BTEST._V1_UX512_.jpg"
        );
    }
}
