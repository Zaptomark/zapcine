# Contributing to Crimson Cinema

Thank you for your interest in contributing to **Crimson Cinema**!

## Development Setup (Windows)

1. Install [Rust (stable)](https://rustup.rs/) with MSVC Build Tools and [7-Zip](https://www.7-zip.org/).
2. Fetch external native runtime dependencies (`libmpv-2.dll`, `ffmpeg.exe`, `ffprobe.exe`, GLSL shaders):
   ```powershell
   ./scripts/fetch-runtime.ps1
   ```
3. Run the Rust unit test suite:
   ```powershell
   cd src-tauri
   cargo test --lib
   ```
4. Build the release binary:
   ```powershell
   cd src-tauri
   cargo build --release
   ```

## Pull Request Guidelines

- **Zero Warnings & Passing Tests:** Ensure `cargo test --lib` passes with zero warnings before opening a PR.
- **Keep Binaries Out of Git:** Never commit `.exe`, `.dll`, `.glsl`, `.db`, or `.cargo/config.toml` files.
- **No Copyrighted or Unauthorized Sources:** PRs adding unauthorized third-party streaming addons, pirate relays, or copyrighted content will not be accepted. Built-in Live TV channels must be official free-to-air (FTA) broadcaster streams only.
- **Security First:** Any changes touching `account.rs`, `sync-server/`, IPC commands, or external URL handling must preserve Zero-Knowledge E2EE, strict HTTPS enforcement, and input validation.
