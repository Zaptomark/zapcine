use crate::db::AppDb;
use crate::extras;
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const VIDEO_EXTS: &[&str] = &["mkv", "mp4", "avi", "mov", "m4v", "webm", "ts"];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalMediaItem {
    pub path: String,
    pub filename: String,
    pub title: String,
    pub media_type: String, // "movie" | "series"
    pub year: Option<String>,
    pub season: Option<u32>,
    pub episode: Option<u32>,
    pub quality: String,
    pub is_hdr: bool,
    pub size_gb: f64,
    pub imdb_id: Option<String>,
    pub poster: Option<String>,
}

fn re_se() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)[.\s_\-\[]s(\d{1,2})\s*[.\-_]?e(\d{1,3})\b|[.\s_\-\[](\d{1,2})x(\d{1,3})\b").unwrap())
}

fn re_year() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)[.\s_\-\(\[]((?:19|20)\d{2})[.\s_\-\)\]]").unwrap())
}

fn re_cut_tags() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\b(2160p|4k|uhd|1440p|2k|qhd|wqhd|1080p|720p|480p|bluray|blu-ray|bdrip|remux|web-?dl|webrip|hdtv|dvdrip|x264|x265|hevc|h\.?264|h\.?265|av1|hdr10\+?|hdr|dv|dolby|atmos|dts|aac|ac3|10bit)\b").unwrap()
    })
}

pub fn parse_media_filename(raw_stem: &str) -> (String, String, Option<String>, Option<u32>, Option<u32>, String, bool) {
    let lower = raw_stem.to_lowercase();
    let quality = if lower.contains("2160p") || lower.contains("4k") || lower.contains("uhd") {
        "4K".to_string()
    } else if lower.contains("1440p") || lower.contains("qhd") || lower.contains("wqhd") || lower.contains("2560x1440") {
        "2K".to_string()
    } else if lower.contains("1080p") {
        "1080p".to_string()
    } else if lower.contains("720p") {
        "720p".to_string()
    } else {
        "HD".to_string()
    };
    let is_hdr = lower.contains("hdr") || lower.contains("dolby") || lower.contains(".dv.") || lower.contains(" dv ");

    let mut cut_pos = raw_stem.len();
    let mut season = None;
    let mut episode = None;
    let mut media_type = "movie".to_string();

    if let Some(m) = re_se().captures(raw_stem) {
        if let Some(full) = m.get(0) {
            cut_pos = cut_pos.min(full.start());
        }
        let s = m.get(1).or_else(|| m.get(3)).and_then(|x| x.as_str().parse::<u32>().ok());
        let e = m.get(2).or_else(|| m.get(4)).and_then(|x| x.as_str().parse::<u32>().ok());
        if let (Some(sv), Some(ev)) = (s, e) {
            season = Some(sv);
            episode = Some(ev);
            media_type = "series".to_string();
        }
    }

    let mut year = None;
    if let Some(m) = re_year().captures(raw_stem) {
        if let Some(full) = m.get(0) {
            cut_pos = cut_pos.min(full.start());
        }
        if let Some(y) = m.get(1) {
            year = Some(y.as_str().to_string());
        }
    }

    if let Some(m) = re_cut_tags().find(raw_stem) {
        cut_pos = cut_pos.min(m.start());
    }

    let raw_title = &raw_stem[..cut_pos];
    let cleaned = raw_title
        .replace('.', " ")
        .replace('_', " ")
        .trim_matches(|c: char| c.is_whitespace() || c == '-' || c == '(' || c == '[')
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");

    let title = if cleaned.len() >= 2 {
        cleaned
    } else {
        raw_stem.replace('.', " ").replace('_', " ").trim().to_string()
    };

    (title, media_type, year, season, episode, quality, is_hdr)
}

fn collect_videos(dir: &Path, depth: u32, out: &mut Vec<PathBuf>) {
    if depth > 4 || out.len() >= 600 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_videos(&path, depth + 1, out);
        } else if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
            if VIDEO_EXTS.contains(&ext.to_lowercase().as_str()) {
                // Skip tiny sample files (< 25 MB)
                if let Ok(md) = entry.metadata() {
                    if md.len() >= 25 * 1024 * 1024 {
                        out.push(path);
                    }
                }
            }
        }
    }
}

pub fn get_folders(db: &AppDb) -> Vec<String> {
    db.get("cc_local_folders")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
}

pub fn add_folder(db: &AppDb, folder: &str) -> Result<Vec<String>, String> {
    let trimmed = folder.trim().trim_matches('"').to_string();
    if trimmed.is_empty() || !Path::new(&trimmed).exists() {
        return Err("Belirtilen klasör bulunamadı".to_string());
    }
    let mut list = get_folders(db);
    if !list.iter().any(|x| x.eq_ignore_ascii_case(&trimmed)) {
        list.push(trimmed);
    }
    let s = serde_json::to_string(&list).map_err(|e| e.to_string())?;
    db.set("cc_local_folders", &s)?;
    Ok(list)
}

pub fn remove_folder(db: &AppDb, folder: &str) -> Result<Vec<String>, String> {
    let mut list = get_folders(db);
    list.retain(|x| !x.eq_ignore_ascii_case(folder.trim()));
    let s = serde_json::to_string(&list).map_err(|e| e.to_string())?;
    db.set("cc_local_folders", &s)?;
    Ok(list)
}

pub fn get_cached_items(db: &AppDb) -> Vec<LocalMediaItem> {
    db.cache_get("local_library_cache")
        .and_then(|(s, _)| serde_json::from_str::<Vec<LocalMediaItem>>(&s).ok())
        .unwrap_or_default()
}

pub async fn scan_folders(client: &Client, db: &AppDb) -> Vec<LocalMediaItem> {
    let folders = get_folders(db);
    let mut paths = Vec::new();
    for f in &folders {
        collect_videos(Path::new(f), 0, &mut paths);
    }

    let mut items = Vec::new();
    let mut unique_queries: HashMap<String, String> = HashMap::new(); // norm_key -> media_type

    for p in paths {
        let filename = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Video")
            .to_string();
        let stem = p.file_stem().and_then(|n| n.to_str()).unwrap_or(&filename);
        let (title, media_type, year, season, episode, quality, is_hdr) = parse_media_filename(stem);
        let size_gb = std::fs::metadata(&p)
            .map(|m| (m.len() as f64) / 1_073_741_824.0)
            .unwrap_or(0.0);

        let norm = format!("{}|{}", title.to_lowercase(), media_type);
        unique_queries.entry(norm).or_insert_with(|| title.clone());

        items.push(LocalMediaItem {
            path: p.to_string_lossy().to_string(),
            filename,
            title,
            media_type,
            year,
            season,
            episode,
            quality,
            is_hdr,
            size_gb: (size_gb * 100.0).round() / 100.0,
            imdb_id: None,
            poster: None,
        });
    }

    // Match up to 40 unique titles against IMDb Suggestions (30d SQLite cached per title!)
    let mut meta_map: HashMap<String, (Option<String>, Option<String>)> = HashMap::new();
    for (norm, query_title) in unique_queries.into_iter().take(40) {
        let is_series = norm.ends_with("|series");
        let ck = format!("local_match_v1:{norm}");
        if let Some((cached, _)) = db.cache_get(&ck) {
            if let Ok(pair) = serde_json::from_str::<(Option<String>, Option<String>)>(&cached) {
                meta_map.insert(norm, pair);
                continue;
            }
        }
        let (movies, series) = extras::search_imdb_suggestions(client, &query_title).await;
        let hit = if is_series {
            series.first().or_else(|| movies.first())
        } else {
            movies.first().or_else(|| series.first())
        };
        let pair = if let Some(h) = hit {
            (
                h.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()),
                h.get("poster").and_then(|v| v.as_str()).map(|s| s.to_string()),
            )
        } else {
            (None, None)
        };
        if let Ok(s) = serde_json::to_string(&pair) {
            db.cache_set(&ck, &s, 86400 * 30);
        }
        meta_map.insert(norm, pair);
    }

    for it in &mut items {
        let norm = format!("{}|{}", it.title.to_lowercase(), it.media_type);
        if let Some((id, poster)) = meta_map.get(&norm) {
            it.imdb_id = id.clone();
            it.poster = poster.clone();
        }
    }

    items.sort_by(|a, b| {
        a.title
            .to_lowercase()
            .cmp(&b.title.to_lowercase())
            .then_with(|| a.season.cmp(&b.season))
            .then_with(|| a.episode.cmp(&b.episode))
    });

    if let Ok(s) = serde_json::to_string(&items) {
        db.cache_set("local_library_cache", &s, 86400 * 7);
    }
    items
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_series_and_movie_filenames() {
        let (t, mt, yr, s, e, q, hdr) = parse_media_filename("Tracker.2024.S02E05.Preternatural.1080p.WEB-DL.HDR.x265-FLUX");
        assert_eq!(t, "Tracker");
        assert_eq!(mt, "series");
        assert_eq!(yr.as_deref(), Some("2024"));
        assert_eq!(s, Some(2));
        assert_eq!(e, Some(5));
        assert_eq!(q, "1080p");
        assert!(hdr);

        let (t2, mt2, yr2, s2, e2, q2, hdr2) = parse_media_filename("Dune.Part.Two.2024.2160p.UHD.BluRay.Remux.DV.HEVC");
        assert_eq!(t2, "Dune Part Two");
        assert_eq!(mt2, "movie");
        assert_eq!(yr2.as_deref(), Some("2024"));
        assert_eq!(s2, None);
        assert_eq!(e2, None);
        assert_eq!(q2, "4K");
        assert!(hdr2);
    }
}
