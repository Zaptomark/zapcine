use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShaderPreset {
    pub id: String,
    pub category: String,
    pub name: String,
    pub description: String,
    pub files: Vec<String>,
    pub ready: bool,
}

fn shader_dir() -> PathBuf {
    let dir = dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("crimson-cinema")
        .join("shaders");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn bundled_shader_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let p = exe.parent()?.join("shaders");
    if p.exists() { Some(p) } else { None }
}

/// Loads shader from Crimson Cinema's own data folder or bundled `release/shaders/` folder (100% standalone).
fn ensure_local_copy(filename: &str) -> Option<PathBuf> {
    let dst = shader_dir().join(filename);
    if dst.exists() {
        return Some(dst);
    }
    if let Some(bundled) = bundled_shader_dir() {
        let src = bundled.join(filename);
        if src.exists() {
            let _ = std::fs::copy(&src, &dst);
            if dst.exists() {
                return Some(dst);
            }
        }
    }
    None
}

fn preset_defs() -> Vec<(&'static str, &'static str, &'static str, &'static str, Vec<&'static str>)> {
    vec![
        (
            "off",
            "DEFAULT",
            "Off (Default)",
            "GLSL shader kapalı — standart MPV ölçekleme kullanılır.",
            vec![],
        ),
        (
            "cas_balanced",
            "SHARPENING (1:1)",
            "AMD CAS Sharpen (Balanced)",
            "Native 1080p/4K için halo oluşturmayan dengeli kontrast keskinleştirme.",
            vec!["CAS_Sharpen_Balanced.glsl"],
        ),
        (
            "fsrcnnx_cas",
            "SHARPENING (1:1)",
            "FSRCNNX x2 + CAS Sharpen",
            "Düşük çözünürlüğü FSRCNNX ile 2x yükseltir, native 1080p/4K'yı AMD CAS ile netleştirir.",
            vec!["FSRCNNX_x2_8-0-4-1.glsl", "CAS_Sharpen_Balanced.glsl"],
        ),
        (
            "fsrcnnx_fast",
            "FSRCNNX",
            "FSRCNNX x2 (Fast)",
            "Genel amaçlı 2x sinir ağı süper çözünürlük shaderı (hafif GPU yükü).",
            vec!["FSRCNNX_x2_8-0-4-1.glsl"],
        ),
        (
            "anime4k_a_fast",
            "ANIME4K",
            "Anime4K Mode A (Fast)",
            "Çoğu 1080p anime için optimize edilmiş restorasyon + yükseltme (hafif).",
            vec![
                "Anime4K_Clamp_Highlights.glsl",
                "Anime4K_Restore_CNN_M.glsl",
                "Anime4K_Upscale_CNN_x2_M.glsl",
                "Anime4K_AutoDownscalePre_x2.glsl",
                "Anime4K_AutoDownscalePre_x4.glsl",
                "Anime4K_Upscale_CNN_x2_S.glsl",
            ],
        ),
        (
            "anime4k_a_hq",
            "ANIME4K",
            "Anime4K Mode A (HQ)",
            "Orta/üst seviye GPU'lar için yüksek kaliteli Mode A restorasyon ve yükseltme.",
            vec![
                "Anime4K_Clamp_Highlights.glsl",
                "Anime4K_Restore_CNN_VL.glsl",
                "Anime4K_Upscale_CNN_x2_VL.glsl",
                "Anime4K_AutoDownscalePre_x2.glsl",
                "Anime4K_AutoDownscalePre_x4.glsl",
                "Anime4K_Upscale_CNN_x2_M.glsl",
            ],
        ),
        (
            "anime4k_b_fast",
            "ANIME4K",
            "Anime4K Mode B (Fast)",
            "Temiz 720p/1080p animeler için daha yumuşak restorasyon.",
            vec![
                "Anime4K_Clamp_Highlights.glsl",
                "Anime4K_Restore_CNN_Soft_M.glsl",
                "Anime4K_Upscale_CNN_x2_M.glsl",
                "Anime4K_AutoDownscalePre_x2.glsl",
                "Anime4K_AutoDownscalePre_x4.glsl",
                "Anime4K_Upscale_CNN_x2_S.glsl",
            ],
        ),
        (
            "anime4k_c_fast",
            "ANIME4K",
            "Anime4K Mode C (Fast)",
            "Düşük bitrate / gürültülü animeler için gürültü azaltma + yükseltme.",
            vec![
                "Anime4K_Clamp_Highlights.glsl",
                "Anime4K_Upscale_Denoise_CNN_x2_M.glsl",
                "Anime4K_AutoDownscalePre_x2.glsl",
                "Anime4K_AutoDownscalePre_x4.glsl",
                "Anime4K_Upscale_CNN_x2_S.glsl",
            ],
        ),
    ]
}

fn download_url_for(filename: &str) -> Option<String> {
    if filename == "FSRCNNX_x2_8-0-4-1.glsl" {
        Some("https://raw.githubusercontent.com/igv/FSRCNN-TensorFlow/master/releases/FSRCNNX_x2_8-0-4-1.glsl".to_string())
    } else if filename == "CAS_Sharpen_Balanced.glsl" {
        Some("https://raw.githubusercontent.com/natural-harmonia-gropius/shader-pack/main/CAS-scaled.glsl".to_string())
    } else if filename.starts_with("Anime4K_") {
        Some(format!(
            "https://raw.githubusercontent.com/bloc97/Anime4K/master/glsl/{}",
            if filename.contains("Restore") {
                format!("Restore/{filename}")
            } else if filename.contains("Upscale") {
                format!("Upscale/{filename}")
            } else if filename.contains("Clamp") || filename.contains("AutoDownscale") {
                format!("Experimental-Effects/{filename}")
            } else {
                filename.to_string()
            }
        ))
    } else {
        None
    }
}

pub fn list_presets() -> Vec<ShaderPreset> {
    preset_defs()
        .into_iter()
        .map(|(id, category, name, description, files)| {
            let ready = files.is_empty() || files.iter().all(|f| ensure_local_copy(f).is_some());
            ShaderPreset {
                id: id.to_string(),
                category: category.to_string(),
                name: name.to_string(),
                description: description.to_string(),
                files: files.into_iter().map(|s| s.to_string()).collect(),
                ready,
            }
        })
        .collect()
}

pub async fn resolve_preset_paths(client: &Client, preset_id: &str) -> Result<String, String> {
    if preset_id == "off" || preset_id.is_empty() {
        return Ok(String::new());
    }
    let Some((_, _, _, _, files)) = preset_defs().into_iter().find(|d| d.0 == preset_id) else {
        return Err(format!("Bilinmeyen shader preset: {preset_id}"));
    };

    let mut full_paths = Vec::new();
    for f in files {
        if let Some(p) = ensure_local_copy(f) {
            full_paths.push(p.to_string_lossy().to_string());
            continue;
        }
        let url = download_url_for(f).ok_or_else(|| format!("Shader bulunamadı: {f}"))?;
        let text = client
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("Shader indirilemedi ({f}): {e}"))?
            .text()
            .await
            .map_err(|e| e.to_string())?;
        let dst = shader_dir().join(f);
        std::fs::write(&dst, text).map_err(|e| e.to_string())?;
        full_paths.push(dst.to_string_lossy().to_string());
    }
    Ok(full_paths.join(";"))
}
