# Security Policy

Crimson Cinema is designed with a **local-first, zero-knowledge security architecture**.

## Cryptographic Design (Crimson Account & Encrypted Vault)

| Mechanism | Specification |
|---|---|
| Password KDF | **Argon2id v19** (`m = 64 MiB`, `t = 3`, `p = 1`) + 128-bit OS CSPRNG salt |
| Key Separation | **HKDF-SHA256** derives independent `auth_key` (server auth only) and `vault_key` (device-local only) |
| Vault Encryption | **AES-256-GCM** with fresh 96-bit CSPRNG nonce per sync + AAD (`CCVAULT1\|<username>\|<rev>`) |
| Local Session At-Rest | Native Windows **DPAPI** (`CryptProtectData` / `CryptUnprotectData`, user + machine scoped) |
| Memory Hygiene | Passwords and symmetric keys wiped on drop via `zeroize` |
| Brute-Force Defense | Exponential client + server rate limiting, minimum 10-char mixed-case+digit password policy, server-side PBKDF2-SHA256 (100,000 rounds) re-hashing of `auth_key`, constant-time comparisons |
| Transport Security | HTTPS strictly enforced for remote sync servers (`http://` allowed only for `127.0.0.1` / `localhost` development) |

## Data Scope & Privacy Boundaries
- Local data lives in `%APPDATA%\crimson-cinema\crimson.db` (SQLite).
- Cloud sync uses an explicit allowlist of personal configuration, addon manifest URLs, library bookmarks, watch history, and Live TV preferences.
- Third-party login sessions (`stremio_auth`), local DPAPI session blobs, HTTP caches, local filesystem folder paths, and media files are **never** included in cloud sync or plain backups.

## Reporting a Vulnerability

If you discover a security vulnerability (cryptographic flaw, XSS/IPC injection, path traversal, or privilege issue):
1. **Do not** open a public GitHub Issue with exploit details.
2. Report it privately using GitHub's **Private Vulnerability Reporting** ("Security" tab → "Report a vulnerability") on this repository.
3. Include reproduction steps, affected component/file, and impact assessment. Confirmed issues will be patched promptly with credit in release notes.
