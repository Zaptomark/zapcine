# Third-Party Licenses & Notices

Crimson Cinema itself is licensed under the **MIT License** (see `LICENSE`).
The application builds upon and dynamically integrates several open-source libraries and runtime components listed below.

---

## Rust Crates (Linked at Build Time)

| Component | License | Purpose |
|---|---|---|
| **Tauri v2** (`tauri`, `wry`, `tao`) | MIT / Apache-2.0 | Native desktop shell, IPC bridge, system tray |
| **librqbit** (`librqbit` v9) | Apache-2.0 | Pure-Rust BitTorrent / sequential P2P HTTP streaming |
| **Tokio** (`tokio`) | MIT | Async runtime & local HTTP range server |
| **Reqwest** (`reqwest`) | MIT / Apache-2.0 | Async HTTP/2 & TLS client (`rustls`) |
| **Rusqlite** (`rusqlite`, bundled SQLite) | MIT / Public Domain | Local-first SQLite storage & cache |
| **Serde / serde_json** | MIT / Apache-2.0 | JSON & manifest serialization |
| **Windows-rs** (`windows`) | MIT / Apache-2.0 | Native Win32 DWM styling, fullscreen & child HWND embedding |
| **libloading** | ISC | Dynamic loading of `libmpv-2.dll` at runtime |
| **encoding_rs / chardetng** | MIT / Apache-2.0 | Automatic subtitle character encoding detection |
| **RustCrypto (`argon2`, `aes-gcm`, `hkdf`, `sha2`, `zeroize`)** | MIT / Apache-2.0 | Zero-Knowledge E2EE vault key derivation, encryption & RAM scrubbing |
| **qrcode** | MIT / Apache-2.0 | Wi-Fi mobile remote QR generation |

---

## External Runtime Components (Fetched Separately via `scripts/fetch-runtime.ps1`)

These binaries are **not** committed to the Git repository; they are fetched from their official upstream releases when building a distribution package:

| Component | License | Upstream Source |
|---|---|---|
| **libmpv (`libmpv-2.dll`)** | LGPL-2.1+ / GPL-2.0+ (depending on build flags) | https://github.com/mpv-player/mpv & https://github.com/shinchiro/mpv-winbuild-cmake |
| **FFmpeg / FFprobe** | LGPL-2.1+ / GPL-2.0+ (depending on build flags) | https://ffmpeg.org & https://github.com/BtbN/FFmpeg-Builds |
| **Anime4K GLSL Shaders** | MIT | https://github.com/bloc97/Anime4K |
| **FSRCNNX GLSL Shaders** | GPL-3.0 | https://github.com/igv/FSRCNN-TensorFlow |
| **AMD FidelityFX CAS Shader** | MIT | GPUOpen / mpv shader port |

> Note: When distributing prebuilt release binaries bundled with GPL-configured `libmpv` or `ffmpeg` builds, the combined distribution must comply with the corresponding GPL license terms and provide source availability notices as required.
