use crate::subtitles::SubCue;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MovieHashInfo {
    pub hash: String,
    pub byte_size: u64,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncResult {
    pub offset_b: f64,
    pub fps_scale_a: f64,
    pub confidence: f64,
    pub method: String,
    pub elapsed_ms: u64,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PiecewiseSyncResult {
    pub adjusted_cues: Vec<SubCue>,
    pub acts_aligned: usize,
    pub max_act_drift_sec: f64,
    pub base_offset: f64,
    pub base_fps_scale: f64,
    pub elapsed_ms: u64,
    pub detail: String,
}

/* =========================================================================
   PHASE 1: HTTP RANGE 64-BIT OPENSUBTITLES MOVIEHASH (~80 ms, 128 KB ONLY)
   ========================================================================= */

/// Pure Rust OpenSubtitles 64-bit little-endian hash over first 64KB + last 64KB + file size.
pub fn compute_hash_from_chunks(file_size: u64, head_64k: &[u8], tail_64k: &[u8]) -> String {
    let mut hash: u64 = file_size;
    for chunk in head_64k.chunks_exact(8) {
        let word = u64::from_le_bytes(chunk.try_into().unwrap());
        hash = hash.wrapping_add(word);
    }
    for chunk in tail_64k.chunks_exact(8) {
        let word = u64::from_le_bytes(chunk.try_into().unwrap());
        hash = hash.wrapping_add(word);
    }
    format!("{hash:016x}")
}

fn parse_total_size_from_content_range(header_val: &str) -> Option<u64> {
    // e.g. "bytes 0-65535/54829103412"
    let slash = header_val.split('/').nth(1)?.trim();
    slash.parse::<u64>().ok()
}

/// Computes 64-bit OpenSubtitles moviehash directly from a local file path in <1 ms!
pub fn compute_local_moviehash(file_path: &str) -> Result<MovieHashInfo, String> {
    use std::io::{Read, Seek, SeekFrom};
    let t0 = Instant::now();
    const CHUNK: u64 = 65536;
    let mut f = std::fs::File::open(file_path).map_err(|e| format!("Yerel dosya açılamadı: {e}"))?;
    let total_size = f.metadata().map_err(|e| e.to_string())?.len();
    if total_size < CHUNK * 2 {
        return Err("Dosya hash için çok küçük".to_string());
    }
    let mut head = vec![0u8; CHUNK as usize];
    let mut tail = vec![0u8; CHUNK as usize];
    f.read_exact(&mut head).map_err(|e| e.to_string())?;
    f.seek(SeekFrom::Start(total_size - CHUNK)).map_err(|e| e.to_string())?;
    f.read_exact(&mut tail).map_err(|e| e.to_string())?;
    let hash = compute_hash_from_chunks(total_size, &head, &tail);
    Ok(MovieHashInfo {
        hash,
        byte_size: total_size,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    })
}

/// Fetches ONLY 128 KB (first 64KB + last 64KB) of a remote 4K HTTP stream OR reads local disk file.
pub async fn compute_remote_moviehash(client: &Client, url: &str) -> Result<MovieHashInfo, String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        if std::path::Path::new(url).exists() {
            return compute_local_moviehash(url);
        }
        return Err("Geçerli HTTP akışı veya yerel dosya yolu değil".to_string());
    }
    let t0 = Instant::now();
    const CHUNK: u64 = 65536;

    // 1. Single GET Range: bytes=0-65535 returns BOTH first 64KB and exact Content-Range total size!
    let r1 = client
        .get(url)
        .header("Range", format!("bytes=0-{}", CHUNK - 1))
        .timeout(Duration::from_millis(3200))
        .send()
        .await
        .map_err(|e| format!("Range başlangıç isteği başarısız: {e}"))?;

    if !r1.status().is_success() {
        return Err(format!("Sunucu Range desteklemedi: HTTP {}", r1.status()));
    }

    let total_size = r1
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_total_size_from_content_range)
        .or_else(|| {
            if r1.status().as_u16() == 200 {
                r1.headers()
                    .get("content-length")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.parse::<u64>().ok())
            } else {
                None
            }
        })
        .ok_or_else(|| "Dosya boyutu (Content-Range) alınamadı".to_string())?;

    if total_size < CHUNK * 2 {
        return Err("Dosya hash için çok küçük".to_string());
    }

    let head_bytes = r1
        .bytes()
        .await
        .map_err(|e| format!("İlk 64KB okunamadı: {e}"))?;
    if head_bytes.len() < CHUNK as usize {
        return Err("Eksik başlangıç 64KB".to_string());
    }

    // 2. Fetch last 64KB
    let tail_start = total_size - CHUNK;
    let r2 = client
        .get(url)
        .header("Range", format!("bytes={tail_start}-{}", total_size - 1))
        .timeout(Duration::from_millis(3200))
        .send()
        .await
        .map_err(|e| format!("Range son 64KB isteği başarısız: {e}"))?;

    if !r2.status().is_success() {
        return Err(format!("Son 64KB alınamadı: HTTP {}", r2.status()));
    }
    let tail_bytes = r2
        .bytes()
        .await
        .map_err(|e| format!("Son 64KB okunamadı: {e}"))?;
    if tail_bytes.len() < CHUNK as usize {
        return Err("Eksik son 64KB".to_string());
    }

    let hash = compute_hash_from_chunks(total_size, &head_bytes[..CHUNK as usize], &tail_bytes[..CHUNK as usize]);
    Ok(MovieHashInfo {
        hash,
        byte_size: total_size,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    })
}

/* =========================================================================
   PHASE 3A: PURE RUST REFERENCE SUBTITLE RHYTHM ALIGNMENT (< 15 ms!)
   Solves BOTH offset (b) AND FPS drift ratio (a):  t_video = a * t_sub + b
   ========================================================================= */

const CANONICAL_FPS_RATIOS: &[(f64, &str)] = &[
    (1.0, "1:1 (Aynı FPS)"),
    (23.976023976 / 25.0, "25 → 23.976 fps"),
    (25.0 / 23.976023976, "23.976 → 25 fps"),
    (23.976023976 / 24.0, "24 → 23.976 fps"),
    (24.0 / 23.976023976, "23.976 → 24 fps"),
    (24.0 / 25.0, "25 → 24 fps"),
    (25.0 / 24.0, "24 → 25 fps"),
];

fn rasterize_cues(cues: &[SubCue], scale: f64, dt: f64, num_bins: usize, start_sec: f64) -> Vec<f32> {
    let mut grid = vec![0.0f32; num_bins];
    for c in cues {
        let s = c.start * scale;
        let e = c.end * scale;
        if e < start_sec || s > start_sec + (num_bins as f64) * dt {
            continue;
        }
        let i0 = (((s - start_sec) / dt).floor() as isize).clamp(0, num_bins as isize - 1) as usize;
        let i1 = (((e - start_sec) / dt).ceil() as isize).clamp(0, num_bins as isize) as usize;
        for v in &mut grid[i0..i1] {
            *v = 1.0;
        }
    }
    // Zero-mean normalize so dialogue density does not bias cross-correlation
    let mean: f32 = grid.iter().sum::<f32>() / (num_bins.max(1) as f32);
    for v in &mut grid {
        *v -= mean;
    }
    grid
}

fn cross_correlate_best_lag(
    target: &[f32],
    source: &[f32],
    max_lag_bins: isize,
    step: usize,
) -> (isize, f64, f64) {
    let n = target.len().min(source.len()) as isize;
    if n < 20 {
        return (0, 0.0, 0.0);
    }
    let mut best_lag = 0isize;
    let mut best_val = f64::NEG_INFINITY;
    let mut sum = 0.0f64;
    let mut sum_sq = 0.0f64;
    let mut count = 0usize;

    let mut lag = -max_lag_bins;
    while lag <= max_lag_bins {
        // target[t] correlates with source[t - lag] -> positive lag means source needs +lag shift!
        let t_start = lag.max(0) as usize;
        let t_end = (n + lag).min(n).max(0) as usize;
        if t_end > t_start + 10 {
            let mut dot = 0.0f64;
            let mut norm_t = 0.0f64;
            let mut norm_s = 0.0f64;
            let shift = lag;
            for t in t_start..t_end {
                let tv = target[t] as f64;
                let sv = source[(t as isize - shift) as usize] as f64;
                dot += tv * sv;
                norm_t += tv * tv;
                norm_s += sv * sv;
            }
            let denom = (norm_t * norm_s).sqrt().max(1e-6);
            let corr = dot / denom;
            sum += corr;
            sum_sq += corr * corr;
            count += 1;
            if corr > best_val {
                best_val = corr;
                best_lag = lag;
            }
        }
        lag += step as isize;
    }

    let mean = if count > 0 { sum / count as f64 } else { 0.0 };
    let var = if count > 1 {
        (sum_sq / count as f64 - mean * mean).max(1e-9)
    } else {
        1.0
    };
    let z_score = (best_val - mean) / var.sqrt();
    (best_lag, best_val, z_score)
}

/// Aligns `sub_cues` (e.g. Turkish) to `ref_cues` (e.g. 4K hash-matched English) in < 15 ms!
/// Automatically discovers BOTH exact offset (b) AND FPS stretch ratio (a).
pub fn align_sub_to_reference(sub_cues: &[SubCue], ref_cues: &[SubCue]) -> Result<SyncResult, String> {
    if sub_cues.len() < 10 || ref_cues.len() < 10 {
        return Err("Hizalama için yeterli replik bulunamadı".to_string());
    }
    let t0 = Instant::now();

    let max_t = ref_cues
        .last()
        .map(|c| c.end)
        .unwrap_or(3600.0)
        .min(7200.0)
        .max(600.0);

    // Coarse pass: 100ms grid across full timeline up to ±180s
    let coarse_dt = 0.1;
    let coarse_bins = ((max_t / coarse_dt).ceil() as usize).min(72000);
    let max_lag_coarse = (180.0 / coarse_dt) as isize;
    let ref_coarse = rasterize_cues(ref_cues, 1.0, coarse_dt, coarse_bins, 0.0);

    let mut best_ratio = 1.0;
    let mut best_ratio_lbl = "1:1 (Aynı FPS)";
    let mut best_offset_coarse = 0.0;
    let mut best_corr = f64::NEG_INFINITY;
    let mut best_z = 0.0;

    for &(ratio, lbl) in CANONICAL_FPS_RATIOS {
        let sub_coarse = rasterize_cues(sub_cues, ratio, coarse_dt, coarse_bins, 0.0);
        // Step 2 bins (200ms) for ultra-fast scan
        let (lag_bins, corr, z) = cross_correlate_best_lag(&ref_coarse, &sub_coarse, max_lag_coarse, 2);
        // Slight preference for 1.0x when scores tie within noise
        let adj_corr = if (ratio - 1.0).abs() < 1e-6 { corr + 0.015 } else { corr };
        if adj_corr > best_corr {
            best_corr = adj_corr;
            best_z = z;
            best_ratio = ratio;
            best_ratio_lbl = lbl;
            best_offset_coarse = lag_bins as f64 * coarse_dt;
        }
    }

    // Fine pass: 20ms precision within ±1.5s of the coarse peak!
    let fine_dt = 0.02;
    let fine_window = max_t.min(2400.0); // first 40 minutes at 20ms resolution
    let fine_bins = (fine_window / fine_dt) as usize;
    let ref_fine = rasterize_cues(ref_cues, 1.0, fine_dt, fine_bins, 0.0);
    let shifted_sub: Vec<SubCue> = sub_cues
        .iter()
        .map(|c| SubCue {
            start: c.start * best_ratio + best_offset_coarse,
            end: c.end * best_ratio + best_offset_coarse,
            html: String::new(),
            raw_text: String::new(),
        })
        .collect();
    let sub_fine = rasterize_cues(&shifted_sub, 1.0, fine_dt, fine_bins, 0.0);
    let (fine_lag, fine_corr, fine_z) = cross_correlate_best_lag(&ref_fine, &sub_fine, 75, 1);

    let final_offset = ((best_offset_coarse + fine_lag as f64 * fine_dt) * 100.0).round() / 100.0;
    let peak_z = fine_z.max(best_z);
    let confidence = ((peak_z / 10.0).clamp(0.0, 1.0) * 100.0).round();

    // Confidence guard: never apply a random offset when reference correlation is noise
    if peak_z < 2.2 && fine_corr < 0.14 {
        return Ok(SyncResult {
            offset_b: 0.0,
            fps_scale_a: 1.0,
            confidence,
            method: "Rust Referans Ritim".to_string(),
            elapsed_ms: t0.elapsed().as_millis() as u64,
            detail: "Referans zayıf — orijinal zamanlama korundu (0.00s)".to_string(),
        });
    }

    Ok(SyncResult {
        offset_b: final_offset,
        fps_scale_a: best_ratio,
        confidence,
        method: "Rust Referans Ritim".to_string(),
        elapsed_ms: t0.elapsed().as_millis() as u64,
        detail: format!(
            "{} · Kayma {:+.2}s · Korelasyon {:.0}% (z={:.1})",
            best_ratio_lbl,
            final_offset,
            (fine_corr * 100.0).max(0.0),
            peak_z
        ),
    })
}

/// PHASE 5A: Piecewise Per-Act / Commercial-Break Rust Subtitle Alignment (< 25 ms!)
/// Fixes TV broadcast vs Streaming (e.g. CBS vs AMZN) mid-episode commercial fade drift where
/// each act shifts by an extra 1–4 seconds that a single global offset or FPS ratio cannot solve.
pub fn align_sub_piecewise_acts(
    sub_cues: &[SubCue],
    ref_cues: &[SubCue],
) -> Result<PiecewiseSyncResult, String> {
    let t0 = Instant::now();
    let global = align_sub_to_reference(sub_cues, ref_cues)?;
    let base_a = global.fps_scale_a;
    let base_b = global.offset_b;

    let max_t = ref_cues
        .last()
        .map(|c| c.end)
        .unwrap_or(2700.0)
        .min(7200.0)
        .max(300.0);

    // Globally shifted cues as starting point for local per-act residual estimation
    let base_shifted: Vec<SubCue> = sub_cues
        .iter()
        .map(|c| SubCue {
            start: c.start * base_a + base_b,
            end: c.end * base_a + base_b,
            html: c.html.clone(),
            raw_text: c.raw_text.clone(),
        })
        .collect();

    const ACT_LEN: f64 = 300.0; // 5-minute act windows
    const ACT_STEP: f64 = 240.0; // 4-minute step (60s overlap)
    const DT: f64 = 0.05; // 50ms precision
    let bins = (ACT_LEN / DT) as usize;
    let max_local_lag = (22.0 / DT) as isize; // ±22s local commercial break delta

    let mut anchors: Vec<(f64, f64)> = Vec::new(); // (window_center_sec, residual_delta_sec)
    let mut last_delta = 0.0f64;
    let mut w_start = 0.0f64;
    while w_start < max_t - 60.0 {
        let ref_grid = rasterize_cues(ref_cues, 1.0, DT, bins, w_start);
        let sub_grid = rasterize_cues(&base_shifted, 1.0, DT, bins, w_start);
        let (lag_bins, corr, z) = cross_correlate_best_lag(&ref_grid, &sub_grid, max_local_lag, 1);
        let delta = if z >= 2.1 && corr >= 0.14 {
            let d = (lag_bins as f64 * DT * 100.0).round() / 100.0;
            last_delta = d;
            d
        } else {
            last_delta
        };
        anchors.push((w_start + ACT_LEN * 0.5, delta));
        w_start += ACT_STEP;
    }

    if anchors.is_empty() {
        anchors.push((max_t * 0.5, 0.0));
    }

    let min_d = anchors.iter().map(|a| a.1).fold(f64::INFINITY, f64::min);
    let max_d = anchors.iter().map(|a| a.1).fold(f64::NEG_INFINITY, f64::max);
    let drift_span = ((max_d - min_d).abs() * 100.0).round() / 100.0;

    let interp_delta = |t: f64| -> f64 {
        if anchors.len() == 1 || t <= anchors[0].0 {
            return anchors[0].1;
        }
        let last = anchors.last().unwrap();
        if t >= last.0 {
            return last.1;
        }
        for w in anchors.windows(2) {
            let (t0, d0) = w[0];
            let (t1, d1) = w[1];
            if t >= t0 && t <= t1 {
                let frac = ((t - t0) / (t1 - t0).max(1.0)).clamp(0.0, 1.0);
                // Smooth step only when delta jumps slightly; keep crisp if act break jump
                return d0 + (d1 - d0) * frac;
            }
        }
        0.0
    };

    let mut adjusted_cues: Vec<SubCue> = base_shifted
        .into_iter()
        .map(|mut c| {
            let mid = (c.start + c.end) * 0.5;
            let d = interp_delta(mid);
            let ns = (c.start + d).max(0.0);
            let ne = (c.end + d).max(ns + 0.2);
            c.start = (ns * 1000.0).round() / 1000.0;
            c.end = (ne * 1000.0).round() / 1000.0;
            c
        })
        .collect();
    adjusted_cues.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));

    let elapsed_ms = t0.elapsed().as_millis() as u64;
    let detail = if drift_span >= 0.4 {
        format!(
            "{} perde hizalandı · Başlangıç {:+.2}s · Reklam kayması {:.2}s giderildi",
            anchors.len(),
            base_b,
            drift_span
        )
    } else {
        format!("{} perde doğrulandı · Kayma {:+.2}s", anchors.len(), base_b)
    };

    Ok(PiecewiseSyncResult {
        adjusted_cues,
        acts_aligned: anchors.len(),
        max_act_drift_sec: drift_span,
        base_offset: base_b,
        base_fps_scale: base_a,
        elapsed_ms,
        detail,
    })
}

/// Extracts an embedded text subtitle track (SRT/ASS/SubRip) from a local or streamed MKV via ffmpeg.
pub async fn extract_mkv_subtitle_cues(
    stream_url: &str,
    sub_stream_index: usize,
    clean_sdh: bool,
) -> Result<Vec<SubCue>, String> {
    let ffmpeg = find_ffmpeg_bin().ok_or_else(|| "MKV altyazı çıkarıcı için ffmpeg.exe bulunamadı".to_string())?;
    let url_owned = stream_url.to_string();

    let raw_srt = tokio::time::timeout(
        Duration::from_secs(16),
        tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
            let mut cmd = Command::new(&ffmpeg);
            cmd.args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                &url_owned,
                "-map",
                &format!("0:s:{sub_stream_index}"),
                "-vn",
                "-an",
                "-f",
                "srt",
                "pipe:1",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

            #[cfg(target_os = "windows")]
            {
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }

            let out = cmd.output().map_err(|e| format!("ffmpeg çalıştırılamadı: {e}"))?;
            if out.stdout.len() < 32 {
                let err = String::from_utf8_lossy(&out.stderr);
                return Err(format!(
                    "Gömülü kanal metin altyazı değil (PGS/VobSub olabilir) veya okunamadı: {}",
                    err.trim()
                ));
            }
            Ok(out.stdout)
        }),
    )
    .await
    .map_err(|_| "MKV altyazı çıkarma zaman aşımına uğradı (dosya çok büyük olabilir — EN sekmesini kullan)".to_string())?
    .map_err(|e| e.to_string())??;

    let text = crate::subtitles::decode_subtitle_bytes(&raw_srt);
    let cues = crate::subtitles::parse_subtitle_text(&text, clean_sdh);
    if cues.is_empty() {
        return Err("MKV içinden geçerli altyazı satırı çıkarılamadı".to_string());
    }
    Ok(cues)
}

/// Saves a lossless MP4 scene clip (stream-copy, 0% quality loss) into Pictures/ZapCine/Clips/.
pub async fn save_lossless_clip(
    stream_url: &str,
    current_sec: f64,
    clip_secs: f64,
    title_hint: &str,
) -> Result<String, String> {
    let ffmpeg = find_ffmpeg_bin().ok_or_else(|| "Klip kesici için ffmpeg.exe bulunamadı".to_string())?;
    let dur = clip_secs.clamp(5.0, 45.0);
    let start = (current_sec - dur).max(0.0);

    let dir = dirs::picture_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("ZapCine")
        .join("Clips");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let clean_title: String = title_hint
        .chars()
        .map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '_' })
        .take(36)
        .collect();
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let out_file = dir.join(format!("{}-{ts}.mp4", clean_title.trim()));
    let out_str = out_file.to_string_lossy().to_string();

    let url_owned = stream_url.to_string();
    let out_owned = out_str.clone();
    tokio::time::timeout(
        Duration::from_secs(20),
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let mut cmd = Command::new(&ffmpeg);
            cmd.args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-ss",
                &format!("{start:.2}"),
                "-i",
                &url_owned,
                "-t",
                &format!("{dur:.2}"),
                "-c",
                "copy",
                "-avoid_negative_ts",
                "make_zero",
                "-movflags",
                "+faststart",
                &out_owned,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

            #[cfg(target_os = "windows")]
            {
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }

            let out = cmd.output().map_err(|e| format!("ffmpeg klip hatası: {e}"))?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr);
                return Err(format!("Klip kaydedilemedi: {}", err.trim()));
            }
            Ok(())
        }),
    )
    .await
    .map_err(|_| "Klip kesme zaman aşımına uğradı".to_string())?
    .map_err(|e| e.to_string())??;

    Ok(out_str)
}

/// Detects pixel-accurate cinema black bars (e.g. 21:9 letterbox) using ffmpeg cropdetect.
pub async fn detect_black_bar_crop(stream_url: &str, current_sec: f64) -> Result<String, String> {
    let ffmpeg = find_ffmpeg_bin().ok_or_else(|| "Otomatik kırpma için ffmpeg.exe bulunamadı".to_string())?;
    let probe_t = if current_sec > 30.0 { current_sec } else { 90.0 };
    let url_owned = stream_url.to_string();

    tokio::time::timeout(
        Duration::from_secs(9),
        tokio::task::spawn_blocking(move || -> Result<String, String> {
            let mut cmd = Command::new(&ffmpeg);
            cmd.args([
                "-hide_banner",
                "-ss",
                &format!("{probe_t:.1}"),
                "-i",
                &url_owned,
                "-vframes",
                "16",
                "-vf",
                "cropdetect=24:2:0",
                "-an",
                "-sn",
                "-f",
                "null",
                "-",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

            #[cfg(target_os = "windows")]
            {
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }

            let out = cmd.output().map_err(|e| e.to_string())?;
            let stderr = String::from_utf8_lossy(&out.stderr);
            let mut last_crop: Option<String> = None;
            for line in stderr.lines() {
                if let Some(pos) = line.find("crop=") {
                    let tok = line[pos..].split_whitespace().next().unwrap_or("");
                    if tok.starts_with("crop=") && tok.matches(':').count() == 3 {
                        last_crop = Some(tok.to_string());
                    }
                }
            }
            last_crop.ok_or_else(|| "Siyah şerit tespit edilemedi (video zaten tam çerçeve olabilir)".to_string())
        }),
    )
    .await
    .map_err(|_| "Kırpma analizi zaman aşımına uğradı".to_string())?
    .map_err(|e| e.to_string())?
}

/* =========================================================================
   PHASE 3B: PURE RUST AUDIO-VAD SPEECH AUTO-SYNC (FROM 4K STREAM AUDIO!)
   ========================================================================= */

fn find_ffmpeg_bin() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("runtime").join("ffmpeg.exe"));
            candidates.push(dir.join("bin").join("ffmpeg.exe"));
            candidates.push(dir.join("ffmpeg.exe"));
        }
    }
    if let Some(roaming) = dirs::data_dir() {
        candidates.push(roaming.join("zapcine").join("runtime").join("ffmpeg.exe"));
        candidates.push(roaming.join("crimson-cinema").join("runtime").join("ffmpeg.exe"));
    }
    candidates.push(PathBuf::from("ffmpeg.exe"));
    candidates.into_iter().find(|p| p.exists())
}

/// Computes a 50Hz (20ms frame) speech-activity vector from 8kHz mono s16le PCM using
/// a 1st-order vocal high-pass filter (rejecting movie bass/explosions) + adaptive noise floor + hangover.
pub fn compute_pcm_vad_50hz(pcm_bytes: &[u8]) -> Vec<f32> {
    const FRAME_SAMPLES: usize = 160; // 20ms @ 8000 Hz
    let num_samples = pcm_bytes.len() / 2;
    let num_frames = num_samples / FRAME_SAMPLES;
    if num_frames < 50 {
        return vec![];
    }

    let mut energies = Vec::with_capacity(num_frames);
    let mut prev_x = 0.0f32;
    let mut prev_y = 0.0f32;

    for f in 0..num_frames {
        let base = f * FRAME_SAMPLES * 2;
        let mut sq_sum = 0.0f32;
        let mut zcr = 0usize;
        for i in 0..FRAME_SAMPLES {
            let idx = base + i * 2;
            let raw = i16::from_le_bytes([pcm_bytes[idx], pcm_bytes[idx + 1]]) as f32 / 32768.0;
            // High-pass filter (~300Hz cutoff at 8kHz) to isolate human voice from sub-bass explosions
            let hp = 0.78 * (prev_y + raw - prev_x);
            if (hp >= 0.0) != (prev_y >= 0.0) {
                zcr += 1;
            }
            prev_x = raw;
            prev_y = hp;
            sq_sum += hp * hp;
        }
        let rms = (sq_sum / FRAME_SAMPLES as f32).sqrt();
        // Speech at 8kHz typically has moderate ZCR (10..85 crossings per 20ms)
        let speech_weight = if (8..=95).contains(&zcr) { 1.0 } else { 0.45 };
        energies.push(rms * speech_weight);
    }

    // Adaptive noise threshold at 45th percentile + margin
    let mut sorted = energies.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let p45 = sorted[(sorted.len() * 45) / 100];
    let p85 = sorted[(sorted.len() * 85) / 100];
    let thresh = (p45 + (p85 - p45) * 0.28).max(0.004);

    // Binary VAD with 240ms (12-frame) hangover smoothing
    let mut vad = vec![0.0f32; num_frames];
    let mut hang = 0usize;
    for i in 0..num_frames {
        if energies[i] > thresh {
            vad[i] = 1.0;
            hang = 12;
        } else if hang > 0 {
            vad[i] = 0.85;
            hang -= 1;
        }
    }

    let mean: f32 = vad.iter().sum::<f32>() / (num_frames as f32);
    for v in &mut vad {
        *v -= mean;
    }
    vad
}

/// Extracts a 180-second 8kHz mono PCM audio slice from the live 4K stream near `center_sec`
/// and correlates spoken voice intervals against `sub_cues` in pure Rust!
pub async fn align_sub_to_stream_audio(
    stream_url: &str,
    sub_cues: &[SubCue],
    current_sec: f64,
    fps_scale: f64,
) -> Result<SyncResult, String> {
    if sub_cues.len() < 8 {
        return Err("Altyazıda yeterli replik yok".to_string());
    }
    let ffmpeg = find_ffmpeg_bin().ok_or_else(|| {
        "Sesten oto-senkron için ffmpeg.exe bulunamadı (Stremio kurulumunda mevcut olmalıdır)".to_string()
    })?;

    let t0 = Instant::now();
    // Pick a dialogue-rich 165s window inside BOTH video and subtitle active dialogue
    // (skips opening studio logos AND missing "Previously on..." recaps!)
    let first_cue_t = sub_cues.first().map(|c| c.start * fps_scale).unwrap_or(0.0);
    let window_start = if current_sec > 75.0 {
        (current_sec - 45.0).max(0.0)
    } else if first_cue_t > 35.0 && first_cue_t < 300.0 {
        (first_cue_t + 8.0).max(45.0)
    } else {
        45.0
    };
    let window_len = 165.0; // 2m45s of 8kHz mono audio = fast seek + ~2.6 MB raw PCM

    let url_owned = stream_url.to_string();
    let pcm_bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let mut cmd = Command::new(&ffmpeg);
        cmd.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-reconnect",
            "1",
            "-reconnect_streamed",
            "1",
            "-ss",
            &format!("{window_start:.1}"),
            "-t",
            &format!("{window_len:.1}"),
            "-i",
            &url_owned,
            "-vn",
            "-sn",
            "-ac",
            "1",
            "-ar",
            "8000",
            "-f",
            "s16le",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let output = cmd
            .output()
            .map_err(|e| format!("ffmpeg çalıştırılamadı: {e}"))?;
        if output.stdout.len() < 8000 * 2 * 15 {
            let err_txt = String::from_utf8_lossy(&output.stderr);
            return Err(format!("4K ses penceresi okunamadı: {}", err_txt.trim()));
        }
        Ok(output.stdout)
    })
    .await
    .map_err(|e| e.to_string())??;

    let vad = compute_pcm_vad_50hz(&pcm_bytes);
    if vad.len() < 200 {
        return Err("Ses akışında yeterli konuşma tespit edilemedi".to_string());
    }

    let dt = 0.02; // 50 Hz
    let sub_grid = rasterize_cues(sub_cues, fps_scale, dt, vad.len(), window_start);

    // Overlap-weighted correlation prevents shrinking-overlap edge spikes (±88s hallucinations on missing recaps!)
    let n = vad.len().min(sub_grid.len()) as isize;
    let eval_lag = |lag: isize| -> (f64, f64) {
        let t_start = lag.max(0) as usize;
        let t_end = (n + lag).min(n).max(0) as usize;
        if t_end <= t_start + 50 {
            return (f64::NEG_INFINITY, f64::NEG_INFINITY);
        }
        let mut dot = 0.0f64;
        let mut nt = 0.0f64;
        let mut ns = 0.0f64;
        for t in t_start..t_end {
            let tv = vad[t] as f64;
            let sv = sub_grid[(t as isize - lag) as usize] as f64;
            dot += tv * sv;
            nt += tv * tv;
            ns += sv * sv;
        }
        let raw_corr = dot / (nt * ns).sqrt().max(1e-6);
        let overlap_ratio = ((t_end - t_start) as f64 / (n.max(1) as f64)).clamp(0.1, 1.0);
        let weighted = raw_corr * overlap_ratio.powf(0.65);
        (weighted, raw_corr)
    };

    // Coarse search ±60s at 60ms steps (handles recaps without extreme edge overlap distortion)
    let max_lag = (60.0 / dt) as isize;
    let mut coarse_lag = 0isize;
    let mut coarse_best = f64::NEG_INFINITY;
    let mut lag = -max_lag;
    while lag <= max_lag {
        let (w_corr, _) = eval_lag(lag);
        if w_corr > coarse_best {
            coarse_best = w_corr;
            coarse_lag = lag;
        }
        lag += 3;
    }

    // Fine scan ±0.6s around coarse_lag at 20ms step
    let mut best_lag = coarse_lag;
    let mut best_weighted = f64::NEG_INFINITY;
    let mut best_corr = f64::NEG_INFINITY;
    for fl in (coarse_lag - 30).max(-max_lag)..=(coarse_lag + 30).min(max_lag) {
        let (w_corr, raw_corr) = eval_lag(fl);
        if w_corr > best_weighted {
            best_weighted = w_corr;
            best_corr = raw_corr;
            best_lag = fl;
        }
    }

    // Zero-lag stability guard: if 0.00s already aligns strongly with spoken voice, do NOT jump away!
    let (zero_weighted, zero_raw) = eval_lag(0);
    if zero_raw >= 0.20 && (best_weighted - zero_weighted) < 0.06 {
        best_lag = 0;
        best_corr = zero_raw;
    }

    let offset_b = ((best_lag as f64 * dt) * 100.0).round() / 100.0;
    let conf = ((best_corr * 220.0).clamp(15.0, 99.0)).round();

    Ok(SyncResult {
        offset_b,
        fps_scale_a: fps_scale,
        confidence: conf,
        method: "Rust 4K Ses (Audio-VAD)".to_string(),
        elapsed_ms: t0.elapsed().as_millis() as u64,
        detail: if best_lag == 0 {
            format!(
                "Altyazı zaten sesle uyumlu (0.00s korundu · Güven %{} · {:.1}s pencere)",
                conf as i32,
                vad.len() as f64 * dt
            )
        } else {
            format!(
                "Ses dalgasından {:+.2}s hizalandı · Güven %{} ({:.1}s pencere)",
                offset_b,
                conf as i32,
                vad.len() as f64 * dt
            )
        },
    })
}

/* =========================================================================
   PHASE 4: 2-POINT LINEAR DRIFT CALIBRATION (t_video = a * t_sub + b)
   ========================================================================= */

pub fn solve_two_point_drift(
    sub_t1: f64,
    video_t1: f64,
    sub_t2: f64,
    video_t2: f64,
) -> Result<SyncResult, String> {
    let dt_sub = sub_t2 - sub_t1;
    let dt_vid = video_t2 - video_t1;
    if dt_sub.abs() < 30.0 || dt_vid.abs() < 30.0 {
        return Err("FPS kayması çözümü için iki nokta arası en az 30 saniye (tercihen 10+ dk) olmalıdır".to_string());
    }
    let mut a = dt_vid / dt_sub;
    if !(0.88..=1.12).contains(&a) {
        return Err("Hesaplanan hız oranı mantıklı aralık dışında; iki noktayı doğru repliklerde işaretle".to_string());
    }

    // Snap to exact canonical FPS ratio if within 0.0008
    let mut snapped_lbl = format!("{a:.5}× (Özel)");
    for &(canon, lbl) in CANONICAL_FPS_RATIOS {
        if (a - canon).abs() < 0.0008 {
            a = canon;
            snapped_lbl = lbl.to_string();
            break;
        }
    }
    let b = ((video_t1 - a * sub_t1) * 100.0).round() / 100.0;

    Ok(SyncResult {
        offset_b: b,
        fps_scale_a: a,
        confidence: 98.0,
        method: "2-Nokta FPS Kalibrasyonu".to_string(),
        elapsed_ms: 0,
        detail: format!("{snapped_lbl} · Başlangıç kayması {b:+.2}s"),
    })
}

/* =========================================================================
   UNIT TESTS (Verified via `cargo test`)
   ========================================================================= */
#[cfg(test)]
mod tests {
    use super::*;

    fn make_dummy_cues(count: usize, scale: f64, shift: f64) -> Vec<SubCue> {
        // Pseudo-random non-periodic speech rhythm so correlation has a unique global peak
        let mut t = 12.0;
        let mut out = Vec::with_capacity(count);
        for i in 0..count {
            let dur = 1.6 + ((i * 37) % 23) as f64 * 0.11;
            let gap = 1.2 + ((i * 53 + 7) % 31) as f64 * 0.25;
            out.push(SubCue {
                start: t * scale + shift,
                end: (t + dur) * scale + shift,
                html: String::new(),
                raw_text: format!("Line {i}"),
            });
            t += dur + gap;
        }
        out
    }

    #[test]
    fn test_opensubtitles_moviehash_math() {
        let mut head = vec![0u8; 65536];
        let mut tail = vec![0u8; 65536];
        head[0..8].copy_from_slice(&1u64.to_le_bytes());
        tail[0..8].copy_from_slice(&2u64.to_le_bytes());
        let h = compute_hash_from_chunks(1000, &head, &tail);
        assert_eq!(h, format!("{:016x}", 1003u64));
    }

    #[test]
    fn test_reference_alignment_offset_and_fps_drift() {
        // Reference is 23.976 fps 4K Remux with +14.60s studio logos
        let ref_cues = make_dummy_cues(180, 1.0, 0.0);
        // Turkish sub was timed for 25.000 fps PAL and shifted -14.60s earlier!
        let pal_ratio = 25.0 / 23.976023976;
        let tr_cues: Vec<SubCue> = ref_cues
            .iter()
            .map(|c| SubCue {
                start: (c.start - 14.60) * pal_ratio,
                end: (c.end - 14.60) * pal_ratio,
                html: String::new(),
                raw_text: c.raw_text.clone(),
            })
            .collect();

        let res = align_sub_to_reference(&tr_cues, &ref_cues).expect("alignment failed");
        assert!(
            (res.fps_scale_a - (23.976023976 / 25.0)).abs() < 0.001,
            "expected 25->23.976 ratio, got {}",
            res.fps_scale_a
        );
        assert!(
            (res.offset_b - 14.60).abs() < 0.15,
            "expected +14.60s offset, got {}",
            res.offset_b
        );
    }

    #[test]
    fn test_two_point_drift_snaps_to_canonical_fps() {
        let ratio = 23.976023976 / 25.0;
        let shift = 5.40;
        let sub1 = 100.0;
        let vid1 = sub1 * ratio + shift;
        let sub2 = 2500.0;
        let vid2 = sub2 * ratio + shift;
        let res = solve_two_point_drift(sub1, vid1, sub2, vid2).unwrap();
        assert!((res.fps_scale_a - ratio).abs() < 1e-6);
        assert!((res.offset_b - shift).abs() < 0.05);
    }

    #[test]
    fn test_piecewise_act_sync_fixes_commercial_drift() {
        // 30-minute show with 3 distinct commercial-break drift shifts: +0.0s, +3.6s, +7.4s
        let ref_cues = make_dummy_cues(340, 1.0, 0.0);
        let tr_cues: Vec<SubCue> = ref_cues
            .iter()
            .map(|c| {
                let extra_shift = if c.start < 500.0 {
                    0.0
                } else if c.start < 1050.0 {
                    3.6
                } else {
                    7.4
                };
                SubCue {
                    start: (c.start - 38.0 - extra_shift).max(0.0),
                    end: (c.end - 38.0 - extra_shift).max(0.5),
                    html: String::new(),
                    raw_text: c.raw_text.clone(),
                }
            })
            .collect();

        let res = align_sub_piecewise_acts(&tr_cues, &ref_cues).expect("piecewise alignment failed");
        assert!(res.acts_aligned >= 4);
        assert!(res.max_act_drift_sec >= 5.0, "should detect multi-second commercial drift, got {}", res.max_act_drift_sec);
        // Check mid-act accuracy in Act 1, Act 2, and Act 3
        let act1_err = (res.adjusted_cues[20].start - ref_cues[20].start).abs();
        let act3_idx = ref_cues.len() - 25;
        let act3_err = (res.adjusted_cues[act3_idx].start - ref_cues[act3_idx].start).abs();
        assert!(act1_err < 0.6, "Act 1 error too high: {act1_err}");
        assert!(act3_err < 0.6, "Act 3 error too high: {act3_err}");
    }

    #[test]
    fn test_recap_missing_tr_sub_stays_at_zero_offset() {
        // Episode where EN has a 54-second "Previously on..." recap, while human TR starts at 0:55 in perfect sync!
        let ref_cues = make_dummy_cues(220, 1.0, 0.0);
        let tr_cues: Vec<SubCue> = ref_cues
            .iter()
            .filter(|c| c.start >= 55.0)
            .cloned()
            .collect();
        let res = align_sub_to_reference(&tr_cues, &ref_cues).expect("recap-missing alignment failed");
        assert!(
            res.offset_b.abs() < 0.15,
            "TR sub missing opening recap should stay at ~0.00s, got {:+.2}s",
            res.offset_b
        );
    }
}
