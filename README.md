<div align="center">

<img src="ui/assets/zapcine-logo.png" width="112" alt="ZapCine Logo">

# ZapCine

**Windows için Rust Backend + Tauri v2 + Gömülü `libmpv` 4K HDR Masaüstü Medya Merkezi**

**Türkçe** · [English](README.en.md)

<br>

[![Windows Kurulum İndir](https://img.shields.io/badge/⬇_İNDİR_(Windows_Setup)-ZapCine--Setup.exe-dc1a28?style=for-the-badge)](https://github.com/Zaptomark/zapcine/releases/latest/download/ZapCine-Setup.exe)
[![Taşınabilir Sürüm](https://img.shields.io/badge/📦_Taşınabilir_(Portable_ZIP)-v4.0.6-1f6feb?style=for-the-badge)](https://github.com/Zaptomark/zapcine/releases/latest/download/ZapCine-Windows-x64-Portable.zip)
[![Tüm Sürümler](https://img.shields.io/badge/🏷️_Releases-Tüm_Sürümler-10b981?style=for-the-badge)](https://github.com/Zaptomark/zapcine/releases)

<br>

![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-18181b?style=flat-square&logo=windows&logoColor=white)
![Rust](https://img.shields.io/badge/Backend-Rust%20%2B%20Tauri%20v2-18181b?style=flat-square&logo=rust&logoColor=e50914)
![Player](https://img.shields.io/badge/Video-libmpv%204K%20HDR%20%2F%20Dolby%20Vision-18181b?style=flat-square)
[![Security](https://img.shields.io/badge/Security-Argon2id%20%2B%20AES--256--GCM%20%2B%20DPAPI-18181b?style=flat-square)](SECURITY.md)
[![License](https://img.shields.io/badge/License-MIT-18181b?style=flat-square)](LICENSE)

</div>

---

**ZapCine**, hiçbir zorunlu hesap, Node.js veya harici yardımcı program gerektirmeden çalışan, tamamen **yerel öncelikli (Local-First)** bir 4K HDR sinema ve medya merkezidir.

Gömülü donanım hızlandırmalı `libmpv` oynatıcısını, **Node.js gerektirmeyen saf Rust P2P (`librqbit`) akış motorunu**, ses dalgasından otomatik hizalama yapan **Altyazı Stüdyosu v4**'ü, gerçek zamanlı GPU GLSL upscaling'i (**Anime4K / FSRCNNX / AMD CAS**), opsiyonel **M3U / M3U8 Canlı TV oynatıcı modülünü**, hafif Vanilla JS/CSS arayüzünü ve **Zero-Knowledge uçtan uca şifreli bulut kasasını** tek bir hızlı uygulamada birleştirir.

---

## 30 Saniyede Kurulum (Son Kullanıcılar İçin)

Kod derlemeye veya ekstra araç yüklemeye **gerek yoktur**. `libmpv`, `FFmpeg` ve GPU GLSL shader paketlerinin tamamı kurulum paketine dahildir:

1. **[Releases](https://github.com/Zaptomark/zapcine/releases/latest)** sayfasından **[`ZapCine-Setup.exe`](https://github.com/Zaptomark/zapcine/releases/latest/download/ZapCine-Setup.exe)** dosyasını indir *(veya kurulumsuz kullanım için `ZapCine-Windows-x64-Portable.zip` dosyasını çıkarıp `ZapCine.exe`'yi aç)*.
2. `ZapCine-Setup.exe` dosyasına çift tıklayıp kurulum sihirbazından **Kurulumu Başlat**'a bas.
3. Uygulama açıldığında doğrudan:
   - Bilgisayarındaki `.mkv` / `.mp4` dosyalarını pencereye sürükleyip 4K HDR oynatabilir,
   - **Eklentiler** sekmesinden standart `manifest.json` adresleriyle kendi açık medya/altyazı eklentilerini ekleyebilir,
   - İstersen **Ayarlar → Canlı TV / M3U Oynatıcı Modülü**'nü açarak kendi yasal `.m3u` / `.m3u8` listelerini PiP & GPU Upscaling ile izleyebilir,
   - İstersen **Ayarlar → ZapCine Hesabı** üzerinden tüm eklenti, kitaplık ve ayarlarını uçtan uca şifreli olarak yedekleyebilirsin.

> **Windows SmartScreen Notu:** ZapCine bağımsız, açık kaynaklı ve ücretli kod imzalama sertifikası içermeyen bir uygulamadır. Windows ilk çalıştırmada *"Windows bilgisayarınızı korudu"* uyarısı gösterirse **Ek bilgi → Yine de çalıştır** diyerek devam edebilir, dilersen Releases sayfasındaki `SHA256SUMS.txt` dosyasıyla indirmenin doğruluğunu kontrol edebilirsin.

---

## Görsel Tur

### Ana Sayfa — Bento Vitrin, Kaldığın Yerden Devam Et & Yeni Sezon Radarı
<img src="docs/images/tour-home.jpg" width="900" alt="ZapCine Ana Sayfa">

### Keşfet — Ruh Hali, Platform Katalogları & Akıllı Filtreler
<img src="docs/images/tour-discover.jpg" width="900" alt="ZapCine Keşfet">

### Detay Sayfası — HD Bölüm Önizlemeleri, Türkçe Özetler & Fragmanlar
<img src="docs/images/tour-detail.jpg" width="900" alt="ZapCine Detay ve HD Bölüm Önizlemeleri">

### ZapCine Hesabı — Zero-Knowledge Uçtan Uca Şifreli Bulut Kasa
<img src="docs/images/tour-vault.jpg" width="900" alt="ZapCine Şifreli Hesap ve Bulut Kasa">

---

## Neler Sunar?

| Özellik | Detay |
| :--- | :--- |
| **Gömülü 4K HDR `libmpv` Oynatıcı** | Donanım hızlandırmalı (`d3d11va`) 4K HDR10 / Dolby Vision oynatma, doğrudan Win32 child HWND gömülü tasarım, titreşimsiz atomik tam ekran (`F` / `F11`), çift monitör hedefleme, opsiyonel ayrı MPV penceresi ve sürükle-bırak `.mkv`/`.mp4` desteği. |
| **Gerçek Zamanlı GPU GLSL Upscaling** | Hem film/dizide hem Canlı TV'de anlık geçişli **Anime4K** (`Mode A/B/C`, `HQ`), **FSRCNNX x2**, **AMD FidelityFX CAS**, **Deband**, **Deinterlace**, canlı renk profilleri ve çizgi film kanallarında otomatik Anime4K (`Ctrl+Shift+U`, istatistikler için `I`). |
| **%100 Saf Rust P2P Motoru (`librqbit`)** | Node.js veya harici servis olmadan uygulama içine gömülü ardışık BitTorrent → HTTP `206 Partial Content` Range akış sunucusu (`127.0.0.1:11470`). Doğrudan HTTP bağlantıları ise anında açılır. |
| **Bağımsız Katalog & Açık Eklentiler** | IMDb GraphQL + TVMaze yayın takvimi + opsiyonel TMDB API anahtarıyla tamamen bağımsız çalışır. Standart HTTP+JSON `manifest.json` protokolüne uyan tüm açık eklentileri ([docs/ADDON_PROTOCOL.md](docs/ADDON_PROTOCOL.md)) yerel olarak kurar ve Rust hız testi uygular. |
| **Altyazı Stüdyosu v5 (Saf Rust)** | Modüler altyazı sağlayıcı eklentileri (**OpenSubtitles v3 + 64-bit Hash**, opsiyonel **Gestdown / Addic7ed API**, **SubSense** veya herhangi bir açık `manifest.json` altyazı eklentisi), çapraz kaynak kopya temizleyici, özet-korumalı **FFmpeg ses dalgası (VAD) senkronu**, otomatik hibrit özet yaması, perde bazlı kayma onarımı, 2 noktalı FPS yakalama ve 0-token cümle birleştirmeli `EN → TR` çeviri. |
| **ZapCine Hesabı & Zero-Knowledge Şifreli Kasa** | Hesapsız %100 yerel çalışır; istersen **Argon2id (64 MiB) → HKDF-SHA256 → AES-256-GCM + Windows DPAPI** korumalı hesabını açıp eklentilerini, ayarlarını, kitaplığını ve favorilerini **ücretsiz gizli GitHub Gist**, kendi **Cloudflare Workers** sunucun ([sync-server/](sync-server/README.md)) veya çevrimdışı `.zcvault` dosyasıyla şifreli eşitleyebilirsin. |
| **Opsiyonel Canlı TV / M3U Oynatıcı Modülü** | Ayarlardan açılıp kapatılabilen (varsayılan kapalı) dahili `.m3u` / `.m3u8` oynatıcı. Dahili yayıncı kanalı barındırmaz; kendi yasal M3U URL veya yerel dosyalarını favoriler, özel sıralama, Mini PiP (`Alt+P`) ve GPU Upscaling ile oynatır. |
| **Yerel Disk, Trakt, Discord & Otomatik Güncelleme** | Harici/yerel disk 4K MKV tarayıcı, **Trakt.tv** iki yönlü otomatik scrobble, afiş ve canlı ilerleme çubuklu **Discord Rich Presence**, telefon için **Wi-Fi QR Kumanda**, **Watch Party**, **uygulama içi GitHub Releases güncelleme denetleyicisi** ve opsiyonel tek seferlik Stremio içe aktarma köprüsü. |

---

## Mimari & Güvenlik

```mermaid
flowchart LR
    UI["Vanilla ES Modules UI<br/>(Sıfır Bundler · Anında Açılış)"] <--> IPC["Tauri v2 IPC + Native Win32<br/>(Gömülü HWND · Borderless Tam Ekran)"]
    IPC --> MPV["libmpv (d3d11va / gpu-next)<br/>4K HDR · Dolby Vision · GLSL Shaders"]
    IPC --> P2P["Saf Rust P2P (librqbit v9)<br/>HTTP 206 Range Akış · Sıfır Node.js"]
    IPC --> CAT["Bağımsız Katalog & Altyazı Stüdyosu<br/>IMDb GraphQL · TVMaze · FFmpeg VAD"]
    IPC --> DB["Yerel SQLite + Windows DPAPI<br/>Argon2id + AES-256-GCM E2EE Kasa"]
```

- **Zero-Knowledge E2EE ([SECURITY.md](SECURITY.md)):** Ana parolan ve kasa anahtarın (`vault_key`) cihazından asla çıkmaz. Buluta yalnızca AES-256-GCM ile şifrelenmiş kişisel yapılandırma ve yer imi zarfı gider.
- **Windows DPAPI Yerel Kilit:** Oturum belirteçleri SQLite içinde düz metin tutulmaz; Windows kullanıcı/makine anahtarıyla (`CryptProtectData`) şifrelenir.
- **Kapsam Sınırı:** Önbellekler, yerel klasör yolları, 3. parti oturum anahtarları ve medya dosyaları asla buluta gönderilmez.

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

<details>
<summary><b>Geliştiriciler İçin: Kaynak Koddan Derleme (Windows)</b></summary>

### Gereksinimler
- [Rust (stable)](https://rustup.rs/) + MSVC Build Tools (`x86_64-pc-windows-msvc`)
- [7-Zip](https://www.7-zip.org/) (`scripts/fetch-runtime.ps1` içinde resmi `libmpv-2.dll` arşivini açmak için)
- Microsoft Edge WebView2 Runtime (Windows 10/11'de yerleşik)

### 1. Harici Çalışma Zamanı Bileşenlerini İndir
Büyük üçüncü parti ikili dosyalar (`libmpv-2.dll`, `ffmpeg.exe`, `ffprobe.exe`, GLSL shader paketleri) Git deposunda tutulmaz; resmi kaynaklardan tek komutla indirilir:

```powershell
./scripts/fetch-runtime.ps1
```

### 2. Birim Testlerini Çalıştır & Derle

```powershell
cd src-tauri
cargo test --lib
cargo build --release
Copy-Item target/release/zapcine.exe ../release/ZapCine.exe
```

</details>

---

## Yasal Uyarı

ZapCine açık kaynaklı bir **medya oynatıcı, metadata tarayıcısı ve yerel kütüphane düzenleyicisidir**.
- Bu depo telifli film, dizi veya izinsiz üçüncü parti yayın eklentisi **barındırmaz, dizinlemez ve dağıtmaz**.
- Uygulama dahili televizyon kanalı veya yayıncı yayın adresi barındırmaz; opsiyonel Canlı TV modülü yalnızca kullanıcının kendi eklediği `.m3u`/`.m3u8` listelerini oynatır.
- Kullanıcılar kendi ekledikleri yerel dosyalardan, özel M3U listelerinden ve üçüncü parti `manifest.json` eklentilerinden yürürlükteki telif yasaları çerçevesinde kendileri sorumludur.

---

## Güvenlik, Katkı ve Lisans

- Güvenlik mimarisi ve açık bildirimi: [SECURITY.md](SECURITY.md)
- Katkı rehberi: [CONTRIBUTING.md](CONTRIBUTING.md)
- [MIT Lisansı](LICENSE) ile yayınlanmıştır. Üçüncü parti bileşen bildirimleri için [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) dosyasına bakın.
