<div align="center">

<img src="ui/assets/zapcine-logo.png" width="112" alt="ZapCine Logo">

# ZapCine

**Rust Backend + Tauri v2 + Native `libmpv` 4K HDR Desktop Media Center for Windows**

[Türkçe](README.md) · **English**

<br>

[![Download Windows Setup](https://img.shields.io/badge/⬇_DOWNLOAD_(Windows_Setup)-ZapCine--Setup.exe-dc1a28?style=for-the-badge)](https://github.com/Zaptomark/zapcine/releases/latest/download/ZapCine-Setup.exe)
[![Portable ZIP](https://img.shields.io/badge/📦_Portable_ZIP-v4.0.5-1f6feb?style=for-the-badge)](https://github.com/Zaptomark/zapcine/releases/latest/download/ZapCine-Windows-x64-Portable.zip)
[![All Releases](https://img.shields.io/badge/🏷️_Releases-All_Versions-10b981?style=for-the-badge)](https://github.com/Zaptomark/zapcine/releases)

<br>

![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011%20x64-18181b?style=flat-square&logo=windows&logoColor=white)
![Rust](https://img.shields.io/badge/Backend-Rust%20%2B%20Tauri%20v2-18181b?style=flat-square&logo=rust&logoColor=e50914)
![Player](https://img.shields.io/badge/Video-libmpv%204K%20HDR%20%2F%20Dolby%20Vision-18181b?style=flat-square)
[![Security](https://img.shields.io/badge/Security-Argon2id%20%2B%20AES--256--GCM%20%2B%20DPAPI-18181b?style=flat-square)](SECURITY.md)
[![License](https://img.shields.io/badge/License-MIT-18181b?style=flat-square)](LICENSE)

</div>

---

**ZapCine** is a standalone, **local-first** 4K HDR desktop media center for Windows requiring **no mandatory account**, **no Node.js**, and **no external daemon**.

It brings together an embedded hardware-accelerated `libmpv` video engine, a **pure-Rust P2P (`librqbit`) BitTorrent-to-HTTP streamer (zero Node.js)**, an independent catalog and metadata engine, an audio-synced **Subtitle Studio v4**, real-time GPU GLSL upscaling (**Anime4K / FSRCNNX / AMD CAS**), an optional **BYO M3U / M3U8 Live TV player module**, a zero-bundler Vanilla JS/CSS interface, and **Zero-Knowledge end-to-end encrypted vault sync**.

---

## Install in 30 Seconds (For Users)

No compiler or extra runtime is required — `libmpv`, `FFmpeg`, and GPU GLSL shaders are bundled in the official release packages:

1. Download **[`ZapCine-Setup.exe`](https://github.com/Zaptomark/zapcine/releases/latest/download/ZapCine-Setup.exe)** from **[Releases](https://github.com/Zaptomark/zapcine/releases/latest)** *(or extract `ZapCine-Windows-x64-Portable.zip` and run `ZapCine.exe` directly)*.
2. Double-click `ZapCine-Setup.exe` and complete the setup wizard.
3. Launch **ZapCine** and start immediately:
   - Drag and drop local 4K HDR `.mkv` / `.mp4` files or scan local/external media folders,
   - Connect any standard HTTP+JSON `manifest.json` open media or subtitle addon locally,
   - Optionally enable the **Live TV / M3U Player Module** in Settings to import your own legal `.m3u` / `.m3u8` playlists with PiP & GPU upscaling,
   - Optionally enable **Zero-Knowledge E2EE Vault Sync** in Settings to back up your addons, library, and preferences across PCs.

> **Windows SmartScreen Notice:** Because ZapCine is an independent open-source release without a paid EV code-signing certificate, Windows may show *"Windows protected your PC"* on first launch. Click **More info → Run anyway**, and feel free to verify the download against `SHA256SUMS.txt` on the Release page.

---

## Visual Tour

### Home — Bento Hero, Continue Watching & Upcoming Season Radar
<img src="docs/images/tour-home.jpg" width="900" alt="ZapCine Home">

### Discover — Mood Presets, Platform Catalogs & Smart Filters
<img src="docs/images/tour-discover.jpg" width="900" alt="ZapCine Discover">

### Series & Movie Detail — HD Episode Stills, Ratings & Trailers
<img src="docs/images/tour-detail.jpg" width="900" alt="ZapCine Detail Page and HD Episode Previews">

### ZapCine Account — Zero-Knowledge End-to-End Encrypted Cloud Vault
<img src="docs/images/tour-vault.jpg" width="900" alt="ZapCine Zero-Knowledge Account Vault">

---

## Key Features

| Area | Highlights |
| :--- | :--- |
| **Native Embedded `libmpv` 4K HDR** | Hardware-decoded (`d3d11va`) 4K HDR10 / Dolby Vision playback inside a direct Win32 child HWND, atomic flicker-free borderless fullscreen (`F` / `F11`), dual-monitor targeting, optional separate MPV window mode, and drag-and-drop `.mkv`/`.mp4` playback. |
| **Real-Time GPU GLSL Upscaling** | Live toggleable **Anime4K** (`Mode A/B/C`, `HQ`), **FSRCNNX x2**, **AMD FidelityFX CAS**, **Deband**, **Deinterlace**, color presets, and auto Anime4K on kids/cartoon channels for both VOD and Live TV (`Ctrl+Shift+U`, `I` for Stats for Nerds). |
| **100% Pure-Rust P2P Engine (`librqbit`)** | Embedded sequential BitTorrent-to-HTTP `206 Partial Content` Range server (`127.0.0.1:11470`) compiled straight into the Rust binary — no Node.js sidecar, no external daemon. Direct HTTP streams play immediately. |
| **Independent Catalog & Open Addons** | Built-in IMDb GraphQL + TVMaze schedules + optional TMDB API key. Install any standard HTTP+JSON `manifest.json` addon locally ([docs/ADDON_PROTOCOL.md](docs/ADDON_PROTOCOL.md)) with parallel Rust latency benchmarking. |
| **Subtitle Studio v5 (Pure Rust)** | Modular subtitle provider plugins (**OpenSubtitles v3 + 64-bit Hash**, opt-in **Gestdown / Addic7ed JSON API**, **SubSense**, or any standard HTTP+JSON `manifest.json` subtitle addon), cross-provider deduplication, recap-safe **FFmpeg audio-waveform VAD alignment**, automatic hybrid recap patching, piecewise act drift repair, 2-point FPS snapping, and zero-token sentence-stitched `EN → TR` translation. |
| **Zero-Knowledge Encrypted Vault Sync** | Works 100% locally in SQLite by default, or create a **ZapCine Account** protected by **Argon2id (64 MiB, 3 rounds) → HKDF-SHA256 → AES-256-GCM + Windows DPAPI** to sync addons, settings, library, progress, and Live TV favorites via a **private GitHub Secret Gist (\$0, serverless)**, a self-hosted **Cloudflare Workers Sync Server** ([sync-server/](sync-server/README.md)), or offline `.zcvault` files. |
| **Optional Live TV / M3U Module** | Opt-in toggleable `.m3u` / `.m3u8` player module (disabled by default, zero pre-loaded broadcaster channels). Import your own legal playlists via URL or local file with favorites, custom ordering, Picture-in-Picture (`Alt+P`), and real-time GPU upscaling. |
| **Local Disk, Trakt, Discord & Auto-Update** | Offline local/external drive 4K MKV scanner, two-way **Trakt.tv** scrobbling, **Discord Rich Presence** with live progress & artwork, LAN **Mobile QR Wi-Fi Remote**, **Watch Party**, **in-app GitHub Releases update checker**, and an optional one-time Stremio import bridge. |

---

## Architecture & Security

```mermaid
flowchart LR
    UI["Vanilla ES Modules UI<br/>(Zero Bundler · Instant Boot)"] <--> IPC["Tauri v2 IPC + Native Win32<br/>(Embedded HWND · Borderless Fullscreen)"]
    IPC --> MPV["libmpv (d3d11va / gpu-next)<br/>4K HDR · Dolby Vision · GLSL Shaders"]
    IPC --> P2P["Pure-Rust P2P (librqbit v9)<br/>HTTP 206 Range Streamer · Zero Node.js"]
    IPC --> CAT["Independent Catalog & Subtitle Studio<br/>IMDb GraphQL · TVMaze · FFmpeg VAD"]
    IPC --> DB["Local SQLite + Windows DPAPI<br/>Argon2id + AES-256-GCM E2EE Vault"]
```

- **Zero-Knowledge E2EE ([SECURITY.md](SECURITY.md)):** Your master password and `vault_key` never leave your device. Remote storage only receives an opaque AES-256-GCM envelope bound with AAD (`ZCVAULT1|username|rev`).
- **Windows DPAPI Local Lock:** Local session keys are never stored in plaintext inside SQLite; they are sealed to the current Windows user & machine via `CryptProtectData`.
- **Strict Sync Allowlist:** Caches, local filesystem paths, third-party auth sessions, and media files are never uploaded.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Space` / `K` | Play / Pause |
| `F` / `F11` | Toggle Borderless Fullscreen |
| `←` / `→` / `↑` / `↓` | Seek / Volume |
| `Alt+S` | Subtitle Studio v4 |
| `G` / `H` | Subtitle Sync (`-100 ms` / `+100 ms`) |
| `Ctrl+Shift+U` | Cycle GPU GLSL Upscaling Shader |
| `I` | Toggle Stats for Nerds (codec, resolution, active shader) |
| `O` / `E` | Episode X-Ray Cast / In-Player Episodes Drawer |
| `Alt+P` | Toggle Mini Picture-in-Picture |
| `Hold X` | Temporary `2×` Playback Speed |
| `Shift+Z` / `Shift+G` | Cinema Aspect Zoom / Night & Dialogue Boost |
| `F12` | Capture 4K Screenshot |
| `Ctrl+K` | Global Command Palette |

---

<details>
<summary><b>For Developers: Building from Source (Windows)</b></summary>

### Prerequisites
- [Rust (stable)](https://rustup.rs/) with MSVC Build Tools (`x86_64-pc-windows-msvc`)
- [7-Zip](https://www.7-zip.org/) (used by `scripts/fetch-runtime.ps1` to extract official `libmpv-2.dll`)
- Microsoft Edge WebView2 Runtime (preinstalled on Windows 10/11)

### 1. Fetch External Runtime Binaries & Shaders
Third-party binaries (`libmpv-2.dll`, `ffmpeg.exe`, `ffprobe.exe`, GLSL shaders) are excluded from Git. Fetch them from official upstream releases:

```powershell
./scripts/fetch-runtime.ps1
```

### 2. Run Unit Tests & Build Release

```powershell
cd src-tauri
cargo test --lib
cargo build --release
Copy-Item target/release/zapcine.exe ../release/ZapCine.exe
```

</details>

---

## Legal Disclaimer

ZapCine is an open-source **media player, metadata browser, and local library organizer**.
- This repository **does not host, index, distribute, or bundle any copyrighted movies, TV shows, or unauthorized third-party streaming addons**.
- ZapCine ships with **zero pre-loaded TV channels or broadcaster stream URLs**; the optional Live TV module only plays user-imported `.m3u` / `.m3u8` playlists.
- Users are solely responsible for complying with all applicable copyright and local laws regarding any local files, M3U playlists, or third-party `manifest.json` addons they choose to connect.

---

## Security, Contributing & License

- Security policy & threat model: [SECURITY.md](SECURITY.md)
- Contributing guide: [CONTRIBUTING.md](CONTRIBUTING.md)
- Released under the [MIT License](LICENSE). See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for upstream component notices.
