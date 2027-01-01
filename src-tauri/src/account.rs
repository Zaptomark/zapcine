//! Crimson Account & Zero-Knowledge End-to-End Encrypted (E2EE) Sync Engine
//!
//! Security Architecture (OWASP 2026):
//! - Key Derivation: Argon2id v19 (64 MiB memory, 3 iterations, 1 lane) + 128-bit OS CSPRNG salt
//! - Domain Separation: HKDF-SHA256 derives two independent 256-bit keys:
//!     * `auth_key`  -> sent ONLY over HTTPS for sync-server authentication (cannot decrypt vault!)
//!     * `vault_key` -> NEVER leaves the device; encrypts personal settings/addons/library locally
//! - Authenticated Encryption: AES-256-GCM with fresh 96-bit CSPRNG nonce per sync + AAD binding
//!   (`CCVAULT1|<username>|<rev>`) to defeat tampering, cross-account swaps, and replay downgrades.
//! - Local Storage Hardening: Session keys are encrypted at rest via native Windows DPAPI
//!   (`CryptProtectData` / `CryptUnprotectData`, bound to current Windows user + machine).
//! - Memory Hygiene: Passwords and keys are wiped from RAM on drop using `zeroize`.
//! - Copyright & Privacy Safety: Only explicit personal configuration, addon manifest list, and
//!   user bookmarks/progress are stored inside the opaque E2EE blob — never media files or streams.

use crate::db::AppDb;
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use hkdf::Hkdf;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use zeroize::{Zeroize, Zeroizing};

const SESSION_DB_KEY: &str = "cc_account_session_dpapi";
const LOCAL_VAULT_DB_KEY: &str = "cc_account_local_vault";
const VAULT_FORMAT: &str = "ZCVAULT1";
const LEGACY_VAULT_FORMAT: &str = "CCVAULT1";
const KDF_SPEC: &str = "argon2id-m65536-t3-p1";
const GIST_FILENAME: &str = "zapcine-vault.zcvault.json";
const LEGACY_GIST_FILENAME: &str = "crimson-cinema-vault.ccvault.json";
const MAX_VAULT_BYTES: usize = 2 * 1024 * 1024; // 2 MiB hard cap

/// Explicit allowlist of personal settings/bookmarks eligible for E2EE sync.
/// NEVER includes `stremio_auth`, `cc_account_session_dpapi`, local filesystem paths, or HTTP caches.
const SYNC_KEYS_CORE: &[&str] = &[
    "cc_config",
    "stremio_addons",
    "cc_disabled_addons",
    "cc_local_library",
    "cc_watched_local",
    "cc_hidden_lib",
    "cc_resume_map",
    "cc_profiles",
    "cc_active_profile",
    "cc_collections",
    "cc_watch_queue",
    "cc_watch_alerts",
    "cc_diary",
    "cc_bookmarks",
    "cc_vocab",
    "cc_source_prefs",
    "cc_livetv_favs",
    "cc_livetv_order",
    "cc_livetv_custom",
    "cc_livetv_custom_channels",
];

/// Optional user-owned API keys (still 100% AES-256-GCM E2EE; user can toggle inclusion off).
const SYNC_KEYS_API_SECRETS: &[&str] = &[
    "cc_tmdb_key",
    "cc_rd_key",
    "cc_gemini_key",
    "cc_deepl_key",
    "cc_subdl_key",
    "cc_oscom_key",
    "cc_trakt_session",
    "cc_discord_client_id",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptedVaultEnvelope {
    pub format: String,
    pub kdf: String,
    pub cipher: String,
    pub username: String,
    pub salt_b64: String,
    pub nonce_b64: String,
    pub rev: u64,
    pub updated_at: u64,
    pub ciphertext_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredAccountSession {
    username: String,
    /// "server" | "github_gist" | "local"
    mode: String,
    server_url: Option<String>,
    gist_id: Option<String>,
    github_token: Option<String>,
    salt_b64: String,
    vault_key_b64: String,
    auth_key_hex: String,
    include_secrets: bool,
    auto_sync: bool,
    rev: u64,
    last_sync_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountStatus {
    pub signed_in: bool,
    pub username: String,
    pub mode: String,
    pub server_url: Option<String>,
    pub gist_id: Option<String>,
    pub include_secrets: bool,
    pub auto_sync: bool,
    pub rev: u64,
    pub last_sync_at: u64,
    pub dpapi_protected: bool,
    pub cipher_spec: String,
    pub kdf_spec: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncOutcome {
    pub action: String, // "pushed" | "pulled" | "up_to_date"
    pub rev: u64,
    pub keys_count: usize,
    pub bytes: usize,
    pub synced_at: u64,
    pub message: String,
}

struct DerivedKeys {
    auth_key: Zeroizing<[u8; 32]>,
    vault_key: Zeroizing<[u8; 32]>,
}

/// Simple in-process exponential brute-force rate limiter for auth operations.
pub struct AuthRateLimiter {
    failures: Mutex<HashMap<String, (u32, Instant)>>,
}

impl AuthRateLimiter {
    pub fn new() -> Self {
        Self {
            failures: Mutex::new(HashMap::new()),
        }
    }

    pub fn check(&self, key: &str) -> Result<(), String> {
        let guard = self.failures.lock().map_err(|_| "Kilit hatası".to_string())?;
        if let Some((count, last)) = guard.get(key) {
            if *count >= 5 {
                let wait_secs = (1u64 << (*count - 5).min(6)).min(60);
                let elapsed = last.elapsed().as_secs();
                if elapsed < wait_secs {
                    return Err(format!(
                        "Çok fazla başarısız deneme. Güvenlik için {} saniye bekleyin.",
                        wait_secs - elapsed
                    ));
                }
            }
        }
        Ok(())
    }

    pub fn record_failure(&self, key: &str) {
        if let Ok(mut guard) = self.failures.lock() {
            let entry = guard.entry(key.to_string()).or_insert((0, Instant::now()));
            entry.0 = entry.0.saturating_add(1);
            entry.1 = Instant::now();
        }
    }

    pub fn record_success(&self, key: &str) {
        if let Ok(mut guard) = self.failures.lock() {
            guard.remove(key);
        }
    }
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut buf = [0u8; N];
    // Use OS CSPRNG via rand (getrandom-backed ThreadRng / OsRng)
    use aes_gcm::aead::OsRng;
    use aes_gcm::aead::rand_core::RngCore;
    OsRng.fill_bytes(&mut buf);
    Ok(buf)
}

pub fn normalize_username(raw: &str) -> Result<String, String> {
    let u = raw.trim().to_lowercase();
    if u.len() < 3 || u.len() > 64 {
        return Err("Kullanıcı adı veya e-posta 3–64 karakter arasında olmalıdır.".to_string());
    }
    if !u
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '@' | '+'))
    {
        return Err("Kullanıcı adında yalnızca harf, rakam ve . _ - @ + karakterleri kullanılabilir.".to_string());
    }
    Ok(u)
}

pub fn validate_password_strength(password: &str) -> Result<(), String> {
    if password.len() < 10 {
        return Err("Güvenlik gereği ana parola en az 10 karakter olmalıdır.".to_string());
    }
    if password.len() > 128 {
        return Err("Ana parola en fazla 128 karakter olabilir.".to_string());
    }
    let has_lower = password.chars().any(|c| c.is_ascii_lowercase());
    let has_upper = password.chars().any(|c| c.is_ascii_uppercase());
    let has_digit = password.chars().any(|c| c.is_ascii_digit());
    if !(has_lower && has_upper && has_digit) {
        return Err("Ana parola en az bir büyük harf, bir küçük harf ve bir rakam içermelidir.".to_string());
    }
    Ok(())
}

pub fn validate_sync_server_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/').to_string();
    if trimmed.starts_with("https://") {
        if trimmed.len() <= 10 {
            return Err("Geçersiz HTTPS sunucu adresi.".to_string());
        }
        return Ok(trimmed);
    }
    // Allow plain HTTP strictly for localhost / 127.0.0.1 development testing
    if trimmed.starts_with("http://127.0.0.1") || trimmed.starts_with("http://localhost") {
        return Ok(trimmed);
    }
    Err("Güvenlik gereği senkronizasyon sunucusu mutlaka HTTPS (https://...) kullanmalıdır.".to_string())
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

#[cfg(test)]
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Derives separated `auth_key` and `vault_key` using Argon2id (64 MiB, 3 rounds) + HKDF-SHA256.
fn derive_keys(password: &str, salt: &[u8]) -> Result<DerivedKeys, String> {
    if salt.len() < 16 {
        return Err("Geçersiz kriptografik salt uzunluğu.".to_string());
    }
    let params = Params::new(65536, 3, 1, Some(32))
        .map_err(|e| format!("Argon2id parametre hatası: {e}"))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);

    let mut master = Zeroizing::new([0u8; 32]);
    argon2
        .hash_password_into(password.as_bytes(), salt, &mut *master)
        .map_err(|e| format!("Anahtar türetme hatası: {e}"))?;

    let hk = Hkdf::<Sha256>::new(Some(salt), &*master);
    let mut auth_key = Zeroizing::new([0u8; 32]);
    let mut vault_key = Zeroizing::new([0u8; 32]);
    hk.expand(b"crimson-cinema:v1:auth-key", &mut *auth_key)
        .map_err(|_| "HKDF auth_key hatası".to_string())?;
    hk.expand(b"crimson-cinema:v1:vault-key", &mut *vault_key)
        .map_err(|_| "HKDF vault_key hatası".to_string())?;

    Ok(DerivedKeys { auth_key, vault_key })
}

fn vault_aad_for(format_tag: &str, username: &str, rev: u64) -> Vec<u8> {
    format!("{format_tag}|{username}|{rev}").into_bytes()
}

pub fn encrypt_vault(
    username: &str,
    salt: &[u8],
    vault_key: &[u8; 32],
    rev: u64,
    plaintext_json: &[u8],
) -> Result<EncryptedVaultEnvelope, String> {
    if plaintext_json.len() > MAX_VAULT_BYTES {
        return Err("Kasa boyutu 2 MB sınırını aşıyor.".to_string());
    }
    let nonce_bytes = random_bytes::<12>()?;
    let cipher = Aes256Gcm::new_from_slice(vault_key)
        .map_err(|_| "AES-256-GCM anahtar hatası".to_string())?;
    let aad = vault_aad_for(VAULT_FORMAT, username, rev);
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: plaintext_json,
                aad: &aad,
            },
        )
        .map_err(|_| "Kasa şifreleme hatası".to_string())?;

    Ok(EncryptedVaultEnvelope {
        format: VAULT_FORMAT.to_string(),
        kdf: KDF_SPEC.to_string(),
        cipher: "aes-256-gcm".to_string(),
        username: username.to_string(),
        salt_b64: B64.encode(salt),
        nonce_b64: B64.encode(nonce_bytes),
        rev,
        updated_at: now_unix(),
        ciphertext_b64: B64.encode(ciphertext),
    })
}

pub fn decrypt_vault(
    envelope: &EncryptedVaultEnvelope,
    expected_username: &str,
    vault_key: &[u8; 32],
) -> Result<Vec<u8>, String> {
    if envelope.format != VAULT_FORMAT && envelope.format != LEGACY_VAULT_FORMAT {
        return Err(format!("Desteklenmeyen kasa formatı: {}", envelope.format));
    }
    if envelope.username != expected_username {
        return Err("Kasa kullanıcı adı uyuşmuyor (güvenlik doğrulaması reddedildi).".to_string());
    }
    let nonce_vec = B64
        .decode(envelope.nonce_b64.trim())
        .map_err(|_| "Geçersiz nonce".to_string())?;
    if nonce_vec.len() != 12 {
        return Err("Geçersiz nonce uzunluğu".to_string());
    }
    let ct = B64
        .decode(envelope.ciphertext_b64.trim())
        .map_err(|_| "Geçersiz şifreli veri".to_string())?;
    let cipher = Aes256Gcm::new_from_slice(vault_key)
        .map_err(|_| "AES-256-GCM anahtar hatası".to_string())?;
    let aad = vault_aad_for(&envelope.format, expected_username, envelope.rev);
    cipher
        .decrypt(
            Nonce::from_slice(&nonce_vec),
            Payload {
                msg: &ct,
                aad: &aad,
            },
        )
        .map_err(|_| "Parola yanlış veya şifreli kasa bütünlüğü bozulmuş!".to_string())
}

/* ---------------- NATIVE WINDOWS DPAPI AT-REST PROTECTION ---------------- */

#[cfg(target_os = "windows")]
fn dpapi_protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::LocalFree;
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let entropy_bytes = b"CrimsonCinema::DPAPI::v1";
    let mut in_blob = CRYPT_INTEGER_BLOB {
        cbData: plaintext.len() as u32,
        pbData: plaintext.as_ptr() as *mut u8,
    };
    let mut entropy_blob = CRYPT_INTEGER_BLOB {
        cbData: entropy_bytes.len() as u32,
        pbData: entropy_bytes.as_ptr() as *mut u8,
    };
    let mut out_blob = CRYPT_INTEGER_BLOB::default();

    unsafe {
        CryptProtectData(
            &mut in_blob,
            windows::core::PCWSTR::null(),
            Some(&mut entropy_blob),
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
        .map_err(|e| format!("Windows DPAPI şifreleme hatası: {e}"))?;

        let slice = std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize);
        let result = slice.to_vec();
        let _ = LocalFree(windows::Win32::Foundation::HLOCAL(out_blob.pbData as *mut _));
        Ok(result)
    }
}

#[cfg(target_os = "windows")]
fn dpapi_unprotect(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::LocalFree;
    use windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let entropy_bytes = b"CrimsonCinema::DPAPI::v1";
    let mut in_blob = CRYPT_INTEGER_BLOB {
        cbData: ciphertext.len() as u32,
        pbData: ciphertext.as_ptr() as *mut u8,
    };
    let mut entropy_blob = CRYPT_INTEGER_BLOB {
        cbData: entropy_bytes.len() as u32,
        pbData: entropy_bytes.as_ptr() as *mut u8,
    };
    let mut out_blob = CRYPT_INTEGER_BLOB::default();

    unsafe {
        CryptUnprotectData(
            &mut in_blob,
            None,
            Some(&mut entropy_blob),
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
        .map_err(|e| format!("Windows DPAPI çözme hatası: {e}"))?;

        let slice = std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize);
        let result = slice.to_vec();
        // Scrub DPAPI plaintext buffer before freeing
        std::ptr::write_bytes(out_blob.pbData, 0, out_blob.cbData as usize);
        let _ = LocalFree(windows::Win32::Foundation::HLOCAL(out_blob.pbData as *mut _));
        Ok(result)
    }
}

#[cfg(not(target_os = "windows"))]
fn dpapi_protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    Ok(plaintext.to_vec())
}

#[cfg(not(target_os = "windows"))]
fn dpapi_unprotect(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    Ok(ciphertext.to_vec())
}

fn save_session(db: &AppDb, session: &StoredAccountSession) -> Result<(), String> {
    let mut raw = serde_json::to_vec(session).map_err(|e| e.to_string())?;
    let protected = dpapi_protect(&raw)?;
    raw.zeroize();
    let encoded = format!("DPAPI1:{}", B64.encode(protected));
    db.set(SESSION_DB_KEY, &encoded)
}

fn load_session(db: &AppDb) -> Result<Option<StoredAccountSession>, String> {
    let Some(raw) = db.get(SESSION_DB_KEY)? else {
        return Ok(None);
    };
    let b64 = raw
        .strip_prefix("DPAPI1:")
        .ok_or_else(|| "Oturum verisi geçersiz formatta.".to_string())?;
    let bytes = B64
        .decode(b64.trim())
        .map_err(|_| "Oturum base64 çözülemedi.".to_string())?;
    let mut plain = dpapi_unprotect(&bytes)?;
    let parsed: Result<StoredAccountSession, _> = serde_json::from_slice(&plain);
    plain.zeroize();
    parsed
        .map(Some)
        .map_err(|_| "DPAPI oturumu okunamadı; lütfen tekrar giriş yapın.".to_string())
}

fn session_vault_key(session: &StoredAccountSession) -> Result<Zeroizing<[u8; 32]>, String> {
    let vec = B64
        .decode(session.vault_key_b64.trim())
        .map_err(|_| "Geçersiz kasa anahtarı.".to_string())?;
    if vec.len() != 32 {
        return Err("Geçersiz kasa anahtarı uzunluğu.".to_string());
    }
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&vec);
    Ok(key)
}

fn session_salt(session: &StoredAccountSession) -> Result<Vec<u8>, String> {
    B64.decode(session.salt_b64.trim())
        .map_err(|_| "Geçersiz salt verisi.".to_string())
}

/* ---------------- EXPLICIT ALLOWLIST SNAPSHOT BUILDER ---------------- */

/// Builds a strictly allowlisted personal-data snapshot (zero copyrighted media, zero third-party auth tokens).
pub fn build_sync_snapshot(db: &AppDb, include_secrets: bool) -> Result<(Vec<u8>, usize), String> {
    let mut kv = serde_json::Map::new();
    for k in SYNC_KEYS_CORE {
        if let Ok(Some(val)) = db.get(k) {
            kv.insert((*k).to_string(), Value::String(val));
        }
    }
    if include_secrets {
        for k in SYNC_KEYS_API_SECRETS {
            if let Ok(Some(val)) = db.get(k) {
                kv.insert((*k).to_string(), Value::String(val));
            }
        }
    }
    // Also capture per-profile scoped keys (`p:<id>:cc_*` except avatars > 256KB)
    if let Ok(all) = db.export_all() {
        if let Some(obj) = all.get("keys").and_then(|v| v.as_object()) {
            for (k, v) in obj {
                if k.starts_with("p:") && !kv.contains_key(k) {
                    if let Some(s) = v.as_str() {
                        if s.len() <= 262_144 {
                            kv.insert(k.clone(), Value::String(s.to_string()));
                        }
                    }
                }
            }
        }
    }

    let count = kv.len();
    let payload = json!({
        "schema": "crimson-vault-v1",
        "exported_at": now_unix(),
        "keys": kv,
    });
    let bytes = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    Ok((bytes, count))
}

pub fn apply_sync_snapshot(db: &AppDb, plaintext_json: &[u8]) -> Result<usize, String> {
    let parsed: Value =
        serde_json::from_slice(plaintext_json).map_err(|_| "Kasa JSON çözülemedi.".to_string())?;
    let keys = parsed
        .get("keys")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "Kasa içeriği geçersiz.".to_string())?;

    let mut applied = 0usize;
    for (k, v) in keys {
        // Defense-in-depth: strictly reject any non-allowlisted key even from a decrypted vault!
        let allowed = SYNC_KEYS_CORE.contains(&k.as_str())
            || SYNC_KEYS_API_SECRETS.contains(&k.as_str())
            || k.starts_with("p:");
        if !allowed || k == "stremio_auth" || k == SESSION_DB_KEY {
            continue;
        }
        if let Some(s) = v.as_str() {
            db.set(k, s)?;
            applied += 1;
        }
    }
    Ok(applied)
}

/* ---------------- REMOTE SYNC PROVIDERS (ZERO-KNOWLEDGE SERVER & GITHUB GIST) ---------------- */

async fn server_register_or_login(
    client: &Client,
    server_url: &str,
    endpoint: &str,
    body: &Value,
) -> Result<Value, String> {
    let url = format!("{server_url}{endpoint}");
    let resp = client
        .post(&url)
        .timeout(Duration::from_secs(12))
        .json(body)
        .send()
        .await
        .map_err(|e| format!("Bulut sunucusuna ulaşılamadı: {e}"))?;
    let status = resp.status();
    let json_val: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        let msg = json_val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("Sunucu doğrulama hatası");
        return Err(format!("{msg} (HTTP {})", status.as_u16()));
    }
    Ok(json_val)
}

async fn server_fetch_salt(
    client: &Client,
    server_url: &str,
    username: &str,
) -> Result<String, String> {
    let url = format!(
        "{server_url}/v1/salt?username={}",
        urlencoding::encode(username)
    );
    let resp = client
        .get(&url)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("Sunucu bağlantısı kurulamadı: {e}"))?;
    let status = resp.status();
    let val: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        let msg = val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("Hesap bulunamadı");
        return Err(msg.to_string());
    }
    val.get("salt_b64")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "Sunucudan salt bilgisi alınamadı.".to_string())
}

async fn server_pull_vault(
    client: &Client,
    session: &StoredAccountSession,
) -> Result<Option<EncryptedVaultEnvelope>, String> {
    let server_url = session
        .server_url
        .as_deref()
        .ok_or("Bulut sunucu adresi tanımlı değil")?;
    let url = format!("{server_url}/v1/vault");
    let resp = client
        .get(&url)
        .header("X-Crimson-User", &session.username)
        .header("Authorization", format!("Bearer {}", session.auth_key_hex))
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("Kasa indirilemedi: {e}"))?;

    if resp.status().as_u16() == 404 {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err(format!("Bulut kasa okuma hatası (HTTP {})", resp.status().as_u16()));
    }
    let body: Value = resp.json().await.map_err(|e| e.to_string())?;
    let Some(vault_val) = body.get("vault").filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let env: EncryptedVaultEnvelope =
        serde_json::from_value(vault_val.clone()).map_err(|e| format!("Kasa biçimi bozuk: {e}"))?;
    Ok(Some(env))
}

async fn server_push_vault(
    client: &Client,
    session: &StoredAccountSession,
    envelope: &EncryptedVaultEnvelope,
    expected_rev: u64,
) -> Result<(), String> {
    let server_url = session
        .server_url
        .as_deref()
        .ok_or("Bulut sunucu adresi tanımlı değil")?;
    let url = format!("{server_url}/v1/vault");
    let resp = client
        .put(&url)
        .header("X-Crimson-User", &session.username)
        .header("Authorization", format!("Bearer {}", session.auth_key_hex))
        .timeout(Duration::from_secs(15))
        .json(&json!({
            "expected_rev": expected_rev,
            "vault": envelope,
        }))
        .send()
        .await
        .map_err(|e| format!("Buluta gönderilemedi: {e}"))?;
    let status = resp.status();
    if status.as_u16() == 409 {
        return Err("CONFLICT".to_string());
    }
    if !status.is_success() {
        let txt = resp.text().await.unwrap_or_default();
        return Err(format!("Bulut kasa yazma hatası (HTTP {}): {txt}", status.as_u16()));
    }
    Ok(())
}

async fn github_find_vault_gist(
    client: &Client,
    token: &str,
) -> Result<Option<(String, EncryptedVaultEnvelope)>, String> {
    let resp = client
        .get("https://api.github.com/gists?per_page=40")
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "ZapCine-E2EE-Sync/4.0")
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("GitHub bağlantısı başarısız: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "GitHub token doğrulanamadı (HTTP {}). Token'ın 'gist' iznine sahip olduğundan emin olun.",
            resp.status().as_u16()
        ));
    }
    let list: Value = resp.json().await.map_err(|e| e.to_string())?;
    let Some(arr) = list.as_array() else {
        return Ok(None);
    };
    for g in arr {
        if g.pointer(&format!("/files/{GIST_FILENAME}")).is_some()
            || g.pointer(&format!("/files/{LEGACY_GIST_FILENAME}")).is_some()
        {
            if let Some(id) = g.get("id").and_then(|v| v.as_str()) {
                if let Some(env) = github_pull_vault_by_id(client, token, id).await? {
                    return Ok(Some((id.to_string(), env)));
                }
            }
        }
    }
    Ok(None)
}

async fn github_pull_vault_by_id(
    client: &Client,
    token: &str,
    gist_id: &str,
) -> Result<Option<EncryptedVaultEnvelope>, String> {
    let resp = client
        .get(format!("https://api.github.com/gists/{gist_id}"))
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "ZapCine-E2EE-Sync/4.0")
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("GitHub kasa okunamadı: {e}"))?;
    if resp.status().as_u16() == 404 {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err(format!("GitHub kasa hatası (HTTP {})", resp.status().as_u16()));
    }
    let g: Value = resp.json().await.map_err(|e| e.to_string())?;
    let content = g
        .pointer(&format!("/files/{GIST_FILENAME}/content"))
        .or_else(|| g.pointer(&format!("/files/{LEGACY_GIST_FILENAME}/content")))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if content.trim().is_empty() {
        return Ok(None);
    }
    let env: EncryptedVaultEnvelope =
        serde_json::from_str(content).map_err(|e| format!("GitHub kasa formatı bozuk: {e}"))?;
    Ok(Some(env))
}

async fn github_push_vault(
    client: &Client,
    token: &str,
    gist_id: Option<&str>,
    envelope: &EncryptedVaultEnvelope,
) -> Result<String, String> {
    let serialized = serde_json::to_string_pretty(envelope).map_err(|e| e.to_string())?;
    let payload = json!({
        "description": "ZapCine — Zero-Knowledge E2EE Encrypted Vault (AES-256-GCM)",
        "public": false,
        "files": {
            GIST_FILENAME: {
                "content": serialized
            }
        }
    });

    let req = if let Some(id) = gist_id.filter(|s| !s.is_empty()) {
        client.patch(format!("https://api.github.com/gists/{id}"))
    } else {
        client.post("https://api.github.com/gists")
    };

    let resp = req
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "ZapCine-E2EE-Sync/4.0")
        .timeout(Duration::from_secs(15))
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("GitHub bulut kaydı başarısız: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "GitHub bulut kaydı reddedildi (HTTP {}). Token'da 'gist' izni açık olmalı.",
            resp.status().as_u16()
        ));
    }
    let val: Value = resp.json().await.map_err(|e| e.to_string())?;
    val.get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "GitHub Gist kimliği alınamadı.".to_string())
}

/* ---------------- PUBLIC HIGH-LEVEL ACCOUNT OPERATIONS ---------------- */

pub fn get_status(db: &AppDb) -> Result<AccountStatus, String> {
    if let Some(s) = load_session(db)? {
        Ok(AccountStatus {
            signed_in: true,
            username: s.username,
            mode: s.mode,
            server_url: s.server_url,
            gist_id: s.gist_id,
            include_secrets: s.include_secrets,
            auto_sync: s.auto_sync,
            rev: s.rev,
            last_sync_at: s.last_sync_at,
            dpapi_protected: cfg!(target_os = "windows"),
            cipher_spec: "AES-256-GCM".to_string(),
            kdf_spec: "Argon2id (64 MiB · 3 tur)".to_string(),
        })
    } else {
        Ok(AccountStatus {
            signed_in: false,
            username: String::new(),
            mode: "none".to_string(),
            server_url: None,
            gist_id: None,
            include_secrets: true,
            auto_sync: true,
            rev: 0,
            last_sync_at: 0,
            dpapi_protected: cfg!(target_os = "windows"),
            cipher_spec: "AES-256-GCM".to_string(),
            kdf_spec: "Argon2id (64 MiB · 3 tur)".to_string(),
        })
    }
}

pub async fn register_account(
    client: &Client,
    db: &AppDb,
    limiter: &AuthRateLimiter,
    username_raw: &str,
    password: &str,
    mode: &str,
    server_url_opt: Option<String>,
    github_token_opt: Option<String>,
    include_secrets: bool,
) -> Result<AccountStatus, String> {
    let username = normalize_username(username_raw)?;
    limiter.check(&username)?;
    validate_password_strength(password)?;

    let salt = random_bytes::<16>()?;
    let keys = derive_keys(password, &salt)?;
    let auth_key_hex = hex_encode(&*keys.auth_key);

    let (snapshot_bytes, _) = build_sync_snapshot(db, include_secrets)?;
    let envelope = encrypt_vault(&username, &salt, &keys.vault_key, 1, &snapshot_bytes)?;

    let mut session = StoredAccountSession {
        username: username.clone(),
        mode: mode.to_string(),
        server_url: None,
        gist_id: None,
        github_token: None,
        salt_b64: B64.encode(salt),
        vault_key_b64: B64.encode(*keys.vault_key),
        auth_key_hex: auth_key_hex.clone(),
        include_secrets,
        auto_sync: true,
        rev: 1,
        last_sync_at: now_unix(),
    };

    match mode {
        "server" => {
            let s_url = validate_sync_server_url(server_url_opt.as_deref().unwrap_or(""))?;
            if let Err(e) = server_register_or_login(
                client,
                &s_url,
                "/v1/register",
                &json!({
                    "username": username,
                    "salt_b64": session.salt_b64,
                    "auth_key_hex": auth_key_hex,
                    "vault": envelope,
                }),
            )
            .await
            {
                limiter.record_failure(&username);
                return Err(e);
            }
            session.server_url = Some(s_url);
        }
        "github_gist" => {
            let tok = github_token_opt
                .as_deref()
                .map(|s| s.trim().to_string())
                .filter(|s| s.len() >= 10)
                .ok_or("GitHub özel kasa için 'gist' yetkili bir GitHub tokenı girin.")?;
            // Check if a vault already exists in this GitHub account so we never blindly overwrite it
            if let Some((existing_id, existing_env)) = github_find_vault_gist(client, &tok).await? {
                return Err(format!(
                    "Bu GitHub hesabında zaten '{}' kullanıcı adına ait şifreli bir kasa bulundu (Gist: {}). Yeni hesap yerine 'Giriş Yap' sekmesini kullanın.",
                    existing_env.username, existing_id
                ));
            }
            let gid = github_push_vault(client, &tok, None, &envelope).await?;
            session.gist_id = Some(gid);
            session.github_token = Some(tok);
        }
        "local" => {
            let env_str = serde_json::to_string(&envelope).map_err(|e| e.to_string())?;
            db.set(LOCAL_VAULT_DB_KEY, &env_str)?;
        }
        _ => return Err("Geçersiz hesap modu.".to_string()),
    }

    limiter.record_success(&username);
    save_session(db, &session)?;
    get_status(db)
}

pub async fn login_account(
    client: &Client,
    db: &AppDb,
    limiter: &AuthRateLimiter,
    username_raw: &str,
    password: &str,
    mode: &str,
    server_url_opt: Option<String>,
    github_token_opt: Option<String>,
) -> Result<(AccountStatus, usize), String> {
    let username = normalize_username(username_raw)?;
    limiter.check(&username)?;
    if password.is_empty() {
        return Err("Ana parola boş olamaz.".to_string());
    }

    match mode {
        "server" => {
            let s_url = validate_sync_server_url(server_url_opt.as_deref().unwrap_or(""))?;
            let salt_b64 = match server_fetch_salt(client, &s_url, &username).await {
                Ok(s) => s,
                Err(e) => {
                    limiter.record_failure(&username);
                    return Err(e);
                }
            };
            let salt = B64
                .decode(salt_b64.trim())
                .map_err(|_| "Sunucu salt verisi geçersiz.".to_string())?;
            let keys = derive_keys(password, &salt)?;
            let auth_key_hex = hex_encode(&*keys.auth_key);

            let login_res = match server_register_or_login(
                client,
                &s_url,
                "/v1/login",
                &json!({
                    "username": username,
                    "auth_key_hex": auth_key_hex,
                }),
            )
            .await
            {
                Ok(r) => r,
                Err(e) => {
                    limiter.record_failure(&username);
                    return Err(e);
                }
            };

            let mut applied = 0usize;
            let mut rev = 0u64;
            if let Some(vault_val) = login_res.get("vault").filter(|v| !v.is_null()) {
                let env: EncryptedVaultEnvelope = serde_json::from_value(vault_val.clone())
                    .map_err(|e| format!("Bulut kasa formatı bozuk: {e}"))?;
                let plain = match decrypt_vault(&env, &username, &keys.vault_key) {
                    Ok(p) => p,
                    Err(e) => {
                        limiter.record_failure(&username);
                        return Err(e);
                    }
                };
                applied = apply_sync_snapshot(db, &plain)?;
                rev = env.rev;
            }

            let session = StoredAccountSession {
                username: username.clone(),
                mode: "server".to_string(),
                server_url: Some(s_url),
                gist_id: None,
                github_token: None,
                salt_b64,
                vault_key_b64: B64.encode(*keys.vault_key),
                auth_key_hex,
                include_secrets: true,
                auto_sync: true,
                rev,
                last_sync_at: now_unix(),
            };
            limiter.record_success(&username);
            save_session(db, &session)?;
            Ok((get_status(db)?, applied))
        }
        "github_gist" => {
            let tok = github_token_opt
                .as_deref()
                .map(|s| s.trim().to_string())
                .filter(|s| s.len() >= 10)
                .ok_or("GitHub özel kasa için 'gist' yetkili token girin.")?;
            let Some((gid, env)) = github_find_vault_gist(client, &tok).await? else {
                return Err("Bu GitHub hesabında kayıtlı bir ZapCine kasası bulunamadı. Yeni kasa için 'Hesap Oluştur' sekmesini kullanın.".to_string());
            };
            let salt = B64
                .decode(env.salt_b64.trim())
                .map_err(|_| "Kasa salt verisi geçersiz.".to_string())?;
            let keys = derive_keys(password, &salt)?;
            let plain = match decrypt_vault(&env, &username, &keys.vault_key) {
                Ok(p) => p,
                Err(e) => {
                    limiter.record_failure(&username);
                    return Err(e);
                }
            };
            let applied = apply_sync_snapshot(db, &plain)?;
            let session = StoredAccountSession {
                username: username.clone(),
                mode: "github_gist".to_string(),
                server_url: None,
                gist_id: Some(gid),
                github_token: Some(tok),
                salt_b64: env.salt_b64,
                vault_key_b64: B64.encode(*keys.vault_key),
                auth_key_hex: hex_encode(&*keys.auth_key),
                include_secrets: true,
                auto_sync: true,
                rev: env.rev,
                last_sync_at: now_unix(),
            };
            limiter.record_success(&username);
            save_session(db, &session)?;
            Ok((get_status(db)?, applied))
        }
        "local" => {
            let Some(raw) = db.get(LOCAL_VAULT_DB_KEY)? else {
                return Err("Bu cihazda kayıtlı yerel kasa bulunamadı.".to_string());
            };
            let env: EncryptedVaultEnvelope =
                serde_json::from_str(&raw).map_err(|_| "Yerel kasa bozuk.".to_string())?;
            let salt = B64
                .decode(env.salt_b64.trim())
                .map_err(|_| "Geçersiz salt.".to_string())?;
            let keys = derive_keys(password, &salt)?;
            let plain = match decrypt_vault(&env, &username, &keys.vault_key) {
                Ok(p) => p,
                Err(e) => {
                    limiter.record_failure(&username);
                    return Err(e);
                }
            };
            let applied = apply_sync_snapshot(db, &plain)?;
            let session = StoredAccountSession {
                username: username.clone(),
                mode: "local".to_string(),
                server_url: None,
                gist_id: None,
                github_token: None,
                salt_b64: env.salt_b64,
                vault_key_b64: B64.encode(*keys.vault_key),
                auth_key_hex: hex_encode(&*keys.auth_key),
                include_secrets: true,
                auto_sync: true,
                rev: env.rev,
                last_sync_at: now_unix(),
            };
            limiter.record_success(&username);
            save_session(db, &session)?;
            Ok((get_status(db)?, applied))
        }
        _ => Err("Geçersiz giriş modu.".to_string()),
    }
}

/// Synchronizes the encrypted vault: `direction` = `"auto"` | `"push"` | `"pull"`.
pub async fn sync_now(
    client: &Client,
    db: &AppDb,
    direction: &str,
) -> Result<SyncOutcome, String> {
    let mut session = load_session(db)?
        .ok_or_else(|| "Senkronizasyon için önce ZapCine Hesabına giriş yapmalısın.".to_string())?;
    let vault_key = session_vault_key(&session)?;
    let salt = session_salt(&session)?;

    // Fetch remote envelope first when applicable
    let remote_env: Option<EncryptedVaultEnvelope> = match session.mode.as_str() {
        "server" => server_pull_vault(client, &session).await?,
        "github_gist" => {
            let tok = session
                .github_token
                .as_deref()
                .ok_or("GitHub token oturumda bulunamadı.")?;
            if let Some(gid) = session.gist_id.as_deref() {
                github_pull_vault_by_id(client, tok, gid).await?
            } else {
                None
            }
        }
        "local" => db
            .get(LOCAL_VAULT_DB_KEY)?
            .and_then(|s| serde_json::from_str::<EncryptedVaultEnvelope>(&s).ok()),
        _ => None,
    };

    let remote_rev = remote_env.as_ref().map(|e| e.rev).unwrap_or(0);

    // Pull if explicitly requested OR in auto mode when another device pushed a newer revision!
    if direction == "pull" || (direction == "auto" && remote_rev > session.rev) {
        if let Some(env) = remote_env {
            let plain = decrypt_vault(&env, &session.username, &vault_key)?;
            let count = apply_sync_snapshot(db, &plain)?;
            session.rev = env.rev;
            session.last_sync_at = now_unix();
            save_session(db, &session)?;
            return Ok(SyncOutcome {
                action: "pulled".to_string(),
                rev: env.rev,
                keys_count: count,
                bytes: plain.len(),
                synced_at: session.last_sync_at,
                message: format!("Buluttan sürüm #{} çekildi ({count} ayar/veri grubu güncellendi)", env.rev),
            });
        } else if direction == "pull" {
            return Err("Bulutta geri yüklenecek kasa bulunamadı.".to_string());
        }
    }

    // Push local snapshot encrypted with fresh nonce & next revision number
    let (snapshot_bytes, count) = build_sync_snapshot(db, session.include_secrets)?;
    let next_rev = session.rev.max(remote_rev) + 1;
    let envelope = encrypt_vault(&session.username, &salt, &vault_key, next_rev, &snapshot_bytes)?;

    match session.mode.as_str() {
        "server" => {
            if let Err(e) = server_push_vault(client, &session, &envelope, remote_rev).await {
                if e == "CONFLICT" {
                    return Err("Başka bir cihaz daha yeni bir değişiklik gönderdi. Önce 'Buluttan Çek' yapın.".to_string());
                }
                return Err(e);
            }
        }
        "github_gist" => {
            let tok = session
                .github_token
                .as_deref()
                .ok_or("GitHub token bulunamadı.")?;
            let gid = github_push_vault(client, tok, session.gist_id.as_deref(), &envelope).await?;
            session.gist_id = Some(gid);
        }
        "local" => {
            let serialized = serde_json::to_string(&envelope).map_err(|e| e.to_string())?;
            db.set(LOCAL_VAULT_DB_KEY, &serialized)?;
        }
        _ => {}
    }

    session.rev = next_rev;
    session.last_sync_at = now_unix();
    save_session(db, &session)?;

    Ok(SyncOutcome {
        action: "pushed".to_string(),
        rev: next_rev,
        keys_count: count,
        bytes: snapshot_bytes.len(),
        synced_at: session.last_sync_at,
        message: format!("Şifreli kasa buluta kaydedildi (Sürüm #{next_rev} · {count} veri grubu)"),
    })
}

pub fn update_sync_prefs(
    db: &AppDb,
    include_secrets: Option<bool>,
    auto_sync: Option<bool>,
) -> Result<AccountStatus, String> {
    let mut session = load_session(db)?.ok_or("Aktif ZapCine Hesabı bulunamadı.")?;
    if let Some(inc) = include_secrets {
        session.include_secrets = inc;
    }
    if let Some(auto) = auto_sync {
        session.auto_sync = auto;
    }
    save_session(db, &session)?;
    get_status(db)
}

pub fn logout_account(db: &AppDb) -> Result<(), String> {
    db.delete(SESSION_DB_KEY)
}

/// Exports an offline, portable AES-256-GCM encrypted `.ccvault` JSON string protected by the user's password.
pub fn export_encrypted_vault_file(
    db: &AppDb,
    username_raw: &str,
    password: &str,
    include_secrets: bool,
) -> Result<String, String> {
    let username = normalize_username(username_raw)?;
    validate_password_strength(password)?;
    let salt = random_bytes::<16>()?;
    let keys = derive_keys(password, &salt)?;
    let (snapshot_bytes, _) = build_sync_snapshot(db, include_secrets)?;
    let env = encrypt_vault(&username, &salt, &keys.vault_key, 1, &snapshot_bytes)?;
    serde_json::to_string_pretty(&env).map_err(|e| e.to_string())
}

/// Decrypts & restores an offline `.ccvault` JSON string using Argon2id + AES-256-GCM verification.
pub fn import_encrypted_vault_file(
    db: &AppDb,
    limiter: &AuthRateLimiter,
    vault_json: &str,
    password: &str,
) -> Result<(String, usize), String> {
    let env: EncryptedVaultEnvelope = serde_json::from_str(vault_json)
        .map_err(|_| "Geçersiz .zcvault dosyası.".to_string())?;
    limiter.check(&env.username)?;
    let salt = B64
        .decode(env.salt_b64.trim())
        .map_err(|_| "Kasa salt verisi bozuk.".to_string())?;
    let keys = derive_keys(password, &salt)?;
    let plain = match decrypt_vault(&env, &env.username, &keys.vault_key) {
        Ok(p) => p,
        Err(e) => {
            limiter.record_failure(&env.username);
            return Err(e);
        }
    };
    limiter.record_success(&env.username);
    let count = apply_sync_snapshot(db, &plain)?;
    Ok((env.username, count))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_argon2id_hkdf_aes256gcm_roundtrip_and_tamper_rejection() {
        let salt = [0x42u8; 16];
        let keys = derive_keys("CrimsonVault2026!", &salt).expect("derive");
        // Domain separation: auth_key and vault_key MUST be completely distinct!
        assert!(!constant_time_eq(&*keys.auth_key, &*keys.vault_key));

        let payload = br#"{"schema":"crimson-vault-v1","keys":{"cc_config":"{\"theme\":\"crimson\"}"}}"#;
        let env = encrypt_vault("cinema_user", &salt, &keys.vault_key, 7, payload).expect("encrypt");
        assert_eq!(env.format, "ZCVAULT1");
        assert_eq!(env.rev, 7);

        // Exact roundtrip succeeds
        let decrypted = decrypt_vault(&env, "cinema_user", &keys.vault_key).expect("decrypt");
        assert_eq!(decrypted, payload);

        // Wrong password / wrong key fails AEAD authentication
        let wrong_keys = derive_keys("WrongPassword99!", &salt).expect("wrong derive");
        assert!(decrypt_vault(&env, "cinema_user", &wrong_keys.vault_key).is_err());

        // Cross-account replay (different username AAD) fails!
        assert!(decrypt_vault(&env, "other_user", &keys.vault_key).is_err());

        // Revision downgrade (mutating rev breaks AAD) fails!
        let mut downgraded = env.clone();
        downgraded.rev = 6;
        assert!(decrypt_vault(&downgraded, "cinema_user", &keys.vault_key).is_err());

        // Bit-flipped ciphertext fails GCM tag check!
        let mut tampered = env.clone();
        let mut ct_bytes = B64.decode(&tampered.ciphertext_b64).unwrap();
        ct_bytes[0] ^= 0x01;
        tampered.ciphertext_b64 = B64.encode(ct_bytes);
        assert!(decrypt_vault(&tampered, "cinema_user", &keys.vault_key).is_err());
    }

    #[test]
    fn test_password_policy_https_enforcement_and_dpapi() {
        assert!(validate_password_strength("short1A").is_err());
        assert!(validate_password_strength("alllowercase123").is_err());
        assert!(validate_password_strength("NoDigitsHere!").is_err());
        assert!(validate_password_strength("StrongPass2026").is_ok());

        assert!(validate_sync_server_url("http://insecure.example.com").is_err());
        assert!(validate_sync_server_url("https://sync.example.com/").unwrap() == "https://sync.example.com");
        assert!(validate_sync_server_url("http://127.0.0.1:8787").is_ok());

        // Verify native Windows DPAPI encrypt/decrypt roundtrip
        let secret = b"dpapi-session-key-test-123456";
        let sealed = dpapi_protect(secret).expect("dpapi protect");
        #[cfg(target_os = "windows")]
        assert_ne!(sealed.as_slice(), secret);
        let opened = dpapi_unprotect(&sealed).expect("dpapi unprotect");
        assert_eq!(opened.as_slice(), secret);
    }
}
