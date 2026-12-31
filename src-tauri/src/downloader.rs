use crate::db::AppDb;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::{Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OfflineItem {
    pub id: String,
    pub media_id: String,
    pub media_type: String,
    pub title: String,
    pub poster: String,
    pub quality: String,
    pub file_path: String,
    pub total_bytes: u64,
    pub downloaded_bytes: u64,
    pub percent: f64,
    pub speed_mbps: f64,
    pub status: String, // downloading | completed | failed | cancelled
    pub created_at: String,
}

pub struct DownloadManager {
    active_cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
    items: Mutex<Vec<OfflineItem>>,
}

impl DownloadManager {
    pub fn new(db: &AppDb) -> Self {
        let mut saved: Vec<OfflineItem> = db
            .get("cc_offline_downloads")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        // Clean up any interrupted downloads from previous session
        for it in &mut saved {
            if it.status == "downloading" {
                it.status = "cancelled".to_string();
            }
        }
        Self {
            active_cancels: Mutex::new(HashMap::new()),
            items: Mutex::new(saved),
        }
    }

    pub fn download_dir() -> PathBuf {
        let base = dirs::video_dir()
            .or_else(dirs::download_dir)
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Crimson Cinema");
        let _ = std::fs::create_dir_all(&base);
        base
    }

    pub fn list(&self) -> Vec<OfflineItem> {
        self.items.lock().map(|g| g.clone()).unwrap_or_default()
    }

    fn persist(&self, db: &AppDb) {
        if let Ok(g) = self.items.lock() {
            if let Ok(s) = serde_json::to_string(&*g) {
                let _ = db.set("cc_offline_downloads", &s);
            }
        }
    }

    pub fn cancel(&self, id: &str, db: &AppDb) {
        if let Ok(map) = self.active_cancels.lock() {
            if let Some(flag) = map.get(id) {
                flag.store(true, Ordering::Relaxed);
            }
        }
        if let Ok(mut list) = self.items.lock() {
            if let Some(it) = list.iter_mut().find(|x| x.id == id) {
                it.status = "cancelled".to_string();
            }
        }
        self.persist(db);
    }

    pub fn delete(&self, id: &str, db: &AppDb) {
        self.cancel(id, db);
        let mut path_to_del = None;
        if let Ok(mut list) = self.items.lock() {
            if let Some(pos) = list.iter().position(|x| x.id == id) {
                path_to_del = Some(list[pos].file_path.clone());
                list.remove(pos);
            }
        }
        if let Some(p) = path_to_del {
            let _ = std::fs::remove_file(p);
        }
        self.persist(db);
    }

    fn sanitize_filename(name: &str) -> String {
        let cleaned: String = name
            .chars()
            .map(|c| match c {
                '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
                _ => c,
            })
            .collect();
        cleaned.trim().chars().take(90).collect()
    }

    /// Multi-part parallel Rust downloader (4 concurrent HTTP Range streams -> high speed!)
    pub fn start_download(
        self: &Arc<Self>,
        app: AppHandle,
        http: Client,
        db: Arc<AppDb>,
        media_id: String,
        media_type: String,
        title: String,
        poster: String,
        quality: String,
        url: String,
    ) -> Result<OfflineItem, String> {
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return Err("Yalnızca doğrudan HTTP/HTTPS (RD+) bağlantıları indirilebilir".to_string());
        }

        let id = format!(
            "dl-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        );
        let ext = if url.to_lowercase().contains(".mp4") { "mp4" } else { "mkv" };
        let fname = format!("{} [{}].{}", Self::sanitize_filename(&title), quality, ext);
        let file_path = Self::download_dir().join(&fname);
        let file_path_str = file_path.to_string_lossy().to_string();

        let item = OfflineItem {
            id: id.clone(),
            media_id,
            media_type,
            title,
            poster,
            quality,
            file_path: file_path_str.clone(),
            total_bytes: 0,
            downloaded_bytes: 0,
            percent: 0.0,
            speed_mbps: 0.0,
            status: "downloading".to_string(),
            created_at: format!("{}", chrono_like_date()),
        };

        let cancel_flag = Arc::new(AtomicBool::new(false));
        self.active_cancels
            .lock()
            .unwrap()
            .insert(id.clone(), cancel_flag.clone());
        {
            let mut list = self.items.lock().unwrap();
            list.insert(0, item.clone());
        }
        self.persist(&db);

        let mgr = self.clone();
        let id_c = id.clone();
        tauri::async_runtime::spawn(async move {
            let res = run_parallel_download(
                &mgr,
                &app,
                &http,
                &db,
                &id_c,
                &url,
                &file_path,
                &cancel_flag,
            )
            .await;

            mgr.active_cancels.lock().unwrap().remove(&id_c);
            let final_item = {
                let mut list = mgr.items.lock().unwrap();
                if let Some(it) = list.iter_mut().find(|x| x.id == id_c) {
                    if cancel_flag.load(Ordering::Relaxed) {
                        it.status = "cancelled".to_string();
                        let _ = std::fs::remove_file(&file_path);
                    } else if res.is_ok() {
                        it.status = "completed".to_string();
                        it.percent = 100.0;
                        it.speed_mbps = 0.0;
                    } else {
                        it.status = "failed".to_string();
                        it.speed_mbps = 0.0;
                    }
                    Some(it.clone())
                } else {
                    None
                }
            };
            mgr.persist(&db);
            if let Some(fi) = final_item {
                let _ = app.emit("download-progress", fi);
            }
        });

        Ok(item)
    }
}

fn chrono_like_date() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("ts-{secs}")
}

async fn run_parallel_download(
    mgr: &Arc<DownloadManager>,
    app: &AppHandle,
    http: &Client,
    db: &Arc<AppDb>,
    id: &str,
    url: &str,
    file_path: &PathBuf,
    cancel: &Arc<AtomicBool>,
) -> Result<(), String> {
    // Probe total size & range support
    let probe = http
        .get(url)
        .header("Range", "bytes=0-1")
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let supports_range = probe.status().as_u16() == 206;
    let total_size = probe
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split('/').nth(1))
        .and_then(|n| n.trim().parse::<u64>().ok())
        .or_else(|| {
            probe
                .headers()
                .get("content-length")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
        })
        .unwrap_or(0);

    // Pre-allocate destination file
    let file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(file_path)
        .map_err(|e| format!("Dosya oluşturulamadı: {e}"))?;
    if total_size > 0 {
        let _ = file.set_len(total_size);
    }
    drop(file);

    let downloaded = Arc::new(AtomicU64::new(0));
    let t0 = Instant::now();

    // Progress reporter task
    let stop_reporter = Arc::new(AtomicBool::new(false));
    {
        let mgr_c = mgr.clone();
        let app_c = app.clone();
        let db_c = db.clone();
        let id_c = id.to_string();
        let dl_c = downloaded.clone();
        let stop_c = stop_reporter.clone();
        tauri::async_runtime::spawn(async move {
            while !stop_c.load(Ordering::Relaxed) {
                tokio::time::sleep(Duration::from_millis(650)).await;
                let done = dl_c.load(Ordering::Relaxed);
                let elapsed = t0.elapsed().as_secs_f64().max(0.1);
                let speed = (done as f64 / (1024.0 * 1024.0)) / elapsed;
                let pct = if total_size > 0 {
                    ((done as f64 / total_size as f64) * 100.0).min(99.9)
                } else {
                    0.0
                };
                let snap = {
                    let mut list = mgr_c.items.lock().unwrap();
                    if let Some(it) = list.iter_mut().find(|x| x.id == id_c) {
                        it.total_bytes = total_size;
                        it.downloaded_bytes = done;
                        it.percent = (pct * 10.0).round() / 10.0;
                        it.speed_mbps = (speed * 10.0).round() / 10.0;
                        Some(it.clone())
                    } else {
                        None
                    }
                };
                if let Some(s) = snap {
                    let _ = app_c.emit("download-progress", s);
                }
            }
            mgr_c.persist(&db_c);
        });
    }

    let result = if supports_range && total_size >= 8 * 1024 * 1024 {
        // 4-part parallel HTTP Range download!
        let parts: u64 = 4;
        let part_size = total_size / parts;
        let mut handles = Vec::new();
        for i in 0..parts {
            let start = i * part_size;
            let end = if i == parts - 1 {
                total_size - 1
            } else {
                (i + 1) * part_size - 1
            };
            let cli = http.clone();
            let u = url.to_string();
            let fp = file_path.clone();
            let dl_c = downloaded.clone();
            let cancel_c = cancel.clone();

            handles.push(tauri::async_runtime::spawn(async move {
                let mut resp = cli
                    .get(&u)
                    .header("Range", format!("bytes={start}-{end}"))
                    .timeout(Duration::from_secs(3600))
                    .send()
                    .await
                    .map_err(|e| e.to_string())?;
                if !resp.status().is_success() {
                    return Err(format!("Parça HTTP {}", resp.status()));
                }
                let mut f = OpenOptions::new().write(true).open(&fp).map_err(|e| e.to_string())?;
                f.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;

                while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
                    if cancel_c.load(Ordering::Relaxed) {
                        return Err("İptal edildi".to_string());
                    }
                    f.write_all(&chunk).map_err(|e| e.to_string())?;
                    dl_c.fetch_add(chunk.len() as u64, Ordering::Relaxed);
                }
                Ok::<(), String>(())
            }));
        }

        let mut overall = Ok(());
        for h in handles {
            match h.await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => overall = Err(e),
                Err(e) => overall = Err(e.to_string()),
            }
        }
        overall
    } else {
        // Single-stream fallback
        let mut resp = http
            .get(url)
            .timeout(Duration::from_secs(3600))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let mut f = OpenOptions::new().write(true).open(file_path).map_err(|e| e.to_string())?;
        let mut overall = Ok(());
        while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
            if cancel.load(Ordering::Relaxed) {
                overall = Err("İptal edildi".to_string());
                break;
            }
            f.write_all(&chunk).map_err(|e| e.to_string())?;
            downloaded.fetch_add(chunk.len() as u64, Ordering::Relaxed);
        }
        overall
    };

    stop_reporter.store(true, Ordering::Relaxed);
    result
}
