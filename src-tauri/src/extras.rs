use crate::db::AppDb;
use crate::localize::localize_meta_to_tr;
use crate::stremio::{self, TurboCache};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

fn resize_amazon_img(url: &str, width: u32) -> String {
    if url.contains("media-amazon.com/images/") && url.ends_with(".jpg") && !url.contains("_SX") {
        let trimmed = url.trim_end_matches(".jpg");
        if trimmed.ends_with("_V1_") {
            return format!("{trimmed}SX{width}.jpg");
        } else if let Some(idx) = trimmed.rfind("._V1_") {
            return format!("{}._V1_SX{width}.jpg", &trimmed[..idx]);
        }
    }
    url.to_string()
}

/* ---------------- 1. 3-TIER POSTER FALLBACK & IMDB SUGGESTION SEARCH ---------------- */
pub async fn resolve_poster_url(client: &Client, db: &AppDb, imdb_id: &str) -> Option<String> {
    let clean = imdb_id.split(':').next().unwrap_or(imdb_id).trim();
    if !clean.starts_with("tt") || clean.len() < 6 {
        return None;
    }
    let ck = format!("poster_v1:{clean}");
    if let Some((cached, _)) = db.cache_get(&ck) {
        if cached == "__NONE__" {
            return None;
        }
        return Some(cached);
    }

    // Tier 1: Official IMDb GraphQL primaryImage
    let q = json!({
        "query": "query($id: ID!) { title(id: $id) { primaryImage { url } } }",
        "variables": { "id": clean }
    });
    if let Ok(resp) = client
        .post("https://caching.graphql.imdb.com/")
        .header("Content-Type", "application/json")
        .header("User-Agent", BROWSER_UA)
        .header("x-imdb-client-name", "imdb-web-next-localized")
        .header("Origin", "https://www.imdb.com")
        .header("Referer", "https://www.imdb.com/")
        .json(&q)
        .timeout(Duration::from_secs(5))
        .send()
        .await
    {
        if let Ok(val) = resp.json::<Value>().await {
            if let Some(u) = val.pointer("/data/title/primaryImage/url").and_then(|v| v.as_str()) {
                let sized = resize_amazon_img(u, 360);
                db.cache_set(&ck, &sized, 86400 * 30);
                return Some(sized);
            }
        }
    }

    // Tier 2: TVMaze lookup by IMDb ID (catches series missing from IMDb primaryImage)
    if let Ok(resp) = client
        .get(&format!("https://api.tvmaze.com/lookup/shows?imdb={clean}"))
        .timeout(Duration::from_secs(4))
        .send()
        .await
    {
        if let Ok(val) = resp.json::<Value>().await {
            if let Some(u) = val
                .pointer("/image/medium")
                .or_else(|| val.pointer("/image/original"))
                .and_then(|v| v.as_str())
            {
                db.cache_set(&ck, u, 86400 * 30);
                return Some(u.to_string());
            }
        }
    }

    db.cache_set(&ck, "__NONE__", 86400 * 7);
    None
}

/// Popularity-ranked IMDb instant search with REAL Amazon CDN posters!
pub async fn search_imdb_suggestions(client: &Client, query: &str) -> (Vec<Value>, Vec<Value>) {
    let trimmed = query.trim();
    if trimmed.len() < 2 {
        return (vec![], vec![]);
    }
    let enc = urlencoding::encode(trimmed);
    let url = format!("https://v3.sg.media-imdb.com/suggestion/x/{enc}.json");
    let Ok(resp) = client
        .get(&url)
        .header("User-Agent", BROWSER_UA)
        .timeout(Duration::from_secs(4))
        .send()
        .await
    else {
        return (vec![], vec![]);
    };
    let Ok(val) = resp.json::<Value>().await else {
        return (vec![], vec![]);
    };
    let Some(arr) = val.get("d").and_then(|v| v.as_array()) else {
        return (vec![], vec![]);
    };

    let mut movies = Vec::new();
    let mut series = Vec::new();
    for item in arr {
        let Some(id) = item.get("id").and_then(|v| v.as_str()) else { continue };
        if !id.starts_with("tt") {
            continue;
        }
        let name = item.get("l").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if name.is_empty() {
            continue;
        }
        let qid = item.get("qid").and_then(|v| v.as_str()).unwrap_or("");
        let year = item
            .get("y")
            .and_then(|v| v.as_i64())
            .map(|y| y.to_string())
            .unwrap_or_default();
        let raw_poster = item.pointer("/i/imageUrl").and_then(|v| v.as_str());
        let poster = raw_poster.map(|u| resize_amazon_img(u, 360));
        let stars = item.get("s").and_then(|v| v.as_str()).unwrap_or("");

        let is_series = matches!(qid, "tvSeries" | "tvMiniSeries" | "tvSpecial");
        let meta = json!({
            "id": id,
            "type": if is_series { "series" } else { "movie" },
            "name": name,
            "releaseInfo": year,
            "poster": poster,
            "description": stars,
            "_fromImdbSug": true
        });
        if is_series {
            series.push(meta);
        } else if matches!(qid, "movie" | "tvMovie" | "short" | "video" | "") {
            movies.push(meta);
        }
    }
    (movies, series)
}

/* ---------------- 2. PRIME VIDEO STYLE X-RAY CAST (EPISODE-SPECIFIC GUESTS + MAIN CAST) ---------------- */
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XRayActor {
    pub name: String,
    pub character: String,
    pub photo: Option<String>,
    #[serde(default)]
    pub is_guest: bool,
    #[serde(default)]
    pub imdb_name_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilmographyItem {
    pub id: String,
    pub media_type: String, // "series" | "movie"
    pub title: String,
    pub year: Option<i64>,
    pub end_year: Option<i64>,
    pub rating: Option<f64>,
    pub votes: i64,
    pub poster: Option<String>,
    pub character: String,
    pub episodes: u32,
    pub role_label: String,
    pub is_known_for: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersonFilmography {
    pub imdb_name_id: String,
    pub name: String,
    pub photo: Option<String>,
    pub birth_year: Option<i64>,
    pub bio_tr: String,
    pub known_for: Vec<FilmographyItem>,
    pub series: Vec<FilmographyItem>,
    pub movies: Vec<FilmographyItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XRayData {
    pub id: String,
    #[serde(default)]
    pub episode_id: Option<String>,
    #[serde(default)]
    pub episode_title: Option<String>,
    pub rating: Option<String>,
    pub director: Vec<String>,
    #[serde(default)]
    pub writers: Vec<String>,
    pub cast: Vec<XRayActor>,
    #[serde(default)]
    pub guest_cast: Vec<XRayActor>,
    pub tr_plot: String,
}

async fn imdb_graphql(client: &Client, body: &Value) -> Result<Value, String> {
    let resp = client
        .post("https://caching.graphql.imdb.com/")
        .header("Content-Type", "application/json")
        .header("User-Agent", BROWSER_UA)
        .header("x-imdb-client-name", "imdb-web-next-localized")
        .header("Origin", "https://www.imdb.com")
        .header("Referer", "https://www.imdb.com/")
        .json(body)
        .timeout(Duration::from_secs(7))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

async fn resolve_episode_imdb_and_regulars(
    client: &Client,
    series_id: &str,
    season: u32,
    episode: u32,
) -> (Option<String>, Option<String>, std::collections::HashSet<String>) {
    let mut regulars = std::collections::HashSet::new();
    let q = json!({
        "query": r#"query($id: ID!, $season: String!) {
            title(id: $id) {
                principalCredits {
                    category { text }
                    credits(limit: 10) {
                        name { nameText { text } }
                    }
                }
                episodes {
                    episodes(first: 100, filter: { includeSeasons: [$season] }) {
                        edges {
                            node {
                                id
                                titleText { text }
                                series { episodeNumber { seasonNumber episodeNumber } }
                            }
                        }
                    }
                }
            }
        }"#,
        "variables": { "id": series_id, "season": season.to_string() }
    });
    let Ok(val) = imdb_graphql(client, &q).await else {
        return (None, None, regulars);
    };
    if let Some(groups) = val.pointer("/data/title/principalCredits").and_then(|v| v.as_array()) {
        for g in groups {
            let cat = g.pointer("/category/text").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            if cat.contains("star") || cat.contains("cast") {
                if let Some(creds) = g.get("credits").and_then(|v| v.as_array()) {
                    for c in creds {
                        if let Some(nm) = c.pointer("/name/nameText/text").and_then(|v| v.as_str()) {
                            regulars.insert(nm.to_lowercase());
                        }
                    }
                }
            }
        }
    }
    let mut ep_id = None;
    let mut ep_title = None;
    if let Some(edges) = val.pointer("/data/title/episodes/episodes/edges").and_then(|v| v.as_array()) {
        for edge in edges {
            let Some(node) = edge.get("node") else { continue };
            let ep_num = node
                .pointer("/series/episodeNumber/episodeNumber")
                .and_then(|v| v.as_u64())
                .unwrap_or(0) as u32;
            if ep_num == episode {
                ep_id = node.get("id").and_then(|v| v.as_str()).map(|s| s.to_string());
                ep_title = node.pointer("/titleText/text").and_then(|v| v.as_str()).map(|s| s.to_string());
                break;
            }
        }
    }
    (ep_id, ep_title, regulars)
}

async fn fetch_tvmaze_episode_guests(
    client: &Client,
    series_imdb: &str,
    season: u32,
    episode: u32,
) -> Vec<XRayActor> {
    let mut out = Vec::new();
    let Ok(show_resp) = client
        .get(&format!("https://api.tvmaze.com/lookup/shows?imdb={series_imdb}"))
        .timeout(Duration::from_secs(4))
        .send()
        .await
    else {
        return out;
    };
    let Ok(show_val) = show_resp.json::<Value>().await else { return out };
    let Some(show_id) = show_val.get("id").and_then(|v| v.as_i64()) else { return out };

    let Ok(ep_resp) = client
        .get(&format!("https://api.tvmaze.com/shows/{show_id}/episodebynumber?season={season}&number={episode}"))
        .timeout(Duration::from_secs(4))
        .send()
        .await
    else {
        return out;
    };
    let Ok(ep_val) = ep_resp.json::<Value>().await else { return out };
    let Some(ep_id) = ep_val.get("id").and_then(|v| v.as_i64()) else { return out };

    let Ok(gc_resp) = client
        .get(&format!("https://api.tvmaze.com/episodes/{ep_id}/guestcast"))
        .timeout(Duration::from_secs(4))
        .send()
        .await
    else {
        return out;
    };
    let Ok(arr) = gc_resp.json::<Vec<Value>>().await else { return out };
    let mut seen = std::collections::HashSet::new();
    for item in arr {
        let Some(nm) = item.pointer("/person/name").and_then(|v| v.as_str()) else { continue };
        if !seen.insert(nm.to_lowercase()) {
            continue;
        }
        let ch = item
            .pointer("/character/name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let photo = item
            .pointer("/person/image/medium")
            .or_else(|| item.pointer("/character/image/medium"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        out.push(XRayActor {
            name: nm.to_string(),
            character: ch,
            photo,
            is_guest: true,
            imdb_name_id: None,
        });
    }
    out
}

pub async fn fetch_xray_cast(
    client: &Client,
    db: &AppDb,
    imdb_id: &str,
    media_type: &str,
    fallback_en_desc: &str,
    season: Option<u32>,
    episode: Option<u32>,
) -> Result<XRayData, String> {
    let clean = imdb_id.split(':').next().unwrap_or(imdb_id).trim();
    if !clean.starts_with("tt") {
        return Err("IMDb ID bulunamadı".to_string());
    }
    let ck = match (season, episode) {
        (Some(s), Some(e)) if s > 0 && e > 0 => format!("xray_v3:{clean}:s{s}e{e}"),
        _ => format!("xray_v3:{clean}"),
    };
    if let Some((raw, _)) = db.cache_get(&ck) {
        if let Ok(parsed) = serde_json::from_str::<XRayData>(&raw) {
            return Ok(parsed);
        }
    }

    // For series episodes: resolve the exact episode IMDb ID (e.g. tt34132017) + series regulars set!
    let (ep_id_opt, ep_title_opt, series_regulars) = match (season, episode) {
        (Some(s), Some(e)) if s > 0 && e > 0 => {
            resolve_episode_imdb_and_regulars(client, clean, s, e).await
        }
        _ => (None, None, std::collections::HashSet::new()),
    };
    let target_id = ep_id_opt.as_deref().unwrap_or(clean);
    let is_episode_lookup = ep_id_opt.is_some();

    let q = json!({
        "query": r#"query($id: ID!) {
            title(id: $id) {
                titleText { text }
                ratingsSummary { aggregateRating }
                plot { plotText { plainText } }
                principalCredits {
                    category { text }
                    credits(limit: 12) {
                        name { id nameText { text } primaryImage { url } }
                        ... on Cast { characters { name } }
                    }
                }
                cast: credits(first: 28, filter: { categories: ["cast"] }) {
                    edges {
                        node {
                            name { id nameText { text } primaryImage { url } }
                            ... on Cast { characters { name } }
                        }
                    }
                }
            }
        }"#,
        "variables": { "id": target_id }
    });

    let val = imdb_graphql(client, &q).await?;
    let title = val.pointer("/data/title").ok_or("X-Ray verisi bulunamadı")?;

    let rating = title
        .pointer("/ratingsSummary/aggregateRating")
        .and_then(|v| v.as_f64())
        .map(|r| format!("{r:.1}"));

    let episode_title = if is_episode_lookup {
        ep_title_opt.or_else(|| title.pointer("/titleText/text").and_then(|v| v.as_str()).map(|s| s.to_string()))
    } else {
        None
    };

    let mut director = Vec::new();
    let mut writers = Vec::new();
    let mut all_actors: Vec<XRayActor> = Vec::new();
    let mut seen_names = std::collections::HashSet::new();

    if let Some(groups) = title.get("principalCredits").and_then(|v| v.as_array()) {
        for g in groups {
            let cat = g.pointer("/category/text").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            let credits = g.get("credits").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            if cat.contains("director") || cat.contains("creator") {
                for c in credits {
                    if let Some(nm) = c.pointer("/name/nameText/text").and_then(|v| v.as_str()) {
                        if !director.contains(&nm.to_string()) {
                            director.push(nm.to_string());
                        }
                    }
                }
            } else if cat.contains("writer") {
                for c in credits {
                    if let Some(nm) = c.pointer("/name/nameText/text").and_then(|v| v.as_str()) {
                        if !writers.contains(&nm.to_string()) {
                            writers.push(nm.to_string());
                        }
                    }
                }
            } else if cat.contains("star") || cat.contains("cast") {
                for c in credits {
                    let Some(nm) = c.pointer("/name/nameText/text").and_then(|v| v.as_str()) else { continue };
                    if seen_names.insert(nm.to_lowercase()) {
                        let ch = c
                            .pointer("/characters/0/name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let photo = c
                            .pointer("/name/primaryImage/url")
                            .and_then(|v| v.as_str())
                            .map(|u| resize_amazon_img(u, 180));
                        let nm_id = c
                            .pointer("/name/id")
                            .and_then(|v| v.as_str())
                            .filter(|s| s.starts_with("nm"))
                            .map(|s| s.to_string());
                        let is_guest = is_episode_lookup && !series_regulars.contains(&nm.to_lowercase());
                        all_actors.push(XRayActor { name: nm.to_string(), character: ch, photo, is_guest, imdb_name_id: nm_id });
                    }
                }
            }
        }
    }

    if let Some(edges) = title.pointer("/cast/edges").and_then(|v| v.as_array()) {
        for e in edges {
            let Some(n) = e.get("node") else { continue };
            let Some(nm) = n.pointer("/name/nameText/text").and_then(|v| v.as_str()) else { continue };
            if seen_names.insert(nm.to_lowercase()) {
                let ch = n
                    .pointer("/characters/0/name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let photo = n
                    .pointer("/name/primaryImage/url")
                    .and_then(|v| v.as_str())
                    .map(|u| resize_amazon_img(u, 180));
                let nm_id = n
                    .pointer("/name/id")
                    .and_then(|v| v.as_str())
                    .filter(|s| s.starts_with("nm"))
                    .map(|s| s.to_string());
                let is_guest = is_episode_lookup && !series_regulars.contains(&nm.to_lowercase());
                all_actors.push(XRayActor { name: nm.to_string(), character: ch, photo, is_guest, imdb_name_id: nm_id });
            }
        }
    }

    let mut guest_cast: Vec<XRayActor> = Vec::new();
    let mut main_cast: Vec<XRayActor> = Vec::new();
    if is_episode_lookup {
        for actor in all_actors {
            if actor.is_guest {
                guest_cast.push(actor);
            } else {
                main_cast.push(actor);
            }
        }
    } else {
        main_cast = all_actors;
    }

    // Fallback / supplement guest stars via TVMaze if series episode had no IMDb guest stars
    if let (Some(s), Some(e)) = (season, episode) {
        if s > 0 && e > 0 && guest_cast.is_empty() {
            let tvm_guests = fetch_tvmaze_episode_guests(client, clean, s, e).await;
            for g in tvm_guests {
                if !series_regulars.contains(&g.name.to_lowercase()) {
                    guest_cast.push(g);
                }
            }
        }
    }

    let en_plot = title
        .pointer("/plot/plotText/plainText")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(fallback_en_desc);

    let loc_key = match (season, episode) {
        (Some(s), Some(e)) if s > 0 && e > 0 => format!("{clean}_s{s}e{e}"),
        _ => clean.to_string(),
    };
    let loc = localize_meta_to_tr(client, db, &loc_key, media_type, en_plot).await;
    let tr_plot = loc
        .get("trDescription")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(en_plot)
        .to_string();

    let data = XRayData {
        id: clean.to_string(),
        episode_id: ep_id_opt,
        episode_title,
        rating,
        director,
        writers,
        cast: main_cast.into_iter().take(12).collect(),
        guest_cast: guest_cast.into_iter().take(18).collect(),
        tr_plot,
    };
    if let Ok(s) = serde_json::to_string(&data) {
        db.cache_set(&ck, &s, 86400 * 7);
    }
    Ok(data)
}

/* ---------------- 2B. REAL ACTOR / DIRECTOR FILMOGRAPHY (IMDb GRAPHQL + TVMAZE FALLBACK) ---------------- */
pub fn map_imdb_credit_media_type(title_type_id: &str, is_series: bool) -> Option<&'static str> {
    match title_type_id {
        "tvSeries" | "tvMiniSeries" | "tvSpecial" => Some("series"),
        "movie" | "tvMovie" => Some("movie"),
        // Filter out non-playable / minor formats (shorts, video games, music videos, podcasts, single episodes)
        "short" | "tvShort" | "video" | "videoGame" | "musicVideo" | "podcastSeries" | "podcastEpisode" | "tvEpisode" => None,
        _ => if is_series { Some("series") } else { None },
    }
}

fn map_credit_role_label(cat_id: &str) -> &'static str {
    match cat_id.to_lowercase().as_str() {
        "director" => "Yönetmen",
        "writer" => "Senarist",
        "producer" => "Yapımcı",
        _ => "Oyuncu",
    }
}

async fn resolve_imdb_name_id(client: &Client, person_name: &str) -> Option<(String, Option<String>)> {
    let trimmed = person_name.trim();
    if trimmed.len() < 2 {
        return None;
    }
    let enc = urlencoding::encode(trimmed);
    let url = format!("https://v3.sg.media-imdb.com/suggestion/x/{enc}.json");
    let resp = client
        .get(&url)
        .header("User-Agent", BROWSER_UA)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .ok()?;
    let val: Value = resp.json().await.ok()?;
    let arr = val.get("d").and_then(|v| v.as_array())?;
    let needle = trimmed.to_lowercase();

    let mut best: Option<(i32, String, Option<String>)> = None;
    for item in arr {
        let Some(id) = item.get("id").and_then(|v| v.as_str()) else { continue };
        if !id.starts_with("nm") {
            continue;
        }
        let label = item.get("l").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        let photo = item
            .pointer("/i/imageUrl")
            .and_then(|v| v.as_str())
            .map(|u| resize_amazon_img(u, 280));
        let score = if label == needle {
            100
        } else if label.starts_with(&needle) || needle.starts_with(&label) {
            70
        } else {
            30
        } + if photo.is_some() { 10 } else { 0 };
        if best.as_ref().map(|b| score > b.0).unwrap_or(true) {
            best = Some((score, id.to_string(), photo));
        }
    }
    best.map(|(_, id, ph)| (id, ph))
}

async fn fetch_tvmaze_person_series(client: &Client, person_name: &str) -> Vec<FilmographyItem> {
    let mut out = Vec::new();
    let Ok(resp) = client
        .get(&format!("https://api.tvmaze.com/search/people?q={}", urlencoding::encode(person_name.trim())))
        .timeout(Duration::from_secs(4))
        .send()
        .await
    else {
        return out;
    };
    let Ok(arr) = resp.json::<Vec<Value>>().await else { return out };
    let needle = person_name.trim().to_lowercase();
    let person_id = arr
        .iter()
        .find(|p| p.pointer("/person/name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase() == needle)
        .or_else(|| arr.first())
        .and_then(|p| p.pointer("/person/id").and_then(|v| v.as_i64()));
    let Some(pid) = person_id else { return out };

    let Ok(cr_resp) = client
        .get(&format!("https://api.tvmaze.com/people/{pid}/castcredits?embed=show"))
        .timeout(Duration::from_secs(4))
        .send()
        .await
    else {
        return out;
    };
    let Ok(credits) = cr_resp.json::<Vec<Value>>().await else { return out };
    for cr in credits {
        let Some(show) = cr.pointer("/_embedded/show") else { continue };
        let Some(imdb) = show.pointer("/externals/imdb").and_then(|v| v.as_str()) else { continue };
        if !imdb.starts_with("tt") {
            continue;
        }
        let title = show.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if title.is_empty() {
            continue;
        }
        let year = show
            .get("premiered")
            .and_then(|v| v.as_str())
            .and_then(|s| s.get(0..4))
            .and_then(|y| y.parse::<i64>().ok());
        let end_year = show
            .get("ended")
            .and_then(|v| v.as_str())
            .and_then(|s| s.get(0..4))
            .and_then(|y| y.parse::<i64>().ok());
        let rating = show.pointer("/rating/average").and_then(|v| v.as_f64());
        let poster = show
            .pointer("/image/medium")
            .or_else(|| show.pointer("/image/original"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        out.push(FilmographyItem {
            id: imdb.to_string(),
            media_type: "series".to_string(),
            title,
            year,
            end_year,
            rating,
            votes: 0,
            poster,
            character: String::new(),
            episodes: 0,
            role_label: "Oyuncu".to_string(),
            is_known_for: false,
        });
    }
    out
}

fn parse_filmography_title_node(
    title: &Value,
    character: String,
    episodes: u32,
    role_label: &str,
    is_known_for: bool,
) -> Option<FilmographyItem> {
    let id = title.get("id").and_then(|v| v.as_str())?;
    if !id.starts_with("tt") {
        return None;
    }
    let name = title.pointer("/titleText/text").and_then(|v| v.as_str())?.trim().to_string();
    if name.is_empty() {
        return None;
    }
    let tt_id = title.pointer("/titleType/id").and_then(|v| v.as_str()).unwrap_or("");
    let is_series = title.pointer("/titleType/isSeries").and_then(|v| v.as_bool()).unwrap_or(false);
    let media_type = map_imdb_credit_media_type(tt_id, is_series)?;
    let year = title.pointer("/releaseYear/year").and_then(|v| v.as_i64());
    let end_year = title.pointer("/releaseYear/endYear").and_then(|v| v.as_i64());
    let rating = title.pointer("/ratingsSummary/aggregateRating").and_then(|v| v.as_f64());
    let votes = title.pointer("/ratingsSummary/voteCount").and_then(|v| v.as_i64()).unwrap_or(0);
    let poster = title
        .pointer("/primaryImage/url")
        .and_then(|v| v.as_str())
        .map(|u| resize_amazon_img(u, 280));
    Some(FilmographyItem {
        id: id.to_string(),
        media_type: media_type.to_string(),
        title: name,
        year,
        end_year,
        rating,
        votes,
        poster,
        character,
        episodes,
        role_label: role_label.to_string(),
        is_known_for,
    })
}

fn prominence_score(it: &FilmographyItem) -> i64 {
    let kf_bonus = if it.is_known_for { 10_000_000 } else { 0 };
    let ep_bonus = (it.episodes as i64).min(200) * 18_000;
    let rat_bonus = ((it.rating.unwrap_or(0.0) * 1000.0) as i64) * 12;
    let poster_bonus = if it.poster.is_some() { 20_000 } else { 0 };
    kf_bonus + it.votes + ep_bonus + rat_bonus + poster_bonus
}

fn merge_filmography_items(
    known_for_raw: Vec<FilmographyItem>,
    credits_raw: Vec<FilmographyItem>,
    tvmaze_raw: Vec<FilmographyItem>,
) -> (Vec<FilmographyItem>, Vec<FilmographyItem>, Vec<FilmographyItem>) {
    let mut by_id: HashMap<String, FilmographyItem> = HashMap::new();
    let mut kf_order: Vec<String> = Vec::new();

    for it in known_for_raw {
        if !kf_order.contains(&it.id) {
            kf_order.push(it.id.clone());
        }
        by_id.insert(it.id.clone(), it);
    }

    for it in credits_raw.into_iter().chain(tvmaze_raw.into_iter()) {
        if let Some(ex) = by_id.get_mut(&it.id) {
            if ex.character.is_empty() && !it.character.is_empty() {
                ex.character = it.character;
            }
            if ex.episodes == 0 && it.episodes > 0 {
                ex.episodes = it.episodes;
            }
            if ex.poster.is_none() && it.poster.is_some() {
                ex.poster = it.poster;
            }
            if ex.rating.is_none() && it.rating.is_some() {
                ex.rating = it.rating;
            }
            if ex.votes < it.votes {
                ex.votes = it.votes;
            }
            if ex.end_year.is_none() && it.end_year.is_some() {
                ex.end_year = it.end_year;
            }
        } else {
            by_id.insert(it.id.clone(), it);
        }
    }

    let mut known_for: Vec<FilmographyItem> = kf_order
        .into_iter()
        .filter_map(|id| by_id.get(&id).cloned())
        .collect();

    let mut series: Vec<FilmographyItem> = Vec::new();
    let mut movies: Vec<FilmographyItem> = Vec::new();
    for item in by_id.into_values() {
        if item.media_type == "series" {
            series.push(item);
        } else {
            movies.push(item);
        }
    }

    series.sort_by(|a, b| prominence_score(b).cmp(&prominence_score(a)));
    movies.sort_by(|a, b| prominence_score(b).cmp(&prominence_score(a)));

    // Supplement known_for up to 8 items with top-prominence series & movies if IMDb returned < 4
    if known_for.len() < 4 {
        let mut combined: Vec<FilmographyItem> = series.iter().chain(movies.iter()).cloned().collect();
        combined.sort_by(|a, b| prominence_score(b).cmp(&prominence_score(a)));
        for c in combined {
            if !known_for.iter().any(|x| x.id == c.id) {
                known_for.push(c);
                if known_for.len() >= 6 {
                    break;
                }
            }
        }
    }

    (known_for, series.into_iter().take(45).collect(), movies.into_iter().take(45).collect())
}

/// Fetches a complete, verified Filmography (TV Series + Movies + Known For + Turkish Bio)
/// using IMDb GraphQL `name(id: "nm...")` with automatic TVMaze series supplement and 14-day SQLite caching.
pub async fn fetch_person_filmography(
    client: &Client,
    db: &AppDb,
    person_name: &str,
    imdb_name_id: Option<&str>,
) -> Result<PersonFilmography, String> {
    let clean_name = person_name.trim();
    let explicit_nm = imdb_name_id
        .map(|s| s.trim())
        .filter(|s| s.starts_with("nm") && s.len() >= 5)
        .map(|s| s.to_string());

    let (nm_id, sug_photo) = if let Some(id) = explicit_nm {
        (id, None)
    } else if let Some((id, ph)) = resolve_imdb_name_id(client, clean_name).await {
        (id, ph)
    } else {
        // Pure TVMaze fallback if IMDb suggestion lookup failed
        let tvm = fetch_tvmaze_person_series(client, clean_name).await;
        if tvm.is_empty() {
            return Err("Oyuncu filmografisi bulunamadı".to_string());
        }
        let (kf, series, movies) = merge_filmography_items(vec![], vec![], tvm);
        return Ok(PersonFilmography {
            imdb_name_id: String::new(),
            name: clean_name.to_string(),
            photo: None,
            birth_year: None,
            bio_tr: String::new(),
            known_for: kf,
            series,
            movies,
        });
    };

    let ck = format!("person_v1:{nm_id}");
    if let Some((raw, is_fresh)) = db.cache_get(&ck) {
        if is_fresh {
            if let Ok(parsed) = serde_json::from_str::<PersonFilmography>(&raw) {
                return Ok(parsed);
            }
        }
    }

    let q = json!({
        "query": r#"query($id: ID!) {
            name(id: $id) {
                id
                nameText { text }
                primaryImage { url }
                birthDate { dateComponents { year } }
                bio { text { plainText } }
                knownFor(first: 8) {
                    edges {
                        node {
                            title {
                                id
                                titleText { text }
                                titleType { id isSeries }
                                releaseYear { year endYear }
                                ratingsSummary { aggregateRating voteCount }
                                primaryImage { url }
                            }
                            credit {
                                ... on Cast {
                                    characters { name }
                                    episodeCredits(first: 1) { total }
                                }
                            }
                        }
                    }
                }
                credits(first: 80, filter: { categories: ["actor", "actress", "director", "writer"] }) {
                    edges {
                        node {
                            category { id }
                            title {
                                id
                                titleText { text }
                                titleType { id isSeries }
                                releaseYear { year endYear }
                                ratingsSummary { aggregateRating voteCount }
                                primaryImage { url }
                            }
                            ... on Cast {
                                characters { name }
                                episodeCredits(first: 1) { total }
                            }
                        }
                    }
                }
            }
        }"#,
        "variables": { "id": nm_id }
    });

    let val = imdb_graphql(client, &q).await?;
    let nm = val.pointer("/data/name").ok_or("IMDb kişi profili alınamadı")?;

    let display_name = nm
        .pointer("/nameText/text")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(clean_name)
        .to_string();
    let photo = nm
        .pointer("/primaryImage/url")
        .and_then(|v| v.as_str())
        .map(|u| resize_amazon_img(u, 280))
        .or(sug_photo);
    let birth_year = nm.pointer("/birthDate/dateComponents/year").and_then(|v| v.as_i64());

    let raw_bio = nm
        .pointer("/bio/text/plainText")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    // Keep concise first 2 sentences for clean Turkish bio translation
    let short_en_bio: String = if raw_bio.is_empty() {
        String::new()
    } else {
        let mut sents = Vec::new();
        for part in raw_bio.split(". ") {
            let p = part.trim();
            if !p.is_empty() {
                sents.push(p);
                if sents.len() >= 2 || sents.join(". ").len() >= 260 {
                    break;
                }
            }
        }
        let mut j = sents.join(". ");
        if !j.is_empty() && !j.ends_with('.') {
            j.push('.');
        }
        j.chars().take(340).collect()
    };

    let mut kf_items = Vec::new();
    if let Some(edges) = nm.pointer("/knownFor/edges").and_then(|v| v.as_array()) {
        for e in edges {
            let Some(node) = e.get("node") else { continue };
            let Some(title) = node.get("title") else { continue };
            let ch = node
                .pointer("/credit/characters/0/name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let eps = node
                .pointer("/credit/episodeCredits/total")
                .and_then(|v| v.as_u64())
                .unwrap_or(0) as u32;
            if let Some(it) = parse_filmography_title_node(title, ch, eps, "Oyuncu", true) {
                kf_items.push(it);
            }
        }
    }

    let mut cr_items = Vec::new();
    if let Some(edges) = nm.pointer("/credits/edges").and_then(|v| v.as_array()) {
        for e in edges {
            let Some(node) = e.get("node") else { continue };
            let Some(title) = node.get("title") else { continue };
            let cat_id = node.pointer("/category/id").and_then(|v| v.as_str()).unwrap_or("actor");
            let ch = node
                .pointer("/characters/0/name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let eps = node
                .pointer("/episodeCredits/total")
                .and_then(|v| v.as_u64())
                .unwrap_or(0) as u32;
            if let Some(it) = parse_filmography_title_node(title, ch, eps, map_credit_role_label(cat_id), false) {
                cr_items.push(it);
            }
        }
    }

    // Supplement with TVMaze series credits if IMDb returned very few series
    let tvm_items = if cr_items.iter().filter(|x| x.media_type == "series").count() < 3 {
        fetch_tvmaze_person_series(client, &display_name).await
    } else {
        vec![]
    };

    let (known_for, series, movies) = merge_filmography_items(kf_items, cr_items, tvm_items);

    let bio_tr = if !short_en_bio.is_empty() {
        crate::subtitles::translate_en_to_tr(client, &short_en_bio)
            .await
            .unwrap_or(short_en_bio)
    } else {
        String::new()
    };

    let res = PersonFilmography {
        imdb_name_id: nm_id,
        name: display_name,
        photo,
        birth_year,
        bio_tr,
        known_for,
        series,
        movies,
    };
    if let Ok(s) = serde_json::to_string(&res) {
        db.cache_set(&ck, &s, 86_400 * 14);
    }
    Ok(res)
}

/* ---------------- 3. SOUNDTRACK (OST) EXPLORER (ITUNES FREE API + SPOTIFY/YT LINKS) ---------------- */
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OstTrack {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub artwork: Option<String>,
    pub preview_url: Option<String>,
    pub duration_ms: u64,
    pub spotify_url: String,
    pub ytmusic_url: String,
}

pub async fn fetch_soundtrack(client: &Client, db: &AppDb, title: &str, year: Option<&str>) -> Vec<OstTrack> {
    let clean = title.trim();
    if clean.is_empty() {
        return vec![];
    }
    let ck = format!("ost_v1:{}:{}", clean.to_lowercase(), year.unwrap_or(""));
    if let Some((raw, _)) = db.cache_get(&ck) {
        if let Ok(v) = serde_json::from_str::<Vec<OstTrack>>(&raw) {
            return v;
        }
    }

    let query = format!("{clean} soundtrack");
    let url = format!(
        "https://itunes.apple.com/search?term={}&media=music&entity=song&limit=14",
        urlencoding::encode(&query)
    );
    let mut tracks = Vec::new();
    if let Ok(resp) = client.get(&url).timeout(Duration::from_secs(6)).send().await {
        if let Ok(val) = resp.json::<Value>().await {
            if let Some(arr) = val.get("results").and_then(|v| v.as_array()) {
                for r in arr {
                    let t_name = r.get("trackName").and_then(|v| v.as_str()).unwrap_or("").trim();
                    let artist = r.get("artistName").and_then(|v| v.as_str()).unwrap_or("").trim();
                    if t_name.is_empty() {
                        continue;
                    }
                    let album = r.get("collectionName").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let artwork = r
                        .get("artworkUrl100")
                        .and_then(|v| v.as_str())
                        .map(|u| u.replace("100x100bb", "240x240bb"));
                    let preview_url = r.get("previewUrl").and_then(|v| v.as_str()).map(|s| s.to_string());
                    let duration_ms = r.get("trackTimeMillis").and_then(|v| v.as_u64()).unwrap_or(0);
                    let q_raw = format!("{t_name} {artist}");
                    let search_q = urlencoding::encode(&q_raw).into_owned();
                    tracks.push(OstTrack {
                        title: t_name.to_string(),
                        artist: artist.to_string(),
                        album,
                        artwork,
                        preview_url,
                        duration_ms,
                        spotify_url: format!("https://open.spotify.com/search/{search_q}"),
                        ytmusic_url: format!("https://music.youtube.com/search?q={search_q}"),
                    });
                }
            }
        }
    }
    if !tracks.is_empty() {
        if let Ok(s) = serde_json::to_string(&tracks) {
            db.cache_set(&ck, &s, 86400 * 7);
        }
    }
    tracks
}

/* ---------------- 4. REAL-DEBRID IN-APP CLOUD MANAGER ---------------- */
/// Auto-extracts the user's Real-Debrid API key from saved settings or installed addon manifest URLs.
pub fn extract_rd_key(db: &AppDb, addons: &[Value]) -> Option<String> {
    if let Ok(Some(saved)) = db.get("cc_rd_key") {
        let t = saved.trim();
        if t.len() >= 16 {
            return Some(t.to_string());
        }
    }
    for a in addons {
        let u = a.get("transportUrl").and_then(|v| v.as_str()).unwrap_or("");
        if let Some(pos) = u.to_lowercase().find("realdebrid=") {
            let rest = &u[pos + "realdebrid=".len()..];
            let token: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .collect();
            if token.len() >= 16 {
                return Some(token);
            }
        }
    }
    None
}

pub async fn rd_get_dashboard(client: &Client, db: &AppDb, addons: &[Value]) -> Result<Value, String> {
    let Some(token) = extract_rd_key(db, addons) else {
        return Ok(json!({ "configured": false }));
    };
    let auth = format!("Bearer {token}");

    let (u_res, d_res, t_res) = tokio::join!(
        client
            .get("https://api.real-debrid.com/rest/1.0/user")
            .header("Authorization", &auth)
            .timeout(Duration::from_secs(6))
            .send(),
        client
            .get("https://api.real-debrid.com/rest/1.0/downloads?limit=40")
            .header("Authorization", &auth)
            .timeout(Duration::from_secs(6))
            .send(),
        client
            .get("https://api.real-debrid.com/rest/1.0/torrents?limit=40")
            .header("Authorization", &auth)
            .timeout(Duration::from_secs(6))
            .send()
    );

    let user = match u_res {
        Ok(r) if r.status().is_success() => r.json::<Value>().await.unwrap_or(json!({})),
        Ok(r) => return Err(format!("Real-Debrid kimlik hatası (HTTP {})", r.status().as_u16())),
        Err(e) => return Err(format!("Real-Debrid bağlantı hatası: {e}")),
    };
    let downloads = match d_res {
        Ok(r) if r.status().is_success() => r.json::<Value>().await.unwrap_or(json!([])),
        _ => json!([]),
    };
    let torrents = match t_res {
        Ok(r) if r.status().is_success() => r.json::<Value>().await.unwrap_or(json!([])),
        _ => json!([]),
    };

    Ok(json!({
        "configured": true,
        "user": user,
        "downloads": downloads,
        "torrents": torrents
    }))
}

pub async fn rd_unrestrict_link(client: &Client, db: &AppDb, addons: &[Value], link: &str) -> Result<Value, String> {
    let token = extract_rd_key(db, addons).ok_or("Real-Debrid API anahtarı bulunamadı")?;
    let resp = client
        .post("https://api.real-debrid.com/rest/1.0/unrestrict/link")
        .header("Authorization", format!("Bearer {token}"))
        .form(&[("link", link)])
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Link çözümlenemedi (HTTP {})", resp.status().as_u16()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

pub async fn rd_delete_item(
    client: &Client,
    db: &AppDb,
    addons: &[Value],
    kind: &str,
    id: &str,
) -> Result<(), String> {
    let token = extract_rd_key(db, addons).ok_or("Real-Debrid API anahtarı bulunamadı")?;
    let endpoint = match kind {
        "torrent" => format!("https://api.real-debrid.com/rest/1.0/torrents/delete/{id}"),
        _ => format!("https://api.real-debrid.com/rest/1.0/downloads/delete/{id}"),
    };
    let resp = client
        .delete(&endpoint)
        .header("Authorization", format!("Bearer {token}"))
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() && resp.status().as_u16() != 204 {
        return Err(format!("Silinemedi (HTTP {})", resp.status().as_u16()));
    }
    Ok(())
}

/* ---------------- 5. 4K QUALITY DROP WATCHER ---------------- */
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchAlertResult {
    pub id: String,
    pub has_4k: bool,
    pub is_rd_4k: bool,
    pub is_hdr: bool,
    pub best_label: String,
    pub stream_count: usize,
}

pub async fn check_4k_alerts(
    client: &Client,
    cache: &Arc<TurboCache>,
    addons: &[Value],
    items: Vec<(String, String)>, // (id, type)
) -> Vec<WatchAlertResult> {
    let mut results = Vec::new();
    for (id, mtype) in items.into_iter().take(12) {
        let streams = stremio::stream_all_addons(client, cache, addons, &mtype, &id, |_, _| {}).await;
        let best_4k = streams.iter().find(|s| {
            let low = format!("{} {}", s.title, s.name).to_lowercase();
            let is_cam = low.contains("cam") || low.contains("hdcam") || low.contains("ts ") || low.contains("telesync");
            s.quality == "4K" && !is_cam
        });
        results.push(WatchAlertResult {
            id,
            has_4k: best_4k.is_some(),
            is_rd_4k: best_4k.map(|s| s.is_rd_cached).unwrap_or(false),
            is_hdr: best_4k.map(|s| s.is_hdr || s.is_dv).unwrap_or(false),
            best_label: best_4k
                .map(|s| {
                    let mut tags = vec!["4K".to_string()];
                    if s.is_dv { tags.push("DV".into()); }
                    else if s.is_hdr { tags.push("HDR".into()); }
                    if s.is_rd_cached { tags.push("RD+".into()); }
                    if let Some(ref sz) = s.size_label { tags.push(sz.clone()); }
                    tags.join(" · ")
                })
                .unwrap_or_else(|| "Henüz 4K düşmedi".to_string()),
            stream_count: streams.len(),
        });
    }
    results
}

/* ---------------- 6. NETFLIX SEEKBAR THUMBNAIL SCRUBBING (FFMPEG + LRU CACHE) ---------------- */
pub struct ThumbnailCache {
    entries: Mutex<HashMap<String, String>>,
}

impl ThumbnailCache {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            entries: Mutex::new(HashMap::new()),
        })
    }

    pub fn get(&self, key: &str) -> Option<String> {
        self.entries.lock().ok()?.get(key).cloned()
    }

    pub fn put(&self, key: String, val: String) {
        if let Ok(mut m) = self.entries.lock() {
            if m.len() > 160 {
                m.clear();
            }
            m.insert(key, val);
        }
    }
}

fn find_ffmpeg() -> Option<PathBuf> {
    let mut cands = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            cands.push(dir.join("runtime").join("ffmpeg.exe"));
            cands.push(dir.join("bin").join("ffmpeg.exe"));
            cands.push(dir.join("ffmpeg.exe"));
        }
    }
    if let Some(r) = dirs::data_dir() {
        cands.push(r.join("zapcine").join("runtime").join("ffmpeg.exe"));
        cands.push(r.join("crimson-cinema").join("runtime").join("ffmpeg.exe"));
    }
    if let Some(hit) = cands.into_iter().find(|p| p.exists()) {
        return Some(hit);
    }
    Some(PathBuf::from("ffmpeg"))
}

pub async fn extract_seek_thumbnail(
    thumbs: &Arc<ThumbnailCache>,
    stream_url: &str,
    seconds: f64,
) -> Result<String, String> {
    // Snap to 10-second buckets so scrubbing hits instant RAM cache!
    let bucket = ((seconds.max(0.0) / 10.0).round() as u64) * 10;
    let cache_key = format!("{}@{bucket}", stream_url.chars().take(120).collect::<String>());
    if let Some(hit) = thumbs.get(&cache_key) {
        return Ok(hit);
    }

    let ffmpeg = find_ffmpeg().ok_or("ffmpeg bulunamadı")?;
    let url_owned = stream_url.to_string();
    let b64 = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let mut cmd = Command::new(&ffmpeg);
        cmd.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{bucket}"),
            "-i",
            &url_owned,
            "-frames:v",
            "1",
            "-vf",
            "scale=240:-2",
            "-q:v",
            "7",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "pipe:1",
        ]);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW

        let out = cmd.output().map_err(|e| e.to_string())?;
        if !out.status.success() || out.stdout.len() < 400 {
            return Err("Kare yakalanamadı".to_string());
        }
        Ok(format!("data:image/jpeg;base64,{}", base64_encode(&out.stdout)))
    })
    .await
    .map_err(|e| e.to_string())??;

    thumbs.put(cache_key, b64.clone());
    Ok(b64)
}

fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 63) as usize] as char);
        out.push(TABLE[((triple >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((triple >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(triple & 63) as usize] as char } else { '=' });
    }
    out
}

/* ---------------- 7. DEBRID & NETWORK SPEED PING + COMPONENT STATUS ---------------- */
pub async fn probe_network_and_components(client: &Client, db: &AppDb, addons: &[Value]) -> Value {
    let t_cine = Instant::now();
    let cine_ok = client
        .get("https://api.tvmaze.com/shows/1")
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false);
    let cine_ms = t_cine.elapsed().as_millis() as u64;

    let t_rd = Instant::now();
    let rd_ok = client
        .get("https://api.real-debrid.com/rest/1.0/time")
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false);
    let rd_ms = t_rd.elapsed().as_millis() as u64;

    let has_rd_key = extract_rd_key(db, addons).is_some();

    // Check latest official shinchiro/mpv-winbuild-cmake release tag silently
    let latest_mpv_tag = client
        .get("https://api.github.com/repos/shinchiro/mpv-winbuild-cmake/releases/latest")
        .header("User-Agent", "ZapCine")
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .ok()
        .and_then(|r| if r.status().is_success() { Some(r) } else { None });
    let mpv_latest = match latest_mpv_tag {
        Some(r) => r
            .json::<Value>()
            .await
            .ok()
            .and_then(|v| v.get("tag_name").and_then(|t| t.as_str()).map(|s| s.to_string())),
        None => None,
    };

    json!({
        "catalogOk": cine_ok,
        "catalogMs": cine_ms,
        "cinemetaOk": cine_ok,
        "cinemetaMs": cine_ms,
        "rdOk": rd_ok,
        "rdMs": rd_ms,
        "hasRdKey": has_rd_key,
        "ffmpegFound": find_ffmpeg().map(|p| p.exists()).unwrap_or(false),
        "latestMpvRelease": mpv_latest
    })
}

/* ---------------- 7. OFFICIAL TRAILERS, TEASERS & EXTRAS (IMDB GRAPHQL) ---------------- */
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtrasVideo {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub duration_sec: u64,
    pub thumbnail: String,
    pub mp4_url: String,
}

fn translate_video_kind(raw: &str) -> String {
    match raw.trim().to_lowercase().as_str() {
        "trailer" => "Fragman".to_string(),
        "teaser" => "Teaser".to_string(),
        "clip" => "Klip".to_string(),
        "featurette" | "behind the scenes" => "Kamera Arkası".to_string(),
        "interview" => "Röportaj".to_string(),
        other if other.is_empty() => "Video".to_string(),
        _ => raw.to_string(),
    }
}

pub async fn fetch_extras_videos(client: &Client, db: &AppDb, imdb_id: &str) -> Vec<ExtrasVideo> {
    let clean = imdb_id.split(':').next().unwrap_or(imdb_id).trim();
    if !clean.starts_with("tt") {
        return vec![];
    }
    let ck = format!("extras_vids_v1:{clean}");
    if let Some((raw, _)) = db.cache_get(&ck) {
        if let Ok(v) = serde_json::from_str::<Vec<ExtrasVideo>>(&raw) {
            return v;
        }
    }

    let q = json!({
        "query": r#"query($id: ID!) {
            title(id: $id) {
                primaryVideos(first: 10) {
                    edges {
                        node {
                            id
                            name { value }
                            contentType { displayName { value } }
                            runtime { value }
                            thumbnail { url }
                            playbackURLs { url videoDefinition videoMimeType }
                        }
                    }
                }
            }
        }"#,
        "variables": { "id": clean }
    });

    let Ok(val) = imdb_graphql(client, &q).await else {
        return vec![];
    };
    let Some(edges) = val.pointer("/data/title/primaryVideos/edges").and_then(|v| v.as_array()) else {
        return vec![];
    };

    let mut out = Vec::new();
    for edge in edges {
        let Some(node) = edge.get("node") else { continue };
        let id = node.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let title = node.pointer("/name/value").and_then(|v| v.as_str()).unwrap_or("Fragman").to_string();
        let kind_raw = node.pointer("/contentType/displayName/value").and_then(|v| v.as_str()).unwrap_or("Trailer");
        let duration_sec = node.pointer("/runtime/value").and_then(|v| v.as_u64()).unwrap_or(0);
        let thumb_raw = node.pointer("/thumbnail/url").and_then(|v| v.as_str()).unwrap_or("");
        let thumbnail = resize_amazon_img(thumb_raw, 480);

        let urls = node.get("playbackURLs").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let best_mp4 = urls
            .iter()
            .filter(|u| {
                u.get("videoMimeType")
                    .and_then(|m| m.as_str())
                    .map(|m| m.to_lowercase().contains("mp4"))
                    .unwrap_or(false)
            })
            .max_by_key(|u| {
                let def = u.get("videoDefinition").and_then(|d| d.as_str()).unwrap_or("");
                if def.contains("1080") { 1080 } else if def.contains("720") { 720 } else if def.contains("480") { 480 } else { 360 }
            })
            .and_then(|u| u.get("url").and_then(|v| v.as_str()))
            .unwrap_or("")
            .to_string();

        if !best_mp4.is_empty() {
            out.push(ExtrasVideo {
                id,
                title,
                kind: translate_video_kind(kind_raw),
                duration_sec,
                thumbnail,
                mp4_url: best_mp4,
            });
        }
    }

    if !out.is_empty() {
        if let Ok(s) = serde_json::to_string(&out) {
            db.cache_set(&ck, &s, 86400 * 7);
        }
    }
    out
}

/* ---------------- 8. IN-APP GITHUB RELEASES UPDATE CHECKER ---------------- */
const GITHUB_LATEST_RELEASE_API: &str = "https://api.github.com/repos/Zaptomark/zapcine/releases/latest";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_url: String,
    pub setup_download_url: Option<String>,
    pub portable_download_url: Option<String>,
    pub published_at: Option<String>,
    pub notes_summary: String,
}

fn parse_semver_tuple(raw: &str) -> (u64, u64, u64) {
    let clean = raw
        .trim()
        .trim_start_matches('v')
        .trim_start_matches('V')
        .split(['-', '+'])
        .next()
        .unwrap_or("0.0.0");
    let mut parts = clean.split('.').map(|s| s.parse::<u64>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

pub fn is_newer_semver(current: &str, latest: &str) -> bool {
    parse_semver_tuple(latest) > parse_semver_tuple(current)
}

pub async fn check_github_update(client: &Client) -> Result<AppUpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let resp = client
        .get(GITHUB_LATEST_RELEASE_API)
        .header("User-Agent", format!("ZapCine/{current}"))
        .header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .map_err(|e| format!("GitHub sürüm kontrolü başarısız: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("GitHub API HTTP {}", resp.status().as_u16()));
    }

    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Sürüm yanıtı okunamadı: {e}"))?;

    let tag = val
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or(&current);
    let latest_clean = tag.trim().trim_start_matches(['v', 'V']).to_string();
    let release_url = val
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or("https://github.com/Zaptomark/zapcine/releases/latest")
        .to_string();
    let published_at = val
        .get("published_at")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let body = val.get("body").and_then(|v| v.as_str()).unwrap_or("");
    let notes_summary = body.chars().take(420).collect::<String>();

    let mut setup_download_url = None;
    let mut portable_download_url = None;
    if let Some(assets) = val.get("assets").and_then(|v| v.as_array()) {
        for a in assets {
            let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            let dl = a
                .get("browser_download_url")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            if name.ends_with(".exe") && name.contains("setup") {
                setup_download_url = dl;
            } else if name.ends_with(".zip") && name.contains("portable") {
                portable_download_url = dl;
            }
        }
    }

    Ok(AppUpdateInfo {
        update_available: is_newer_semver(&current, &latest_clean),
        current_version: current,
        latest_version: latest_clean,
        release_url,
        setup_download_url,
        portable_download_url,
        published_at,
        notes_summary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_semver_update_comparison() {
        assert!(is_newer_semver("4.0.0", "v4.0.1"));
        assert!(is_newer_semver("4.0.0", "4.1.0"));
        assert!(is_newer_semver("4.0.0", "5.0.0"));
        assert!(!is_newer_semver("4.0.0", "v4.0.0"));
        assert!(!is_newer_semver("4.0.0", "3.9.9"));
        assert!(!is_newer_semver("4.1.0", "v4.0.9"));
    }

    #[test]
    fn test_filmography_title_type_filter_and_merge() {
        assert_eq!(map_imdb_credit_media_type("tvSeries", true), Some("series"));
        assert_eq!(map_imdb_credit_media_type("tvMiniSeries", true), Some("series"));
        assert_eq!(map_imdb_credit_media_type("movie", false), Some("movie"));
        assert_eq!(map_imdb_credit_media_type("tvMovie", false), Some("movie"));
        assert_eq!(map_imdb_credit_media_type("short", false), None);
        assert_eq!(map_imdb_credit_media_type("videoGame", false), None);

        let kf = vec![FilmographyItem {
            id: "tt1196946".to_string(),
            media_type: "series".to_string(),
            title: "The Mentalist".to_string(),
            year: Some(2008),
            end_year: Some(2015),
            rating: Some(8.2),
            votes: 210_000,
            poster: Some("https://img.test/m.jpg".to_string()),
            character: "Wayne Rigsby".to_string(),
            episodes: 132,
            role_label: "Oyuncu".to_string(),
            is_known_for: true,
        }];
        let cr = vec![
            FilmographyItem {
                id: "tt1196946".to_string(),
                media_type: "series".to_string(),
                title: "The Mentalist".to_string(),
                year: Some(2008),
                end_year: Some(2015),
                rating: Some(8.2),
                votes: 210_000,
                poster: None,
                character: String::new(),
                episodes: 132,
                role_label: "Oyuncu".to_string(),
                is_known_for: false,
            },
            FilmographyItem {
                id: "tt2179136".to_string(),
                media_type: "movie".to_string(),
                title: "American Sniper".to_string(),
                year: Some(2014),
                end_year: None,
                rating: Some(7.3),
                votes: 530_000,
                poster: Some("https://img.test/as.jpg".to_string()),
                character: "Ranger One".to_string(),
                episodes: 0,
                role_label: "Oyuncu".to_string(),
                is_known_for: false,
            },
        ];
        let (out_kf, out_series, out_movies) = merge_filmography_items(kf, cr, vec![]);
        assert_eq!(out_series.len(), 1);
        assert_eq!(out_movies.len(), 1);
        assert_eq!(out_series[0].character, "Wayne Rigsby");
        assert_eq!(out_series[0].episodes, 132);
        assert!(out_kf.iter().any(|x| x.id == "tt1196946"));
    }
}
