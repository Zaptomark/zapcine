use rusqlite::{params, Connection};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub struct AppDb {
    conn: Mutex<Connection>,
    pub db_path: PathBuf,
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

impl AppDb {
    pub fn open() -> Result<Self, String> {
        let data_root = dirs::data_dir().unwrap_or_else(|| PathBuf::from("."));
        let base = data_root.join("zapcine");
        std::fs::create_dir_all(&base).map_err(|e| format!("Failed creating data dir: {e}"))?;
        let db_path = base.join("zapcine.db");
        // Seamless one-time migration from legacy Crimson Cinema DB so existing users keep 100% of their data!
        if !db_path.exists() {
            let legacy = data_root.join("crimson-cinema").join("crimson.db");
            if legacy.exists() {
                let _ = std::fs::copy(&legacy, &db_path);
                let legacy_wal = data_root.join("crimson-cinema").join("crimson.db-wal");
                if legacy_wal.exists() {
                    let _ = std::fs::copy(&legacy_wal, base.join("zapcine.db-wal"));
                }
            }
        }
        let conn = Connection::open(&db_path).map_err(|e| format!("SQLite open failed: {e}"))?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA cache_size = -16000;
            PRAGMA temp_store = MEMORY;
            CREATE TABLE IF NOT EXISTS kv_store (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS http_cache (
                cache_key TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            ",
        )
        .map_err(|e| format!("SQLite init failed: {e}"))?;

        Ok(Self {
            conn: Mutex::new(conn),
            db_path,
        })
    }

    pub fn get(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare_cached("SELECT value FROM kv_store WHERE key = ?1")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![key]).map_err(|e| e.to_string())?;
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let val: String = row.get(0).map_err(|e| e.to_string())?;
            Ok(Some(val))
        } else {
            Ok(None)
        }
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let now = now_secs();
        conn.execute(
            "INSERT INTO kv_store (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, value, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete(&self, key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute("DELETE FROM kv_store WHERE key = ?1", params![key])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Returns (payload_json, is_fresh). Stale entries are still returned for instant UI painting!
    pub fn cache_get(&self, key: &str) -> Option<(String, bool)> {
        let conn = self.conn.lock().ok()?;
        let mut stmt = conn
            .prepare_cached("SELECT payload, expires_at FROM http_cache WHERE cache_key = ?1")
            .ok()?;
        let mut rows = stmt.query(params![key]).ok()?;
        let row = rows.next().ok()??;
        let payload: String = row.get(0).ok()?;
        let expires_at: i64 = row.get(1).ok()?;
        let is_fresh = now_secs() < expires_at;
        Some((payload, is_fresh))
    }

    pub fn cache_set(&self, key: &str, payload: &str, ttl_secs: i64) {
        if let Ok(conn) = self.conn.lock() {
            let now = now_secs();
            let _ = conn.execute(
                "INSERT INTO http_cache (cache_key, payload, expires_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(cache_key) DO UPDATE SET
                   payload = excluded.payload,
                   expires_at = excluded.expires_at,
                   updated_at = excluded.updated_at",
                params![key, payload, now + ttl_secs, now],
            );
        }
    }

    pub fn cache_prune_old(&self) {
        if let Ok(conn) = self.conn.lock() {
            // Remove entries expired for more than 7 days to keep DB lean
            let cutoff = now_secs() - 7 * 86400;
            let _ = conn.execute("DELETE FROM http_cache WHERE expires_at < ?1", params![cutoff]);
        }
    }

    pub fn cache_clear_all(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let deleted = conn
            .execute("DELETE FROM http_cache", [])
            .map_err(|e| e.to_string())?;
        let _ = conn.execute_batch("VACUUM;");
        Ok(deleted)
    }

    pub fn export_all(&self) -> Result<Value, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT key, value FROM kv_store WHERE key NOT IN ('stremio_auth', 'cc_account_session_dpapi')")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;

        let mut map = serde_json::Map::new();
        for r in rows.flatten() {
            map.insert(r.0, Value::String(r.1));
        }
        Ok(serde_json::json!({
            "version": "1.0.0-rust",
            "keys": Value::Object(map)
        }))
    }

    pub fn import_all(&self, payload: &Value) -> Result<usize, String> {
        let keys = payload
            .get("keys")
            .and_then(|v| v.as_object())
            .ok_or_else(|| "Invalid backup payload".to_string())?;
        let mut count = 0usize;
        for (k, v) in keys {
            if k == "stremio_auth" || k == "cc_account_session_dpapi" {
                continue;
            }
            if let Some(s) = v.as_str() {
                self.set(k, s)?;
                count += 1;
            }
        }
        Ok(count)
    }

    pub fn storage_size_bytes(&self) -> u64 {
        std::fs::metadata(&self.db_path).map(|m| m.len()).unwrap_or(0)
    }
}
