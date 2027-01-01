mod account;
mod catalog;
mod db;
mod discord;
mod downloader;
mod extras;
mod livetv;
mod local_lib;
mod localize;
mod mpv;
mod remote;
mod server;
mod shaders;
mod stremio;
mod subsync;
mod subtitles;
mod trailers;
mod trakt;
mod win_native;

use account::{AccountStatus, AuthRateLimiter, SyncOutcome};
use db::AppDb;
use discord::DiscordRpc;
use downloader::{DownloadManager, OfflineItem};
use extras::{ExtrasVideo, OstTrack, PersonFilmography, ThumbnailCache, WatchAlertResult, XRayData};
use livetv::{LiveChannel, LiveEpgNow, LiveSource, ResolvedLiveStream};
use local_lib::LocalMediaItem;
use trakt::{TraktDeviceCode, TraktStatus, TraktWatchedPull};
use localize::TranslateItem;
use mpv::{MpvEngine, MpvState};
use remote::{MobileRemoteServer, RemoteNowPlaying, RemoteStatus, WatchPartyEngine, WatchPartyStatus};
use reqwest::Client;
use serde_json::Value;
use server::P2pServerBridge;
use shaders::ShaderPreset;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use stremio::{AddonBenchmark, ParsedStream, StreamChunkPayload, StreamProbeResult, StremioSession, TurboCache};
use subsync::{MovieHashInfo, SyncResult};
use subtitles::{SubCue, SubtitleEntry, SubtitleProviderPrefs};
use trailers::{TrailerEngine, TrailerStreamInfo};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewWindow,
};

pub struct AppState {
    pub db: Arc<AppDb>,
    pub http: Client,
    pub cache: Arc<TurboCache>,
    pub mpv: Arc<MpvEngine>,
    pub server: Arc<P2pServerBridge>,
    pub discord: Arc<DiscordRpc>,
    pub downloads: Arc<DownloadManager>,
    pub trailers: Arc<TrailerEngine>,
    pub thumbs: Arc<ThumbnailCache>,
    pub remote: Arc<MobileRemoteServer>,
    pub watch_party: Arc<WatchPartyEngine>,
    pub pre_pip_bounds: Mutex<Option<(i32, i32, u32, u32, bool)>>,
    pub fs_saved: Arc<Mutex<Option<win_native::SavedWin32Placement>>>,
    pub auth_limiter: Arc<AuthRateLimiter>,
}

fn load_active_addons(db: &AppDb) -> Vec<Value> {
    let all: Vec<Value> = db
        .get("stremio_addons")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let disabled: HashSet<String> = db
        .get("cc_disabled_addons")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
        .into_iter()
        .collect();
    if disabled.is_empty() {
        return all;
    }
    all.into_iter()
        .filter(|a| {
            let u = a.get("transportUrl").and_then(|v| v.as_str()).unwrap_or("");
            !disabled.contains(u)
        })
        .collect()
}

/* ---------------- DATABASE & BACKUP COMMANDS ---------------- */
#[tauri::command]
fn db_get(state: State<'_, AppState>, key: String) -> Result<Option<String>, String> {
    state.db.get(&key)
}

#[tauri::command]
fn db_set(state: State<'_, AppState>, key: String, value: String) -> Result<(), String> {
    state.db.set(&key, &value)
}

#[tauri::command]
fn db_delete(state: State<'_, AppState>, key: String) -> Result<(), String> {
    state.db.delete(&key)
}

#[tauri::command]
fn db_export_backup(state: State<'_, AppState>) -> Result<Value, String> {
    state.db.export_all()
}

#[tauri::command]
fn db_import_backup(state: State<'_, AppState>, payload: Value) -> Result<usize, String> {
    state.db.import_all(&payload)
}

#[tauri::command]
async fn system_health(state: State<'_, AppState>) -> Result<Value, String> {
    let db_kb = (state.db.storage_size_bytes() as f64) / 1024.0;
    let mpv_st = state.mpv.get_state();
    let local_server_online = state.server.is_online_sync();
    let rpc = state.discord.get_status();

    Ok(serde_json::json!({
        "version": "1.2.0-rust-turbo",
        "dbKb": format!("{db_kb:.1}"),
        "libmpvReady": mpv_st.dll_path.is_some(),
        "libmpvPath": mpv_st.dll_path,
        "localServerOnline": local_server_online,
        "activeShader": state.mpv.active_shader(),
        "discordConnected": rpc.connected,
        "discordUsername": rpc.username,
        "discordClientId": rpc.client_id,
        "discordError": rpc.last_error
    }))
}

#[tauri::command]
fn window_set_titlebar_theme(window: WebviewWindow, state: State<'_, AppState>, palette: String) {
    // Never re-enable DWM border colors while borderless fullscreen is active
    if state.fs_saved.lock().map(|g| g.is_some()).unwrap_or(false) {
        return;
    }
    let (caption, border) = match palette.as_str() {
        "bordo" => (0x000D061A, 0x00220A48),
        "cherry" => (0x00120722, 0x002D0E5C),
        "ruby" => (0x00160824, 0x00340F68),
        _ => (0x000B071E, 0x00180C52),
    };
    win_native::apply_dark_crimson_titlebar(&window, caption, border);
}

/* ---------------- OPTIONAL STREMIO IMPORT BRIDGE & LOCAL-FIRST ADDONS ---------------- */
fn merge_addon_lists(local: Vec<Value>, incoming: Vec<Value>) -> Vec<Value> {
    let mut out = incoming;
    let mut seen: std::collections::HashSet<String> = out
        .iter()
        .filter_map(|a| a.get("transportUrl").and_then(|v| v.as_str()).map(|s| s.to_lowercase()))
        .collect();
    for item in local {
        let u = item.get("transportUrl").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        if !u.is_empty() && !seen.contains(&u) {
            seen.insert(u);
            out.push(item);
        }
    }
    out
}

#[tauri::command]
async fn stremio_login(
    state: State<'_, AppState>,
    email: String,
    password: String,
) -> Result<StremioSession, String> {
    let sess = stremio::login(&state.http, &email, &password).await?;
    let json_str = serde_json::to_string(&sess).map_err(|e| e.to_string())?;
    state.db.set("stremio_auth", &json_str)?;
    state.cache.clear_health();
    if let Ok(Value::Array(imported)) = stremio::get_addons(&state.http, &sess.auth_key).await {
        let local: Vec<Value> = state
            .db
            .get("stremio_addons")?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let merged = Value::Array(merge_addon_lists(local, imported));
        if let Ok(serialized) = serde_json::to_string(&merged) {
            let _ = state.db.set("stremio_addons", &serialized);
        }
    }
    Ok(sess)
}

#[tauri::command]
fn stremio_get_session(state: State<'_, AppState>) -> Result<Option<StremioSession>, String> {
    if let Some(raw) = state.db.get("stremio_auth")? {
        let sess: StremioSession = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        Ok(Some(sess))
    } else {
        Ok(None)
    }
}

/// Disconnects the optional Stremio import bridge while KEEPING all locally stored addons and library intact!
#[tauri::command]
fn stremio_logout(state: State<'_, AppState>) -> Result<(), String> {
    state.db.delete("stremio_auth")?;
    state.cache.clear_health();
    Ok(())
}

#[tauri::command]
fn stremio_get_cached_addons(state: State<'_, AppState>) -> Result<Value, String> {
    if let Some(raw) = state.db.get("stremio_addons")? {
        let val: Value = serde_json::from_str(&raw).unwrap_or_else(|_| Value::Array(vec![]));
        Ok(val)
    } else {
        Ok(Value::Array(vec![]))
    }
}

#[tauri::command]
async fn stremio_sync_addons(state: State<'_, AppState>) -> Result<Value, String> {
    let raw = state
        .db
        .get("stremio_auth")?
        .ok_or("Önce Ayarlar'dan opsiyonel Stremio İçe Aktarma Köprüsü ile bağlanmalısın")?;
    let sess: StremioSession = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let imported = match stremio::get_addons(&state.http, &sess.auth_key).await? {
        Value::Array(arr) => arr,
        _ => Vec::new(),
    };
    let local: Vec<Value> = state
        .db
        .get("stremio_addons")?
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let addons = Value::Array(merge_addon_lists(local, imported));
    let serialized = serde_json::to_string(&addons).map_err(|e| e.to_string())?;
    state.db.set("stremio_addons", &serialized)?;
    state.cache.clear_health();
    Ok(addons)
}

#[tauri::command]
async fn stremio_save_addons(state: State<'_, AppState>, addons: Value) -> Result<bool, String> {
    let serialized = serde_json::to_string(&addons).map_err(|e| e.to_string())?;
    state.db.set("stremio_addons", &serialized)?;
    state.cache.clear_health();
    subtitles::clear_subtitle_search_cache();
    if let Some(raw) = state.db.get("stremio_auth")? {
        if let Ok(sess) = serde_json::from_str::<StremioSession>(&raw) {
            // Never push localhost-only personal bridges to remote Stremio cloud
            let remote_only = match addons {
                Value::Array(arr) => Value::Array(
                    arr.into_iter()
                        .filter(|a| {
                            !a.get("transportUrl")
                                .and_then(|v| v.as_str())
                                .map(|u| u.starts_with("http://127.0.0.1") || u.starts_with("http://localhost"))
                                .unwrap_or(false)
                        })
                        .collect(),
                ),
                other => other,
            };
            let _ = stremio::set_addons(&state.http, &sess.auth_key, remote_only).await;
        }
    }
    Ok(true)
}

#[tauri::command]
async fn stremio_install_addon(state: State<'_, AppState>, manifest_url: String) -> Result<Value, String> {
    let entry = stremio::fetch_manifest(&state.http, &manifest_url).await?;
    let mut addons: Vec<Value> = state
        .db
        .get("stremio_addons")?
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    let new_url = entry.get("transportUrl").and_then(|v| v.as_str()).unwrap_or("");
    addons.retain(|a| a.get("transportUrl").and_then(|v| v.as_str()) != Some(new_url));
    addons.push(entry);

    let val = Value::Array(addons);
    let _ = stremio_save_addons(state, val.clone()).await;
    Ok(val)
}

#[tauri::command]
fn stremio_reset_addon_health(state: State<'_, AppState>) {
    state.cache.clear_health();
}

#[tauri::command]
async fn stremio_addon_store(state: State<'_, AppState>) -> Result<Value, String> {
    Ok(stremio::fetch_addon_store(&state.http).await)
}

#[tauri::command]
async fn stremio_benchmark_addons(state: State<'_, AppState>) -> Result<Vec<AddonBenchmark>, String> {
    let addons: Vec<Value> = state
        .db
        .get("stremio_addons")?
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    Ok(stremio::benchmark_all_addons(&state.http, &addons).await)
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("Geçersiz URL".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn stremio_get_library(state: State<'_, AppState>) -> Result<Value, String> {
    // 100% Local-First library (works completely without any external account!)
    let mut local_arr: Vec<Value> = state
        .db
        .get("cc_local_library")?
        .and_then(|s| serde_json::from_str(&s).ok())
        .or_else(|| {
            state
                .db
                .cache_get("stremio_library_cache")
                .and_then(|(s, _)| serde_json::from_str(&s).ok())
        })
        .unwrap_or_default();

    // If the user optionally connected a Stremio import session, merge cloud items smoothly into local library
    if let Some(raw) = state.db.get("stremio_auth")? {
        if let Ok(sess) = serde_json::from_str::<StremioSession>(&raw) {
            if let Ok(Value::Array(cloud)) = stremio::get_library(&state.http, &sess.auth_key).await {
                let mut by_id: HashMap<String, Value> = HashMap::new();
                for it in local_arr.drain(..) {
                    if let Some(id) = it.get("_id").and_then(|v| v.as_str()) {
                        by_id.insert(id.to_string(), it);
                    }
                }
                for cit in cloud {
                    if let Some(id) = cit.get("_id").and_then(|v| v.as_str()) {
                        by_id.entry(id.to_string()).or_insert(cit);
                    }
                }
                local_arr = by_id.into_values().collect();
                if let Ok(s) = serde_json::to_string(&local_arr) {
                    let _ = state.db.set("cc_local_library", &s);
                    state.db.cache_set("stremio_library_cache", &s, 86400);
                }
            }
        }
    }

    Ok(Value::Array(local_arr))
}

#[tauri::command]
fn stremio_get_cached_library(state: State<'_, AppState>) -> Value {
    if let Ok(Some(raw)) = state.db.get("cc_local_library") {
        if let Ok(val) = serde_json::from_str(&raw) {
            return val;
        }
    }
    if let Some((cached, _)) = state.db.cache_get("stremio_library_cache") {
        if let Ok(val) = serde_json::from_str(&cached) {
            return val;
        }
    }
    Value::Array(vec![])
}

#[tauri::command]
async fn stremio_update_library(state: State<'_, AppState>, item: Value) -> Result<bool, String> {
    // 100% Local-First persistence in SQLite `cc_local_library` (zero account required!)
    if let Some(target_id) = item.get("_id").and_then(|v| v.as_str()) {
        let mut arr: Vec<Value> = state
            .db
            .get("cc_local_library")?
            .and_then(|s| serde_json::from_str(&s).ok())
            .or_else(|| {
                state
                    .db
                    .cache_get("stremio_library_cache")
                    .and_then(|(s, _)| serde_json::from_str(&s).ok())
            })
            .unwrap_or_default();
        if let Some(pos) = arr.iter().position(|x| x.get("_id").and_then(|v| v.as_str()) == Some(target_id)) {
            arr[pos] = item.clone();
        } else {
            arr.insert(0, item.clone());
        }
        if let Ok(updated_json) = serde_json::to_string(&arr) {
            let _ = state.db.set("cc_local_library", &updated_json);
            state.db.cache_set("stremio_library_cache", &updated_json, 86400);
        }
    }
    // Optional mirror if user connected Stremio import bridge
    if let Some(raw) = state.db.get("stremio_auth")? {
        if let Ok(sess) = serde_json::from_str::<StremioSession>(&raw) {
            let _ = stremio::put_library_item(&state.http, &sess.auth_key, item).await;
        }
    }
    Ok(true)
}

#[derive(serde::Deserialize)]
struct EnrichReq {
    id: String,
    #[serde(rename = "type")]
    media_type: String,
}

/// Parallel Rust batch enricher: fetches IMDb rating, year, synopsis, genres, background & trailer ytId
/// for Continue Watching / Library cards using RAM + SQLite cache (<2ms warm, ~180ms cold parallel!).
#[tauri::command]
async fn stremio_enrich_items(
    state: State<'_, AppState>,
    items: Vec<EnrichReq>,
) -> Result<HashMap<String, Value>, String> {
    let mut handles = Vec::new();
    for item in items.into_iter().take(28) {
        let clean_id = item.id.split(':').next().unwrap_or(&item.id).to_string();
        if !clean_id.starts_with("tt") {
            continue;
        }
        let mtype = if item.media_type == "series" { "series" } else { "movie" }.to_string();
        let meta_key = format!("meta_v2:{mtype}:{clean_id}");
        let http = state.http.clone();
        let db = state.db.clone();
        let cache = state.cache.clone();

        handles.push(tauri::async_runtime::spawn(async move {
            let val_opt = if let Some(v) = cache.get_meta(&meta_key) {
                Some(v)
            } else if let Some((raw, _)) = db.cache_get(&meta_key) {
                serde_json::from_str::<Value>(&raw).ok().inspect(|v| {
                    cache.put_meta(&meta_key, v.clone());
                })
            } else if let Ok(fresh) = stremio::fetch_meta_fast(&http, &mtype, &clean_id).await {
                if let Ok(s) = serde_json::to_string(&fresh) {
                    db.cache_set(&meta_key, &s, 86400);
                }
                cache.put_meta(&meta_key, fresh.clone());
                Some(fresh)
            } else {
                None
            };

            let meta = val_opt?.get("meta")?.clone();
            let yt_id = meta
                .pointer("/trailers/0/source")
                .or_else(|| meta.pointer("/trailerStreams/0/ytId"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            Some((
                clean_id.clone(),
                serde_json::json!({
                    "id": clean_id,
                    "imdbRating": meta.get("imdbRating").and_then(|v| v.as_str()).unwrap_or(""),
                    "releaseInfo": meta.get("releaseInfo").and_then(|v| v.as_str()).unwrap_or(""),
                    "runtime": meta.get("runtime").and_then(|v| v.as_str()).unwrap_or(""),
                    "description": meta.get("description").and_then(|v| v.as_str()).unwrap_or(""),
                    "genres": meta.get("genres").cloned().unwrap_or_else(|| Value::Array(vec![])),
                    "background": meta.get("background").and_then(|v| v.as_str()).unwrap_or(""),
                    "trailerYtId": yt_id,
                }),
            ))
        }));
    }

    let mut map = HashMap::new();
    for h in handles {
        if let Ok(Some((id, summary))) = h.await {
            map.insert(id, summary);
        }
    }
    Ok(map)
}

/// Stale-while-revalidate Catalog fetch (0-2ms from RAM/SQLite, silent background refresh!)
#[tauri::command]
async fn stremio_fetch_catalog(
    app: AppHandle,
    state: State<'_, AppState>,
    media_type: String,
    catalog_id: String,
    extra: Option<String>,
    addon_base: Option<String>,
) -> Result<Value, String> {
    let key = format!(
        "cat:{media_type}:{catalog_id}:{}:{}",
        extra.as_deref().unwrap_or(""),
        addon_base.as_deref().unwrap_or("cinemeta")
    );

    if let Some(val) = state.cache.get_catalog(&key, 900) {
        return Ok(val);
    }

    if let Some((raw, is_fresh)) = state.db.cache_get(&key) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            state.cache.put_catalog(&key, val.clone());
            if !is_fresh {
                // Silent background refresh
                let http = state.http.clone();
                let db = state.db.clone();
                let cache = state.cache.clone();
                let mt = media_type.clone();
                let cid = catalog_id.clone();
                let ex = extra.clone();
                let ab = addon_base.clone();
                let k = key.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(fresh) =
                        stremio::fetch_catalog_network(&http, &mt, &cid, ex.as_deref(), ab.as_deref()).await
                    {
                        if let Ok(s) = serde_json::to_string(&fresh) {
                            db.cache_set(&k, &s, 1800);
                        }
                        cache.put_catalog(&k, fresh.clone());
                        let _ = app.emit(
                            "catalog-updated",
                            serde_json::json!({ "mediaType": mt, "catalogId": cid, "data": fresh }),
                        );
                    }
                });
            }
            return Ok(val);
        }
    }

    let fresh = stremio::fetch_catalog_network(
        &state.http,
        &media_type,
        &catalog_id,
        extra.as_deref(),
        addon_base.as_deref(),
    )
    .await?;
    if let Ok(s) = serde_json::to_string(&fresh) {
        state.db.cache_set(&key, &s, 1800);
    }
    state.cache.put_catalog(&key, fresh.clone());
    Ok(fresh)
}

#[tauri::command]
async fn stremio_search_all(state: State<'_, AppState>, query: String) -> Result<Value, String> {
    let enc = urlencoding::encode(query.trim()).into_owned();
    let extra = format!("search={enc}");
    let (m_res, s_res, imdb_res) = tokio::join!(
        stremio::fetch_catalog_network(&state.http, "movie", "top", Some(&extra), None),
        stremio::fetch_catalog_network(&state.http, "series", "top", Some(&extra), None),
        extras::search_imdb_suggestions(&state.http, &query)
    );

    let (imdb_m, imdb_s) = imdb_res;
    let cine_m = m_res
        .ok()
        .and_then(|v| v.get("metas").and_then(|a| a.as_array()).cloned())
        .unwrap_or_default();
    let cine_s = s_res
        .ok()
        .and_then(|v| v.get("metas").and_then(|a| a.as_array()).cloned())
        .unwrap_or_default();

    // Merge IMDb popularity-ranked results (with real Amazon CDN posters!) first, enriching from Cinemeta
    let merge = |imdb_list: Vec<Value>, cine_list: Vec<Value>| -> Vec<Value> {
        let mut by_id: HashMap<String, Value> = HashMap::new();
        for c in &cine_list {
            if let Some(id) = c.get("id").and_then(|v| v.as_str()) {
                by_id.insert(id.to_string(), c.clone());
            }
        }
        let mut out: Vec<Value> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();

        for mut im in imdb_list {
            let Some(id) = im.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()) else {
                continue;
            };
            if !seen.insert(id.clone()) {
                continue;
            }
            if let Some(c) = by_id.get(&id) {
                if let Some(obj) = im.as_object_mut() {
                    if let Some(r) = c.get("imdbRating").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                        obj.insert("imdbRating".to_string(), serde_json::json!(r));
                    }
                    if let Some(d) = c.get("description").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                        obj.insert("description".to_string(), serde_json::json!(d));
                    }
                    if let Some(g) = c.get("genres") {
                        obj.insert("genres".to_string(), g.clone());
                    }
                    // Keep IMDb Amazon poster if available; else fallback to Cinemeta poster
                    if obj.get("poster").map(|v| v.is_null()).unwrap_or(true) {
                        if let Some(cp) = c.get("poster") {
                            obj.insert("poster".to_string(), cp.clone());
                        }
                    }
                }
            }
            out.push(im);
        }
        for c in cine_list {
            let Some(id) = c.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()) else {
                continue;
            };
            if seen.insert(id) {
                out.push(c);
            }
        }
        out
    };

    let movies = merge(imdb_m, cine_m);
    let series = merge(imdb_s, cine_s);
    Ok(serde_json::json!({ "movies": movies, "series": series }))
}

/// Ultra-fast Meta fetch: RAM -> SQLite (24h TTL) -> Cinemeta (NEVER blocks on TVMaze!)
#[tauri::command]
async fn stremio_fetch_meta(
    app: AppHandle,
    state: State<'_, AppState>,
    media_type: String,
    id: String,
) -> Result<Value, String> {
    let clean_id = id.split(':').next().unwrap_or(&id).to_string();
    let key = format!("meta_v2:{media_type}:{clean_id}");

    let spawn_tvmaze_if_needed = |val: &Value| {
        if media_type != "series" || !clean_id.starts_with("tt") {
            return;
        }
        let has_tv_seasons = val.pointer("/meta/tvmazeSeasons").is_some();
        if !has_tv_seasons {
            let http = state.http.clone();
            let db = state.db.clone();
            let cache = state.cache.clone();
            let cid = clean_id.clone();
            let k = key.clone();
            let mut val_clone = val.clone();
            let app_c = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(sched) = stremio::fetch_tvmaze_show_schedule(&http, &cid).await {
                    if let Some(meta_obj) = val_clone.get_mut("meta").and_then(|m| m.as_object_mut()) {
                        meta_obj.insert("tvmazeEpisodes".to_string(), sched.episodes.clone());
                        meta_obj.insert("tvmazeSeasons".to_string(), sched.seasons.clone());
                        if let Some(st) = &sched.status {
                            meta_obj.insert("showStatus".to_string(), serde_json::json!(st));
                        }
                    }
                    if let Ok(s) = serde_json::to_string(&val_clone) {
                        db.cache_set(&k, &s, 43200); // 12h TTL so newly announced dates stay fresh!
                    }
                    cache.put_meta(&k, val_clone);
                    let _ = app_c.emit(
                        "meta-ratings-ready",
                        serde_json::json!({
                            "id": cid,
                            "tvmazeEpisodes": sched.episodes,
                            "tvmazeSeasons": sched.seasons,
                            "showStatus": sched.status,
                        }),
                    );
                }
            });
        }
    };

    if let Some(val) = state.cache.get_meta(&key) {
        spawn_tvmaze_if_needed(&val);
        return Ok(val);
    }

    if let Some((raw, is_fresh)) = state.db.cache_get(&key) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            state.cache.put_meta(&key, val.clone());
            spawn_tvmaze_if_needed(&val);
            if !is_fresh {
                let http = state.http.clone();
                let db = state.db.clone();
                let cache = state.cache.clone();
                let mt = media_type.clone();
                let cid = clean_id.clone();
                let k = key.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(fresh) = stremio::fetch_meta_fast(&http, &mt, &cid).await {
                        if let Ok(s) = serde_json::to_string(&fresh) {
                            db.cache_set(&k, &s, 86400);
                        }
                        cache.put_meta(&k, fresh);
                    }
                });
            }
            return Ok(val);
        }
    }

    let fresh = stremio::fetch_meta_fast(&state.http, &media_type, &clean_id).await?;
    if let Ok(s) = serde_json::to_string(&fresh) {
        state.db.cache_set(&key, &s, 86400);
    }
    state.cache.put_meta(&key, fresh.clone());
    spawn_tvmaze_if_needed(&fresh);
    Ok(fresh)
}

/// Progressive stream fetcher: returns cached streams in <1ms OR emits `streams-chunk` live as each addon finishes!
#[tauri::command]
async fn stremio_fetch_streams_progressive(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
    media_type: String,
    id: String,
    force_refresh: Option<bool>,
) -> Result<StreamChunkPayload, String> {
    let cache_key = format!("{media_type}:{id}");
    if !force_refresh.unwrap_or(false) {
        if let Some(cached) = state.cache.get_streams(&cache_key, 600) {
            return Ok(StreamChunkPayload {
                request_id,
                stream_id: id,
                total_found: cached.len(),
                streams: cached,
                timing: None,
                done: true,
                from_cache: true,
            });
        }
    }

    let addons = load_active_addons(&state.db);

    let http = state.http.clone();
    let cache = state.cache.clone();
    let req_id = request_id.clone();
    let sid = id.clone();
    let mtype = media_type.clone();

    tauri::async_runtime::spawn(async move {
        let final_streams = stremio::stream_all_addons(
            &http,
            &cache,
            &addons,
            &mtype,
            &sid,
            |merged, timing| {
                let _ = app.emit(
                    "streams-chunk",
                    StreamChunkPayload {
                        request_id: req_id.clone(),
                        stream_id: sid.clone(),
                        total_found: merged.len(),
                        streams: merged,
                        timing: Some(timing),
                        done: false,
                        from_cache: false,
                    },
                );
            },
        )
        .await;

        let _ = app.emit(
            "streams-chunk",
            StreamChunkPayload {
                request_id: req_id,
                stream_id: sid,
                total_found: final_streams.len(),
                streams: final_streams,
                timing: None,
                done: true,
                from_cache: false,
            },
        );
    });

    Ok(StreamChunkPayload {
        request_id,
        stream_id: id,
        streams: vec![],
        total_found: 0,
        timing: None,
        done: false,
        from_cache: false,
    })
}

/// Blazing-fast Quick Play race: returns from RAM cache (<1ms) or races addons for the FIRST RD+ stream!
#[tauri::command]
async fn stremio_probe_streams(
    state: State<'_, AppState>,
    urls: Vec<String>,
) -> Result<HashMap<String, StreamProbeResult>, String> {
    Ok(stremio::probe_streams_health(&state.http, &state.cache, urls).await)
}

#[tauri::command]
async fn stremio_quick_play_stream(
    state: State<'_, AppState>,
    media_type: String,
    id: String,
) -> Result<Option<ParsedStream>, String> {
    let cache_key = format!("{media_type}:{id}");
    if let Some(cached) = state.cache.get_streams(&cache_key, 600) {
        if let Some(best) = cached.into_iter().next() {
            return Ok(Some(best));
        }
    }

    let addons = load_active_addons(&state.db);

    let targets = stremio::collect_stream_targets(&addons, &state.cache, &media_type, &id);
    if targets.is_empty() {
        return Ok(None);
    }

    let enc_id = urlencoding::encode(&id).into_owned();
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<ParsedStream>>(targets.len() + 2);

    for (addon_name, base, host) in targets {
        let cli = state.http.clone();
        let url = format!("{base}/stream/{media_type}/{enc_id}.json");
        let tx_c = tx.clone();
        let cache_c = state.cache.clone();
        tauri::async_runtime::spawn(async move {
            let mut parsed = Vec::new();
            if let Ok(resp) = cli.get(&url).timeout(Duration::from_millis(4200)).send().await {
                if resp.status().is_success() {
                    if let Ok(val) = resp.json::<Value>().await {
                        cache_c.record_host_success(&host);
                        if let Some(arr) = val.get("streams").and_then(|v| v.as_array()) {
                            for s in arr {
                                if let Some(ps) = stremio::parse_stream(&addon_name, s) {
                                    parsed.push(ps);
                                }
                            }
                            stremio::rank_and_trim_streams(&mut parsed, 60);
                        }
                    }
                } else {
                    cache_c.record_host_failure(&host, resp.status().as_u16() == 403);
                }
            } else {
                cache_c.record_host_failure(&host, true);
            }
            let _ = tx_c.send(parsed).await;
        });
    }
    drop(tx);

    let mut fallback_best: Option<ParsedStream> = None;
    let mut collected: Vec<ParsedStream> = Vec::new();
    while let Some(chunk) = rx.recv().await {
        if let Some(top) = chunk.first() {
            // Instant launch as soon as any cached RD+ 4K/2K/1080p direct stream arrives (~250-650ms)!
            if top.is_rd_cached && top.url.is_some() && (top.quality == "4K" || top.quality == "2K" || top.quality == "1080p") {
                let winner = top.clone();
                collected.extend(chunk);
                stremio::rank_and_trim_streams(&mut collected, 120);
                state.cache.put_streams(&cache_key, collected);
                return Ok(Some(winner));
            }
            if fallback_best
                .as_ref()
                .map(|b| top.rank_score > b.rank_score)
                .unwrap_or(true)
            {
                fallback_best = Some(top.clone());
            }
            collected.extend(chunk);
        }
    }

    if !collected.is_empty() {
        stremio::rank_and_trim_streams(&mut collected, 120);
        state.cache.put_streams(&cache_key, collected);
    }
    Ok(fallback_best)
}

/// Silent background prefetcher called on hover / detail open so clicking Watch is 0ms instant!
#[tauri::command]
async fn stremio_prefetch(
    state: State<'_, AppState>,
    media_type: String,
    id: String,
    include_streams: bool,
) -> Result<(), String> {
    let clean_id = id.split(':').next().unwrap_or(&id).to_string();
    let meta_key = format!("meta_v2:{media_type}:{clean_id}");

    // 1. Warm Meta if not cached
    if state.cache.get_meta(&meta_key).is_none() && state.cache.try_mark_prefetch(&meta_key) {
        let http = state.http.clone();
        let db = state.db.clone();
        let cache = state.cache.clone();
        let mt = media_type.clone();
        let cid = clean_id.clone();
        let mk = meta_key.clone();
        tauri::async_runtime::spawn(async move {
            if let Some((raw, true)) = db.cache_get(&mk) {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    cache.put_meta(&mk, val);
                }
            } else if let Ok(fresh) = stremio::fetch_meta_fast(&http, &mt, &cid).await {
                if let Ok(s) = serde_json::to_string(&fresh) {
                    db.cache_set(&mk, &s, 86400);
                }
                cache.put_meta(&mk, fresh);
            }
            cache.finish_prefetch(&mk);
        });
    }

    // 2. Warm Streams in background if requested (detail open / episode selection)
    if include_streams {
        let stream_key = format!("{media_type}:{id}");
        if state.cache.get_streams(&stream_key, 600).is_none()
            && state.cache.try_mark_prefetch(&stream_key)
        {
            let addons = load_active_addons(&state.db);
            if !addons.is_empty() {
                let http = state.http.clone();
                let cache = state.cache.clone();
                let mt = media_type.clone();
                let sid = id.clone();
                let sk = stream_key.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = stremio::stream_all_addons(&http, &cache, &addons, &mt, &sid, |_, _| {}).await;
                    cache.finish_prefetch(&sk);
                });
            } else {
                state.cache.finish_prefetch(&stream_key);
            }
        }
    }
    Ok(())
}

/* ---------------- SUBTITLE STUDIO v4 (4K HASH, RUST SUBSYNC, TRANSLATE) ---------------- */
#[tauri::command]
async fn subs_compute_hash(
    state: State<'_, AppState>,
    url: Option<String>,
) -> Result<MovieHashInfo, String> {
    let target = url
        .filter(|s| !s.trim().is_empty())
        .or_else(|| state.mpv.current_url())
        .ok_or_else(|| "Hash hesaplanacak aktif akış URL'si yok".to_string())?;
    subsync::compute_remote_moviehash(&state.http, &target).await
}

#[tauri::command]
async fn subs_search(
    state: State<'_, AppState>,
    media_type: String,
    imdb_id: String,
    season: Option<u32>,
    episode: Option<u32>,
    stream_name: String,
    title_hint: Option<String>,
    movie_hash: Option<String>,
    movie_bytesize: Option<u64>,
    providers: Option<SubtitleProviderPrefs>,
) -> Result<Vec<SubtitleEntry>, String> {
    let user_addons = load_active_addons(&state.db);
    let subdl_key = state.db.get("cc_subdl_key").ok().flatten();
    let oscom_key = state.db.get("cc_oscom_key").ok().flatten();
    let eff_providers = providers.unwrap_or_else(|| {
        if let Ok(Some(raw)) = state.db.get("cc_config") {
            if let Ok(cfg) = serde_json::from_str::<Value>(&raw) {
                return SubtitleProviderPrefs {
                    opensubtitles: cfg.get("subProvOpensubtitles").and_then(|v| v.as_bool()).unwrap_or(true),
                    subtitledb: cfg.get("subProvSubtitledb").and_then(|v| v.as_bool()).unwrap_or(true),
                    gestdown: cfg.get("subProvGestdown").and_then(|v| v.as_bool()).unwrap_or(false),
                };
            }
        }
        SubtitleProviderPrefs::default()
    });
    Ok(subtitles::search_all_subtitles(
        &state.http,
        Arc::clone(&state.db),
        &media_type,
        &imdb_id,
        season,
        episode,
        &stream_name,
        title_hint.as_deref(),
        &user_addons,
        movie_hash.as_deref(),
        movie_bytesize,
        subdl_key.as_deref(),
        oscom_key.as_deref(),
        &eff_providers,
    )
    .await)
}

#[tauri::command]
fn subs_clear_cache() {
    subtitles::clear_subtitle_search_cache();
}

#[tauri::command]
async fn subs_sync_reference(
    state: State<'_, AppState>,
    sub_cues: Vec<SubCue>,
    ref_url: String,
    clean_sdh: bool,
) -> Result<SyncResult, String> {
    let ref_cues = subtitles::download_and_parse(&state.http, &ref_url, clean_sdh).await?;
    tokio::task::spawn_blocking(move || subsync::align_sub_to_reference(&sub_cues, &ref_cues))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn subs_sync_piecewise(
    state: State<'_, AppState>,
    sub_cues: Vec<SubCue>,
    ref_url: Option<String>,
    ref_cues: Option<Vec<SubCue>>,
    clean_sdh: bool,
    patch_recap: bool,
    title_hint: Option<String>,
) -> Result<Value, String> {
    let reference = if let Some(rc) = ref_cues.filter(|v| !v.is_empty()) {
        rc
    } else if let Some(u) = ref_url.filter(|s| !s.trim().is_empty()) {
        subtitles::download_and_parse(&state.http, &u, clean_sdh).await?
    } else {
        return Err("Perde bazlı senkron için referans İngilizce altyazı gerekli".to_string());
    };
    let ref_for_sync = reference.clone();
    let pw = tokio::task::spawn_blocking(move || subsync::align_sub_piecewise_acts(&sub_cues, &ref_for_sync))
        .await
        .map_err(|e| e.to_string())??;

    let (final_cues, recap_added) = if patch_recap {
        subtitles::patch_missing_recap(&state.http, &state.db, pw.adjusted_cues, &reference, title_hint.as_deref()).await
    } else {
        (pw.adjusted_cues, 0)
    };

    let mut detail = pw.detail;
    if recap_added > 0 {
        detail.push_str(&format!(" · +{recap_added} özet repliği yamandı"));
    }
    Ok(serde_json::json!({
        "adjusted_cues": final_cues,
        "acts_aligned": pw.acts_aligned,
        "max_act_drift_sec": pw.max_act_drift_sec,
        "base_offset": pw.base_offset,
        "base_fps_scale": pw.base_fps_scale,
        "recap_added": recap_added,
        "elapsed_ms": pw.elapsed_ms,
        "detail": detail,
    }))
}

#[tauri::command]
async fn subs_extract_mkv(
    state: State<'_, AppState>,
    sub_stream_index: usize,
    clean_sdh: bool,
    stream_url: Option<String>,
) -> Result<Vec<SubCue>, String> {
    let url = stream_url
        .filter(|s| !s.trim().is_empty())
        .or_else(|| state.mpv.current_url())
        .ok_or_else(|| "Aktif video kaynağı bulunamadı".to_string())?;
    subsync::extract_mkv_subtitle_cues(&url, sub_stream_index, clean_sdh).await
}

#[tauri::command]
async fn subs_translate_stitched(
    state: State<'_, AppState>,
    cues: Vec<SubCue>,
    title_hint: Option<String>,
) -> Result<HashMap<String, String>, String> {
    Ok(subtitles::translate_cues_stitched(&state.http, &state.db, cues, title_hint.as_deref()).await)
}

#[tauri::command]
fn subs_export_srt(
    cues: Vec<SubCue>,
    offset: f64,
    fps_scale: f64,
    title_hint: String,
) -> Result<String, String> {
    subtitles::export_cues_to_srt_file(&cues, offset, fps_scale, &title_hint)
}

#[tauri::command]
async fn subs_sync_audio_vad(
    state: State<'_, AppState>,
    sub_cues: Vec<SubCue>,
    current_sec: f64,
    fps_scale: f64,
    stream_url: Option<String>,
) -> Result<SyncResult, String> {
    let url = stream_url
        .filter(|s| !s.trim().is_empty())
        .or_else(|| state.mpv.current_url())
        .ok_or_else(|| "Aktif 4K akış URL'si bulunamadı".to_string())?;
    subsync::align_sub_to_stream_audio(&url, &sub_cues, current_sec, fps_scale).await
}

#[tauri::command]
fn subs_solve_two_point(
    sub_t1: f64,
    video_t1: f64,
    sub_t2: f64,
    video_t2: f64,
) -> Result<SyncResult, String> {
    subsync::solve_two_point_drift(sub_t1, video_t1, sub_t2, video_t2)
}

#[tauri::command]
async fn subs_download(
    state: State<'_, AppState>,
    url: String,
    clean_sdh: bool,
) -> Result<Vec<SubCue>, String> {
    subtitles::download_and_parse(&state.http, &url, clean_sdh).await
}

#[tauri::command]
fn subs_parse_local(content: String, clean_sdh: bool) -> Vec<SubCue> {
    subtitles::parse_subtitle_text(&content, clean_sdh)
}

#[tauri::command]
async fn subs_translate(state: State<'_, AppState>, text: String) -> Result<String, String> {
    subtitles::translate_en_to_tr(&state.http, &text).await
}

#[tauri::command]
async fn subs_translate_batch(
    state: State<'_, AppState>,
    texts: Vec<String>,
) -> Result<HashMap<String, String>, String> {
    Ok(subtitles::translate_batch_cached(&state.http, &state.db, texts).await)
}

#[tauri::command]
async fn introdb_fetch(
    state: State<'_, AppState>,
    imdb_id: String,
    season: Option<u32>,
    episode: Option<u32>,
) -> Result<Value, String> {
    Ok(subtitles::fetch_intro_segments(&state.http, &imdb_id, season, episode).await)
}

#[tauri::command]
async fn airing_fetch(state: State<'_, AppState>, imdb_ids: Vec<String>) -> Result<Value, String> {
    Ok(subtitles::fetch_upcoming_episodes(&state.http, imdb_ids).await)
}

/* ---------------- SHADERS & P2P STREAMING SERVER ---------------- */
#[tauri::command]
fn shaders_list() -> Vec<ShaderPreset> {
    shaders::list_presets()
}

#[tauri::command]
async fn shaders_apply(state: State<'_, AppState>, preset_id: String) -> Result<String, String> {
    let paths = shaders::resolve_preset_paths(&state.http, &preset_id).await?;
    state.mpv.set_shader_paths(&preset_id, &paths)?;
    let _ = state.db.set("active_shader", &preset_id);
    Ok(preset_id)
}

#[tauri::command]
async fn server_ensure_running(state: State<'_, AppState>) -> Result<bool, String> {
    state.server.ensure_running().await
}

/* ---------------- NATIVE LIBMPV PLAYER COMMANDS ---------------- */
#[tauri::command]
async fn mpv_play(
    window: WebviewWindow,
    state: State<'_, AppState>,
    url: Option<String>,
    info_hash: Option<String>,
    file_idx: Option<i64>,
    external_window: bool,
    start_sec: Option<f64>,
    alang: Option<String>,
) -> Result<String, String> {
    let target_url = if let Some(u) = url.filter(|s| !s.trim().is_empty()) {
        u
    } else if let Some(hash) = info_hash.filter(|s| !s.trim().is_empty()) {
        state.server.resolve_stream_url(&hash, file_idx).await?
    } else {
        return Err("Oynatılacak URL veya infoHash yok".to_string());
    };

    let wid = if external_window {
        None
    } else {
        let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
        win_native::get_hwnd_i64(&window)
    };
    let effective_alang = alang
        .as_deref()
        .unwrap_or("eng,en,en-US,en-GB,en-us,en-gb,orig,und,tur,tr");
    state
        .mpv
        .play_url(&target_url, wid, external_window, start_sec, Some(effective_alang))?;

    if let Ok(Some(saved_shader)) = state.db.get("active_shader") {
        if saved_shader != "off" && !saved_shader.is_empty() {
            if let Ok(paths) = shaders::resolve_preset_paths(&state.http, &saved_shader).await {
                let _ = state.mpv.set_shader_paths(&saved_shader, &paths);
            }
        }
    }

    if let Some(hwnd) = wid {
        tauri::async_runtime::spawn(async move {
            for delay in [50u64, 180, 450, 900] {
                tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
                win_native::sync_mpv_child_behind_webview(hwnd);
            }
        });
    }

    Ok(target_url)
}

#[tauri::command]
fn mpv_sync_zorder(window: WebviewWindow) {
    if let Some(hwnd) = win_native::get_hwnd_i64(&window) {
        win_native::sync_mpv_child_behind_webview(hwnd);
    }
}

#[tauri::command]
fn mpv_stop(window: WebviewWindow, state: State<'_, AppState>) -> Result<(), String> {
    let _ = window.set_background_color(Some(tauri::window::Color(9, 9, 12, 255)));
    state.mpv.stop()
}

#[tauri::command]
fn mpv_set(state: State<'_, AppState>, prop: String, value: String) -> Result<(), String> {
    state.mpv.set_property(&prop, &value)
}

#[tauri::command]
fn mpv_seek(state: State<'_, AppState>, seconds: f64, absolute: bool) -> Result<(), String> {
    state.mpv.seek(seconds, absolute)
}

#[tauri::command]
fn mpv_state(state: State<'_, AppState>) -> MpvState {
    state.mpv.get_state()
}

#[tauri::command]
fn mpv_destroy(state: State<'_, AppState>) {
    state.mpv.destroy();
}

#[tauri::command]
fn mpv_set_audio_profile(state: State<'_, AppState>, profile: String) -> Result<String, String> {
    state.mpv.set_audio_profile(&profile)
}

#[tauri::command]
fn mpv_set_tone_mapping(state: State<'_, AppState>, profile: String) -> Result<String, String> {
    state.mpv.set_tone_mapping(&profile)
}

#[tauri::command]
fn mpv_set_passthrough(state: State<'_, AppState>, enabled: bool) -> Result<bool, String> {
    state.mpv.set_passthrough(enabled)
}

#[tauri::command]
async fn mpv_toggle_autocrop(
    state: State<'_, AppState>,
    enable: bool,
    current_sec: f64,
    stream_url: Option<String>,
) -> Result<String, String> {
    if !enable {
        state.mpv.set_property("vf", "")?;
        return Ok("off".to_string());
    }
    let url = stream_url
        .filter(|s| !s.trim().is_empty())
        .or_else(|| state.mpv.current_url())
        .ok_or_else(|| "Aktif video kaynağı yok".to_string())?;
    let crop = subsync::detect_black_bar_crop(&url, current_sec).await?;
    state.mpv.set_property("vf", &crop)?;
    Ok(crop)
}

#[tauri::command]
async fn mpv_save_clip(
    state: State<'_, AppState>,
    current_sec: f64,
    clip_secs: f64,
    title: String,
    stream_url: Option<String>,
) -> Result<String, String> {
    let url = stream_url
        .filter(|s| !s.trim().is_empty())
        .or_else(|| state.mpv.current_url())
        .ok_or_else(|| "Aktif video kaynağı yok".to_string())?;
    subsync::save_lossless_clip(&url, current_sec, clip_secs, &title).await
}

#[tauri::command]
fn mpv_screenshot(state: State<'_, AppState>, title: String, include_subs: bool) -> Result<String, String> {
    state.mpv.take_screenshot(&title, include_subs)
}

/* ---------------- OPTIONAL LIVE TV / M3U PLAYER ENGINE ---------------- */
#[tauri::command]
fn livetv_list_channels(state: State<'_, AppState>) -> Vec<LiveChannel> {
    livetv::list_all_channels(&state.db)
}

#[tauri::command]
async fn livetv_resolve_channel(
    state: State<'_, AppState>,
    channel_id: String,
    sources: Vec<LiveSource>,
) -> Result<ResolvedLiveStream, String> {
    livetv::resolve_channel_stream(&state.http, &channel_id, &sources).await
}

#[tauri::command]
async fn livetv_import_m3u(state: State<'_, AppState>, input: String) -> Result<Vec<LiveChannel>, String> {
    livetv::import_m3u_from_url_or_text(&state.http, &state.db, &input).await
}

#[tauri::command]
fn livetv_clear_custom(state: State<'_, AppState>) -> Vec<LiveChannel> {
    let _ = state.db.delete("cc_livetv_custom_channels");
    livetv::list_all_channels(&state.db)
}

#[tauri::command]
async fn livetv_fetch_epg_channel(
    state: State<'_, AppState>,
    channel_id: String,
    channel_name: String,
) -> Result<Option<LiveEpgNow>, String> {
    Ok(livetv::fetch_channel_epg_now(&state.http, &state.db, &channel_id, &channel_name).await)
}

#[tauri::command]
async fn livetv_fetch_epg_batch(
    state: State<'_, AppState>,
    channels: Vec<(String, String)>,
) -> Result<HashMap<String, LiveEpgNow>, String> {
    Ok(livetv::fetch_epg_batch(&state.http, Arc::clone(&state.db), channels).await)
}

#[tauri::command]
async fn mpv_play_live(
    window: WebviewWindow,
    state: State<'_, AppState>,
    url: String,
    referer: Option<String>,
    external_window: bool,
) -> Result<String, String> {
    let wid = if external_window {
        None
    } else {
        let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
        win_native::get_hwnd_i64(&window)
    };
    state
        .mpv
        .play_live_url(&url, referer.as_deref(), wid, external_window)?;

    if let Some(hwnd) = wid {
        tauri::async_runtime::spawn(async move {
            for delay in [50u64, 180, 450, 900] {
                tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
                win_native::sync_mpv_child_behind_webview(hwnd);
            }
        });
    }
    Ok(url)
}

/* ---------------- TURKISH LOCALIZATION, DISCORD RPC, OFFLINE DOWNLOADS, PIP & CACHE ---------------- */
#[tauri::command]
async fn localize_meta(
    state: State<'_, AppState>,
    imdb_id: String,
    media_type: String,
    en_description: String,
) -> Result<Value, String> {
    Ok(localize::localize_meta_to_tr(&state.http, &state.db, &imdb_id, &media_type, &en_description).await)
}

#[tauri::command]
fn discord_set_enabled(state: State<'_, AppState>, enabled: bool) {
    state.discord.set_enabled(enabled);
}

#[tauri::command]
fn discord_set_watching(
    state: State<'_, AppState>,
    title: String,
    subtitle: String,
    poster_url: Option<String>,
    elapsed_secs: Option<u64>,
    remaining_secs: Option<u64>,
    paused: bool,
    imdb_id: Option<String>,
    large_text: Option<String>,
) {
    state.discord.set_watching(
        title,
        subtitle,
        poster_url,
        elapsed_secs,
        remaining_secs,
        paused,
        imdb_id,
        large_text,
    );
}

#[tauri::command]
fn discord_set_browsing(
    state: State<'_, AppState>,
    details: String,
    state_text: String,
    poster_url: Option<String>,
    imdb_id: Option<String>,
    large_text: Option<String>,
) {
    state
        .discord
        .set_browsing(details, state_text, poster_url, imdb_id, large_text);
}

#[tauri::command]
fn discord_set_client_id(state: State<'_, AppState>, client_id: String) -> Result<(), String> {
    let clean = client_id.trim().to_string();
    if clean.is_empty() {
        let _ = state.db.delete("cc_discord_client_id");
    } else {
        state.db.set("cc_discord_client_id", &clean)?;
    }
    state.discord.set_client_id(clean);
    Ok(())
}

#[tauri::command]
fn discord_clear(state: State<'_, AppState>) {
    state.discord.clear();
}

#[tauri::command]
fn download_start(
    app: AppHandle,
    state: State<'_, AppState>,
    media_id: String,
    media_type: String,
    title: String,
    poster: String,
    quality: String,
    url: String,
) -> Result<OfflineItem, String> {
    state.downloads.start_download(
        app,
        state.http.clone(),
        state.db.clone(),
        media_id,
        media_type,
        title,
        poster,
        quality,
        url,
    )
}

#[tauri::command]
fn download_list(state: State<'_, AppState>) -> Vec<OfflineItem> {
    state.downloads.list()
}

#[tauri::command]
fn download_cancel(state: State<'_, AppState>, id: String) {
    state.downloads.cancel(&id, &state.db);
}

#[tauri::command]
fn download_delete(state: State<'_, AppState>, id: String) {
    state.downloads.delete(&id, &state.db);
}

#[tauri::command]
async fn trailer_resolve(
    state: State<'_, AppState>,
    imdb_id: Option<String>,
    yt_id: Option<String>,
    with_subs: Option<bool>,
) -> Result<TrailerStreamInfo, String> {
    state
        .trailers
        .resolve(imdb_id.as_deref(), yt_id.as_deref(), with_subs.unwrap_or(false))
        .await
}

/* ---------------- v3.0 MEGA UPDATE COMMANDS ---------------- */
#[tauri::command]
async fn resolve_poster(state: State<'_, AppState>, imdb_id: String) -> Result<Option<String>, String> {
    Ok(extras::resolve_poster_url(&state.http, &state.db, &imdb_id).await)
}

#[tauri::command]
async fn translate_texts_batch(
    state: State<'_, AppState>,
    items: Vec<TranslateItem>,
) -> Result<HashMap<String, String>, String> {
    Ok(localize::translate_texts_batch_cached(&state.http, &state.db, items).await)
}

#[tauri::command]
async fn xray_fetch(
    state: State<'_, AppState>,
    imdb_id: String,
    media_type: String,
    fallback_desc: Option<String>,
    season: Option<u32>,
    episode: Option<u32>,
) -> Result<XRayData, String> {
    extras::fetch_xray_cast(
        &state.http,
        &state.db,
        &imdb_id,
        &media_type,
        fallback_desc.as_deref().unwrap_or(""),
        season,
        episode,
    )
    .await
}

#[tauri::command]
async fn person_filmography(
    state: State<'_, AppState>,
    person_name: String,
    imdb_name_id: Option<String>,
) -> Result<PersonFilmography, String> {
    extras::fetch_person_filmography(&state.http, &state.db, &person_name, imdb_name_id.as_deref()).await
}

#[tauri::command]
async fn ost_fetch(
    state: State<'_, AppState>,
    title: String,
    year: Option<String>,
) -> Result<Vec<OstTrack>, String> {
    Ok(extras::fetch_soundtrack(&state.http, &state.db, &title, year.as_deref()).await)
}

#[tauri::command]
async fn extras_videos_fetch(
    state: State<'_, AppState>,
    imdb_id: String,
) -> Result<Vec<ExtrasVideo>, String> {
    Ok(extras::fetch_extras_videos(&state.http, &state.db, &imdb_id).await)
}

/* ---------------- TRAKT.TV TWO-WAY SCROBBLE & HISTORY SYNC ---------------- */
#[tauri::command]
fn trakt_status(state: State<'_, AppState>) -> TraktStatus {
    trakt::get_status(&state.db)
}

#[tauri::command]
async fn trakt_device_code(
    state: State<'_, AppState>,
    client_id: String,
    client_secret: String,
) -> Result<TraktDeviceCode, String> {
    trakt::request_device_code(&state.http, &state.db, &client_id, &client_secret).await
}

#[tauri::command]
async fn trakt_poll_token(state: State<'_, AppState>) -> Result<Value, String> {
    trakt::poll_device_token(&state.http, &state.db).await
}

#[tauri::command]
async fn trakt_save_token(
    state: State<'_, AppState>,
    client_id: String,
    access_token: String,
) -> Result<TraktStatus, String> {
    trakt::save_manual_token(&state.http, &state.db, &client_id, &access_token).await
}

#[tauri::command]
fn trakt_disconnect(state: State<'_, AppState>) -> Result<(), String> {
    trakt::disconnect(&state.db)
}

#[tauri::command]
async fn trakt_scrobble(
    state: State<'_, AppState>,
    action: String,
    media_type: String,
    imdb_id: String,
    season: Option<u32>,
    episode: Option<u32>,
    progress: f64,
) -> Result<bool, String> {
    trakt::scrobble(&state.http, &state.db, &action, &media_type, &imdb_id, season, episode, progress).await
}

#[tauri::command]
async fn trakt_mark_history(
    state: State<'_, AppState>,
    media_type: String,
    imdb_id: String,
    season: Option<u32>,
    episode: Option<u32>,
    watched: bool,
) -> Result<bool, String> {
    trakt::mark_history(&state.http, &state.db, &media_type, &imdb_id, season, episode, watched).await
}

#[tauri::command]
async fn trakt_pull_watched(state: State<'_, AppState>) -> Result<TraktWatchedPull, String> {
    trakt::pull_watched(&state.http, &state.db).await
}

/* ---------------- LOCAL LIBRARY & EXTERNAL DRIVE FOLDER SCANNER ---------------- */
#[tauri::command]
fn local_folders_get(state: State<'_, AppState>) -> Vec<String> {
    local_lib::get_folders(&state.db)
}

#[tauri::command]
fn local_folders_add(state: State<'_, AppState>, path: String) -> Result<Vec<String>, String> {
    local_lib::add_folder(&state.db, &path)
}

#[tauri::command]
fn local_folders_remove(state: State<'_, AppState>, path: String) -> Result<Vec<String>, String> {
    local_lib::remove_folder(&state.db, &path)
}

#[tauri::command]
fn local_lib_get_cached(state: State<'_, AppState>) -> Vec<LocalMediaItem> {
    local_lib::get_cached_items(&state.db)
}

#[tauri::command]
async fn local_lib_scan(state: State<'_, AppState>) -> Result<Vec<LocalMediaItem>, String> {
    Ok(local_lib::scan_folders(&state.http, &state.db).await)
}

#[tauri::command]
async fn local_pick_folder() -> Result<Option<String>, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let script = r#"Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Film / Dizi Klasörünü Seçin'; $d.ShowNewFolderButton = $false; if ($d.ShowDialog() -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }"#;
        let out = tokio::task::spawn_blocking(move || {
            std::process::Command::new("powershell")
                .args(["-NoProfile", "-STA", "-Command", script])
                .creation_flags(0x08000000)
                .output()
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        return Ok(if s.is_empty() { None } else { Some(s) });
    }
    #[cfg(not(target_os = "windows"))]
    Ok(None)
}

#[tauri::command]
async fn rd_dashboard(state: State<'_, AppState>) -> Result<Value, String> {
    let addons = load_active_addons(&state.db);
    extras::rd_get_dashboard(&state.http, &state.db, &addons).await
}

#[tauri::command]
async fn rd_unrestrict(state: State<'_, AppState>, link: String) -> Result<Value, String> {
    let addons = load_active_addons(&state.db);
    extras::rd_unrestrict_link(&state.http, &state.db, &addons, &link).await
}

#[tauri::command]
async fn rd_delete(state: State<'_, AppState>, kind: String, id: String) -> Result<(), String> {
    let addons = load_active_addons(&state.db);
    extras::rd_delete_item(&state.http, &state.db, &addons, &kind, &id).await
}

#[tauri::command]
fn rd_save_key(state: State<'_, AppState>, key: String) -> Result<(), String> {
    let clean = key.trim();
    if clean.is_empty() {
        state.db.delete("cc_rd_key")
    } else {
        state.db.set("cc_rd_key", clean)
    }
}

#[tauri::command]
async fn alerts_check_4k(
    state: State<'_, AppState>,
    items: Vec<(String, String)>,
) -> Result<Vec<WatchAlertResult>, String> {
    let addons = load_active_addons(&state.db);
    Ok(extras::check_4k_alerts(&state.http, &state.cache, &addons, items).await)
}

#[tauri::command]
async fn player_extract_thumb(
    state: State<'_, AppState>,
    stream_url: Option<String>,
    seconds: f64,
) -> Result<String, String> {
    let url = stream_url
        .filter(|s| !s.trim().is_empty())
        .or_else(|| state.mpv.current_url())
        .ok_or_else(|| "Aktif video URL bulunamadı".to_string())?;
    extras::extract_seek_thumbnail(&state.thumbs, &url, seconds).await
}

#[tauri::command]
async fn components_probe(state: State<'_, AppState>) -> Result<Value, String> {
    let addons = load_active_addons(&state.db);
    Ok(extras::probe_network_and_components(&state.http, &state.db, &addons).await)
}

#[tauri::command]
async fn app_check_update(state: State<'_, AppState>) -> Result<extras::AppUpdateInfo, String> {
    extras::check_github_update(&state.http).await
}

#[tauri::command]
async fn shaders_download_all(state: State<'_, AppState>) -> Result<usize, String> {
    let list = shaders::list_presets();
    let mut ok_count = 0usize;
    for sh in list {
        if sh.id != "off" && !sh.ready {
            if shaders::resolve_preset_paths(&state.http, &sh.id).await.is_ok() {
                ok_count += 1;
            }
        }
    }
    Ok(ok_count)
}

#[tauri::command]
fn monitors_list(window: WebviewWindow) -> Result<Vec<Value>, String> {
    let mons = window.available_monitors().map_err(|e| e.to_string())?;
    let primary_name = window
        .primary_monitor()
        .ok()
        .flatten()
        .and_then(|m| m.name().cloned());
    let mut out = Vec::new();
    for (idx, m) in mons.into_iter().enumerate() {
        let name = m.name().cloned().unwrap_or_else(|| format!("Monitör {}", idx + 1));
        let sz = m.size();
        let pos = m.position();
        let is_primary = primary_name.as_deref() == Some(name.as_str());
        out.push(serde_json::json!({
            "index": idx,
            "name": name,
            "label": format!("{}. Monitör ({}×{}){}", idx + 1, sz.width, sz.height, if is_primary { " · Ana" } else { "" }),
            "x": pos.x,
            "y": pos.y,
            "width": sz.width,
            "height": sz.height,
            "isPrimary": is_primary
        }));
    }
    Ok(out)
}

#[tauri::command]
async fn window_move_to_monitor(
    window: WebviewWindow,
    state: State<'_, AppState>,
    monitor_index: usize,
    fullscreen: bool,
) -> Result<(), String> {
    let mons = window.available_monitors().map_err(|e| e.to_string())?;
    let Some(m) = mons.get(monitor_index) else {
        return Err("Seçilen monitör bulunamadı".to_string());
    };
    let pos = m.position();
    let sz = m.size();
    // Exit any active Win32 fullscreen cleanly before moving monitors
    let _ = apply_fullscreen_async(&window, &state, Some(false)).await;
    let _ = window.unmaximize();
    let _ = window.set_position(PhysicalPosition::new(pos.x + 24, pos.y + 24));
    let _ = window.set_size(PhysicalSize::new(sz.width.saturating_sub(48).max(1000), sz.height.saturating_sub(80).max(640)));
    if fullscreen {
        let _ = apply_fullscreen_async(&window, &state, Some(true)).await;
    } else {
        let _ = window.maximize();
    }
    Ok(())
}

#[tauri::command]
async fn remote_start(app: AppHandle, state: State<'_, AppState>) -> Result<RemoteStatus, String> {
    state.remote.start(app).await
}

#[tauri::command]
fn remote_stop(state: State<'_, AppState>) {
    state.remote.stop();
}

#[tauri::command]
fn remote_status(state: State<'_, AppState>) -> RemoteStatus {
    state.remote.get_status()
}

#[tauri::command]
fn remote_update_state(state: State<'_, AppState>, payload: RemoteNowPlaying) {
    state.remote.update_now_playing(payload);
}

#[tauri::command]
async fn wp_join_or_create(
    app: AppHandle,
    state: State<'_, AppState>,
    room_code: Option<String>,
    username: String,
) -> Result<WatchPartyStatus, String> {
    state.watch_party.join_or_create(app, room_code, username).await
}

#[tauri::command]
async fn wp_broadcast(state: State<'_, AppState>, payload: Value) -> Result<(), String> {
    state.watch_party.broadcast(payload).await
}

#[tauri::command]
fn wp_leave(state: State<'_, AppState>) {
    state.watch_party.leave();
}

#[tauri::command]
fn wp_status(state: State<'_, AppState>) -> WatchPartyStatus {
    state.watch_party.get_status()
}

#[tauri::command]
fn cache_clear(state: State<'_, AppState>) -> Result<usize, String> {
    state.cache.clear_health();
    state.db.cache_clear_all()
}

#[tauri::command]
async fn window_set_pip(window: WebviewWindow, state: State<'_, AppState>, enable: bool) -> Result<bool, String> {
    if enable {
        let _ = apply_fullscreen_async(&window, &state, Some(false)).await;
        let was_max = window.is_maximized().unwrap_or(false);
        if was_max {
            let _ = window.unmaximize();
        }
        let pos = window.outer_position().unwrap_or(PhysicalPosition::new(100, 100));
        let sz = window.outer_size().unwrap_or(PhysicalSize::new(1360, 840));
        if let Ok(mut g) = state.pre_pip_bounds.lock() {
            if g.is_none() {
                *g = Some((pos.x, pos.y, sz.width, sz.height, was_max));
            }
        }
        let _ = window.set_decorations(false);
        let _ = window.set_always_on_top(true);
        let pip_w = 512u32;
        let pip_h = 288u32;
        let _ = window.set_size(PhysicalSize::new(pip_w, pip_h));
        if let Ok(Some(mon)) = window.current_monitor() {
            let ms = mon.size();
            let mp = mon.position();
            let px = mp.x + (ms.width as i32) - (pip_w as i32) - 24;
            let py = mp.y + (ms.height as i32) - (pip_h as i32) - 68;
            let _ = window.set_position(PhysicalPosition::new(px.max(0), py.max(0)));
        }
        Ok(true)
    } else {
        let _ = window.set_always_on_top(false);
        let _ = window.set_decorations(true);
        win_native::apply_dark_crimson_titlebar(&window, 0x000B071E, 0x00180C52);
        if let Ok(mut g) = state.pre_pip_bounds.lock() {
            if let Some((x, y, w, h, was_max)) = g.take() {
                let _ = window.set_size(PhysicalSize::new(w.max(1000), h.max(640)));
                let _ = window.set_position(PhysicalPosition::new(x, y));
                if was_max {
                    let _ = window.maximize();
                }
            }
        }
        Ok(false)
    }
}

async fn apply_fullscreen_async(
    window: &WebviewWindow,
    state: &AppState,
    target: Option<bool>,
) -> Result<bool, String> {
    let currently_fs = state.fs_saved.lock().map(|g| g.is_some()).unwrap_or(false);
    let next_fs = target.unwrap_or(!currently_fs);
    if next_fs == currently_fs {
        return Ok(currently_fs);
    }

    // If entering fullscreen from PiP mode, restore normal flags cleanly first
    if next_fs {
        let was_pip = state
            .pre_pip_bounds
            .lock()
            .map(|mut g| g.take().is_some())
            .unwrap_or(false);
        if was_pip {
            let _ = window.set_always_on_top(false);
            let _ = window.set_decorations(true);
        }
    }

    let Some(hwnd) = win_native::get_hwnd_i64(window) else {
        let _ = window.set_fullscreen(next_fs);
        return Ok(next_fs);
    };

    let fs_arc = Arc::clone(&state.fs_saved);
    let win_c = window.clone();
    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();

    // Dispatch atomic Win32 borderless fullscreen onto the owning UI thread without blocking it!
    window
        .run_on_main_thread(move || {
            let result = if let Ok(mut slot) = fs_arc.lock() {
                win_native::apply_win32_fullscreen(hwnd, next_fs, &mut slot)
            } else {
                next_fs
            };
            if !result {
                win_native::apply_dark_crimson_titlebar(&win_c, 0x000B071E, 0x00180C52);
            }
            let _ = win_c.set_focus();
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;

    let final_fs = tokio::time::timeout(Duration::from_millis(800), rx)
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or(next_fs);

    // Follow-up child HWND sync after Windows DWM finishes resizing WebView2/mpv
    tokio::spawn(async move {
        for ms in [35u64, 140] {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            win_native::sync_mpv_child_behind_webview(hwnd);
        }
    });

    Ok(final_fs)
}

#[tauri::command]
fn window_is_fullscreen(state: State<'_, AppState>) -> bool {
    state.fs_saved.lock().map(|g| g.is_some()).unwrap_or(false)
}

#[tauri::command]
async fn window_toggle_fullscreen(
    window: WebviewWindow,
    state: State<'_, AppState>,
    target: Option<bool>,
) -> Result<bool, String> {
    apply_fullscreen_async(&window, &state, target).await
}

/* ---------------- CRIMSON ACCOUNT & ZERO-KNOWLEDGE E2EE VAULT ---------------- */
#[tauri::command]
fn account_status(state: State<'_, AppState>) -> Result<AccountStatus, String> {
    account::get_status(&state.db)
}

#[tauri::command]
async fn account_register(
    state: State<'_, AppState>,
    username: String,
    password: String,
    mode: String,
    server_url: Option<String>,
    github_token: Option<String>,
    include_secrets: Option<bool>,
) -> Result<AccountStatus, String> {
    account::register_account(
        &state.http,
        &state.db,
        &state.auth_limiter,
        &username,
        &password,
        &mode,
        server_url,
        github_token,
        include_secrets.unwrap_or(true),
    )
    .await
}

#[tauri::command]
async fn account_login(
    state: State<'_, AppState>,
    username: String,
    password: String,
    mode: String,
    server_url: Option<String>,
    github_token: Option<String>,
) -> Result<Value, String> {
    let (status, keys_restored) = account::login_account(
        &state.http,
        &state.db,
        &state.auth_limiter,
        &username,
        &password,
        &mode,
        server_url,
        github_token,
    )
    .await?;
    state.cache.clear_health();
    Ok(serde_json::json!({
        "status": status,
        "keys_restored": keys_restored,
    }))
}

#[tauri::command]
async fn account_sync(
    state: State<'_, AppState>,
    direction: Option<String>,
) -> Result<SyncOutcome, String> {
    let dir = direction.as_deref().unwrap_or("auto");
    let res = account::sync_now(&state.http, &state.db, dir).await?;
    if res.action == "pulled" {
        state.cache.clear_health();
    }
    Ok(res)
}

#[tauri::command]
fn account_update_prefs(
    state: State<'_, AppState>,
    include_secrets: Option<bool>,
    auto_sync: Option<bool>,
) -> Result<AccountStatus, String> {
    account::update_sync_prefs(&state.db, include_secrets, auto_sync)
}

#[tauri::command]
fn account_logout(state: State<'_, AppState>) -> Result<(), String> {
    account::logout_account(&state.db)
}

#[tauri::command]
fn account_export_vault(
    state: State<'_, AppState>,
    username: String,
    password: String,
    include_secrets: Option<bool>,
) -> Result<String, String> {
    account::export_encrypted_vault_file(
        &state.db,
        &username,
        &password,
        include_secrets.unwrap_or(true),
    )
}

#[tauri::command]
fn account_import_vault(
    state: State<'_, AppState>,
    vault_json: String,
    password: String,
) -> Result<Value, String> {
    let (username, keys_restored) =
        account::import_encrypted_vault_file(&state.db, &state.auth_limiter, &vault_json, &password)?;
    state.cache.clear_health();
    Ok(serde_json::json!({
        "username": username,
        "keys_restored": keys_restored,
    }))
}

/* ---------------- ENTRYPOINT ---------------- */
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Log any unexpected Rust panic to %APPDATA%\zapcine\crash.log
    std::panic::set_hook(Box::new(|info| {
        if let Some(dir) = dirs::data_dir() {
            let log_dir = dir.join("zapcine");
            let _ = std::fs::create_dir_all(&log_dir);
            let _ = std::fs::write(log_dir.join("crash.log"), format!("PANIC: {info}\n"));
        }
    }));

    let db = Arc::new(AppDb::open().expect("Failed opening ZapCine SQLite DB"));
    db.cache_prune_old();
    let http = stremio::build_client();
    let cache = Arc::new(TurboCache::new());
    let mpv = Arc::new(MpvEngine::new());
    let server = Arc::new(P2pServerBridge::new());
    let saved_discord_cid = db.get("cc_discord_client_id").ok().flatten();
    let discord = Arc::new(DiscordRpc::new(saved_discord_cid));
    let downloads = Arc::new(DownloadManager::new(&db));
    let trailers = TrailerEngine::new(http.clone());
    let trailers_for_setup = trailers.clone();
    let thumbs = ThumbnailCache::new();
    let remote = MobileRemoteServer::new();
    let watch_party = WatchPartyEngine::new(http.clone());

    let mpv_for_exit = mpv.clone();
    let srv_for_exit = server.clone();
    let rpc_for_exit = discord.clone();
    let remote_for_exit = remote.clone();
    let wp_for_exit = watch_party.clone();
    let db_for_setup = db.clone();
    let db_for_events = db.clone();
    let fs_saved = Arc::new(Mutex::new(None));
    let fs_for_events = fs_saved.clone();

    tauri::Builder::default()
        .manage(AppState {
            db,
            http,
            cache,
            mpv,
            server,
            discord,
            downloads,
            trailers,
            thumbs,
            remote,
            watch_party,
            pre_pip_bounds: Mutex::new(None),
            fs_saved,
            auth_limiter: Arc::new(AuthRateLimiter::new()),
        })
        .setup(move |app| {
            trailers_for_setup.start_proxy_server();
            if let Some(win) = app.get_webview_window("main") {
                win_native::apply_dark_crimson_titlebar(&win, 0x000B071E, 0x00180C52);
                // C4: Restore saved window bounds cleanly (guard against stale fullscreen sizes saved previously!)
                if let Ok(Some(raw)) = db_for_setup.get("cc_window_bounds") {
                    if let Ok(b) = serde_json::from_str::<Value>(&raw) {
                        let w = b.get("w").and_then(|v| v.as_u64()).unwrap_or(1360) as u32;
                        let h = b.get("h").and_then(|v| v.as_u64()).unwrap_or(840) as u32;
                        let x = b.get("x").and_then(|v| v.as_i64()).unwrap_or(80) as i32;
                        let y = b.get("y").and_then(|v| v.as_i64()).unwrap_or(60) as i32;
                        let mut max = b.get("max").and_then(|v| v.as_bool()).unwrap_or(false);
                        let mon_sz = win.current_monitor().ok().flatten().map(|m| *m.size());
                        let looks_oversized = mon_sz
                            .map(|ms| w + 24 >= ms.width && h + 24 >= ms.height)
                            .unwrap_or(false);
                        if looks_oversized {
                            max = true;
                        } else if w >= 1000 && h >= 640 && x > -2000 && y > -2000 {
                            let _ = win.set_size(PhysicalSize::new(w, h));
                            let _ = win.set_position(PhysicalPosition::new(x, y));
                        }
                        if max {
                            let _ = win.maximize();
                        }
                    }
                }
            }

            let show_i = MenuItem::with_id(app, "show", "ZapCine'i Aç", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Çıkış", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &quit_i])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("ZapCine — Native Rust")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app)?;

            Ok(())
        })
        .on_window_event(move |window, event| match event {
            tauri::WindowEvent::Resized(_) => {
                if let Some(wv) = window.app_handle().get_webview_window(window.label()) {
                    if let Some(hwnd) = win_native::get_hwnd_i64(&wv) {
                        win_native::sync_mpv_child_behind_webview(hwnd);
                    }
                }
            }
            tauri::WindowEvent::CloseRequested { api, .. } => {
                // Save current window bounds (only when NOT in fullscreen or mini PiP)
                let in_fs = fs_for_events.lock().map(|g| g.is_some()).unwrap_or(false);
                if !in_fs {
                    if let (Ok(sz), Ok(pos)) = (window.outer_size(), window.outer_position()) {
                        if sz.width >= 960 && sz.height >= 600 {
                            let max = window.is_maximized().unwrap_or(false);
                            let json = serde_json::json!({
                                "x": pos.x, "y": pos.y, "w": sz.width, "h": sz.height, "max": max
                            });
                            let _ = db_for_events.set("cc_window_bounds", &json.to_string());
                        }
                    }
                }
                // C4: Optional close-to-tray behavior
                let close_to_tray = db_for_events
                    .get("cc_close_to_tray")
                    .ok()
                    .flatten()
                    .as_deref()
                    == Some("true");
                if close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            tauri::WindowEvent::Destroyed => {
                mpv_for_exit.destroy();
                srv_for_exit.shutdown();
                rpc_for_exit.shutdown();
                remote_for_exit.stop();
                wp_for_exit.leave();
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            db_get,
            db_set,
            db_delete,
            db_export_backup,
            db_import_backup,
            cache_clear,
            system_health,
            window_set_titlebar_theme,
            window_set_pip,
            window_is_fullscreen,
            window_toggle_fullscreen,
            stremio_login,
            stremio_get_session,
            stremio_logout,
            stremio_get_cached_addons,
            stremio_sync_addons,
            stremio_save_addons,
            stremio_install_addon,
            stremio_reset_addon_health,
            stremio_addon_store,
            stremio_benchmark_addons,
            open_external_url,
            stremio_get_library,
            stremio_get_cached_library,
            stremio_update_library,
            stremio_enrich_items,
            stremio_fetch_catalog,
            stremio_search_all,
            stremio_fetch_meta,
            stremio_fetch_streams_progressive,
            stremio_probe_streams,
            stremio_quick_play_stream,
            stremio_prefetch,
            localize_meta,
            discord_set_enabled,
            discord_set_watching,
            discord_set_browsing,
            discord_set_client_id,
            discord_clear,
            download_start,
            download_list,
            download_cancel,
            download_delete,
            trailer_resolve,
            resolve_poster,
            translate_texts_batch,
            xray_fetch,
            person_filmography,
            ost_fetch,
            rd_dashboard,
            rd_unrestrict,
            rd_delete,
            rd_save_key,
            alerts_check_4k,
            player_extract_thumb,
            components_probe,
            app_check_update,
            shaders_download_all,
            monitors_list,
            window_move_to_monitor,
            remote_start,
            remote_stop,
            remote_status,
            remote_update_state,
            wp_join_or_create,
            wp_broadcast,
            wp_leave,
            wp_status,
            subs_compute_hash,
            subs_search,
            subs_clear_cache,
            subs_sync_reference,
            subs_sync_piecewise,
            subs_extract_mkv,
            subs_sync_audio_vad,
            subs_solve_two_point,
            subs_download,
            subs_parse_local,
            subs_translate,
            subs_translate_batch,
            subs_translate_stitched,
            subs_export_srt,
            introdb_fetch,
            airing_fetch,
            shaders_list,
            shaders_apply,
            server_ensure_running,
            mpv_play,
            mpv_sync_zorder,
            mpv_stop,
            mpv_set,
            mpv_seek,
            mpv_state,
            mpv_destroy,
            mpv_set_audio_profile,
            mpv_set_tone_mapping,
            mpv_set_passthrough,
            mpv_toggle_autocrop,
            mpv_save_clip,
            mpv_screenshot,
            mpv_play_live,
            livetv_list_channels,
            livetv_resolve_channel,
            livetv_import_m3u,
            livetv_clear_custom,
            livetv_fetch_epg_channel,
            livetv_fetch_epg_batch,
            extras_videos_fetch,
            trakt_status,
            trakt_device_code,
            trakt_poll_token,
            trakt_save_token,
            trakt_disconnect,
            trakt_scrobble,
            trakt_mark_history,
            trakt_pull_watched,
            local_folders_get,
            local_folders_add,
            local_folders_remove,
            local_lib_get_cached,
            local_lib_scan,
            local_pick_folder,
            account_status,
            account_register,
            account_login,
            account_sync,
            account_update_prefs,
            account_logout,
            account_export_vault,
            account_import_vault,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ZapCine");
}
