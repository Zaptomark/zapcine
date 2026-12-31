use crate::db::AppDb;
use crate::subtitles::translate_en_to_tr;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranslateItem {
    pub key: String,
    pub text: String,
}

#[allow(dead_code)]
pub fn translate_genre_tr(g: &str) -> String {
    match g.trim().to_lowercase().as_str() {
        "action" => "Aksiyon",
        "adventure" => "Macera",
        "animation" => "Animasyon",
        "comedy" => "Komedi",
        "crime" => "Suç",
        "documentary" => "Belgesel",
        "drama" => "Dram",
        "family" => "Aile",
        "fantasy" => "Fantastik",
        "history" => "Tarih",
        "horror" => "Korku",
        "music" | "musical" => "Müzikal",
        "mystery" => "Gizem",
        "romance" => "Romantik",
        "sci-fi" | "science fiction" => "Bilim Kurgu",
        "thriller" => "Gerilim",
        "war" => "Savaş",
        "western" => "Western",
        "biography" => "Biyografi",
        "sport" => "Spor",
        "reality-tv" => "Reality",
        "talk-show" => "Talk Show",
        "short" => "Kısa Film",
        _ => g,
    }
    .to_string()
}

fn looks_like_bad_cache(s: &str) -> bool {
    let up = s.to_uppercase();
    s.trim().is_empty() || up.contains("MYMEMORY WARNING") || up.contains("QUERY LENGTH LIMIT")
}

/// Fetches natural Turkish synopsis + optional TMDB Turkish overview (cached 30 days in SQLite!).
pub async fn localize_meta_to_tr(
    client: &Client,
    db: &AppDb,
    imdb_id: &str,
    media_type: &str,
    en_description: &str,
) -> Value {
    let clean_id = imdb_id.split(':').next().unwrap_or(imdb_id);
    let cache_key = format!("tr_meta_loc_v2:{media_type}:{clean_id}");

    if let Some((raw, _)) = db.cache_get(&cache_key) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            let desc = val.get("trDescription").and_then(|v| v.as_str()).unwrap_or("");
            if !looks_like_bad_cache(desc) {
                return val;
            }
        }
    }

    let tmdb_key = db
        .get("cc_tmdb_key")
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    // 1. Optional TMDB official Turkish overview
    if let Some(api_key) = tmdb_key {
        let find_url = format!(
            "https://api.themoviedb.org/3/find/{clean_id}?api_key={api_key}&external_source=imdb_id&language=tr-TR"
        );
        if let Ok(resp) = client.get(&find_url).timeout(Duration::from_secs(5)).send().await {
            if let Ok(val) = resp.json::<Value>().await {
                let arr_key = if media_type == "series" { "tv_results" } else { "movie_results" };
                if let Some(hit) = val.get(arr_key).and_then(|v| v.as_array()).and_then(|a| a.first()) {
                    let tr_desc = hit.get("overview").and_then(|v| v.as_str()).unwrap_or("").trim();
                    let tr_title = hit
                        .get("title")
                        .or_else(|| hit.get("name"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    if !tr_desc.is_empty() {
                        let result = json!({
                            "id": clean_id,
                            "trDescription": tr_desc,
                            "trTitle": tr_title,
                            "source": "TMDB"
                        });
                        if let Ok(s) = serde_json::to_string(&result) {
                            db.cache_set(&cache_key, &s, 86400 * 30);
                        }
                        return result;
                    }
                }
            }
        }
    }

    // 2. Zero-config fast neural EN -> TR translation (Google Chrome-ext -> MyMemory fallback)
    let trimmed = en_description.trim();
    if trimmed.is_empty() {
        return json!({ "id": clean_id, "trDescription": "", "source": "none" });
    }

    let tr_text = translate_en_to_tr(client, trimmed).await.unwrap_or_else(|_| trimmed.to_string());
    let result = json!({
        "id": clean_id,
        "trDescription": tr_text,
        "source": "auto"
    });
    if !looks_like_bad_cache(&tr_text) {
        if let Ok(s) = serde_json::to_string(&result) {
            db.cache_set(&cache_key, &s, 86400 * 30);
        }
    }
    result
}

/// Fast parallel SQLite-cached EN -> TR batch translator for Bento Hero, Hover Cards & Series Episode Descriptions!
pub async fn translate_texts_batch_cached(
    client: &Client,
    db: &Arc<AppDb>,
    items: Vec<TranslateItem>,
) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut missing: Vec<TranslateItem> = Vec::new();

    for it in items.into_iter().take(28) {
        let trimmed = it.text.trim();
        if trimmed.is_empty() {
            continue;
        }
        let ck = format!("tr_txt_v2:{}", it.key);
        if let Some((cached, _)) = db.cache_get(&ck) {
            if !looks_like_bad_cache(&cached) {
                out.insert(it.key, cached);
                continue;
            }
        }
        missing.push(it);
    }

    if missing.is_empty() {
        return out;
    }

    let sem = Arc::new(tokio::sync::Semaphore::new(6));
    let mut handles = Vec::new();
    for it in missing {
        let cli = client.clone();
        let db_c = db.clone();
        let sem_c = sem.clone();
        handles.push(tokio::spawn(async move {
            let _permit = sem_c.acquire().await.ok()?;
            let tr = translate_en_to_tr(&cli, &it.text).await.ok()?;
            if !looks_like_bad_cache(&tr) {
                let ck = format!("tr_txt_v2:{}", it.key);
                db_c.cache_set(&ck, &tr, 86400 * 30);
                Some((it.key, tr))
            } else {
                None
            }
        }));
    }

    for h in handles {
        if let Ok(Some((k, v))) = h.await {
            out.insert(k, v);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_turkish_genre_translations() {
        assert_eq!(translate_genre_tr("Sci-Fi"), "Bilim Kurgu");
        assert_eq!(translate_genre_tr("Thriller"), "Gerilim");
        assert_eq!(translate_genre_tr("Action"), "Aksiyon");
        assert_eq!(translate_genre_tr("Animation"), "Animasyon");
    }
}
