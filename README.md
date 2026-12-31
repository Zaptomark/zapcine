<img src="ui/assets/zapcine-logo.png" width="84" align="right" alt="ZapCine">

# ZapCine

**Türkçe** · [English](README.en.md)

[![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-1f6feb?style=for-the-badge)](#kurulum-ve-derleme-windows)
[![Engine](https://img.shields.io/badge/Engine-Rust%20%2B%20Tauri%20v2-dc1a28?style=for-the-badge)](#mimari-bakış)
[![Player](https://img.shields.io/badge/Player-Native%20libmpv%204K%20HDR-10b981?style=for-the-badge)](#öne-çıkan-özellikler)
[![P2P](https://img.shields.io/badge/P2P-100%25%20Pure%20Rust%20(librqbit)-f59e0b?style=for-the-badge)](#mimari-bakış)
<br>
[![Security](https://img.shields.io/badge/Security-Argon2id%20%2B%20AES--256--GCM%20%2B%20DPAPI-8b5cf6?style=for-the-badge)](SECURITY.md)
[![Addons](https://img.shields.io/badge/Protocol-Open%20Media%20Addons-06b6d4?style=for-the-badge)](docs/ADDON_PROTOCOL.md)
[![Sync](https://img.shields.io/badge/Cloud%20Sync-Zero--Knowledge%20E2EE-14b8a6?style=for-the-badge)](sync-server/README.md)
[![License](https://img.shields.io/badge/License-MIT-64748b?style=for-the-badge)](LICENSE)

**ZapCine**, Windows için tamamen **saf Rust + Tauri v2 + gömülü `libmpv`** ile geliştirilmiş, **hesap zorunluluğu olmayan (Local-First)**, modern bir **4K HDR masaüstü medya merkezidir**.

Gömülü donanım hızlandırmalı 4K HDR / Dolby Vision video oynatıcısını, **Node.js gerektirmeyen %100 saf Rust P2P (`librqbit`) akış motorunu**, bağımsız katalog/metadata altyapısını, ses dalgasından otomatik senkron yapan **Altyazı Stüdyosu v4**'ü, gerçek zamanlı GPU GLSL yükseltmesini (**Anime4K / FSRCNNX / AMD CAS**), EPG destekli şifresiz ulusal Canlı TV'yi ve **Zero-Knowledge uçtan uca şifreli bulut kasasını** tek bir hafif uygulamada birleştirir.

---

## Mimari Bakış

```mermaid
flowchart LR
    UI["Vanilla ES Modules UI<br/>(Sıfır Bundler · Anında Açılış)"] <--> IPC["Tauri v2 IPC + Native Win32<br/>(Gömülü HWND · Borderless Tam Ekran)"]
    IPC --> MPV["libmpv (d3d11va / gpu-next)<br/>4K HDR · Dolby Vision · GLSL Shaders"]
    IPC --> P2P["Saf Rust P2P (librqbit v9)<br/>HTTP 206 Range Akış · Sıfır Node.js"]
    IPC --> CAT["Bağımsız Katalog & Altyazı Stüdyosu<br/>IMDb GraphQL · TVMaze · FFmpeg VAD"]
    IPC --> DB["Yerel SQLite + Windows DPAPI<br/>Argon2id + AES-256-GCM E2EE Kasa"]
```

---

## Öne Çıkan Özellikler

| Kategori | Neler Sunar? |
| :--- | :--- |
| **Gömülü 4K HDR `libmpv` Oynatıcı** | Donanım hızlandırmalı (`d3d11va`) 4K HDR10 / Dolby Vision oynatma, pencere içine gömülü doğrudan Win32 child HWND, atomik titreşimsiz tam ekran (`F` / `F11`), çift monitör hedefleme, opsiyonel ayrı MPV penceresi ve sürükle-bırak `.mkv`/`.mp4` oynatma. |
| **Gerçek Zamanlı GPU GLSL Upscaling** | Hem film/dizide hem Canlı TV'de anlık geçişli **Anime4K** (`Mode A/B/C`, `HQ`), **FSRCNNX x2**, **AMD FidelityFX CAS**, **Deband**, **Deinterlace**, canlı renk profilleri ve çocuk/çizgi film kanalları için otomatik Anime4K (`Ctrl+Shift+U`, istatistikler için `I`). |
| **%100 Saf Rust P2P Motoru (`librqbit`)** | Node.js veya harici yardımcı süreç olmadan uygulama içine gömülü ardışık BitTorrent → HTTP `206 Partial Content` akış sunucusu (`127.0.0.1:11470`). Doğrudan HTTP bağlantıları ise sunucusuz anında başlar. |
| **Bağımsız Katalog & Açık Eklenti Protokolü** | IMDb GraphQL + TVMaze yayın takvimi + opsiyonel TMDB API anahtarıyla bağımsız çalışır. Standart HTTP+JSON `manifest.json` adresleriyle çalışan tüm açık medya eklentilerini ([docs/ADDON_PROTOCOL.md](docs/ADDON_PROTOCOL.md)) yerel olarak kurar ve Rust hız testi uygular. |
| **Altyazı Stüdyosu v4 (Saf Rust)** | FFmpeg ses dalgasından **otomatik konuşma (VAD) hizalama**, parça parça (piecewise) reklam/sahne kayması düzeltme, 2 noktalı FPS kayması yakalama (`25 ↔ 23.976`), 4K Remux/WEB-DL sürüm skorlama, cümle birleştirmeli ücretsiz `EN → TR` çeviri, çift dil modu ve opsiyonel Gemini/DeepL/SubDL anahtarı desteği. |
| **ZapCine Hesabı & Zero-Knowledge Şifreli Kasa** | Hesapsız %100 yerel çalışır; istersen **Argon2id (64 MiB) → HKDF-SHA256 → AES-256-GCM + Windows DPAPI** korumalı hesabını açıp eklentilerini, ayarlarını, kitaplığını ve favorilerini **ücretsiz gizli GitHub Gist**, kendi **Cloudflare Workers** sunucun ([sync-server/](sync-server/README.md)) veya çevrimdışı `.zcvault` dosyasıyla şifreli eşitleyebilirsin. |
| **Canlı TV (Şifresiz Ulusal) & Özel M3U** | 49 resmi şifresiz ulusal kanal (TRT 2K QHD dahil), canlı EPG yayın akışı ve program afişleri, favori sabitleme, özel sıralama, Türkçe ses kanalı kilidi, Mini PiP (`Alt+P`) ve kendi `.m3u`/`.m3u8` listelerini içe aktarma. |
| **Yerel Disk, Trakt, Discord & Uzaktan Kumanda** | Harici/yerel disk 4K MKV tarayıcı, **Trakt.tv** iki yönlü otomatik scrobble, program/afiş/ilerleme çubuklu **Discord Rich Presence**, telefon için **Wi-Fi QR Kumanda**, **Watch Party** ve opsiyonel tek seferlik Stremio içe aktarma köprüsü. |

---

## Güvenlik & Gizlilik Özeti

Detaylı tehdit modeli ve kriptografik şartname için: [SECURITY.md](SECURITY.md)

- **Zero-Knowledge Uçtan Uca Şifreleme:** Parolan ve kasa anahtarın (`vault_key`) cihazından asla çıkmaz. Buluta yalnızca AES-256-GCM ile şifrelenmiş kişisel yapılandırma ve yer imi zarfı gönderilir.
- **Windows DPAPI Oturum Koruması:** Yerel oturum anahtarları SQLite içine düz metin yazılmaz; Windows kullanıcı/makine anahtarıyla (`CryptProtectData`) şifrelenir.
- **Dar Kapsamlı İzin Listesi (Allowlist):** Önbellekler, yerel dosya yolları, 3. parti oturum belirteçleri ve medya dosyaları asla buluta gönderilmez.

---

## Kurulum ve Derleme (Windows)

### Gereksinimler
- [Rust (stable)](https://rustup.rs/) + MSVC Build Tools (`x86_64-pc-windows-msvc`)
- [7-Zip](https://www.7-zip.org/) (`scripts/fetch-runtime.ps1` içinde resmi `libmpv-2.dll` arşivini açmak için)
- Microsoft Edge WebView2 Runtime (Windows 10/11'de yerleşik gelir)

### 1. Harici Çalışma Zamanı Bileşenlerini İndir
Depoyu hafif ve lisans açısından temiz tutmak için büyük üçüncü parti ikili dosyalar (`libmpv-2.dll`, `ffmpeg.exe`, `ffprobe.exe`, GLSL shader paketleri) Git'e eklenmez. Resmi kaynaklardan tek komutla indirmek için:

```powershell
./scripts/fetch-runtime.ps1
```

### 2. Birim Testlerini Çalıştır

```powershell
cd src-tauri
cargo test --lib
```

### 3. Release Derlemesi Oluştur

```powershell
cd src-tauri
cargo build --release
Copy-Item target/release/zapcine.exe ../release/ZapCine.exe
```

`release/ZapCine.exe` dosyasını taşınabilir olarak doğrudan çalıştırabilir veya `.github/workflows/release.yml` içindeki adımlarla tek dosyalık Windows kurulum sihirbazı (`ZapCine-Setup.exe`) oluşturabilirsin.

---

## Klavye Kısayolları

| Kısayol | İşlev |
| :--- | :--- |
| `Boşluk` / `K` | Oynat / Duraklat |
| `F` / `F11` | Çerçevesiz Tam Ekran Aç / Kapat |
| `←` / `→` / `↑` / `↓` | İleri-Geri Sar / Ses Seviyesi |
| `Alt+S` | Altyazı Stüdyosu v4 |
| `G` / `H` | Altyazı Senkronu (`-100 ms` / `+100 ms`) |
| `Ctrl+Shift+U` | GPU GLSL Upscaling Shader Değiştir |
| `I` | İstatistik Paneli (Kodek, Çözünürlük, Aktif Shader) |
| `O` / `E` | X-Ray (Bölüm Oyuncuları) / Bölümler Çekmecesi |
| `Alt+P` | Mini Oynatıcı (Picture-in-Picture) |
| `X` (basılı tut) | Geçici `2×` Hızlı Oynatma |
| `Shift+Z` / `Shift+G` | Sinema Zoom / Gece & Diyalog Modu |
| `F12` | 4K Ekran Görüntüsü Kaydet |
| `Ctrl+K` | Genel Komut Paleti |

---

## Yasal Uyarı

ZapCine açık kaynaklı bir **medya oynatıcı, metadata tarayıcısı ve yerel kütüphane düzenleyicisidir**.
- Bu depo telifli film, dizi veya izinsiz üçüncü parti yayın eklentisi **barındırmaz, dizinlemez ve dağıtmaz**.
- Yerleşik Canlı TV listesi yalnızca resmi ve şifresiz ulusal yayın akışlarını içerir.
- Kullanıcılar kendi ekledikleri yerel dosyalardan, özel M3U listelerinden ve üçüncü parti `manifest.json` eklentilerinden yürürlükteki telif yasaları çerçevesinde kendileri sorumludur.

---

## Güvenlik, Katkı ve Lisans

- Güvenlik mimarisi ve açık bildirimi: [SECURITY.md](SECURITY.md)
- Katkı rehberi: [CONTRIBUTING.md](CONTRIBUTING.md)
- [MIT Lisansı](LICENSE) ile yayınlanmıştır. Üçüncü parti bileşen bildirimleri için [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) dosyasına bakın.
