use librqbit::{AddTorrent, AddTorrentOptions, ManagedTorrent, Session, SessionOptions};
type TorrentHandle = Arc<ManagedTorrent>;
use std::collections::HashMap;
use std::io::SeekFrom;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncSeekExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::OnceCell;

const DEFAULT_TRACKERS: &[&str] = &[
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://open.stealth.si:80/announce",
    "udp://tracker.torrent.eu.org:451/announce",
    "udp://exodus.desync.com:6969/announce",
    "udp://open.demonii.com:1337/announce",
    "udp://tracker.openbittorrent.com:6969/announce",
];

/// 100% Pure-Rust BitTorrent-to-HTTP Range streaming engine powered by `librqbit` (Apache-2.0).
/// Zero Node.js, zero external processes — starts lazily only when a P2P magnet/infoHash is played.
pub struct P2pServerBridge {
    session: OnceCell<Arc<Session>>,
    http_port: Arc<AtomicU16>,
    handles: Arc<Mutex<HashMap<String, TorrentHandle>>>,
}

impl P2pServerBridge {
    pub fn new() -> Self {
        Self {
            session: OnceCell::new(),
            http_port: Arc::new(AtomicU16::new(0)),
            handles: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn cache_dir() -> PathBuf {
        let dir = dirs::data_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("crimson-cinema")
            .join("p2p-cache");
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    pub fn is_online_sync(&self) -> bool {
        self.http_port.load(Ordering::Relaxed) != 0 && self.session.initialized()
    }

    pub fn port(&self) -> u16 {
        self.http_port.load(Ordering::Relaxed)
    }

    /// Lazily initializes the embedded pure-Rust `librqbit` session and local HTTP Range server.
    pub async fn ensure_running(&self) -> Result<bool, String> {
        if self.is_online_sync() {
            return Ok(true);
        }

        let _ = self
            .session
            .get_or_try_init(|| async {
                let dir = Self::cache_dir();
                let opts = SessionOptions {
                    persistence: None,
                    ..Default::default()
                };
                let sess = Session::new_with_opts(dir, opts)
                    .await
                    .map_err(|e| format!("Rust P2P oturumu başlatılamadı: {e:#}"))?;

                let listener = match TcpListener::bind("127.0.0.1:11470").await {
                    Ok(l) => l,
                    Err(_) => TcpListener::bind("127.0.0.1:0")
                        .await
                        .map_err(|e| format!("P2P HTTP portu açılamadı: {e}"))?,
                };
                let bound_port = listener
                    .local_addr()
                    .map_err(|e| e.to_string())?
                    .port();
                self.http_port.store(bound_port, Ordering::Relaxed);

                let handles_c = Arc::clone(&self.handles);
                tokio::spawn(async move {
                    serve_p2p_http(listener, handles_c).await;
                });

                Ok::<Arc<Session>, String>(sess)
            })
            .await?;

        Ok(true)
    }

    /// Adds/reuses the torrent for `info_hash` in pure Rust and returns a direct HTTP Range URL for `libmpv`.
    pub async fn resolve_stream_url(
        &self,
        info_hash: &str,
        file_idx: Option<i64>,
    ) -> Result<String, String> {
        self.ensure_running().await?;
        let sess = self
            .session
            .get()
            .ok_or_else(|| "Rust P2P motoru hazır değil".to_string())?;

        let clean_hash = info_hash.trim().to_lowercase();
        if clean_hash.len() < 32 {
            return Err("Geçersiz torrent infoHash".to_string());
        }

        let handle = {
            let existing = self
                .handles
                .lock()
                .ok()
                .and_then(|g| g.get(&clean_hash).cloned());
            if let Some(h) = existing {
                h
            } else {
                let magnet = build_magnet_uri(&clean_hash);
                let add_opts = AddTorrentOptions {
                    overwrite: true,
                    ..Default::default()
                };
                let resp = sess
                    .add_torrent(AddTorrent::from_url(&magnet), Some(add_opts))
                    .await
                    .map_err(|e| format!("Torrent eklenemedi: {e:#}"))?;
                let h = resp
                    .into_handle()
                    .ok_or_else(|| "Torrent tanıtıcısı alınamadı".to_string())?;
                tokio::time::timeout(Duration::from_secs(28), h.wait_until_initialized())
                    .await
                    .map_err(|_| "Torrent metadata zaman aşımına uğradı (yeterli peer yok)".to_string())?
                    .map_err(|e| format!("Torrent metadata alınamadı: {e:#}"))?;

                if let Ok(mut g) = self.handles.lock() {
                    g.insert(clean_hash.clone(), h.clone());
                }
                h
            }
        };

        let chosen_idx = select_video_file_index(&handle, file_idx)?;
        let port = self.http_port.load(Ordering::Relaxed);
        Ok(format!("http://127.0.0.1:{port}/stream/{clean_hash}/{chosen_idx}"))
    }

    pub fn shutdown(&self) {
        if let Some(sess) = self.session.get() {
            let sess_c = Arc::clone(sess);
            if let Ok(rt) = tokio::runtime::Handle::try_current() {
                rt.spawn(async move {
                    sess_c.stop().await;
                });
            }
        }
    }
}

pub fn build_magnet_uri(info_hash: &str) -> String {
    let mut uri = format!("magnet:?xt=urn:btih:{}", info_hash.trim());
    for tr in DEFAULT_TRACKERS {
        uri.push_str("&tr=");
        uri.push_str(&urlencoding::encode(tr));
    }
    uri
}

fn is_video_ext(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.ends_with(".mkv")
        || lower.ends_with(".mp4")
        || lower.ends_with(".webm")
        || lower.ends_with(".avi")
        || lower.ends_with(".mov")
        || lower.ends_with(".m4v")
        || lower.ends_with(".ts")
}

fn mime_for_filename(name: &str) -> &'static str {
    let lower = name.to_lowercase();
    if lower.ends_with(".mp4") || lower.ends_with(".m4v") {
        "video/mp4"
    } else if lower.ends_with(".webm") {
        "video/webm"
    } else if lower.ends_with(".mkv") {
        "video/x-matroska"
    } else if lower.ends_with(".avi") {
        "video/x-msvideo"
    } else {
        "application/octet-stream"
    }
}

fn select_video_file_index(
    handle: &TorrentHandle,
    preferred: Option<i64>,
) -> Result<usize, String> {
    handle
        .with_metadata(|meta| {
            let count = meta.file_infos.len();
            if count == 0 {
                return Err("Torrent içinde dosya bulunamadı".to_string());
            }
            if let Some(p) = preferred {
                if p >= 0 && (p as usize) < count {
                    return Ok(p as usize);
                }
            }
            // Pick largest video file (fallback to largest file overall)
            let mut best_video: Option<(usize, u64)> = None;
            let mut best_any: (usize, u64) = (0, 0);
            for (idx, fi) in meta.file_infos.iter().enumerate() {
                let len = fi.len;
                if len > best_any.1 {
                    best_any = (idx, len);
                }
                let fname = fi.relative_filename.to_string_lossy();
                if is_video_ext(&fname) && best_video.map(|(_, l)| len > l).unwrap_or(true) {
                    best_video = Some((idx, len));
                }
            }
            Ok(best_video.map(|(i, _)| i).unwrap_or(best_any.0))
        })
        .map_err(|e| format!("Torrent dosya listesi okunamadı: {e:#}"))?
}

/// Parses an HTTP `Range: bytes=START-END` header against `total_len`.
pub fn parse_byte_range(header: &str, total_len: u64) -> Option<(u64, u64)> {
    if total_len == 0 {
        return None;
    }
    let spec = header.trim().strip_prefix("bytes=")?;
    let first_range = spec.split(',').next()?.trim();
    let (s_part, e_part) = first_range.split_once('-')?;
    if s_part.is_empty() {
        // Suffix range: bytes=-500
        let suffix: u64 = e_part.parse().ok()?;
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }
    let start: u64 = s_part.parse().ok()?;
    if start >= total_len {
        return None;
    }
    let end = if e_part.is_empty() {
        total_len - 1
    } else {
        e_part.parse::<u64>().ok()?.min(total_len - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

async fn serve_p2p_http(
    listener: TcpListener,
    handles: Arc<Mutex<HashMap<String, TorrentHandle>>>,
) {
    loop {
        let Ok((socket, _)) = listener.accept().await else { continue };
        let handles_c = Arc::clone(&handles);
        tokio::spawn(async move {
            let _ = handle_http_conn(socket, handles_c).await;
        });
    }
}

async fn handle_http_conn(
    socket: TcpStream,
    handles: Arc<Mutex<HashMap<String, TorrentHandle>>>,
) -> std::io::Result<()> {
    let mut reader = BufReader::new(socket);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).await? == 0 {
        return Ok(());
    }
    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        return Ok(());
    }
    let method = parts[0];
    let path = parts[1].split('?').next().unwrap_or(parts[1]);

    let mut range_hdr: Option<String> = None;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).await?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("range") {
                range_hdr = Some(v.trim().to_string());
            }
        }
    }

    let mut socket = reader.into_inner();

    if path == "/health" || path == "/settings" {
        let body = r#"{"ok":true,"engine":"crimson-rust-p2p","poweredBy":"librqbit"}"#;
        let hdr = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        socket.write_all(hdr.as_bytes()).await?;
        return Ok(());
    }

    // Routes: /stream/{hash}/{idx} or /{hash}/{idx}
    let segs: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    let (hash_raw, idx_raw) = match segs.as_slice() {
        ["stream", h, i] => (*h, *i),
        [h, i] => (*h, *i),
        _ => {
            socket
                .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await?;
            return Ok(());
        }
    };

    let file_id: usize = idx_raw.parse().unwrap_or(0);
    let handle = handles
        .lock()
        .ok()
        .and_then(|g| g.get(&hash_raw.to_lowercase()).cloned());

    let Some(handle) = handle else {
        socket
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    };

    let mime = handle
        .with_metadata(|m| {
            m.file_infos
                .get(file_id)
                .map(|fi| mime_for_filename(&fi.relative_filename.to_string_lossy()))
                .unwrap_or("application/octet-stream")
        })
        .unwrap_or("application/octet-stream");

    let Ok(mut stream) = handle.stream(file_id).await else {
        socket
            .write_all(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    };
    let total_len = stream.len();

    let (status_line, start, end, content_range_hdr) = if let Some(ref rh) = range_hdr {
        if let Some((s, e)) = parse_byte_range(rh, total_len) {
            (
                "HTTP/1.1 206 Partial Content",
                s,
                e,
                format!("Content-Range: bytes {s}-{e}/{total_len}\r\n"),
            )
        } else {
            let hdr = format!(
                "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total_len}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
            socket.write_all(hdr.as_bytes()).await?;
            return Ok(());
        }
    } else {
        (
            "HTTP/1.1 200 OK",
            0,
            total_len.saturating_sub(1),
            String::new(),
        )
    };

    let content_len = if total_len == 0 { 0 } else { end - start + 1 };
    let resp_hdr = format!(
        "{status_line}\r\nContent-Type: {mime}\r\nAccept-Ranges: bytes\r\n{content_range_hdr}Content-Length: {content_len}\r\nConnection: close\r\n\r\n"
    );
    socket.write_all(resp_hdr.as_bytes()).await?;

    if method.eq_ignore_ascii_case("HEAD") || content_len == 0 {
        return Ok(());
    }

    if start > 0 {
        stream.seek(SeekFrom::Start(start)).await?;
    }
    let mut limited = stream.take(content_len);
    let _ = tokio::io::copy(&mut limited, &mut socket).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_byte_range_and_magnet_uri() {
        assert_eq!(parse_byte_range("bytes=0-1023", 5000), Some((0, 1023)));
        assert_eq!(parse_byte_range("bytes=1000-", 5000), Some((1000, 4999)));
        assert_eq!(parse_byte_range("bytes=-500", 5000), Some((4500, 4999)));
        assert_eq!(parse_byte_range("bytes=6000-7000", 5000), None);

        let mag = build_magnet_uri("0123456789abcdef0123456789abcdef01234567");
        assert!(mag.starts_with("magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567"));
        assert!(mag.contains("tracker.opentrackr.org"));
    }
}
