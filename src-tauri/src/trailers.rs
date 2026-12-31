use crate::subtitles::{self, SubCue};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ANDROID_UA: &str = "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip";
const IOS_UA: &str = "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)";

#[derive(Debug, Clone)]
struct ResolvedRawTrailer {
    /// True when `video_url` is a direct muxed HTTPS MP4 (IMDb/CloudFront) playable directly by `<video>`.
    is_direct_muxed: bool,
    video_url: String,
    video_mime: String,
    video_len: u64,
    audio_url: Option<String>,
    audio_mime: String,
    audio_len: u64,
    user_agent: String,
    quality: String,
    source_label: String,
    cues: Vec<SubCue>,
    fetched_at: Instant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrailerStreamInfo {
    pub video_url: String,
    pub audio_url: Option<String>,
    pub is_muxed: bool,
    pub quality: String,
    pub source_label: String,
    pub cues: Vec<SubCue>,
}

pub struct TrailerEngine {
    http: Client,
    cache: RwLock<HashMap<String, ResolvedRawTrailer>>,
    port: RwLock<u16>,
}

impl TrailerEngine {
    pub fn new(http: Client) -> Arc<Self> {
        Arc::new(Self {
            http,
            cache: RwLock::new(HashMap::new()),
            port: RwLock::new(0),
        })
    }

    pub fn start_proxy_server(self: &Arc<Self>) {
        let engine = self.clone();
        tauri::async_runtime::spawn(async move {
            let Ok(listener) = TcpListener::bind("127.0.0.1:0").await else {
                return;
            };
            if let Ok(addr) = listener.local_addr() {
                if let Ok(mut p) = engine.port.write() {
                    *p = addr.port();
                }
            }
            loop {
                let Ok((socket, _)) = listener.accept().await else {
                    continue;
                };
                let eng = engine.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = handle_proxy_conn(socket, eng).await;
                });
            }
        });
    }

    fn get_cached(&self, key: &str) -> Option<ResolvedRawTrailer> {
        let map = self.cache.read().ok()?;
        let entry = map.get(key)?;
        // IMDb CloudFront & YouTube signed URLs stay valid for hours; refresh after 90 min
        if entry.fetched_at.elapsed().as_secs() < 5400 {
            Some(entry.clone())
        } else {
            None
        }
    }

    fn put_cached(&self, key: &str, raw: ResolvedRawTrailer) {
        if let Ok(mut map) = self.cache.write() {
            if map.len() > 140 {
                map.clear();
            }
            map.insert(key.to_string(), raw);
        }
    }

    pub async fn resolve(
        &self,
        imdb_id: Option<&str>,
        yt_id: Option<&str>,
        with_subs: bool,
    ) -> Result<TrailerStreamInfo, String> {
        let clean_imdb = imdb_id
            .map(|s| s.split(':').next().unwrap_or(s).trim())
            .filter(|s| s.starts_with("tt") && s.len() >= 6 && s.len() <= 16);
        let clean_yt = yt_id
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && s.len() <= 24 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));

        let cache_key = if let Some(tt) = clean_imdb {
            format!("imdb:{tt}:{}", if with_subs { "s" } else { "n" })
        } else if let Some(yt) = clean_yt {
            format!("yt:{yt}")
        } else {
            return Err("Geçerli IMDb veya YouTube ID bulunamadı".to_string());
        };

        if let Some(hit) = self.get_cached(&cache_key) {
            return self.build_stream_info(&cache_key, &hit);
        }

        // TIER 1 (PRIMARY): Official IMDb Studio-Master 1080p/4K MP4 (direct CloudFront HTTPS, muxed audio+video, zero 403!)
        if let Some(tt) = clean_imdb {
            if let Ok(raw) = self.fetch_from_imdb(tt, with_subs).await {
                self.put_cached(&cache_key, raw.clone());
                return self.build_stream_info(&cache_key, &raw);
            }
        }

        // TIER 2 (FALLBACK): YouTube InnerTube bounded-chunk local proxy (for titles without IMDb trailer yet)
        if let Some(yt) = clean_yt {
            let yt_key = format!("yt:{yt}");
            if let Some(hit) = self.get_cached(&yt_key) {
                return self.build_stream_info(&yt_key, &hit);
            }
            if let Ok(raw) = self.fetch_from_innertube(yt).await {
                self.put_cached(&yt_key, raw.clone());
                return self.build_stream_info(&yt_key, &raw);
            }
        }

        Err("Fragman akışı bulunamadı".to_string())
    }

    fn build_stream_info(&self, key: &str, raw: &ResolvedRawTrailer) -> Result<TrailerStreamInfo, String> {
        if raw.is_direct_muxed {
            return Ok(TrailerStreamInfo {
                video_url: raw.video_url.clone(),
                audio_url: None,
                is_muxed: true,
                quality: raw.quality.clone(),
                source_label: raw.source_label.clone(),
                cues: raw.cues.clone(),
            });
        }
        let port = self.port.read().map(|p| *p).unwrap_or(0);
        if port == 0 {
            return Err("Yerel fragman proxy başlatılamadı".to_string());
        }
        let enc_key = urlencoding::encode(key);
        Ok(TrailerStreamInfo {
            video_url: format!("http://127.0.0.1:{port}/trailer/{enc_key}/video"),
            audio_url: raw
                .audio_url
                .as_ref()
                .map(|_| format!("http://127.0.0.1:{port}/trailer/{enc_key}/audio")),
            is_muxed: false,
            quality: raw.quality.clone(),
            source_label: raw.source_label.clone(),
            cues: raw.cues.clone(),
        })
    }

    async fn fetch_from_imdb(&self, imdb_id: &str, with_subs: bool) -> Result<ResolvedRawTrailer, String> {
        let query = r#"query($id: ID!) {
            title(id: $id) {
                primaryVideos(first: 6) {
                    edges {
                        node {
                            id
                            name { value }
                            contentType { displayName { value } }
                            playbackURLs { displayName { value } videoMimeType url }
                            timedTextTracks { displayName { value } language url }
                        }
                    }
                }
            }
        }"#;
        let body = json!({
            "query": query,
            "variables": { "id": imdb_id }
        });

        let resp = self
            .http
            .post("https://caching.graphql.imdb.com/")
            .header("Content-Type", "application/json")
            .header("User-Agent", BROWSER_UA)
            .header("x-imdb-client-name", "imdb-web-next-localized")
            .header("Origin", "https://www.imdb.com")
            .header("Referer", "https://www.imdb.com/")
            .json(&body)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !resp.status().is_success() {
            return Err(format!("IMDb HTTP {}", resp.status()));
        }
        let val: Value = resp.json().await.map_err(|e| e.to_string())?;
        let edges = val
            .pointer("/data/title/primaryVideos/edges")
            .and_then(|v| v.as_array())
            .ok_or_else(|| "IMDb video bulunamadı".to_string())?;

        // Score candidate videos: strongly prefer official Trailers with 1080p/4K MP4
        let mut best_choice: Option<(i32, String, String, Vec<Value>)> = None;
        for edge in edges {
            let Some(node) = edge.get("node") else { continue };
            let ctype = node
                .pointer("/contentType/displayName/value")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();
            let vname = node
                .pointer("/name/value")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();

            let Some(urls) = node.get("playbackURLs").and_then(|v| v.as_array()) else {
                continue;
            };

            let mut mp4s: Vec<(i32, String, String)> = urls
                .iter()
                .filter_map(|u| {
                    let mime = u.get("videoMimeType").and_then(|v| v.as_str()).unwrap_or("");
                    if !mime.eq_ignore_ascii_case("MP4") {
                        return None;
                    }
                    let url = u.get("url").and_then(|v| v.as_str())?.to_string();
                    let label = u
                        .pointer("/displayName/value")
                        .and_then(|v| v.as_str())
                        .unwrap_or("HD")
                        .to_string();
                    let q_score = quality_rank(&label);
                    Some((q_score, label, url))
                })
                .collect();

            if mp4s.is_empty() {
                continue;
            }
            mp4s.sort_by(|a, b| b.0.cmp(&a.0));
            let (q_score, q_label, best_url) = mp4s.remove(0);

            let mut score = q_score;
            if ctype.contains("trailer") {
                score += 5000;
            } else if ctype.contains("teaser") {
                score += 3500;
            } else if ctype.contains("clip") {
                score += 1000;
            }
            if vname.contains("official trailer") || vname.contains("final trailer") {
                score += 800;
            } else if vname.contains("trailer") {
                score += 400;
            }

            let tracks = node
                .get("timedTextTracks")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();

            if best_choice.as_ref().map(|b| score > b.0).unwrap_or(true) {
                best_choice = Some((score, q_label, best_url, tracks));
            }
        }

        let (_, quality, video_url, tracks) = best_choice.ok_or_else(|| "IMDb MP4 bulunamadı".to_string())?;

        // Optional synced captions from IMDb timedTextTracks (prefer TR, else translate EN -> TR!)
        let mut cues: Vec<SubCue> = Vec::new();
        if with_subs && !tracks.is_empty() {
            let tr_track = tracks.iter().find(|t| {
                t.get("language")
                    .and_then(|v| v.as_str())
                    .map(|l| l.to_lowercase().starts_with("tr"))
                    .unwrap_or(false)
            });
            let en_track = tracks.iter().find(|t| {
                t.get("language")
                    .and_then(|v| v.as_str())
                    .map(|l| l.to_lowercase().starts_with("en"))
                    .unwrap_or(false)
            });
            if let Some(t) = tr_track {
                if let Some(u) = t.get("url").and_then(|v| v.as_str()) {
                    if let Ok(parsed) = subtitles::download_and_parse(&self.http, u, true).await {
                        cues = parsed;
                    }
                }
            } else if let Some(t) = en_track {
                if let Some(u) = t.get("url").and_then(|v| v.as_str()) {
                    if let Ok(mut parsed) = subtitles::download_and_parse(&self.http, u, true).await {
                        // Translate trailer dialogue batch to Turkish via Rust engine!
                        for c in parsed.iter_mut().take(45) {
                            if let Ok(tr) = subtitles::translate_en_to_tr(&self.http, &c.raw_text).await {
                                if !tr.trim().is_empty() {
                                    c.raw_text = tr.clone();
                                    c.html = tr;
                                }
                            }
                        }
                        cues = parsed;
                    }
                }
            }
        }

        Ok(ResolvedRawTrailer {
            is_direct_muxed: true,
            video_url,
            video_mime: "video/mp4".to_string(),
            video_len: 0,
            audio_url: None,
            audio_mime: "audio/mp4".to_string(),
            audio_len: 0,
            user_agent: BROWSER_UA.to_string(),
            quality,
            source_label: "IMDb Master MP4".to_string(),
            cues,
            fetched_at: Instant::now(),
        })
    }

    async fn fetch_from_innertube(&self, yt_id: &str) -> Result<ResolvedRawTrailer, String> {
        let clients = [
            (
                "3",
                "20.10.38",
                ANDROID_UA,
                json!({
                    "clientName": "ANDROID",
                    "clientVersion": "20.10.38",
                    "osName": "Android",
                    "osVersion": "14",
                    "androidSdkVersion": 34,
                    "hl": "tr",
                    "gl": "TR"
                }),
            ),
            (
                "5",
                "20.10.4",
                IOS_UA,
                json!({
                    "clientName": "IOS",
                    "clientVersion": "20.10.4",
                    "deviceMake": "Apple",
                    "deviceModel": "iPhone16,2",
                    "osName": "iPhone",
                    "osVersion": "18.3.2.22D82",
                    "hl": "tr",
                    "gl": "TR"
                }),
            ),
        ];

        for (cid, cver, ua, client_ctx) in clients {
            let body = json!({
                "videoId": yt_id,
                "context": { "client": client_ctx },
                "contentCheckOk": true,
                "racyCheckOk": true
            });
            let Ok(resp) = self
                .http
                .post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
                .header("Content-Type", "application/json")
                .header("User-Agent", ua)
                .header("X-YouTube-Client-Name", cid)
                .header("X-YouTube-Client-Version", cver)
                .json(&body)
                .timeout(Duration::from_secs(5))
                .send()
                .await
            else {
                continue;
            };
            let Ok(val) = resp.json::<Value>().await else {
                continue;
            };

            if val.pointer("/playabilityStatus/status").and_then(|v| v.as_str()) != Some("OK") {
                continue;
            }

            let adaptive = val
                .pointer("/streamingData/adaptiveFormats")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();

            let mut vids: Vec<&Value> = adaptive
                .iter()
                .filter(|f| {
                    let has_url = f.get("url").and_then(|v| v.as_str()).is_some();
                    let mime = f.get("mimeType").and_then(|v| v.as_str()).unwrap_or("");
                    has_url && (mime.starts_with("video/mp4") || mime.starts_with("video/webm"))
                })
                .collect();

            vids.sort_by(|a, b| {
                let ha = a.get("height").and_then(|v| v.as_u64()).unwrap_or(0);
                let hb = b.get("height").and_then(|v| v.as_u64()).unwrap_or(0);
                let ma = a.get("mimeType").and_then(|v| v.as_str()).unwrap_or("");
                let mb = b.get("mimeType").and_then(|v| v.as_str()).unwrap_or("");
                let pa = if ma.contains("avc1") { 2 } else if ma.contains("vp9") { 1 } else { 0 };
                let pb = if mb.contains("avc1") { 2 } else if mb.contains("vp9") { 1 } else { 0 };
                hb.cmp(&ha).then_with(|| pb.cmp(&pa))
            });

            let Some(best_vid) = vids.first() else { continue };
            let video_url = best_vid.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let video_mime = best_vid
                .get("mimeType")
                .and_then(|v| v.as_str())
                .unwrap_or("video/mp4")
                .split(';')
                .next()
                .unwrap_or("video/mp4")
                .to_string();
            let video_len = best_vid
                .get("contentLength")
                .and_then(|v| v.as_str().and_then(|s| s.parse::<u64>().ok()).or_else(|| v.as_u64()))
                .unwrap_or(0);
            let quality = best_vid
                .get("qualityLabel")
                .and_then(|v| v.as_str())
                .unwrap_or("1080p")
                .to_string();

            let mut auds: Vec<&Value> = adaptive
                .iter()
                .filter(|f| {
                    let has_url = f.get("url").and_then(|v| v.as_str()).is_some();
                    let mime = f.get("mimeType").and_then(|v| v.as_str()).unwrap_or("");
                    has_url && mime.starts_with("audio/mp4")
                })
                .collect();
            auds.sort_by(|a, b| {
                let ba = a.get("bitrate").and_then(|v| v.as_u64()).unwrap_or(0);
                let bb = b.get("bitrate").and_then(|v| v.as_u64()).unwrap_or(0);
                bb.cmp(&ba)
            });

            let (audio_url, audio_mime, audio_len) = if let Some(a) = auds.first() {
                (
                    a.get("url").and_then(|v| v.as_str()).map(|s| s.to_string()),
                    "audio/mp4".to_string(),
                    a.get("contentLength")
                        .and_then(|v| v.as_str().and_then(|s| s.parse::<u64>().ok()).or_else(|| v.as_u64()))
                        .unwrap_or(0),
                )
            } else {
                (None, "audio/mp4".to_string(), 0)
            };

            return Ok(ResolvedRawTrailer {
                is_direct_muxed: false,
                video_url,
                video_mime,
                video_len,
                audio_url,
                audio_mime,
                audio_len,
                user_agent: ua.to_string(),
                quality,
                source_label: "Native Stream".to_string(),
                cues: Vec::new(),
                fetched_at: Instant::now(),
            });
        }

        Err("Fragman çözümlenemedi".to_string())
    }
}

fn quality_rank(label: &str) -> i32 {
    let low = label.to_lowercase();
    if low.contains("2160") || low.contains("4k") {
        2160
    } else if low.contains("1440") {
        1440
    } else if low.contains("1080") {
        1080
    } else if low.contains("720") {
        720
    } else if low.contains("480") {
        480
    } else if low.contains("sd") {
        360
    } else {
        240
    }
}

fn parse_range_start_end(hdr: Option<&str>, total_len: u64) -> (u64, u64) {
    let chunk_cap: u64 = 524_288; // 512 KB bounded chunks required by YouTube CDN
    let mut start: u64 = 0;
    let mut req_end: Option<u64> = None;

    if let Some(h) = hdr {
        if let Some(spec) = h.strip_prefix("bytes=") {
            let first = spec.split(',').next().unwrap_or("");
            if let Some((a, b)) = first.split_once('-') {
                if let Ok(s) = a.trim().parse::<u64>() {
                    start = s;
                }
                if !b.trim().is_empty() {
                    if let Ok(e) = b.trim().parse::<u64>() {
                        req_end = Some(e);
                    }
                }
            }
        }
    }

    let max_end = if total_len > 1 { total_len - 1 } else { start + chunk_cap - 1 };
    let end = req_end
        .unwrap_or(start + chunk_cap - 1)
        .min(start + chunk_cap - 1)
        .min(max_end);
    (start, end.max(start))
}

async fn handle_proxy_conn(mut socket: tokio::net::TcpStream, engine: Arc<TrailerEngine>) -> Result<(), String> {
    let mut reader = BufReader::new(&mut socket);
    let mut req_line = String::new();
    if reader.read_line(&mut req_line).await.unwrap_or(0) == 0 {
        return Ok(());
    }
    let parts: Vec<&str> = req_line.split_whitespace().collect();
    if parts.len() < 2 {
        return Ok(());
    }
    let method = parts[0];
    let path = parts[1].split('?').next().unwrap_or("");

    let mut range_hdr: Option<String> = None;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).await.unwrap_or(0);
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("range") {
                range_hdr = Some(v.trim().to_string());
            }
        }
    }

    if method == "OPTIONS" {
        let resp = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Range\r\nConnection: close\r\n\r\n";
        let _ = socket.write_all(resp.as_bytes()).await;
        return Ok(());
    }

    let segs: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    if segs.len() != 3 || segs[0] != "trailer" {
        let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n").await;
        return Ok(());
    }
    let cache_key = urlencoding::decode(segs[1]).unwrap_or_default().to_string();
    let kind = segs[2];

    let Some(raw) = engine.get_cached(&cache_key) else {
        let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n").await;
        return Ok(());
    };

    let (target_url, default_mime, total_len) = match kind {
        "video" => (raw.video_url.as_str(), raw.video_mime.as_str(), raw.video_len),
        "audio" => match raw.audio_url.as_deref() {
            Some(u) => (u, raw.audio_mime.as_str(), raw.audio_len),
            None => {
                let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n").await;
                return Ok(());
            }
        },
        _ => {
            let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n").await;
            return Ok(());
        }
    };

    let (start, end) = parse_range_start_end(range_hdr.as_deref(), total_len);
    let bounded_rng = format!("bytes={start}-{end}");

    let Ok(mut upstream) = engine
        .http
        .get(target_url)
        .header("User-Agent", &raw.user_agent)
        .header("Range", &bounded_rng)
        .timeout(Duration::from_secs(30))
        .send()
        .await
    else {
        let _ = socket.write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n").await;
        return Ok(());
    };

    let status_code = upstream.status().as_u16();
    let reason = upstream.status().canonical_reason().unwrap_or("Partial Content");
    let content_type = upstream
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or(default_mime);

    let mut hdrs = format!(
        "HTTP/1.1 {status_code} {reason}\r\nContent-Type: {content_type}\r\nAccess-Control-Allow-Origin: *\r\nAccept-Ranges: bytes\r\nConnection: close\r\n"
    );
    if let Some(cl) = upstream.headers().get("content-length").and_then(|v| v.to_str().ok()) {
        hdrs.push_str(&format!("Content-Length: {cl}\r\n"));
    }
    if let Some(cr) = upstream.headers().get("content-range").and_then(|v| v.to_str().ok()) {
        hdrs.push_str(&format!("Content-Range: {cr}\r\n"));
    }
    hdrs.push_str("\r\n");

    if socket.write_all(hdrs.as_bytes()).await.is_err() {
        return Ok(());
    }
    if method == "HEAD" {
        return Ok(());
    }
    while let Ok(Some(chunk)) = upstream.chunk().await {
        if socket.write_all(&chunk).await.is_err() {
            break;
        }
    }
    Ok(())
}
