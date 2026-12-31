use crate::db::AppDb;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

const TRAKT_API: &str = "https://api.trakt.tv";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraktAuth {
    pub client_id: String,
    pub client_secret: String,
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub username: String,
    pub connected_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraktStatus {
    pub connected: bool,
    pub username: String,
    pub client_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraktDeviceCode {
    pub device_code: String,
    pub user_code: String,
    pub verification_url: String,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraktWatchedPull {
    pub movies: Vec<String>,
    pub series_episodes: Vec<(String, u32, u32)>,
}

fn load_auth(db: &AppDb) -> Option<TraktAuth> {
    let raw = db.get("trakt_auth").ok()??;
    serde_json::from_str(&raw).ok()
}

fn save_auth(db: &AppDb, auth: &TraktAuth) -> Result<(), String> {
    let s = serde_json::to_string(auth).map_err(|e| e.to_string())?;
    db.set("trakt_auth", &s)
}

pub fn get_status(db: &AppDb) -> TraktStatus {
    if let Some(a) = load_auth(db) {
        TraktStatus {
            connected: !a.access_token.is_empty(),
            username: a.username,
            client_id: a.client_id,
        }
    } else {
        TraktStatus {
            connected: false,
            username: String::new(),
            client_id: String::new(),
        }
    }
}

pub fn disconnect(db: &AppDb) -> Result<(), String> {
    let _ = db.delete("trakt_auth");
    let _ = db.delete("trakt_pending_device");
    Ok(())
}

pub async fn request_device_code(
    client: &Client,
    db: &AppDb,
    client_id: &str,
    client_secret: &str,
) -> Result<TraktDeviceCode, String> {
    let cid = client_id.trim();
    let csec = client_secret.trim();
    if cid.len() < 10 {
        return Err("Geçerli bir Trakt Client ID girin".to_string());
    }
    let resp = client
        .post(format!("{TRAKT_API}/oauth/device/code"))
        .header("Content-Type", "application/json")
        .json(&json!({ "client_id": cid }))
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| format!("Trakt bağlantı hatası: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Trakt cihaz kodu alınamadı (HTTP {})", resp.status().as_u16()));
    }
    let code: TraktDeviceCode = resp.json().await.map_err(|e| e.to_string())?;
    let pending = json!({
        "client_id": cid,
        "client_secret": csec,
        "device_code": code.device_code
    });
    let _ = db.set("trakt_pending_device", &pending.to_string());
    Ok(code)
}

async fn fetch_username(client: &Client, client_id: &str, access_token: &str) -> String {
    let Ok(resp) = client
        .get(format!("{TRAKT_API}/users/settings"))
        .header("Content-Type", "application/json")
        .header("trakt-api-version", "2")
        .header("trakt-api-key", client_id)
        .header("Authorization", format!("Bearer {access_token}"))
        .timeout(Duration::from_secs(6))
        .send()
        .await
    else {
        return "Trakt Kullanıcısı".to_string();
    };
    let Ok(val) = resp.json::<Value>().await else {
        return "Trakt Kullanıcısı".to_string();
    };
    val.pointer("/user/username")
        .and_then(|v| v.as_str())
        .unwrap_or("Trakt Kullanıcısı")
        .to_string()
}

pub async fn poll_device_token(client: &Client, db: &AppDb) -> Result<Value, String> {
    let raw = db
        .get("trakt_pending_device")?
        .ok_or("Bekleyen Trakt cihaz kodu yok")?;
    let pend: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let cid = pend.get("client_id").and_then(|v| v.as_str()).unwrap_or("");
    let csec = pend.get("client_secret").and_then(|v| v.as_str()).unwrap_or("");
    let dcode = pend.get("device_code").and_then(|v| v.as_str()).unwrap_or("");

    let resp = client
        .post(format!("{TRAKT_API}/oauth/device/token"))
        .header("Content-Type", "application/json")
        .json(&json!({
            "code": dcode,
            "client_id": cid,
            "client_secret": csec
        }))
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let status = resp.status().as_u16();
    if status == 400 {
        return Ok(json!({ "status": "pending" }));
    }
    if status == 404 || status == 410 || status == 418 {
        let _ = db.delete("trakt_pending_device");
        return Ok(json!({ "status": "expired" }));
    }
    if !resp.status().is_success() {
        return Err(format!("Trakt yetkilendirme hatası (HTTP {status})"));
    }

    let tok: Value = resp.json().await.map_err(|e| e.to_string())?;
    let access_token = tok
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or("access_token alınamadı")?
        .to_string();
    let refresh_token = tok
        .get("refresh_token")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let username = fetch_username(client, cid, &access_token).await;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let auth = TraktAuth {
        client_id: cid.to_string(),
        client_secret: csec.to_string(),
        access_token,
        refresh_token,
        username: username.clone(),
        connected_at: now,
    };
    save_auth(db, &auth)?;
    let _ = db.delete("trakt_pending_device");
    Ok(json!({ "status": "authorized", "username": username }))
}

pub async fn save_manual_token(
    client: &Client,
    db: &AppDb,
    client_id: &str,
    access_token: &str,
) -> Result<TraktStatus, String> {
    let cid = client_id.trim();
    let tok = access_token.trim();
    if cid.len() < 8 || tok.len() < 12 {
        return Err("Client ID ve Access Token geçerli olmalıdır".to_string());
    }
    let username = fetch_username(client, cid, tok).await;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let auth = TraktAuth {
        client_id: cid.to_string(),
        client_secret: String::new(),
        access_token: tok.to_string(),
        refresh_token: None,
        username: username.clone(),
        connected_at: now,
    };
    save_auth(db, &auth)?;
    Ok(TraktStatus {
        connected: true,
        username,
        client_id: cid.to_string(),
    })
}

pub async fn scrobble(
    client: &Client,
    db: &AppDb,
    action: &str, // "start" | "pause" | "stop"
    media_type: &str,
    imdb_id: &str,
    season: Option<u32>,
    episode: Option<u32>,
    progress: f64,
) -> Result<bool, String> {
    let Some(auth) = load_auth(db) else { return Ok(false) };
    let clean = imdb_id.split(':').next().unwrap_or(imdb_id).trim();
    if !clean.starts_with("tt") {
        return Ok(false);
    }
    let act = match action {
        "start" | "pause" | "stop" => action,
        _ => return Ok(false),
    };
    let pct = progress.clamp(0.0, 100.0);
    let body = if media_type == "series" {
        let (Some(s), Some(e)) = (season, episode) else { return Ok(false) };
        json!({
            "show": { "ids": { "imdb": clean } },
            "episode": { "season": s, "number": e },
            "progress": pct
        })
    } else {
        json!({
            "movie": { "ids": { "imdb": clean } },
            "progress": pct
        })
    };

    let resp = client
        .post(format!("{TRAKT_API}/scrobble/{act}"))
        .header("Content-Type", "application/json")
        .header("trakt-api-version", "2")
        .header("trakt-api-key", &auth.client_id)
        .header("Authorization", format!("Bearer {}", auth.access_token))
        .json(&body)
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    Ok(resp.status().is_success())
}

pub async fn mark_history(
    client: &Client,
    db: &AppDb,
    media_type: &str,
    imdb_id: &str,
    season: Option<u32>,
    episode: Option<u32>,
    watched: bool,
) -> Result<bool, String> {
    let Some(auth) = load_auth(db) else { return Ok(false) };
    let clean = imdb_id.split(':').next().unwrap_or(imdb_id).trim();
    if !clean.starts_with("tt") {
        return Ok(false);
    }
    let body = if media_type == "series" {
        let (Some(s), Some(e)) = (season, episode) else { return Ok(false) };
        json!({
            "shows": [{
                "ids": { "imdb": clean },
                "seasons": [{ "number": s, "episodes": [{ "number": e }] }]
            }]
        })
    } else {
        json!({ "movies": [{ "ids": { "imdb": clean } }] })
    };
    let endpoint = if watched { "/sync/history" } else { "/sync/history/remove" };
    let resp = client
        .post(format!("{TRAKT_API}{endpoint}"))
        .header("Content-Type", "application/json")
        .header("trakt-api-version", "2")
        .header("trakt-api-key", &auth.client_id)
        .header("Authorization", format!("Bearer {}", auth.access_token))
        .json(&body)
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    Ok(resp.status().is_success())
}

pub async fn pull_watched(client: &Client, db: &AppDb) -> Result<TraktWatchedPull, String> {
    let auth = load_auth(db).ok_or("Trakt hesabı bağlı değil")?;

    let mut movies = Vec::new();
    let mut series_episodes = Vec::new();

    if let Ok(resp) = client
        .get(format!("{TRAKT_API}/sync/watched/movies"))
        .header("trakt-api-version", "2")
        .header("trakt-api-key", &auth.client_id)
        .header("Authorization", format!("Bearer {}", auth.access_token))
        .timeout(Duration::from_secs(10))
        .send()
        .await
    {
        if let Ok(arr) = resp.json::<Vec<Value>>().await {
            for item in arr {
                if let Some(id) = item.pointer("/movie/ids/imdb").and_then(|v| v.as_str()) {
                    if id.starts_with("tt") {
                        movies.push(id.to_string());
                    }
                }
            }
        }
    }

    if let Ok(resp) = client
        .get(format!("{TRAKT_API}/sync/watched/shows"))
        .header("trakt-api-version", "2")
        .header("trakt-api-key", &auth.client_id)
        .header("Authorization", format!("Bearer {}", auth.access_token))
        .timeout(Duration::from_secs(10))
        .send()
        .await
    {
        if let Ok(arr) = resp.json::<Vec<Value>>().await {
            for show in arr {
                let Some(imdb) = show.pointer("/show/ids/imdb").and_then(|v| v.as_str()) else { continue };
                if !imdb.starts_with("tt") {
                    continue;
                }
                if let Some(seasons) = show.get("seasons").and_then(|v| v.as_array()) {
                    for s in seasons {
                        let sn = s.get("number").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                        if sn == 0 {
                            continue;
                        }
                        if let Some(eps) = s.get("episodes").and_then(|v| v.as_array()) {
                            for ep in eps {
                                let en = ep.get("number").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                                if en > 0 {
                                    series_episodes.push((imdb.to_string(), sn, en));
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(TraktWatchedPull {
        movies,
        series_episodes,
    })
}
