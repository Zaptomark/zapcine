use encoding_rs::WINDOWS_1254;
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubtitleEntry {
    pub id: String,
    pub url: String,
    pub lang: String,
    pub name: String,
    pub provider: String,
    pub score: i32,
    pub tags: Vec<String>,
    pub hash_match: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubCue {
    pub start: f64,
    pub end: f64,
    pub html: String,
    pub raw_text: String,
}

/* ---------------- PRE-COMPILED REGEXES & SUB CACHE ---------------- */
fn ass_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\{\\[^}]*\}").unwrap())
}
fn font_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)</?font[^>]*>").unwrap())
}
fn sdh_br_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\[[^\]]{1,60}\]").unwrap())
}
fn sdh_pr_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\([^)]{1,60}\)").unwrap())
}
fn ad_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)opensubtitles\.org|subtitles\s+by|synced\s+(&|and)\s+corrected|www\.\w+\.\w+|turkcealtyazi\.org")
            .unwrap()
    })
}
fn tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"<[^>]+>").unwrap())
}

fn sub_search_cache() -> &'static RwLock<HashMap<String, (Instant, Vec<SubtitleEntry>)>> {
    static CACHE: OnceLock<RwLock<HashMap<String, (Instant, Vec<SubtitleEntry>)>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

const KNOWN_GROUPS: &[&str] = &[
    "FLUX", "NTB", "CAKES", "ELITE", "SUCCESSFULCRAB", "MEGUSTA", "MINX", "VYNDROS",
    "SPARKS", "YIFY", "YTS", "RARBG", "PSA", "MZABI", "KOGI", "SYNCOPY", "GLHF",
    "ION10", "GALAXYRG", "TGX", "CMRG", "SMURF", "AMRAP", "TEPES", "EDITH", "NAHOM",
    "BATGIRL", "TIPEX", "ETHEL", "GRACE", "FRAMESTOR", "EPSILON", "FGT", "CINEPHILES",
    "W4NK3R", "TERMINAL", "TRITON", "DEFLATE", "KNOT", "BLURANIUM", "SHITBOX", "CHD",
];
const KNOWN_SERVICES: &[&str] = &["AMZN", "NF", "NETFLIX", "DSNP", "ATVP", "HMAX", "MAX", "PCOK", "HULU", "PMTP", "ITUNES"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SourceFamily {
    BluRay,
    Web,
    Hdtv,
    Unknown,
}

#[derive(Debug, Clone)]
struct ReleaseProfile {
    family: SourceFamily,
    platform: Option<&'static str>,
    group: Option<&'static str>,
    cut: Option<&'static str>,
    is_4k: bool,
    is_sdh: bool,
}

fn parse_release_profile(text: &str) -> ReleaseProfile {
    let up = text.to_uppercase();

    let is_bluray = up.contains("BLURAY")
        || up.contains("BLU-RAY")
        || up.contains("BDRIP")
        || up.contains("BRRIP")
        || up.contains("REMUX")
        || up.contains("BDMV")
        || up.contains("UHD");
    let is_web = up.contains("WEB-DL")
        || up.contains("WEBDL")
        || up.contains("WEBRIP")
        || up.contains(".WEB.")
        || up.contains(" WEB ")
        || KNOWN_SERVICES.iter().any(|s| up.contains(s));
    let is_hdtv = up.contains("HDTV");

    let family = if is_bluray && !up.contains("WEB-DL") {
        SourceFamily::BluRay
    } else if is_web {
        SourceFamily::Web
    } else if is_bluray {
        SourceFamily::BluRay
    } else if is_hdtv {
        SourceFamily::Hdtv
    } else {
        SourceFamily::Unknown
    };

    let platform = KNOWN_SERVICES.iter().copied().find(|s| up.contains(s)).map(|s| {
        if s == "NETFLIX" {
            "NF"
        } else if s == "HMAX" {
            "MAX"
        } else {
            s
        }
    });

    let group = KNOWN_GROUPS.iter().copied().find(|g| up.contains(g));

    let cut = if up.contains("IMAX") {
        Some("IMAX")
    } else if up.contains("EXTENDED") {
        Some("EXTENDED")
    } else if up.contains("DIRECTOR") {
        Some("DIRECTORS")
    } else if up.contains("UNRATED") {
        Some("UNRATED")
    } else if up.contains("UNCUT") {
        Some("UNCUT")
    } else {
        None
    };

    let is_4k = up.contains("2160P") || up.contains("4K") || up.contains("UHD");
    let is_sdh = up.contains("SDH") || up.contains(".HI.");

    ReleaseProfile {
        family,
        platform,
        group,
        cut,
        is_4k,
        is_sdh,
    }
}

fn normalize_lang(raw: &str) -> String {
    let s = raw.trim().to_lowercase();
    if s == "tur" || s == "tr" || s.starts_with("turk") || s.contains("türk") {
        "tr".to_string()
    } else if s == "eng" || s == "en" || s.starts_with("engl") {
        "en".to_string()
    } else if s == "deu" || s == "ger" || s == "de" {
        "de".to_string()
    } else if s == "fra" || s == "fre" || s == "fr" {
        "fr".to_string()
    } else if s == "spa" || s == "es" {
        "es".to_string()
    } else {
        s.chars().take(3).collect()
    }
}

fn extract_tags(profile: &ReleaseProfile, hash_match: bool) -> Vec<String> {
    let mut tags = Vec::new();
    if hash_match {
        tags.push("🎯 HASH %100".to_string());
    }
    if let Some(g) = profile.group {
        tags.push(g.to_string());
    }
    match profile.family {
        SourceFamily::BluRay => tags.push("BluRay/Remux".to_string()),
        SourceFamily::Web => tags.push("WEB-DL".to_string()),
        SourceFamily::Hdtv => tags.push("HDTV".to_string()),
        SourceFamily::Unknown => {}
    }
    if let Some(p) = profile.platform {
        tags.push(p.to_string());
    }
    if let Some(c) = profile.cut {
        tags.push(c.to_string());
    }
    if profile.is_4k {
        tags.push("4K".to_string());
    }
    tags
}

/// 4K-Aware Source-Family & Cut-Equivalence Scorer!
/// Properly maps 2160p UHD Remux <-> 1080p BluRay and 2160p AMZN <-> 1080p AMZN,
/// while flagging cut mismatches (IMAX / Extended / Director's Cut) and family conflicts.
fn score_subtitle_for_stream(
    sub_name: &str,
    sub_group: &str,
    stream_text: &str,
    base: i32,
    hash_match: bool,
) -> (i32, Vec<String>, Option<String>) {
    let sub_prof = parse_release_profile(&format!("{sub_name} {sub_group}"));
    let tags = extract_tags(&sub_prof, hash_match);
    if hash_match {
        return (100, tags, None);
    }
    if stream_text.trim().is_empty() {
        return (base, tags, None);
    }

    let st_prof = parse_release_profile(stream_text);
    let mut score = base;
    let mut warning: Option<String> = None;

    // 1. Release Family Equivalence (4K UHD Remux === 1080p BluRay timing!)
    if st_prof.family != SourceFamily::Unknown && sub_prof.family != SourceFamily::Unknown {
        if st_prof.family == sub_prof.family {
            score += 22;
        } else {
            score -= 14;
            warning = Some("Sürüm ailesi farklı (Oto-Senkron önerilir)".to_string());
        }
    }

    // 2. Streaming Platform Match (2160p AMZN === 1080p AMZN)
    if let (Some(sp), Some(rp)) = (st_prof.platform, sub_prof.platform) {
        if sp == rp {
            score += 15;
        } else {
            score -= 5;
        }
    }

    // 3. Release Group Match
    if let (Some(sg), Some(rg)) = (st_prof.group, sub_prof.group) {
        if sg == rg {
            score += 20;
        }
    }

    // 4. Cut Equivalence (IMAX / Extended / Director's Cut strict guard!)
    match (st_prof.cut, sub_prof.cut) {
        (Some(sc), Some(rc)) if sc == rc => score += 18,
        (Some(sc), None) => {
            score -= 20;
            warning = Some(format!("4K kaynak {sc} kesimi — altyazıda {sc} yok!"));
        }
        (None, Some(rc)) => {
            score -= 18;
            warning = Some(format!("Altyazı {rc} kesimi — kaynak standart!"));
        }
        (Some(sc), Some(rc)) => {
            score -= 22;
            warning = Some(format!("Kesim uyuşmuyor ({sc} vs {rc})"));
        }
        (None, None) => {}
    }

    if !sub_prof.is_sdh {
        score += 2;
    }

    (score.clamp(32, 98), tags, warning)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubtitleProviderPrefs {
    #[serde(default = "default_true_pref")]
    pub opensubtitles: bool,
    #[serde(default = "default_true_pref")]
    pub subtitledb: bool,
    #[serde(default)]
    pub gestdown: bool,
}

fn default_true_pref() -> bool {
    true
}

impl Default for SubtitleProviderPrefs {
    fn default() -> Self {
        Self {
            opensubtitles: true,
            subtitledb: true,
            gestdown: false,
        }
    }
}

pub fn clear_subtitle_search_cache() {
    if let Ok(mut map) = sub_search_cache().write() {
        map.clear();
    }
}

/// Extracts a canonical OpenSubtitles numeric file ID from any mirror URL (subs5.strem.io, dl.opensubtitles.org, wyzie, opensubtitles-pro).
pub fn canonical_sub_url_key(url: &str) -> String {
    for marker in ["/file/", "/id/"] {
        if let Some(pos) = url.rfind(marker) {
            let tail = &url[pos + marker.len()..];
            let digits: String = tail.chars().take_while(|c| c.is_ascii_digit()).collect();
            if digits.len() >= 5 {
                return format!("osfile:{digits}");
            }
        }
    }
    url.to_string()
}

/// Normalizes a release filename to catch cross-provider duplicates (e.g. OpenSubtitles PRO vs V3 vs SubSense).
pub fn normalize_release_dedupe_key(lang: &str, name: &str) -> Option<String> {
    let cleaned: String = name
        .to_lowercase()
        .replace(".srt", "")
        .replace(".vtt", "")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    if cleaned.len() >= 18
        && !cleaned.starts_with("opensubtitles")
        && !cleaned.starts_with("subtitledb")
        && !cleaned.starts_with("subsense")
    {
        Some(format!("{lang}:{cleaned}"))
    } else {
        None
    }
}

pub async fn search_all_subtitles(
    client: &Client,
    db: Arc<crate::db::AppDb>,
    media_type: &str,
    imdb_id: &str,
    season: Option<u32>,
    episode: Option<u32>,
    stream_name: &str,
    title_hint: Option<&str>,
    user_addons: &[Value],
    movie_hash: Option<&str>,
    movie_bytesize: Option<u64>,
    subdl_key: Option<&str>,
    oscom_key: Option<&str>,
    providers: &SubtitleProviderPrefs,
) -> Vec<SubtitleEntry> {
    let clean_imdb = imdb_id.split(':').next().unwrap_or(imdb_id).to_string();
    let cache_key = format!(
        "{media_type}:{clean_imdb}:{season:?}:{episode:?}:{}:os{}:sdb{}:gd{}:a{}",
        movie_hash.unwrap_or(""),
        providers.opensubtitles as u8,
        providers.subtitledb as u8,
        providers.gestdown as u8,
        user_addons.len(),
    );

    if let Ok(map) = sub_search_cache().read() {
        if let Some((at, list)) = map.get(&cache_key) {
            if at.elapsed().as_secs() < 900 && !list.is_empty() {
                let mut res = list.clone();
                for item in &mut res {
                    let (sc, tags, warn) = score_subtitle_for_stream(&item.name, "", stream_name, 56, item.hash_match);
                    item.score = sc;
                    item.tags = tags;
                    item.warning = warn;
                }
                res.sort_by(|a, b| {
                    b.hash_match
                        .cmp(&a.hash_match)
                        .then_with(|| b.score.cmp(&a.score))
                        .then_with(|| (b.lang == "tr").cmp(&(a.lang == "tr")))
                });
                return res;
            }
        }
    }

    let numeric = clean_imdb.trim_start_matches("tt").to_string();
    let stremio_id = match (season, episode) {
        (Some(s), Some(e)) => format!("{clean_imdb}:{s}:{e}"),
        _ => clean_imdb.clone(),
    };
    let enc_id = urlencoding::encode(&stremio_id).into_owned();
    let mtype = if season.is_some() && episode.is_some() { "series" } else { media_type }.to_string();
    let st_name = stream_name.to_string();

    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<SubtitleEntry>>(24);

    // 0. TIER 1: Exact 64-bit OpenSubtitles moviehash search (TR + EN!)
    if providers.opensubtitles {
        if let (Some(hash), Some(size)) = (movie_hash, movie_bytesize) {
            for lang_code in ["tur", "eng"] {
                let cli = client.clone();
                let h = hash.to_string();
                let sn = st_name.clone();
                let tx_h = tx.clone();
                tokio::spawn(async move {
                    let mut out = Vec::new();
                    let url = format!("https://rest.opensubtitles.org/search/moviebytesize-{size}/moviehash-{h}/sublanguageid-{lang_code}");
                    if let Ok(r) = cli
                        .get(&url)
                        .header("X-User-Agent", "TemporaryUserAgent")
                        .header("User-Agent", "TemporaryUserAgent")
                        .timeout(Duration::from_millis(4200))
                        .send()
                        .await
                    {
                        if let Ok(Value::Array(arr)) = r.json::<Value>().await {
                            for (i, s) in arr.into_iter().take(12).enumerate() {
                                let Some(fid) = s.get("IDSubtitleFile").and_then(|v| v.as_str()) else { continue };
                                let dl_url = format!("https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/{fid}");
                                let lang = normalize_lang(s.get("SubLanguageID").and_then(|v| v.as_str()).unwrap_or(lang_code));
                                let name = s
                                    .get("MovieReleaseName")
                                    .or_else(|| s.get("SubFileName"))
                                    .and_then(|v| v.as_str())
                                    .map(|x| x.to_string())
                                    .unwrap_or_else(|| format!("OpenSubtitles Hash · {} #{}", lang.to_uppercase(), i + 1));
                                let matched_by = s.get("MatchedBy").and_then(|v| v.as_str()).unwrap_or("");
                                let is_exact = matched_by.eq_ignore_ascii_case("moviehash") || true;
                                let (score, tags, warning) = score_subtitle_for_stream(&name, "", &sn, 62, is_exact);
                                out.push(SubtitleEntry {
                                    id: format!("oshash-{fid}"),
                                    url: dl_url,
                                    lang,
                                    name,
                                    provider: "OPENSUBTITLES HASH".to_string(),
                                    score,
                                    tags,
                                    hash_match: is_exact,
                                    warning,
                                });
                            }
                        }
                    }
                    let _ = tx_h.send(out).await;
                });
            }
        }
    }

    // 1. OpenSubtitles v3 (with videoHash & videoSize hints when available!)
    if providers.opensubtitles {
        let c1 = client.clone();
        let extra = match (movie_hash, movie_bytesize) {
            (Some(h), Some(sz)) => format!("/videoHash={h}&videoSize={sz}"),
            _ => String::new(),
        };
        let url1 = format!("https://opensubtitles-v3.strem.io/subtitles/{mtype}/{enc_id}{extra}.json");
        let sn1 = st_name.clone();
        let tx1 = tx.clone();
        tokio::spawn(async move {
            let mut out = Vec::new();
            let mut tr_n = 0usize;
            let mut en_n = 0usize;
            if let Ok(r) = c1.get(&url1).timeout(Duration::from_millis(4500)).send().await {
                if let Ok(val) = r.json::<Value>().await {
                    if let Some(arr) = val.get("subtitles").and_then(|v| v.as_array()) {
                        for (i, s) in arr.iter().enumerate() {
                            let Some(u) = s.get("url").and_then(|v| v.as_str()) else { continue };
                            let lang = normalize_lang(s.get("lang").and_then(|v| v.as_str()).unwrap_or("und"));
                            if lang == "tr" {
                                if tr_n >= 24 { continue; }
                                tr_n += 1;
                            } else if lang == "en" {
                                if en_n >= 20 { continue; }
                                en_n += 1;
                            } else {
                                continue;
                            }
                            let name = s
                                .get("movieReleaseName")
                                .or_else(|| s.get("subtitleFileName"))
                                .and_then(|v| v.as_str())
                                .map(|x| x.to_string())
                                .unwrap_or_else(|| format!("OpenSubtitles v3 · {} #{}", lang.to_uppercase(), i + 1));
                            let grp = s.get("releaseGroup").and_then(|v| v.as_str()).unwrap_or("");
                            let is_hash = s.get("m").and_then(|v| v.as_str()) == Some("h");
                            let (score, tags, warning) = score_subtitle_for_stream(&name, grp, &sn1, 56, is_hash);
                            out.push(SubtitleEntry {
                                id: format!("osv3-{}", s.get("id").and_then(|v| v.as_str()).unwrap_or(&i.to_string())),
                                url: u.to_string(),
                                lang,
                                name,
                                provider: "OPENSUBTITLES V3".to_string(),
                                score,
                                tags,
                                hash_match: is_hash,
                                warning,
                            });
                        }
                    }
                }
            }
            let _ = tx1.send(out).await;
        });
    }

    // 2. OpenSubtitles REST IMDb search (TR + EN dedicated)
    if providers.opensubtitles {
        for lang_code in ["tur", "eng"] {
            let cli = client.clone();
            let num = numeric.clone();
            let sn = st_name.clone();
            let tx_r = tx.clone();
            tokio::spawn(async move {
                let mut out = Vec::new();
                let path = match (season, episode) {
                    (Some(s), Some(e)) => format!("episode-{e}/imdbid-{num}/season-{s}/sublanguageid-{lang_code}"),
                    _ => format!("imdbid-{num}/sublanguageid-{lang_code}"),
                };
                let url = format!("https://rest.opensubtitles.org/search/{path}");
                if let Ok(r) = cli
                    .get(&url)
                    .header("X-User-Agent", "TemporaryUserAgent")
                    .header("User-Agent", "TemporaryUserAgent")
                    .timeout(Duration::from_millis(4500))
                    .send()
                    .await
                {
                    if let Ok(Value::Array(arr)) = r.json::<Value>().await {
                        for (i, s) in arr.into_iter().take(20).enumerate() {
                            let Some(fid) = s.get("IDSubtitleFile").and_then(|v| v.as_str()) else { continue };
                            let dl_url = format!("https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/{fid}");
                            let lang = normalize_lang(s.get("SubLanguageID").and_then(|v| v.as_str()).unwrap_or(lang_code));
                            let name = s
                                .get("MovieReleaseName")
                                .or_else(|| s.get("SubFileName"))
                                .and_then(|v| v.as_str())
                                .map(|x| x.to_string())
                                .unwrap_or_else(|| format!("OpenSubtitles · {} #{}", lang.to_uppercase(), i + 1));
                            let dl_cnt = s.get("SubDownloadsCnt").and_then(|v| v.as_str()).and_then(|x| x.parse::<i32>().ok()).unwrap_or(0);
                            let bonus = if dl_cnt > 250 { 3 } else if dl_cnt > 50 { 1 } else { 0 };
                            let (mut score, tags, warning) = score_subtitle_for_stream(&name, "", &sn, 57, false);
                            score = (score + bonus).min(98);
                            out.push(SubtitleEntry {
                                id: format!("osrest-{fid}"),
                                url: dl_url,
                                lang,
                                name,
                                provider: "OPENSUBTITLES REST".to_string(),
                                score,
                                tags,
                                hash_match: false,
                                warning,
                            });
                        }
                    }
                }
                let _ = tx_r.send(out).await;
            });
        }
    }

    // 3. SubtitleDB
    if providers.subtitledb {
        let c4 = client.clone();
        let url4 = format!("https://api.thesubtitledb.org/integrations/stremio/subtitles/{mtype}/{enc_id}.json");
        let sn4 = st_name.clone();
        let tx4 = tx.clone();
        tokio::spawn(async move {
            let mut out = Vec::new();
            let mut tr_n = 0usize;
            let mut en_n = 0usize;
            if let Ok(r) = c4.get(&url4).timeout(Duration::from_millis(4200)).send().await {
                if let Ok(val) = r.json::<Value>().await {
                    if let Some(arr) = val.get("subtitles").and_then(|v| v.as_array()) {
                        for (i, s) in arr.iter().enumerate() {
                            let Some(u) = s.get("url").and_then(|v| v.as_str()) else { continue };
                            let lang = normalize_lang(s.get("lang").and_then(|v| v.as_str()).unwrap_or("und"));
                            if lang == "tr" {
                                if tr_n >= 20 { continue; }
                                tr_n += 1;
                            } else if lang == "en" {
                                if en_n >= 15 { continue; }
                                en_n += 1;
                            } else {
                                continue;
                            }
                            let name = s
                                .get("title")
                                .or_else(|| s.get("subtitleFileName"))
                                .and_then(|v| v.as_str())
                                .map(|x| x.to_string())
                                .unwrap_or_else(|| format!("SubtitleDB · {} #{}", lang.to_uppercase(), i + 1));
                            let (score, tags, warning) = score_subtitle_for_stream(&name, "", &sn4, 55, false);
                            out.push(SubtitleEntry {
                                id: format!("sdb-{}", s.get("id").and_then(|v| v.as_str()).unwrap_or(&i.to_string())),
                                url: u.to_string(),
                                lang,
                                name,
                                provider: "SUBTITLEDB".to_string(),
                                score,
                                tags,
                                hash_match: false,
                                warning,
                            });
                        }
                    }
                }
            }
            let _ = tx4.send(out).await;
        });
    }

    // 3B. Optional Gestdown / Addic7ed Official Public JSON API (TV series opt-in provider!)
    if providers.gestdown {
        if let (Some(s_num), Some(e_num)) = (season, episode) {
            let show_title_clean = title_hint
                .unwrap_or("")
                .split('—')
                .next()
                .unwrap_or("")
                .split('(')
                .next()
                .unwrap_or("")
                .trim()
                .to_string();
            if !show_title_clean.is_empty() {
                let cached_gd = db.cache_get(&format!("gestdown_show:{clean_imdb}")).map(|(v, _)| v);
                let db_gd = Arc::clone(&db);
                let gd_cache_key = format!("gestdown_show:{clean_imdb}");
                let cli = client.clone();
                let sn = st_name.clone();
                let tx_gd = tx.clone();
                let title_q = show_title_clean.clone();
                tokio::spawn(async move {
                    let mut out = Vec::new();
                    let show_id = if let Some(cid) = cached_gd.filter(|x| !x.is_empty() && x != "__NONE__") {
                        Some(cid)
                    } else {
                        let s_url = format!("https://api.gestdown.info/shows/search/{}", urlencoding::encode(&title_q));
                        let found_id = if let Ok(r) = cli
                            .get(&s_url)
                            .header("User-Agent", "ZapCine/4.0")
                            .timeout(Duration::from_millis(3800))
                            .send()
                            .await
                        {
                            if let Ok(val) = r.json::<Value>().await {
                                let t_low = title_q.to_lowercase();
                                val.get("shows").and_then(|v| v.as_array()).and_then(|arr| {
                                    arr.iter()
                                        .filter(|sh| {
                                            let n = sh.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
                                            let base = n.split('(').next().unwrap_or("").trim();
                                            base == t_low || n.starts_with(&t_low)
                                        })
                                        .max_by_key(|sh| {
                                            let seasons_ok = sh
                                                .get("seasons")
                                                .and_then(|v| v.as_array())
                                                .map(|a| a.iter().any(|x| x.as_u64() == Some(s_num as u64)))
                                                .unwrap_or(false) as i32;
                                            let nb = sh.get("nbSeasons").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                                            seasons_ok * 100 + nb
                                        })
                                        .and_then(|sh| sh.get("id").and_then(|v| v.as_str()).map(|x| x.to_string()))
                                })
                            } else {
                                None
                            }
                        } else {
                            None
                        };
                        if let Some(ref fid) = found_id {
                            db_gd.cache_set(&gd_cache_key, fid, 86_400 * 30);
                        }
                        found_id
                    };

                    if let Some(sid) = show_id {
                        for (gd_lang, norm_lang) in [("Turkish", "tr"), ("English", "en")] {
                            let ep_url = format!("https://api.gestdown.info/subtitles/get/{sid}/{s_num}/{e_num}/{gd_lang}");
                            if let Ok(r) = cli
                                .get(&ep_url)
                                .header("User-Agent", "ZapCine/4.0")
                                .timeout(Duration::from_millis(3800))
                                .send()
                                .await
                            {
                                if let Ok(val) = r.json::<Value>().await {
                                    if let Some(arr) = val.get("matchingSubtitles").and_then(|v| v.as_array()) {
                                        for (i, sub) in arr.iter().take(12).enumerate() {
                                            let Some(dl_uri) = sub.get("downloadUri").and_then(|v| v.as_str()) else { continue };
                                            let dl_url = if dl_uri.starts_with("http") {
                                                dl_uri.to_string()
                                            } else {
                                                format!("https://api.gestdown.info{dl_uri}")
                                            };
                                            let ver = sub.get("version").and_then(|v| v.as_str()).unwrap_or("WEB-DL");
                                            let hi = sub.get("hearingImpaired").and_then(|v| v.as_bool()).unwrap_or(false);
                                            let name = format!(
                                                "{title_q} S{s_num:02}E{e_num:02} · {ver}{}",
                                                if hi { " (SDH)" } else { "" }
                                            );
                                            let (score, tags, warning) = score_subtitle_for_stream(&name, ver, &sn, 60, false);
                                            out.push(SubtitleEntry {
                                                id: format!("gd-{norm_lang}-{i}-{}", sub.get("subtitleId").and_then(|v| v.as_str()).unwrap_or("")),
                                                url: dl_url,
                                                lang: norm_lang.to_string(),
                                                name,
                                                provider: "GESTDOWN".to_string(),
                                                score,
                                                tags,
                                                hash_match: false,
                                                warning,
                                            });
                                        }
                                    }
                                }
                            }
                        }
                    }
                    let _ = tx_gd.send(out).await;
                });
            }
        }
    }

    // 4. User's installed open HTTP+JSON subtitle addons (SubSense, OpenSubtitles PRO, local/community bridges...)
    let mut seen_bases = HashSet::new();
    for addon in user_addons {
        let Some(transport) = addon.get("transportUrl").and_then(|v| v.as_str()) else { continue };
        let base = transport.trim_end_matches("/manifest.json").trim_end_matches('/').to_string();
        if base.contains("opensubtitles-v3.strem.io")
            || base.contains("opensubtitles.strem.io")
            || base.contains("thesubtitledb.org")
            || !seen_bases.insert(base.clone())
        {
            continue;
        }
        let supports_sub = addon
            .pointer("/manifest/resources")
            .and_then(|r| r.as_array())
            .map(|arr| {
                arr.iter().any(|x| {
                    x.as_str() == Some("subtitles")
                        || x.get("name").and_then(|n| n.as_str()) == Some("subtitles")
                })
            })
            .unwrap_or(false);
        if !supports_sub {
            continue;
        }
        let addon_name = addon
            .pointer("/manifest/name")
            .and_then(|v| v.as_str())
            .unwrap_or("SUBTITLE ADDON")
            .to_uppercase();
        let cli = client.clone();
        // Keep raw colons for Stremio addons that expect /series/tt123:2:15.json, which also works on SubSense & local bridges
        let url = format!("{base}/subtitles/{mtype}/{enc_id}.json");
        let sn = st_name.clone();
        let tx_a = tx.clone();
        tokio::spawn(async move {
            let mut out = Vec::new();
            let mut tr_n = 0usize;
            let mut en_n = 0usize;
            if let Ok(r) = cli
                .get(&url)
                .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
                .timeout(Duration::from_millis(5500))
                .send()
                .await
            {
                if let Ok(val) = r.json::<Value>().await {
                    if let Some(arr) = val.get("subtitles").and_then(|v| v.as_array()) {
                        for (i, s) in arr.iter().enumerate() {
                            let Some(u) = s.get("url").and_then(|v| v.as_str()) else { continue };
                            if u.contains("invalid-addon-config") || u.contains("error-subtitle") {
                                continue;
                            }
                            let lang = normalize_lang(s.get("lang").and_then(|v| v.as_str()).unwrap_or("und"));
                            if lang == "tr" {
                                if tr_n >= 28 { continue; }
                                tr_n += 1;
                            } else if lang == "en" {
                                if en_n >= 18 { continue; }
                                en_n += 1;
                            } else {
                                continue;
                            }
                            let name = s
                                .get("title")
                                .or_else(|| s.get("movieReleaseName"))
                                .or_else(|| s.get("subtitleFileName"))
                                .and_then(|v| v.as_str())
                                .map(|x| x.trim().to_string())
                                .filter(|x| !x.is_empty())
                                .unwrap_or_else(|| format!("{addon_name} · {} #{}", lang.to_uppercase(), i + 1));
                            let base_score = if u.starts_with("http://127.0.0.1") { 61 } else { 58 };
                            let (score, tags, warning) = score_subtitle_for_stream(&name, "", &sn, base_score, false);
                            out.push(SubtitleEntry {
                                id: format!("addon-{addon_name}-{lang}-{i}"),
                                url: u.to_string(),
                                lang,
                                name,
                                provider: addon_name.clone(),
                                score,
                                tags,
                                hash_match: false,
                                warning,
                            });
                        }
                    }
                }
            }
            let _ = tx_a.send(out).await;
        });
    }

    // 5. Optional SubDL API v1 (when user configures free API key in Settings!)
    if let Some(skey) = subdl_key.filter(|s| !s.trim().is_empty()) {
        let cli = client.clone();
        let key = skey.trim().to_string();
        let cid = clean_imdb.clone();
        let sn = st_name.clone();
        let tx_sd = tx.clone();
        tokio::spawn(async move {
            let mut out = Vec::new();
            let mut url = format!(
                "https://api.subdl.com/api/v1/subtitles?api_key={}&imdb_id={cid}&languages=TR,EN",
                urlencoding::encode(&key)
            );
            if let (Some(s), Some(e)) = (season, episode) {
                url.push_str(&format!("&season_number={s}&episode_number={e}&type=tv"));
            } else {
                url.push_str("&type=movie");
            }
            if let Ok(r) = cli.get(&url).timeout(Duration::from_millis(4500)).send().await {
                if let Ok(val) = r.json::<Value>().await {
                    if let Some(arr) = val.get("subtitles").and_then(|v| v.as_array()) {
                        for (i, s) in arr.iter().take(20).enumerate() {
                            let Some(rel_url) = s.get("url").and_then(|v| v.as_str()) else { continue };
                            let dl_url = if rel_url.starts_with("http") {
                                rel_url.to_string()
                            } else {
                                format!("https://dl.subdl.com{rel_url}")
                            };
                            let lang = normalize_lang(s.get("language").or_else(|| s.get("lang")).and_then(|v| v.as_str()).unwrap_or("tr"));
                            let name = s
                                .get("release_name")
                                .or_else(|| s.get("name"))
                                .and_then(|v| v.as_str())
                                .map(|x| x.to_string())
                                .unwrap_or_else(|| format!("SubDL · {} #{}", lang.to_uppercase(), i + 1));
                            let (score, tags, warning) = score_subtitle_for_stream(&name, "", &sn, 60, false);
                            out.push(SubtitleEntry {
                                id: format!("subdl-{i}"),
                                url: dl_url,
                                lang,
                                name,
                                provider: "SUBDL".to_string(),
                                score,
                                tags,
                                hash_match: false,
                                warning,
                            });
                        }
                    }
                }
            }
            let _ = tx_sd.send(out).await;
        });
    }

    // 6. Optional OpenSubtitles.com REST v1 API (fresher 2026–2027 uploads when API key configured!)
    if let Some(okey) = oscom_key.filter(|s| !s.trim().is_empty()) {
        let cli = client.clone();
        let key = okey.trim().to_string();
        let num = numeric.clone();
        let sn = st_name.clone();
        let tx_oc = tx.clone();
        tokio::spawn(async move {
            let mut out = Vec::new();
            let mut url = format!("https://api.opensubtitles.com/api/v1/subtitles?imdb_id={num}&languages=tr,en");
            if let (Some(s), Some(e)) = (season, episode) {
                url.push_str(&format!("&season_number={s}&episode_number={e}"));
            }
            if let Ok(r) = cli
                .get(&url)
                .header("Api-Key", &key)
                .header("User-Agent", "ZapCine v4.0")
                .timeout(Duration::from_millis(4500))
                .send()
                .await
            {
                if let Ok(val) = r.json::<Value>().await {
                    if let Some(arr) = val.get("data").and_then(|v| v.as_array()) {
                        for (i, item) in arr.iter().take(20).enumerate() {
                            let attrs = match item.get("attributes") { Some(a) => a, None => continue };
                            let fid = attrs
                                .pointer("/files/0/file_id")
                                .and_then(|v| v.as_i64())
                                .map(|n| n.to_string());
                            let Some(fid_str) = fid else { continue };
                            let dl_url = format!("https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/{fid_str}");
                            let lang = normalize_lang(attrs.get("language").and_then(|v| v.as_str()).unwrap_or("tr"));
                            let name = attrs
                                .get("release")
                                .or_else(|| attrs.pointer("/files/0/file_name"))
                                .and_then(|v| v.as_str())
                                .map(|x| x.to_string())
                                .unwrap_or_else(|| format!("OpenSubtitles.com · {} #{}", lang.to_uppercase(), i + 1));
                            let (score, tags, warning) = score_subtitle_for_stream(&name, "", &sn, 61, false);
                            out.push(SubtitleEntry {
                                id: format!("oscom-{fid_str}"),
                                url: dl_url,
                                lang,
                                name,
                                provider: "OPENSUBTITLES.COM".to_string(),
                                score,
                                tags,
                                hash_match: false,
                                warning,
                            });
                        }
                    }
                }
            }
            let _ = tx_oc.send(out).await;
        });
    }
    drop(tx);

    let mut seen_urls = HashMap::<String, usize>::new();
    let mut seen_names = HashMap::<String, usize>::new();
    let mut merged: Vec<SubtitleEntry> = Vec::new();
    let deadline = tokio::time::sleep(Duration::from_millis(5800));
    tokio::pin!(deadline);

    let url_priority = |item: &SubtitleEntry| -> i32 {
        let mut p = if item.hash_match { 100 } else { 0 };
        if item.url.starts_with("http://127.0.0.1") {
            p += 35;
        } else if item.url.contains("subs5.strem.io") || item.url.contains("api.gestdown.info") {
            p += 25;
        } else if item.url.contains("dl.opensubtitles.org") || item.url.contains("dl.subdl.com") {
            p += 15;
        }
        p + (item.score / 10)
    };

    loop {
        tokio::select! {
            _ = &mut deadline => break,
            maybe = rx.recv() => {
                match maybe {
                    Some(list) => {
                        for item in list {
                            let dedupe_key = canonical_sub_url_key(&item.url);
                            let name_key = normalize_release_dedupe_key(&item.lang, &item.name);
                            let existing_idx = seen_urls
                                .get(&dedupe_key)
                                .copied()
                                .or_else(|| name_key.as_ref().and_then(|nk| seen_names.get(nk).copied()));

                            if let Some(idx) = existing_idx {
                                if url_priority(&item) > url_priority(&merged[idx]) {
                                    merged[idx] = item;
                                }
                                seen_urls.insert(dedupe_key, idx);
                                if let Some(nk) = name_key {
                                    seen_names.insert(nk, idx);
                                }
                            } else {
                                let idx = merged.len();
                                seen_urls.insert(dedupe_key, idx);
                                if let Some(nk) = name_key {
                                    seen_names.insert(nk, idx);
                                }
                                merged.push(item);
                            }
                        }
                    }
                    None => break,
                }
            }
        }
    }

    merged.sort_by(|a, b| {
        b.hash_match
            .cmp(&a.hash_match)
            .then_with(|| b.score.cmp(&a.score))
            .then_with(|| (b.lang == "tr").cmp(&(a.lang == "tr")))
    });

    if !merged.is_empty() {
        if let Ok(mut map) = sub_search_cache().write() {
            if map.len() > 80 {
                map.clear();
            }
            map.insert(cache_key, (Instant::now(), merged.clone()));
        }
    }
    merged
}

pub fn decode_subtitle_bytes(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.trim_start_matches('\u{feff}').to_string(),
        Err(_) => {
            let (cow, _, _) = WINDOWS_1254.decode(bytes);
            cow.trim_start_matches('\u{feff}').to_string()
        }
    }
}

fn parse_ts(raw: &str) -> Option<f64> {
    let clean = raw.trim().replace(',', ".");
    let parts: Vec<&str> = clean.split(':').collect();
    if parts.len() == 3 {
        let h: f64 = parts[0].parse().ok()?;
        let m: f64 = parts[1].parse().ok()?;
        let s: f64 = parts[2].parse().ok()?;
        Some(h * 3600.0 + m * 60.0 + s)
    } else if parts.len() == 2 {
        let m: f64 = parts[0].parse().ok()?;
        let s: f64 = parts[1].parse().ok()?;
        Some(m * 60.0 + s)
    } else {
        None
    }
}

pub fn parse_subtitle_text(text: &str, clean_sdh: bool) -> Vec<SubCue> {
    let norm = text.replace("\r\n", "\n").replace('\r', "\n");
    let ass = ass_re();
    let font = font_re();
    let sdh_br = sdh_br_re();
    let sdh_pr = sdh_pr_re();
    let ad = ad_re();
    let tag = tag_re();

    let mut cues = Vec::new();
    for block in norm.split("\n\n") {
        let lines: Vec<&str> = block.trim().lines().collect();
        let Some(ts_idx) = lines.iter().position(|l| l.contains("-->")) else { continue };
        let mut sp = lines[ts_idx].split("-->");
        let Some(a) = sp.next() else { continue };
        let Some(b) = sp.next() else { continue };
        let b_first = b.trim().split_whitespace().next().unwrap_or("");
        let (Some(start), Some(end)) = (parse_ts(a), parse_ts(b_first)) else { continue };
        if end <= start {
            continue;
        }

        let mut body = lines[ts_idx + 1..].join("\n");
        body = ass.replace_all(&body, "").to_string();
        body = font.replace_all(&body, "").to_string();
        if clean_sdh {
            if ad.is_match(&body) {
                continue;
            }
            body = sdh_br.replace_all(&body, "").to_string();
            body = sdh_pr.replace_all(&body, "").to_string();
            body = body.replace('♪', "");
        }
        let trimmed = body.trim();
        if trimmed.is_empty() {
            continue;
        }

        let raw_text = tag.replace_all(trimmed, " ").split_whitespace().collect::<Vec<_>>().join(" ");
        let safe_html = trimmed
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace("&lt;i&gt;", "<i>")
            .replace("&lt;/i&gt;", "</i>")
            .replace("&lt;b&gt;", "<b>")
            .replace("&lt;/b&gt;", "</b>")
            .replace('\n', "<br>");

        cues.push(SubCue {
            start,
            end,
            html: safe_html,
            raw_text,
        });
    }
    cues.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
    cues
}

pub async fn download_and_parse(client: &Client, url: &str, clean_sdh: bool) -> Result<Vec<SubCue>, String> {
    let bytes = client
        .get(url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("Altyazı indirilemedi: {e}"))?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;

    // Handle ZIP-packaged subtitles (e.g. SubDL .zip archives) transparently!
    let raw_bytes: Vec<u8> = if bytes.len() > 4 && &bytes[0..2] == b"PK" {
        extract_first_sub_from_zip_bytes(bytes.to_vec()).await?
    } else {
        bytes.to_vec()
    };

    let text = decode_subtitle_bytes(&raw_bytes);
    let cues = parse_subtitle_text(&text, clean_sdh);
    if cues.is_empty() {
        return Err("Boş veya geçersiz altyazı dosyası".to_string());
    }
    Ok(cues)
}

async fn extract_first_sub_from_zip_bytes(zip_bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let tmp = std::env::temp_dir().join(format!(
            "cc_sub_{}.zip",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::write(&tmp, &zip_bytes).map_err(|e| e.to_string())?;
        let out_txt = tmp.with_extension("srt");
        let ps = format!(
            "Add-Type -AssemblyName System.IO.Compression.FileSystem; \
             $z=[System.IO.Compression.ZipFile]::OpenRead('{}'); \
             $e=$z.Entries | Where-Object {{ $_.Name -match '\\.(srt|vtt|ass)$' }} | Select-Object -First 1; \
             if($e){{ $s=$e.Open(); $fs=[System.IO.File]::Create('{}'); $s.CopyTo($fs); $fs.Close(); $s.Close() }}; \
             $z.Dispose()",
            tmp.to_string_lossy().replace('\'', "''"),
            out_txt.to_string_lossy().replace('\'', "''")
        );
        let mut cmd = std::process::Command::new("powershell");
        cmd.args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &ps]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let _ = cmd.output();
        let data = std::fs::read(&out_txt).map_err(|_| "ZIP arşivi içinde .srt/.vtt dosyası bulunamadı".to_string());
        let _ = std::fs::remove_file(&tmp);
        let _ = std::fs::remove_file(&out_txt);
        data
    })
    .await
    .map_err(|e| e.to_string())?
}

pub async fn translate_en_to_tr(client: &Client, text: &str) -> Result<String, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let slice: String = trimmed.chars().take(1600).collect();
    let enc = urlencoding::encode(&slice).into_owned();

    // Primary: Google Chrome-ext neural translate endpoint (fast, fluent multi-sentence Turkish, zero key)
    let g_url = format!("https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=en&tl=tr&q={enc}");
    if let Ok(resp) = client
        .get(&g_url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
        .timeout(Duration::from_secs(5))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<Value>().await {
                if let Some(s) = val.as_str() {
                    if !s.trim().is_empty() {
                        return Ok(s.trim().to_string());
                    }
                } else if let Some(arr) = val.as_array() {
                    let joined: String = arr
                        .iter()
                        .filter_map(|item| {
                            item.as_str()
                                .or_else(|| item.as_array().and_then(|a| a.first()).and_then(|x| x.as_str()))
                        })
                        .collect::<Vec<_>>()
                        .join(" ");
                    if !joined.trim().is_empty() {
                        return Ok(joined.trim().to_string());
                    }
                }
            }
        }
    }

    // Fallback: MyMemory (420 char limit)
    let enc_mm = urlencoding::encode(&trimmed.chars().take(420).collect::<String>()).into_owned();
    let url = format!("https://api.mymemory.translated.net/get?q={enc_mm}&langpair=en|tr");
    let val: Value = client
        .get(&url)
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let tr = val
        .pointer("/responseData/translatedText")
        .and_then(|v| v.as_str())
        .unwrap_or(trimmed)
        .to_string();
    if tr.to_uppercase().contains("MYMEMORY WARNING") {
        return Ok(trimmed.to_string());
    }
    Ok(tr)
}

/// Phase 5: Parallel lookahead batch translation with SQLite persistent cache (zero lag!)
pub async fn translate_batch_cached(
    client: &Client,
    db: &crate::db::AppDb,
    texts: Vec<String>,
) -> HashMap<String, String> {
    let mut results = HashMap::new();
    let mut missing = Vec::new();

    for t in texts.into_iter().take(24) {
        let clean = t.trim().to_string();
        if clean.is_empty() {
            continue;
        }
        let cache_key = format!("tr_en:{clean}");
        if let Some((cached, _)) = db.cache_get(&cache_key) {
            results.insert(clean, cached);
        } else if !missing.contains(&clean) {
            missing.push(clean);
        }
    }

    let mut handles = Vec::new();
    for line in missing {
        let cli = client.clone();
        handles.push(tokio::spawn(async move {
            let tr = translate_en_to_tr(&cli, &line).await.ok()?;
            Some((line, tr))
        }));
    }

    for h in handles {
        if let Ok(Some((src, tr))) = h.await {
            db.cache_set(&format!("tr_en:{src}"), &tr, 86400 * 30);
            results.insert(src, tr);
        }
    }
    results
}

/// Checks whether cue `a` and cue `b` form one split English sentence across consecutive cues.
fn should_stitch_cues(a: &SubCue, b: &SubCue) -> bool {
    let ta = a.raw_text.trim();
    let tb = b.raw_text.trim();
    if ta.is_empty() || tb.is_empty() {
        return false;
    }
    if (b.start - a.end) > 1.65 {
        return false;
    }
    if ta.starts_with('-') || tb.starts_with('-') {
        return false;
    }
    let last = ta.chars().last().unwrap_or('.');
    if matches!(last, '.' | '!' | '?' | '…' | '"' | '\'' | ']' | ')') {
        return false;
    }
    // Continuation if next cue starts lowercase or previous cue ends with comma / connector
    let first_b = tb.chars().next().unwrap_or('A');
    first_b.is_lowercase() || last == ','
}

/// Splits a translated sentence proportionally back into two cue parts at the nearest word boundary.
pub fn split_translated_proportionally(translated: &str, len_a: usize, len_b: usize) -> (String, String) {
    let words: Vec<&str> = translated.split_whitespace().collect();
    if words.len() <= 1 {
        return (translated.trim().to_string(), String::new());
    }
    let total_orig = (len_a + len_b).max(1) as f64;
    let target_ratio = (len_a as f64 / total_orig).clamp(0.22, 0.78);
    let total_chars = translated.len().max(1) as f64;
    let target_chars = total_chars * target_ratio;

    let mut best_split = 1usize;
    let mut best_diff = f64::INFINITY;
    let mut acc = 0usize;
    for (idx, w) in words.iter().enumerate().take(words.len() - 1) {
        acc += w.len() + if idx > 0 { 1 } else { 0 };
        let diff = (acc as f64 - target_chars).abs();
        if diff < best_diff {
            best_diff = diff;
            best_split = idx + 1;
        }
    }
    (
        words[..best_split].join(" "),
        words[best_split..].join(" "),
    )
}

async fn translate_lines_via_gemini(
    client: &Client,
    api_key: &str,
    lines: &[String],
    title_hint: Option<&str>,
) -> Result<Vec<String>, String> {
    let show = title_hint.unwrap_or("TV Series / Movie");
    let prompt = format!(
        "Translate these subtitle lines from English to natural, fluent Turkish for \"{show}\". \
         Keep character/place proper names untouched. Return ONLY a raw JSON array of strings of the EXACT same length ({}), in order, with no markdown.\n{}",
        lines.len(),
        serde_json::to_string(lines).unwrap_or_default()
    );
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key={}",
        urlencoding::encode(api_key)
    );
    let body = serde_json::json!({
        "contents": [{ "parts": [{ "text": prompt }] }],
        "generationConfig": { "temperature": 0.2, "responseMimeType": "application/json" }
    });
    let resp: Value = client
        .post(&url)
        .json(&body)
        .timeout(Duration::from_secs(9))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let raw = resp
        .pointer("/candidates/0/content/parts/0/text")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Gemini yanıtı okunamadı".to_string())?;
    let parsed: Vec<String> = serde_json::from_str(raw.trim()).map_err(|e| e.to_string())?;
    if parsed.len() == lines.len() {
        Ok(parsed)
    } else {
        Err("Gemini satır sayısı uyuşmadı".to_string())
    }
}

async fn translate_lines_via_deepl(
    client: &Client,
    api_key: &str,
    lines: &[String],
) -> Result<Vec<String>, String> {
    let endpoint = if api_key.trim().ends_with(":fx") {
        "https://api-free.deepl.com/v2/translate"
    } else {
        "https://api.deepl.com/v2/translate"
    };
    let body = serde_json::json!({
        "text": lines,
        "source_lang": "EN",
        "target_lang": "TR"
    });
    let resp: Value = client
        .post(endpoint)
        .header("Authorization", format!("DeepL-Auth-Key {}", api_key.trim()))
        .json(&body)
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let arr = resp
        .get("translations")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "DeepL yanıtı alınamadı".to_string())?;
    let out: Vec<String> = arr
        .iter()
        .map(|x| x.get("text").and_then(|t| t.as_str()).unwrap_or("").to_string())
        .collect();
    if out.len() == lines.len() {
        Ok(out)
    } else {
        Err("DeepL satır sayısı uyuşmadı".to_string())
    }
}

/// Smart Sentence-Stitched EN -> TR translator:
/// - Default: 100% FREE 0-token Google NMT + sentence stitching across split cues + 30d SQLite cache.
/// - Optional: if user saved their own `cc_gemini_key` or `cc_deepl_key` in Settings, uses it with graceful fallback.
pub async fn translate_cues_stitched(
    client: &Client,
    db: &crate::db::AppDb,
    cues: Vec<SubCue>,
    title_hint: Option<&str>,
) -> HashMap<String, String> {
    let mut results = HashMap::new();
    let mut units: Vec<(String, Vec<(String, usize)>)> = Vec::new(); // (combined_en, [(orig_raw_text, char_len)])

    let mut i = 0usize;
    let max_cues = cues.len().min(28);
    while i < max_cues {
        let a = &cues[i];
        let ra = a.raw_text.trim().to_string();
        if ra.is_empty() {
            i += 1;
            continue;
        }
        if i + 1 < max_cues && should_stitch_cues(a, &cues[i + 1]) {
            let rb = cues[i + 1].raw_text.trim().to_string();
            let cache_a = db.cache_get(&format!("tr_en:{ra}"));
            let cache_b = db.cache_get(&format!("tr_en:{rb}"));
            if let (Some((ta, _)), Some((tb, _))) = (cache_a, cache_b) {
                results.insert(ra, ta);
                results.insert(rb, tb);
            } else {
                let merged = format!("{ra} {rb}");
                units.push((merged, vec![(ra.clone(), ra.len()), (rb.clone(), rb.len())]));
            }
            i += 2;
        } else {
            if let Some((cached, _)) = db.cache_get(&format!("tr_en:{ra}")) {
                results.insert(ra, cached);
            } else {
                units.push((ra.clone(), vec![(ra.clone(), ra.len())]));
            }
            i += 1;
        }
    }

    if units.is_empty() {
        return results;
    }

    let gemini_key = db.get("cc_gemini_key").ok().flatten().filter(|s| !s.trim().is_empty());
    let deepl_key = db.get("cc_deepl_key").ok().flatten().filter(|s| !s.trim().is_empty());
    let src_lines: Vec<String> = units.iter().map(|u| u.0.clone()).collect();

    let mut translated_vec: Option<Vec<String>> = None;
    if let Some(gk) = gemini_key {
        if let Ok(v) = translate_lines_via_gemini(client, &gk, &src_lines, title_hint).await {
            translated_vec = Some(v);
        }
    }
    if translated_vec.is_none() {
        if let Some(dk) = deepl_key {
            if let Ok(v) = translate_lines_via_deepl(client, &dk, &src_lines).await {
                translated_vec = Some(v);
            }
        }
    }

    let final_lines: Vec<String> = if let Some(v) = translated_vec {
        v
    } else {
        // Default: 100% Free 0-token parallel Google NMT
        let mut handles = Vec::new();
        for line in src_lines {
            let cli = client.clone();
            handles.push(tokio::spawn(async move {
                translate_en_to_tr(&cli, &line).await.unwrap_or(line)
            }));
        }
        let mut out = Vec::with_capacity(handles.len());
        for h in handles {
            out.push(h.await.unwrap_or_default());
        }
        out
    };

    for ((_, parts), tr_full) in units.into_iter().zip(final_lines.into_iter()) {
        if parts.len() == 2 {
            let (pa, pb) = split_translated_proportionally(&tr_full, parts[0].1, parts[1].1);
            db.cache_set(&format!("tr_en:{}", parts[0].0), &pa, 86400 * 30);
            db.cache_set(&format!("tr_en:{}", parts[1].0), &pb, 86400 * 30);
            results.insert(parts[0].0.clone(), pa);
            results.insert(parts[1].0.clone(), pb);
        } else if let Some((orig, _)) = parts.into_iter().next() {
            db.cache_set(&format!("tr_en:{orig}"), &tr_full, 86400 * 30);
            results.insert(orig, tr_full);
        }
    }

    results
}

/// Hybrid Recap Patcher: when a human Turkish subtitle misses an opening "Previously on..." recap
/// (starts >18s after video start while reference EN has dialogue lines before it), translates ONLY
/// the missing opening recap lines and prepends them seamlessly before the human Turkish translation!
pub async fn patch_missing_recap(
    client: &Client,
    db: &crate::db::AppDb,
    mut tr_cues: Vec<SubCue>,
    ref_en_cues: &[SubCue],
    title_hint: Option<&str>,
) -> (Vec<SubCue>, usize) {
    let Some(first_tr_start) = tr_cues.first().map(|c| c.start) else {
        return (tr_cues, 0);
    };
    if first_tr_start < 18.0 {
        return (tr_cues, 0);
    }

    let missing_en: Vec<SubCue> = ref_en_cues
        .iter()
        .filter(|c| c.end < first_tr_start - 1.0 && !c.raw_text.trim().is_empty())
        .take(26)
        .cloned()
        .collect();
    if missing_en.len() < 2 {
        return (tr_cues, 0);
    }

    let tr_map = translate_cues_stitched(client, db, missing_en.clone(), title_hint).await;
    let mut patched: Vec<SubCue> = Vec::with_capacity(missing_en.len() + tr_cues.len());
    let mut added = 0usize;
    for en in missing_en {
        let key = en.raw_text.trim();
        let tr_txt = tr_map.get(key).cloned().unwrap_or_else(|| en.raw_text.clone());
        if tr_txt.trim().is_empty() {
            continue;
        }
        let safe_html = tr_txt
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        patched.push(SubCue {
            start: en.start,
            end: en.end,
            html: safe_html,
            raw_text: tr_txt,
        });
        added += 1;
    }
    patched.append(&mut tr_cues);
    (patched, added)
}

pub fn format_srt_timestamp(sec: f64) -> String {
    let clamped = sec.max(0.0);
    let total_ms = (clamped * 1000.0).round() as u64;
    let ms = total_ms % 1000;
    let total_s = total_ms / 1000;
    let s = total_s % 60;
    let m = (total_s / 60) % 60;
    let h = total_s / 3600;
    format!("{h:02}:{m:02}:{s:02},{ms:03}")
}

/// Exports active (synced / translated) cues as a clean UTF-8 .srt file into Downloads/ or Videos/ZapCine/Subtitles/.
pub fn export_cues_to_srt_file(
    cues: &[SubCue],
    offset: f64,
    fps_scale: f64,
    title_hint: &str,
) -> Result<String, String> {
    if cues.is_empty() {
        return Err("Dışa aktarılacak altyazı satırı yok".to_string());
    }
    let dir = dirs::download_dir()
        .or_else(dirs::video_dir)
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| std::path::PathBuf::from("."))
        .join("ZapCine Subtitles");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let clean_title: String = title_hint
        .chars()
        .map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' || c == '_' { c } else { '_' })
        .take(52)
        .collect();
    let out_path = dir.join(format!("{}.tr.srt", clean_title.trim()));

    let mut buf = String::with_capacity(cues.len() * 64);
    let scale = if fps_scale.is_finite() && fps_scale > 0.5 { fps_scale } else { 1.0 };
    for (idx, c) in cues.iter().enumerate() {
        let s = (c.start * scale + offset).max(0.0);
        let e = (c.end * scale + offset).max(s + 0.2);
        let text = if !c.raw_text.trim().is_empty() {
            c.raw_text.trim().to_string()
        } else {
            tag_re().replace_all(&c.html.replace("<br>", "\n"), "").trim().to_string()
        };
        if text.is_empty() {
            continue;
        }
        buf.push_str(&format!(
            "{}\r\n{} --> {}\r\n{}\r\n\r\n",
            idx + 1,
            format_srt_timestamp(s),
            format_srt_timestamp(e),
            text
        ));
    }

    std::fs::write(&out_path, buf.as_bytes()).map_err(|e| format!("SRT kaydedilemedi: {e}"))?;
    Ok(out_path.to_string_lossy().to_string())
}

pub async fn fetch_intro_segments(
    client: &Client,
    imdb_id: &str,
    season: Option<u32>,
    episode: Option<u32>,
) -> Value {
    let clean = imdb_id.split(':').next().unwrap_or(imdb_id);
    let url = match (season, episode) {
        (Some(s), Some(e)) => format!("https://api.theintrodb.org/v4/media?imdb_id={clean}&season={s}&episode={e}"),
        _ => format!("https://api.theintrodb.org/v4/media?imdb_id={clean}"),
    };
    if let Ok(r) = client.get(&url).timeout(Duration::from_secs(4)).send().await {
        if let Ok(v) = r.json::<Value>().await {
            return v;
        }
    }
    serde_json::json!({})
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn parse_iso_days_ago(airdate_or_stamp: &str) -> Option<i64> {
    let date_part = airdate_or_stamp.get(..10)?;
    let mut parts = date_part.split('-');
    let y: i64 = parts.next()?.parse().ok()?;
    let m: i64 = parts.next()?.parse().ok()?;
    let d: i64 = parts.next()?.parse().ok()?;
    let ep_days = days_from_civil(y, m, d);
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs() as i64;
    let now_days = now_secs / 86400;
    Some(now_days - ep_days)
}

pub async fn fetch_upcoming_episodes(client: &Client, imdb_ids: Vec<String>) -> Value {
    let mut handles = Vec::new();
    for id in imdb_ids.into_iter().take(20) {
        let cli = client.clone();
        handles.push(tokio::spawn(async move {
            let tv: Value = cli
                .get(format!("https://api.tvmaze.com/lookup/shows?imdb={id}"))
                .timeout(Duration::from_secs(5))
                .send()
                .await
                .ok()?
                .json()
                .await
                .ok()?;
            let show_id = tv.get("id")?.as_i64()?;
            let show_name = tv.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let show_status = tv.get("status").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let poster = format!("https://images.metahub.space/poster/small/{id}/img");

            let full: Value = cli
                .get(format!("https://api.tvmaze.com/shows/{show_id}?embed[]=seasons&embed[]=episodes"))
                .timeout(Duration::from_secs(6))
                .send()
                .await
                .ok()?
                .json()
                .await
                .ok()?;

            let mut found = Vec::new();
            let eps = full.pointer("/_embedded/episodes").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let seasons = full.pointer("/_embedded/seasons").and_then(|v| v.as_array()).cloned().unwrap_or_default();

            let mut aired_seasons = HashSet::new();
            let mut latest_released: Option<(i64, Value)> = None;
            let mut soonest_upcoming: Option<(i64, Value)> = None;

            for ep in &eps {
                let s = ep.get("season").and_then(|v| v.as_u64()).unwrap_or(0);
                let e_num = ep.get("number").and_then(|v| v.as_u64()).unwrap_or(0);
                if s == 0 || e_num == 0 {
                    continue;
                }
                let air = ep
                    .get("airstamp")
                    .or_else(|| ep.get("airdate"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if let Some(days_ago) = parse_iso_days_ago(air) {
                    if days_ago >= 0 {
                        aired_seasons.insert(s);
                        if days_ago <= 14 {
                            if latest_released.as_ref().map(|(d, _)| days_ago < *d).unwrap_or(true) {
                                latest_released = Some((
                                    days_ago,
                                    serde_json::json!({
                                        "id": id,
                                        "kind": "released",
                                        "daysAgo": days_ago,
                                        "showName": show_name,
                                        "poster": poster,
                                        "season": s,
                                        "episode": e_num,
                                        "epName": ep.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                                        "airstamp": air
                                    }),
                                ));
                            }
                        }
                    } else {
                        let days_until = -days_ago;
                        if soonest_upcoming.as_ref().map(|(d, _)| days_until < *d).unwrap_or(true) {
                            soonest_upcoming = Some((
                                days_until,
                                serde_json::json!({
                                    "id": id,
                                    "kind": "upcoming",
                                    "daysUntil": days_until,
                                    "showName": show_name,
                                    "poster": poster,
                                    "season": s,
                                    "episode": e_num,
                                    "epName": ep.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                                    "airstamp": air
                                }),
                            ));
                        }
                    }
                }
            }

            if let Some((_, rel_v)) = latest_released {
                found.push(rel_v);
            }
            if let Some((_, up_v)) = soonest_upcoming {
                found.push(up_v);
            }

            // Announced / Renewed Future Seasons (not yet aired!)
            for sn in &seasons {
                let s_num = sn.get("number").and_then(|v| v.as_u64()).unwrap_or(0);
                if s_num == 0 || aired_seasons.contains(&s_num) {
                    continue;
                }
                let prem = sn.get("premiereDate").and_then(|v| v.as_str()).unwrap_or("");
                let order = sn.get("episodeOrder").and_then(|v| v.as_u64());
                found.push(serde_json::json!({
                    "id": id,
                    "kind": "announced_season",
                    "showName": show_name,
                    "showStatus": show_status,
                    "poster": poster,
                    "season": s_num,
                    "episode": 0,
                    "epName": sn.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                    "premiereDate": if prem.is_empty() { Value::Null } else { Value::String(prem.to_string()) },
                    "episodeOrder": order,
                    "airstamp": prem
                }));
            }

            if found.is_empty() { None } else { Some(found) }
        }));
    }
    let mut items = Vec::new();
    for h in handles {
        if let Ok(Some(mut vec_v)) = h.await {
            items.append(&mut vec_v);
        }
    }
    // Sort: newly released first, then soonest upcoming episodes, then announced future seasons!
    items.sort_by(|a, b| {
        let rank = |v: &Value| match v.get("kind").and_then(|x| x.as_str()) {
            Some("released") => 0,
            Some("upcoming") => 1,
            _ => 2,
        };
        rank(a).cmp(&rank(b)).then_with(|| {
            if rank(a) == 0 {
                let da = a.get("daysAgo").and_then(|v| v.as_i64()).unwrap_or(99);
                let db = b.get("daysAgo").and_then(|v| v.as_i64()).unwrap_or(99);
                da.cmp(&db)
            } else {
                let sa = a.get("airstamp").and_then(|v| v.as_str()).unwrap_or("9999");
                let sb = b.get("airstamp").and_then(|v| v.as_str()).unwrap_or("9999");
                sa.cmp(sb)
            }
        })
    });
    Value::Array(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_4k_remux_matches_1080p_bluray_and_flags_webdl() {
        let stream_4k = "Dune.Part.Two.2024.2160p.UHD.BluRay.REMUX.HDR.DV.Atmos-FraMeSToR.mkv";
        let (sc_br, _, w_br) = score_subtitle_for_stream(
            "Dune.Part.Two.2024.1080p.BluRay.x264-SPARKS",
            "",
            stream_4k,
            56,
            false,
        );
        let (sc_web, _, w_web) = score_subtitle_for_stream(
            "Dune.Part.Two.2024.1080p.AMZN.WEB-DL.DDP5.1-FLUX",
            "",
            stream_4k,
            56,
            false,
        );
        assert!(sc_br > sc_web + 25, "BluRay ({sc_br}) must strongly outrank WEB-DL ({sc_web}) on 4K Remux");
        assert!(w_br.is_none());
        assert!(w_web.is_some());
    }

    #[test]
    fn test_imax_cut_mismatch_penalty() {
        let stream_imax = "Interstellar.2014.2160p.UHD.BluRay.IMAX.REMUX.mkv";
        let (sc_imax, _, w1) = score_subtitle_for_stream("Interstellar.2014.1080p.BluRay.IMAX", "", stream_imax, 56, false);
        let (sc_std, _, w2) = score_subtitle_for_stream("Interstellar.2014.1080p.BluRay", "", stream_imax, 56, false);
        assert!(sc_imax > sc_std + 30);
        assert!(w1.is_none());
        assert!(w2.is_some());
    }

    #[test]
    fn test_sentence_stitching_and_proportional_split() {
        let a = SubCue {
            start: 10.0,
            end: 12.0,
            html: String::new(),
            raw_text: "Not till we talk".to_string(),
        };
        let b = SubCue {
            start: 12.1,
            end: 14.0,
            html: String::new(),
            raw_text: "about Gina Picket.".to_string(),
        };
        assert!(should_stitch_cues(&a, &b));
        let (p1, p2) = split_translated_proportionally("Gina Picket hakkında konuşana kadar değil.", a.raw_text.len(), b.raw_text.len());
        assert!(!p1.is_empty() && !p2.is_empty());
        assert_eq!(format!("{p1} {p2}"), "Gina Picket hakkında konuşana kadar değil.");
    }

    #[test]
    fn test_export_srt_formatting() {
        assert_eq!(format_srt_timestamp(0.0), "00:00:00,000");
        assert_eq!(format_srt_timestamp(87.355), "00:01:27,355");
        assert_eq!(format_srt_timestamp(3661.5), "01:01:01,500");
    }

    #[test]
    fn test_canonical_dedupe_merges_opensubtitles_pro_v3_and_wyzie() {
        let u1 = "https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/1961674581";
        let u2 = "https://dl.opensubtitles.org/en/download/src-api/vrf-19cc0c59/file/1961674581.srt";
        let u3 = "https://sub.wyzie.io/c/19cc0c59/id/1961674581?format=srt&lang=tr";
        assert_eq!(canonical_sub_url_key(u1), "osfile:1961674581");
        assert_eq!(canonical_sub_url_key(u2), "osfile:1961674581");
        assert_eq!(canonical_sub_url_key(u3), "osfile:1961674581");

        let nk1 = normalize_release_dedupe_key("tr", "Tracker 2024 S02E15 The Grey Goose 1080p AMZN WEB-DL DDP5 1 H 264-FLUX.srt");
        let nk2 = normalize_release_dedupe_key("tr", "Tracker.2024.S02E15.The.Grey.Goose.1080p.AMZN.WEB-DL.DDP5.1.H.264-FLUX");
        assert_eq!(nk1, nk2);
        assert!(nk1.is_some());
    }
}
