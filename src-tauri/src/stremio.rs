use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

const STREMIO_API: &str = "https://api.strem.io/api";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StremioSession {
    pub auth_key: String,
    pub email: String,
    pub avatar: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedStream {
    pub addon_name: String,
    pub title: String,
    pub name: String,
    pub url: Option<String>,
    pub info_hash: Option<String>,
    pub file_idx: Option<i64>,
    pub filename: Option<String>,
    pub quality: String,
    pub is_rd_cached: bool,
    pub is_hdr: bool,
    pub is_dv: bool,
    pub is_atmos: bool,
    #[serde(default)]
    pub is_cam: bool,
    #[serde(default)]
    pub is_broken: bool,
    #[serde(default)]
    pub broken_reason: Option<String>,
    pub size_label: Option<String>,
    pub seeders: Option<u32>,
    pub lang_badge: Option<String>,
    #[serde(default)]
    pub languages: Vec<String>,
    #[serde(default)]
    pub is_foreign_dub: bool,
    pub rank_score: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct AddonTiming {
    pub addon_name: String,
    pub ms: u64,
    pub count: usize,
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct StreamChunkPayload {
    pub request_id: String,
    pub stream_id: String,
    pub streams: Vec<ParsedStream>,
    pub total_found: usize,
    pub timing: Option<AddonTiming>,
    pub done: bool,
    pub from_cache: bool,
}

/* ---------------- PRE-COMPILED REGEXES (0ns per stream) ---------------- */
fn domain_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\b[a-z0-9][a-z0-9\-]{1,40}\.(com|net|org|to|me|tv|cc|io|es|ru|xyz|club|mx|lat|top|info|pw)\b").unwrap())
}

fn re_4k() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?:^|[^a-z0-9])(2160p|4k|uhd)(?:[^a-z0-9]|$)").unwrap())
}

fn re_2k_strict() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?:^|[^a-z0-9])(1440p|qhd|wqhd|2560x1440)(?:[^a-z0-9]|$)").unwrap())
}

fn re_2k_tag() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?:^|[^a-z0-9])2k(?:[^a-z0-9]|$)").unwrap())
}

fn re_1080() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?:^|[^a-z0-9])1080[pi](?:[^a-z0-9]|$)").unwrap())
}

fn re_720() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?:^|[^a-z0-9])720p(?:[^a-z0-9]|$)").unwrap())
}

fn re_480() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?:^|[^a-z0-9])(480p|576p|dvdrip)(?:[^a-z0-9]|$)").unwrap())
}

fn re_cam() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?:^|[^a-z0-9])(cam|hdcam|camrip|telesync|hdts|tsrip|telecine|scr|dvdscr)(?:[^a-z0-9]|$)").unwrap())
}

fn re_word(pat: &str) -> Regex {
    Regex::new(pat).unwrap()
}

fn detect_stream_languages(combined: &str, upper: &str) -> (Vec<String>, Option<String>, bool) {
    static RE_TR: OnceLock<Regex> = OnceLock::new();
    static RE_ES: OnceLock<Regex> = OnceLock::new();
    static RE_RU: OnceLock<Regex> = OnceLock::new();
    static RE_FR: OnceLock<Regex> = OnceLock::new();
    static RE_DE: OnceLock<Regex> = OnceLock::new();
    static RE_IT: OnceLock<Regex> = OnceLock::new();
    static RE_PT: OnceLock<Regex> = OnceLock::new();
    static RE_PL: OnceLock<Regex> = OnceLock::new();
    static RE_IN: OnceLock<Regex> = OnceLock::new();
    static RE_EN: OnceLock<Regex> = OnceLock::new();
    static RE_MULTI: OnceLock<Regex> = OnceLock::new();

    let tr = combined.contains("🇹🇷")
        || RE_TR.get_or_init(|| re_word(r"(?i)(?:^|[^a-z0-9])(turkish|turkce|türkçe|dublaj|tr[\s._-]?dub|tr[\s._-]?eng)(?:[^a-z0-9]|$)")).is_match(combined);
    let es = combined.contains("🇪🇸")
        || combined.contains("🇲🇽")
        || combined.contains("🇦🇷")
        || combined.contains("🇨🇴")
        || RE_ES.get_or_init(|| re_word(r"(?i)(castellano|espa[nñ]ol|latino|spanish|wolfmax|mejortorrent|dontorrent|divxtotal|elitetorrent|atomohd|grantorrent|hdspain|\[cap\.\d+\]|(?:^|[^a-z0-9])(esp|spa|lat)(?:[^a-z0-9]|$))")).is_match(combined);
    let ru = combined.contains("🇷🇺")
        || combined.contains("🇺🇦")
        || RE_RU.get_or_init(|| re_word(r"(?i)(rutracker|lostfilm|newstudio|hdrezka|coldfilm|baibako|alexfilm|jaskier|kubik|kinopub|russian|(?:^|[^a-z0-9])(rus|ukr|mvo|avo|dvo|rhs)(?:[^a-z0-9]|$))")).is_match(combined);
    let fr = combined.contains("🇫🇷")
        || RE_FR.get_or_init(|| re_word(r"(?i)(?:^|[^a-z0-9])(truefrench|french|vff|vfq|vf2|subfrench)(?:[^a-z0-9]|$)")).is_match(combined);
    let de = combined.contains("🇩🇪")
        || combined.contains("🇦🇹")
        || RE_DE.get_or_init(|| re_word(r"(?i)(?:^|[^a-z0-9])(german|deutsch|ger)(?:[^a-z0-9]|$)")).is_match(combined);
    let it = combined.contains("🇮🇹")
        || RE_IT.get_or_init(|| re_word(r"(?i)(corsaronero|ilcorsaro|(?:^|[^a-z0-9])(italian|ita)(?:[^a-z0-9]|$))")).is_match(combined);
    let pt = combined.contains("🇵🇹")
        || combined.contains("🇧🇷")
        || RE_PT.get_or_init(|| re_word(r"(?i)(dublado|bludv|comando\.to|(?:^|[^a-z0-9])(portuguese|pt-?br|dub-?pt)(?:[^a-z0-9]|$))")).is_match(combined);
    let pl = combined.contains("🇵🇱")
        || RE_PL.get_or_init(|| re_word(r"(?i)(?:^|[^a-z0-9])(polish|lektor|pldub)(?:[^a-z0-9]|$)")).is_match(combined);
    let ind = combined.contains("🇮🇳")
        || RE_IN.get_or_init(|| re_word(r"(?i)(?:^|[^a-z0-9])(hindi|tamil|telugu|kannada|malayalam)(?:[^a-z0-9]|$)")).is_match(combined);
    let en_explicit = combined.contains("🇬🇧")
        || combined.contains("🇺🇸")
        || RE_EN.get_or_init(|| re_word(r"(?i)(?:^|[^a-z0-9])(english|eng)(?:[^a-z0-9]|$)")).is_match(combined);
    let multi = RE_MULTI.get_or_init(|| re_word(r"(?i)(?:^|[^a-z0-9])(multi|dual[\s._-]?audio|dual)(?:[^a-z0-9]|$)")).is_match(combined)
        || upper.contains("MULTI");

    let mut langs = Vec::new();
    if tr { langs.push("TR".to_string()); }
    if en_explicit { langs.push("EN".to_string()); }
    if multi { langs.push("MULTI".to_string()); }
    if es { langs.push("ES".to_string()); }
    if ru { langs.push("RU".to_string()); }
    if fr { langs.push("FR".to_string()); }
    if de { langs.push("DE".to_string()); }
    if it { langs.push("IT".to_string()); }
    if pt { langs.push("PT".to_string()); }
    if pl { langs.push("PL".to_string()); }
    if ind { langs.push("IN".to_string()); }

    let has_foreign = es || ru || fr || de || it || pt || pl || ind;
    // Standard unmarked scene/WEB-DL/BluRay release without foreign tags -> Original/English
    if langs.is_empty() {
        langs.push("EN".to_string());
    }

    let is_foreign_dub = has_foreign && !tr && !en_explicit && !multi;
    let badge = if tr {
        Some("TR".to_string())
    } else if is_foreign_dub {
        // Show the exact foreign language badge so user sees ES / RU / FR / DE at a glance!
        langs.iter().find(|l| matches!(l.as_str(), "ES" | "RU" | "FR" | "DE" | "IT" | "PT" | "PL" | "IN")).cloned()
    } else if multi {
        Some("MULTI".to_string())
    } else if en_explicit {
        Some("EN".to_string())
    } else {
        None
    };

    (langs, badge, is_foreign_dub)
}

fn size_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(\d+(?:\.\d+)?)\s*(GB|MB)").unwrap())
}

fn seed_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:👤\s*(\d+)|\b(\d+)\s*seed)").unwrap())
}

/* ---------------- FAST IN-MEMORY CACHE + CIRCUIT BREAKER ---------------- */
struct CachedStreams {
    streams: Vec<ParsedStream>,
    fetched_at: Instant,
}

struct CachedValue {
    value: Value,
    fetched_at: Instant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamProbeResult {
    pub status: String, // "ok" | "dead" | "slow"
    pub latency_ms: u64,
    pub reason: Option<String>,
}

struct CachedProbe {
    result: StreamProbeResult,
    probed_at: Instant,
}

struct HostHealth {
    consecutive_failures: u32,
    cooldown_until: Option<Instant>,
}

pub struct TurboCache {
    streams: RwLock<HashMap<String, CachedStreams>>,
    metas: RwLock<HashMap<String, CachedValue>>,
    catalogs: RwLock<HashMap<String, CachedValue>>,
    probes: RwLock<HashMap<String, CachedProbe>>,
    health: Mutex<HashMap<String, HostHealth>>,
    inflight_prefetch: Mutex<HashSet<String>>,
}

impl TurboCache {
    pub fn new() -> Self {
        Self {
            streams: RwLock::new(HashMap::new()),
            metas: RwLock::new(HashMap::new()),
            catalogs: RwLock::new(HashMap::new()),
            probes: RwLock::new(HashMap::new()),
            health: Mutex::new(HashMap::new()),
            inflight_prefetch: Mutex::new(HashSet::new()),
        }
    }

    pub fn get_probe(&self, url: &str) -> Option<StreamProbeResult> {
        let map = self.probes.read().ok()?;
        let entry = map.get(url)?;
        if entry.probed_at.elapsed().as_secs() <= 300 {
            Some(entry.result.clone())
        } else {
            None
        }
    }

    pub fn put_probe(&self, url: &str, result: StreamProbeResult) {
        if let Ok(mut map) = self.probes.write() {
            if map.len() > 400 {
                map.clear();
            }
            map.insert(
                url.to_string(),
                CachedProbe {
                    result,
                    probed_at: Instant::now(),
                },
            );
        }
    }

    pub fn get_streams(&self, key: &str, max_age_secs: u64) -> Option<Vec<ParsedStream>> {
        let map = self.streams.read().ok()?;
        let entry = map.get(key)?;
        if entry.fetched_at.elapsed().as_secs() <= max_age_secs {
            Some(entry.streams.clone())
        } else {
            None
        }
    }

    pub fn put_streams(&self, key: &str, streams: Vec<ParsedStream>) {
        if let Ok(mut map) = self.streams.write() {
            if map.len() > 160 {
                map.clear();
            }
            map.insert(
                key.to_string(),
                CachedStreams {
                    streams,
                    fetched_at: Instant::now(),
                },
            );
        }
    }

    pub fn get_meta(&self, key: &str) -> Option<Value> {
        let map = self.metas.read().ok()?;
        let entry = map.get(key)?;
        if entry.fetched_at.elapsed().as_secs() <= 3600 {
            Some(entry.value.clone())
        } else {
            None
        }
    }

    pub fn put_meta(&self, key: &str, value: Value) {
        if let Ok(mut map) = self.metas.write() {
            if map.len() > 250 {
                map.clear();
            }
            map.insert(
                key.to_string(),
                CachedValue {
                    value,
                    fetched_at: Instant::now(),
                },
            );
        }
    }

    pub fn get_catalog(&self, key: &str, max_age_secs: u64) -> Option<Value> {
        let map = self.catalogs.read().ok()?;
        let entry = map.get(key)?;
        if entry.fetched_at.elapsed().as_secs() <= max_age_secs {
            Some(entry.value.clone())
        } else {
            None
        }
    }

    pub fn put_catalog(&self, key: &str, value: Value) {
        if let Ok(mut map) = self.catalogs.write() {
            if map.len() > 120 {
                map.clear();
            }
            map.insert(
                key.to_string(),
                CachedValue {
                    value,
                    fetched_at: Instant::now(),
                },
            );
        }
    }

    pub fn is_host_tripped(&self, host: &str) -> bool {
        if let Ok(map) = self.health.lock() {
            if let Some(h) = map.get(host) {
                if let Some(until) = h.cooldown_until {
                    if Instant::now() < until {
                        return true;
                    }
                }
            }
        }
        false
    }

    pub fn record_host_success(&self, host: &str) {
        if let Ok(mut map) = self.health.lock() {
            map.insert(
                host.to_string(),
                HostHealth {
                    consecutive_failures: 0,
                    cooldown_until: None,
                },
            );
        }
    }

    pub fn record_host_failure(&self, host: &str, severe: bool) {
        if let Ok(mut map) = self.health.lock() {
            let entry = map.entry(host.to_string()).or_insert(HostHealth {
                consecutive_failures: 0,
                cooldown_until: None,
            });
            entry.consecutive_failures += if severe { 2 } else { 1 };
            if entry.consecutive_failures >= 2 {
                // Cool down dead/hanging addons for 10 minutes so they never slow down UI
                entry.cooldown_until = Some(Instant::now() + Duration::from_secs(600));
            }
        }
    }

    pub fn clear_health(&self) {
        if let Ok(mut map) = self.health.lock() {
            map.clear();
        }
    }

    pub fn try_mark_prefetch(&self, key: &str) -> bool {
        if let Ok(mut set) = self.inflight_prefetch.lock() {
            set.insert(key.to_string())
        } else {
            false
        }
    }

    pub fn finish_prefetch(&self, key: &str) {
        if let Ok(mut set) = self.inflight_prefetch.lock() {
            set.remove(key);
        }
    }
}

pub fn build_client() -> Client {
    Client::builder()
        .connect_timeout(Duration::from_millis(2200))
        .timeout(Duration::from_secs(7))
        .tcp_nodelay(true)
        .pool_max_idle_per_host(16)
        .pool_idle_timeout(Duration::from_secs(90))
        .user_agent("CrimsonCinema/1.1 (Rust)")
        .build()
        .expect("Failed building HTTP client")
}

pub fn extract_host(url: &str) -> String {
    url.split("://")
        .nth(1)
        .unwrap_or(url)
        .split('/')
        .next()
        .unwrap_or(url)
        .to_lowercase()
}

pub async fn login(client: &Client, email: &str, password: &str) -> Result<StremioSession, String> {
    let body = json!({
        "type": "Login",
        "email": email,
        "password": password,
        "facebook": false
    });
    let res: Value = client
        .post(format!("{STREMIO_API}/login"))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Bağlantı hatası: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Yanıt okunamadı: {e}"))?;

    if let Some(err) = res.get("error") {
        let msg = err
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("Giriş başarısız");
        return Err(msg.to_string());
    }

    let result = res.get("result").ok_or("Beklenmeyen API yanıtı")?;
    let auth_key = result
        .get("authKey")
        .and_then(|v| v.as_str())
        .ok_or("authKey bulunamadı")?
        .to_string();
    let user_email = result
        .get("user")
        .and_then(|u| u.get("email"))
        .and_then(|v| v.as_str())
        .unwrap_or(email)
        .to_string();
    let avatar = result
        .get("user")
        .and_then(|u| u.get("avatar"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    Ok(StremioSession {
        auth_key,
        email: user_email,
        avatar,
    })
}

pub async fn get_addons(client: &Client, auth_key: &str) -> Result<Value, String> {
    let body = json!({
        "type": "AddonCollectionGet",
        "authKey": auth_key,
        "update": true
    });
    let res: Value = client
        .post(format!("{STREMIO_API}/addonCollectionGet"))
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    if let Some(err) = res.get("error") {
        return Err(err.to_string());
    }
    Ok(res
        .get("result")
        .and_then(|r| r.get("addons"))
        .cloned()
        .unwrap_or_else(|| json!([])))
}

pub async fn set_addons(client: &Client, auth_key: &str, addons: Value) -> Result<bool, String> {
    let body = json!({
        "type": "AddonCollectionSet",
        "authKey": auth_key,
        "addons": addons
    });
    let res: Value = client
        .post(format!("{STREMIO_API}/addonCollectionSet"))
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    if let Some(err) = res.get("error") {
        return Err(err.to_string());
    }
    Ok(true)
}

pub async fn fetch_manifest(client: &Client, raw_url: &str) -> Result<Value, String> {
    let mut url = raw_url.trim().replace("stremio://", "https://");
    if !url.ends_with("manifest.json") {
        url = format!("{}/manifest.json", url.trim_end_matches('/'));
    }
    let manifest: Value = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Manifest alınamadı: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Geçersiz manifest JSON: {e}"))?;

    Ok(json!({
        "transportUrl": url,
        "manifest": manifest
    }))
}

pub async fn get_library(client: &Client, auth_key: &str) -> Result<Value, String> {
    let body = json!({
        "type": "DatastoreGet",
        "authKey": auth_key,
        "collection": "libraryItem",
        "all": true
    });
    let res: Value = client
        .post(format!("{STREMIO_API}/datastoreGet"))
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    if let Some(err) = res.get("error") {
        return Err(err.to_string());
    }
    Ok(res.get("result").cloned().unwrap_or_else(|| json!([])))
}

pub async fn put_library_item(client: &Client, auth_key: &str, item: Value) -> Result<bool, String> {
    let body = json!({
        "type": "DatastorePut",
        "authKey": auth_key,
        "collection": "libraryItem",
        "changes": [item]
    });
    let res: Value = client
        .post(format!("{STREMIO_API}/datastorePut"))
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    if let Some(err) = res.get("error") {
        return Err(err.to_string());
    }
    Ok(true)
}

pub async fn fetch_catalog_network(
    client: &Client,
    media_type: &str,
    catalog_id: &str,
    extra: Option<&str>,
    addon_base: Option<&str>,
) -> Result<Value, String> {
    if let Some(raw_base) = addon_base.map(|u| u.trim()).filter(|u| !u.is_empty()) {
        let base = raw_base
            .trim_end_matches("/manifest.json")
            .trim_end_matches('/');
        let url = match extra {
            Some(ex) if !ex.trim().is_empty() => format!("{base}/catalog/{media_type}/{catalog_id}/{ex}.json"),
            _ => format!("{base}/catalog/{media_type}/{catalog_id}.json"),
        };

        let data: Value = client
            .get(&url)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .map_err(|e| e.to_string())?
            .json()
            .await
            .map_err(|e| e.to_string())?;
        return Ok(data);
    }

    // 100% Independent Built-in Catalog Engine (IMDb GraphQL — zero Cinemeta/Stremio dependency!)
    crate::catalog::fetch_independent_catalog(client, media_type, catalog_id, extra).await
}

/// 100% Independent Metadata Engine (IMDb GraphQL + TVMaze seasons/episodes — zero Cinemeta!)
pub async fn fetch_meta_fast(client: &Client, media_type: &str, id: &str) -> Result<Value, String> {
    crate::catalog::fetch_independent_meta(client, media_type, id).await
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvmazeSchedule {
    pub status: Option<String>,
    pub seasons: Value,
    pub episodes: Value,
}

fn strip_basic_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for ch in s.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn normalize_tvmaze_schedule(show_json: &Value) -> Option<TvmazeSchedule> {
    let status = show_json
        .get("status")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let raw_seasons = show_json
        .pointer("/_embedded/seasons")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let raw_episodes = show_json
        .pointer("/_embedded/episodes")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    if raw_seasons.is_empty() && raw_episodes.is_empty() {
        return None;
    }

    let seasons: Vec<Value> = raw_seasons
        .into_iter()
        .filter_map(|s| {
            let num = s.get("number")?.as_i64()?;
            if num <= 0 {
                return None;
            }
            let summary = s
                .get("summary")
                .and_then(|v| v.as_str())
                .map(strip_basic_html)
                .filter(|t| !t.is_empty());
            let image = s
                .pointer("/image/original")
                .or_else(|| s.pointer("/image/medium"))
                .and_then(|v| v.as_str())
                .map(|u| u.to_string());
            Some(json!({
                "number": num,
                "name": s.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                "premiereDate": s.get("premiereDate").and_then(|v| v.as_str()),
                "endDate": s.get("endDate").and_then(|v| v.as_str()),
                "episodeOrder": s.get("episodeOrder").and_then(|v| v.as_i64()),
                "image": image,
                "summary": summary,
            }))
        })
        .collect();

    let episodes: Vec<Value> = raw_episodes
        .into_iter()
        .filter_map(|e| {
            let season = e.get("season")?.as_i64()?;
            let number = e.get("number")?.as_i64()?;
            let summary = e
                .get("summary")
                .and_then(|v| v.as_str())
                .map(strip_basic_html)
                .filter(|t| !t.is_empty());
            let thumb = e
                .pointer("/image/medium")
                .or_else(|| e.pointer("/image/original"))
                .and_then(|v| v.as_str())
                .map(|u| u.to_string());
            Some(json!({
                "season": season,
                "number": number,
                "name": e.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                "airdate": e.get("airdate").and_then(|v| v.as_str()),
                "airstamp": e.get("airstamp").and_then(|v| v.as_str()),
                "runtime": e.get("runtime").and_then(|v| v.as_i64()),
                "rating": e.get("rating").cloned().unwrap_or_else(|| json!({})),
                "thumbnail": thumb,
                "summary": summary,
            }))
        })
        .collect();

    Some(TvmazeSchedule {
        status,
        seasons: Value::Array(seasons),
        episodes: Value::Array(episodes),
    })
}

/// Fetches full TVMaze show schedule (announced/renewed seasons + all aired & upcoming episode air dates + ratings)
/// in a single embedded HTTP call after IMDb lookup.
pub async fn fetch_tvmaze_show_schedule(client: &Client, imdb_id: &str) -> Option<TvmazeSchedule> {
    let clean_id = imdb_id.split(':').next().unwrap_or(imdb_id);
    if !clean_id.starts_with("tt") {
        return None;
    }
    let tv: Value = client
        .get(format!("https://api.tvmaze.com/lookup/shows?imdb={clean_id}"))
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    let show_id = tv.get("id")?.as_i64()?;
    let full: Value = client
        .get(format!(
            "https://api.tvmaze.com/shows/{show_id}?embed[]=seasons&embed[]=episodes"
        ))
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    normalize_tvmaze_schedule(&full)
}

fn should_skip_non_video_stream_addon(addon_name: &str, transport_url: &str) -> bool {
    let lower = addon_name.to_lowercase();
    let url_l = transport_url.to_lowercase();
    // Skip non-playable utility addons & offline local files daemon so they never waste sockets
    lower.contains("watchhub")
        || lower.contains("imdb ratings")
        || lower.contains("cast search")
        || lower.contains("aftercredits")
        || lower.contains("local files")
        || url_l.contains("127.0.0.1:11470")
        || url_l.contains("stremio-ratings")
        || url_l.contains("stremio-cast-search")
        || url_l.contains("aftercredits.almosteffective")
}

fn addon_supports_stream(addon: &Value, media_type: &str, id: &str) -> bool {
    let Some(manifest) = addon.get("manifest") else {
        return false;
    };
    let Some(resources) = manifest.get("resources").and_then(|r| r.as_array()) else {
        return false;
    };
    let mut has_stream = false;
    for res in resources {
        if let Some(s) = res.as_str() {
            if s == "stream" {
                has_stream = true;
            }
        } else if let Some(obj) = res.as_object() {
            if obj.get("name").and_then(|v| v.as_str()) == Some("stream") {
                if let Some(types) = obj.get("types").and_then(|v| v.as_array()) {
                    if !types.iter().any(|t| t.as_str() == Some(media_type)) {
                        continue;
                    }
                }
                if let Some(prefixes) = obj.get("idPrefixes").and_then(|v| v.as_array()) {
                    if !prefixes.is_empty()
                        && !prefixes
                            .iter()
                            .any(|p| p.as_str().map(|pr| id.starts_with(pr)).unwrap_or(false))
                    {
                        continue;
                    }
                }
                has_stream = true;
            }
        }
    }
    if !has_stream {
        return false;
    }
    if let Some(types) = manifest.get("types").and_then(|t| t.as_array()) {
        if !types.is_empty() && !types.iter().any(|t| t.as_str() == Some(media_type)) {
            return false;
        }
    }
    true
}

pub fn parse_stream(addon_name: &str, raw: &Value) -> Option<ParsedStream> {
    let url = raw.get("url").and_then(|v| v.as_str()).map(|s| s.to_string());
    let info_hash = raw.get("infoHash").and_then(|v| v.as_str()).map(|s| s.to_string());
    if url.is_none() && info_hash.is_none() {
        return None;
    }

    let name = raw.get("name").and_then(|v| v.as_str()).unwrap_or(addon_name).to_string();
    let title = raw
        .get("title")
        .or_else(|| raw.get("description"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let filename = raw
        .pointer("/behaviorHints/filename")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let file_idx = raw.get("fileIdx").and_then(|v| v.as_i64());

    let combined = format!("{name} {title} {}", filename.as_deref().unwrap_or(""));
    let upper = combined.to_uppercase();
    // Strip website domains (e.g. "wolfmax4k.com", "rutracker.org") before resolution matching so
    // a 720p rip from "wolfmax4k.com" is NEVER misclassified as 4K!
    let quality_haystack = domain_regex().replace_all(&combined, " ");

    let is_rd_download = upper.contains("RD DOWNLOAD")
        || upper.contains("[RD DOWNLOAD]")
        || upper.contains("⏳");
    let is_rd_cached = !is_rd_download
        && (upper.contains("[RD+]")
            || upper.contains("RD+")
            || upper.contains("⚡")
            || upper.contains("[AD+]")
            || upper.contains("AD+")
            || upper.contains("[PM+]")
            || upper.contains("PM+")
            || upper.contains("[TB+]")
            || upper.contains("TB+")
            || upper.contains("[DL+]"));

    // Explicit lower resolution (720p/480p) takes precedence over stray "4K" promo words!
    // Explicit 1080p takes precedence over bare "2K" (e.g. "1080p 2K Remaster"), while unambiguous 1440p/QHD always maps to "2K".
    let is_cam = re_cam().is_match(&quality_haystack);
    let quality = if re_720().is_match(&quality_haystack)
        && !re_4k().is_match(&quality_haystack.replace("4k", "").replace("4K", ""))
        && !re_2k_strict().is_match(&quality_haystack)
    {
        "720p".to_string()
    } else if re_480().is_match(&quality_haystack)
        && !re_1080().is_match(&quality_haystack)
        && !re_2k_strict().is_match(&quality_haystack)
        && !re_4k().is_match(&quality_haystack)
    {
        "480p".to_string()
    } else if re_4k().is_match(&quality_haystack) {
        "4K".to_string()
    } else if re_2k_strict().is_match(&quality_haystack) {
        "2K".to_string()
    } else if re_1080().is_match(&quality_haystack) {
        "1080p".to_string()
    } else if re_2k_tag().is_match(&quality_haystack) {
        "2K".to_string()
    } else if re_720().is_match(&quality_haystack) {
        "720p".to_string()
    } else if re_480().is_match(&quality_haystack) {
        "480p".to_string()
    } else if is_cam {
        "CAM".to_string()
    } else {
        "HD".to_string()
    };

    let is_hdr = upper.contains("HDR");
    let is_dv = upper.contains(" DV ")
        || upper.contains(".DV.")
        || upper.contains("DOLBY VISION")
        || upper.contains("| DV");
    let is_atmos = upper.contains("ATMOS");

    let size_label = size_regex()
        .captures(&combined)
        .map(|c| format!("{} {}", &c[1], c[2].to_uppercase()));

    let seeders = seed_regex()
        .captures(&combined)
        .and_then(|c| c.get(1).or_else(|| c.get(2)))
        .and_then(|m| m.as_str().parse::<u32>().ok());

    let (languages, lang_badge, is_foreign_dub) = detect_stream_languages(&combined, &upper);

    // Static broken/unplayable source detection (0ms — catches RD download stubs, 0-peer dead P2P, and error notices!)
    let mut is_broken = false;
    let mut broken_reason: Option<String> = None;
    let is_error_stub = upper.contains("INVALID API")
        || upper.contains("API KEY")
        || upper.contains("RATE LIMIT")
        || upper.contains("ACCESS DENIED")
        || upper.contains("EXPIRED")
        || upper.contains("NOT CACHED")
        || upper.contains("NO STREAMS")
        || upper.contains("FAILED TO")
        || upper.contains("PLEASE CONFIGURE")
        || upper.contains("SUBSCRIPTION EXPIRED")
        || upper.contains("INFRINGING")
        || url
            .as_deref()
            .map(|u| {
                let ul = u.to_lowercase();
                ul.contains("/error") || ul.contains("access_denied") || ul.contains("no_stream")
            })
            .unwrap_or(false);

    if is_error_stub {
        is_broken = true;
        broken_reason = Some("Eklenti / Hesap Hatası".to_string());
    } else if is_rd_download {
        is_broken = true;
        broken_reason = Some("Önbelleksiz (RD İndirme)".to_string());
    } else if !is_rd_cached && url.is_none() && seeders == Some(0) {
        is_broken = true;
        broken_reason = Some("0 Peer (Ölü Torrent)".to_string());
    }

    let mut score: i32 = 0;
    if is_rd_cached {
        score += 95;
    }
    if is_rd_download {
        score -= 45;
    }
    if is_broken {
        score -= 180;
    }
    if url.is_some() {
        score += 12; // Direct HTTP/HTTPS plays instantaneously without P2P warmup
    }
    match quality.as_str() {
        "4K" => score += 34,
        "2K" => score += 29,
        "1080p" => score += 24,
        "720p" => score += 10,
        "CAM" => score -= 60,
        _ => score += 4,
    }
    if is_hdr || is_dv {
        score += 6;
    }
    if is_cam {
        score -= 55;
    }
    if lang_badge.as_deref() == Some("TR") {
        score += 18;
    }
    if is_foreign_dub {
        // Heavily demote Spanish/Russian/French/German-only dubbed rips below clean EN/TR/MULTI releases
        score -= 85;
    }
    if let Some(s) = seeders {
        score += ((s as f64 + 1.0).log10() * 8.0) as i32;
    }

    Some(ParsedStream {
        addon_name: addon_name.to_string(),
        title,
        name,
        url,
        info_hash,
        file_idx,
        filename,
        quality,
        is_rd_cached,
        is_hdr,
        is_dv,
        is_atmos,
        is_cam,
        is_broken,
        broken_reason,
        size_label,
        seeders,
        lang_badge,
        languages,
        is_foreign_dub,
        rank_score: score,
    })
}

/// Parses total byte size from HTTP `Content-Range: bytes 0-65535/4617089843` or `Content-Length`.
pub fn parse_total_size_from_headers(content_range: Option<&str>, content_length: Option<u64>) -> Option<u64> {
    if let Some(cr) = content_range {
        if let Some(total_str) = cr.rsplit('/').next() {
            if let Ok(total) = total_str.trim().parse::<u64>() {
                return Some(total);
            }
        }
    }
    content_length
}

/// Parallel Rust live HTTP Range probe: verifies whether stream URLs actually deliver real video
/// (catches HTTP 403/404/502, Cloudflare HTML error pages, and Real-Debrid's tiny <3.5MB fake red-screen error MP4!).
pub async fn probe_streams_health(
    client: &Client,
    cache: &TurboCache,
    urls: Vec<String>,
) -> HashMap<String, StreamProbeResult> {
    let mut results = HashMap::new();
    let mut to_probe = Vec::new();
    let mut seen = HashSet::new();

    for u in urls.into_iter().take(24) {
        let trimmed = u.trim().to_string();
        if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
            continue;
        }
        if !seen.insert(trimmed.clone()) {
            continue;
        }
        if let Some(cached) = cache.get_probe(&trimmed) {
            results.insert(trimmed, cached);
        } else {
            to_probe.push(trimmed);
        }
    }

    let mut handles = Vec::new();
    for url in to_probe {
        let cli = client.clone();
        handles.push(tokio::spawn(async move {
            let started = Instant::now();
            let res = cli
                .get(&url)
                .header("Range", "bytes=0-65535")
                .timeout(Duration::from_millis(3600))
                .send()
                .await;

            let ms = started.elapsed().as_millis() as u64;
            let probe = match res {
                Ok(resp) => {
                    let code = resp.status().as_u16();
                    let ct = resp
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_lowercase();
                    let cr = resp
                        .headers()
                        .get(reqwest::header::CONTENT_RANGE)
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.to_string());
                    let cl = resp
                        .headers()
                        .get(reqwest::header::CONTENT_LENGTH)
                        .and_then(|v| v.to_str().ok())
                        .and_then(|s| s.parse::<u64>().ok());
                    let is_hls = ct.contains("mpegurl") || url.to_lowercase().contains(".m3u8");
                    let final_url = resp.url().as_str().to_lowercase();
                    let is_known_error_video = final_url.contains("/static/videos/")
                        || final_url.contains("access_denied")
                        || final_url.contains("infringing")
                        || final_url.contains("download_en.mp4");

                    if code == 200 || code == 206 {
                        if is_known_error_video {
                            StreamProbeResult {
                                status: "dead".to_string(),
                                latency_ms: ms,
                                reason: Some("Debrid Hata Videosu".to_string()),
                            }
                        } else if !is_hls && (ct.contains("text/html") || ct.contains("application/json") || ct.contains("text/plain")) {
                            StreamProbeResult {
                                status: "dead".to_string(),
                                latency_ms: ms,
                                reason: Some("Geçersiz Yanıt (HTML/Hata)".to_string()),
                            }
                        } else if !is_hls {
                            // If server returned 206 without Content-Range, Content-Length is just the 64KB chunk — do not misread as total size.
                            let total_bytes = if code == 206 && cr.is_none() {
                                None
                            } else {
                                parse_total_size_from_headers(cr.as_deref(), cl)
                            };
                            // Real-Debrid fake red-screen error videos ("Downloading to RD" / "Access Denied") are ~200KB–2.5MB!
                            if let Some(sz) = total_bytes {
                                if sz > 0 && sz < 3_500_000 {
                                    StreamProbeResult {
                                        status: "dead".to_string(),
                                        latency_ms: ms,
                                        reason: Some("Debrid Hata Videosu".to_string()),
                                    }
                                } else {
                                    StreamProbeResult { status: "ok".to_string(), latency_ms: ms, reason: None }
                                }
                            } else {
                                StreamProbeResult { status: "ok".to_string(), latency_ms: ms, reason: None }
                            }
                        } else {
                            StreamProbeResult { status: "ok".to_string(), latency_ms: ms, reason: None }
                        }
                    } else if code == 416 {
                        // Range not satisfiable usually still means file exists on server
                        StreamProbeResult { status: "ok".to_string(), latency_ms: ms, reason: None }
                    } else {
                        StreamProbeResult {
                            status: "dead".to_string(),
                            latency_ms: ms,
                            reason: Some(format!("HTTP {code}")),
                        }
                    }
                }
                Err(e) => {
                    if e.is_timeout() {
                        // Slow resolver — do not falsely classify as dead
                        StreamProbeResult {
                            status: "slow".to_string(),
                            latency_ms: ms,
                            reason: Some("Yavaş Yanıt".to_string()),
                        }
                    } else {
                        StreamProbeResult {
                            status: "dead".to_string(),
                            latency_ms: ms,
                            reason: Some("Bağlantı Hatası".to_string()),
                        }
                    }
                }
            };
            (url, probe)
        }));
    }

    for h in handles {
        if let Ok((url, probe)) = h.await {
            cache.put_probe(&url, probe.clone());
            results.insert(url, probe);
        }
    }
    results
}

/// Deduplicates, ranks, and caps stream lists to keep UI rendering under 4ms even with 2,000+ raw streams.
pub fn rank_and_trim_streams(all: &mut Vec<ParsedStream>, max_items: usize) {
    all.sort_by(|a, b| b.rank_score.cmp(&a.rank_score));
    let mut seen = HashSet::with_capacity(all.len().min(max_items * 2));
    all.retain(|s| {
        let key = s
            .url
            .clone()
            .or_else(|| s.info_hash.as_ref().map(|h| format!("{h}:{:?}", s.file_idx)))
            .unwrap_or_else(|| s.title.clone());
        seen.insert(key)
    });
    if all.len() > max_items {
        all.truncate(max_items);
    }
}

/// Builds the list of eligible (addon_name, transport_base, host) targets, prioritizing RD+ / fast addons first.
pub fn collect_stream_targets(
    addons: &[Value],
    cache: &TurboCache,
    media_type: &str,
    id: &str,
) -> Vec<(String, String, String)> {
    let mut targets = Vec::new();
    let mut seen_urls = HashSet::new();

    for addon in addons {
        if !addon_supports_stream(addon, media_type, id) {
            continue;
        }
        let Some(transport) = addon.get("transportUrl").and_then(|v| v.as_str()) else {
            continue;
        };
        let addon_name = addon
            .pointer("/manifest/name")
            .and_then(|v| v.as_str())
            .unwrap_or("Addon")
            .to_string();

        if should_skip_non_video_stream_addon(&addon_name, transport) {
            continue;
        }
        let base = transport
            .trim_end_matches("/manifest.json")
            .trim_end_matches('/')
            .to_string();
        if !seen_urls.insert(base.clone()) {
            continue;
        }
        let host = extract_host(&base);
        if cache.is_host_tripped(&host) {
            continue;
        }
        targets.push((addon_name, base, host));
    }
    targets
}

/// Queries all eligible stream addons concurrently and invokes `on_addon_done` IMMEDIATELY as each addon responds!
pub async fn stream_all_addons<F>(
    client: &Client,
    cache: &std::sync::Arc<TurboCache>,
    addons: &[Value],
    media_type: &str,
    id: &str,
    mut on_addon_done: F,
) -> Vec<ParsedStream>
where
    F: FnMut(Vec<ParsedStream>, AddonTiming),
{
    let targets = collect_stream_targets(addons, cache, media_type, id);
    if targets.is_empty() {
        return vec![];
    }

    let enc_id = urlencoding::encode(id).into_owned();
    let (tx, mut rx) = tokio::sync::mpsc::channel::<(Vec<ParsedStream>, AddonTiming)>(targets.len() + 2);

    for (addon_name, base, host) in targets {
        let cli = client.clone();
        let url = format!("{base}/stream/{media_type}/{enc_id}.json");
        let tx_c = tx.clone();
        let cache_c = cache.clone();

        tokio::spawn(async move {
            let t0 = Instant::now();
            let resp_res = cli.get(&url).timeout(Duration::from_millis(4500)).send().await;
            let mut parsed = Vec::new();
            let mut ok = false;

            match resp_res {
                Ok(resp) => {
                    let status = resp.status();
                    if status.is_success() {
                        if let Ok(val) = resp.json::<Value>().await {
                            ok = true;
                            cache_c.record_host_success(&host);
                            if let Some(arr) = val.get("streams").and_then(|v| v.as_array()) {
                                parsed.reserve(arr.len().min(120));
                                for s in arr {
                                    if let Some(ps) = parse_stream(&addon_name, s) {
                                        parsed.push(ps);
                                    }
                                }
                                rank_and_trim_streams(&mut parsed, 90);
                            }
                        } else {
                            cache_c.record_host_failure(&host, false);
                        }
                    } else if status.as_u16() == 403 || status.as_u16() == 404 || status.as_u16() >= 500 {
                        cache_c.record_host_failure(&host, status.as_u16() == 403);
                    }
                }
                Err(e) => {
                    // DNS error / connect failure / timeout -> trip circuit breaker fast!
                    let severe = e.is_connect() || e.is_timeout();
                    cache_c.record_host_failure(&host, severe);
                }
            }

            let timing = AddonTiming {
                addon_name,
                ms: t0.elapsed().as_millis() as u64,
                count: parsed.len(),
                ok,
            };
            let _ = tx_c.send((parsed, timing)).await;
        });
    }
    drop(tx);

    let mut merged: Vec<ParsedStream> = Vec::new();
    while let Some((chunk, timing)) = rx.recv().await {
        if !chunk.is_empty() {
            merged.extend(chunk);
            rank_and_trim_streams(&mut merged, 140);
        }
        on_addon_done(merged.clone(), timing);
    }

    if !merged.is_empty() {
        cache.put_streams(&format!("{media_type}:{id}"), merged.clone());
    }
    merged
}

#[derive(Debug, Clone, Serialize)]
pub struct AddonBenchmark {
    pub transport_url: String,
    pub name: String,
    pub ms: u64,
    pub ok: bool,
    pub status: String,
    pub kind: String,
}

/// Benchmarks all installed stream & subtitle addons concurrently from Rust (real ms ping!)
pub async fn benchmark_all_addons(client: &Client, addons: &[Value]) -> Vec<AddonBenchmark> {
    let mut handles = Vec::new();
    for addon in addons {
        let Some(transport) = addon.get("transportUrl").and_then(|v| v.as_str()) else { continue };
        let name = addon
            .pointer("/manifest/name")
            .and_then(|v| v.as_str())
            .unwrap_or("Addon")
            .to_string();
        let res_arr = addon.pointer("/manifest/resources").and_then(|r| r.as_array());
        let has_stream = res_arr
            .map(|arr| arr.iter().any(|x| x.as_str() == Some("stream") || x.get("name").and_then(|n| n.as_str()) == Some("stream")))
            .unwrap_or(false);
        let has_sub = res_arr
            .map(|arr| arr.iter().any(|x| x.as_str() == Some("subtitles") || x.get("name").and_then(|n| n.as_str()) == Some("subtitles")))
            .unwrap_or(false);

        let base = transport.trim_end_matches("/manifest.json").trim_end_matches('/').to_string();
        let (test_url, kind) = if has_stream && !should_skip_non_video_stream_addon(&name, transport) {
            (format!("{base}/stream/movie/tt15239678.json"), "Kaynak".to_string())
        } else if has_sub {
            (format!("{base}/subtitles/movie/tt15239678.json"), "Altyazı".to_string())
        } else {
            (transport.to_string(), "Katalog".to_string())
        };

        let cli = client.clone();
        let t_url = transport.to_string();
        handles.push(tokio::spawn(async move {
            let t0 = Instant::now();
            let resp = cli.get(&test_url).timeout(Duration::from_millis(4200)).send().await;
            let ms = t0.elapsed().as_millis() as u64;
            let (ok, status) = match resp {
                Ok(r) if r.status().is_success() => (true, format!("{ms} ms · Hızlı")),
                Ok(r) => (false, format!("HTTP {}", r.status().as_u16())),
                Err(e) if e.is_timeout() => (false, "Zaman Aşımı".to_string()),
                Err(_) => (false, "Erişilemiyor".to_string()),
            };
            AddonBenchmark {
                transport_url: t_url,
                name,
                ms,
                ok,
                status,
                kind,
            }
        }));
    }

    let mut out = Vec::new();
    for h in handles {
        if let Ok(item) = h.await {
            out.push(item);
        }
    }
    out
}

/// Returns a curated, GitHub-safe Open Media Addon Directory (public domain, subtitle, and metadata addons).
/// Any additional compatible HTTP+JSON `manifest.json` addon URL can be added manually by the user.
pub async fn fetch_addon_store(_client: &Client) -> Value {
    let curated = vec![
        json!({
            "id": "opensubtitles-v3",
            "name": "OpenSubtitles v3",
            "category": "subtitles",
            "description": "Hash ve IMDb destekli açık kaynak çok dilli altyazı sağlayıcısı.",
            "manifestUrl": "https://opensubtitles-v3.strem.io/manifest.json",
            "badge": "Altyazı"
        }),
        json!({
            "id": "subtitledb",
            "name": "SubtitleDB",
            "category": "subtitles",
            "description": "Güncel film ve diziler için temiz Türkçe & İngilizce altyazı havuzu.",
            "manifestUrl": "https://api.thesubtitledb.org/integrations/stremio/manifest.json",
            "badge": "Altyazı"
        }),
        json!({
            "id": "turkcealtyazi",
            "name": "TurkceAltyazi.org",
            "category": "subtitles",
            "description": "Türkçe çeviri topluluğunun geniş yerel altyazı arşivi.",
            "manifestUrl": "https://5a0d1888fa64-turkcealtyaziorg.baby-beamup.club/manifest.json",
            "badge": "Türkçe"
        }),
        json!({
            "id": "streaming-catalogs",
            "name": "Streaming Catalogs (Netflix, Disney+, Apple TV+, HBO)",
            "category": "catalog",
            "description": "Popüler yayın platformlarının güncel katalog listelerini keşfet sekmesine ekler.",
            "manifestUrl": "https://7a82163c306e-stremio-netflix-catalog-addon.baby-beamup.club/manifest.json",
            "configureUrl": "https://7a82163c306e-stremio-netflix-catalog-addon.baby-beamup.club/configure",
            "badge": "Katalog"
        }),
        json!({
            "id": "tmdb",
            "name": "The Movie Database (TMDB)",
            "category": "catalog",
            "description": "Türkçe özet, afiş, koleksiyon ve yüksek doğruluklu TMDB metadata & katalogları.",
            "manifestUrl": "https://94c8cb9f702d-tmdb-addon.baby-beamup.club/manifest.json",
            "configureUrl": "https://94c8cb9f702d-tmdb-addon.baby-beamup.club/configure",
            "badge": "Metadata"
        }),
        json!({
            "id": "anime-kitsu",
            "name": "Anime Kitsu",
            "category": "anime",
            "description": "Anime katalogları, sezon eşleştirme ve Kitsu metadata desteği.",
            "manifestUrl": "https://anime-kitsu.strem.fun/manifest.json",
            "badge": "Anime"
        }),
        json!({
            "id": "public-domain-movies",
            "name": "Public Domain Cinema",
            "category": "stream",
            "description": "Telifsiz klasik sinema ve kamu malı filmler için açık medya kataloğu.",
            "manifestUrl": "https://publicdomainmovies.info/manifest.json",
            "badge": "Kamu Malı"
        }),
    ];

    json!({
        "curated": curated,
        "community": []
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fake_4k_domain_and_foreign_dub_detection() {
        // Sample case #1: Spanish 720p HDTV rip with "wolfmax4k.com" domain must NOT be tagged 4K!
        let spanish_720 = json!({
            "name": "AddonA\n[RD+] 720p",
            "title": "Tracker [HDTV 720p][Cap.206](wolfmax4k.com).mkv\n👤 3 💾 1.21 GB 🇪🇸",
            "url": "https://addon-a.example.invalid/resolve/abc/1"
        });
        let p_es = parse_stream("AddonA RD", &spanish_720).unwrap();
        assert_eq!(p_es.quality, "720p", "wolfmax4k.com must not trigger 4K!");
        assert!(p_es.languages.contains(&"ES".to_string()));
        assert!(p_es.is_foreign_dub);
        assert_eq!(p_es.lang_badge.as_deref(), Some("ES"));

        // Sample case #2: Russian 4K Rutracker rip
        let russian_4k = json!({
            "name": "AddonB | RD\n2160p",
            "title": "Tracker.2024.S02E06.2160p.AMZN.WEB-DL.H.265.RGzsRutracker.mkv\n👤 6 💾 4.5 GB",
            "url": "https://addon-b.example.invalid/playback/2"
        });
        let p_ru = parse_stream("AddonB | RD", &russian_4k).unwrap();
        assert_eq!(p_ru.quality, "4K");
        assert!(p_ru.languages.contains(&"RU".to_string()));
        assert!(p_ru.is_foreign_dub);
        assert_eq!(p_ru.lang_badge.as_deref(), Some("RU"));

        // Sample case #3: Clean English/Original 4K RD+ WEB-DL
        let clean_4k = json!({
            "name": "AddonA\n[RD+] 4k",
            "title": "Tracker.2024.S02E06.2160p.WEB.h265-ETHEL.mkv\n👤 12 💾 4.3 GB",
            "url": "https://addon-a.example.invalid/resolve/xyz/3"
        });
        let p_en = parse_stream("AddonA RD", &clean_4k).unwrap();
        assert_eq!(p_en.quality, "4K");
        assert!(p_en.is_rd_cached);
        assert!(!p_en.is_foreign_dub);
        assert!(p_en.languages.contains(&"EN".to_string()));
        assert!(p_en.rank_score > p_es.rank_score + 80);
        assert!(p_en.rank_score > p_ru.rank_score + 80);
        assert!(!p_en.is_broken);
    }

    #[test]
    fn test_broken_stream_detection_and_range_header_parsing() {
        let rd_dl = json!({
            "name": "AddonA\n[RD download] 4k",
            "title": "Tracker.2024.S02E06.2160p.WEB.h265-ETHEL.mkv\n👤 0 💾 4.3 GB",
            "url": "https://addon-a.example.invalid/resolve/abc/1"
        });
        let p_dl = parse_stream("AddonA RD", &rd_dl).unwrap();
        assert!(p_dl.is_broken);
        assert!(!p_dl.is_rd_cached);

        let dead_p2p = json!({
            "name": "AddonA 4k",
            "title": "Some.Movie.2160p.mkv\n👤 0 💾 22 GB",
            "infoHash": "0123456789abcdef0123456789abcdef01234567"
        });
        let p_dead = parse_stream("AddonA", &dead_p2p).unwrap();
        assert!(p_dead.is_broken);

        // Content-Range total size extraction (real 4.3GB vs fake 812KB Debrid error MP4)
        assert_eq!(parse_total_size_from_headers(Some("bytes 0-65535/4617089843"), Some(65536)), Some(4617089843));
        assert_eq!(parse_total_size_from_headers(Some("bytes 0-65535/812450"), Some(65536)), Some(812450));
    }

    #[test]
    fn test_tvmaze_schedule_parsing() {
        let sample = json!({
            "status": "Running",
            "_embedded": {
                "seasons": [
                    { "number": 1, "premiereDate": "2024-02-11", "episodeOrder": 13 },
                    { "number": 5, "premiereDate": "2027-03-15", "episodeOrder": 8, "summary": "<p>Fifth <b>season</b> announced.</p>" }
                ],
                "episodes": [
                    {
                        "season": 4,
                        "number": 10,
                        "name": "Kill Switch",
                        "airdate": "2027-01-17",
                        "airstamp": "2027-01-18T02:00:00+00:00",
                        "rating": { "average": null },
                        "summary": "<p>Upcoming episode.</p>"
                    }
                ]
            }
        });
        let sched = normalize_tvmaze_schedule(&sample).expect("schedule parsed");
        assert_eq!(sched.status.as_deref(), Some("Running"));
        let seasons = sched.seasons.as_array().unwrap();
        assert_eq!(seasons.len(), 2);
        assert_eq!(seasons[1]["number"].as_i64(), Some(5));
        assert_eq!(seasons[1]["premiereDate"].as_str(), Some("2027-03-15"));
        assert_eq!(seasons[1]["episodeOrder"].as_i64(), Some(8));
        assert_eq!(seasons[1]["summary"].as_str(), Some("Fifth season announced."));
        let eps = sched.episodes.as_array().unwrap();
        assert_eq!(eps[0]["airdate"].as_str(), Some("2027-01-17"));
        assert_eq!(eps[0]["summary"].as_str(), Some("Upcoming episode."));
    }

    #[test]
    fn test_2k_1440p_quality_detection() {
        let s_4k = parse_stream("AddonA RD", &json!({
            "name": "AddonA\n[RD+] 4k",
            "title": "Movie.2025.2160p.WEB-DL.H265.mkv\n👤 10 💾 12 GB",
            "url": "https://example.invalid/4k"
        })).unwrap();
        let s_1440 = parse_stream("AddonA RD", &json!({
            "name": "AddonA\n[RD+] 1440p",
            "title": "Movie.2025.1440p.WEB-DL.H265.mkv\n👤 10 💾 7.2 GB",
            "url": "https://example.invalid/1440p"
        })).unwrap();
        let s_2k_tag = parse_stream("AddonB | RD", &json!({
            "name": "AddonB | RD\n2K",
            "title": "Movie.2025.2K.QHD.AMZN.WEB-DL.mkv\n👤 10 💾 6.5 GB",
            "url": "https://example.invalid/2k"
        })).unwrap();
        let s_1080 = parse_stream("AddonA RD", &json!({
            "name": "AddonA\n[RD+] 1080p",
            "title": "Movie.2025.1080p.WEB-DL.H265.mkv\n👤 10 💾 4.1 GB",
            "url": "https://example.invalid/1080p"
        })).unwrap();
        let s_remaster_1080 = parse_stream("AddonA RD", &json!({
            "name": "AddonA\n[RD+] 1080p",
            "title": "Classic.1995.1080p.2K.Remaster.BluRay.x264.mkv\n👤 10 💾 9.5 GB",
            "url": "https://example.invalid/remaster"
        })).unwrap();
        let s_nba_1080 = parse_stream("AddonA RD", &json!({
            "name": "AddonA\n[RD+] 1080p",
            "title": "NBA.2K25.Documentary.1080p.WEB-DL.mkv\n👤 5 💾 2.2 GB",
            "url": "https://example.invalid/nba"
        })).unwrap();
        let s_domain_720 = parse_stream("AddonA RD", &json!({
            "name": "AddonA\n[RD+] 720p",
            "title": "Show.S01E01.720p.(movies2k.com).mkv\n👤 5 💾 1.1 GB",
            "url": "https://example.invalid/dom"
        })).unwrap();

        assert_eq!(s_1440.quality, "2K");
        assert_eq!(s_2k_tag.quality, "2K");
        assert_eq!(s_remaster_1080.quality, "1080p", "1080p 2K Remaster must stay 1080p");
        assert_eq!(s_nba_1080.quality, "1080p", "NBA 2K25 must not trigger 2K");
        assert_eq!(s_domain_720.quality, "720p", "movies2k.com domain must not trigger 2K");
        assert!(s_4k.rank_score > s_1440.rank_score);
        assert!(s_1440.rank_score > s_1080.rank_score);
    }
}
