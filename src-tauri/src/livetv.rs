use crate::db::AppDb;
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Semaphore;

const LIVE_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveSource {
    /// "tmgrup" | "page_m3u8" | "direct"
    pub kind: String,
    pub url: String,
    pub referer: Option<String>,
    pub pattern: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveChannel {
    pub id: String,
    pub name: String,
    pub short_code: String,
    pub category: String, // "ulusal" | "cocuk" | "spor" | "haber" | "belgesel" | "custom"
    pub quality: String,
    pub accent: String,
    pub logo: Option<String>,
    pub featured: bool,
    pub custom: bool,
    pub sources: Vec<LiveSource>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedLiveStream {
    pub channel_id: String,
    pub url: String,
    pub referer: Option<String>,
    pub latency_ms: u64,
    pub source_index: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpgSlot {
    pub title: String,
    pub genre: Option<String>,
    pub start_unix: u64,
    pub end_unix: u64,
    pub start_hm: String,
    pub end_hm: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveEpgNow {
    pub channel_id: String,
    pub current: Option<EpgSlot>,
    pub next: Option<EpgSlot>,
    pub upcoming: Vec<EpgSlot>,
    pub program_image: Option<String>,
    pub channel_logo: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedEpgPage {
    slots: Vec<EpgSlot>,
    channel_logo: Option<String>,
}

fn jsonld_script_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)<script[^>]*type\s*=\s*["']application/ld\+json["'][^>]*>(.*?)</script>"#)
            .unwrap()
    })
}

fn og_image_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?i)<meta[^>]+property\s*=\s*["']og:image["'][^>]+content\s*=\s*["']([^"']+)["']"#)
            .unwrap()
    })
}

fn m3u8_url_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"https?:\\?/\\?/[^"'\s\\<>]+\.m3u8[^"'\s\\<>]*"#).unwrap())
}

fn direct(url: &str, referer: Option<&str>) -> LiveSource {
    LiveSource {
        kind: "direct".to_string(),
        url: url.to_string(),
        referer: referer.map(|s| s.to_string()),
        pattern: None,
    }
}

fn tmgrup(stream_url: &str, referer: &str) -> LiveSource {
    LiveSource {
        kind: "tmgrup".to_string(),
        url: stream_url.to_string(),
        referer: Some(referer.to_string()),
        pattern: None,
    }
}

fn page_m3u8(page_url: &str, pattern: Option<&str>, referer: &str) -> LiveSource {
    LiveSource {
        kind: "page_m3u8".to_string(),
        url: page_url.to_string(),
        referer: Some(referer.to_string()),
        pattern: pattern.map(|s| s.to_string()),
    }
}

/// Curated Turkish Free-to-Air (şifresiz resmi) live TV channels — ATV #1, 2K QHD/1080p prioritized, Kids & Cartoons included!
pub fn curated_turkish_channels() -> Vec<LiveChannel> {
    vec![
        // ==================== ULUSAL & EĞLENCE ====================
        LiveChannel {
            id: "tr-atv".to_string(),
            name: "ATV".to_string(),
            short_code: "ATV".to_string(),
            category: "ulusal".to_string(),
            quality: "1080p".to_string(),
            accent: "#dc2626".to_string(),
            logo: None,
            featured: true,
            custom: false,
            sources: vec![
                tmgrup("https://trkvz-live.ercdn.net/atvhd/atvhd.m3u8", "https://www.atv.com.tr/"),
                direct("https://rnttwmjcin.turknet.ercdn.net/lcpmvefbyo/atv/atv_1080p.m3u8", Some("https://www.atv.com.tr/")),
            ],
        },
        LiveChannel {
            id: "tr-trt1".to_string(),
            name: "TRT 1".to_string(),
            short_code: "TRT1".to_string(),
            category: "ulusal".to_string(),
            quality: "2K".to_string(),
            accent: "#e11d48".to_string(),
            logo: None,
            featured: true,
            custom: false,
            sources: vec![direct("https://tv-trt1.medya.trt.com.tr/master.m3u8", None)],
        },
        LiveChannel {
            id: "tr-kanald".to_string(),
            name: "Kanal D".to_string(),
            short_code: "KD".to_string(),
            category: "ulusal".to_string(),
            quality: "1080p".to_string(),
            accent: "#0284c7".to_string(),
            logo: None,
            featured: true,
            custom: false,
            sources: vec![
                direct("https://demiroren.daioncdn.net/kanald/kanald.m3u8?app=kanald_web&ce=3", Some("https://www.kanald.com.tr/")),
                page_m3u8("https://www.kanald.com.tr/canli-yayin", Some("kanald"), "https://www.kanald.com.tr/"),
                direct("https://kdlive.duhnet.tv/S2/HLS_LIVE/kanalddainp/playlist.m3u8", Some("https://www.kanald.com.tr/")),
            ],
        },
        LiveChannel {
            id: "tr-showtv".to_string(),
            name: "Show TV".to_string(),
            short_code: "SHOW".to_string(),
            category: "ulusal".to_string(),
            quality: "1080p".to_string(),
            accent: "#ea580c".to_string(),
            logo: None,
            featured: true,
            custom: false,
            sources: vec![
                direct("https://rmtftbjlne.turknet.ercdn.net/bpeytmnqyp/showtv/showtv_1080p.m3u8", Some("https://www.showtv.com.tr/")),
                page_m3u8("https://www.showtv.com.tr/canli-yayin", Some("showtv"), "https://www.showtv.com.tr/"),
            ],
        },
        LiveChannel {
            id: "tr-now".to_string(),
            name: "NOW".to_string(),
            short_code: "NOW".to_string(),
            category: "ulusal".to_string(),
            quality: "1080p".to_string(),
            accent: "#ef4444".to_string(),
            logo: None,
            featured: true,
            custom: false,
            sources: vec![
                page_m3u8("https://www.nowtv.com.tr/canli-yayin", Some("nowtv"), "https://www.nowtv.com.tr/"),
                direct("https://now-tv-m3u8.onrender.com/stream/nowtv.m3u8", Some("https://www.nowtv.com.tr/")),
            ],
        },
        LiveChannel {
            id: "tr-startv".to_string(),
            name: "Star TV".to_string(),
            short_code: "STAR".to_string(),
            category: "ulusal".to_string(),
            quality: "HD".to_string(),
            accent: "#be123c".to_string(),
            logo: None,
            featured: true,
            custom: false,
            sources: vec![
                direct("https://dogus.daioncdn.net/startv/startv.m3u8?app=a20ac41e-bdc3-4aa1-934d-26b484480ac9&ce=3", Some("https://www.startv.com.tr/")),
                page_m3u8("https://www.startv.com.tr/canli-yayin", Some("startv"), "https://www.startv.com.tr/"),
            ],
        },
        LiveChannel {
            id: "tr-tv8".to_string(),
            name: "TV8".to_string(),
            short_code: "TV8".to_string(),
            category: "ulusal".to_string(),
            quality: "1080p".to_string(),
            accent: "#2563eb".to_string(),
            logo: None,
            featured: true,
            custom: false,
            sources: vec![
                direct("https://tv8.daioncdn.net/tv8/tv8.m3u8?app=7ddc255a-ef47-4e81-ab14-c0e5f2949788&ce=3", Some("https://www.tv8.com.tr/")),
                page_m3u8("https://www.tv8.com.tr/canli-yayin", Some("tv8"), "https://www.tv8.com.tr/"),
            ],
        },
        LiveChannel {
            id: "tr-teve2".to_string(),
            name: "teve2".to_string(),
            short_code: "TV2".to_string(),
            category: "ulusal".to_string(),
            quality: "1080p".to_string(),
            accent: "#0891b2".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![
                direct("https://demiroren.daioncdn.net/teve2/teve2.m3u8?ce=3&app=6aab838a-437e-4a1b-bbd0-e30f79cdbbbd", Some("https://www.teve2.com.tr/")),
                page_m3u8("https://www.teve2.com.tr/canli-yayin", Some("teve2"), "https://www.teve2.com.tr/"),
            ],
        },
        LiveChannel {
            id: "tr-cnbce".to_string(),
            name: "CNBC-e".to_string(),
            short_code: "CNBC".to_string(),
            category: "ulusal".to_string(),
            quality: "1080p".to_string(),
            accent: "#0f766e".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://hnpsechtsc.turknet.ercdn.net/xpnvudnlsv/cnbc-e/cnbc-e.m3u8", Some("https://www.cnbce.com/"))],
        },
        LiveChannel {
            id: "tr-a2tv".to_string(),
            name: "a2 TV".to_string(),
            short_code: "a2".to_string(),
            category: "ulusal".to_string(),
            quality: "1080p".to_string(),
            accent: "#b91c1c".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![
                direct("https://rnttwmjcin.turknet.ercdn.net/lcpmvefbyo/a2tv/a2tv.m3u8", Some("https://www.atv.com.tr/")),
                tmgrup("https://trkvz-live.ercdn.net/a2tv/a2tv.m3u8", "https://www.atv.com.tr/"),
            ],
        },
        LiveChannel {
            id: "tr-kanal7".to_string(),
            name: "Kanal 7".to_string(),
            short_code: "K7".to_string(),
            category: "ulusal".to_string(),
            quality: "1080p".to_string(),
            accent: "#0d9488".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://kanal7-live.daioncdn.net/kanal7/kanal7.m3u8", None)],
        },
        LiveChannel {
            id: "tr-beyaztv".to_string(),
            name: "Beyaz TV".to_string(),
            short_code: "BYZ".to_string(),
            category: "ulusal".to_string(),
            quality: "1080p".to_string(),
            accent: "#475569".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://beyaztv-live.daioncdn.net/beyaztv/beyaztv.m3u8", None)],
        },
        LiveChannel {
            id: "tr-360".to_string(),
            name: "360 TV".to_string(),
            short_code: "360".to_string(),
            category: "ulusal".to_string(),
            quality: "1080p".to_string(),
            accent: "#7c3aed".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://360tv-live.lg.mncdn.com/tv360_turkmedya/live.m3u8", None)],
        },
        LiveChannel {
            id: "tr-trtavaz".to_string(),
            name: "TRT Avaz".to_string(),
            short_code: "AVZ".to_string(),
            category: "ulusal".to_string(),
            quality: "2K".to_string(),
            accent: "#0369a1".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://tv-trtavaz.medya.trt.com.tr/master.m3u8", None)],
        },
        LiveChannel {
            id: "tr-trtturk".to_string(),
            name: "TRT Türk".to_string(),
            short_code: "TRTK".to_string(),
            category: "ulusal".to_string(),
            quality: "2K".to_string(),
            accent: "#dc2626".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://tv-trtturk.medya.trt.com.tr/master.m3u8", None)],
        },
        // ==================== ÇOCUK & ÇİZGİ FİLM ====================
        LiveChannel {
            id: "tr-trtcocuk".to_string(),
            name: "TRT Çocuk".to_string(),
            short_code: "ÇCK".to_string(),
            category: "cocuk".to_string(),
            quality: "2K".to_string(),
            accent: "#f59e0b".to_string(),
            logo: None,
            featured: true,
            custom: false,
            sources: vec![direct("https://tv-trtcocuk.medya.trt.com.tr/master.m3u8", None)],
        },
        LiveChannel {
            id: "tr-minikago".to_string(),
            name: "MinikaGO".to_string(),
            short_code: "MGO".to_string(),
            category: "cocuk".to_string(),
            quality: "HD".to_string(),
            accent: "#16a34a".to_string(),
            logo: None,
            featured: true,
            custom: false,
            sources: vec![
                direct("https://rnttwmjcin.turknet.ercdn.net/lcpmvefbyo/minikago/minikago.m3u8", Some("https://www.minikago.com.tr/")),
                tmgrup("https://trkvz-live.ercdn.net/minikago/minikago.m3u8", "https://www.minikago.com.tr/"),
            ],
        },
        LiveChannel {
            id: "tr-minikacocuk".to_string(),
            name: "MinikaÇocuk".to_string(),
            short_code: "MÇK".to_string(),
            category: "cocuk".to_string(),
            quality: "HD".to_string(),
            accent: "#ea580c".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![
                direct("https://rnttwmjcin.turknet.ercdn.net/lcpmvefbyo/minikago_cocuk/minikago_cocuk.m3u8", Some("https://www.minikacocuk.com.tr/")),
                tmgrup("https://trkvz-live.ercdn.net/minikagococuk/minikagococuk.m3u8", "https://www.minikacocuk.com.tr/"),
            ],
        },
        LiveChannel {
            id: "tr-trtdiyanetcocuk".to_string(),
            name: "TRT Diyanet Çocuk".to_string(),
            short_code: "DÇK".to_string(),
            category: "cocuk".to_string(),
            quality: "2K".to_string(),
            accent: "#0d9488".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://tv-trtdiyanetcocuk.medya.trt.com.tr/master.m3u8", None)],
        },
        // ==================== SPOR (RESMİ ŞİFRESİZ) ====================
        LiveChannel {
            id: "tr-trtspor".to_string(),
            name: "TRT Spor".to_string(),
            short_code: "TS".to_string(),
            category: "spor".to_string(),
            quality: "2K".to_string(),
            accent: "#0369a1".to_string(),
            logo: None,
            featured: true,
            custom: false,
            sources: vec![direct("https://tv-trtspor1.medya.trt.com.tr/master.m3u8", None)],
        },
        LiveChannel {
            id: "tr-trtspor-yildiz".to_string(),
            name: "TRT Spor Yıldız".to_string(),
            short_code: "TSY".to_string(),
            category: "spor".to_string(),
            quality: "1080p".to_string(),
            accent: "#0284c7".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://trt.daioncdn.net/trtspor-yildiz/master.m3u8?app=web&platform=trtspor", None)],
        },
        LiveChannel {
            id: "tr-aspor".to_string(),
            name: "A Spor".to_string(),
            short_code: "ASP".to_string(),
            category: "spor".to_string(),
            quality: "1080p".to_string(),
            accent: "#d97706".to_string(),
            logo: None,
            featured: true,
            custom: false,
            sources: vec![
                direct("https://rnttwmjcin.turknet.ercdn.net/lcpmvefbyo/aspor/aspor.m3u8", Some("https://www.aspor.com.tr/")),
                tmgrup("https://trkvz-live.ercdn.net/asporhd/asporhd.m3u8", "https://www.aspor.com.tr/"),
            ],
        },
        LiveChannel {
            id: "tr-tv85".to_string(),
            name: "TV8,5".to_string(),
            short_code: "8,5".to_string(),
            category: "spor".to_string(),
            quality: "1080p".to_string(),
            accent: "#1d4ed8".to_string(),
            logo: None,
            featured: true,
            custom: false,
            sources: vec![direct("https://tv8.daioncdn.net/tv8bucuk/tv8bucuk.m3u8?app=tv8bucuk_web&ce=3", Some("https://www.tv8bucuk.com/"))],
        },
        LiveChannel {
            id: "tr-htspor".to_string(),
            name: "HT Spor".to_string(),
            short_code: "HTS".to_string(),
            category: "spor".to_string(),
            quality: "1080p".to_string(),
            accent: "#b91c1c".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![
                direct("https://ciner.daioncdn.net/ht-spor/ht-spor.m3u8?app=web", Some("https://www.htspor.com/")),
                page_m3u8("https://www.htspor.com/canli-yayin", Some("ht-spor"), "https://www.htspor.com/"),
            ],
        },
        LiveChannel {
            id: "tr-fbtv".to_string(),
            name: "FB TV".to_string(),
            short_code: "FB".to_string(),
            category: "spor".to_string(),
            quality: "HD".to_string(),
            accent: "#ca8a04".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("http://1hskrdto.rocketcdn.com/fenerbahcetv.smil/playlist.m3u8", None)],
        },
        // ==================== HABER & EKONOMİ ====================
        LiveChannel {
            id: "tr-trthaber".to_string(),
            name: "TRT Haber".to_string(),
            short_code: "TH".to_string(),
            category: "haber".to_string(),
            quality: "2K".to_string(),
            accent: "#dc2626".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://tv-trthaber.medya.trt.com.tr/master.m3u8", None)],
        },
        LiveChannel {
            id: "tr-ntv".to_string(),
            name: "NTV".to_string(),
            short_code: "NTV".to_string(),
            category: "haber".to_string(),
            quality: "1080p".to_string(),
            accent: "#16a34a".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://dogus.daioncdn.net/ntv/ntv.m3u8?app=ntv_web", Some("https://www.ntv.com.tr/"))],
        },
        LiveChannel {
            id: "tr-haberturk".to_string(),
            name: "Habertürk".to_string(),
            short_code: "HT".to_string(),
            category: "haber".to_string(),
            quality: "HD".to_string(),
            accent: "#b91c1c".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://tv.ensonhaber.com/haberturk/haberturk.m3u8", None)],
        },
        LiveChannel {
            id: "tr-cnnturk".to_string(),
            name: "CNN Türk".to_string(),
            short_code: "CNN".to_string(),
            category: "haber".to_string(),
            quality: "1080p".to_string(),
            accent: "#dc2626".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![
                page_m3u8("https://www.cnnturk.com/canli-yayin", Some("cnnturk"), "https://www.cnnturk.com/"),
                direct("https://live.duhnet.tv/S2/HLS_LIVE/cnnturknp/playlist.m3u8", Some("https://www.cnnturk.com/")),
            ],
        },
        LiveChannel {
            id: "tr-ahaber".to_string(),
            name: "A Haber".to_string(),
            short_code: "AHB".to_string(),
            category: "haber".to_string(),
            quality: "1080p".to_string(),
            accent: "#991b1b".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![
                direct("https://rnttwmjcin.turknet.ercdn.net/lcpmvefbyo/ahaber/ahaber.m3u8", Some("https://www.ahaber.com.tr/")),
                tmgrup("https://trkvz-live.ercdn.net/ahaberhd/ahaberhd.m3u8", "https://www.ahaber.com.tr/"),
            ],
        },
        LiveChannel {
            id: "tr-haberglobal".to_string(),
            name: "Haber Global".to_string(),
            short_code: "HG".to_string(),
            category: "haber".to_string(),
            quality: "HD".to_string(),
            accent: "#0f766e".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://tv.ensonhaber.com/haberglobal/haberglobal.m3u8", None)],
        },
        LiveChannel {
            id: "tr-24tv".to_string(),
            name: "24 TV".to_string(),
            short_code: "24".to_string(),
            category: "haber".to_string(),
            quality: "1080p".to_string(),
            accent: "#b91c1c".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://kanal24-live.lg.mncdn.com/kanal24_turkmedya/live.m3u8", None)],
        },
        LiveChannel {
            id: "tr-tgrthaber".to_string(),
            name: "TGRT Haber".to_string(),
            short_code: "TGRT".to_string(),
            category: "haber".to_string(),
            quality: "HD".to_string(),
            accent: "#0369a1".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://canli.tgrthaber.com/tgrt.m3u8", None)],
        },
        LiveChannel {
            id: "tr-ulketv".to_string(),
            name: "Ülke TV".to_string(),
            short_code: "ÜLK".to_string(),
            category: "haber".to_string(),
            quality: "HD".to_string(),
            accent: "#dc2626".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://livetv.radyotvonline.net/kanal7live/ulketv/playlist.m3u8", None)],
        },
        LiveChannel {
            id: "tr-apara".to_string(),
            name: "A Para".to_string(),
            short_code: "APR".to_string(),
            category: "haber".to_string(),
            quality: "1080p".to_string(),
            accent: "#b45309".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![
                direct("https://rnttwmjcin.turknet.ercdn.net/lcpmvefbyo/apara/apara.m3u8", Some("https://www.apara.com.tr/")),
                tmgrup("https://trkvz-live.ercdn.net/apara/apara.m3u8", "https://www.apara.com.tr/"),
            ],
        },
        LiveChannel {
            id: "tr-bloomberght".to_string(),
            name: "Bloomberg HT".to_string(),
            short_code: "BHT".to_string(),
            category: "haber".to_string(),
            quality: "HD".to_string(),
            accent: "#1d4ed8".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://ciner.daioncdn.net/bloomberght/bloomberght.m3u8?app=web", None)],
        },
        LiveChannel {
            id: "tr-flashhaber".to_string(),
            name: "Flash Haber".to_string(),
            short_code: "FLH".to_string(),
            category: "haber".to_string(),
            quality: "1080p".to_string(),
            accent: "#dc2626".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://b01c02nl.mediatriple.net/videoonlylive/mtyycglqauzjhlive/broadcast_67c053c48829f.smil/playlist.m3u8", None)],
        },
        LiveChannel {
            id: "tr-halktv".to_string(),
            name: "Halk TV".to_string(),
            short_code: "HLK".to_string(),
            category: "haber".to_string(),
            quality: "1080p".to_string(),
            accent: "#dc2626".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://halktv-live.daioncdn.net/halktv/halktv.m3u8", None)],
        },
        LiveChannel {
            id: "tr-ekoturk".to_string(),
            name: "Ekotürk".to_string(),
            short_code: "EKO".to_string(),
            category: "haber".to_string(),
            quality: "HD".to_string(),
            accent: "#15803d".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://cdn.ekoturk.net/hls/master.m3u8", None)],
        },
        LiveChannel {
            id: "tr-trtworld".to_string(),
            name: "TRT World".to_string(),
            short_code: "TRTW".to_string(),
            category: "haber".to_string(),
            quality: "2K".to_string(),
            accent: "#0284c7".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://tv-trtworld.medya.trt.com.tr/master.m3u8", None)],
        },
        // ==================== BELGESEL, KÜLTÜR & MÜZİK ====================
        LiveChannel {
            id: "tr-trtbelgesel".to_string(),
            name: "TRT Belgesel".to_string(),
            short_code: "BLG".to_string(),
            category: "belgesel".to_string(),
            quality: "2K".to_string(),
            accent: "#15803d".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://tv-trtbelgesel.medya.trt.com.tr/master.m3u8", None)],
        },
        LiveChannel {
            id: "tr-trt2".to_string(),
            name: "TRT 2".to_string(),
            short_code: "TRT2".to_string(),
            category: "belgesel".to_string(),
            quality: "2K".to_string(),
            accent: "#6d28d9".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://tv-trt2.medya.trt.com.tr/master.m3u8", None)],
        },
        LiveChannel {
            id: "tr-vavtv".to_string(),
            name: "Vav TV".to_string(),
            short_code: "VAV".to_string(),
            category: "belgesel".to_string(),
            quality: "1080p".to_string(),
            accent: "#0f766e".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://playlist.fasttvcdn.com/pl/rfrk9821hdy9dayo8wfyha/kltr-sanat-tv/playlist.m3u8", None)],
        },
        LiveChannel {
            id: "tr-trtmuzik".to_string(),
            name: "TRT Müzik".to_string(),
            short_code: "MZK".to_string(),
            category: "belgesel".to_string(),
            quality: "2K".to_string(),
            accent: "#db2777".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://tv-trtmuzik.medya.trt.com.tr/master.m3u8", None)],
        },
        LiveChannel {
            id: "tr-powertv".to_string(),
            name: "Power TV".to_string(),
            short_code: "PWR".to_string(),
            category: "belgesel".to_string(),
            quality: "1080p".to_string(),
            accent: "#dc2626".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://livetv.powerapp.com.tr/powerTV/powerhd.smil/playlist.m3u8", None)],
        },
        LiveChannel {
            id: "tr-powerturk".to_string(),
            name: "PowerTürk TV".to_string(),
            short_code: "PTRK".to_string(),
            category: "belgesel".to_string(),
            quality: "1080p".to_string(),
            accent: "#be123c".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://livetv.powerapp.com.tr/powerturkTV/powerturkhd.smil/playlist.m3u8", None)],
        },
        LiveChannel {
            id: "tr-kralpop".to_string(),
            name: "Kral Pop TV".to_string(),
            short_code: "KRL".to_string(),
            category: "belgesel".to_string(),
            quality: "HD".to_string(),
            accent: "#7c3aed".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://dogus.daioncdn.net/kralpoptv/kralpoptv.m3u8?app=kralpoptv_web", None)],
        },
        LiveChannel {
            id: "tr-dreamturk".to_string(),
            name: "Dream Türk".to_string(),
            short_code: "DRM".to_string(),
            category: "belgesel".to_string(),
            quality: "HD".to_string(),
            accent: "#0284c7".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://live.duhnet.tv/S2/HLS_LIVE/dreamturknp/playlist.m3u8", None)],
        },
        LiveChannel {
            id: "tr-number1".to_string(),
            name: "Number 1 TV".to_string(),
            short_code: "NR1".to_string(),
            category: "belgesel".to_string(),
            quality: "HD".to_string(),
            accent: "#e11d48".to_string(),
            logo: None,
            featured: false,
            custom: false,
            sources: vec![direct("https://b01c02nl.mediatriple.net/videoonlylive/mtkgeuihrlfwlive/broadcast_5c9e17cd59e8b.smil/playlist.m3u8", None)],
        },
    ]
}

pub fn list_all_channels(db: &AppDb) -> Vec<LiveChannel> {
    let mut all = curated_turkish_channels();
    if let Ok(Some(raw)) = db.get("cc_livetv_custom_channels") {
        if let Ok(customs) = serde_json::from_str::<Vec<LiveChannel>>(&raw) {
            all.extend(customs);
        }
    }
    all
}

async fn verify_hls_ok(client: &Client, url: &str, referer: Option<&str>) -> bool {
    let mut req = client
        .get(url)
        .header("User-Agent", LIVE_UA)
        .timeout(Duration::from_millis(4500));
    if let Some(rf) = referer {
        req = req.header("Referer", rf);
    }
    let Ok(resp) = req.send().await else { return false };
    if !resp.status().is_success() {
        return false;
    }
    let Ok(txt) = resp.text().await else { return false };
    txt.contains("#EXTM3U") || txt.contains("#EXT-X-")
}

async fn resolve_single_source(client: &Client, src: &LiveSource) -> Option<(String, Option<String>)> {
    match src.kind.as_str() {
        "tmgrup" => {
            let token_url = format!(
                "https://securevideotoken.tmgrup.com.tr/webtv/secure?url={}",
                urlencoding::encode(&src.url)
            );
            let mut req = client
                .get(&token_url)
                .header("User-Agent", LIVE_UA)
                .timeout(Duration::from_secs(5));
            if let Some(rf) = src.referer.as_deref() {
                req = req.header("Referer", rf);
            }
            let resp = req.send().await.ok()?;
            let val: Value = resp.json().await.ok()?;
            let signed = val.get("Url").and_then(|v| v.as_str())?.trim().to_string();
            if signed.starts_with("http") && verify_hls_ok(client, &signed, src.referer.as_deref()).await {
                Some((signed, src.referer.clone()))
            } else {
                None
            }
        }
        "page_m3u8" => {
            let mut req = client
                .get(&src.url)
                .header("User-Agent", LIVE_UA)
                .timeout(Duration::from_secs(6));
            if let Some(rf) = src.referer.as_deref() {
                req = req.header("Referer", rf);
            }
            let html = req.send().await.ok()?.text().await.ok()?;
            let pat_l = src.pattern.as_deref().unwrap_or("").to_lowercase();
            let mut candidates: Vec<String> = Vec::new();
            for m in m3u8_url_regex().find_iter(&html) {
                let cleaned = m
                    .as_str()
                    .replace("\\/", "/")
                    .replace("&amp;", "&")
                    .replace("live.duhnet.tv//", "live.duhnet.tv/");
                if !candidates.contains(&cleaned) {
                    candidates.push(cleaned);
                }
            }
            // Prefer URLs matching channel keyword first
            candidates.sort_by_key(|u| {
                if !pat_l.is_empty() && u.to_lowercase().contains(&pat_l) {
                    0
                } else {
                    1
                }
            });
            for cand in candidates.into_iter().take(4) {
                if verify_hls_ok(client, &cand, src.referer.as_deref()).await {
                    return Some((cand, src.referer.clone()));
                }
            }
            None
        }
        _ => {
            if verify_hls_ok(client, &src.url, src.referer.as_deref()).await {
                Some((src.url.clone(), src.referer.clone()))
            } else {
                None
            }
        }
    }
}

/// Resolves the freshest working HLS stream for a LiveChannel by testing sources in priority order!
pub async fn resolve_channel_stream(
    client: &Client,
    channel_id: &str,
    sources: &[LiveSource],
) -> Result<ResolvedLiveStream, String> {
    let t0 = Instant::now();
    for (idx, src) in sources.iter().enumerate() {
        if let Some((url, referer)) = resolve_single_source(client, src).await {
            return Ok(ResolvedLiveStream {
                channel_id: channel_id.to_string(),
                url,
                referer,
                latency_ms: t0.elapsed().as_millis() as u64,
                source_index: idx,
            });
        }
    }
    // Last-chance direct return of first direct URL in case CDN blocks HEAD/GET probe but allows mpv
    if let Some(first_direct) = sources.iter().find(|s| s.kind == "direct") {
        return Ok(ResolvedLiveStream {
            channel_id: channel_id.to_string(),
            url: first_direct.url.clone(),
            referer: first_direct.referer.clone(),
            latency_ms: t0.elapsed().as_millis() as u64,
            source_index: 0,
        });
    }
    Err("Bu kanal için aktif yayın akışı şu an alınamadı".to_string())
}

fn attr_val(line: &str, key: &str) -> Option<String> {
    let needle = format!("{key}=\"");
    let pos = line.find(&needle)?;
    let rest = &line[pos + needle.len()..];
    let end = rest.find('"')?;
    let val = rest[..end].trim();
    if val.is_empty() { None } else { Some(val.to_string()) }
}

/// Parses an M3U / M3U8 playlist into clean LiveChannel entries (capped cleanly at 300 entries).
pub fn parse_m3u_playlist(content: &str) -> Vec<LiveChannel> {
    let mut out = Vec::new();
    let lines: Vec<&str> = content.lines().map(|l| l.trim()).collect();
    let mut i = 0usize;
    while i < lines.len() && out.len() < 300 {
        let line = lines[i];
        if line.starts_with("#EXTINF") {
            let logo = attr_val(line, "tvg-logo");
            let name = line
                .rsplit(',')
                .next()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("Canlı Kanal")
                .to_string();
            let mut stream_url = None;
            let mut j = i + 1;
            while j < lines.len() && j <= i + 4 {
                if lines[j].starts_with("http://") || lines[j].starts_with("https://") {
                    stream_url = Some(lines[j].to_string());
                    break;
                }
                if lines[j].starts_with("#EXTINF") {
                    break;
                }
                j += 1;
            }
            if let Some(u) = stream_url {
                let code: String = name
                    .chars()
                    .filter(|c| c.is_alphanumeric())
                    .take(4)
                    .collect::<String>()
                    .to_uppercase();
                let q = if name.contains("4K") || name.contains("2160") {
                    "4K"
                } else if name.contains("1080") || name.contains("FHD") {
                    "1080p"
                } else {
                    "HD"
                };
                out.push(LiveChannel {
                    id: format!("custom-{}", out.len() + 1),
                    name,
                    short_code: if code.is_empty() { "TV".to_string() } else { code },
                    category: "custom".to_string(),
                    quality: q.to_string(),
                    accent: "#dc1a28".to_string(),
                    logo,
                    featured: false,
                    custom: true,
                    sources: vec![direct(&u, None)],
                });
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
    out
}

pub async fn import_m3u_from_url_or_text(
    client: &Client,
    db: &AppDb,
    input: &str,
) -> Result<Vec<LiveChannel>, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Geçerli bir M3U linki veya içeriği girin".to_string());
    }
    let text = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        client
            .get(trimmed)
            .header("User-Agent", LIVE_UA)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("M3U indirilemedi: {e}"))?
            .text()
            .await
            .map_err(|e| e.to_string())?
    } else {
        trimmed.to_string()
    };

    let parsed = parse_m3u_playlist(&text);
    if parsed.is_empty() {
        return Err("M3U listesinde geçerli yayın linki bulunamadı".to_string());
    }
    let serialized = serde_json::to_string(&parsed).map_err(|e| e.to_string())?;
    db.set("cc_livetv_custom_channels", &serialized)?;
    Ok(list_all_channels(db))
}

/* ---------------- LIVE TV EPG (YAYIN AKIŞI — ŞU AN YAYINDA & SONRAKİ) ---------------- */

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn decode_html_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&#039;", "'")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&#8217;", "'")
        .replace("&#8216;", "'")
        .replace("&quot;", "\"")
        .replace("&#8220;", "\"")
        .replace("&#8221;", "\"")
        .replace("&#8211;", "–")
        .replace("&#8212;", "—")
        .replace("&nbsp;", " ")
        .trim()
        .to_string()
}

/// Howard Hinnant civil-date -> days since 1970-01-01 (zero crate dependencies, leap-year exact).
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let d = day as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

/// Parses ISO-8601 datetime (`2026-12-31T10:00:00+03:00` or `...Z`) into UTC Unix seconds + local `HH:MM`.
pub fn parse_iso8601_unix(raw: &str) -> Option<(u64, String)> {
    let s = raw.trim();
    if s.len() < 19 {
        return None;
    }
    let year: i64 = s.get(0..4)?.parse().ok()?;
    let month: u32 = s.get(5..7)?.parse().ok()?;
    let day: u32 = s.get(8..10)?.parse().ok()?;
    let hour: i64 = s.get(11..13)?.parse().ok()?;
    let min: i64 = s.get(14..16)?.parse().ok()?;
    let sec: i64 = s.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 24 || min > 59 || sec > 59 {
        return None;
    }

    let hm = format!("{:02}:{:02}", hour % 24, min);
    let rest = s.get(19..).unwrap_or("");
    // Skip optional fractional seconds `.123`
    let tz_part = if let Some(after_dot) = rest.strip_prefix('.') {
        after_dot.trim_start_matches(|c: char| c.is_ascii_digit())
    } else {
        rest
    };

    let tz_offset_secs: i64 = if tz_part.is_empty() || tz_part.starts_with('Z') || tz_part.starts_with('z') {
        0
    } else {
        let sign: i64 = match tz_part.as_bytes().first().copied() {
            Some(b'+') => 1,
            Some(b'-') => -1,
            _ => 0,
        };
        if sign == 0 {
            0
        } else {
            let digits: String = tz_part[1..].chars().filter(|c| c.is_ascii_digit()).collect();
            let oh: i64 = digits.get(0..2).and_then(|v| v.parse().ok()).unwrap_or(0);
            let om: i64 = digits.get(2..4).and_then(|v| v.parse().ok()).unwrap_or(0);
            sign * (oh * 3600 + om * 60)
        }
    };

    let days = days_from_civil(year, month, day);
    let local_secs = days * 86_400 + hour * 3600 + min * 60 + sec;
    let utc_secs = local_secs - tz_offset_secs;
    if utc_secs < 0 {
        return None;
    }
    Some((utc_secs as u64, hm))
}

/// Maps curated Turkish channel IDs (and arbitrary custom M3U Turkish channel names) to tvyayinakisi.com slugs.
pub fn channel_epg_slug(channel_id: &str, channel_name: &str) -> Option<String> {
    let known = match channel_id {
        "tr-atv" => Some("atv-yayin-akisi"),
        "tr-trt1" => Some("trt-1-yayin-akisi"),
        "tr-kanald" => Some("kanal-d-yayin-akisi"),
        "tr-showtv" => Some("show-tv-yayin-akisi"),
        "tr-now" => Some("now-yayin-akisi"),
        "tr-startv" => Some("star-tv-yayin-akisi"),
        "tr-tv8" => Some("tv-8-yayin-akisi"),
        "tr-teve2" => Some("teve2-yayin-akisi"),
        "tr-cnbce" => Some("cnbc-e-yayin-akisi"),
        "tr-a2tv" => Some("a2-yayin-akisi"),
        "tr-kanal7" => Some("kanal-7-yayin-akisi"),
        "tr-beyaztv" => Some("beyaz-tv-yayin-akisi"),
        "tr-360" => Some("360-yayin-akisi"),
        "tr-trtavaz" => Some("trt-avaz-yayin-akisi"),
        "tr-trtturk" => Some("trt-turk-yayin-akisi"),
        "tr-cartoonnetwork" => Some("cartoon-network-yayin-akisi"),
        "tr-trtcocuk" => Some("trt-cocuk-yayin-akisi"),
        "tr-minikago" => Some("minika-go-yayin-akisi"),
        "tr-minikacocuk" => Some("minika-cocuk-yayin-akisi"),
        "tr-trtdiyanetcocuk" => Some("trt-diyanet-cocuk-yayin-akisi"),
        "tr-trtspor" => Some("trt-spor-yayin-akisi"),
        "tr-trtspor-yildiz" => Some("trt-spor-yildiz-yayin-akisi"),
        "tr-aspor" => Some("a-spor-yayin-akisi"),
        "tr-tv85" => Some("tv85-yayin-akisi"),
        "tr-htspor" => Some("ht-spor-yayin-akisi"),
        "tr-fbtv" => Some("fb-tv-yayin-akisi"),
        "tr-trthaber" => Some("trt-haber-yayin-akisi"),
        "tr-ntv" => Some("ntv-yayin-akisi"),
        "tr-haberturk" => Some("haberturk-yayin-akisi"),
        "tr-cnnturk" => Some("cnn-turk-yayin-akisi"),
        "tr-ahaber" => Some("a-haber-yayin-akisi"),
        "tr-haberglobal" => Some("haber-global-yayin-akisi"),
        "tr-24tv" => Some("24-yayin-akisi"),
        "tr-tgrthaber" => Some("tgrt-haber-yayin-akisi"),
        "tr-ulketv" => Some("ulke-tv-yayin-akisi"),
        "tr-apara" => Some("a-para-yayin-akisi"),
        "tr-bloomberght" => Some("bloomberg-ht-yayin-akisi"),
        "tr-flashhaber" => Some("flash-haber-yayin-akisi"),
        "tr-halktv" => Some("halk-tv-yayin-akisi"),
        "tr-ekoturk" => Some("ekoturk-yayin-akisi"),
        "tr-trtworld" => Some("trt-world-yayin-akisi"),
        "tr-trtbelgesel" => Some("trt-belgesel-yayin-akisi"),
        "tr-trt2" => Some("trt-2-yayin-akisi"),
        "tr-vavtv" => Some("vav-tv-yayin-akisi"),
        "tr-trtmuzik" => Some("trt-muzik-yayin-akisi"),
        "tr-powertv" => Some("power-tv-yayin-akisi"),
        "tr-dreamturk" => Some("dream-turk-yayin-akisi"),
        _ => None,
    };
    if let Some(s) = known {
        return Some(s.to_string());
    }

    // Automatic Turkish-aware slugifier for custom M3U channels (e.g. "Sözcü TV HD 1080p" -> "sozcu-tv-yayin-akisi")
    let mut norm = String::with_capacity(channel_name.len());
    for ch in channel_name.chars() {
        match ch {
            'Ç' | 'ç' => norm.push('c'),
            'Ğ' | 'ğ' => norm.push('g'),
            'İ' | 'I' | 'ı' => norm.push('i'),
            'Ö' | 'ö' => norm.push('o'),
            'Ş' | 'ş' => norm.push('s'),
            'Ü' | 'ü' => norm.push('u'),
            c if c.is_ascii_alphanumeric() => norm.push(c.to_ascii_lowercase()),
            _ => norm.push(' '),
        }
    }
    let noise = ["hd", "fhd", "uhd", "sd", "4k", "2k", "1080p", "720p", "tr", "turkiye", "live", "canli", "yayin"];
    let tokens: Vec<&str> = norm
        .split_whitespace()
        .filter(|t| !noise.contains(t))
        .collect();
    if tokens.is_empty() {
        return None;
    }
    let base = tokens.join("-");
    match base.as_str() {
        "atv" => Some("atv-yayin-akisi".to_string()),
        "trt1" | "trt-1" => Some("trt-1-yayin-akisi".to_string()),
        "tv8" | "tv-8" => Some("tv-8-yayin-akisi".to_string()),
        "kanald" | "kanal-d" => Some("kanal-d-yayin-akisi".to_string()),
        "show" | "showtv" | "show-tv" => Some("show-tv-yayin-akisi".to_string()),
        "star" | "startv" | "star-tv" => Some("star-tv-yayin-akisi".to_string()),
        "fox" | "now" | "nowtv" | "now-tv" => Some("now-yayin-akisi".to_string()),
        _ => Some(format!("{base}-yayin-akisi")),
    }
}

/// Extracts Schema.org `BroadcastEvent` schedule slots from `tvyayinakisi.com/<slug>/` JSON-LD blocks.
pub fn parse_tvyayinakisi_jsonld(html: &str) -> Vec<EpgSlot> {
    let mut slots: Vec<EpgSlot> = Vec::new();
    for cap in jsonld_script_regex().captures_iter(html) {
        let raw_json = cap[1].trim();
        let Ok(val) = serde_json::from_str::<Value>(raw_json) else { continue };
        let nodes: Vec<&Value> = if let Some(arr) = val.get("@graph").and_then(|v| v.as_array()) {
            arr.iter().collect()
        } else if let Some(arr) = val.as_array() {
            arr.iter().collect()
        } else {
            vec![&val]
        };

        for node in nodes {
            let Some(items) = node.get("itemListElement").and_then(|v| v.as_array()) else {
                continue;
            };
            for el in items {
                let it = el.get("item").unwrap_or(el);
                let Some(start_s) = it.get("startDate").and_then(|v| v.as_str()) else { continue };
                let Some(end_s) = it.get("endDate").and_then(|v| v.as_str()) else { continue };
                let Some(raw_title) = it
                    .get("name")
                    .or_else(|| it.pointer("/workPresented/name"))
                    .and_then(|v| v.as_str())
                else {
                    continue;
                };
                let title = decode_html_entities(raw_title);
                if title.is_empty() {
                    continue;
                }
                let Some((start_unix, start_hm)) = parse_iso8601_unix(start_s) else { continue };
                let Some((mut end_unix, end_hm)) = parse_iso8601_unix(end_s) else { continue };
                if end_unix <= start_unix {
                    end_unix = start_unix + 3600;
                }
                let genre = it
                    .pointer("/workPresented/genre")
                    .and_then(|v| v.as_str())
                    .map(decode_html_entities)
                    .filter(|g| !g.is_empty() && !g.eq_ignore_ascii_case("diğer") && !g.eq_ignore_ascii_case("ulusal"));

                slots.push(EpgSlot {
                    title,
                    genre,
                    start_unix,
                    end_unix,
                    start_hm,
                    end_hm,
                });
            }
        }
    }

    slots.sort_by_key(|s| s.start_unix);
    slots.dedup_by(|a, b| a.start_unix == b.start_unix && a.title == b.title);
    slots
}

pub fn pick_epg_now(channel_id: &str, slots: &[EpgSlot], now_unix: u64) -> LiveEpgNow {
    let mut current: Option<EpgSlot> = None;
    let mut upcoming: Vec<EpgSlot> = Vec::new();
    for s in slots {
        if now_unix >= s.start_unix && now_unix < s.end_unix {
            current = Some(s.clone());
        } else if s.start_unix >= now_unix && upcoming.len() < 6 {
            upcoming.push(s.clone());
        }
    }
    let next = upcoming.first().cloned();
    LiveEpgNow {
        channel_id: channel_id.to_string(),
        current,
        next,
        upcoming,
        program_image: None,
        channel_logo: None,
    }
}

fn extract_channel_og_logo(html: &str) -> Option<String> {
    let raw = og_image_regex().captures(html)?.get(1)?.as_str().trim();
    if !raw.starts_with("https://") || raw.len() >= 240 {
        return None;
    }
    let lower = raw.to_lowercase();
    if lower.contains("tvyayinakisi-logo") || lower.contains("cropped-icon") || lower.contains("favicon") {
        return None;
    }
    Some(raw.to_string())
}

fn fold_tr_words(input: &str) -> Vec<String> {
    let mut buf = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            'Ç' | 'ç' => buf.push('c'),
            'Ğ' | 'ğ' => buf.push('g'),
            'İ' | 'I' | 'ı' => buf.push('i'),
            'Ö' | 'ö' => buf.push('o'),
            'Ş' | 'ş' => buf.push('s'),
            'Ü' | 'ü' => buf.push('u'),
            c if c.is_ascii_alphanumeric() => buf.push(c.to_ascii_lowercase()),
            _ => buf.push(' '),
        }
    }
    buf.split_whitespace()
        .filter(|w| w.len() >= 2)
        .map(|w| w.to_string())
        .collect()
}

pub fn title_token_similarity(a: &str, b: &str) -> f32 {
    let wa = fold_tr_words(a);
    let wb = fold_tr_words(b);
    if wa.is_empty() || wb.is_empty() {
        return 0.0;
    }
    let mut matched = 0usize;
    for t in &wa {
        if wb.iter().any(|u| u == t || (t.len() >= 4 && u.len() >= 4 && (u.starts_with(t) || t.starts_with(u)))) {
            matched += 1;
        }
    }
    let denom = wa.len().max(wb.len()) as f32;
    (matched as f32) / denom
}

/// Skips generic news/weather/sports bulletins so we never show an unrelated poster (falls back to channel logo instead).
pub fn is_generic_tv_bulletin(title: &str, channel_name: &str) -> bool {
    let words = fold_tr_words(title);
    if words.is_empty() {
        return true;
    }
    let joined = words.join(" ");
    let ch_joined = fold_tr_words(channel_name).join(" ");
    if !ch_joined.is_empty() && (joined == ch_joined || joined == format!("{ch_joined} tv")) {
        return true;
    }
    let exact_generic = [
        "haber", "haberler", "ana haber", "haber merkezi", "gun ortasi", "atv gun ortasi",
        "kahvalti haberleri", "hava durumu", "spor manset", "spor ajansi", "spor bulteni",
        "spor haberleri", "piyasalar", "piyasa ekrani", "fokus", "gundem", "ajans bugun",
        "satir basi", "para gundem", "bulten", "ekonomi", "yayin akisi", "istiklal marsi",
        "gece haberleri", "sabah haberleri", "ogle haberleri", "aksam haberleri", "son dakika",
        "canli yayin", "tekrar", "reklam", "spor", "evde", "renkler", "isaretler",
        "gunun ozeti", "sirket raporu", "yeni gun", "ajans", "ozet",
    ];
    if exact_generic.iter().any(|g| joined == *g) {
        return true;
    }
    let prefix_generic = [
        "ana haber", "haber bulteni", "hava durumu", "spor bulteni", "gun ortasi",
        "piyasa ", "almanak ", "mobilite ", "haber ", "spor ", "ekonomi ", "gundem ",
    ];
    prefix_generic.iter().any(|p| joined.contains(p))
}

pub fn resize_imdb_image_url(url: &str) -> String {
    if url.contains("m.media-amazon.com/images/") && url.ends_with("._V1_.jpg") {
        url.replace("._V1_.jpg", "._V1_UX512_.jpg")
    } else {
        url.to_string()
    }
}

/// Resolves crisp official artwork (TVMaze -> IMDb Amazon CDN) for a live TV program with 14-day SQLite caching.
pub async fn resolve_program_artwork(
    client: &Client,
    db: &AppDb,
    program_title: &str,
    channel_name: &str,
) -> Option<String> {
    if is_generic_tv_bulletin(program_title, channel_name) {
        return None;
    }
    let words = fold_tr_words(program_title);
    if words.is_empty() {
        return None;
    }
    let cache_key = format!("epg_art_v2:{}", words.join("_"));
    if let Some((cached, is_fresh)) = db.cache_get(&cache_key) {
        if is_fresh {
            return if cached == "__NONE__" { None } else { Some(cached) };
        }
    }

    // Tier 1: TVMaze single-search (exact Turkish titles like "Yaprak Dökümü", "Sefirin Kızı", "Kral Şakir", "Seksenler")
    let tvm_url = format!(
        "https://api.tvmaze.com/singlesearch/shows?q={}",
        urlencoding::encode(program_title.trim())
    );
    if let Ok(resp) = client
        .get(&tvm_url)
        .header("User-Agent", LIVE_UA)
        .timeout(Duration::from_millis(2600))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<Value>().await {
                let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let img = val
                    .pointer("/image/medium")
                    .or_else(|| val.pointer("/image/original"))
                    .and_then(|v| v.as_str());
                if let Some(u) = img {
                    if u.starts_with("https://") && u.len() < 240 && title_token_similarity(program_title, name) >= 0.50 {
                        db.cache_set(&cache_key, u, 86_400 * 14);
                        return Some(u.to_string());
                    }
                }
            }
        }
    }

    // Tier 2: IMDb Suggestion API (Amazon CDN — covers Turkish daytime shows like Müge Anlı, Esra Erol'da, Gel Konuşalım, Gelinim Mutfakta, Çağla ile Yeni Bir Gün!)
    let imdb_q = words.join("_");
    let imdb_url = format!(
        "https://v3.sg.media-imdb.com/suggestion/x/{}.json",
        urlencoding::encode(&imdb_q)
    );
    if let Ok(resp) = client
        .get(&imdb_url)
        .header("User-Agent", LIVE_UA)
        .timeout(Duration::from_millis(2600))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<Value>().await {
                if let Some(first) = val.get("d").and_then(|v| v.as_array()).and_then(|a| a.first()) {
                    let id = first.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let label = first.get("l").and_then(|v| v.as_str()).unwrap_or("");
                    let qid = first.get("qid").and_then(|v| v.as_str()).unwrap_or("");
                    let cast = first.get("s").and_then(|v| v.as_str()).unwrap_or("");
                    let raw_img = first.pointer("/i/imageUrl").and_then(|v| v.as_str());
                    let is_media_kind = matches!(qid, "tvSeries" | "tvMiniSeries" | "movie" | "tvMovie" | "tvSpecial");
                    if id.starts_with("tt") && is_media_kind {
                        let sim = title_token_similarity(program_title, label);
                        let has_tr_cast = cast.chars().any(|c| matches!(c, 'ğ' | 'Ğ' | 'ş' | 'Ş' | 'ı' | 'İ' | 'ö' | 'Ö' | 'ü' | 'Ü' | 'ç' | 'Ç'));
                        // Strict accuracy: require strong title overlap (>= 0.50), OR Turkish-cast TV series with >= 2 query words (handles official EN translations like "Sefirin Kızı" -> "The Ambassador's Daughter" without matching random shows!)
                        let ok_match = sim >= 0.50 || (qid == "tvSeries" && words.len() >= 2 && has_tr_cast && label.chars().count() <= 45);
                        if ok_match {
                            if let Some(u) = raw_img {
                                if u.starts_with("https://") {
                                    let resized = resize_imdb_image_url(u);
                                    if resized.len() < 245 {
                                        db.cache_set(&cache_key, &resized, 86_400 * 14);
                                        return Some(resized);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    db.cache_set(&cache_key, "__NONE__", 86_400);
    None
}

async fn load_or_fetch_epg_page(
    client: &Client,
    db: &AppDb,
    channel_id: &str,
    slug: &str,
    now: u64,
) -> Option<CachedEpgPage> {
    let cache_key = format!("epg_page_v2:{slug}");
    if let Some((raw, is_fresh)) = db.cache_get(&cache_key) {
        if is_fresh {
            if let Ok(page) = serde_json::from_str::<CachedEpgPage>(&raw) {
                let picked = pick_epg_now(channel_id, &page.slots, now);
                if picked.current.is_some() || picked.next.is_some() {
                    return Some(page);
                }
            }
        }
    }

    let url = format!("https://www.tvyayinakisi.com/{slug}/");
    let resp = client
        .get(&url)
        .header("User-Agent", LIVE_UA)
        .header("Accept-Language", "tr-TR,tr;q=0.9")
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let html = resp.text().await.ok()?;
    let slots = parse_tvyayinakisi_jsonld(&html);
    if slots.is_empty() {
        return None;
    }
    let channel_logo = extract_channel_og_logo(&html);
    let page = CachedEpgPage { slots, channel_logo };
    if let Ok(serialized) = serde_json::to_string(&page) {
        db.cache_set(&cache_key, &serialized, 7200);
    }
    Some(page)
}

pub async fn fetch_channel_epg_now(
    client: &Client,
    db: &AppDb,
    channel_id: &str,
    channel_name: &str,
) -> Option<LiveEpgNow> {
    let slug = channel_epg_slug(channel_id, channel_name)?;
    let now = now_unix_secs();
    let page = load_or_fetch_epg_page(client, db, channel_id, &slug, now).await?;
    let mut epg = pick_epg_now(channel_id, &page.slots, now);
    epg.channel_logo = page.channel_logo;
    if let Some(ref cur) = epg.current {
        epg.program_image = resolve_program_artwork(client, db, &cur.title, channel_name).await;
    }
    Some(epg)
}

pub async fn fetch_epg_batch(
    client: &Client,
    db: Arc<AppDb>,
    channels: Vec<(String, String)>,
) -> HashMap<String, LiveEpgNow> {
    let sem = Arc::new(Semaphore::new(6));
    let mut handles = Vec::with_capacity(channels.len());
    for (cid, cname) in channels.into_iter().take(48) {
        let cli = client.clone();
        let db_c = Arc::clone(&db);
        let sem_c = sem.clone();
        handles.push(tokio::spawn(async move {
            let _permit = sem_c.acquire().await.ok();
            let res = fetch_channel_epg_now(&cli, &db_c, &cid, &cname).await;
            (cid, res)
        }));
    }
    let mut out = HashMap::new();
    for h in handles {
        if let Ok((cid, Some(epg))) = h.await {
            out.insert(cid, epg);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_curated_turkish_catalog_prioritizes_atv() {
        let list = curated_turkish_channels();
        assert!(list.len() >= 40);
        assert_eq!(list[0].id, "tr-atv");
        assert_eq!(list[0].name, "ATV");
        assert_eq!(list[0].sources[0].kind, "tmgrup");
        assert!(list.iter().any(|c| c.id == "tr-trtcocuk" && c.category == "cocuk" && c.quality == "2K"));
        assert!(list.iter().any(|c| c.id == "tr-minikago" && c.category == "cocuk"));
        assert!(list.iter().any(|c| c.id == "tr-trt1" && c.quality == "2K"));
    }

    #[test]
    fn test_parse_m3u_playlist() {
        let sample = "#EXTM3U\n\
            #EXTINF:-1 tvg-logo=\"https://img.test/atv.png\" group-title=\"Ulusal\",ATV HD 1080p\n\
            https://example.com/atv/master.m3u8\n\
            #EXTINF:-1 group-title=\"Spor\",TRT Spor 4K\n\
            https://example.com/trtspor/master.m3u8\n";
        let chans = parse_m3u_playlist(sample);
        assert_eq!(chans.len(), 2);
        assert_eq!(chans[0].name, "ATV HD 1080p");
        assert_eq!(chans[0].quality, "1080p");
        assert_eq!(chans[0].logo.as_deref(), Some("https://img.test/atv.png"));
        assert_eq!(chans[1].quality, "4K");
    }

    #[test]
    fn test_iso8601_unix_parser_and_slugs() {
        let (ts_trt, hm_trt) = parse_iso8601_unix("2026-12-31T10:00:00+03:00").unwrap();
        let (ts_utc, hm_utc) = parse_iso8601_unix("2026-12-31T07:00:00Z").unwrap();
        assert_eq!(ts_trt, ts_utc);
        assert_eq!(hm_trt, "10:00");
        assert_eq!(hm_utc, "07:00");

        let (ts_end, hm_end) = parse_iso8601_unix("2026-12-31T13:00:00+03:00").unwrap();
        assert_eq!(ts_end - ts_trt, 3 * 3600);
        assert_eq!(hm_end, "13:00");

        assert_eq!(channel_epg_slug("tr-atv", "ATV").as_deref(), Some("atv-yayin-akisi"));
        assert_eq!(channel_epg_slug("tr-trtspor-yildiz", "TRT Spor Yıldız").as_deref(), Some("trt-spor-yildiz-yayin-akisi"));
        assert_eq!(channel_epg_slug("custom-1", "Sözcü TV HD 1080p").as_deref(), Some("sozcu-tv-yayin-akisi"));
        assert_eq!(channel_epg_slug("custom-2", "beIN Sports 1 FHD").as_deref(), Some("bein-sports-1-yayin-akisi"));
    }

    #[test]
    fn test_parse_tvyayinakisi_jsonld_and_pick_now() {
        let sample_html = r#"
          <html><head>
          <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@graph": [
              {
                "@type": "ItemList",
                "itemListElement": [
                  {
                    "@type": "ListItem",
                    "position": 1,
                    "item": {
                      "@type": "BroadcastEvent",
                      "name": "Müge Anlı ile Tatlı Sert",
                      "workPresented": { "@type": "CreativeWork", "name": "Müge Anlı ile Tatlı Sert", "genre": "Reality" },
                      "startDate": "2026-12-31T10:00:00+03:00",
                      "endDate": "2026-12-31T13:00:00+03:00"
                    }
                  },
                  {
                    "@type": "ListItem",
                    "position": 2,
                    "item": {
                      "@type": "BroadcastEvent",
                      "name": "Esra Erol&#039;da",
                      "workPresented": { "@type": "CreativeWork", "name": "Esra Erol&#039;da", "genre": "Reality" },
                      "startDate": "2026-12-31T13:00:00+03:00",
                      "endDate": "2026-12-31T16:00:00+03:00"
                    }
                  }
                ]
              }
            ]
          }
          </script>
          </head><body></body></html>
        "#;
        let slots = parse_tvyayinakisi_jsonld(sample_html);
        assert_eq!(slots.len(), 2);
        assert_eq!(slots[0].title, "Müge Anlı ile Tatlı Sert");
        assert_eq!(slots[1].title, "Esra Erol'da");

        // At 11:15 TRT -> Müge Anlı is current, Esra Erol'da is next
        let (now_1115, _) = parse_iso8601_unix("2026-12-31T11:15:00+03:00").unwrap();
        let epg = pick_epg_now("tr-atv", &slots, now_1115);
        assert_eq!(epg.current.as_ref().unwrap().title, "Müge Anlı ile Tatlı Sert");
        assert_eq!(epg.current.as_ref().unwrap().start_hm, "10:00");
        assert_eq!(epg.current.as_ref().unwrap().end_hm, "13:00");
        assert_eq!(epg.next.as_ref().unwrap().title, "Esra Erol'da");

        // At 13:05 TRT -> automatically switches to Esra Erol'da
        let (now_1305, _) = parse_iso8601_unix("2026-12-31T13:05:00+03:00").unwrap();
        let epg2 = pick_epg_now("tr-atv", &slots, now_1305);
        assert_eq!(epg2.current.as_ref().unwrap().title, "Esra Erol'da");
        assert!(epg2.next.is_none());
    }

    #[test]
    fn test_program_artwork_filtering_and_similarity() {
        assert!(is_generic_tv_bulletin("Spor Manşet", "TRT Spor"));
        assert!(is_generic_tv_bulletin("Haber Merkezi", "NTV"));
        assert!(is_generic_tv_bulletin("atv Gün Ortası", "ATV"));
        assert!(is_generic_tv_bulletin("Halk Tv", "Halk TV"));
        assert!(!is_generic_tv_bulletin("Müge Anlı ile Tatlı Sert", "ATV"));
        assert!(!is_generic_tv_bulletin("Yaprak Dökümü", "Kanal D"));
        assert!(!is_generic_tv_bulletin("Kral Şakir", "Cartoon Network"));

        assert!(title_token_similarity("Müge Anlı ile Tatlı Sert", "Müge Anli ile Tatli Sert") >= 0.99);
        assert!(title_token_similarity("Esra Erol'da", "Esra Erol'la") >= 0.50);
        assert_eq!(title_token_similarity("Spor Manşet", "30 Nights of Paranormal Activity"), 0.0);

        assert_eq!(
            resize_imdb_image_url("https://m.media-amazon.com/images/M/MV5BTEST._V1_.jpg"),
            "https://m.media-amazon.com/images/M/MV5BTEST._V1_UX512_.jpg"
        );
    }
}
