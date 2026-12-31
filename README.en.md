<img src="ui/assets/zapcine-logo.png" width="84" align="right" alt="ZapCine">

# ZapCine

[Türkçe](README.md) · **English**

[![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-1f6feb?style=for-the-badge)](#building-from-source-windows)
[![Engine](https://img.shields.io/badge/Engine-Rust%20%2B%20Tauri%20v2-dc1a28?style=for-the-badge)](#architecture)
[![Player](https://img.shields.io/badge/Player-Native%20libmpv%204K%20HDR-10b981?style=for-the-badge)](#key-features)
[![P2P](https://img.shields.io/badge/P2P-100%25%20Pure%20Rust%20(librqbit)-f59e0b?style=for-the-badge)](#architecture)
<br>
[![Security](https://img.shields.io/badge/Security-Argon2id%20%2B%20AES--256--GCM%20%2B%20DPAPI-8b5cf6?style=for-the-badge)](SECURITY.md)
[![Addons](https://img.shields.io/badge/Protocol-Open%20Media%20Addons-06b6d4?style=for-the-badge)](docs/ADDON_PROTOCOL.md)
[![Sync](https://img.shields.io/badge/Cloud%20Sync-Zero--Knowledge%20E2EE-14b8a6?style=for-the-badge)](sync-server/README.md)
[![License](https://img.shields.io/badge/License-MIT-64748b?style=for-the-badge)](LICENSE)

**ZapCine** is a standalone, **local-first**, **100% pure-Rust + Tauri v2 + native `libmpv`** 4K HDR desktop media center for Windows.

It combines an embedded hardware-accelerated 4K HDR / Dolby Vision video engine, a **pure-Rust P2P BitTorrent-to-HTTP streaming engine (`librqbit`, zero Node.js)**, an independent catalog and metadata engine, an audio-synced **Subtitle Studio v4**, real-time GPU GLSL upscaling (**Anime4K / FSRCNNX / AMD CAS**), free-to-air Live TV with EPG & artwork, and **Zero-Knowledge end-to-end encrypted vault sync** — all with zero mandatory accounts.

---

## Architecture

```mermaid
flowchart LR
    UI["Vanilla ES Modules UI<br/>(Zero Bundler · Instant Boot)"] <--> IPC["Tauri v2 IPC + Native Win32<br/>(Embedded HWND · Borderless Fullscreen)"]
    IPC --> MPV["libmpv (d3d11va / gpu-next)<br/>4K HDR · Dolby Vision · GLSL Shaders"]
    IPC --> P2P["Pure-Rust P2P (librqbit v9)<br/>HTTP 206 Range Streamer · Zero Node.js"]
    IPC --> CAT["Independent Catalog & Subtitle Studio<br/>IMDb GraphQL · TVMaze · FFmpeg VAD"]
    IPC --> DB["Local SQLite + Windows DPAPI<br/>Argon2id + AES-256-GCM E2EE Vault"]
```

---

## Key Features

| Area | Highlights |
| :--- | :--- |
| **Native Embedded `libmpv` 4K HDR** | Hardware-decoded (`d3d11va`) 4K HDR10 / Dolby Vision playback inside a direct Win32 child HWND, atomic flicker-free borderless fullscreen (`F` / `F11`), dual-monitor display targeting, optional separate MPV window mode, and drag-and-drop `.mkv`/`.mp4` playback. |
| **Real-Time GPU GLSL Upscaling** | Live toggleable **Anime4K** (`Mode A/B/C`, `HQ`), **FSRCNNX x2**, **AMD FidelityFX CAS**, **Deband**, **Deinterlace**, color presets, and auto Anime4K on kids/cartoon channels for both VOD and Live TV (`Ctrl+Shift+U`, `I` for Stats for Nerds). |
| **100% Pure-Rust P2P Engine (`librqbit`)** | Embedded sequential BitTorrent-to-HTTP `206 Partial Content` Range server (`127.0.0.1:11470`) compiled straight into the Rust binary — no Node.js sidecar, no external daemon. Direct HTTP streams play immediately. |
| **Independent Catalog & Open Addons** | Built-in IMDb GraphQL + TVMaze schedules + optional TMDB API key. Install any standard HTTP+JSON `manifest.json` addon locally ([docs/ADDON_PROTOCOL.md](docs/ADDON_PROTOCOL.md)) with parallel Rust latency benchmarking. |
| **Subtitle Studio v4 (Pure Rust)** | FFmpeg **audio-waveform VAD speech alignment**, piecewise commercial/act drift repair, 2-point FPS drift snapping (`25 ↔ 23.976`), 4K Remux/WEB-DL release scoring, zero-token sentence-stitched `EN → TR` translation, dual-subtitle mode, and optional Gemini/DeepL/SubDL API keys. |
| **Zero-Knowledge Encrypted Vault Sync** | Works 100% locally in SQLite by default, or create a **ZapCine Account** protected by **Argon2id (64 MiB, 3 rounds) → HKDF-SHA256 → AES-256-GCM + Windows DPAPI** to sync addons, settings, library, progress, and Live TV favorites via a **private GitHub Secret Gist (\$0, serverless)**, a self-hosted **Cloudflare Workers Sync Server** ([sync-server/](sync-server/README.md)), or offline `.zcvault` files. |
| **Live FTA TV & Custom M3U** | 49 official free-to-air Turkish broadcaster CDN streams (including 2K QHD TRT feeds), live EPG schedules with cached program artwork, favorites pinning, custom ordering, Turkish audio track preference, Picture-in-Picture (`Alt+P`), and custom `.m3u`/`.m3u8` import. |
| **Local Disk, Trakt, Discord & Remote** | Offline local/external drive 4K MKV scanner, two-way **Trakt.tv** scrobbling, **Discord Rich Presence** with live progress & artwork, LAN **Mobile QR Wi-Fi Remote**, **Watch Party**, and an optional one-time Stremio import bridge. |

---

## Security & Privacy Summary

Full cryptographic specification and disclosure policy: [SECURITY.md](SECURITY.md)

- **Zero-Knowledge E2EE:** Your master password and `vault_key` never leave your device. Remote storage only receives an opaque AES-256-GCM envelope bound with AAD (`ZCVAULT1|username|rev`).
- **Windows DPAPI Local Lock:** Local session keys are never stored in plaintext inside SQLite; they are sealed to the current Windows user & machine via `CryptProtectData`.
- **Strict Sync Allowlist:** Caches, local filesystem paths, third-party auth sessions, and media files are never uploaded.

---

## Building from Source (Windows)

### Prerequisites
- [Rust (stable)](https://rustup.rs/) with MSVC Build Tools (`x86_64-pc-windows-msvc`)
- [7-Zip](https://www.7-zip.org/) (used by `scripts/fetch-runtime.ps1` to extract official `libmpv-2.dll`)
- Microsoft Edge WebView2 Runtime (preinstalled on Windows 10/11)

### 1. Fetch External Runtime Binaries & Shaders
Third-party binaries (`libmpv-2.dll`, `ffmpeg.exe`, `ffprobe.exe`, GLSL shaders) are excluded from Git. Fetch them from official upstream releases:

```powershell
./scripts/fetch-runtime.ps1
```

### 2. Run Unit Tests

```powershell
cd src-tauri
cargo test --lib
```

### 3. Build Release Executable

```powershell
cd src-tauri
cargo build --release
Copy-Item target/release/zapcine.exe ../release/ZapCine.exe
```

Run `release/ZapCine.exe` directly as a portable app, or compile `installer/SetupWizard.cs` for a single-file Windows installer (see `.github/workflows/release.yml`).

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

## Legal Disclaimer

ZapCine is an open-source **media player, metadata browser, and local library organizer**.
- This repository **does not host, index, distribute, or bundle any copyrighted movies, TV shows, or unauthorized third-party streaming addons**.
- Built-in Live TV defaults exclusively to official free-to-air (FTA) public broadcaster streams.
- Users are solely responsible for complying with all applicable copyright and local laws regarding any local files, M3U playlists, or third-party `manifest.json` addons they choose to connect.

---

## Security, Contributing & License

- Security policy & threat model: [SECURITY.md](SECURITY.md)
- Contributing guide: [CONTRIBUTING.md](CONTRIBUTING.md)
- Released under the [MIT License](LICENSE). See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for upstream component notices.
